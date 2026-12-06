import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acceptPendingInvites,
  approveRecommendation,
  closePools,
  createInvite,
  createProject,
  listRecommendations,
  proposeRecommendation,
  shipRecommendation,
  withProject,
  type ScopedDb,
} from '@dripmetric/db';
import { fixFor, type CauseComparison } from '@dripmetric/engine';
import {
  measurableFrom,
  nextJudgementAt,
  measureShippedRecommendation,
  runRecommendationMeasure,
} from '../recommendations/measure.js';
import { AUDIT_EVENTS } from '../audit/money-facts.js';
import { adminClient, ensureMigrated, resetData } from './helpers.js';

/**
 * Measuring a recommendation from raw events (M18 exit check): a change that helped
 * reads "It worked" with the counts behind it; one that is too young says "too early"
 * and is left alone; the nightly pass measures what is due and nothing else.
 */

const DAY = 86_400_000;
const LIVE_AT = new Date('2026-10-01T12:00:00Z');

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

async function managedClient() {
  const operator = await founder('operator@dripmetric.test');
  const owner = await founder('owner@client.test');
  const project = await createProject({ name: 'Client', ownerUserId: operator });
  const id = project.live.id;
  await withProject(id, (db) => createInvite(db, operator, 'owner@client.test', 'owner', LIVE_AT));
  await acceptPendingInvites(owner, 'owner@client.test', LIVE_AT);
  const admin = await adminClient();
  try {
    await admin.query(`UPDATE projects SET plan_code = 'managed' WHERE id = $1`, [id]);
  } finally {
    await admin.end();
  }
  return { operator, owner, id };
}

async function nameId(db: ScopedDb, canonical: string): Promise<number> {
  const row = await db.one<{ id: number }>(
    `INSERT INTO event_names (project_id, raw_name, canonical, status, first_seen_at, last_seen_at)
     VALUES ($1, $2, $2, 'confirmed', $3, $3)
     ON CONFLICT (project_id, raw_name) DO UPDATE SET canonical = EXCLUDED.canonical
     RETURNING id`,
    [db.projectId, canonical, new Date(LIVE_AT.getTime() - 60 * DAY)],
  );
  return row.id;
}

async function event(db: ScopedDb, name: number, userKey: number, at: Date): Promise<void> {
  await db.exec(
    `INSERT INTO events
       (project_id, message_hash, name_id, user_key, occurred_at, received_at, source, flags)
     VALUES ($1, gen_random_uuid(), $2, $3, $4, $4, 2, 0)`,
    [db.projectId, name, userKey, at],
  );
}

/**
 * `declined` buyers in the window starting `from`, of whom `paid` pay three days
 * later; the rest never do. Each one is declined twice, to prove people are counted
 * once, not attempts.
 */
async function declines(
  projectId: number,
  from: Date,
  declined: number,
  paid: number,
  firstUser: number,
): Promise<void> {
  await withProject(projectId, async (db) => {
    const decline = await nameId(db, AUDIT_EVENTS.declined);
    const started = await nameId(db, AUDIT_EVENTS.started);
    for (let n = 0; n < declined; n++) {
      const user = firstUser + n;
      const at = new Date(from.getTime() + (n % 10) * DAY + 3_600_000);
      await event(db, decline, user, at);
      await event(db, decline, user, new Date(at.getTime() + 60_000));
      if (n < paid) await event(db, started, user, new Date(at.getTime() + 3 * DAY));
    }
  });
}

async function shipped(cause: 'declined-first-payments') {
  const client = await managedClient();
  const template = fixFor(cause);
  const r = await withProject(client.id, (db) =>
    proposeRecommendation(
      db,
      client.operator,
      { cause, ...template, evidence: { people: 30, windowDays: 30 } },
      LIVE_AT,
    ),
  );
  await withProject(client.id, (db) => approveRecommendation(db, client.owner, r.id, LIVE_AT));
  await withProject(client.id, (db) =>
    shipRecommendation(db, client.operator, r.id, LIVE_AT, LIVE_AT),
  );
  return { ...client, recommendationId: r.id };
}

beforeAll(ensureMigrated);
beforeEach(resetData);
afterAll(closePools);

describe('measuring a shipped recommendation', () => {
  it('reads "It worked" when declined buyers start paying, with the counts beside it', async () => {
    const { id, operator, recommendationId } = await shipped('declined-first-payments');
    // 14 days before: 30 declined, 6 paid (20%). 14 days after: 30 declined, 21 paid (70%).
    await declines(id, new Date(LIVE_AT.getTime() - 14 * DAY), 30, 6, 1000);
    await declines(id, LIVE_AT, 30, 21, 2000);

    const recommendation = (await withProject(id, (db) => listRecommendations(db)))[0]!;
    const ready = measurableFrom(recommendation) as Date;
    // 14 days after, plus the 14 days a declined buyer is given to pay.
    expect(ready.toISOString()).toBe(new Date(LIVE_AT.getTime() + 28 * DAY).toISOString());

    const measured = await withProject(id, (db) =>
      measureShippedRecommendation(db, operator, recommendationId, ready),
    );
    const result = measured.result as CauseComparison;
    expect(measured.status).toBe('measured');
    expect(result.verdict).toBe('better');
    expect(result.before).toMatchObject({ base: 30, good: 6 });
    expect(result.after).toMatchObject({ base: 30, good: 21 });
    expect(result.says).toMatch(/^It worked: 20\.0% before and 70\.0% after/);
    expect(result.formula).toContain('before: 6 of 30; after: 21 of 30; 14 days each side');
  });

  it('says "too early" before the window and follow-up are over, and changes nothing', async () => {
    const { id, operator, recommendationId } = await shipped('declined-first-payments');
    await expect(
      withProject(id, (db) =>
        measureShippedRecommendation(
          db,
          operator,
          recommendationId,
          new Date(LIVE_AT.getTime() + 20 * DAY),
        ),
      ),
    ).rejects.toThrow(/Too early: the before-and-after can be judged from 2026-10-29/);
    expect((await withProject(id, (db) => listRecommendations(db)))[0]?.status).toBe('shipped');
  });

  it('waits for a wider window when too few, and says "too few to tell" only at the widest', async () => {
    const { id, operator, recommendationId } = await shipped('declined-first-payments');
    // 14 days either side: 4 declined before, 5 after — far under the 20 a fair
    // comparison needs, which is a $10k-a-month client's ordinary month.
    await declines(id, new Date(LIVE_AT.getTime() - 14 * DAY), 4, 1, 1000);
    await declines(id, LIVE_AT, 5, 4, 2000);
    const at = (days: number) => new Date(LIVE_AT.getTime() + days * DAY);

    // Windows of 14, 28 and 56 days, each judged 14 days after it closes.
    await expect(
      withProject(id, (db) => measureShippedRecommendation(db, operator, recommendationId, at(29))),
    ).rejects.toThrow(
      /^Too few to tell yet: 4 before and 5 after, 14 days each side\. It is compared again over 28 days each side from 2026-11-12\./,
    );
    const waiting = (await withProject(id, (db) => listRecommendations(db)))[0]!;
    expect(waiting.status).toBe('shipped');
    expect(nextJudgementAt(waiting, at(29))?.toISOString()).toBe(at(42).toISOString());

    // More declines arrive in the wider windows; at 28 days each side there are enough.
    await declines(id, new Date(LIVE_AT.getTime() - 28 * DAY), 18, 4, 3000);
    await declines(id, new Date(LIVE_AT.getTime() + 14 * DAY), 18, 14, 4000);
    const measured = await withProject(id, (db) =>
      measureShippedRecommendation(db, operator, recommendationId, at(42)),
    );
    const result = measured.result as CauseComparison;
    expect(result.windowDays).toBe(28);
    expect(result.before).toMatchObject({ base: 22, good: 5 });
    expect(result.after).toMatchObject({ base: 23, good: 18 });
    expect(result.verdict).toBe('better');
  });

  it('freezes "too few to tell" once the widest window still holds too few', async () => {
    const { id, operator, recommendationId } = await shipped('declined-first-payments');
    await declines(id, new Date(LIVE_AT.getTime() - 14 * DAY), 4, 1, 1000);
    await declines(id, LIVE_AT, 5, 4, 2000);
    const measured = await withProject(id, (db) =>
      measureShippedRecommendation(
        db,
        operator,
        recommendationId,
        new Date(LIVE_AT.getTime() + 70 * DAY),
      ),
    );
    const result = measured.result as CauseComparison;
    expect(result.verdict).toBe('too-few');
    expect(result.windowDays).toBe(56);
    expect(result.says).toMatch(/^Too few to tell: 4 before and 5 after/);
  });

  it('the nightly pass measures what is due and leaves the rest waiting', async () => {
    const { id } = await shipped('declined-first-payments');
    expect(await runRecommendationMeasure(id, new Date(LIVE_AT.getTime() + 10 * DAY))).toEqual({
      measured: 0,
      waiting: 1,
    });
    // No declines at all: too few at 14 and 28 days, so it waits for the 56-day window.
    expect(await runRecommendationMeasure(id, new Date(LIVE_AT.getTime() + 30 * DAY))).toEqual({
      measured: 0,
      waiting: 1,
    });
    expect(await runRecommendationMeasure(id, new Date(LIVE_AT.getTime() + 70 * DAY))).toEqual({
      measured: 1,
      waiting: 0,
    });
    // Idempotent: a measured recommendation is not measured again.
    expect(await runRecommendationMeasure(id, new Date(LIVE_AT.getTime() + 71 * DAY))).toEqual({
      measured: 0,
      waiting: 0,
    });
  });
});
