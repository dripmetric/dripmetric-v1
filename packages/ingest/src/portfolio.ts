import {
  MANAGED_HOURS_CAP_MINUTES,
  memberships,
  minutesThisMonth,
  draftsWaiting,
  openRecommendationCount,
  withProject,
  type ProjectRole,
} from '@dripmetric/db';
import { buildMoneyAudit, type AuditLineKey, type Money } from '@dripmetric/engine';
import { loadAuditReadiness, loadMoneyAuditFacts } from './audit/money-facts.js';

/**
 * The operator's portfolio (M17): every client on one screen.
 *
 * One person serving 20 clients cannot open 20 dashboards a day. This is the list
 * that says where to look: money at stake this month, what is not ready, what is
 * broken, and how much of the month's time each client has already taken.
 *
 * Each project is read inside its own scope, so row-level security still stands
 * between one client and the next even on a page that shows them all — the list of
 * projects comes from this person's memberships and nothing else.
 */

export interface PortfolioRow {
  projectId: number;
  publicId: string;
  name: string;
  role: ProjectRole;
  planCode: string;
  /** Lost or at risk in the last 30 days, per currency. */
  atStake: Money[];
  topCause: AuditLineKey | null;
  ready: boolean;
  /** The first readiness check that failed, in its own words. */
  notReadyBecause: string | null;
  stripe: 'connected' | 'error' | 'none';
  openTrackingProblems: number;
  minutesThisMonth: number;
  overCap: boolean;
  lastReportAt: Date | null;
  openRecommendations: number;
  /** Monthly reports drafted and waiting for the operator to review and send (M19). */
  monthlyDraftsWaiting: number;
}

export async function loadPortfolio(userId: string, now: Date): Promise<PortfolioRow[]> {
  const rows: PortfolioRow[] = [];
  for (const membership of await memberships(userId)) {
    rows.push(
      await withProject(membership.projectId, async (db) => {
        const readiness = await loadAuditReadiness(db, now);
        const facts = await loadMoneyAuditFacts(db, readiness.asOf);
        const audit = buildMoneyAudit(facts, 30);
        const minutes = await minutesThisMonth(db, now);
        const report = await db.one<{ last: Date | null }>(
          `SELECT max(sent_at) AS last FROM report_runs WHERE project_id = $1`,
          [db.projectId],
        );
        const failed = readiness.checks.find((check) => !check.ok);
        return {
          projectId: membership.projectId,
          publicId: membership.publicId,
          name: membership.name,
          role: membership.role,
          planCode: membership.planCode,
          atStake: audit.atStake,
          topCause: audit.topCauses[0] ?? null,
          ready: readiness.ready,
          notReadyBecause: failed?.says ?? null,
          stripe:
            readiness.stripe === null
              ? 'none'
              : readiness.stripe.lastErrorKind
                ? 'error'
                : 'connected',
          openTrackingProblems: readiness.findings.length,
          minutesThisMonth: minutes,
          overCap: minutes > MANAGED_HOURS_CAP_MINUTES,
          lastReportAt: report.last,
          openRecommendations: await openRecommendationCount(db),
          monthlyDraftsWaiting: await draftsWaiting(db),
        };
      }),
    );
  }
  return rows;
}
