/**
 * The Stripe HTTP client (M15). Read-only, one host, our own error words.
 *
 * Deliberately not Stripe's SDK: we need a handful of GET requests, and owning the
 * client lets us make three promises the SDK cannot — it can only GET, it can only
 * reach Stripe, and nothing it raises ever contains the key or Stripe's raw response.
 * The fetch function is injected, so tests run against a fake or against Stripe's
 * official mock (`stripe/stripe-mock`) without a network or a key.
 */

/** Production Stripe. A client's key may be sent here and nowhere else. */
export const STRIPE_API_BASE = 'https://api.stripe.com';

/**
 * The API version we ask for, pinned so a list endpoint answers in one known shape
 * whatever the account's default is. Taken from Stripe's published OpenAPI
 * specification on 6 December 2026.
 *
 * Events are the exception: Stripe renders each event in the version that was the
 * account default when the event happened, so the mapper reads both the current
 * shapes and the older ones (map.ts).
 */
export const STRIPE_API_VERSION = '2026-09-30.endive';

/** How long one request may take before it counts as a network failure. */
export const STRIPE_REQUEST_TIMEOUT_MS = 15_000;
/** Retries for 429 and 5xx, with backoff. Stripe's own guidance is to back off, not hammer. */
export const STRIPE_MAX_RETRIES = 3;
const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 8_000;

export type StripeErrorKind = 'auth' | 'permission' | 'rate' | 'network' | 'other';

/**
 * A failed Stripe request, in our words. `message` is safe to store and show: it is
 * written here from the status code, never copied from Stripe's body (which can echo
 * request details) and never contains the key.
 */
export class StripeRequestError extends Error {
  constructor(
    readonly kind: StripeErrorKind,
    readonly status: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'StripeRequestError';
  }
}

export type QueryValue = string | number | readonly string[] | undefined;
export type Query = Readonly<Record<string, QueryValue>>;

export interface StripeHttp {
  get<T>(path: string, query?: Query): Promise<T>;
}

export interface StripeHttpOptions {
  apiKey: string;
  /** Only for tests and the local container stack; refused unless `allowTestBase`. */
  baseUrl?: string;
  /** True outside production. The worker passes `NODE_ENV !== 'production'`. */
  allowTestBase?: boolean;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

/** `/v1/` followed by Stripe-shaped path segments: letters, digits, `_` and `/`. */
const SAFE_PATH = /^\/v1\/[A-Za-z0-9_/]+$/;

/** Stripe's form encoding: `types[]=a&types[]=b`, and keys like `created[gte]` as given. */
export function encodeQuery(query: Query = {}): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value as readonly string[]) {
        parts.push(`${encodeURIComponent(`${key}[]`)}=${encodeURIComponent(item)}`);
      }
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.join('&');
}

function describe(status: number): { kind: StripeErrorKind; message: string } {
  if (status === 401) {
    return {
      kind: 'auth',
      message:
        'Stripe did not accept the key. It may have been revoked or rolled; connect a new restricted key.',
    };
  }
  if (status === 403) {
    return {
      kind: 'permission',
      message:
        'The restricted key is missing a read permission Dripmetric needs. Check the list on the connect screen.',
    };
  }
  if (status === 429) {
    return { kind: 'rate', message: 'Stripe asked us to slow down; the next poll will retry.' };
  }
  if (status >= 500) {
    return {
      kind: 'network',
      message: `Stripe had a problem (${status}); the next poll will retry.`,
    };
  }
  return { kind: 'other', message: `Stripe refused a request (${status}).` };
}

function retryAfterMs(response: Response, attempt: number): number {
  const header = Number(response.headers.get('retry-after'));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, BACKOFF_MAX_MS);
  return Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS);
}

export function createStripeHttp(options: StripeHttpOptions): StripeHttp {
  const base = (options.baseUrl ?? STRIPE_API_BASE).replace(/\/+$/, '');
  if (base !== STRIPE_API_BASE && !options.allowTestBase) {
    // A client's key going anywhere but Stripe is the one failure this client exists
    // to make impossible. `pnpm check:prod-env` refuses the setting too.
    throw new StripeRequestError(
      'other',
      null,
      'Refusing to send a Stripe key to a host that is not Stripe.',
    );
  }
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const maxRetries = options.maxRetries ?? STRIPE_MAX_RETRIES;

  return {
    async get<T>(path: string, query?: Query): Promise<T> {
      if (!SAFE_PATH.test(path)) {
        throw new StripeRequestError('other', null, `Refusing an unexpected Stripe path.`);
      }
      const search = encodeQuery(query);
      const url = `${base}${path}${search ? `?${search}` : ''}`;

      for (let attempt = 0; ; attempt++) {
        let response: Response;
        try {
          response = await doFetch(url, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${options.apiKey}`,
              'Stripe-Version': STRIPE_API_VERSION,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(STRIPE_REQUEST_TIMEOUT_MS),
          });
        } catch {
          // The error object may hold the request, and the request holds the key.
          if (attempt < maxRetries) {
            await sleep(Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS));
            continue;
          }
          throw new StripeRequestError(
            'network',
            null,
            'Could not reach Stripe; the next poll will retry.',
          );
        }

        if (response.ok) return (await response.json()) as T;

        const retryable = response.status === 429 || response.status >= 500;
        if (retryable && attempt < maxRetries) {
          await sleep(retryAfterMs(response, attempt));
          continue;
        }
        const { kind, message } = describe(response.status);
        throw new StripeRequestError(kind, response.status, message);
      }
    },
  };
}

/** A Stripe list page. */
export interface StripeList<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
}

export const STRIPE_PAGE_SIZE = 100;

/**
 * Every item of a list, newest first, following `starting_after` the way Stripe
 * documents. `maxItems` is a guard against an account far larger than a 90-day
 * import should ever see; reaching it is reported, not silent.
 */
export async function listAll<T extends { id: string }>(
  http: StripeHttp,
  path: string,
  query: Query,
  maxItems: number,
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await http.get<StripeList<T>>(path, {
      ...query,
      limit: STRIPE_PAGE_SIZE,
      starting_after: startingAfter,
    });
    items.push(...page.data);
    if (items.length >= maxItems) return { items: items.slice(0, maxItems), truncated: true };
    const last = page.data.at(-1);
    if (!page.has_more || !last) return { items, truncated: false };
    startingAfter = last.id;
  }
}

/**
 * Every event newer than `cursor`, oldest first.
 *
 * Stripe lists newest first; `ending_before` returns the page immediately newer than
 * the cursor. Walking forward means moving the cursor to the newest id of each page.
 */
export async function eventsAfter<T extends { id: string; created: number }>(
  http: StripeHttp,
  cursor: string,
  types: readonly string[],
  maxItems: number,
): Promise<{ items: T[]; truncated: boolean }> {
  // Each page is newest first, and each later page is NEWER than the one before it.
  // Collected page by page, then joined newest page first, the whole list is newest
  // first — the order `sortOldestFirst` needs to break same-second ties correctly.
  const pages: T[][] = [];
  let count = 0;
  let endingBefore = cursor;
  for (;;) {
    const page = await http.get<StripeList<T>>('/v1/events', {
      limit: STRIPE_PAGE_SIZE,
      ending_before: endingBefore,
      types,
    });
    pages.push(page.data);
    count += page.data.length;
    if (count >= maxItems) break;
    const newest = page.data[0];
    if (!page.has_more || !newest) break;
    endingBefore = newest.id;
  }
  const newestFirst = pages.reverse().flat();
  const ordered = sortOldestFirst(newestFirst).slice(0, maxItems);
  return { items: ordered, truncated: count > maxItems };
}

/**
 * Oldest first, from a list that is newest first; ties kept in Stripe's order reversed.
 *
 * Two events can share a second (`invoice.paid` and `customer.subscription.updated`
 * often do). Stripe's list order is newest first even within a second, so reversing
 * it — rather than sorting by `created` alone — keeps the order they happened in.
 */
export function sortOldestFirst<T extends { created: number }>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.created - b.item.created || b.index - a.index)
    .map(({ item }) => item);
}
