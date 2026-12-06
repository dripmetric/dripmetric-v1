import {
  entitlements,
  getRecommendation,
  limitOf,
  listChanges,
  listRecommendations,
  measureRecommendation,
  recommendationChange,
  RecommendationRefused,
  withProject,
  type Recommendation,
  type ScopedDb,
} from '@dripmetric/db';
import {
  causeMeasureWindows,
  compareCause,
  FIX_LIBRARY,
  type AuditLineKey,
  type CauseComparison,
  type CauseWindow,
} from '@dripmetric/engine';
import { compareOneChange } from '../alerts/reports.js';
import { AUDIT_EVENTS } from '../audit/money-facts.js';

/**
 * Measuring a shipped recommendation (M18).
 *
 * An audit cause is measured by the metric its fix template promises, over two equal
 * windows either side of the moment the change went live: `signalDays` before, and
 * `signalDays` after. A custom recommendation is measured by the funnel step it was
 * shipped against (M10's Changes comparison). Either way the result is frozen once
 * it can be, and "too early" is said rather than guessed.
 *
 * Every count is worked out again from raw events (CLAUDE.md rule 10): nothing here
 * reads a stored number except the frozen funnel result M10 already keeps.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * How long the good outcome may take to arrive after the moment that starts it. The
 * same windows the money audit (M16) and the leaks (M8) use, so a recommendation is
 * judged by the yardstick that found the cause.
 */
export const CAUSE_FOLLOW_MS: Readonly<Record<AuditLineKey, number>> = {
  'declined-first-payments': 14 * DAY_MS,
  'failed-renewals': 14 * DAY_MS,
  // The last-moment-drop leak's own window (brief §8.3).
  'checkout-drops': 2 * HOUR_MS,
  'trials-ended-unpaid': 7 * DAY_MS,
  'high-intent-quiet': 14 * DAY_MS,
  cancellations: 0,
  refunds: 0,
  disputes: 0,
};

const PAYMENT_EVENTS = [AUDIT_EVENTS.started, AUDIT_EVENTS.renewed, AUDIT_EVENTS.paymentRecovered];
const FIRST_PAYMENT_EVENTS = [AUDIT_EVENTS.started, AUDIT_EVENTS.checkoutCompleted];
/** Not in AUDIT_EVENTS: the audit reads trial endings from the leak, this reads the event. */
const TRIAL_ENDED = 'Trial Ended';

export function isAuditCause(cause: string): cause is AuditLineKey {
  return Object.prototype.hasOwnProperty.call(FIX_LIBRARY, cause);
}

/** When a `days`-wide window after shipping, and its follow-up, are over. */
function windowOverAt(shippedAt: Date, cause: AuditLineKey, days: number): Date {
  return new Date(shippedAt.getTime() + days * DAY_MS + CAUSE_FOLLOW_MS[cause]);
}

/** When an audit-cause recommendation can FIRST be judged: both windows and the follow-up over. */
export function measurableFrom(recommendation: Recommendation): Date | null {
  if (!isAuditCause(recommendation.cause) || recommendation.shippedAt === null) return null;
  return windowOverAt(
    recommendation.shippedAt,
    recommendation.cause,
    FIX_LIBRARY[recommendation.cause].signalDays,
  );
}

/**
 * The next date it can be judged, as of `now`: the first window still to finish, or
 * the widest one when every window has finished (it is judged on the next pass).
 * What the monthly report prints, so a fix that is waiting for a wider window is not
 * shown with a date that has already passed.
 */
export function nextJudgementAt(recommendation: Recommendation, now: Date): Date | null {
  if (!isAuditCause(recommendation.cause) || recommendation.shippedAt === null) return null;
  const shippedAt = recommendation.shippedAt;
  const cause = recommendation.cause;
  const dates = causeMeasureWindows(FIX_LIBRARY[cause].signalDays).map((days) =>
    windowOverAt(shippedAt, cause, days),
  );
  return dates.find((date) => date.getTime() > now.getTime()) ?? dates[dates.length - 1] ?? null;
}

interface Range {
  from: Date;
  to: Date;
}

/**
 * People who hit `startEvent` in the range, and of them how many reached one of
 * `goodEvents` within `followMs` of the first time. Per person, not per event: one
 * buyer declined three times is one declined buyer.
 */
async function followedWindow(
  db: ScopedDb,
  range: Range,
  startEvent: string,
  goodEvents: readonly string[],
  followMs: number,
): Promise<CauseWindow> {
  const row = await db.one<{ base: string; good: string }>(
    `WITH named AS MATERIALIZED (
       SELECT CASE WHEN e.user_key IS NOT NULL THEN 'u:' || e.user_key ELSE 'a:' || e.anon_key END AS person,
              e.occurred_at, e.props, n.canonical
         FROM events e
         JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
        WHERE e.project_id = $1 AND n.canonical = ANY($2::text[])
          AND (e.user_key IS NOT NULL OR e.anon_key IS NOT NULL)
          AND e.occurred_at >= $3
          AND e.occurred_at < $4::timestamptz + make_interval(secs => $6)
     ), firsts AS (
       SELECT person, min(occurred_at) AS at, bool_or(props->>'paid' = 'true') AS paid_flag
         FROM named
        WHERE canonical = $5 AND occurred_at >= $3 AND occurred_at < $4
        GROUP BY person
     )
     SELECT count(*) AS base,
            count(*) FILTER (WHERE f.paid_flag IS TRUE OR EXISTS (
              SELECT 1 FROM named g
               WHERE g.person = f.person AND g.canonical = ANY($7::text[])
                 AND g.occurred_at > f.at
                 AND g.occurred_at <= f.at + make_interval(secs => $6)
            )) AS good
       FROM firsts f`,
    [
      db.projectId,
      [startEvent, ...goodEvents],
      range.from,
      range.to,
      startEvent,
      followMs / 1000,
      goodEvents,
    ],
  );
  return { base: Number(row.base), good: Number(row.good) };
}

/** Quiet high-intent people (the leak, M8) in the range, and how many paid within the follow-up. */
async function quietWindow(db: ScopedDb, range: Range, followMs: number): Promise<CauseWindow> {
  const row = await db.one<{ base: string; good: string }>(
    `WITH fired AS (
       SELECT subject_key AS key, min(fired_at) AS at
         FROM leak_instances
        WHERE project_id = $1 AND leak_type = 'high-intent-quiet' AND subject_kind = 'user'
          AND state <> 'suppressed' AND fired_at >= $2 AND fired_at < $3
        GROUP BY subject_key
     )
     SELECT count(*) AS base,
            count(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM events e
                JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
               WHERE e.project_id = $1 AND e.user_key = f.key AND n.canonical = ANY($4::text[])
                 AND e.occurred_at > f.at AND e.occurred_at <= f.at + make_interval(secs => $5)
            )) AS good
       FROM fired f`,
    [db.projectId, range.from, range.to, FIRST_PAYMENT_EVENTS, followMs / 1000],
  );
  return { base: Number(row.base), good: Number(row.good) };
}

/**
 * A share that should NOT happen: payments in the range, and how many were not
 * refunded (or disputed). Counted per event, because the template's measure is
 * "refunds per hundred payments".
 */
async function perPaymentWindow(
  db: ScopedDb,
  range: Range,
  badEvent: string,
): Promise<CauseWindow> {
  const row = await db.one<{ payments: string; bad: string }>(
    `SELECT count(*) FILTER (WHERE n.canonical = ANY($4::text[])) AS payments,
            count(*) FILTER (WHERE n.canonical = $5) AS bad
       FROM events e
       JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
      WHERE e.project_id = $1 AND e.occurred_at >= $2 AND e.occurred_at < $3`,
    [db.projectId, range.from, range.to, PAYMENT_EVENTS, badEvent],
  );
  const base = Number(row.payments);
  return { base, good: Math.max(0, base - Number(row.bad)) };
}

/**
 * Paying customers seen in the range (a payment or a cancellation), and how many did
 * not cancel. A cancellation at the period's end has no payment in the range, which
 * is why it counts towards the base as well.
 */
async function cancellationWindow(db: ScopedDb, range: Range): Promise<CauseWindow> {
  const row = await db.one<{ base: string; cancelled: string }>(
    `SELECT count(DISTINCT person) AS base,
            count(DISTINCT person) FILTER (WHERE canonical = $5) AS cancelled
       FROM (
         SELECT CASE WHEN e.user_key IS NOT NULL THEN 'u:' || e.user_key ELSE 'a:' || e.anon_key END AS person,
                n.canonical
           FROM events e
           JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
          WHERE e.project_id = $1 AND e.occurred_at >= $2 AND e.occurred_at < $3
            AND (e.user_key IS NOT NULL OR e.anon_key IS NOT NULL)
            AND (n.canonical = ANY($4::text[]) OR n.canonical = $5)
       ) seen`,
    [db.projectId, range.from, range.to, PAYMENT_EVENTS, AUDIT_EVENTS.cancelled],
  );
  const base = Number(row.base);
  return { base, good: base - Number(row.cancelled) };
}

export async function causeWindow(
  db: ScopedDb,
  cause: AuditLineKey,
  range: Range,
): Promise<CauseWindow> {
  const follow = CAUSE_FOLLOW_MS[cause];
  switch (cause) {
    case 'declined-first-payments':
      return followedWindow(db, range, AUDIT_EVENTS.declined, FIRST_PAYMENT_EVENTS, follow);
    case 'failed-renewals':
      return followedWindow(
        db,
        range,
        AUDIT_EVENTS.paymentFailed,
        [AUDIT_EVENTS.paymentRecovered, AUDIT_EVENTS.renewed],
        follow,
      );
    case 'checkout-drops':
      return followedWindow(db, range, AUDIT_EVENTS.checkoutStarted, FIRST_PAYMENT_EVENTS, follow);
    case 'trials-ended-unpaid':
      return followedWindow(db, range, TRIAL_ENDED, FIRST_PAYMENT_EVENTS, follow);
    case 'high-intent-quiet':
      return quietWindow(db, range, follow);
    case 'cancellations':
      return cancellationWindow(db, range);
    case 'refunds':
      return perPaymentWindow(db, range, AUDIT_EVENTS.refund);
    case 'disputes':
      return perPaymentWindow(db, range, AUDIT_EVENTS.dispute);
  }
}

/** The before-and-after for an audit cause, `days` each side of the moment it shipped. */
export async function compareRecommendation(
  db: ScopedDb,
  cause: AuditLineKey,
  liveAt: Date,
  days: number = FIX_LIBRARY[cause].signalDays,
): Promise<CauseComparison> {
  const span = days * DAY_MS;
  const before = await causeWindow(db, cause, {
    from: new Date(liveAt.getTime() - span),
    to: liveAt,
  });
  const after = await causeWindow(db, cause, {
    from: liveAt,
    to: new Date(liveAt.getTime() + span),
  });
  return compareCause(cause, before, after, days);
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Measures one shipped recommendation now, or says plainly why it cannot be yet.
 * `actorUserId` is null when the nightly job does it.
 */
export async function measureShippedRecommendation(
  db: ScopedDb,
  actorUserId: string | null,
  id: string,
  now: Date,
): Promise<Recommendation> {
  const recommendation = await getRecommendation(db, id);
  if (recommendation.status !== 'shipped' || recommendation.changeId === null) {
    throw new RecommendationRefused('Only a shipped recommendation can be measured.');
  }

  if (isAuditCause(recommendation.cause)) {
    const from = measurableFrom(recommendation);
    if (from === null || from.getTime() > now.getTime()) {
      throw new RecommendationRefused(
        `Too early: the before-and-after can be judged from ${from ? isoDay(from) : 'when it ships'}.`,
      );
    }
    // The widest window that has finished. Too few in it, and a wider one still to
    // come: wait for that rather than freeze "too few" (CAUSE_MEASURE_WIDENINGS).
    const cause = recommendation.cause;
    const shippedAt = recommendation.shippedAt as Date;
    const windows = causeMeasureWindows(FIX_LIBRARY[cause].signalDays);
    const finished = windows.filter(
      (days) => windowOverAt(shippedAt, cause, days).getTime() <= now.getTime(),
    );
    const days = finished[finished.length - 1] as number;
    const comparison = await compareRecommendation(db, cause, shippedAt, days);
    const wider = windows.find((d) => d > days);
    if (comparison.verdict === 'too-few' && wider !== undefined) {
      throw new RecommendationRefused(
        `Too few to tell yet: ${comparison.before.base} before and ${comparison.after.base} after, ${days} days each side. It is compared again over ${wider} days each side from ${isoDay(windowOverAt(shippedAt, cause, wider))}.`,
      );
    }
    return measureRecommendation(db, actorUserId, id, comparison, now);
  }

  // A custom recommendation: measured by the funnel step it was shipped against (M10).
  const change = await recommendationChange(db, recommendation.changeId);
  if (change === null || change.stepId === null) {
    throw new RecommendationRefused(
      'This one was shipped without a funnel step, so there is nothing to measure it by. Drop it with a note on what happened.',
    );
  }
  let result = change.result;
  if (result === null) {
    const marked = (await listChanges(db)).find((c) => c.id === recommendation.changeId);
    const maxDays = limitOf(await entitlements(db), 'change_window_days_max');
    const comparison = marked ? await compareOneChange(db, marked, now, maxDays) : null;
    result = comparison !== null && comparison.final ? comparison : null;
  }
  if (result === null) {
    throw new RecommendationRefused(
      'Too early: the funnel step’s before-and-after has not finished its window yet.',
    );
  }
  return measureRecommendation(db, actorUserId, id, result, now);
}

/** The nightly pass for one project: measure everything whose window is over. */
export async function runRecommendationMeasure(
  projectId: number,
  now: Date,
): Promise<{ measured: number; waiting: number }> {
  return withProject(projectId, async (db) => {
    let measured = 0;
    let waiting = 0;
    for (const recommendation of await listRecommendations(db)) {
      if (recommendation.status !== 'shipped') continue;
      try {
        await measureShippedRecommendation(db, null, recommendation.id, now);
        measured += 1;
      } catch (error) {
        if (!(error instanceof RecommendationRefused)) throw error;
        waiting += 1;
      }
    }
    return { measured, waiting };
  });
}
