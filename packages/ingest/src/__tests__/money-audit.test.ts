import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectStripe, withProject, type ScopedDb } from '@dripmetric/db';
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

describe('unpaid trials, from rows (real-world check)', () => {
  const DAY_MS = 86_400_000;
  const at = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

  async function nameId(db: ScopedDb, canonical: string): Promise<number> {
    const row = await db.one<{ id: number }>(
      `INSERT INTO event_names (project_id, raw_name, canonical, status, first_seen_at, last_seen_at)
       VALUES ($1, $2, $2, 'confirmed', $3, $3) RETURNING id`,
      [db.projectId, canonical, at(60)],
    );
    return row.id;
  }

  async function trialEnded(db: ScopedDb, userKey: number, when: Date): Promise<void> {
    await db.exec(
      `INSERT INTO leak_instances
         (project_id, subject_kind, subject_key, leak_type, episode_key, fired_at, says)
       VALUES ($1, 'user', $2, 'trial-ended-unpaid', $3, $4, 'Their trial ended.')`,
      [db.projectId, userKey, `trial:${userKey}`, when],
    );
  }

  async function did(db: ScopedDb, name: number, userKey: number, when: Date): Promise<void> {
    await db.exec(
      `INSERT INTO events
         (project_id, message_hash, name_id, user_key, occurred_at, received_at, source, flags)
       VALUES ($1, gen_random_uuid(), $2, $3, $4, $4, 2, 0)`,
      [db.projectId, name, userKey, when],
    );
  }

  it('counts as money only the trials where the product was used before the end', async () => {
    const fixture = await newFixture();
    const facts = await withProject(fixture.project.live.id, async (db) => {
      const activated = await nameId(db, 'Activated');
      const core = await nameId(db, 'Core Action');
      for (const user of [1, 2, 3, 4]) await trialEnded(db, user, at(5));
      await did(db, activated, 1, at(10)); // used, by activating
      await did(db, core, 2, at(8)); // used, by the core action
      await did(db, activated, 3, at(2)); // only AFTER the trial ended: not used
      // 4 never used it.
      return loadMoneyAuditFacts(db, NOW);
    });
    const byPerson = [...facts.trialsEndedUnpaid].sort((a, b) =>
      a.personKey.localeCompare(b.personKey),
    );
    expect(byPerson.map((t) => [t.personKey, t.used])).toEqual([
      ['u:1', true],
      ['u:2', true],
      ['u:3', false],
      ['u:4', false],
    ]);
    const audit = buildMoneyAudit({ ...facts, listPrice: { amount: 1900, currency: 'usd' } }, 30);
    expect(audit.lines[0]).toMatchObject({
      key: 'trials-ended-unpaid',
      people: 2,
      totals: [{ amount: 3800, currency: 'usd' }],
    });
    expect(audit.lines[0]?.formula).toContain('2 more trials ended without the product being used');
  });

  it('keeps every trial, under the plain label, when nothing says who used the product', async () => {
    const fixture = await newFixture();
    const facts = await withProject(fixture.project.live.id, async (db) => {
      for (const user of [1, 2]) await trialEnded(db, user, at(5));
      return loadMoneyAuditFacts(db, NOW);
    });
    expect(facts.trialsEndedUnpaid.every((t) => t.used === undefined)).toBe(true);
    const audit = buildMoneyAudit({ ...facts, listPrice: { amount: 1900, currency: 'usd' } }, 30);
    expect(audit.lines[0]).toMatchObject({
      label: 'Trials that ended without a payment',
      people: 2,
      totals: [{ amount: 3800, currency: 'usd' }],
    });
  });
});
