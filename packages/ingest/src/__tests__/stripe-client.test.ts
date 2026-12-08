import { describe, expect, it } from 'vitest';
import {
  createStripeHttp,
  encodeQuery,
  eventsAfter,
  listAll,
  sortOldestFirst,
  STRIPE_API_VERSION,
  StripeRequestError,
} from '../stripe/client.js';

/**
 * The Stripe client's promises (M15): it only GETs, it only reaches Stripe, it backs
 * off when asked, and nothing it raises contains the key or Stripe's own words.
 */

const KEY = 'rk_test_clientkey';

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no more fake responses');
    if (next instanceof Error) throw next;
    return next;
  };
  return { fn: fn as typeof fetch, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const noSleep = async () => {};

describe('createStripeHttp', () => {
  it('refuses to send a key anywhere but Stripe unless explicitly in a test setting', () => {
    expect(() => createStripeHttp({ apiKey: KEY, baseUrl: 'https://evil.example.com' })).toThrow(
      /not Stripe/,
    );
    expect(() =>
      createStripeHttp({ apiKey: KEY, baseUrl: 'http://stripe-mock:12111', allowTestBase: true }),
    ).not.toThrow();
  });

  it('GETs with the key, the pinned API version, and nothing else', async () => {
    const { fn, calls } = fakeFetch([json({ object: 'list', data: [], has_more: false })]);
    const http = createStripeHttp({ apiKey: KEY, fetch: fn, sleep: noSleep });
    await http.get('/v1/events', { limit: 1, types: ['invoice.paid', 'invoice.payment_failed'] });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.init.method).toBe('GET');
    expect(call.init.body).toBeUndefined();
    expect(call.url).toBe(
      'https://api.stripe.com/v1/events?limit=1&types%5B%5D=invoice.paid&types%5B%5D=invoice.payment_failed',
    );
    const headers = call.init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe(`Bearer ${KEY}`);
    expect(headers['Stripe-Version']).toBe(STRIPE_API_VERSION);
  });

  it('refuses a path that is not a plain Stripe resource path', async () => {
    const { fn, calls } = fakeFetch([]);
    const http = createStripeHttp({ apiKey: KEY, fetch: fn, sleep: noSleep });
    for (const path of [
      'https://evil.example.com/v1/x',
      '/v1/../admin',
      '/v2/events',
      '/v1/charges/ch_1?x=1',
    ]) {
      await expect(http.get(path)).rejects.toThrow(StripeRequestError);
    }
    expect(calls).toHaveLength(0);
  });

  it('names a revoked key and a missing permission in its own words, never the key or Stripe’s body', async () => {
    const stripeBody = {
      error: { message: `Invalid API Key provided: ${KEY}`, type: 'invalid_request_error' },
    };
    for (const [status, kind] of [
      [401, 'auth'],
      [403, 'permission'],
    ] as const) {
      const { fn } = fakeFetch([json(stripeBody, status)]);
      const http = createStripeHttp({ apiKey: KEY, fetch: fn, sleep: noSleep });
      const error = await http.get('/v1/events').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StripeRequestError);
      expect((error as StripeRequestError).kind).toBe(kind);
      expect((error as Error).message).not.toContain(KEY);
      expect((error as Error).message).not.toContain('Invalid API Key');
    }
  });

  it('waits as long as Stripe asks after a 429, then succeeds', async () => {
    const waits: number[] = [];
    const { fn, calls } = fakeFetch([
      json({}, 429, { 'retry-after': '2' }),
      json({ object: 'list', data: [], has_more: false }),
    ]);
    const http = createStripeHttp({
      apiKey: KEY,
      fetch: fn,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await http.get('/v1/events');
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([2000]);
  });

  it('gives up on a persistent outage as a network problem, after bounded retries', async () => {
    const { fn, calls } = fakeFetch([json({}, 500), json({}, 502), json({}, 503), json({}, 500)]);
    const http = createStripeHttp({ apiKey: KEY, fetch: fn, sleep: noSleep });
    const error = (await http.get('/v1/events').catch((e: unknown) => e)) as StripeRequestError;
    expect(error.kind).toBe('network');
    expect(calls).toHaveLength(4); // the first try and three retries
  });

  it('turns a thrown fetch into a network error that does not carry the request', async () => {
    const leaky = new Error(`connect ECONNREFUSED while sending Bearer ${KEY}`);
    const { fn } = fakeFetch([leaky, leaky, leaky, leaky]);
    const http = createStripeHttp({ apiKey: KEY, fetch: fn, sleep: noSleep });
    const error = (await http.get('/v1/events').catch((e: unknown) => e)) as StripeRequestError;
    expect(error.kind).toBe('network');
    expect(error.message).not.toContain(KEY);
  });
});

describe('encodeQuery', () => {
  it('writes arrays and bracketed keys the way Stripe reads them', () => {
    expect(encodeQuery({ 'created[gte]': 100, types: ['a', 'b'], skip: undefined })).toBe(
      'created%5Bgte%5D=100&types%5B%5D=a&types%5B%5D=b',
    );
  });
});

describe('pagination', () => {
  it('follows starting_after until has_more is false', async () => {
    const { fn, calls } = fakeFetch([
      json({ object: 'list', data: [{ id: 'in_3' }, { id: 'in_2' }], has_more: true }),
      json({ object: 'list', data: [{ id: 'in_1' }], has_more: false }),
    ]);
    const http = createStripeHttp({ apiKey: KEY, fetch: fn, sleep: noSleep });
    const { items, truncated } = await listAll<{ id: string }>(http, '/v1/invoices', {}, 100);
    expect(items.map((i) => i.id)).toEqual(['in_3', 'in_2', 'in_1']);
    expect(truncated).toBe(false);
    expect(calls[1]!.url).toContain('starting_after=in_2');
  });

  it('reads events forward from a cursor and returns them oldest first, ties in true order', async () => {
    // Page 1 is the 2 events just after the cursor (newest first); page 2 is newer still.
    const { fn, calls } = fakeFetch([
      json({
        object: 'list',
        data: [
          { id: 'evt_c', created: 20 },
          { id: 'evt_b', created: 20 },
        ],
        has_more: true,
      }),
      json({ object: 'list', data: [{ id: 'evt_d', created: 20 }], has_more: false }),
    ]);
    const http = createStripeHttp({ apiKey: KEY, fetch: fn, sleep: noSleep });
    const { items } = await eventsAfter<{ id: string; created: number }>(http, 'evt_a', ['x'], 100);
    // Same second throughout: the order they happened is b, c, d.
    expect(items.map((e) => e.id)).toEqual(['evt_b', 'evt_c', 'evt_d']);
    expect(calls[0]!.url).toContain('ending_before=evt_a');
    expect(calls[1]!.url).toContain('ending_before=evt_c');
  });

  it('sorts a newest-first list into the order things happened', () => {
    const sorted = sortOldestFirst([
      { id: 'z', created: 5 },
      { id: 'y', created: 3 },
      { id: 'x', created: 3 },
    ]);
    expect(sorted.map((e) => e.id)).toEqual(['x', 'y', 'z']);
  });
});
