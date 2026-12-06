import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acceptPendingInvites,
  closePools,
  createInvite,
  createProject,
  getMonthlyReport,
  reportByShareToken,
  setOperatorNote,
  turnOffShareLink,
  withProject,
  type ScopedDb,
} from '@dripmetric/db';
import { LEDGER_CAVEAT, type MonthlyReport } from '@dripmetric/engine';
import type { OutgoingEmail } from '../alerts/reports.js';
import { recordFindings } from '../leaks/sweeps.js';
import { AUDIT_EVENTS } from '../audit/money-facts.js';
import { draftMonthlyReport, sendMonthlyReport } from '../reports/monthly.js';
import { adminClient, ensureMigrated, resetData } from './helpers.js';

/**
 * The monthly client report on real rows (M19 exit checks): a seeded month sums
 * correctly, the ledger never credits a payment to a flag about someone else, the
 * report is drafted and sent once however often the jobs run, and it carries no
 * identity at all.
 */

const DAY = 86_400_000;
// November 2026 in Berlin: 2026-10-31T23:00Z to 2026-11-30T23:00Z.
const IN_NOV = (day: number, hour = 12) => new Date(Date.UTC(2026, 10, day, hour));
const NOW = new Date('2026-12-02T09:00:00Z');
const SEEDED = { externalId: 'usr_SEEDED_MONTHLY_42' };

async function founder(email: string): Promise<string> {
  const admin = await adminClient();
  try {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO founder_users (email) VALUES ($1) RETURNING id`,
      [email],
    );
    return rows[0]!.id;
  } finally {
    await admin.end();
  }
}

async function client(plan = 'managed') {
  const operator = await founder('operator@dripmetric.test');
  const owner = await founder('owner@client.test');
  const project = await createProject({
    name: 'Client',
    ownerUserId: operator,
    timezone: 'Europe/Berlin',
  });
  const id = project.live.id;
  await withProject(id, (db) => createInvite(db, operator, 'owner@client.test', 'owner', NOW));
  await acceptPendingInvites(owner, 'owner@client.test', NOW);
  const admin = await adminClient();
  try {
    await admin.query(`UPDATE projects SET plan_code = $2, created_at = $3 WHERE id = $1`, [
      id,
      plan,
      new Date('2026-09-01T00:00:00Z'),
    ]);
  } finally {
    await admin.end();
  }
  return { operator, owner, id, publicId: project.live.publicId };
}

async function nameId(db: ScopedDb, canonical: string): Promise<number> {
  const row = await db.one<{ id: number }>(
    `INSERT INTO event_names (project_id, raw_name, canonical, status, first_seen_at, last_seen_at)
     VALUES ($1, $2, $2, 'confirmed', $3, $3)
     ON CONFLICT (project_id, raw_name) DO UPDATE SET canonical = EXCLUDED.canonical
     RETURNING id`,
    [db.projectId, canonical, new Date('2026-09-01T00:00:00Z')],
  );
  return row.id;
}

async function pay(
  db: ScopedDb,
  event: string,
  userKey: number,
  at: Date,
  amount: number,
  currency = 'usd',
  extra: Record<string, unknown> = {},
): Promise<void> {
  await db.exec(
    `INSERT INTO events
       (project_id, message_hash, name_id, user_key, occurred_at, received_at, source, flags, props)
     VALUES ($1, gen_random_uuid(), $2, $3, $4, $4, 2, 0, $5::jsonb)`,
    [
      db.projectId,
      await nameId(db, event),
      userKey,
      at,
      JSON.stringify({ amount, currency, ...extra }),
    ],
  );
}

/**
 * A person with an identity on record, so the masking check has something to find.
 * The external id is the identifier stored in the clear (emails are encrypted).
 */
async function person(db: ScopedDb, externalId: string): Promise<number> {
  const row = await db.one<{ user_key: number }>(
    `INSERT INTO end_users (project_id, external_id, first_seen_at, last_event_at)
     VALUES ($1, $2, now(), now()) RETURNING user_key`,
    [db.projectId, externalId],
  );
  return row.user_key;
}

async function flag(db: ScopedDb, userKey: number, at: Date, type = 'trial-ended-unpaid' as const) {
  await recordFindings(db, [
    {
      type,
      subject: 'user',
      subjectKey: userKey,
      firedAt: at,
      episodeKey: `test:${userKey}:${at.toISOString()}`,
      says: 'Their trial ended with no payment.',
      details: {},
    },
  ]);
}

/** One seeded month, with every trap the ledger must not fall into. */
async function seedNovember(id: number) {
  await withProject(id, async (db) => {
    const a = await person(db, SEEDED.externalId);
    const b = await person(db, 'usr_b');
    const c = await person(db, 'usr_c');
    const d = await person(db, 'usr_d');
    const e = await person(db, 'usr_e');

    // Paid in: 4900 + 4900 + 2900 + 9900 (one-time) + 1500 eur = 22600 usd, 1500 eur.
    await pay(db, AUDIT_EVENTS.started, a, IN_NOV(10), 4900);
    await pay(db, AUDIT_EVENTS.renewed, b, IN_NOV(12), 4900);
    await pay(db, AUDIT_EVENTS.paymentRecovered, c, IN_NOV(14), 2900);
    await pay(db, AUDIT_EVENTS.checkoutCompleted, d, IN_NOV(15), 9900, 'usd', { plan: 'payment' });
    await pay(db, AUDIT_EVENTS.started, e, IN_NOV(16), 1500, 'eur');
    // A subscription's checkout is the same money as its first invoice: not counted.
    await pay(db, AUDIT_EVENTS.checkoutCompleted, a, IN_NOV(10, 11), 4900, 'usd', {
      plan: 'subscription',
    });
    // Outside the month (Berlin): 30 Nov 23:30 UTC is already December there.
    await pay(db, AUDIT_EVENTS.renewed, b, new Date('2026-11-30T23:30:00Z'), 4900);

    // The ledger:
    // a was flagged 5 days before paying → credited.
    await flag(db, a, IN_NOV(5));
    // f is flagged hours before b pays, and f never pays: f's flag must not credit b.
    const f = await person(db, 'usr_f');
    await flag(db, f, IN_NOV(12, 11), 'high-intent-quiet' as never);
    // d was flagged 40 days before paying: too long ago to put beside it.
    await flag(db, d, new Date(IN_NOV(15).getTime() - 40 * DAY));
    // e was flagged AFTER paying: never credited.
    await flag(db, e, IN_NOV(20));
  });
}

beforeAll(ensureMigrated);
beforeEach(resetData);
afterAll(closePools);

describe('a seeded month', () => {
  it('sums the money paid in, per currency, without double-counting a checkout', async () => {
    const { id } = await client();
    await seedNovember(id);
    const result = await withProject(id, (db) => draftMonthlyReport(db, NOW));
    expect(result).toMatchObject({ drafted: true, periodKey: '2026-11' });

    const stored = await withProject(id, (db) => getMonthlyReport(db, '2026-11', NOW));
    const report = stored?.content as MonthlyReport;
    expect(report.totals.paidIn).toEqual([
      { amount: 22600, currency: 'usd' },
      { amount: 1500, currency: 'eur' },
    ]);
    expect(report.sections.map((s) => s.key)).toEqual([
      'money',
      'changes',
      'ledger',
      'focus',
      'health',
    ]);
    expect(report.sections[0]?.lines[0]).toBe('Paid in: $226.00 and €15.00 from 5 payments.');
    expect(report.periodLabel).toBe('November 2026');
  });

  it('credits a payment only to a flag about the same person, within the window, before it', async () => {
    const { id } = await client();
    await seedNovember(id);
    await withProject(id, (db) => draftMonthlyReport(db, NOW));
    const report = (await withProject(id, (db) => getMonthlyReport(db, '2026-11', NOW)))
      ?.content as MonthlyReport;

    // Only a's payment: f's flag does not credit b, d's is 40 days old, e's came after.
    expect(report.totals.afterFlag).toEqual([{ amount: 4900, currency: 'usd' }]);
    const ledger = report.sections.find((s) => s.key === 'ledger');
    expect(ledger?.heading).toBe('Money that arrived after we flagged it');
    expect(ledger?.lines).toContain(
      'After "A trial ended with no payment": 1 person paid, $49.00.',
    );
    expect(ledger?.lines).toContain(LEDGER_CAVEAT);
    expect(JSON.stringify(report)).not.toMatch(/because of us|thanks to us|we recovered/i);
  });

  it('holds no identity: no external id, no user key', async () => {
    const { id } = await client();
    await seedNovember(id);
    await withProject(id, (db) => draftMonthlyReport(db, NOW));
    const raw = JSON.stringify(await withProject(id, (db) => getMonthlyReport(db, '2026-11', NOW)));
    expect(raw).not.toContain(SEEDED.externalId);
    expect(raw).not.toMatch(/usr_/);
  });
});

describe('once, however often the jobs run', () => {
  it('drafts once a month, and only on the managed plan', async () => {
    const { id } = await client();
    // A new client with nothing tracked yet gets no empty report.
    expect(await withProject(id, (db) => draftMonthlyReport(db, NOW))).toMatchObject({
      drafted: false,
      why: 'There is no data from that month or before it.',
    });
    await seedNovember(id);
    expect((await withProject(id, (db) => draftMonthlyReport(db, NOW))).drafted).toBe(true);
    expect(await withProject(id, (db) => draftMonthlyReport(db, NOW))).toMatchObject({
      drafted: false,
      why: 'Already drafted.',
    });
    // Mid-month: last month is drafted already, this one is not over.
    expect(
      await withProject(id, (db) => draftMonthlyReport(db, NOW, { periodKey: '2026-12' })),
    ).toMatchObject({ drafted: false, why: 'That month is not over yet.' });

    const free = await createProject({ name: 'Free' });
    expect(await withProject(free.live.id, (db) => draftMonthlyReport(db, NOW))).toMatchObject({
      drafted: false,
      why: 'The monthly report comes with the managed plan.',
    });
  });

  it('sends once, to the owner, with the operator note and a working share link', async () => {
    const { id, operator, publicId } = await client();
    await seedNovember(id);
    await withProject(id, (db) => draftMonthlyReport(db, NOW));
    await withProject(id, (db) =>
      setOperatorNote(db, operator, '2026-11', 'We fixed the trial reminder on the 3rd.', NOW),
    );

    const outbox: OutgoingEmail[] = [];
    const send = async (email: OutgoingEmail) => {
      outbox.push(email);
    };
    const result = await withProject(id, (db) =>
      sendMonthlyReport(db, operator, '2026-11', NOW, { send, appUrl: 'https://app.test' }),
    );
    expect(result.recipients).toBe(1);
    expect(outbox.map((e) => e.to)).toEqual(['owner@client.test']);
    expect(outbox[0]?.text).toContain('We fixed the trial reminder on the 3rd.');
    expect(outbox[0]?.text).not.toContain(SEEDED.externalId);
    expect(outbox[0]?.html).not.toContain(SEEDED.externalId);

    // A second click, a second tab, a retry: refused, nothing sent.
    await expect(
      withProject(id, (db) =>
        sendMonthlyReport(db, operator, '2026-11', NOW, { send, appUrl: 'https://app.test' }),
      ),
    ).rejects.toThrow(/Already sent/);
    expect(outbox).toHaveLength(1);

    // Recorded beside the weekly report, once.
    const admin = await adminClient();
    try {
      const { rows } = await admin.query(
        `SELECT kind, period_key FROM report_runs WHERE project_id = $1`,
        [id],
      );
      expect(rows).toEqual([{ kind: 'monthly', period_key: '2026-11' }]);
    } finally {
      await admin.end();
    }

    // The share link opens this report, in this project only, until turned off.
    const token = /\/r\/[^/]+\/([A-Za-z0-9_-]{43})/.exec(outbox[0]?.text ?? '')?.[1] as string;
    expect(outbox[0]?.text).toContain(`https://app.test/r/${publicId}/`);
    expect((await withProject(id, (db) => reportByShareToken(db, token, NOW)))?.periodKey).toBe(
      '2026-11',
    );
    const other = await createProject({ name: 'Other' });
    expect(await withProject(other.live.id, (db) => reportByShareToken(db, token, NOW))).toBeNull();
    const later = new Date(NOW.getTime() + 91 * DAY);
    expect(await withProject(id, (db) => reportByShareToken(db, token, later))).toBeNull();
    await withProject(id, (db) => turnOffShareLink(db, operator, '2026-11', NOW));
    expect(await withProject(id, (db) => reportByShareToken(db, token, NOW))).toBeNull();
  });

  it('rolls the send back when an email fails, so it can be sent again', async () => {
    const { id, operator } = await client();
    await seedNovember(id);
    await withProject(id, (db) => draftMonthlyReport(db, NOW));
    const failing = async () => {
      throw new Error('Resend is down');
    };
    await expect(
      withProject(id, (db) =>
        sendMonthlyReport(db, operator, '2026-11', NOW, { send: failing, appUrl: null }),
      ),
    ).rejects.toThrow(/Resend is down/);
    expect((await withProject(id, (db) => getMonthlyReport(db, '2026-11', NOW)))?.status).toBe(
      'draft',
    );
  });

  it('never rewrites a sent report, and only a draft takes a note', async () => {
    const { id, operator } = await client();
    await seedNovember(id);
    await withProject(id, (db) => draftMonthlyReport(db, NOW));
    await withProject(id, (db) =>
      sendMonthlyReport(db, operator, '2026-11', NOW, { send: async () => {}, appUrl: null }),
    );
    await expect(
      withProject(id, (db) => draftMonthlyReport(db, NOW, { periodKey: '2026-11', rebuild: true })),
    ).rejects.toThrow(/never changed/);
    await expect(
      withProject(id, (db) => setOperatorNote(db, operator, '2026-11', 'late edit', NOW)),
    ).rejects.toThrow(/Only a draft/);
  });
});
