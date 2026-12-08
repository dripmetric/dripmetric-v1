import type { StripeEvent, StripeObject } from './map.js';

/**
 * An in-memory Stripe (M15) for the tests, the simulator and the local container
 * stack — never for production; the worker only ever builds `createStripeHttp`.
 * It serves the endpoints the connector reads, with
 * Stripe's paging rules — newest first, `starting_after` walks older, `ending_before`
 * walks newer, `types[]` filters, `created[gte]`/`created[lt]` bound by time.
 *
 * It is stateful, which stripe-mock is not: a scenario's events can be seeded and
 * the numbers checked end to end. stripe-mock checks the other half — that our
 * requests and the shapes we read match Stripe's real API definition
 * (stripe-contract.test.ts).
 */
export interface FakeStripe {
  fetch: typeof fetch;
  key: string;
  events: StripeEvent[];
  invoices: StripeObject[];
  subscriptions: StripeObject[];
  charges: Map<string, StripeObject>;
  /** Every request path, for asserting what was (and was not) asked. */
  requests: string[];
  /** Answer 401 to everything, as Stripe does once a key is revoked. */
  revoked: boolean;
  addEvent(
    type: string,
    object: StripeObject,
    created: number,
    previous?: StripeObject,
  ): StripeEvent;
}

function page<T extends { id?: unknown }>(
  newestFirst: T[],
  params: URLSearchParams,
): { object: 'list'; data: T[]; has_more: boolean } {
  const limit = Number(params.get('limit') ?? 10);
  const startingAfter = params.get('starting_after');
  const endingBefore = params.get('ending_before');
  let items = newestFirst;
  if (startingAfter) {
    const at = items.findIndex((item) => item.id === startingAfter);
    items = at >= 0 ? items.slice(at + 1) : [];
    return { object: 'list', data: items.slice(0, limit), has_more: items.length > limit };
  }
  if (endingBefore) {
    // The `limit` items immediately NEWER than the cursor, still newest first.
    const at = items.findIndex((item) => item.id === endingBefore);
    const newer = at >= 0 ? items.slice(0, at) : [];
    const window = newer.slice(Math.max(0, newer.length - limit));
    return { object: 'list', data: window, has_more: newer.length > limit };
  }
  return { object: 'list', data: items.slice(0, limit), has_more: items.length > limit };
}

function createdFilter(params: URLSearchParams, created: number): boolean {
  const gte = params.get('created[gte]');
  const lt = params.get('created[lt]');
  if (gte !== null && created < Number(gte)) return false;
  if (lt !== null && created >= Number(lt)) return false;
  return true;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeStripe(key: string): FakeStripe {
  let order = 0;
  const seen = new WeakMap<object, number>();
  const stamp = (o: object) => {
    if (!seen.has(o)) seen.set(o, order++);
    return seen.get(o) ?? 0;
  };
  /** Newest first, and within one second the later-added first — as Stripe lists. */
  const newestFirst = <T extends object>(items: T[], createdOf: (item: T) => number): T[] =>
    [...items].sort((a, b) => createdOf(b) - createdOf(a) || stamp(b) - stamp(a));

  const stripe: FakeStripe = {
    key,
    events: [],
    invoices: [],
    subscriptions: [],
    charges: new Map(),
    requests: [],
    revoked: false,
    addEvent(type, object, created, previous) {
      const event: StripeEvent = {
        id: `evt_${String(order).padStart(6, '0')}`,
        type,
        created,
        data: { object, ...(previous ? { previous_attributes: previous } : {}) },
      };
      stamp(event);
      stripe.events.push(event);
      return event;
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      stripe.requests.push(`${url.pathname}${url.search}`);
      if ((init?.method ?? 'GET') !== 'GET') return json({ error: { message: 'GET only' } }, 405);
      const auth = (init?.headers as Record<string, string> | undefined)?.['Authorization'];
      if (stripe.revoked || auth !== `Bearer ${stripe.key}`) {
        return json({ error: { message: `Invalid API Key provided: ${auth ?? ''}` } }, 401);
      }
      const params = url.searchParams;
      const path = url.pathname;

      if (path === '/v1/events') {
        const types = params.getAll('types[]');
        const filtered = stripe.events.filter(
          (e) => (types.length === 0 || types.includes(e.type)) && createdFilter(params, e.created),
        );
        stripe.events.forEach(stamp);
        return json(
          page(
            newestFirst(filtered, (e) => e.created),
            params,
          ),
        );
      }
      if (path === '/v1/invoices') {
        const status = params.get('status');
        const customer = params.get('customer');
        const filtered = stripe.invoices.filter(
          (inv) =>
            (status === null || inv['status'] === status) &&
            (customer === null || inv['customer'] === customer) &&
            createdFilter(params, Number(inv['created'])),
        );
        return json(
          page(
            newestFirst(filtered, (inv) => Number(inv['created'])),
            params,
          ),
        );
      }
      if (path === '/v1/subscriptions') {
        return json(
          page(
            newestFirst(stripe.subscriptions, (s) => Number(s['created'])),
            params,
          ),
        );
      }
      const charge = /^\/v1\/charges\/([A-Za-z0-9_]+)$/.exec(path);
      if (charge) {
        const found = stripe.charges.get(charge[1] ?? '');
        return found ? json(found) : json({ error: { message: 'No such charge' } }, 404);
      }
      return json({ error: { message: 'Unrecognized request URL' } }, 404);
    }) as typeof fetch,
  };
  return stripe;
}
