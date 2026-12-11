/**
 * Stripe objects → the catalog's billing events (M15). Pure: no I/O, no clock.
 *
 * Every rule here turns ONE Stripe fact into at most a few canonical events, named
 * exactly as `packages/catalog/src/events.ts` names them — the catalog's own `job`
 * text already says which Stripe event each one comes from. No new event names
 * (settled decision 16).
 *
 * Two things make it more than a lookup table:
 *
 *  - **Stripe renders an event in the API version of its day.** In 2025 Stripe moved
 *    an invoice's subscription under `parent.subscription_details` and removed
 *    `invoice.subscription`, `invoice.charge` and `invoice.payment_intent`. An
 *    account's events from before and after that change sit side by side in the same
 *    list, so every reader below accepts both shapes.
 *  - **The same payment means different things at different times.** A paid invoice
 *    is "Subscription Started" the first time a customer pays more than zero,
 *    "Payment Recovered" after failed attempts, and "Subscription Renewed" otherwise.
 *    A declined card is "Checkout Payment Declined" while someone is trying to BECOME
 *    a customer and "Payment Failed" once they are one. `MappingState` carries that
 *    history through a run, oldest event first.
 */

import { isDataFastVisitorId } from '../datafast/client.js';

export type StripeObject = Record<string, unknown>;

export interface StripeEvent {
  id: string;
  type: string;
  /** Unix seconds. */
  created: number;
  api_version?: string | null;
  data: { object: StripeObject; previous_attributes?: StripeObject };
}

/** The event types the connector reads. Everything else is never requested. */
export const STRIPE_EVENT_TYPES = [
  'checkout.session.completed',
  'payment_intent.payment_failed',
  'invoice.paid',
  'invoice.payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.trial_will_end',
  'payment_method.attached',
  'charge.refunded',
  'charge.dispute.created',
] as const;

/**
 * How close a declined PaymentIntent must be to a failed invoice to lend it its
 * decline code. Stripe sends the two within seconds of each other; an hour is loose
 * enough for a slow retry and tight enough not to borrow a code from another day.
 */
export const DECLINE_PAIRING_WINDOW_SECONDS = 60 * 60;

export interface StripeFact {
  /**
   * Deterministic, and the same whichever path found the fact. A paid invoice read
   * from the Events API and the same invoice read from the invoice list produce the
   * same id, so the pipeline's ordinary dedupe makes the overlap harmless.
   */
  messageId: string;
  /** A canonical catalog event name. */
  event: string;
  at: Date;
  customerId: string | null;
  /** The founder's own user id, when Stripe carries it (client_reference_id or metadata.userId). */
  userIdHint: string | null;
  /** A dispute names its charge, not its customer; the sync looks the customer up. */
  chargeId?: string;
  properties: Record<string, string | number | boolean>;
  /** Person-level facts (trial dates), sent with the identity link. */
  traits?: Record<string, string | boolean>;
}

export interface MappingState {
  /** Customers known to have paid more than zero. */
  paid: Set<string>;
  /** The latest declined payment per customer: decline code and when (Unix seconds). */
  declines: Map<string, { code: string; at: number }>;
}

export function newMappingState(paid: Iterable<string> = []): MappingState {
  return { paid: new Set(paid), declines: new Map() };
}

// ---------------------------------------------------------------------------
// Readers that accept every shape Stripe has used
// ---------------------------------------------------------------------------

function obj(value: unknown): StripeObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as StripeObject)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A Stripe reference is an id string, or the whole object when it was expanded. */
export function idOf(value: unknown): string | null {
  return str(value) ?? str(obj(value)?.['id']);
}

function seconds(value: unknown): Date | null {
  const n = num(value);
  return n === null ? null : new Date(n * 1000);
}

function currencyOf(o: StripeObject): string | null {
  const c = str(o['currency']);
  return c ? c.toLowerCase() : null;
}

/**
 * The reasons Stripe's cancellation flow offers a customer (`cancellation_details.
 * feedback`), M25. Only these fixed values are kept: the customer's free-text comment
 * can name a person, so it is never read.
 */
export const STRIPE_CANCEL_FEEDBACK = [
  'customer_service',
  'low_quality',
  'missing_features',
  'other',
  'switched_service',
  'too_complex',
  'too_expensive',
  'unused',
] as const;

function cancellationFeedback(o: StripeObject): string | null {
  const value = str(obj(o['cancellation_details'])?.['feedback']);
  return value !== null && (STRIPE_CANCEL_FEEDBACK as readonly string[]).includes(value)
    ? value
    : null;
}

/** DataFast's visitor id from Checkout Session metadata (M25), when it is a real one. */
function dataFastVisitorOf(o: StripeObject): string | null {
  const value = str(obj(o['metadata'])?.['datafast_visitor_id']);
  return value !== null && isDataFastVisitorId(value) ? value.toLowerCase() : null;
}

/** `metadata.userId` (or `user_id`), the convention our setup kit writes. */
function metadataUserId(o: StripeObject): string | null {
  const metadata = obj(o['metadata']);
  return str(metadata?.['userId']) ?? str(metadata?.['user_id']);
}

/** The subscription an invoice belongs to: current shape first, then the pre-2025 one. */
export function invoiceSubscription(invoice: StripeObject): string | null {
  const details = obj(obj(invoice['parent'])?.['subscription_details']);
  return idOf(details?.['subscription']) ?? idOf(invoice['subscription']);
}

/** The metadata a subscription carried onto its invoice, in either shape. */
function invoiceSubscriptionMetadataUserId(invoice: StripeObject): string | null {
  const details = obj(obj(invoice['parent'])?.['subscription_details']);
  const metadata = obj(details?.['metadata']) ?? obj(invoice['subscription_details'])?.['metadata'];
  const m = obj(metadata);
  return str(m?.['userId']) ?? str(m?.['user_id']);
}

interface PriceSummary {
  plan: string | null;
  interval: string | null;
}

/** A price's name and interval, from a price object or the older `plan` object. */
function priceSummary(price: StripeObject | null, plan: StripeObject | null): PriceSummary {
  const recurring = obj(price?.['recurring']);
  return {
    plan:
      str(price?.['nickname']) ??
      str(price?.['lookup_key']) ??
      idOf(price) ??
      str(plan?.['nickname']) ??
      idOf(plan),
    interval: str(recurring?.['interval']) ?? str(plan?.['interval']),
  };
}

/** The first line's price, in the 2025+ shape (`pricing.price_details`) or the older one. */
function invoicePrice(invoice: StripeObject): PriceSummary {
  const lines = obj(invoice['lines']);
  const first = obj((lines?.['data'] as unknown[] | undefined)?.[0]);
  if (!first) return { plan: null, interval: null };
  const details = obj(obj(first['pricing'])?.['price_details']);
  const fromDetails = str(details?.['price']);
  const summary = priceSummary(obj(first['price']), obj(first['plan']));
  return { plan: summary.plan ?? fromDetails, interval: summary.interval };
}

function subscriptionPrice(subscription: StripeObject): PriceSummary {
  const items = obj(subscription['items']);
  const first = obj((items?.['data'] as unknown[] | undefined)?.[0]);
  return priceSummary(obj(first?.['price']), obj(first?.['plan']) ?? obj(subscription['plan']));
}

function subscriptionQuantity(subscription: StripeObject): number | null {
  const items = obj(subscription['items']);
  const first = obj((items?.['data'] as unknown[] | undefined)?.[0]);
  return num(first?.['quantity']) ?? num(subscription['quantity']);
}

function withDefined(
  record: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean> {
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, string | number | boolean] => entry[1] !== null,
    ),
  );
}

// ---------------------------------------------------------------------------
// One paid invoice, whichever path found it
// ---------------------------------------------------------------------------

/**
 * A paid invoice, read either from an `invoice.paid` event or from the invoice list.
 * Zero-amount invoices (a trial's first invoice) are not payments and map to nothing —
 * the catalog is explicit that trials create zero-amount invoices.
 */
export function mapPaidInvoice(invoice: StripeObject, at: Date, state: MappingState): StripeFact[] {
  const amount = num(invoice['amount_paid']);
  const id = str(invoice['id']);
  if (!id || amount === null || amount <= 0) return [];
  const customerId = idOf(invoice['customer']);
  const currency = currencyOf(invoice);
  const userIdHint = invoiceSubscriptionMetadataUserId(invoice);
  const attempts = num(invoice['attempt_count']) ?? 1;

  let event: string;
  if (customerId === null || !state.paid.has(customerId)) {
    event = 'Subscription Started';
  } else if (attempts > 1) {
    event = 'Payment Recovered';
  } else {
    event = 'Subscription Renewed';
  }
  if (customerId !== null) state.paid.add(customerId);

  const price = invoicePrice(invoice);
  const properties =
    event === 'Subscription Started'
      ? withDefined({ plan: price.plan, amount, currency, interval: price.interval })
      : withDefined({ amount, currency });

  return [
    {
      messageId: `stripe:${id}:paid`,
      event,
      at,
      customerId,
      userIdHint,
      properties,
    },
  ];
}

// ---------------------------------------------------------------------------
// One subscription's history, for the list import (older than Stripe's event window)
// ---------------------------------------------------------------------------

/**
 * The facts a subscription object proves with exact timestamps: when its trial
 * started, when the trial ended (if it has), when it ended. Nothing is guessed — a
 * subscription object does not say when a payment failed, so the list import never
 * claims one.
 */
export function mapSubscriptionHistory(subscription: StripeObject, now: Date): StripeFact[] {
  const id = str(subscription['id']);
  if (!id) return [];
  const customerId = idOf(subscription['customer']);
  const userIdHint = metadataUserId(subscription);
  const price = subscriptionPrice(subscription);
  const facts: StripeFact[] = [];

  const trialStart = seconds(subscription['trial_start']);
  const trialEnd = seconds(subscription['trial_end']);
  if (trialStart) {
    facts.push({
      messageId: `stripe:${id}:trial-started`,
      event: 'Trial Started',
      at: trialStart,
      customerId,
      userIdHint,
      properties: withDefined({ plan: price.plan, trialEndsAt: trialEnd?.toISOString() ?? null }),
      traits: withDefinedTraits({
        trialStartedAt: trialStart.toISOString(),
        trialEndsAt: trialEnd?.toISOString() ?? null,
      }),
    });
  }
  if (trialEnd && trialEnd.getTime() <= now.getTime()) {
    facts.push({
      messageId: `stripe:${id}:trial-ended`,
      event: 'Trial Ended',
      at: trialEnd,
      customerId,
      userIdHint,
      properties: {},
    });
  }
  const endedAt = seconds(subscription['ended_at']);
  if (endedAt) {
    facts.push({
      messageId: `stripe:${id}:cancelled`,
      event: 'Subscription Cancelled',
      at: endedAt,
      customerId,
      userIdHint,
      properties: withDefined({
        reason: str(obj(subscription['cancellation_details'])?.['reason']),
        feedback: cancellationFeedback(subscription),
      }),
    });
  }
  return facts;
}

function withDefinedTraits(record: Record<string, string | null>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter((entry): entry is [string, string] => entry[1] !== null),
  );
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/**
 * One Stripe event → zero or more facts. Call in order, oldest event first, with one
 * `MappingState` for the whole run.
 */
export function mapStripeEvent(event: StripeEvent, state: MappingState, now: Date): StripeFact[] {
  const o = event.data.object;
  const previous = event.data.previous_attributes ?? {};
  const at = new Date(event.created * 1000);

  switch (event.type) {
    case 'checkout.session.completed': {
      const amount = num(o['amount_total']);
      const id = str(o['id']);
      if (!id || amount === null || amount <= 0) return []; // a trial checkout is not a payment
      return [
        {
          messageId: `stripe:${id}:checkout-completed`,
          event: 'Checkout Completed',
          at,
          customerId: idOf(o['customer']),
          userIdHint: str(o['client_reference_id']) ?? metadataUserId(o),
          properties: withDefined({
            amount,
            currency: currencyOf(o),
            plan: str(o['mode']),
            datafastVisitorId: dataFastVisitorOf(o),
          }),
        },
      ];
    }

    case 'payment_intent.payment_failed': {
      const customerId = idOf(o['customer']);
      const error = obj(o['last_payment_error']);
      const code = str(error?.['decline_code']) ?? str(error?.['code']) ?? 'unknown';
      if (customerId !== null) state.declines.set(customerId, { code, at: event.created });
      // Once someone is a customer, the failed INVOICE is the fact (Payment Failed) and
      // this decline only lends it its code. Before that, this is the fact.
      if (customerId !== null && state.paid.has(customerId)) return [];
      return [
        {
          messageId: `stripe:${event.id}`,
          event: 'Checkout Payment Declined',
          at,
          customerId,
          userIdHint: metadataUserId(o),
          properties: withDefined({
            declineCode: code,
            amount: num(o['amount']),
            currency: currencyOf(o),
          }),
        },
      ];
    }

    case 'invoice.paid':
      return mapPaidInvoice(o, at, state);

    case 'invoice.payment_failed': {
      const id = str(o['id']);
      const amount = num(o['amount_due']);
      const customerId = idOf(o['customer']);
      if (!id || amount === null || amount <= 0) return [];
      // Before a first payment, the declined PaymentIntent already said it.
      if (customerId === null || !state.paid.has(customerId)) return [];
      const decline = state.declines.get(customerId);
      const code =
        decline && Math.abs(event.created - decline.at) <= DECLINE_PAIRING_WINDOW_SECONDS
          ? decline.code
          : null;
      const attempt = num(o['attempt_count']) ?? 1;
      return [
        {
          messageId: `stripe:${id}:failed:${attempt}`,
          event: 'Payment Failed',
          at,
          customerId,
          userIdHint: invoiceSubscriptionMetadataUserId(o),
          properties: withDefined({ declineCode: code, amount, currency: currencyOf(o), attempt }),
        },
      ];
    }

    case 'customer.subscription.created':
      // The trial's start is the only fact a new subscription proves by itself; its
      // first payment arrives as its own invoice.
      return mapSubscriptionHistory(o, now).filter((fact) => fact.event === 'Trial Started');

    case 'customer.subscription.updated': {
      const id = str(o['id']);
      if (!id) return [];
      const facts: StripeFact[] = [];
      const base = {
        at,
        customerId: idOf(o['customer']),
        userIdHint: metadataUserId(o),
      };

      if (previous['status'] === 'trialing' && o['status'] !== 'trialing') {
        facts.push({
          ...base,
          messageId: `stripe:${id}:trial-ended`,
          event: 'Trial Ended',
          properties: { paid: o['status'] === 'active' },
        });
      }
      if ('cancel_at_period_end' in previous) {
        if (o['cancel_at_period_end'] === true && previous['cancel_at_period_end'] === false) {
          facts.push({
            ...base,
            messageId: `stripe:${event.id}`,
            event: 'Cancellation Scheduled',
            properties: withDefined({
              effectiveAt:
                seconds(o['cancel_at'])?.toISOString() ??
                seconds(o['current_period_end'])?.toISOString() ??
                null,
            }),
          });
        } else if (
          o['cancel_at_period_end'] === false &&
          previous['cancel_at_period_end'] === true
        ) {
          facts.push({
            ...base,
            messageId: `stripe:${event.id}`,
            event: 'Cancellation Reversed',
            properties: {},
          });
        }
      }
      const before =
        previous['items'] !== undefined
          ? subscriptionQuantity(previous)
          : num(previous['quantity']);
      const after = subscriptionQuantity(o);
      if (before !== null && after !== null && before !== after) {
        facts.push({
          ...base,
          messageId: `stripe:${event.id}:seats`,
          event: 'Seats Changed',
          properties: { from: before, to: after },
        });
      }
      return facts;
    }

    case 'customer.subscription.deleted': {
      const id = str(o['id']);
      if (!id) return [];
      return [
        {
          messageId: `stripe:${id}:cancelled`,
          event: 'Subscription Cancelled',
          at,
          customerId: idOf(o['customer']),
          userIdHint: metadataUserId(o),
          properties: withDefined({
            reason: str(obj(o['cancellation_details'])?.['reason']),
            feedback: cancellationFeedback(o),
          }),
        },
      ];
    }

    case 'customer.subscription.trial_will_end': {
      const id = str(o['id']);
      const trialEnd = num(o['trial_end']);
      if (!id) return [];
      return [
        {
          messageId: `stripe:${id}:trial-ending`,
          event: 'Trial Ending Soon',
          at,
          customerId: idOf(o['customer']),
          userIdHint: metadataUserId(o),
          properties: withDefined({
            daysLeft:
              trialEnd === null
                ? null
                : Math.max(0, Math.round((trialEnd - event.created) / 86_400)),
          }),
        },
      ];
    }

    case 'payment_method.attached': {
      const customerId = idOf(o['customer']);
      if (customerId === null) return [];
      return [
        {
          messageId: `stripe:${event.id}`,
          event: 'Payment Method Added',
          at,
          customerId,
          userIdHint: null,
          properties: {},
        },
      ];
    }

    case 'charge.refunded': {
      const amount = num(o['amount_refunded']);
      if (amount === null || amount <= 0) return [];
      return [
        {
          messageId: `stripe:${event.id}`,
          event: 'Refund Issued',
          at,
          customerId: idOf(o['customer']),
          userIdHint: metadataUserId(o),
          properties: withDefined({ amount, currency: currencyOf(o) }),
        },
      ];
    }

    case 'charge.dispute.created': {
      const id = str(o['id']);
      if (!id) return [];
      const chargeId = idOf(o['charge']);
      return [
        {
          messageId: `stripe:${id}:dispute`,
          event: 'Dispute Opened',
          at,
          customerId: null,
          userIdHint: null,
          ...(chargeId ? { chargeId } : {}),
          properties: withDefined({ amount: num(o['amount']), currency: currencyOf(o) }),
        },
      ];
    }

    default:
      return [];
  }
}
