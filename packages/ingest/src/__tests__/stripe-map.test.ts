import { describe, expect, it } from 'vitest';
import { CATALOG_EVENTS_BY_NAME } from '@dripmetric/catalog';
import {
  DECLINE_PAIRING_WINDOW_SECONDS,
  invoiceSubscription,
  mapPaidInvoice,
  mapStripeEvent,
  mapSubscriptionHistory,
  newMappingState,
  type StripeEvent,
  type StripeObject,
} from '../stripe/map.js';

/**
 * Stripe objects → catalog events (M15). Pure, so every rule is a fixture.
 *
 * The fixtures come in Stripe's two shapes on purpose. Since the 2025 API versions an
 * invoice's subscription lives under `parent.subscription_details`; before, it was
 * `invoice.subscription`. One account's event list holds both, because Stripe renders
 * each event in the version that was current when it happened.
 */

const NOW = new Date('2026-12-06T12:00:00Z');
const T0 = Math.floor(new Date('2026-12-01T10:00:00Z').getTime() / 1000);

let seq = 0;
function event(
  type: string,
  object: StripeObject,
  created = T0,
  previous?: StripeObject,
): StripeEvent {
  seq += 1;
  return {
    id: `evt_${seq}`,
    type,
    created,
    data: { object, ...(previous ? { previous_attributes: previous } : {}) },
  };
}

/** A paid invoice in the CURRENT shape (2025+ API versions). */
function invoiceNow(overrides: StripeObject = {}): StripeObject {
  return {
    id: 'in_now',
    object: 'invoice',
    customer: 'cus_a',
    amount_paid: 4900,
    amount_due: 4900,
    currency: 'USD',
    attempt_count: 1,
    billing_reason: 'subscription_create',
    status_transitions: { paid_at: T0 },
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription: 'sub_a', metadata: { userId: 'user-a' } },
    },
    lines: {
      data: [{ pricing: { price_details: { price: 'price_pro' } } }],
    },
    ...overrides,
  };
}

/** The same invoice in the OLDER shape (before the 2025 change). */
function invoiceOld(overrides: StripeObject = {}): StripeObject {
  return {
    id: 'in_old',
    object: 'invoice',
    customer: 'cus_b',
    amount_paid: 1900,
    amount_due: 1900,
    currency: 'usd',
    attempt_count: 1,
    billing_reason: 'subscription_create',
    subscription: 'sub_b',
    subscription_details: { metadata: { userId: 'user-b' } },
    lines: {
      data: [{ price: { id: 'price_basic', nickname: 'Basic', recurring: { interval: 'month' } } }],
    },
    ...overrides,
  };
}

describe('invoices, in both of Stripe’s shapes', () => {
  it('reads the subscription from the current shape and the older one', () => {
    expect(invoiceSubscription(invoiceNow())).toBe('sub_a');
    expect(invoiceSubscription(invoiceOld())).toBe('sub_b');
    expect(invoiceSubscription({ subscription: { id: 'sub_expanded' } })).toBe('sub_expanded');
  });

  it('turns a first paid invoice into Subscription Started, with the person and the plan', () => {
    const state = newMappingState();
    const [fact] = mapStripeEvent(event('invoice.paid', invoiceNow()), state, NOW);
    expect(fact).toMatchObject({
      messageId: 'stripe:in_now:paid',
      event: 'Subscription Started',
      customerId: 'cus_a',
      userIdHint: 'user-a',
      properties: { amount: 4900, currency: 'usd', plan: 'price_pro' },
    });
    expect(state.paid.has('cus_a')).toBe(true);

    const [old] = mapStripeEvent(event('invoice.paid', invoiceOld()), newMappingState(), NOW);
    expect(old).toMatchObject({
      event: 'Subscription Started',
      userIdHint: 'user-b',
      properties: { amount: 1900, currency: 'usd', plan: 'Basic', interval: 'month' },
    });
  });

  it('ignores a zero-amount invoice — a trial is not a payment', () => {
    expect(
      mapStripeEvent(event('invoice.paid', invoiceNow({ amount_paid: 0 })), newMappingState(), NOW),
    ).toEqual([]);
  });

  it('calls the next payment a renewal, and one that needed retries a recovery', () => {
    const state = newMappingState(['cus_a']);
    const [renewal] = mapStripeEvent(event('invoice.paid', invoiceNow({ id: 'in_2' })), state, NOW);
    expect(renewal?.event).toBe('Subscription Renewed');
    expect(renewal?.properties).toEqual({ amount: 4900, currency: 'usd' });

    const [recovered] = mapStripeEvent(
      event('invoice.paid', invoiceNow({ id: 'in_3', attempt_count: 3 })),
      state,
      NOW,
    );
    expect(recovered?.event).toBe('Payment Recovered');
  });

  it('gives a paid invoice the same message id whichever path found it, so the overlap dedupes', () => {
    const fromEvent = mapStripeEvent(event('invoice.paid', invoiceNow()), newMappingState(), NOW);
    const fromList = mapPaidInvoice(invoiceNow(), new Date(T0 * 1000), newMappingState());
    expect(fromEvent[0]?.messageId).toBe(fromList[0]?.messageId);
  });
});

describe('declined cards', () => {
  const declined = (customer: string, created: number, code = 'insufficient_funds') =>
    event(
      'payment_intent.payment_failed',
      {
        id: 'pi_1',
        customer,
        amount: 4900,
        currency: 'usd',
        last_payment_error: { code: 'card_declined', decline_code: code },
      },
      created,
    );

  it('is Checkout Payment Declined while someone is trying to become a customer', () => {
    const [fact] = mapStripeEvent(declined('cus_new', T0), newMappingState(), NOW);
    expect(fact).toMatchObject({
      event: 'Checkout Payment Declined',
      customerId: 'cus_new',
      properties: { declineCode: 'insufficient_funds', amount: 4900, currency: 'usd' },
    });
  });

  it('lends its code to the failed invoice once they are a customer, and is not counted twice', () => {
    const state = newMappingState(['cus_a']);
    expect(mapStripeEvent(declined('cus_a', T0), state, NOW)).toEqual([]);
    const [failed] = mapStripeEvent(
      event('invoice.payment_failed', invoiceNow({ id: 'in_9', attempt_count: 1 }), T0 + 5),
      state,
      NOW,
    );
    expect(failed).toMatchObject({
      messageId: 'stripe:in_9:failed:1',
      event: 'Payment Failed',
      properties: { declineCode: 'insufficient_funds', amount: 4900, currency: 'usd', attempt: 1 },
    });
  });

  it('does not borrow a decline code from outside the pairing window', () => {
    const state = newMappingState(['cus_a']);
    mapStripeEvent(declined('cus_a', T0), state, NOW);
    const late = T0 + DECLINE_PAIRING_WINDOW_SECONDS + 1;
    const [failed] = mapStripeEvent(
      event('invoice.payment_failed', invoiceNow({ id: 'in_10' }), late),
      state,
      NOW,
    );
    expect(failed?.properties['declineCode']).toBeUndefined();
  });

  it('leaves a first invoice failure to the declined PaymentIntent that already said it', () => {
    expect(
      mapStripeEvent(event('invoice.payment_failed', invoiceNow()), newMappingState(), NOW),
    ).toEqual([]);
  });
});

describe('checkout, trials, cancellations, seats, refunds and disputes', () => {
  it('ties a completed checkout to the founder’s user through client_reference_id', () => {
    const [fact] = mapStripeEvent(
      event('checkout.session.completed', {
        id: 'cs_1',
        customer: 'cus_c',
        client_reference_id: 'user-c',
        amount_total: 2900,
        currency: 'eur',
        mode: 'subscription',
      }),
      newMappingState(),
      NOW,
    );
    expect(fact).toMatchObject({
      event: 'Checkout Completed',
      userIdHint: 'user-c',
      properties: { amount: 2900, currency: 'eur', plan: 'subscription' },
    });
    expect(
      mapStripeEvent(
        event('checkout.session.completed', { id: 'cs_2', amount_total: 0 }),
        newMappingState(),
        NOW,
      ),
    ).toEqual([]);
  });

  it('carries DataFast’s visitor id from checkout metadata, and only a real one (M25)', () => {
    const checkout = (metadata: StripeObject) =>
      mapStripeEvent(
        event('checkout.session.completed', {
          id: `cs_df_${seq}`,
          customer: 'cus_d',
          amount_total: 900,
          currency: 'usd',
          metadata,
        }),
        newMappingState(),
        NOW,
      )[0];
    expect(
      checkout({ datafast_visitor_id: 'A3AB2331-989F-4CFA-91C6-2461C9E3C6BD' })?.properties,
    ).toMatchObject({ datafastVisitorId: 'a3ab2331-989f-4cfa-91c6-2461c9e3c6bd' });
    expect(checkout({ datafast_visitor_id: '<script>' })?.properties).not.toHaveProperty(
      'datafastVisitorId',
    );
    expect(checkout({})?.properties).not.toHaveProperty('datafastVisitorId');
  });

  it('keeps the reason picked in Stripe’s cancellation flow, never the comment (M25)', () => {
    const cancelled = (details: StripeObject) =>
      mapStripeEvent(
        event('customer.subscription.deleted', {
          id: `sub_c_${seq}`,
          customer: 'cus_c',
          metadata: { userId: 'user-c' },
          cancellation_details: details,
        }),
        newMappingState(),
        NOW,
      )[0];
    const fact = cancelled({
      reason: 'cancellation_requested',
      feedback: 'too_expensive',
      comment: 'I am Jane Doe, jane@example.com',
    });
    expect(fact?.properties).toEqual({
      reason: 'cancellation_requested',
      feedback: 'too_expensive',
    });
    expect(JSON.stringify(fact)).not.toContain('jane');
    expect(cancelled({ feedback: 'made_up' })?.properties).not.toHaveProperty('feedback');
  });

  const subscription = (overrides: StripeObject = {}): StripeObject => ({
    id: 'sub_t',
    customer: 'cus_t',
    status: 'trialing',
    trial_start: T0,
    trial_end: T0 + 14 * 86_400,
    cancel_at_period_end: false,
    metadata: { userId: 'user-t' },
    items: {
      data: [{ quantity: 3, price: { id: 'price_team', recurring: { interval: 'month' } } }],
    },
    ...overrides,
  });

  it('starts a trial with its dates as traits for the person', () => {
    const [fact] = mapStripeEvent(
      event('customer.subscription.created', subscription()),
      newMappingState(),
      NOW,
    );
    expect(fact).toMatchObject({
      messageId: 'stripe:sub_t:trial-started',
      event: 'Trial Started',
      userIdHint: 'user-t',
      properties: { plan: 'price_team' },
    });
    expect(fact?.traits).toEqual({
      trialStartedAt: new Date(T0 * 1000).toISOString(),
      trialEndsAt: new Date((T0 + 14 * 86_400) * 1000).toISOString(),
    });
  });

  it('ends a trial, schedules and reverses a cancellation, and changes seats', () => {
    const ended = mapStripeEvent(
      event('customer.subscription.updated', subscription({ status: 'active' }), T0, {
        status: 'trialing',
      }),
      newMappingState(),
      NOW,
    );
    expect(ended.map((f) => [f.event, f.properties])).toEqual([['Trial Ended', { paid: true }]]);

    const scheduled = mapStripeEvent(
      event(
        'customer.subscription.updated',
        subscription({ status: 'active', cancel_at_period_end: true, cancel_at: T0 + 86_400 }),
        T0,
        { cancel_at_period_end: false },
      ),
      newMappingState(),
      NOW,
    );
    expect(scheduled[0]?.event).toBe('Cancellation Scheduled');
    expect(scheduled[0]?.properties['effectiveAt']).toBe(
      new Date((T0 + 86_400) * 1000).toISOString(),
    );

    const reversed = mapStripeEvent(
      event('customer.subscription.updated', subscription({ status: 'active' }), T0, {
        cancel_at_period_end: true,
      }),
      newMappingState(),
      NOW,
    );
    expect(reversed[0]?.event).toBe('Cancellation Reversed');

    const seats = mapStripeEvent(
      event('customer.subscription.updated', subscription({ status: 'active' }), T0, {
        items: { data: [{ quantity: 2 }] },
      }),
      newMappingState(),
      NOW,
    );
    expect(seats.map((f) => [f.event, f.properties])).toEqual([
      ['Seats Changed', { from: 2, to: 3 }],
    ]);
  });

  it('records the end of a subscription and the reason Stripe gives', () => {
    const [fact] = mapStripeEvent(
      event(
        'customer.subscription.deleted',
        subscription({ cancellation_details: { reason: 'payment_failed' } }),
      ),
      newMappingState(),
      NOW,
    );
    expect(fact).toMatchObject({
      event: 'Subscription Cancelled',
      properties: { reason: 'payment_failed' },
    });
  });

  it('counts the days left when a trial is about to end', () => {
    const [fact] = mapStripeEvent(
      event('customer.subscription.trial_will_end', subscription({ trial_end: T0 + 3 * 86_400 })),
      newMappingState(),
      NOW,
    );
    expect(fact).toMatchObject({ event: 'Trial Ending Soon', properties: { daysLeft: 3 } });
  });

  it('records refunds and disputes in minor units, and leaves a dispute’s customer to be looked up', () => {
    const [refund] = mapStripeEvent(
      event('charge.refunded', {
        id: 'ch_1',
        customer: 'cus_r',
        amount_refunded: 1500,
        currency: 'gbp',
      }),
      newMappingState(),
      NOW,
    );
    expect(refund).toMatchObject({
      event: 'Refund Issued',
      properties: { amount: 1500, currency: 'gbp' },
    });

    const [dispute] = mapStripeEvent(
      event('charge.dispute.created', {
        id: 'dp_1',
        charge: 'ch_1',
        amount: 4900,
        currency: 'usd',
      }),
      newMappingState(),
      NOW,
    );
    expect(dispute).toMatchObject({ event: 'Dispute Opened', customerId: null, chargeId: 'ch_1' });
  });

  it('maps nothing for an event type it does not know', () => {
    expect(
      mapStripeEvent(event('customer.updated', { id: 'cus_x' }), newMappingState(), NOW),
    ).toEqual([]);
  });
});

describe('history from the subscription list', () => {
  it('claims only what the object proves, with exact times: trial start, trial end, the end', () => {
    const facts = mapSubscriptionHistory(
      {
        id: 'sub_h',
        customer: 'cus_h',
        trial_start: T0 - 30 * 86_400,
        trial_end: T0 - 16 * 86_400,
        ended_at: T0 - 2 * 86_400,
      },
      NOW,
    );
    expect(facts.map((f) => f.event)).toEqual([
      'Trial Started',
      'Trial Ended',
      'Subscription Cancelled',
    ]);
    expect(facts.every((f) => f.messageId.startsWith('stripe:sub_h:'))).toBe(true);
  });

  it('does not end a trial that is still running', () => {
    const facts = mapSubscriptionHistory(
      { id: 'sub_r', trial_start: T0, trial_end: T0 + 86_400 * 30 },
      NOW,
    );
    expect(facts.map((f) => f.event)).toEqual(['Trial Started']);
  });
});

describe('the catalog', () => {
  it('receives only real catalog event names, all of them billing events', () => {
    const state = newMappingState(['cus_a']);
    const facts = [
      ...mapStripeEvent(event('invoice.paid', invoiceNow()), newMappingState(), NOW),
      ...mapStripeEvent(event('invoice.paid', invoiceNow({ id: 'in_r' })), state, NOW),
      ...mapStripeEvent(
        event('invoice.paid', invoiceNow({ id: 'in_rec', attempt_count: 2 })),
        state,
        NOW,
      ),
      ...mapStripeEvent(event('invoice.payment_failed', invoiceNow({ id: 'in_f' })), state, NOW),
      ...mapStripeEvent(
        event('payment_intent.payment_failed', {
          id: 'pi',
          customer: 'cus_z',
          last_payment_error: { code: 'x' },
        }),
        newMappingState(),
        NOW,
      ),
      ...mapStripeEvent(
        event('checkout.session.completed', { id: 'cs', amount_total: 1 }),
        state,
        NOW,
      ),
      ...mapStripeEvent(
        event('payment_method.attached', { id: 'pm', customer: 'cus_a' }),
        state,
        NOW,
      ),
      ...mapSubscriptionHistory(
        { id: 's', trial_start: T0 - 99, trial_end: T0, ended_at: T0 },
        NOW,
      ),
    ];
    expect(facts.length).toBeGreaterThanOrEqual(9);
    for (const fact of facts) {
      const entry = CATALOG_EVENTS_BY_NAME.get(fact.event);
      expect(entry, fact.event).toBeDefined();
      expect(entry?.arrival, fact.event).toBe('billing');
    }
  });
});
