import { describe, expect, it } from 'vitest';
import {
  createDataFastHttp,
  dataFastKeyProblem,
  DataFastRequestError,
  isDataFastVisitorId,
  parseVisitor,
  referrerDomainOf,
} from '../datafast/client.js';

/**
 * The DataFast client (M25): only GET, only DataFast, never the key in an error, and
 * a defensive reading of an answer whose source fields DataFast documents loosely.
 */

const KEY = 'df_testkey_12345678';
const VISITOR = 'a3ab2331-989f-4cfa-91c6-2461c9e3c6bd';

/** DataFast's own example answer, from its "Get visitor" page (10 Dec 2026). */
const DOCS_EXAMPLE = {
  status: 'success',
  data: {
    visitorId: VISITOR,
    identity: { country: 'US', browser: { name: 'Chrome' }, device: { type: 'desktop' } },
    activity: {
      visitCount: 3,
      visitorFirstSeenAt: '2026-05-01T09:20:00Z',
      visitorSessionNumber: 3,
      visitorType: 'returning',
      pageViewCount: 8,
      completedGoals: [],
      visitedPages: [],
    },
    profile: {
      userId: 'user_123',
      metadata: { plan: 'pro' },
      identifiedAt: '2026-05-21T00:00:00.000Z',
    },
  },
};

function fakeFetch(
  status: number,
  body: unknown = {},
  seen: { url?: string; init?: RequestInit | undefined } = {},
): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.init = init;
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

describe('dataFastKeyProblem', () => {
  it('accepts a website key and refuses account tokens and anything else', () => {
    expect(dataFastKeyProblem(KEY)).toBeNull();
    expect(dataFastKeyProblem(`  ${KEY}  `)).toBeNull();
    expect(dataFastKeyProblem('dft_accounttoken_123456')).toMatch(/account token/);
    expect(dataFastKeyProblem('')).toMatch(/Paste/);
    expect(dataFastKeyProblem('sk_live_123456789')).toMatch(/does not look like/);
    expect(dataFastKeyProblem('df_ab')).toMatch(/does not look like/);
  });
});

describe('parseVisitor', () => {
  it("reads DataFast's documented example: country and first visit, no source", () => {
    expect(parseVisitor(VISITOR, DOCS_EXAMPLE)).toEqual({
      visitorId: VISITOR,
      referrerDomain: null,
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      country: 'US',
      firstSeenAt: new Date('2026-05-01T09:20:00Z'),
    });
  });

  it('reads the source from acquisition, as the visitor list documents it', () => {
    const body = {
      data: {
        acquisition: {
          referrer: 'https://www.news.ycombinator.com/item?id=1',
          utm_source: 'Newsletter',
          utm_medium: 'email',
          utm_campaign: 'Launch week',
        },
      },
    };
    expect(parseVisitor(VISITOR, body)).toMatchObject({
      referrerDomain: 'news.ycombinator.com',
      utmSource: 'newsletter',
      utmMedium: 'email',
      utmCampaign: 'Launch week',
    });
  });

  it('falls back to first-session parameters inside identity', () => {
    const body = { data: { identity: { params: { utm_source: 'x', ref: 'producthunt.com' } } } };
    expect(parseVisitor(VISITOR, body)).toMatchObject({
      utmSource: 'x',
      referrerDomain: 'producthunt.com',
    });
  });

  it('turns any other shape into nulls, never an error', () => {
    for (const body of [
      null,
      'text',
      [],
      { data: 'no' },
      { data: { activity: { visitorFirstSeenAt: 'never' } } },
    ]) {
      const visitor = parseVisitor(VISITOR, body);
      expect(visitor.referrerDomain).toBeNull();
      expect(visitor.firstSeenAt).toBeNull();
    }
  });

  it('keeps only a domain from a referrer', () => {
    expect(referrerDomainOf('https://WWW.Google.com/search?q=x')).toBe('google.com');
    expect(referrerDomainOf('bing.com')).toBe('bing.com');
    expect(referrerDomainOf('')).toBeNull();
    expect(referrerDomainOf('http://')).toBeNull();
  });
});

describe('createDataFastHttp', () => {
  it('sends one GET to DataFast with the key as a bearer token', async () => {
    const seen: { url?: string; init?: RequestInit | undefined } = {};
    const http = createDataFastHttp({ apiKey: KEY, fetch: fakeFetch(200, DOCS_EXAMPLE, seen) });
    const visitor = await http.visitor(VISITOR);
    expect(visitor?.country).toBe('US');
    expect(seen.url).toBe(`https://datafa.st/api/v1/visitors/${VISITOR}`);
    expect(seen.init?.method).toBe('GET');
    expect((seen.init?.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${KEY}`);
  });

  it('reads a 404 as "DataFast never saw them"', async () => {
    const http = createDataFastHttp({ apiKey: KEY, fetch: fakeFetch(404, { error: 'x' }) });
    expect(await http.visitor(VISITOR)).toBeNull();
  });

  it('refuses to send the key anywhere but DataFast', () => {
    expect(() => createDataFastHttp({ apiKey: KEY, baseUrl: 'https://evil.example' })).toThrow(
      /not DataFast/,
    );
    expect(() =>
      createDataFastHttp({ apiKey: KEY, baseUrl: 'http://datafast.test', allowTestBase: true }),
    ).not.toThrow();
  });

  it('never sends something that is not a visitor id', async () => {
    let called = false;
    const http = createDataFastHttp({
      apiKey: KEY,
      fetch: (async () => {
        called = true;
        return new Response('{}');
      }) as unknown as typeof fetch,
    });
    await expect(http.visitor('../websites')).rejects.toThrow(/unexpected visitor id/);
    expect(called).toBe(false);
    expect(isDataFastVisitorId(VISITOR)).toBe(true);
    expect(isDataFastVisitorId('not-a-uuid')).toBe(false);
  });

  it('describes failures in its own words, without the key or the body', async () => {
    const cases: [number, DataFastRequestError['kind']][] = [
      [401, 'auth'],
      [403, 'auth'],
      [429, 'rate'],
      [503, 'network'],
      [400, 'other'],
    ];
    for (const [status, kind] of cases) {
      const http = createDataFastHttp({
        apiKey: KEY,
        fetch: fakeFetch(status, { error: `echo ${KEY}` }),
      });
      const error = await http.visitor(VISITOR).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DataFastRequestError);
      expect((error as DataFastRequestError).kind).toBe(kind);
      expect((error as Error).message).not.toContain(KEY);
      expect((error as Error).message).not.toContain('echo');
    }
    const offline = createDataFastHttp({
      apiKey: KEY,
      fetch: (async () => {
        throw new Error(`connect failed with ${KEY}`);
      }) as unknown as typeof fetch,
    });
    const error = await offline.visitor(VISITOR).catch((e: unknown) => e);
    expect((error as DataFastRequestError).kind).toBe('network');
    expect((error as Error).message).not.toContain(KEY);
  });
});
