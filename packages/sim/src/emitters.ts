import type { MessageInput } from '@dripmetric/catalog';
import type { SimMessage } from './types.js';

/**
 * Payload emitters for the no-code feeds (brief section 10: "every integration
 * path").
 *
 * M12 builds the adapters that read these. Generating the payloads here means the
 * adapters can be tested against the SAME journeys the native SDK path uses, so
 * "produces the same canonical events" is a real comparison rather than two
 * hand-written fixtures that happen to agree.
 */

/** Our own `/v1/batch` shape. */
export function toNativeBatch(messages: readonly SimMessage[]): { batch: MessageInput[] } {
  return { batch: messages.map((m) => m.message) };
}

/**
 * Segment's Webhooks (Actions) destination. It forwards a batched array of
 * Segment-shaped messages; verify the exact shape against Segment's docs at M12.
 */
export function toSegmentBatch(messages: readonly SimMessage[]): unknown {
  return messages.map((m) => ({
    type: m.message.type,
    messageId: m.message.messageId,
    timestamp: m.message.timestamp,
    sentAt: m.message.sentAt,
    userId: m.message.userId,
    anonymousId: m.message.anonymousId,
    ...(m.message.type === 'track'
      ? { event: m.message.event, properties: m.message.properties }
      : {}),
    ...(m.message.type === 'page'
      ? { name: m.message.name, properties: m.message.properties }
      : {}),
    ...(m.message.type === 'identify' ? { traits: m.message.traits } : {}),
    ...(m.message.type === 'group' ? { groupId: m.message.groupId, traits: m.message.traits } : {}),
    context: m.message.context,
    // Segment stamps its own write key and source id on forwarded payloads.
    writeKey: 'segment-source-write-key',
    receivedAt: m.at.toISOString(),
  }));
}

/**
 * RudderStack's HTTP Webhook destination. Nearly identical to Segment's, which is
 * why one parser with small differences serves both (brief section 5).
 */
export function toRudderStackBatch(messages: readonly SimMessage[]): unknown {
  return {
    batch: messages.map((m) => ({
      type: m.message.type,
      messageId: m.message.messageId,
      originalTimestamp: m.message.timestamp,
      sentAt: m.message.sentAt,
      userId: m.message.userId,
      anonymousId: m.message.anonymousId,
      ...(m.message.type === 'track'
        ? { event: m.message.event, properties: m.message.properties }
        : {}),
      ...(m.message.type === 'page'
        ? { name: m.message.name, properties: m.message.properties }
        : {}),
      ...(m.message.type === 'identify' ? { traits: m.message.traits } : {}),
      ...(m.message.type === 'group'
        ? { groupId: m.message.groupId, traits: m.message.traits }
        : {}),
      context: { ...m.message.context, library: { name: 'rudder-sdk-js', version: '3.0.0' } },
      channel: 'web',
    })),
  };
}

/**
 * PostHog's webhook destination, which has its own shape. An adapter must filter to
 * an allow-list, because autocapture would otherwise flood us (brief section 5).
 */
export function toPostHogEvents(messages: readonly SimMessage[]): unknown[] {
  return messages
    .filter((m) => m.message.type === 'track' || m.message.type === 'page')
    .map((m) => ({
      event:
        m.message.type === 'page'
          ? '$pageview'
          : m.message.type === 'track'
            ? m.message.event
            : 'unknown',
      distinct_id: m.message.userId ?? m.message.anonymousId,
      timestamp: m.message.timestamp,
      uuid: m.message.messageId,
      properties: {
        ...(m.message.type === 'track' || m.message.type === 'page' ? m.message.properties : {}),
        $current_url: `https://app.example.com${(m.message.context?.page?.path as string) ?? '/'}`,
        $browser: 'Chrome',
        $os: 'Mac OS X',
        $lib: 'posthog-js',
        $session_id: m.message.context?.sessionId,
        // Autocapture noise the allow-list must drop.
        ...(m.message.type === 'page' ? { $autocapture: false } : {}),
      },
    }));
}

/** Autocapture events PostHog would forward that we must drop and count (M12). */
export function postHogAutocaptureNoise(count: number): unknown[] {
  return Array.from({ length: count }, (_, i) => ({
    event: '$autocapture',
    distinct_id: `anon_noise_${i}`,
    timestamp: new Date(Date.UTC(2026, 5, 10, 12, 0, i % 60)).toISOString(),
    uuid: `posthog-noise-${i}`,
    properties: { $event_type: 'click', $el_text: 'Save', $lib: 'posthog-js' },
  }));
}

/** The catalog's billing events the simulator emits, which a Stripe account would hold instead. */
export const STRIPE_OWNED_SIM_EVENTS = ['Subscription Started', 'Trial Started'] as const;

export function isStripeOwned(message: SimMessage): boolean {
  return (
    message.message.type === 'track' &&
    (STRIPE_OWNED_SIM_EVENTS as readonly string[]).includes(message.message.event)
  );
}

/** What a Stripe account adds to, so the emitter does not depend on the fake's module. */
export interface StripeAccountSink {
  addEvent(type: string, object: Record<string, unknown>, created: number): unknown;
  invoices: Record<string, unknown>[];
  subscriptions: Record<string, unknown>[];
}

/**
 * The same journeys, as a Stripe account would record them (M15).
 *
 * Each `Subscription Started` the founder's webhook would have sent becomes the paid
 * invoice Stripe holds, and each `Trial Started` the trialing subscription — in
 * Stripe's CURRENT shape, with the founder's user id on the subscription's metadata
 * the way our setup kit writes it. The Stripe sync then has to rebuild the same
 * events from these, which is what makes the comparison in stripe.test.ts real.
 */
export function toStripeAccount(
  messages: readonly SimMessage[],
  stripe: StripeAccountSink,
): number {
  const customers = new Map<string, number>();
  const customerOf = (userId: string) => {
    if (!customers.has(userId)) customers.set(userId, customers.size + 1);
    return `cus_sim${customers.get(userId)}`;
  };
  let written = 0;

  for (const sim of messages) {
    if (!isStripeOwned(sim) || sim.message.type !== 'track') continue;
    const userId = sim.message.userId;
    if (!userId) continue;
    const customer = customerOf(userId);
    const created = Math.floor(new Date(sim.message.timestamp ?? sim.at).getTime() / 1000);
    const props = (sim.message.properties ?? {}) as Record<string, unknown>;
    const subscription = `sub_${customer.slice(4)}`;

    if (sim.message.event === 'Subscription Started') {
      const invoice = {
        id: `in_${customer.slice(4)}_1`,
        object: 'invoice',
        customer,
        status: 'paid',
        amount_paid: props['amount'],
        amount_due: props['amount'],
        currency: props['currency'],
        attempt_count: 1,
        billing_reason: 'subscription_create',
        created,
        status_transitions: { paid_at: created },
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription, metadata: { userId } },
        },
        lines: {
          data: [
            {
              price: {
                id: 'price_pro',
                nickname: props['plan'],
                recurring: { interval: props['interval'] },
              },
            },
          ],
        },
      };
      stripe.invoices.push(invoice);
      stripe.addEvent('invoice.paid', invoice, created);
      written++;
    } else {
      const trialEnd = Math.floor(new Date(String(props['trialEndsAt'])).getTime() / 1000);
      const object = {
        id: subscription,
        object: 'subscription',
        customer,
        status: 'trialing',
        created,
        trial_start: created,
        trial_end: trialEnd,
        cancel_at_period_end: false,
        metadata: { userId },
        items: { data: [{ quantity: 1, price: { id: 'price_trial', nickname: props['plan'] } }] },
      };
      stripe.subscriptions.push(object);
      stripe.addEvent('customer.subscription.created', object, created);
      written++;
    }
  }
  return written;
}
