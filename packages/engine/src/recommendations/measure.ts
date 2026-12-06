import type { AuditLineKey } from '../audit/money.js';

/**
 * Did the recommended change work? (M18) Pure: counts in, verdict out.
 *
 * Each cause is measured by the metric its template promises (`howMeasured` in
 * library.ts), over two equal windows either side of the moment the change went live.
 * Every metric is a share where higher is better — declined buyers who then paid,
 * failed renewals recovered, payments not refunded — so one comparison serves them all.
 *
 * Found while building M18: the funnel's Changes comparison (M10) only measures a
 * change on one funnel step, and most of these causes happen around payments, not in
 * a step. Measuring them by the funnel would have left every recommendation unmeasured
 * forever.
 */

/** Below this many people in either window, the honest verdict is "too few to tell". */
export const CAUSE_MEASURE_MIN_PER_WINDOW = 20;
/** |z| at or above this is a difference chance is unlikely to explain (95%, two-sided). */
export const CAUSE_MEASURE_Z = 1.96;

/**
 * When a window holds too few, the comparison waits and widens before it freezes
 * "too few to tell": `signalDays` each side, then twice that, then four times, never
 * more than CAUSE_MEASURE_MAX_DAYS.
 *
 * Found in the real-world check (docs/real-world-check.md): a client at $10k a month
 * has roughly 15–35 failed renewals a month, so a 21-day window often holds fewer than
 * 20, and a fix judged once would be frozen as "too few" for good — the client would
 * pay for changes that are never judged. Wider windows cost time, not honesty: the
 * verdict still needs CAUSE_MEASURE_MIN_PER_WINDOW people on each side.
 */
export const CAUSE_MEASURE_WIDENINGS = [1, 2, 4] as const;
/** The widest window on each side: a quarter. Past that, too much else has changed. */
export const CAUSE_MEASURE_MAX_DAYS = 90;

/** The window lengths a cause is tried at, in order, each side of the change. */
export function causeMeasureWindows(signalDays: number): number[] {
  const days = CAUSE_MEASURE_WIDENINGS.map((k) =>
    Math.min(signalDays * k, Math.max(signalDays, CAUSE_MEASURE_MAX_DAYS)),
  );
  return [...new Set(days)];
}

export interface CauseWindow {
  /** How many people the metric is about (declined buyers, failed renewals, payers…). */
  base: number;
  /** Of them, how many had the good outcome. */
  good: number;
}

export type CauseVerdict = 'better' | 'worse' | 'no-difference' | 'too-few';

export interface CauseComparison {
  cause: string;
  verdict: CauseVerdict;
  windowDays: number;
  before: CauseWindow & { rate: number | null };
  after: CauseWindow & { rate: number | null };
  /** One plain sentence (CLAUDE.md rule 7). */
  says: string;
  /** How it was worked out, shown beside the verdict. */
  formula: string;
}

/** What "good" means for each cause, in words for the sentence. */
export const CAUSE_METRIC: Readonly<Record<AuditLineKey, string>> = {
  'declined-first-payments': 'of people whose first payment was declined went on to pay',
  'failed-renewals': 'of failed renewals were recovered',
  'checkout-drops': 'of people who started checkout paid within two hours',
  'trials-ended-unpaid': 'of trials ended with a payment',
  'high-intent-quiet': 'of quiet high-intent people paid within 14 days',
  cancellations: 'of paying customers did not cancel',
  refunds: 'of payments were not refunded',
  disputes: 'of payments were not disputed',
};

const pct = (rate: number | null) => (rate === null ? '—' : `${(rate * 100).toFixed(1)}%`);

export function compareCause(
  cause: AuditLineKey,
  before: CauseWindow,
  after: CauseWindow,
  windowDays: number,
): CauseComparison {
  const rate = (w: CauseWindow) => (w.base === 0 ? null : Math.min(1, w.good / w.base));
  const b = { ...before, rate: rate(before) };
  const a = { ...after, rate: rate(after) };
  const metric = CAUSE_METRIC[cause];
  const formula = `before: ${before.good} of ${before.base}; after: ${after.good} of ${after.base}; ${windowDays} days each side; two-proportion test at 95%`;

  if (before.base < CAUSE_MEASURE_MIN_PER_WINDOW || after.base < CAUSE_MEASURE_MIN_PER_WINDOW) {
    return {
      cause,
      verdict: 'too-few',
      windowDays,
      before: b,
      after: a,
      says: `Too few to tell: ${before.base} before and ${after.base} after, and a fair comparison needs at least ${CAUSE_MEASURE_MIN_PER_WINDOW} on each side. ${pct(b.rate)} → ${pct(a.rate)} ${metric}.`,
      formula,
    };
  }

  const pooled = (before.good + after.good) / (before.base + after.base);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / before.base + 1 / after.base));
  const diff = (a.rate ?? 0) - (b.rate ?? 0);
  const z = se === 0 ? 0 : diff / se;
  const verdict: CauseVerdict =
    Math.abs(z) < CAUSE_MEASURE_Z ? 'no-difference' : z > 0 ? 'better' : 'worse';

  const lead =
    verdict === 'better'
      ? 'It worked'
      : verdict === 'worse'
        ? 'It made things worse'
        : 'No difference chance cannot explain';
  return {
    cause,
    verdict,
    windowDays,
    before: b,
    after: a,
    says: `${lead}: ${pct(b.rate)} before and ${pct(a.rate)} after ${metric}, across ${before.base + after.base} people.`,
    formula,
  };
}
