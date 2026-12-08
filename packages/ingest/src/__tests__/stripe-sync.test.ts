import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SOURCES } from '@dripmetric/catalog';
import { connectStripe, stripeConnection, withProject } from '@dripmetric/db';
import { createStripeHttp } from '../stripe/client.js';
import { runStripeSync, type StripeSyncDeps } from '../stripe/sync.js';
import {
  adminClient,
  ensureMigrated,
  newFixture,
  postBatch,
  resetData,
  type Fixture,
} from './helpers.js';
import { fakeStripe, type FakeStripe } from '../stripe/fake.js';

/**
 * The Stripe sync end to end (M15): a seeded Stripe account, the real pipeline, the
 * real database. What it proves is the build plan's exit checks — history arrives
 * as the catalog's own events, linked to people where Stripe says who they are; a
 * second read changes nothing; the founder's own payment events are never counted
 * twice; and a revoked key stops the sync without leaking the key anywhere.
 */

const KEY = 'rk_test_syncfixture';
const NOW = new Date('2026-12-06T12:00:00Z');
const DAY = 86_400;
const now = Math.floor(NOW.getTime() / 1000);
const ago = (days: number) => now - Math.round(days * DAY);
const STRIPE_SOURCE = SOURCES.indexOf('stripe');

function deps(stripe: FakeStripe): StripeSyncDeps {
  return {
    http: (apiKey) => createStripeHttp({ apiKey, fetch: stripe.fetch, sleep: async () => {} }),
    sleep: async () => {},
  };
}

async function connect(fixture: Fixture, at: Date = NOW): Promise<void> {
  await withProject(fixture.project.live.id, (db) => connectStripe(db, KEY, null, at));
}

interface Row {
  event: string;
  person: string;
  props: Record<string, unknown> | null;
  source: number;
  occurred_at: Date;
}

/** Every stored event with its canonical name and who it belongs to. */
async function stored(projectId: number): Promise<Row[]> {
  const client = await adminClient();
  try {
    const { rows } = await client.query<Row>(
      `SELECT n.canonical AS event,
              COALESCE(u.external_id, av.anonymous_id) AS person,
              e.props, e.source, e.occurred_at
         FROM events e
         JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
         LEFT JOIN end_users u ON u.project_id = e.project_id AND u.user_key = e.user_key
         LEFT JOIN anonymous_visitors av ON av.project_id = e.project_id AND av.anon_key = e.anon_key
        WHERE e.project_id = $1
        ORDER BY e.occurred_at, n.canonical`,
      [projectId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

const pairs = (rows: Row[]) => rows.map((r) => `${r.event} · ${r.person}`);

/** The scenario every test starts from: five customers, five stories. */
function seed(stripe: FakeStripe): void {
  // cus_a: checks out (linked by client_reference_id), pays, and later disputes.
  stripe.addEvent(
    'checkout.session.completed',
    {
      id: 'cs_a',
      customer: 'cus_a',
      client_reference_id: 'user-a',
      amount_total: 4900,
      currency: 'usd',
      mode: 'subscription',
    },
    ago(10),
  );
  stripe.addEvent(
    'invoice.paid',
    {
      id: 'in_a1',
      customer: 'cus_a',
      amount_paid: 4900,
      amount_due: 4900,
      currency: 'usd',
      attempt_count: 1,
      billing_reason: 'subscription_create',
      created: ago(10),
      status: 'paid',
      status_transitions: { paid_at: ago(10) },
      parent: { subscription_details: { subscription: 'sub_a' } },
    },
    ago(10),
  );
  stripe.charges.set('ch_a', { id: 'ch_a', customer: 'cus_a' });
  stripe.addEvent(
    'charge.dispute.created',
    { id: 'dp_a', charge: 'ch_a', amount: 4900, currency: 'usd' },
    ago(2),
  );

  // cus_b: tries to pay, the bank says no. Nobody told Stripe who they are.
  stripe.addEvent(
    'payment_intent.payment_failed',
    {
      id: 'pi_b',
      customer: 'cus_b',
      amount: 4900,
      currency: 'usd',
      last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds' },
    },
    ago(5),
  );

  // cus_c: paid 60 days ago (older than Stripe's event window: list only), then a
  // renewal that failed and was recovered two days later (inside the window).
  stripe.invoices.push({
    id: 'in_c1',
    customer: 'cus_c',
    amount_paid: 2900,
    currency: 'usd',
    attempt_count: 1,
    status: 'paid',
    billing_reason: 'subscription_create',
    created: ago(60),
    status_transitions: { paid_at: ago(60) },
    subscription: 'sub_c',
  });
  stripe.addEvent(
    'payment_intent.payment_failed',
    {
      id: 'pi_c',
      customer: 'cus_c',
      amount: 2900,
      currency: 'usd',
      last_payment_error: { decline_code: 'expired_card' },
    },
    ago(20),
  );
  stripe.addEvent(
    'invoice.payment_failed',
    {
      id: 'in_c2',
      customer: 'cus_c',
      amount_due: 2900,
      currency: 'usd',
      attempt_count: 1,
      billing_reason: 'subscription_cycle',
      subscription: 'sub_c',
    },
    ago(20) + 60,
  );
  stripe.addEvent(
    'invoice.paid',
    {
      id: 'in_c2',
      customer: 'cus_c',
      amount_paid: 2900,
      currency: 'usd',
      attempt_count: 2,
      billing_reason: 'subscription_cycle',
      created: ago(20),
      status: 'paid',
      status_transitions: { paid_at: ago(18) },
      subscription: 'sub_c',
    },
    ago(18),
  );

  // cus_d: a trial, with the founder's user id on the subscription's metadata.
  stripe.addEvent(
    'customer.subscription.created',
    {
      id: 'sub_d',
      customer: 'cus_d',
      status: 'trialing',
      trial_start: ago(12),
      trial_end: ago(-2),
      metadata: { userId: 'user-d' },
    },
    ago(12),
  );

  // cus_e: first paid 200 days ago, long before anything we import; renews now. Its
  // renewal must NOT be miscounted as a new subscription.
  stripe.invoices.push({
    id: 'in_e1',
    customer: 'cus_e',
    amount_paid: 2900,
    currency: 'usd',
    attempt_count: 1,
    status: 'paid',
    billing_reason: 'subscription_create',
    created: ago(200),
    status_transitions: { paid_at: ago(200) },
  });
  stripe.addEvent(
    'invoice.paid',
    {
      id: 'in_e7',
      customer: 'cus_e',
      amount_paid: 2900,
      currency: 'usd',
      attempt_count: 1,
      billing_reason: 'subscription_cycle',
      created: ago(3),
      status: 'paid',
      status_transitions: { paid_at: ago(3) },
    },
    ago(3),
  );
}

beforeAll(async () => {
  await ensureMigrated();
});

beforeEach(async () => {
  await resetData();
});

describe('the first read: 90 days of history', () => {
  it('arrives as catalog events, tied to people where Stripe says who they are', async () => {
    const fixture = await newFixture();
    const stripe = fakeStripe(KEY);
    seed(stripe);
    await connect(fixture);

    const result = await runStripeSync(fixture.project.live.id, NOW, deps(stripe));
    expect(result).toMatchObject({ ran: 'backfill', ok: true, truncated: false });

    const rows = await stored(fixture.project.live.id);
    expect(rows.every((r) => r.source === STRIPE_SOURCE)).toBe(true);
    expect(pairs(rows)).toEqual([
      'Subscription Started · stripe:cus_c', // 60 days ago, from the invoice list
      'Payment Failed · stripe:cus_c',
      'Payment Recovered · stripe:cus_c',
      'Trial Started · user-d',
      'Checkout Completed · user-a',
      'Subscription Started · user-a',
      'Checkout Payment Declined · stripe:cus_b',
      'Subscription Renewed · stripe:cus_e', // not "Started": it paid 200 days ago
      'Dispute Opened · user-a', // the dispute's customer, looked up from its charge
    ]);

    const failed = rows.find((r) => r.event === 'Payment Failed');
    expect(failed?.props).toMatchObject({
      declineCode: 'expired_card',
      amount: 2900,
      currency: 'usd',
    });
    const declined = rows.find((r) => r.event === 'Checkout Payment Declined');
    expect(declined?.props).toMatchObject({ declineCode: 'insufficient_funds', amount: 4900 });

    const connection = await withProject(fixture.project.live.id, (db) => stripeConnection(db));
    expect(connection).toMatchObject({ backfillState: 'done', lastErrorKind: null });
    expect(connection?.unlinkedMessages).toBeGreaterThan(0);

    // The links are recorded for next time: the person now carries the Stripe id.
    const client = await adminClient();
    try {
      const { rows: people } = await client.query<{
        external_id: string;
        stripe_customer_id: string;
        trial_ends_at: Date | null;
      }>(
        `SELECT external_id, stripe_customer_id, trial_ends_at FROM end_users
          WHERE project_id = $1 ORDER BY external_id`,
        [fixture.project.live.id],
      );
      expect(people.map((p) => [p.external_id, p.stripe_customer_id])).toEqual([
        ['user-a', 'cus_a'],
        ['user-d', 'cus_d'],
      ]);
      expect(people[1]?.trial_ends_at?.toISOString()).toBe(new Date(ago(-2) * 1000).toISOString());
    } finally {
      await client.end();
    }
  });

  it('only ever sends GET requests for the resources it was given permission to read', async () => {
    const fixture = await newFixture();
    const stripe = fakeStripe(KEY);
    seed(stripe);
    await connect(fixture);
    await runStripeSync(fixture.project.live.id, NOW, deps(stripe));
    const resources = new Set(stripe.requests.map((r) => r.split('?')[0]?.split('/')[2]));
    expect([...resources].sort()).toEqual(['charges', 'events', 'invoices', 'subscriptions']);
  });
});

describe('every read after the first', () => {
  it('changes nothing when nothing happened, and adds exactly what did', async () => {
    const fixture = await newFixture();
    const stripe = fakeStripe(KEY);
    seed(stripe);
    await connect(fixture);
    await runStripeSync(fixture.project.live.id, NOW, deps(stripe));
    const before = (await stored(fixture.project.live.id)).length;

    const quiet = await runStripeSync(
      fixture.project.live.id,
      new Date(NOW.getTime() + 300_000),
      deps(stripe),
    );
    expect(quiet).toMatchObject({ ran: 'poll', ok: true, accepted: 0 });
    expect((await stored(fixture.project.live.id)).length).toBe(before);

    stripe.addEvent(
      'invoice.paid',
      {
        id: 'in_a2',
        customer: 'cus_a',
        amount_paid: 4900,
        currency: 'usd',
        attempt_count: 1,
        billing_reason: 'subscription_cycle',
        created: now + 400,
        status: 'paid',
        status_transitions: { paid_at: now + 400 },
      },
      now + 400,
    );
    const next = await runStripeSync(
      fixture.project.live.id,
      new Date(NOW.getTime() + 600_000),
      deps(stripe),
    );
    expect(next).toMatchObject({ ran: 'poll', ok: true, accepted: 1 });
    const added = (await stored(fixture.project.live.id)).at(-1);
    expect([added?.event, added?.person]).toEqual(['Subscription Renewed', 'user-a']);
  });

  it('can run the whole import twice without a single extra row', async () => {
    const fixture = await newFixture();
    const stripe = fakeStripe(KEY);
    seed(stripe);
    await connect(fixture);
    await runStripeSync(fixture.project.live.id, NOW, deps(stripe));
    const first = await stored(fixture.project.live.id);

    const client = await adminClient();
    try {
      await client.query(
        `UPDATE stripe_sync SET backfill_state = 'pending' WHERE project_id = $1`,
        [fixture.project.live.id],
      );
    } finally {
      await client.end();
    }
    const again = await runStripeSync(fixture.project.live.id, NOW, deps(stripe));
    expect(again).toMatchObject({ ran: 'backfill', ok: true, accepted: 0 });
    expect(await stored(fixture.project.live.id)).toHaveLength(first.length);
  });
});

describe('one payment, one row', () => {
  it('skips history the founder already sent, and filters the founder’s copies after connecting', async () => {
    const fixture = await newFixture();
    const connectedAt = new Date(NOW.getTime() - 3 * DAY * 1000);

    // Before Stripe: the founder's own webhook handler reported this payment.
    await postBatch(
      [
        {
          type: 'track',
          event: 'Subscription Started',
          messageId: 'founder-1',
          userId: 'user-x',
          timestamp: new Date(ago(40) * 1000).toISOString(),
          properties: { amount: 2900, currency: 'usd' },
        },
      ],
      { key: fixture.secretKey, receivedAt: new Date(ago(40) * 1000) },
    );

    const stripe = fakeStripe(KEY);
    stripe.invoices.push({
      id: 'in_x1',
      customer: 'cus_x',
      amount_paid: 2900,
      currency: 'usd',
      attempt_count: 1,
      status: 'paid',
      billing_reason: 'subscription_create',
      created: ago(40),
      status_transitions: { paid_at: ago(40) },
      subscription_details: { metadata: { userId: 'user-x' } },
    });
    stripe.addEvent(
      'invoice.payment_failed',
      {
        id: 'in_x2',
        customer: 'cus_x',
        amount_due: 2900,
        currency: 'usd',
        attempt_count: 1,
        subscription_details: { metadata: { userId: 'user-x' } },
      },
      ago(15),
    );
    await connect(fixture, connectedAt);
    await runStripeSync(fixture.project.live.id, NOW, deps(stripe));

    const rows = await stored(fixture.project.live.id);
    // One Subscription Started (the founder's), and the failure only Stripe knew about.
    expect(pairs(rows)).toEqual(['Subscription Started · user-x', 'Payment Failed · user-x']);
    expect(rows.map((r) => SOURCES[r.source])).toEqual(['billing', 'stripe']);

    // After connecting, the founder's code keeps sending; the copy is filtered, with a reason.
    const reply = await postBatch(
      [
        {
          type: 'track',
          event: 'Subscription Renewed',
          messageId: 'founder-2',
          userId: 'user-x',
          properties: {},
        },
      ],
      { key: fixture.secretKey, receivedAt: NOW },
    );
    const results = (reply.body as { results: { status: string; code: string }[] }).results;
    expect(results[0]).toMatchObject({ status: 'filtered', code: 'billing_owned_by_stripe' });
  });
});

describe('when the key stops working', () => {
  it('records why in our words, keeps the key out of it, and retries the import later', async () => {
    const fixture = await newFixture();
    const stripe = fakeStripe(KEY);
    seed(stripe);
    stripe.revoked = true;
    await connect(fixture);

    const result = await runStripeSync(fixture.project.live.id, NOW, deps(stripe));
    expect(result).toMatchObject({ ok: false, errorKind: 'auth' });

    const connection = await withProject(fixture.project.live.id, (db) => stripeConnection(db));
    expect(connection).toMatchObject({ backfillState: 'failed', lastErrorKind: 'auth' });
    expect(connection?.lastError).not.toContain(KEY);
    expect(connection?.lastError).not.toContain('Invalid API Key');
    expect(await stored(fixture.project.live.id)).toEqual([]);

    // Fixed in Stripe: the next run imports everything.
    stripe.revoked = false;
    const retry = await runStripeSync(fixture.project.live.id, NOW, deps(stripe));
    expect(retry).toMatchObject({ ran: 'backfill', ok: true });
    expect((await stored(fixture.project.live.id)).length).toBe(9);
  });
});
