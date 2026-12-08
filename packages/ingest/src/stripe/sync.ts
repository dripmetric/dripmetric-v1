import {
  entitlements,
  founderBillingNamesBefore,
  limitOf,
  recordStripePoll,
  stripeCredentials,
  stripeCustomersWhoPaid,
  usersForStripeCustomers,
  withProject,
  type StripeCredentials,
} from '@dripmetric/db';
import { RETENTION_DAYS_FREE, type MessageResult } from '@dripmetric/catalog';
import { handleBatch } from '../handler.js';
import {
  eventsAfter,
  listAll,
  sortOldestFirst,
  STRIPE_API_VERSION,
  StripeRequestError,
  type StripeHttp,
} from './client.js';
import {
  mapPaidInvoice,
  mapStripeEvent,
  mapSubscriptionHistory,
  newMappingState,
  STRIPE_EVENT_TYPES,
  type MappingState,
  type StripeEvent,
  type StripeFact,
  type StripeObject,
} from './map.js';

/**
 * The Stripe sync (M15): one project, one run. Called by the worker every five
 * minutes for every project with a live Stripe connection.
 *
 * The first run imports history; every later run reads the events since the last
 * one. Both end the same way — Stripe facts become catalog messages and go through
 * `handleBatch`, the same entry point as the SDK and the Segment and PostHog feeds —
 * so dedupe, validation, rate limiting, identity and the audit trail are the
 * pipeline's own, not a second copy of them.
 */

/** How far back the first run reads (docs/build-plan.md M15). */
export const STRIPE_BACKFILL_DAYS = 90;
/**
 * How far back Stripe's Events API reaches. Stripe documents about 30 days; a day's
 * margin keeps the import from asking for events that have just aged out.
 */
export const STRIPE_EVENTS_WINDOW_DAYS = 29;
/** A guard against an account far bigger than a small business. Reaching it is logged. */
export const STRIPE_MAX_OBJECTS_PER_LIST = 20_000;
/** Messages per `handleBatch` call; the API's own limit is 1,000. */
export const STRIPE_SEND_BATCH = 500;
/** Lookups of "did this customer pay before?" per run, so one run stays bounded. */
export const STRIPE_MAX_PRIOR_PAYMENT_LOOKUPS = 500;
/** How long to wait when our own ingest rate limit says no, at most, per batch. */
const MAX_RATE_LIMIT_WAITS = 30;

const DAY_MS = 86_400_000;

export interface StripeSyncDeps {
  /** Builds a client for a key. The worker passes `createStripeHttp`; tests pass fakes. */
  http: (restrictedKey: string) => StripeHttp;
  sleep?: (ms: number) => Promise<void>;
}

export interface StripeSyncResult {
  ran: 'none' | 'backfill' | 'poll';
  ok: boolean;
  errorKind?: StripeRequestError['kind'];
  objectsRead: number;
  messagesSent: number;
  /** Messages the pipeline accepted (not duplicates or filtered). */
  accepted: number;
  unlinked: number;
  truncated: boolean;
}

interface Timed {
  at: number;
  /** Ties at the same millisecond keep the order they were collected in. */
  order: number;
  kind: 'event' | 'invoice' | 'fact';
  event?: StripeEvent;
  invoice?: StripeObject;
  fact?: StripeFact;
}

export async function runStripeSync(
  projectId: number,
  now: Date,
  deps: StripeSyncDeps,
): Promise<StripeSyncResult> {
  const credentials = await withProject(projectId, (db) => stripeCredentials(db));
  const result: StripeSyncResult = {
    ran: 'none',
    ok: true,
    objectsRead: 0,
    messagesSent: 0,
    accepted: 0,
    unlinked: 0,
    truncated: false,
  };
  if (!credentials) return result;

  if (credentials.apiKeyId === null) {
    await withProject(projectId, (db) =>
      recordStripePoll(db, credentials.sourceId, {
        at: now,
        ok: false,
        errorKind: 'other',
        error:
          'This project’s secret key was revoked, so Stripe data has nowhere to go. Connect Stripe again.',
      }),
    );
    return { ...result, ok: false, errorKind: 'other' };
  }

  const http = deps.http(credentials.restrictedKey);
  const backfill = credentials.connection.backfillState !== 'done';
  result.ran = backfill ? 'backfill' : 'poll';

  try {
    const collected = backfill
      ? await collectHistory(http, credentials, projectId, now)
      : await collectNewEvents(http, credentials, now);
    result.objectsRead = collected.objectsRead;
    result.truncated = collected.truncated;

    const facts = await mapTimeline(http, projectId, collected.timeline, now);
    const owned = await withProject(projectId, (db) =>
      founderBillingNamesBefore(db, credentials.connection.ownsBillingSince),
    );
    const since = credentials.connection.ownsBillingSince.getTime();
    // History the founder's own events already cover is not imported twice.
    const kept = facts.filter((fact) => !(owned.has(fact.event) && fact.at.getTime() < since));

    const sent = await sendFacts(projectId, credentials, kept, now, deps);
    result.messagesSent = sent.messages;
    result.accepted = sent.accepted;
    result.unlinked = sent.unlinked;

    await withProject(projectId, (db) =>
      recordStripePoll(db, credentials.sourceId, {
        at: now,
        ok: true,
        objectsRead: result.objectsRead,
        messagesSent: result.messagesSent,
        unlinked: result.unlinked,
        ...(collected.newestEventId ? { eventsCursor: collected.newestEventId } : {}),
        ...(backfill
          ? { backfill: { state: 'done' as const, from: collected.from, doneAt: now } }
          : {}),
      }),
    );
    return result;
  } catch (error) {
    if (!(error instanceof StripeRequestError)) throw error;
    await withProject(projectId, (db) =>
      recordStripePoll(db, credentials.sourceId, {
        at: now,
        ok: false,
        errorKind: error.kind,
        error: error.message,
        ...(backfill ? { backfill: { state: 'failed' as const } } : {}),
      }),
    );
    return { ...result, ok: false, errorKind: error.kind };
  }
}

// ---------------------------------------------------------------------------
// Reading Stripe
// ---------------------------------------------------------------------------

interface Collected {
  timeline: Timed[];
  objectsRead: number;
  truncated: boolean;
  newestEventId: string | null;
  from: Date;
}

/**
 * The first run: 90 days (or the plan's retention, if shorter), in two parts.
 *
 * The recent ~30 days come from the Events API, which has every fact with its exact
 * time — failures and declines included. The older part comes from the invoice and
 * subscription lists, which prove payments, trials and cancellations with exact
 * timestamps but never when a payment FAILED. That part of history therefore has no
 * failures in it, and the audit says so rather than guessing.
 */
async function collectHistory(
  http: StripeHttp,
  credentials: StripeCredentials,
  projectId: number,
  now: Date,
): Promise<Collected> {
  const retentionDays = await withProject(projectId, async (db) => {
    const plan = await entitlements(db);
    return limitOf(plan, 'retention_days') || RETENTION_DAYS_FREE;
  });
  // A day inside retention, so nothing imported is rejected as too old on arrival.
  const days = Math.min(STRIPE_BACKFILL_DAYS, retentionDays - 1);
  const from = new Date(now.getTime() - days * DAY_MS);
  const eventsFrom = new Date(
    Math.max(from.getTime(), now.getTime() - STRIPE_EVENTS_WINDOW_DAYS * DAY_MS),
  );
  const fromSeconds = Math.floor(from.getTime() / 1000);
  const eventsFromSeconds = Math.floor(eventsFrom.getTime() / 1000);

  const timeline: Timed[] = [];
  let order = 0;
  let objectsRead = 0;
  let truncated = false;

  if (eventsFrom.getTime() > from.getTime()) {
    const invoices = await listAll<StripeObject & { id: string }>(
      http,
      '/v1/invoices',
      { status: 'paid', 'created[gte]': fromSeconds },
      STRIPE_MAX_OBJECTS_PER_LIST,
    );
    objectsRead += invoices.items.length;
    truncated ||= invoices.truncated;
    for (const invoice of [...invoices.items].reverse()) {
      const paidAt = paidAtOf(invoice);
      if (paidAt === null || paidAt < from.getTime() || paidAt >= eventsFrom.getTime()) continue;
      timeline.push({ at: paidAt, order: order++, kind: 'invoice', invoice });
    }

    const subscriptions = await listAll<StripeObject & { id: string }>(
      http,
      '/v1/subscriptions',
      { status: 'all' },
      STRIPE_MAX_OBJECTS_PER_LIST,
    );
    objectsRead += subscriptions.items.length;
    truncated ||= subscriptions.truncated;
    for (const subscription of subscriptions.items) {
      for (const fact of mapSubscriptionHistory(subscription, now)) {
        const at = fact.at.getTime();
        if (at < from.getTime() || at >= eventsFrom.getTime()) continue;
        timeline.push({ at, order: order++, kind: 'fact', fact });
      }
    }
  }

  const events = await listAll<StripeEvent>(
    http,
    '/v1/events',
    { 'created[gte]': eventsFromSeconds, types: STRIPE_EVENT_TYPES },
    STRIPE_MAX_OBJECTS_PER_LIST,
  );
  objectsRead += events.items.length;
  truncated ||= events.truncated;
  for (const event of sortOldestFirst(events.items)) {
    timeline.push({ at: event.created * 1000, order: order++, kind: 'event', event });
  }

  timeline.sort((a, b) => a.at - b.at || a.order - b.order);
  return {
    timeline,
    objectsRead,
    truncated,
    // listAll is newest first, so the first item is the newest event read.
    newestEventId: events.items[0]?.id ?? null,
    from,
  };
}

/** Every later run: the events since the last one, oldest first. */
async function collectNewEvents(
  http: StripeHttp,
  credentials: StripeCredentials,
  now: Date,
): Promise<Collected> {
  const cursor = await cursorOf(credentials);
  let items: StripeEvent[];
  let truncated: boolean;
  if (cursor && cursor.startsWith('evt_')) {
    ({ items, truncated } = await eventsAfter<StripeEvent>(
      http,
      cursor,
      STRIPE_EVENT_TYPES,
      STRIPE_MAX_OBJECTS_PER_LIST,
    ));
  } else {
    // No event seen yet: read from the last successful run (or the import), with a
    // few minutes' overlap. Re-reading an event is harmless: its message id repeats.
    const since = credentials.connection.lastOkAt ?? credentials.connection.backfillDoneAt ?? now;
    const listed = await listAll<StripeEvent>(
      http,
      '/v1/events',
      {
        'created[gte]': Math.floor(since.getTime() / 1000) - 300,
        types: STRIPE_EVENT_TYPES,
      },
      STRIPE_MAX_OBJECTS_PER_LIST,
    );
    items = sortOldestFirst(listed.items);
    truncated = listed.truncated;
  }
  return {
    timeline: items.map((event, order) => ({
      at: event.created * 1000,
      order,
      kind: 'event',
      event,
    })),
    objectsRead: items.length,
    truncated,
    newestEventId: items.at(-1)?.id ?? null,
    from: now,
  };
}

async function cursorOf(credentials: StripeCredentials): Promise<string | null> {
  const row = await withProject(credentials.projectId, (db) =>
    db.maybeOne<{ events_cursor: string | null }>(
      `SELECT events_cursor FROM stripe_sync WHERE project_id = $1 AND source_id = $2`,
      [db.projectId, credentials.sourceId],
    ),
  );
  return row?.events_cursor ?? null;
}

function paidAtOf(invoice: StripeObject): number | null {
  const transitions = invoice['status_transitions'] as Record<string, unknown> | undefined;
  const paidAt = transitions?.['paid_at'];
  return typeof paidAt === 'number' ? paidAt * 1000 : null;
}

// ---------------------------------------------------------------------------
// Turning the timeline into facts
// ---------------------------------------------------------------------------

function customerOfTimed(item: Timed): string | null {
  const object = item.event?.data.object ?? item.invoice ?? null;
  const customer = object?.['customer'];
  if (typeof customer === 'string') return customer;
  if (customer && typeof customer === 'object') {
    const id = (customer as Record<string, unknown>)['id'];
    return typeof id === 'string' ? id : null;
  }
  return item.fact?.customerId ?? null;
}

function isPaidInvoice(item: Timed): StripeObject | null {
  if (item.kind === 'invoice') return item.invoice ?? null;
  if (item.kind === 'event' && item.event?.type === 'invoice.paid') return item.event.data.object;
  return null;
}

/**
 * Facts in time order, with one piece of memory the mapper cannot have on its own:
 * whether each customer had already paid before this timeline began.
 *
 * The project's own events answer that for customers it has seen pay. For anyone
 * else whose first payment in this run is NOT a subscription's first invoice, we ask
 * Stripe for one earlier paid invoice — otherwise a customer who first paid a year
 * ago would have their renewal miscounted as a new subscription.
 */
async function mapTimeline(
  http: StripeHttp,
  projectId: number,
  timeline: Timed[],
  now: Date,
): Promise<StripeFact[]> {
  const customers = [
    ...new Set(timeline.map(customerOfTimed).filter((c): c is string => c !== null)),
  ];
  const known = await withProject(projectId, (db) => stripeCustomersWhoPaid(db, customers));
  const state: MappingState = newMappingState(known);

  // First paid invoice per customer in this run, to decide who needs a lookup.
  const firstPaid = new Map<string, StripeObject>();
  for (const item of timeline) {
    const invoice = isPaidInvoice(item);
    const customer = customerOfTimed(item);
    if (invoice && customer && !firstPaid.has(customer)) firstPaid.set(customer, invoice);
  }
  let lookups = 0;
  for (const [customer, invoice] of firstPaid) {
    if (state.paid.has(customer)) continue;
    if (invoice['billing_reason'] === 'subscription_create') continue; // genuinely a first payment
    if (lookups >= STRIPE_MAX_PRIOR_PAYMENT_LOOKUPS) break;
    lookups++;
    const created =
      typeof invoice['created'] === 'number'
        ? invoice['created']
        : Math.floor(now.getTime() / 1000);
    const earlier = await http.get<{ data: StripeObject[] }>('/v1/invoices', {
      customer,
      status: 'paid',
      'created[lt]': created,
      limit: 10,
    });
    if (earlier.data.some((prior) => Number(prior['amount_paid'] ?? 0) > 0)) {
      state.paid.add(customer);
    }
  }

  const facts: StripeFact[] = [];
  for (const item of timeline) {
    if (item.kind === 'event' && item.event) facts.push(...mapStripeEvent(item.event, state, now));
    else if (item.kind === 'invoice' && item.invoice) {
      facts.push(...mapPaidInvoice(item.invoice, new Date(item.at), state));
    } else if (item.kind === 'fact' && item.fact) facts.push(item.fact);
  }

  // A dispute names its charge, not its customer.
  for (const fact of facts) {
    if (fact.customerId === null && fact.chargeId) {
      const charge = await http.get<StripeObject>(`/v1/charges/${fact.chargeId}`);
      const customer = charge['customer'];
      fact.customerId = typeof customer === 'string' ? customer : null;
    }
  }
  return facts;
}

// ---------------------------------------------------------------------------
// Sending them in
// ---------------------------------------------------------------------------

interface Sent {
  messages: number;
  accepted: number;
  unlinked: number;
}

/**
 * Facts → messages, then through `handleBatch` in batches.
 *
 * Who the payment belongs to, in order: the founder's own user id carried by Stripe
 * (`client_reference_id` or `metadata.userId`), then the person the founder already
 * tied to this Stripe customer with the `stripeCustomerId` trait. When either is
 * known, an identify comes first, linking the anonymous `stripe:<customer>` id to the
 * person — which also claims any earlier payments recorded before the link existed.
 * When neither is known, the payment still counts, against `stripe:<customer>`, and
 * is reported as unlinked.
 */
async function sendFacts(
  projectId: number,
  credentials: StripeCredentials,
  facts: readonly StripeFact[],
  now: Date,
  deps: StripeSyncDeps,
): Promise<Sent> {
  if (facts.length === 0) return { messages: 0, accepted: 0, unlinked: 0 };

  const customers = [
    ...new Set(facts.map((f) => f.customerId).filter((c): c is string => c !== null)),
  ];
  const fromTrait = await withProject(projectId, (db) => usersForStripeCustomers(db, customers));
  const links = new Map<string, string>();
  for (const [customer, user] of fromTrait) links.set(customer, user.externalId);
  for (const fact of facts) {
    if (fact.customerId && fact.userIdHint && !links.has(fact.customerId)) {
      links.set(fact.customerId, fact.userIdHint);
    }
  }

  const context = { library: { name: 'dripmetric-stripe', version: STRIPE_API_VERSION } };
  const messages: Record<string, unknown>[] = [];
  const linkedThisRun = new Set<string>();
  let unlinked = 0;

  for (const fact of facts) {
    const customer = fact.customerId;
    const userId = (customer ? links.get(customer) : undefined) ?? fact.userIdHint ?? undefined;
    const anonymousId = customer ? `stripe:${customer}` : undefined;

    if (userId && customer && (!linkedThisRun.has(customer) || fact.traits)) {
      linkedThisRun.add(customer);
      messages.push({
        type: 'identify',
        messageId: fact.traits
          ? `stripe:traits:${fact.messageId}`
          : `stripe:link:${customer}:${userId}`,
        timestamp: fact.at.toISOString(),
        userId,
        anonymousId,
        traits: { stripeCustomerId: customer, ...(fact.traits ?? {}) },
        context,
      });
    }

    if (!userId && !anonymousId) {
      // Nothing at all to attach it to (a dispute whose charge had no customer).
      unlinked++;
      continue;
    }
    if (!userId) unlinked++;

    messages.push({
      type: 'track',
      event: fact.event,
      messageId: fact.messageId,
      timestamp: fact.at.toISOString(),
      ...(userId ? { userId } : {}),
      ...(anonymousId ? { anonymousId } : {}),
      properties: fact.properties,
      context,
    });
  }

  let accepted = 0;
  for (let start = 0; start < messages.length; start += STRIPE_SEND_BATCH) {
    const batch = messages.slice(start, start + STRIPE_SEND_BATCH);
    accepted += await sendBatch(projectId, credentials, batch, now, deps);
  }
  return { messages: messages.length, accepted, unlinked };
}

async function sendBatch(
  projectId: number,
  credentials: StripeCredentials,
  batch: Record<string, unknown>[],
  now: Date,
  deps: StripeSyncDeps,
): Promise<number> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let waits = 0; ; waits++) {
    const response = await handleBatch(
      {
        body: JSON.stringify({ batch }),
        headers: { 'content-type': 'application/json' },
        source: 'stripe',
        receivedAt: now,
      },
      {
        resolvedKey: {
          apiKeyId: credentials.apiKeyId as string,
          projectId,
          kind: 'secret',
          mode: credentials.projectMode,
        },
      },
    );
    if (response.status === 429 && waits < MAX_RATE_LIMIT_WAITS) {
      // Our own ingest limit (docs/cost.md: 200/s with a 2,000 burst). Wait for the
      // bucket rather than drop history; the import is not in a hurry.
      const retryAfter = Number(response.headers?.['retry-after'] ?? 1);
      await sleep(Math.max(1, retryAfter) * 1000);
      continue;
    }
    if (response.status !== 200) {
      throw new StripeRequestError(
        'other',
        null,
        `Dripmetric's own ingest refused the Stripe data (${response.status}).`,
      );
    }
    // Payments accepted, not messages: an identify always answers "ok" (it writes no
    // event row, so there is nothing to be a duplicate of), and counting it would make
    // a run that changed nothing look like it changed something.
    const body = response.body as { results?: MessageResult[] };
    return (body.results ?? []).filter(
      (r, index) => r.status === 'ok' && batch[index]?.['type'] === 'track',
    ).length;
  }
}
