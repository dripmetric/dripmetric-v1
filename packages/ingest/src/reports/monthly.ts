import {
  can,
  claimMonthlySend,
  currentProject,
  entitlements,
  getMonthlyReport,
  listRecommendations,
  MonthlyReportRefused,
  openTrackingFindings,
  ownerEmails,
  storeMonthlyDraft,
  stripeConnection,
  withProject,
  type ScopedDb,
} from '@dripmetric/db';
import {
  buildMoneyAudit,
  buildMonthlyReport,
  LEDGER_WINDOW_DAYS,
  monthPeriod,
  previousMonthKey,
  renderMonthlyReport,
  type LedgerFact,
  type LeakType,
  type MonthlyRecommendationFact,
  type MonthlyReport,
  type MonthlyReportFacts,
  type MonthPeriod,
} from '@dripmetric/engine';
import type { SendEmail } from '../alerts/reports.js';
import { AUDIT_EVENTS, loadAuditReadiness, loadMoneyAuditFacts } from '../audit/money-facts.js';
import { nextJudgementAt } from '../recommendations/measure.js';

/**
 * The monthly client report (M19): facts from rows, drafting, and sending once.
 *
 * Everything is counted again from raw events and leak records (CLAUDE.md rule 10);
 * the built report is then FROZEN as a draft, so the operator reviews exactly what the
 * client will read.
 */

/**
 * What counts as money paid in: the invoice a subscription pays, and a one-time
 * Stripe checkout. A subscription's checkout is not counted as well — its first
 * invoice is the same money, and counting both would double it.
 */
const INVOICE_EVENTS = [AUDIT_EVENTS.started, AUDIT_EVENTS.renewed, AUDIT_EVENTS.paymentRecovered];
/** Stripe's `mode` for a one-time checkout, carried as the `plan` property (stripe/map.ts). */
const ONE_TIME_CHECKOUT_MODE = 'payment';

interface MoneyRow {
  amount: string | null;
  currency: string | null;
}

const toNumber = (value: string | null) => {
  const n = value === null ? null : Number(value);
  return n !== null && Number.isFinite(n) ? n : null;
};

async function paidIn(db: ScopedDb, period: MonthPeriod): Promise<MonthlyReportFacts['paidIn']> {
  const rows = await db.query<MoneyRow>(
    `SELECT e.props->>'amount' AS amount, lower(e.props->>'currency') AS currency
       FROM events e
       JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
      WHERE e.project_id = $1 AND e.occurred_at >= $2 AND e.occurred_at < $3
        AND (n.canonical = ANY($4::text[])
             OR (n.canonical = $5 AND e.props->>'plan' = $6))`,
    [
      db.projectId,
      period.from,
      period.to,
      INVOICE_EVENTS,
      AUDIT_EVENTS.checkoutCompleted,
      ONE_TIME_CHECKOUT_MODE,
    ],
  );
  const totals = new Map<string, number>();
  for (const row of rows) {
    const amount = toNumber(row.amount);
    if (amount === null || row.currency === null) continue;
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + amount);
  }
  return {
    payments: rows.length,
    totals: [...totals.entries()]
      .map(([currency, amount]) => ({ amount, currency }))
      .sort((a, b) => b.amount - a.amount),
  };
}

/**
 * The ledger: for each person, their first payment this month that arrived within
 * LEDGER_WINDOW_DAYS after a leak was flagged FOR THAT SAME PERSON — joined on the
 * person's key, never on time alone, so a payment is never credited to a flag about
 * someone else. One payment per person, credited to the most recent flag before it.
 * Leaks about a funnel step, not a person, never enter it.
 */
export async function ledgerFacts(db: ScopedDb, period: MonthPeriod): Promise<LedgerFact[]> {
  const rows = await db.query<{
    leak_type: LeakType;
    amount: string | null;
    currency: string | null;
  }>(
    `WITH pays AS (
       SELECT e.user_key, e.occurred_at, e.props
         FROM events e
         JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
        WHERE e.project_id = $1 AND e.user_key IS NOT NULL
          AND e.occurred_at >= $2 AND e.occurred_at < $3
          AND (n.canonical = ANY($4::text[])
               OR (n.canonical = $5 AND e.props->>'plan' = $6))
     )
     SELECT DISTINCT ON (p.user_key)
            flag.leak_type, p.props->>'amount' AS amount, lower(p.props->>'currency') AS currency
       FROM pays p
       JOIN LATERAL (
         SELECT l.leak_type, l.fired_at
           FROM leak_instances l
          WHERE l.project_id = $1 AND l.subject_kind = 'user' AND l.subject_key = p.user_key
            AND l.state <> 'suppressed'
            AND l.fired_at < p.occurred_at
            AND l.fired_at >= p.occurred_at - make_interval(days => $7)
          ORDER BY l.fired_at DESC
          LIMIT 1
       ) flag ON true
      ORDER BY p.user_key, p.occurred_at`,
    [
      db.projectId,
      period.from,
      period.to,
      INVOICE_EVENTS,
      AUDIT_EVENTS.checkoutCompleted,
      ONE_TIME_CHECKOUT_MODE,
      LEDGER_WINDOW_DAYS,
    ],
  );
  return rows.map((row) => ({
    leakType: row.leak_type,
    amount: toNumber(row.amount),
    currency: row.currency,
  }));
}

async function healthFacts(db: ScopedDb, now: Date): Promise<string[]> {
  const lines: string[] = [];
  for (const finding of await openTrackingFindings(db))
    lines.push(`${finding.says} ${finding.fix}`);
  const stripe = await stripeConnection(db);
  if (stripe?.lastErrorKind) {
    lines.push(
      stripe.lastErrorKind === 'auth' || stripe.lastErrorKind === 'permission'
        ? 'Stripe stopped letting us read payments: the restricted key was removed or lost a permission.'
        : 'Reading Stripe failed on the last try; it is retried every five minutes.',
    );
  }
  if (stripe && stripe.unlinkedMessages > 0) {
    lines.push(
      `${stripe.unlinkedMessages} Stripe payments could not be tied to a person yet. They count in the money totals; send the Stripe customer id when someone signs up to link them.`,
    );
  }
  const readiness = await loadAuditReadiness(db, now);
  for (const check of readiness.checks) {
    if (!check.ok && check.key !== 'tracking-healthy') lines.push(check.says);
  }
  return lines;
}

function recommendationFacts(
  recommendations: Awaited<ReturnType<typeof listRecommendations>>,
  period: MonthPeriod,
  now: Date,
): MonthlyRecommendationFact[] {
  return recommendations
    .filter((r) => r.status !== 'dropped' && r.createdAt.getTime() < period.to.getTime())
    .filter((r) => r.measuredAt === null || r.measuredAt.getTime() >= period.from.getTime())
    .map((r) => {
      const result = (r.result ?? null) as { says?: unknown; formula?: unknown } | null;
      return {
        title: r.title,
        status: r.status,
        liveFrom: r.shippedAt,
        judgedFrom: nextJudgementAt(r, now),
        says: typeof result?.says === 'string' ? result.says : null,
        formula: typeof result?.formula === 'string' ? result.formula : null,
      };
    });
}

export async function monthlyReportFacts(
  db: ScopedDb,
  periodKey: string,
  now: Date,
): Promise<MonthlyReportFacts> {
  const project = await currentProject(db);
  const period = monthPeriod(periodKey, project.timezone);
  const auditFacts = await loadMoneyAuditFacts(db, period.to);
  const recommendations = await listRecommendations(db);
  return {
    projectName: project.name,
    period,
    simulated: project.settings.simulatedData,
    paidIn: await paidIn(db, period),
    audit: buildMoneyAudit(auditFacts, period.days),
    recommendations: recommendationFacts(recommendations, period, now),
    causesInHand: recommendations
      .filter((r) => r.status === 'proposed' || r.status === 'approved' || r.status === 'shipped')
      .map((r) => r.cause),
    ledger: await ledgerFacts(db, period),
    health: await healthFacts(db, now),
  };
}

export interface MonthlyDraftResult {
  drafted: boolean;
  why: string;
  periodKey: string | null;
}

/**
 * Drafts last month's report for one project, if it has the feature and the month
 * has not been drafted. Run daily by the worker; the unique key makes a second run,
 * or a second worker, a no-op.
 */
export async function draftMonthlyReport(
  db: ScopedDb,
  now: Date,
  options: { periodKey?: string; rebuild?: boolean } = {},
): Promise<MonthlyDraftResult> {
  if (!can(await entitlements(db), 'monthly_report')) {
    return {
      drafted: false,
      why: 'The monthly report comes with the managed plan.',
      periodKey: null,
    };
  }
  const project = await currentProject(db);
  const periodKey = options.periodKey ?? previousMonthKey(now, project.timezone);
  const period = monthPeriod(periodKey, project.timezone);
  if (period.to.getTime() > now.getTime()) {
    return { drafted: false, why: 'That month is not over yet.', periodKey };
  }
  if (options.rebuild !== true && (await getMonthlyReport(db, periodKey, now)) !== null) {
    return { drafted: false, why: 'Already drafted.', periodKey };
  }
  // Data, not the project's age: a client connected this week has months of Stripe
  // history, and last month's report is exactly what they should get first.
  const before = await db.maybeOne(
    `SELECT 1 FROM events WHERE project_id = $1 AND occurred_at < $2 LIMIT 1`,
    [db.projectId, period.to],
  );
  if (before === null) {
    return { drafted: false, why: 'There is no data from that month or before it.', periodKey };
  }
  const report = buildMonthlyReport(await monthlyReportFacts(db, periodKey, now));
  const stored = await storeMonthlyDraft(db, periodKey, report, now, {
    rebuild: options.rebuild === true,
  });
  return { drafted: stored, why: stored ? 'Drafted.' : 'Already drafted.', periodKey };
}

/** The worker's entry point: one project, its own scope. */
export async function runMonthlyDraft(projectId: number, now: Date): Promise<MonthlyDraftResult> {
  return withProject(projectId, (db) => draftMonthlyReport(db, now), { worker: true });
}

/**
 * Sends a reviewed draft to the project's owners — the client — once.
 *
 * The claim (draft → sent) and the emails happen in the caller's transaction: if an
 * email fails, the claim rolls back and the operator can send again. The share link's
 * token exists only in this function and the emails it sends.
 */
export async function sendMonthlyReport(
  db: ScopedDb,
  actorUserId: string | null,
  periodKey: string,
  now: Date,
  options: { send: SendEmail; appUrl: string | null },
): Promise<{ recipients: number; subject: string }> {
  const stored = await getMonthlyReport(db, periodKey, now);
  if (!stored || stored.status !== 'draft') {
    throw new MonthlyReportRefused('Already sent, or there is no draft for that month.');
  }
  const recipients = await ownerEmails(db);
  if (recipients.length === 0)
    throw new MonthlyReportRefused('The project has no owner to send it to.');
  const report = stored.content as MonthlyReport;
  const project = await currentProject(db);
  const { shareToken, report: sent } = await claimMonthlySend(
    db,
    actorUserId,
    periodKey,
    recipients.length,
    report.subject,
    now,
  );
  const shareUrl = options.appUrl ? `${options.appUrl}/r/${project.publicId}/${shareToken}` : null;
  const rendered = renderMonthlyReport(report, {
    projectName: project.name,
    operatorNote: stored.operatorNote,
    shareUrl,
    shareExpires: sent.shareExpiresAt,
  });
  for (const to of recipients) {
    await options.send({ to, subject: report.subject, text: rendered.text, html: rendered.html });
  }
  return { recipients: recipients.length, subject: report.subject };
}
