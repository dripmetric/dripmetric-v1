import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePools } from '../pool.js';
import { createProject } from '../projects.js';
import { withProject } from '../scope.js';
import { acceptPendingInvites, createInvite } from '../members.js';
import {
  approveRecommendation,
  dropRecommendation,
  listRecommendations,
  measureRecommendation,
  openRecommendationCount,
  proposeRecommendation,
  RecommendationRefused,
  shipRecommendation,
  type RecommendationInput,
} from '../recommendations.js';
import { adminClient, ensureMigrated, truncateAll } from './helpers.js';

/**
 * Recommendations and proof (M18): the operator proposes, the client approves,
 * shipping marks a change, and nothing is "measured" without a frozen result.
 */

const NOW = new Date('2026-12-06T12:00:00Z');

const INPUT: RecommendationInput = {
  cause: 'declined-first-payments',
  title: 'Give a declined buyer a second way to pay',
  whatToChange: 'Offer a wallet on the decline screen.',
  howMeasured: 'Declined then paid, before and after.',
  deliverable: 'flow',
  evidence: { people: 6, totals: [{ amount: 17400, currency: 'usd' }], windowDays: 30 },
};

async function founder(email: string): Promise<string> {
  const client = await adminClient();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO founder_users (email) VALUES ($1) RETURNING id`,
      [email],
    );
    return rows[0]!.id;
  } finally {
    await client.end();
  }
}

async function setup() {
  const operator = await founder('operator@dripmetric.test');
  const owner = await founder('owner@client.test');
  const project = await createProject({ name: 'Client', ownerUserId: operator });
  await withProject(project.live.id, (db) =>
    createInvite(db, operator, 'owner@client.test', 'owner', NOW),
  );
  await acceptPendingInvites(owner, 'owner@client.test', NOW);
  await onPlan(project.live.id, 'managed');
  return { operator, owner, id: project.live.id };
}

async function onPlan(projectId: number, plan: string): Promise<void> {
  const admin = await adminClient();
  try {
    await admin.query(`UPDATE projects SET plan_code = $2 WHERE id = $1`, [projectId, plan]);
  } finally {
    await admin.end();
  }
}

beforeAll(ensureMigrated);
beforeEach(truncateAll);
afterAll(closePools);

describe('the lifecycle', () => {
  it('goes proposed → approved → shipped → measured, with the client approving', async () => {
    const { operator, owner, id } = await setup();
    const proposed = await withProject(id, (db) => proposeRecommendation(db, operator, INPUT, NOW));
    expect(proposed.status).toBe('proposed');

    // The operator cannot approve a change to the client's product.
    await expect(
      withProject(id, (db) => approveRecommendation(db, operator, proposed.id, NOW)),
    ).rejects.toThrow(/owner approves/);
    const approved = await withProject(id, (db) =>
      approveRecommendation(db, owner, proposed.id, NOW),
    );
    expect(approved.status).toBe('approved');

    const liveAt = new Date(NOW.getTime() - 3_600_000);
    const shipped = await withProject(id, (db) =>
      shipRecommendation(db, operator, proposed.id, liveAt, NOW),
    );
    expect(shipped).toMatchObject({ status: 'shipped', shippedAt: liveAt });
    expect(shipped.changeId).not.toBeNull();

    // Nothing to record is refused: "measured" needs a result.
    await expect(
      withProject(id, (db) => measureRecommendation(db, operator, proposed.id, null, NOW)),
    ).rejects.toThrow(/Too early/);

    // packages/ingest works the result out from events; this stores it.
    const result = { before: { rate: 0.4 }, after: { rate: 0.55 }, verdict: 'better' };
    const measured = await withProject(id, (db) =>
      measureRecommendation(db, null, proposed.id, result, NOW),
    );
    expect(measured).toMatchObject({ status: 'measured', result });
    // Measured once: a second pass cannot overwrite the frozen result.
    await expect(
      withProject(id, (db) =>
        measureRecommendation(db, null, proposed.id, { verdict: 'worse' }, NOW),
      ),
    ).rejects.toThrow(/Only a shipped/);
    expect(await withProject(id, (db) => openRecommendationCount(db))).toBe(0);
  });

  it('marks a change that freezes the thresholds, with the recommendation as its note', async () => {
    const { operator, owner, id } = await setup();
    const r = await withProject(id, (db) => proposeRecommendation(db, operator, INPUT, NOW));
    await withProject(id, (db) => approveRecommendation(db, owner, r.id, NOW));
    const shipped = await withProject(id, (db) => shipRecommendation(db, operator, r.id, NOW, NOW));
    const change = await withProject(id, (db) =>
      db.one<{ note: string; happened_at: Date }>(
        `SELECT note, happened_at FROM changes WHERE project_id = $1 AND id = $2`,
        [db.projectId, shipped.changeId],
      ),
    );
    expect(change).toEqual({ note: INPUT.title, happened_at: NOW });
  });

  it('refuses skipped steps, future ship dates, and dropping what is finished', async () => {
    const { operator, owner, id } = await setup();
    const r = await withProject(id, (db) => proposeRecommendation(db, operator, INPUT, NOW));
    await expect(
      withProject(id, (db) => shipRecommendation(db, operator, r.id, NOW, NOW)),
    ).rejects.toThrow(/Only an approved/);
    await withProject(id, (db) => approveRecommendation(db, owner, r.id, NOW));
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    await expect(
      withProject(id, (db) => shipRecommendation(db, operator, r.id, tomorrow, NOW)),
    ).rejects.toThrow(/future/);
    const dropped = await withProject(id, (db) =>
      dropRecommendation(db, owner, r.id, 'Not now', NOW),
    );
    expect(dropped).toMatchObject({ status: 'dropped', dropReason: 'Not now' });
    await expect(
      withProject(id, (db) => dropRecommendation(db, owner, r.id, '', NOW)),
    ).rejects.toThrow(RecommendationRefused);
  });
});

describe('the plan', () => {
  it('refuses a recommendation on a free project: it is a paid feature, enforced below the page', async () => {
    const { operator, id } = await setup();
    await onPlan(id, 'free');
    await expect(
      withProject(id, (db) => proposeRecommendation(db, operator, INPUT, NOW)),
    ).rejects.toThrow(/paid plans/);
  });
});

describe('the honesty rules', () => {
  it('cannot be marked measured without a result, even by hand in the database', async () => {
    const { operator, id } = await setup();
    const r = await withProject(id, (db) => proposeRecommendation(db, operator, INPUT, NOW));
    const admin = await adminClient();
    try {
      await expect(
        admin.query(
          `UPDATE recommendations SET status = 'measured', measured_at = now() WHERE id = $1`,
          [r.id],
        ),
      ).rejects.toThrow(/recommendations_measured_has_result/);
    } finally {
      await admin.end();
    }
  });

  it('refuses evidence that would identify a person', async () => {
    const { operator, id } = await setup();
    await expect(
      withProject(id, (db) =>
        proposeRecommendation(
          db,
          operator,
          { ...INPUT, evidence: { email: 'someone@x.test' } },
          NOW,
        ),
      ),
    ).rejects.toThrow(/aggregate only/);
  });

  it('is invisible from another project, and only people on the project can propose', async () => {
    const { operator, id } = await setup();
    const outsider = await founder('outsider@else.test');
    const other = await createProject({ name: 'Other', ownerUserId: outsider });
    await withProject(id, (db) => proposeRecommendation(db, operator, INPUT, NOW));
    expect(await withProject(other.live.id, (db) => listRecommendations(db))).toEqual([]);
    await expect(
      withProject(id, (db) => proposeRecommendation(db, outsider, INPUT, NOW)),
    ).rejects.toThrow(/Only someone on this project/);
  });
});
