import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectStripe, withProject } from '@dripmetric/db';
import { buildMoneyAudit } from '@dripmetric/engine';
import { createStripeHttp } from '../stripe/client.js';
import { fakeStripe } from '../stripe/fake.js';
import { runStripeSync } from '../stripe/sync.js';
import { loadAuditReadiness, loadMoneyAuditFacts } from '../audit/money-facts.js';
import { ensureMigrated, newFixture, resetData } from './helpers.js';

/**
 * The money audit on real rows (M16): a Stripe-fed project, the loader, the engine.
 * It proves the audit counts what actually happened at the amounts actually charged,
 * leaves out what recovered, and carries no identity at all.
 */

const KEY = 'rk_test_auditfixture';
const NOW = new Date('2026-12-06T12:00:00Z');
const now = Math.floor(NOW.getTime() / 1000);
const ago = (days: number) => now - days * 86_400;

beforeAll(ensureMigrated);
beforeEach(resetData);

describe('the money audit, from a Stripe-fed project', () => {
  it('counts lost first payments and disputes at real amounts, and leaves out what recovered', async () => {
    const fixture = await newFixture();
    const projectId = fixture.project.live.id;
    const stripe = fakeStripe(KEY);

    // Six people try to pay and are declined; none ever pays. A pattern.
    for (let n = 1; n <= 6; n++) {
      stripe.addEvent(
        'payment_intent.payment_failed',
        {
          id: `pi_${n}`,
          customer: `cus_d${n}`,
          amount: 2900,
          currency: 'usd',
          last_payment_error: { decline_code: n <= 4 ? 'insufficient_funds' : 'do_not_honor' },
        },
        ago(n),
      );
    }
    // A customer pays, fails a renewal, and recovers: lost nothing.
    stripe.addEvent(
      'invoice.paid',
      {
        id: 'in_r1',
        customer: 'cus_r',
        amount_paid: 4900,
        currency: 'usd',
        attempt_count: 1,
        billing_reason: 'subscription_create',
        metadata: {},
        subscription_details: { metadata: { userId: 'user-r' } },
      },
      ago(20),
    );
    stripe.addEvent(
      'invoice.payment_failed',
      { id: 'in_r2', customer: 'cus_r', amount_due: 4900, currency: 'usd', attempt_count: 1 },
      ago(5),
    );
    stripe.addEvent(
      'invoice.paid',
      {
        id: 'in_r2',
        customer: 'cus_r',
        amount_paid: 4900,
        currency: 'usd',
        attempt_count: 2,
        billing_reason: 'subscription_cycle',
      },
      ago(4),
    );
    stripe.charges.set('ch_x', { id: 'ch_x', customer: 'cus_r' });
    stripe.addEvent(
      'charge.dispute.created',
      { id: 'dp_x', charge: 'ch_x', amount: 4900, currency: 'usd' },
      ago(2),
    );

    await withProject(projectId, (db) => connectStripe(db, KEY, null, NOW));
    const synced = await runStripeSync(projectId, NOW, {
      http: (key) => createStripeHttp({ apiKey: key, fetch: stripe.fetch, sleep: async () => {} }),
      sleep: async () => {},
    });
    expect(synced.ok).toBe(true);

    const facts = await withProject(projectId, (db) => loadMoneyAuditFacts(db, NOW));
    const audit = buildMoneyAudit(facts, 30);

    const declined = audit.lines.find((l) => l.key === 'declined-first-payments');
    expect(declined).toMatchObject({
      people: 6,
      totals: [{ amount: 17400, currency: 'usd' }],
      basis: 'payments',
      confidence: 'pattern',
      topReasons: [
        { reason: 'insufficient_funds', people: 4 },
        { reason: 'do_not_honor', people: 2 },
      ],
    });
    expect(audit.lines.find((l) => l.key === 'failed-renewals')).toBeUndefined(); // it recovered
    expect(audit.lines.find((l) => l.key === 'disputes')?.totals).toEqual([
      { amount: 4900, currency: 'usd' },
    ]);
    expect(audit.topCauses).toEqual(['declined-first-payments']);

    // Aggregate by construction: no identity reaches the audit, linked or not.
    const serialized = JSON.stringify({ facts, audit });
    expect(serialized).not.toContain('user-r');
    expect(serialized).not.toContain('cus_');
  });

  it('says what is missing before the call, in plain words', async () => {
    const fixture = await newFixture();
    const readiness = await withProject(fixture.project.live.id, (db) =>
      loadAuditReadiness(db, NOW),
    );
    expect(readiness.ready).toBe(false);
    expect(readiness.checks.map((c) => [c.key, c.ok])).toEqual([
      ['days-of-data', false],
      ['recent-data', false],
      ['payments', false],
      ['checkout-started', false],
      ['tracking-healthy', true],
    ]);
    expect(readiness.checks[0]?.says).toBe('No events yet.');
    expect(readiness.simulated).toBe(false);
    expect(readiness.asOf).toEqual(NOW);
  });
});
