import { markChange } from './changes.js';
import { can, entitlements } from './entitlements.js';
import { roleOf } from './members.js';
import { withoutProject, type ScopedDb, type UnscopedDb } from './scope.js';

/**
 * Recommendations and proof (M18): proposed → approved → shipped → measured.
 *
 * Who does what follows the service: the operator (a member) proposes; the CLIENT (an
 * owner) approves — it is their product being changed; whoever ships the change marks
 * it shipped, which marks a change and freezes the thresholds; and nothing is
 * "measured" without a result, a rule the database itself enforces
 * (`recommendations_measured_has_result`).
 *
 * The result is worked out in `packages/ingest` (recommendations/measure.ts), which
 * reads events; this file only stores it, so it stays free of the engine.
 */

export type RecommendationStatus = 'proposed' | 'approved' | 'shipped' | 'measured' | 'dropped';

export interface RecommendationInput {
  cause: string;
  title: string;
  whatToChange: string;
  howMeasured: string;
  deliverable: string;
  /** Aggregate only: people, totals, formula, window, date. Never a person. */
  evidence: Record<string, unknown>;
}

export interface Recommendation extends RecommendationInput {
  id: string;
  status: RecommendationStatus;
  changeId: string | null;
  result: unknown;
  dropReason: string | null;
  createdAt: Date;
  approvedAt: Date | null;
  shippedAt: Date | null;
  measuredAt: Date | null;
}

export class RecommendationRefused extends Error {}

interface Row {
  id: string;
  cause: string;
  title: string;
  what_to_change: string;
  how_measured: string;
  deliverable: string;
  evidence: Record<string, unknown>;
  status: RecommendationStatus;
  change_id: string | null;
  result: unknown;
  drop_reason: string | null;
  created_at: Date;
  approved_at: Date | null;
  shipped_at: Date | null;
  measured_at: Date | null;
}

function toRecommendation(row: Row): Recommendation {
  return {
    id: row.id,
    cause: row.cause,
    title: row.title,
    whatToChange: row.what_to_change,
    howMeasured: row.how_measured,
    deliverable: row.deliverable,
    evidence: row.evidence,
    status: row.status,
    changeId: row.change_id,
    result: row.result,
    dropReason: row.drop_reason,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    shippedAt: row.shipped_at,
    measuredAt: row.measured_at,
  };
}

/** Evidence keys that would identify a person. Refused outright, not filtered. */
const PERSONAL_KEYS = /^(email|name|userId|user_id|externalId|personKey|people_list|customer)$/i;

function assertAggregate(evidence: Record<string, unknown>): void {
  for (const key of Object.keys(evidence)) {
    if (PERSONAL_KEYS.test(key)) {
      throw new RecommendationRefused(
        `Evidence is aggregate only; "${key}" would identify someone.`,
      );
    }
  }
}

async function requireOnProject(db: ScopedDb, userId: string): Promise<void> {
  if ((await roleOf(db, userId)) === null) {
    throw new RecommendationRefused('Only someone on this project can do that.');
  }
}

async function audit(db: ScopedDb, actor: string, action: string, id: string, now: Date) {
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [db.projectId, actor, action, id, now],
  );
}

async function load(db: ScopedDb, id: string): Promise<Recommendation> {
  // Ids arrive from forms: anything but a number is "no such", not a database error.
  if (!/^\d{1,18}$/.test(id))
    throw new RecommendationRefused('No such recommendation on this project.');
  const row = await db.maybeOne<Row>(
    `SELECT * FROM recommendations WHERE project_id = $1 AND id = $2`,
    [db.projectId, id],
  );
  if (!row) throw new RecommendationRefused('No such recommendation on this project.');
  return toRecommendation(row);
}

export async function proposeRecommendation(
  db: ScopedDb,
  actorUserId: string,
  input: RecommendationInput,
  now: Date,
): Promise<Recommendation> {
  await requireOnProject(db, actorUserId);
  // A paid feature (`suggested_actions`, brief §2), enforced where it is written, like
  // masking — not only hidden on a page.
  if (!can(await entitlements(db), 'suggested_actions')) {
    throw new RecommendationRefused('Recommendations come with the paid plans.');
  }
  assertAggregate(input.evidence);
  const row = await db.one<Row>(
    `INSERT INTO recommendations
       (project_id, cause, title, what_to_change, how_measured, deliverable, evidence, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
     RETURNING *`,
    [
      db.projectId,
      input.cause,
      input.title,
      input.whatToChange,
      input.howMeasured,
      input.deliverable,
      JSON.stringify(input.evidence),
      actorUserId,
      now,
    ],
  );
  await audit(db, actorUserId, 'recommendation.proposed', row.id, now);
  return toRecommendation(row);
}

/** The client approves: it is their product. Owner only. */
export async function approveRecommendation(
  db: ScopedDb,
  actorUserId: string,
  id: string,
  now: Date,
): Promise<Recommendation> {
  if ((await roleOf(db, actorUserId)) !== 'owner') {
    throw new RecommendationRefused('The project’s owner approves changes to their product.');
  }
  const current = await load(db, id);
  if (current.status !== 'proposed') {
    throw new RecommendationRefused(`It is ${current.status}, not waiting for approval.`);
  }
  const row = await db.one<Row>(
    `UPDATE recommendations SET status = 'approved', approved_by = $3, approved_at = $4
      WHERE project_id = $1 AND id = $2 RETURNING *`,
    [db.projectId, id, actorUserId, now],
  );
  await audit(db, actorUserId, 'recommendation.approved', id, now);
  return toRecommendation(row);
}

/**
 * The change went live. Marks a change at that moment — freezing every step's
 * thresholds (M6) — so the before-and-after is measured against a bar that did not
 * move. Anyone on the project can say it shipped.
 */
export async function shipRecommendation(
  db: ScopedDb,
  actorUserId: string,
  id: string,
  liveAt: Date,
  now: Date,
  /** The funnel step the change is on, for a custom recommendation measured by the funnel. */
  stepId: number | null = null,
): Promise<Recommendation> {
  await requireOnProject(db, actorUserId);
  const current = await load(db, id);
  if (current.status !== 'approved') {
    throw new RecommendationRefused('Only an approved recommendation can be marked shipped.');
  }
  if (liveAt.getTime() > now.getTime()) {
    throw new RecommendationRefused('A change cannot have gone live in the future.');
  }
  const change = await markChange(
    db,
    { stepId, happenedAt: liveAt, note: current.title },
    actorUserId,
  );
  const row = await db.one<Row>(
    `UPDATE recommendations SET status = 'shipped', change_id = $3, shipped_at = $4
      WHERE project_id = $1 AND id = $2 RETURNING *`,
    [db.projectId, id, change.id, liveAt],
  );
  await audit(db, actorUserId, 'recommendation.shipped', id, now);
  return toRecommendation(row);
}

/**
 * Stores the measured result. The caller worked it out once the comparison's window
 * had finished (packages/ingest recommendations/measure.ts); until then the honest
 * answer is "too early", and the caller says that instead of calling this.
 */
export async function measureRecommendation(
  db: ScopedDb,
  actorUserId: string | null,
  id: string,
  result: unknown,
  now: Date,
): Promise<Recommendation> {
  const current = await load(db, id);
  if (current.status !== 'shipped' || current.changeId === null) {
    throw new RecommendationRefused('Only a shipped recommendation can be measured.');
  }
  if (result === null || result === undefined) {
    throw new RecommendationRefused('Too early: there is no result to record yet.');
  }
  const row = await db.one<Row>(
    `UPDATE recommendations SET status = 'measured', result = $3::jsonb, measured_at = $4
      WHERE project_id = $1 AND id = $2 AND status = 'shipped' RETURNING *`,
    [db.projectId, id, JSON.stringify(result), now],
  );
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'recommendation.measured', $3, $4)`,
    [db.projectId, actorUserId, id, now],
  );
  return toRecommendation(row);
}

/** The change a shipped recommendation marked: its step and any frozen funnel result. */
export async function recommendationChange(
  db: ScopedDb,
  changeId: string,
): Promise<{ stepId: number | null; result: unknown } | null> {
  const row = await db.maybeOne<{ step_id: number | null; result: unknown }>(
    `SELECT step_id, result FROM changes WHERE project_id = $1 AND id = $2`,
    [db.projectId, changeId],
  );
  return row ? { stepId: row.step_id, result: row.result } : null;
}

export async function dropRecommendation(
  db: ScopedDb,
  actorUserId: string,
  id: string,
  reason: string,
  now: Date,
): Promise<Recommendation> {
  await requireOnProject(db, actorUserId);
  const current = await load(db, id);
  if (current.status === 'measured' || current.status === 'dropped') {
    throw new RecommendationRefused(`It is already ${current.status}.`);
  }
  const row = await db.one<Row>(
    `UPDATE recommendations SET status = 'dropped', drop_reason = $3, dropped_at = $4
      WHERE project_id = $1 AND id = $2 RETURNING *`,
    [db.projectId, id, reason.slice(0, 500) || null, now],
  );
  await audit(db, actorUserId, 'recommendation.dropped', id, now);
  return toRecommendation(row);
}

export async function listRecommendations(db: ScopedDb): Promise<Recommendation[]> {
  const rows = await db.query<Row>(
    `SELECT * FROM recommendations WHERE project_id = $1
      ORDER BY CASE status WHEN 'proposed' THEN 0 WHEN 'approved' THEN 1 WHEN 'shipped' THEN 2
                           WHEN 'measured' THEN 3 ELSE 4 END, created_at DESC`,
    [db.projectId],
  );
  return rows.map(toRecommendation);
}

export async function getRecommendation(db: ScopedDb, id: string): Promise<Recommendation> {
  return load(db, id);
}

/** Projects with a shipped recommendation waiting to be measured: the nightly sweep's list. */
export async function projectsWithShippedRecommendations(): Promise<number[]> {
  return withoutProject(
    'worker-sweep',
    async (db: UnscopedDb) => {
      const rows = await db.query<{ project_id: number }>(
        `SELECT DISTINCT r.project_id
           FROM recommendations r
           JOIN projects p ON p.id = r.project_id AND p.deleted_at IS NULL
          WHERE r.status = 'shipped'
          ORDER BY r.project_id`,
      );
      return rows.map((row) => row.project_id);
    },
    { worker: true },
  );
}

/** Proposed, approved or shipped: work still in flight. */
export async function openRecommendationCount(db: ScopedDb): Promise<number> {
  const row = await db.one<{ n: string }>(
    `SELECT count(*) AS n FROM recommendations
      WHERE project_id = $1 AND status IN ('proposed', 'approved', 'shipped')`,
    [db.projectId],
  );
  return Number(row.n);
}
