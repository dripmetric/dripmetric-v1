/**
 * The DataFast HTTP client (M25). Read-only, one host, our own error words.
 *
 * "They collect, we connect": a founder who already runs DataFast on their marketing
 * site keeps it, and Dripmetric asks DataFast one question per paying or signed-up
 * person — where did this visitor first come from? — instead of asking the founder to
 * track the same visit twice.
 *
 * The same three promises as the Stripe client (stripe/client.ts): it can only GET,
 * it can only reach DataFast, and nothing it raises contains the key or DataFast's
 * raw response. The fetch function is injected, so tests need no network and no key.
 *
 * API facts, read from DataFast's documentation on 10 December 2026
 * (datafa.st/docs/api-introduction, /docs/api/authentication,
 * /docs/api/website/visitors/retrieve, /docs/stripe-checkout-api):
 *  - base `https://datafa.st/api/v1/`, `Authorization: Bearer <key>`;
 *  - a website API key starts `df_` and is bound to one website;
 *  - `GET /visitors/{visitorId}` returns `{ status, data: { visitorId, identity,
 *    activity, profile?, prediction? } }`, 404 when the website never saw them;
 *  - the visitor id is the `datafast_visitor_id` cookie, which DataFast's own Stripe
 *    guide already asks founders to copy into Checkout Session metadata.
 */

/** Production DataFast. A founder's key may be sent here and nowhere else. */
export const DATAFAST_API_BASE = 'https://datafa.st';

/** How long one request may take before it counts as a network failure. */
export const DATAFAST_REQUEST_TIMEOUT_MS = 10_000;

export type DataFastErrorKind = 'auth' | 'rate' | 'network' | 'other';

/** A failed DataFast request, in our words: safe to store and show, never the key. */
export class DataFastRequestError extends Error {
  constructor(
    readonly kind: DataFastErrorKind,
    readonly status: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'DataFastRequestError';
  }
}

/**
 * Why a pasted key is refused before anything is stored, or null when it is fine.
 * Only a website key (`df_`): it reads one website. An account token (`dft_`) can be
 * granted write permissions across every website on the account, and we need none.
 */
export function dataFastKeyProblem(key: string): string | null {
  const trimmed = key.trim();
  if (trimmed === '') return 'Paste the website API key from DataFast.';
  if (trimmed.startsWith('dft_')) {
    return 'That is a DataFast account token, which can reach every website on the account. Create a website API key instead (Website settings → Developer); it starts with df_.';
  }
  if (!/^df_[A-Za-z0-9_-]{8,200}$/.test(trimmed)) {
    return 'That does not look like a DataFast website API key (they start with df_).';
  }
  return null;
}

/** A visitor id as DataFast issues them: a UUID. Anything else is never sent. */
const VISITOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDataFastVisitorId(value: unknown): value is string {
  return typeof value === 'string' && VISITOR_ID.test(value);
}

/** Where a visitor came from, as far as DataFast says. Every field may be missing. */
export interface DataFastVisitor {
  visitorId: string;
  referrerDomain: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  country: string | null;
  firstSeenAt: Date | null;
}

export interface DataFastHttp {
  /** One visitor, or null when this website never saw them (404). */
  visitor(visitorId: string): Promise<DataFastVisitor | null>;
}

export interface DataFastHttpOptions {
  apiKey: string;
  /** Only for tests; refused unless `allowTestBase`. */
  baseUrl?: string;
  allowTestBase?: boolean;
  fetch?: typeof fetch;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const text = (v: unknown, max = 200): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null;

/** `https://news.ycombinator.com/item?id=1` → `news.ycombinator.com`; a bare domain stays. */
export function referrerDomainOf(value: unknown): string | null {
  const raw = text(value, 2_000);
  if (raw === null) return null;
  try {
    const host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase();
    return host.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/**
 * The fields we keep, read defensively. The retrieve page documents `identity` as
 * holding "first-session parameters ... and ad click IDs" without naming its children,
 * and the list endpoint names `acquisition.referrer` and `acquisition.utm_*`; so both
 * places are read, acquisition first. Unknown shapes give nulls, never an error.
 */
export function parseVisitor(visitorId: string, body: unknown): DataFastVisitor {
  const data = obj(obj(body)?.['data']) ?? {};
  const identity = obj(data['identity']) ?? {};
  const params = obj(identity['params']) ?? obj(identity['parameters']) ?? {};
  const acquisition = obj(data['acquisition']) ?? {};
  const activity = obj(data['activity']) ?? {};
  const pick = (key: string): unknown => acquisition[key] ?? params[key] ?? identity[key];
  const firstSeen = text(activity['visitorFirstSeenAt']) ?? text(activity['firstVisitAt']);
  const firstSeenAt = firstSeen === null ? null : new Date(firstSeen);
  return {
    visitorId,
    referrerDomain: referrerDomainOf(pick('referrer') ?? pick('ref')),
    utmSource: text(pick('utm_source'), 100)?.toLowerCase() ?? null,
    utmMedium: text(pick('utm_medium'), 100)?.toLowerCase() ?? null,
    utmCampaign: text(pick('utm_campaign'), 200) ?? null,
    country: text(identity['country'], 2)?.toUpperCase() ?? null,
    firstSeenAt: firstSeenAt && !Number.isNaN(firstSeenAt.getTime()) ? firstSeenAt : null,
  };
}

function describe(status: number): { kind: DataFastErrorKind; message: string } {
  if (status === 401 || status === 403) {
    return {
      kind: 'auth',
      message:
        'DataFast did not accept the key. It may have been deleted; connect a new website API key.',
    };
  }
  if (status === 429) {
    return { kind: 'rate', message: 'DataFast asked us to slow down; the next run will continue.' };
  }
  if (status >= 500) {
    return {
      kind: 'network',
      message: `DataFast had a problem (${status}); the next run will retry.`,
    };
  }
  return { kind: 'other', message: `DataFast refused a request (${status}).` };
}

export function createDataFastHttp(options: DataFastHttpOptions): DataFastHttp {
  const base = (options.baseUrl ?? DATAFAST_API_BASE).replace(/\/+$/, '');
  if (base !== DATAFAST_API_BASE && !options.allowTestBase) {
    throw new DataFastRequestError(
      'other',
      null,
      'Refusing to send a DataFast key to a host that is not DataFast.',
    );
  }
  const doFetch = options.fetch ?? fetch;
  return {
    async visitor(visitorId: string): Promise<DataFastVisitor | null> {
      if (!isDataFastVisitorId(visitorId)) {
        throw new DataFastRequestError('other', null, 'Refusing an unexpected visitor id.');
      }
      let response: Response;
      try {
        response = await doFetch(`${base}/api/v1/visitors/${visitorId}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${options.apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(DATAFAST_REQUEST_TIMEOUT_MS),
        });
      } catch {
        // The error may hold the request, and the request holds the key.
        throw new DataFastRequestError(
          'network',
          null,
          'Could not reach DataFast; the next run will retry.',
        );
      }
      if (response.status === 404) return null;
      if (!response.ok) {
        const { kind, message } = describe(response.status);
        throw new DataFastRequestError(kind, response.status, message);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new DataFastRequestError(
          'other',
          response.status,
          'DataFast sent an answer we could not read.',
        );
      }
      return parseVisitor(visitorId, body);
    },
  };
}
