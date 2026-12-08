import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectStripe, stripeConnection, withProject } from '@dripmetric/db';
import {
  createStripeHttp,
  StripeRequestError,
  type StripeHttp,
  type StripeList,
} from '../stripe/client.js';
import {
  invoiceSubscription,
  mapPaidInvoice,
  mapStripeEvent,
  mapSubscriptionHistory,
  newMappingState,
  STRIPE_EVENT_TYPES,
  type StripeEvent,
  type StripeObject,
} from '../stripe/map.js';
import { runStripeSync } from '../stripe/sync.js';
import { ensureMigrated, newFixture, resetData } from './helpers.js';

/**
 * The connector against Stripe's own API definition (M15).
 *
 * `stripe/stripe-mock` is Stripe's official mock, generated from the same OpenAPI
 * specification as Stripe's API: it refuses any parameter Stripe would refuse
 * ("additional properties are not allowed") and answers in Stripe's current shapes.
 * So a request it accepts is a request Stripe accepts, and a shape our readers handle
 * here is a shape Stripe actually sends.
 *
 * Runs when STRIPE_MOCK_URL is set: `pnpm stripe:mock` locally, a service container
 * in CI. Without it the suite is skipped, never faked.
 */

const MOCK = process.env['STRIPE_MOCK_URL'];
const NOW = new Date('2026-12-06T12:00:00Z');

function http(): StripeHttp {
  // Only called inside the suite, which is skipped when MOCK is unset.
  return createStripeHttp({ apiKey: 'rk_test_contract', baseUrl: MOCK ?? '', allowTestBase: true });
}

describe.skipIf(!MOCK)('the Stripe API, as stripe-mock defines it', () => {
  it('validates parameters, so an accepted request means something', async () => {
    const error = await http()
      .get('/v1/events', { bogus_parameter: 1 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StripeRequestError);
  });

  it('accepts every request shape the sync sends', async () => {
    const client = http();
    const since = Math.floor(NOW.getTime() / 1000) - 29 * 86_400;
    const requests: [string, Record<string, string | number | readonly string[]>][] = [
      ['/v1/events', { 'created[gte]': since, types: STRIPE_EVENT_TYPES, limit: 100 }],
      ['/v1/events', { ending_before: 'evt_123', types: STRIPE_EVENT_TYPES, limit: 100 }],
      [
        '/v1/events',
        { 'created[gte]': since, types: STRIPE_EVENT_TYPES, limit: 100, starting_after: 'evt_123' },
      ],
      ['/v1/invoices', { status: 'paid', 'created[gte]': since, limit: 100 }],
      ['/v1/invoices', { customer: 'cus_123', status: 'paid', 'created[lt]': since, limit: 10 }],
      ['/v1/subscriptions', { status: 'all', limit: 100 }],
      ['/v1/charges/ch_123', {}],
    ];
    for (const [path, query] of requests) {
      await expect(
        client.get(path, query),
        `${path} ${JSON.stringify(query)}`,
      ).resolves.toBeDefined();
    }
  });

  it('reads Stripe’s real shapes without throwing, current invoice shape included', async () => {
    const client = http();
    const events = await client.get<StripeList<StripeEvent>>('/v1/events', { limit: 3 });
    const invoices = await client.get<StripeList<StripeObject>>('/v1/invoices', { limit: 3 });
    const subscriptions = await client.get<StripeList<StripeObject>>('/v1/subscriptions', {
      limit: 3,
    });

    const state = newMappingState();
    for (const event of events.data) {
      // stripe-mock's sample event carries an object of another type: the mapper must
      // read it defensively, whatever the type says.
      for (const type of STRIPE_EVENT_TYPES) {
        expect(() => mapStripeEvent({ ...event, type }, state, NOW)).not.toThrow();
      }
    }
    for (const invoice of invoices.data) {
      expect('parent' in invoice).toBe(true); // the 2025+ shape
      expect(() => invoiceSubscription(invoice)).not.toThrow();
      expect(() => mapPaidInvoice(invoice, NOW, state)).not.toThrow();
    }
    for (const subscription of subscriptions.data) {
      expect(() => mapSubscriptionHistory(subscription, NOW)).not.toThrow();
    }
  });

  describe('the whole sync, pointed at stripe-mock', () => {
    beforeAll(async () => {
      await ensureMigrated();
    });
    beforeEach(async () => {
      await resetData();
    });

    it('completes an import and a poll with every request accepted', async () => {
      const fixture = await newFixture();
      await withProject(fixture.project.live.id, (db) =>
        connectStripe(db, 'rk_test_contract', null, NOW),
      );
      const deps = { http: () => http(), sleep: async () => {} };

      const first = await runStripeSync(fixture.project.live.id, NOW, deps);
      expect(first).toMatchObject({ ran: 'backfill', ok: true });
      const second = await runStripeSync(
        fixture.project.live.id,
        new Date(NOW.getTime() + 300_000),
        deps,
      );
      expect(second).toMatchObject({ ran: 'poll', ok: true });

      const connection = await withProject(fixture.project.live.id, (db) => stripeConnection(db));
      expect(connection).toMatchObject({ backfillState: 'done', lastErrorKind: null });
    });
  });
});
