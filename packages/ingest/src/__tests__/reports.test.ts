import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closePools,
  createProject,
  markChange,
  reportRecipients,
  unsubscribeByToken,
  withoutProject,
  withProject,
  type ScopedDb,
} from '@dripmetric/db';
import { MIN_USERS_PER_WINDOW } from '@dripmetric/engine';
import {
  changeComparisons,
  runDailyDigest,
  runWeeklyReport,
  type OutgoingEmail,
} from '../alerts/reports.js';
import { ensureMigrated, resetData } from './helpers.js';

/**
 * The weekly report, the digest and the Changes comparison against a real database
 * (brief §9, M10's exit checks).
 *
 * Email is injected, so nothing here calls Resend (CLAUDE.md rule 3).
 */

/** Monday 2 November 2026, 09:00 in Berlin (08:00Z). The report is due. */
const MONDAY_MORNING = new Date('2026-11-02T08:00:00Z');
/** Sunday, same hour: not due. */
const SUNDAY_MORNING = new Date('2026-11-01T08:00:00Z');
const DAY = 86_400_000;

function mailbox() {
  const sent: OutgoingEmail[] = [];
  return {
    sent,
    send: (email: OutgoingEmail) => {
      sent.push(email);
      return Promise.resolve();
    },
  };
}

async function makeProject(settings: Record<string, unknown> = {}) {
  const created = await createProject({
    name: 'Ledgerly',
    timezone: 'Europe/Berlin',
    settings: { listPriceAmount: 4_900, listPriceCurrency: 'usd', ...settings },
  });
  // A founder to email. Founder accounts are not tenant data, so they are created
  // unscoped, as sign-in does; inside a project the account tables' RLS refuses it
  // (migration 0018).
  const user = await withoutProject('test-fixture', (db) =>
    db.one<{ id: string }>(
      `INSERT INTO founder_users (email) VALUES ('founder@example.test')
       ON CONFLICT (lower(email)) DO UPDATE SET last_seen_at = now()
       RETURNING id`,
    ),
  );
  await withProject(created.live.id, (db) =>
    db.exec(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [
      db.projectId,
      user.id,
    ]),
  );
  return created.live.id;
}

interface FixtureMoment {
  key: string;
  kind: string;
  urgency: 1 | 2 | 3;
  headline: string;
  latest: Date;
  nodeKey?: string;
  money?: { currency: string; minor: number; basis: 'real' | 'estimate' }[];
}

const CARD: FixtureMoment = {
  key: 'card-failed',
  kind: 'card-failed',
  urgency: 3,
  headline: "2 paying customers' cards failed and nothing has been paid since.",
  latest: new Date('2026-11-02T06:00:00Z'),
  nodeKey: 'paid:card-failed',
  money: [{ currency: 'usd', minor: 9_800, basis: 'real' }],
};

const QUIET: FixtureMoment = {
  key: 'quiet-payers',
  kind: 'quiet-payers',
  urgency: 1,
  headline: '3 paying customers have not used the product for 14 days or more.',
  latest: new Date('2026-10-20T06:00:00Z'),
  nodeKey: 'paid:quiet-payer',
};

/**
 * A map as the journey engine would leave it: one run, a step, Paid, and the given
 * moments. Written directly, because these tests are about the messages, and the
 * engine's own tests are about how the map is drawn.
 */
async function drawMap(db: ScopedDb, asOf: Date, moments: FixtureMoment[]): Promise<void> {
  await db.exec(`DELETE FROM journey_moments WHERE project_id = $1`, [db.projectId]);
  await db.exec(`DELETE FROM journey_nodes WHERE project_id = $1`, [db.projectId]);
  await db.exec(
    `INSERT INTO journey_runs (project_id, mode, as_of, engine_version, finished_at, people, summary)
     VALUES ($1, 'full', $2, 'test', $2, 40, $3::jsonb)`,
    [
      db.projectId,
      asOf,
      JSON.stringify({
        windowDays: 90,
        visitors: 0,
        people: 40,
        paying: 12,
        mainCurrency: 'usd',
        payingMoney: [{ currency: 'usd', minor: 58_800, basis: 'real', people: 12 }],
        atRiskMoney: [{ currency: 'usd', minor: 9_800, basis: 'real', people: 2 }],
        lostMoney: [],
      }),
    ],
  );
  await db.exec(
    `INSERT INTO journey_nodes (project_id, key, kind, label, col, "row", health, severity, reason)
     VALUES ($1, 'step:1', 'step', 'Connect a bank', 1, 0, 'bad', 2,
             '61% got through in the last 30 days, against 80% in the 60 days before.'),
            ($1, 'paid', 'paid', 'Paid', 2, 0, 'unknown', 0, 'Nothing to compare it with yet.')`,
    [db.projectId],
  );
  for (const [i, m] of moments.entries()) {
    await db.exec(
      `INSERT INTO journey_moments (project_id, key, kind, rank, node_key, people, since, latest,
                                    urgency, certainty, headline, detail, money)
       VALUES ($1, $2, $3, $4, $5, 2, $6, $6, $7, 'sure', $8, 'How it was worked out.', $9::jsonb)`,
      [
        db.projectId,
        m.key,
        m.kind,
        i + 1,
        m.nodeKey ?? null,
        m.latest,
        m.urgency,
        m.headline,
        JSON.stringify(m.money ?? []),
      ],
    );
  }
}

describe('the weekly message', () => {
  beforeAll(ensureMigrated);
  beforeEach(resetData);

  it('goes out on Monday morning in the founder\u2019s timezone, led by what needs them', async () => {
    const projectId = await makeProject();
    await withProject(projectId, (db) => drawMap(db, MONDAY_MORNING, [CARD, QUIET]));

    const mail = mailbox();
    const result = await runWeeklyReport(projectId, MONDAY_MORNING, {
      send: mail.send,
      appUrl: 'https://app.example.test',
    });

    expect(result.ran).toBe(true);
    expect(result.recipients).toBe(1);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.subject).toBe(
      "Ledgerly: 2 paying customers' cards failed and nothing has been paid since",
    );
    expect(mail.sent[0]?.to).toBe('founder@example.test');
    expect(mail.sent[0]?.text).toContain('12 customers paying now, $588.00 each period.');
    expect(mail.sent[0]?.text).toContain('Connect a bank (severity 2 of 3)');
    expect(mail.sent[0]?.text).toContain('journey?at=paid%3Acard-failed#place');
    expect(mail.sent[0]?.html).toContain('Open your map');
  });

  it('does not go out on a Sunday, or before morning', async () => {
    const projectId = await makeProject();
    await withProject(projectId, (db) => drawMap(db, SUNDAY_MORNING, [CARD]));

    const sunday = mailbox();
    const notYet = await runWeeklyReport(projectId, SUNDAY_MORNING, { send: sunday.send });
    expect(notYet.ran).toBe(false);
    expect(notYet.why).toContain('not Monday');
    expect(sunday.sent).toHaveLength(0);

    // 05:00 Berlin on the Monday: still too early.
    const dawn = mailbox();
    const early = await runWeeklyReport(projectId, new Date('2026-11-02T04:00:00Z'), {
      send: dawn.send,
    });
    expect(early.ran).toBe(false);
    expect(early.why).toContain('not yet morning');
  });

  it('sends once a week however often the hourly sweep runs', async () => {
    const projectId = await makeProject();
    await withProject(projectId, (db) => drawMap(db, MONDAY_MORNING, [CARD]));

    const mail = mailbox();
    const first = await runWeeklyReport(projectId, MONDAY_MORNING, { send: mail.send });
    const second = await runWeeklyReport(
      projectId,
      new Date(MONDAY_MORNING.getTime() + 3_600_000),
      { send: mail.send },
    );

    expect(first.ran).toBe(true);
    expect(second.ran).toBe(false);
    expect(second.why).toContain('already went out');
    expect(mail.sent).toHaveLength(1);
  });

  it('still goes out in a quiet week, and waits for a map before the first one', async () => {
    const projectId = await makeProject();
    const none = mailbox();
    const before = await runWeeklyReport(projectId, MONDAY_MORNING, { send: none.send });
    expect(before.ran).toBe(false);
    expect(before.why).toContain('no map yet');

    await withProject(projectId, (db) => drawMap(db, MONDAY_MORNING, []));
    const quiet = mailbox();
    const result = await runWeeklyReport(projectId, MONDAY_MORNING, { send: quiet.send });
    expect(result.ran).toBe(true);
    expect(quiet.sent[0]?.subject).toBe(
      'Ledgerly: 12 customers paying, nothing needs you this week',
    );
  });

  it('carries a working one-click unsubscribe, and honours it next week', async () => {
    const projectId = await makeProject();
    await withProject(projectId, (db) => drawMap(db, MONDAY_MORNING, [CARD]));

    const mail = mailbox();
    await runWeeklyReport(projectId, MONDAY_MORNING, {
      send: mail.send,
      appUrl: 'https://app.example.test',
    });

    const link = /token=([A-Za-z0-9_-]+)/.exec(mail.sent[0]?.text ?? '');
    expect(link).not.toBeNull();

    const token = link?.[1] ?? '';
    const done = await withProject(projectId, (db) =>
      unsubscribeByToken(db, token, MONDAY_MORNING),
    );
    expect(done).toBe(true);

    // The following Monday: still due, but nobody wants it.
    const next = mailbox();
    const after = await runWeeklyReport(projectId, new Date(MONDAY_MORNING.getTime() + 7 * DAY), {
      send: next.send,
    });
    expect(after.recipients).toBe(0);
    expect(next.sent).toHaveLength(0);
  });

  it('hands out an unsubscribe token once, because only the hash is kept', async () => {
    const projectId = await makeProject();
    const first = await withProject(projectId, reportRecipients);
    const second = await withProject(projectId, reportRecipients);

    expect(first[0]?.unsubscribeToken).toBeTypeOf('string');
    // The row already exists, and its token is a hash we cannot reverse.
    expect(second[0]?.unsubscribeToken).toBeNull();
  });

  it('includes the payback line only when the price is in USD', async () => {
    const usd = await makeProject({ listPriceAmount: 900, listPriceCurrency: 'usd' });
    await withProject(usd, (db) => drawMap(db, MONDAY_MORNING, [CARD]));
    const usdMail = mailbox();
    await runWeeklyReport(usd, MONDAY_MORNING, { send: usdMail.send });
    // $9.00 → ceil(24.99 / 9) = 3.
    expect(usdMail.sent[0]?.text).toContain('Starter is $24.99');
    expect(usdMail.sent[0]?.text).toContain('saving 3');

    await resetData();
    const eur = await makeProject({ listPriceAmount: 900, listPriceCurrency: 'eur' });
    await withProject(eur, (db) => drawMap(db, MONDAY_MORNING, [CARD]));
    const eurMail = mailbox();
    await runWeeklyReport(eur, MONDAY_MORNING, { send: eurMail.send });
    expect(eurMail.sent[0]?.text).not.toContain('Starter is');
  });
});

describe('the daily message', () => {
  beforeAll(ensureMigrated);
  beforeEach(resetData);

  /** 19:00 Berlin: the daily hour has passed. */
  const EVENING = new Date('2026-11-02T18:00:00Z');

  it('sends one message on a day when something new needs the founder', async () => {
    const projectId = await makeProject({ alertChannel: 'email-digest' });
    await withProject(projectId, (db) => drawMap(db, EVENING, [CARD, QUIET]));

    const mail = mailbox();
    const result = await runDailyDigest(projectId, EVENING, { send: mail.send });

    expect(result.ran).toBe(true);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.subject).toContain('cards failed');
    // "When you can" waits for Monday.
    expect(mail.sent[0]?.text).not.toContain('have not used the product');
  });

  it('sends nothing when nothing new needs the founder, and keeps looking', async () => {
    const projectId = await makeProject({ alertChannel: 'email-digest' });
    await withProject(projectId, (db) => drawMap(db, EVENING, [QUIET]));
    const mail = mailbox();
    const result = await runDailyDigest(projectId, EVENING, { send: mail.send });
    expect(result.ran).toBe(false);
    expect(result.why).toBe('Nothing new needs you today.');
    expect(mail.sent).toHaveLength(0);

    // A card fails later that evening: the next sweep says so the same day.
    const later = new Date(EVENING.getTime() + 2 * 3_600_000);
    await withProject(projectId, (db) =>
      drawMap(db, later, [{ ...CARD, latest: new Date(later.getTime() - 600_000) }, QUIET]),
    );
    const again = await runDailyDigest(projectId, later, { send: mail.send });
    expect(again.ran).toBe(true);
    expect(mail.sent).toHaveLength(1);
  });

  it('does not repeat yesterday\u2019s news', async () => {
    const projectId = await makeProject({ alertChannel: 'email-digest' });
    await withProject(projectId, (db) => drawMap(db, EVENING, [CARD]));
    const mail = mailbox();
    await runDailyDigest(projectId, EVENING, { send: mail.send });

    const tomorrow = new Date(EVENING.getTime() + DAY);
    await withProject(projectId, (db) => drawMap(db, tomorrow, [CARD]));
    const result = await runDailyDigest(projectId, tomorrow, { send: mail.send });
    expect(result.ran).toBe(false);
    expect(mail.sent).toHaveLength(1);
  });

  it('sends nothing to a project that has a chat app', async () => {
    // Brief §9: the digest is for "founders with neither chat app".
    const projectId = await makeProject({ alertChannel: 'slack' });
    await withProject(projectId, (db) => drawMap(db, EVENING, [CARD]));

    const mail = mailbox();
    const result = await runDailyDigest(projectId, EVENING, { send: mail.send });
    expect(result.ran).toBe(false);
    expect(result.why).toContain('chat app');
  });

  it('sends one message a day however often the sweep runs', async () => {
    const projectId = await makeProject({ alertChannel: 'email-digest' });
    await withProject(projectId, (db) => drawMap(db, EVENING, [CARD]));

    const mail = mailbox();
    await runDailyDigest(projectId, EVENING, { send: mail.send });
    const again = await runDailyDigest(projectId, new Date(EVENING.getTime() + 3_600_000), {
      send: mail.send,
    });

    expect(again.ran).toBe(false);
    expect(mail.sent).toHaveLength(1);
  });
});

describe('the before-and-after comparison', () => {
  beforeAll(ensureMigrated);
  beforeEach(resetData);

  const CHANGED_AT = new Date('2026-10-01T00:00:00Z');
  const NOW = new Date('2026-10-31T00:00:00Z');

  /** A funnel with one step, and `n` users either side of the change. */
  async function funnelWithTraffic(
    db: ScopedDb,
    before: { entered: number; completed: number },
    after: { entered: number; completed: number },
  ): Promise<string> {
    const funnel = await db.one<{ id: number }>(
      `INSERT INTO funnels (project_id, name, is_active) VALUES ($1, 'Main', true) RETURNING id`,
      [db.projectId],
    );
    const step = await db.one<{ id: number }>(
      `INSERT INTO funnel_steps (project_id, funnel_id, position, label, event_name, importance)
       VALUES ($1, $2, 1, 'Connect a data source', 'Core Action Done', 'key') RETURNING id`,
      [db.projectId, funnel.id],
    );

    let n = 0;
    const add = async (at: Date, count: number, completed: number) => {
      for (let i = 0; i < count; i++) {
        n++;
        const user = await db.one<{ user_key: number }>(
          `INSERT INTO end_users (project_id, external_id, traits) VALUES ($1, $2, '{}'::jsonb)
           RETURNING user_key`,
          [db.projectId, `u${n}`],
        );
        await db.exec(
          `INSERT INTO user_step_state
             (project_id, user_key, step_id, first_entered_at, first_completed_at, visits)
           VALUES ($1, $2, $3, $4, $5, 1)`,
          [db.projectId, user.user_key, step.id, at, i < completed ? at : null],
        );
      }
    };

    // Ten days either side of the change, inside the equal windows.
    await add(new Date(CHANGED_AT.getTime() - 10 * DAY), before.entered, before.completed);
    await add(new Date(CHANGED_AT.getTime() + 10 * DAY), after.entered, after.completed);

    const marked = await markChange(
      db,
      { stepId: step.id, happenedAt: CHANGED_AT, note: 'shortened the step 2 form' },
      null,
    );
    return marked.id;
  }

  it('says "too early to tell" under 100 users in a window', async () => {
    // M10 exit check.
    const projectId = await makeProject();
    await withProject(projectId, (db) =>
      funnelWithTraffic(db, { entered: 120, completed: 40 }, { entered: 40, completed: 20 }),
    );

    const [comparison] = await withProject(projectId, (db) => changeComparisons(db, NOW));
    expect(comparison?.comparison.verdict).toBe('too-early');
    expect(comparison?.comparison.says).toContain('Too early to tell');
    expect(comparison?.comparison.says).toContain(`${MIN_USERS_PER_WINDOW - 40} more users`);
  });

  it('prints the brief’s sentence once both windows are full, and freezes it', async () => {
    const projectId = await makeProject();
    await withProject(projectId, (db) =>
      funnelWithTraffic(db, { entered: 150, completed: 60 }, { entered: 150, completed: 90 }),
    );

    const [first] = await withProject(projectId, (db) => changeComparisons(db, NOW));
    expect(first?.comparison.verdict).toBe('improved');
    expect(first?.comparison.says).toContain('went from 40.0% to 60.0%');
    expect(first?.comparison.final).toBe(true);

    /*
     * Frozen: read back a week later, with a wider window available, the sentence is
     * the same one the founder was already told.
     */
    const [later] = await withProject(projectId, (db) =>
      changeComparisons(db, new Date(NOW.getTime() + 7 * DAY)),
    );
    expect(later?.comparison.says).toBe(first?.comparison.says);
  });

  it('appears in the weekly message', async () => {
    const projectId = await makeProject();
    await withProject(projectId, async (db) => {
      await funnelWithTraffic(db, { entered: 150, completed: 60 }, { entered: 150, completed: 90 });
      await drawMap(db, new Date('2026-11-02T08:00:00Z'), []);
    });

    const mail = mailbox();
    // The Monday after `NOW`, so the change has both windows.
    await runWeeklyReport(projectId, new Date('2026-11-02T08:00:00Z'), { send: mail.send });

    expect(mail.sent[0]?.text).toContain('shortened the step 2 form');
    expect(mail.sent[0]?.text).toContain('went from 40.0% to 60.0%');
  });
});

describe('closing the pools', () => {
  it('closes', async () => {
    await closePools();
  });
});
