import { coarseTime, serializePerson, type SerializedPerson } from './serialize.js';
import { PERSON_COLUMNS, toPersonRow, type RawPersonRow } from './person-row.js';
import type { SerializeContext } from './people.js';
import type { ScopedDb } from './scope.js';

/**
 * Reading the journey map (M21–M23). The engine (Rust, `engine/`) writes these
 * tables whole on every run; this file only reads them.
 *
 * People come back serialized through the same gate as every other list
 * (`serializePerson`), so a free project's map lists tags, never names, and its
 * times are coarse.
 */

export type JourneyHealth = 'good' | 'bad' | 'unknown';

export interface JourneyMoney {
  currency: string;
  /** Minor units. A JSON number from the engine; never a float of major units. */
  minor: number;
  basis: 'real' | 'estimate';
  people: number;
  /** An estimate's share who went on to pay, in basis points. */
  shareBp: number | null;
  /** An estimate's typical first payment, in minor units. */
  each: number | null;
}

export interface JourneyCounts {
  reached: number;
  through: number;
  moving: number;
  stuck: number;
  left: number;
  cameBack: number;
  visitors: number;
  paid: number;
}

export interface JourneyNode {
  key: string;
  kind: 'source' | 'step' | 'paid' | 'outcome';
  label: string;
  col: number;
  row: number;
  stepId: number | null;
  optional: boolean;
  people: number;
  counts: JourneyCounts;
  health: JourneyHealth;
  severity: number;
  reason: string;
  rate: number | null;
  benchmark: number | null;
  money: JourneyMoney[];
}

export interface JourneyEdge {
  from: string;
  to: string;
  kind: 'source' | 'next' | 'stuck' | 'left' | 'outcome';
  people: number;
  health: JourneyHealth;
  severity: number;
  reason: string;
  rate: number | null;
  benchmark: number | null;
  money: JourneyMoney[];
}

export type MomentKind =
  | 'tracking-quiet'
  | 'card-failed'
  | 'disputed'
  | 'step-worse'
  | 'stuck-now'
  | 'cancelling'
  | 'source-weaker'
  | 'quiet-payers'
  | 'cancelled'
  | 'refunded';

export interface JourneyMoment {
  key: string;
  kind: MomentKind;
  rank: number;
  nodeKey: string | null;
  people: number;
  since: Date | null;
  latest: Date | null;
  /** 3 today, 2 this week, 1 when you can. */
  urgency: 1 | 2 | 3;
  certainty: 'sure' | 'likely';
  headline: string;
  detail: string;
  money: JourneyMoney[];
}

export interface JourneySummary {
  windowDays: number;
  visitors: number;
  people: number;
  paying: number;
  mainCurrency: string | null;
  payingMoney: JourneyMoney[];
  atRiskMoney: JourneyMoney[];
  lostMoney: JourneyMoney[];
}

export interface JourneyView {
  /** The `now` the engine ran for, and when the run finished. */
  asOf: Date;
  finishedAt: Date;
  summary: JourneySummary | null;
  nodes: JourneyNode[];
  edges: JourneyEdge[];
  moments: JourneyMoment[];
}

/** The latest map, or null when the engine has not run for this project yet. */
export async function readJourney(db: ScopedDb): Promise<JourneyView | null> {
  const run = await db.maybeOne<{ as_of: Date; finished_at: Date; summary: JourneySummary | null }>(
    `SELECT as_of, finished_at, summary FROM journey_runs
      WHERE project_id = $1 ORDER BY finished_at DESC, id DESC LIMIT 1`,
    [db.projectId],
  );
  if (!run) return null;
  const nodes = await db.query<{
    key: string;
    kind: JourneyNode['kind'];
    label: string;
    col: number;
    row: number;
    step_id: number | null;
    optional: boolean;
    people: number;
    counts: JourneyCounts;
    health: JourneyHealth;
    severity: number;
    reason: string;
    rate: number | null;
    benchmark: number | null;
    money: JourneyMoney[];
  }>(
    `SELECT key, kind, label, col, "row", step_id, optional, people, counts, health, severity,
            reason, rate, benchmark, money
       FROM journey_nodes WHERE project_id = $1 ORDER BY col, "row", key`,
    [db.projectId],
  );
  const edges = await db.query<{
    from_key: string;
    to_key: string;
    kind: JourneyEdge['kind'];
    people: number;
    health: JourneyHealth;
    severity: number;
    reason: string;
    rate: number | null;
    benchmark: number | null;
    money: JourneyMoney[];
  }>(
    `SELECT from_key, to_key, kind, people, health, severity, reason, rate, benchmark, money
       FROM journey_edges WHERE project_id = $1 ORDER BY from_key, to_key`,
    [db.projectId],
  );
  const moments = await readMoments(db);
  return {
    asOf: run.as_of,
    finishedAt: run.finished_at,
    summary: run.summary,
    nodes: nodes.map((n) => ({
      key: n.key,
      kind: n.kind,
      label: n.label,
      col: n.col,
      row: n.row,
      stepId: n.step_id,
      optional: n.optional,
      people: n.people,
      counts: n.counts,
      health: n.health,
      severity: n.severity,
      reason: n.reason,
      rate: n.rate,
      benchmark: n.benchmark,
      money: n.money,
    })),
    edges: edges.map((e) => ({
      from: e.from_key,
      to: e.to_key,
      kind: e.kind,
      people: e.people,
      health: e.health,
      severity: e.severity,
      reason: e.reason,
      rate: e.rate,
      benchmark: e.benchmark,
      money: e.money,
    })),
    moments,
  };
}

/** The ranked moments, most important first. */
export async function readMoments(db: ScopedDb): Promise<JourneyMoment[]> {
  const rows = await db.query<{
    key: string;
    kind: MomentKind;
    rank: number;
    node_key: string | null;
    people: number;
    since: Date | null;
    latest: Date | null;
    urgency: 1 | 2 | 3;
    certainty: 'sure' | 'likely';
    headline: string;
    detail: string;
    money: JourneyMoney[];
  }>(
    `SELECT key, kind, rank, node_key, people, since, latest, urgency, certainty, headline,
            detail, money
       FROM journey_moments WHERE project_id = $1 ORDER BY rank`,
    [db.projectId],
  );
  return rows.map((m) => ({
    key: m.key,
    kind: m.kind,
    rank: m.rank,
    nodeKey: m.node_key,
    people: m.people,
    since: m.since,
    latest: m.latest,
    urgency: m.urgency,
    certainty: m.certainty,
    headline: m.headline,
    detail: m.detail,
    money: m.money,
  }));
}

export type JourneyState =
  | 'moving'
  | 'stuck'
  | 'left'
  | 'first-period'
  | 'renewed'
  | 'upgraded'
  | 'quiet-payer'
  | 'cancelling'
  | 'card-failed'
  | 'cancelled'
  | 'refunded';

export interface JourneyPersonRow {
  /** For the person page's link. An internal number, not an identity. */
  userKey: number;
  person: SerializedPerson;
  nodeKey: string;
  state: JourneyState;
  /** Coarse ("this week") unless the person is revealed. */
  since: string;
  sourceKey: string;
  value: { minor: number; currency: string; basis: 'real' | 'estimate' } | null;
}

/** How many people a place lists at most. The map has the count; this is a list. */
export const PLACE_LIST_LIMIT = 100;

/**
 * Which people a place on the map holds.
 *
 * A step or Paid holds everyone at it; `step:12:stuck` holds the stuck ones there;
 * `paid:renewed` holds the payers in that state; a source holds the people who came
 * from it ("Other" is every source not drawn on its own).
 */
function placeFilter(
  nodeKey: string,
  nodes: readonly Pick<JourneyNode, 'key' | 'kind'>[],
): { sql: string; params: unknown[] } | null {
  const node = nodes.find((n) => n.key === nodeKey);
  if (!node) return null;
  if (node.kind === 'source') {
    if (nodeKey === 'source:other') {
      const drawn = nodes.filter((n) => n.kind === 'source').map((n) => n.key);
      return { sql: `p.source_key <> ALL($2::text[])`, params: [drawn] };
    }
    return { sql: `p.source_key = $2`, params: [nodeKey] };
  }
  if (node.kind === 'outcome' && !nodeKey.startsWith('paid:')) {
    const cut = nodeKey.lastIndexOf(':');
    return {
      sql: `p.node_key = $2 AND p.state = $3`,
      params: [nodeKey.slice(0, cut), nodeKey.slice(cut + 1)],
    };
  }
  if (node.kind === 'outcome') {
    // `paid:left` and `paid:stuck` are the people at Paid who have not paid yet.
    const state = nodeKey.slice('paid:'.length);
    if (state === 'stuck' || state === 'left' || state === 'moving') {
      return { sql: `p.node_key = 'paid' AND p.state = $2`, params: [state] };
    }
  }
  return { sql: `p.node_key = $2`, params: [nodeKey] };
}

/** The people at one place on the map, most money first, then the longest there. */
export async function journeyPlacePeople(
  db: ScopedDb,
  context: SerializeContext,
  nodeKey: string,
  options: { limit?: number } = {},
): Promise<JourneyPersonRow[]> {
  const nodes = await db.query<{ key: string; kind: JourneyNode['kind'] }>(
    `SELECT key, kind FROM journey_nodes WHERE project_id = $1`,
    [db.projectId],
  );
  const filter = placeFilter(nodeKey, nodes);
  if (!filter) return [];
  const limitParam = `$${filter.params.length + 2}`;
  const rows = await db.query<
    RawPersonRow & {
      node_key: string;
      state: JourneyState;
      since: Date;
      source_key: string;
      value_minor: string | null;
      value_currency: string | null;
      value_basis: 'real' | 'estimate' | null;
    }
  >(
    `SELECT ${PERSON_COLUMNS}, p.node_key, p.state, p.since, p.source_key,
            p.value_minor::text AS value_minor, p.value_currency, p.value_basis
       FROM journey_people p
       JOIN end_users u ON u.project_id = p.project_id AND u.user_key = p.user_key
      WHERE p.project_id = $1 AND ${filter.sql}
        AND u.deleted_at IS NULL AND NOT u.internal
      ORDER BY p.value_minor DESC NULLS LAST, p.since, p.user_key
      LIMIT ${limitParam}`,
    [db.projectId, ...filter.params, options.limit ?? PLACE_LIST_LIMIT],
  );
  return rows.map((row) => toJourneyPerson(row, context));
}

function toJourneyPerson(
  row: RawPersonRow & {
    node_key: string;
    state: JourneyState;
    since: Date;
    source_key: string;
    value_minor: string | null;
    value_currency: string | null;
    value_basis: 'real' | 'estimate' | null;
  },
  context: SerializeContext,
): JourneyPersonRow {
  const person = serializePerson(toPersonRow(row), context);
  return {
    userKey: row.user_key,
    person,
    nodeKey: row.node_key,
    state: row.state,
    since: person.masked ? coarseTime(row.since, context.now) : row.since.toISOString(),
    sourceKey: row.source_key,
    value:
      row.value_minor === null || row.value_currency === null || row.value_basis === null
        ? null
        : {
            minor: Number(row.value_minor),
            currency: row.value_currency,
            basis: row.value_basis,
          },
  };
}

export interface JourneyStepRow {
  label: string;
  position: number;
  optional: boolean;
  /** Coarse unless revealed. Null when they never got there. */
  entered: string | null;
  completed: string | null;
}

export interface JourneyPersonPage {
  row: JourneyPersonRow;
  steps: JourneyStepRow[];
  /** What their payments add up to, from the engine's fold. Money is not identity. */
  billing: {
    currency: string | null;
    firstAmount: number | null;
    lastAmount: number | null;
    renewals: number;
    firstPaid: string | null;
    lastPaid: string | null;
    failedSince: string | null;
    cancelScheduled: string | null;
    cancelled: string | null;
    refunded: string | null;
    disputed: string | null;
  } | null;
  /**
   * The reason they picked in Stripe's cancellation flow, as Stripe's fixed value
   * (`too_expensive`, …), from their latest cancellation (M25). Not identity: one of
   * eight words. Their free-text comment is never read.
   */
  cancelFeedback: string | null;
}

/**
 * How many people who cancelled picked each reason in Stripe's cancellation flow
 * (M25), most first. Counts only; for the "cancelled" place on the map. People who
 * picked nothing are counted as `null`.
 */
export async function journeyCancelReasons(
  db: ScopedDb,
  nodeKey: string,
): Promise<{ feedback: string | null; people: number }[]> {
  const rows = await db.query<{ feedback: string | null; people: string }>(
    `SELECT f.feedback, count(*) AS people
       FROM journey_people p
       LEFT JOIN LATERAL (${LATEST_FEEDBACK_SQL}) f ON true
      WHERE p.project_id = $1 AND p.node_key = $2
      GROUP BY f.feedback
      ORDER BY count(*) DESC, f.feedback NULLS LAST`,
    [db.projectId, nodeKey],
  );
  return rows.map((row) => ({ feedback: row.feedback, people: Number(row.people) }));
}

/** One person's latest Stripe cancellation reason; `p` is a journey_people row. */
const LATEST_FEEDBACK_SQL = `
  SELECT e.props->>'feedback' AS feedback
    FROM events e
    JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
   WHERE e.project_id = p.project_id AND e.user_key = p.user_key
     AND n.canonical = 'Subscription Cancelled'
   ORDER BY e.occurred_at DESC
   LIMIT 1`;

/** The engine's fold, as it serializes it (camelCase, times in microseconds). */
interface Fold {
  currency?: string | null;
  firstAmount?: number | null;
  lastAmount?: number | null;
  renewals?: number;
  firstPaidAt?: number | null;
  lastPaidAt?: number | null;
  failedSince?: number | null;
  cancelScheduledAt?: number | null;
  cancelledAt?: number | null;
  refundedAt?: number | null;
  disputedAt?: number | null;
}

/** One person on the map, with the steps they took and what they paid. */
export async function journeyPerson(
  db: ScopedDb,
  context: SerializeContext,
  userKey: number,
): Promise<JourneyPersonPage | null> {
  const row = await db.maybeOne<
    RawPersonRow & {
      node_key: string;
      state: JourneyState;
      since: Date;
      source_key: string;
      value_minor: string | null;
      value_currency: string | null;
      value_basis: 'real' | 'estimate' | null;
    }
  >(
    `SELECT ${PERSON_COLUMNS}, p.node_key, p.state, p.since, p.source_key,
            p.value_minor::text AS value_minor, p.value_currency, p.value_basis
       FROM journey_people p
       JOIN end_users u ON u.project_id = p.project_id AND u.user_key = p.user_key
      WHERE p.project_id = $1 AND p.user_key = $2
        AND u.deleted_at IS NULL AND NOT u.internal`,
    [db.projectId, userKey],
  );
  if (!row) return null;
  const journeyRow = toJourneyPerson(row, context);
  const masked = journeyRow.person.masked;
  const when = (at: Date | null): string | null =>
    at === null ? null : masked ? coarseTime(at, context.now) : at.toISOString();
  const fromMicros = (us: number | null | undefined): string | null =>
    us === null || us === undefined ? null : when(new Date(Math.floor(us / 1000)));

  const steps = await db.query<{
    label: string;
    position: number;
    importance: string;
    entered_at: Date | null;
    completed_at: Date | null;
  }>(
    `SELECT st.label, st.position, st.importance,
            s.first_entered_at AS entered_at, s.first_completed_at AS completed_at
       FROM funnel_steps st
       JOIN funnels f ON f.project_id = st.project_id AND f.id = st.funnel_id AND f.is_active
       LEFT JOIN user_step_state s
         ON s.project_id = st.project_id AND s.step_id = st.id AND s.user_key = $2
      WHERE st.project_id = $1
      ORDER BY st.position`,
    [db.projectId, userKey],
  );
  const fold = await db.maybeOne<{ fold: Fold }>(
    `SELECT fold FROM journey_billing WHERE project_id = $1 AND user_key = $2`,
    [db.projectId, userKey],
  );
  const f = fold?.fold;
  const feedback = await db.maybeOne<{ feedback: string | null }>(
    `SELECT f.feedback
       FROM (SELECT $1::int AS project_id, $2::int AS user_key) p
       LEFT JOIN LATERAL (${LATEST_FEEDBACK_SQL}) f ON true`,
    [db.projectId, userKey],
  );
  return {
    row: journeyRow,
    cancelFeedback: feedback?.feedback ?? null,
    steps: steps.map((s) => ({
      label: s.label,
      position: s.position,
      optional: s.importance === 'optional',
      entered: when(s.entered_at),
      completed: when(s.completed_at),
    })),
    billing: f
      ? {
          currency: f.currency ?? null,
          firstAmount: f.firstAmount ?? null,
          lastAmount: f.lastAmount ?? null,
          renewals: f.renewals ?? 0,
          firstPaid: fromMicros(f.firstPaidAt),
          lastPaid: fromMicros(f.lastPaidAt),
          failedSince: fromMicros(f.failedSince),
          cancelScheduled: fromMicros(f.cancelScheduledAt),
          cancelled: fromMicros(f.cancelledAt),
          refunded: fromMicros(f.refundedAt),
          disputed: fromMicros(f.disputedAt),
        }
      : null,
  };
}
