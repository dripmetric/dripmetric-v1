import {
  changeWindowCounts,
  currentProject,
  entitlements,
  lastDailyMessage,
  limitOf,
  listChanges,
  readJourney,
  recordReportRun,
  reportAlreadySent,
  reportRecipients,
  storeChangeResult,
  withProject,
  type JourneyView,
  type ScopedDb,
} from '@dripmetric/db';
import {
  compareChange,
  dailyMessage,
  equalWindows,
  localDayKey,
  localHour,
  localWeekday,
  paybackLine,
  weeklyMessage,
  type ChangeComparison,
  type MessageMoment,
} from '@dripmetric/engine';

/**
 * The weekly message, the daily message and the Changes comparison (brief §9, M24).
 *
 * Both messages are built from the journey engine's ranked moments and link into the
 * map (message first, then map, then person). All three are jobs, and all take `now`,
 * because all are about the founder's own clock: Monday morning in their time zone,
 * one message a day in their time zone, and equal windows either side of a change.
 *
 * Sending is injected. The worker passes a Resend-backed sender, the dev preview
 * route renders to the page, and tests pass a recorder, so no test ever calls a paid
 * API (CLAUDE.md rule 3).
 */

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export type SendEmail = (email: OutgoingEmail) => Promise<void>;

/** Brief §9: "Monday morning in the founder's timezone." */
export const REPORT_WEEKDAY = 1;
export const REPORT_HOUR = 8;
/** Brief §9: the daily email goes out once a day, in the evening, if there is news. */
export const DIGEST_HOUR = 18;
/** Brief §12: quiet hours start at 22:00, so news after then waits for tomorrow. */
export const DIGEST_LAST_HOUR = 22;

// --- Building the messages ------------------------------------------------------

function messageMoments(view: JourneyView): MessageMoment[] {
  return view.moments.map((m) => ({
    key: m.key,
    nodeKey: m.nodeKey,
    latest: m.latest,
    urgency: m.urgency,
    certainty: m.certainty,
    headline: m.headline,
    money: m.money,
  }));
}

/**
 * The weekly message for one project at `now`, or null before the first map.
 * Exported for the dev preview, which shows exactly what Monday would send.
 */
export async function buildWeeklyMessage(
  db: ScopedDb,
  now: Date,
  options: { appUrl?: string | null; unsubscribeUrl?: string | null } = {},
) {
  const project = await currentProject(db);
  const view = await readJourney(db);
  if (view === null) return null;

  const plan = await entitlements(db);
  const change = await lastChangeFact(
    db,
    await listChanges(db),
    now,
    limitOf(plan, 'change_window_days_max'),
  );
  const atRisk = view.moments.filter((m) => m.urgency >= 2).reduce((sum, m) => sum + m.people, 0);
  const price = project.settings.listPriceAmount ?? null;
  const currency = project.settings.listPriceCurrency ?? 'usd';

  return weeklyMessage({
    projectName: project.name,
    weekLabel: localDayKey(now, project.timezone),
    summary: view.summary,
    moments: messageMoments(view),
    steps: view.nodes
      .filter((n) => n.kind === 'step' || n.kind === 'paid')
      .map((n) => ({ label: n.label, health: n.health, severity: n.severity, reason: n.reason })),
    change: change === null ? null : { note: change.note, says: change.comparison.says },
    payback: plan.planCode === 'free' ? paybackLine(price, currency, atRisk) : null,
    mapUrl: mapUrl(options.appUrl, project.publicId),
    unsubscribeUrl: options.unsubscribeUrl ?? null,
  });
}

/** Today's message for one project, or null when nothing new needs the founder. */
export async function buildDailyMessage(
  db: ScopedDb,
  now: Date,
  options: { appUrl?: string | null; unsubscribeUrl?: string | null } = {},
) {
  const project = await currentProject(db);
  const view = await readJourney(db);
  if (view === null) return null;
  return dailyMessage({
    projectName: project.name,
    dayLabel: localDayKey(now, project.timezone),
    moments: messageMoments(view),
    lastSent: await lastDailyMessage(db),
    mapUrl: mapUrl(options.appUrl, project.publicId),
    unsubscribeUrl: options.unsubscribeUrl ?? null,
  });
}

/** How the founder's last change is doing, for the weekly message. */
async function lastChangeFact(
  db: ScopedDb,
  changes: Awaited<ReturnType<typeof listChanges>>,
  now: Date,
  maxWindowDays: number,
): Promise<{ note: string; comparison: ChangeComparison } | null> {
  const latest = changes[0];
  if (!latest) return null;

  const comparison = await compareOneChange(db, latest, now, maxWindowDays);
  return comparison === null ? null : { note: latest.note, comparison };
}

// --- The Changes comparison -----------------------------------------------

/**
 * Compares one change, using the frozen result when there is one.
 *
 * Brief §9: "Freeze the result when it is computed." So a change that has already
 * been decided is read back rather than recomputed — which is the difference between
 * a founder's before-and-after being a fact and being a number that drifts every
 * time the page is opened.
 */
export async function compareOneChange(
  db: ScopedDb,
  change: Awaited<ReturnType<typeof listChanges>>[number],
  now: Date,
  maxWindowDays: number,
): Promise<ChangeComparison | null> {
  if (change.result !== null && typeof change.result === 'object') {
    return change.result as ChangeComparison;
  }
  if (change.stepId === null) return null;

  const windows = equalWindows(change.happenedAt, now, maxWindowDays);
  if (windows.days <= 0) return null;

  const counts = await changeWindowCounts(db, change.stepId, windows);
  const comparison = compareChange({
    stepLabel: counts.stepLabel,
    before: { ...windows.before, ...counts.before },
    after: { ...windows.after, ...counts.after },
    windows,
  });

  // Frozen once it can be: "too early to tell" is not a result worth freezing.
  if (comparison.final) await storeChangeResult(db, change.id, comparison);
  return comparison;
}

/** Every change, for the dashboard's Changes module and the report's part 7. */
export async function changeComparisons(
  db: ScopedDb,
  now: Date,
): Promise<{ id: string; note: string; comparison: ChangeComparison }[]> {
  const plan = await entitlements(db);
  const maxDays = limitOf(plan, 'change_window_days_max');
  const changes = await listChanges(db);

  const out: { id: string; note: string; comparison: ChangeComparison }[] = [];
  for (const change of changes) {
    const comparison = await compareOneChange(db, change, now, maxDays);
    if (comparison !== null) out.push({ id: change.id, note: change.note, comparison });
  }
  return out;
}

// --- The jobs --------------------------------------------------------------

export interface ReportRunResult {
  ran: boolean;
  why: string;
  recipients: number;
  subject: string;
}

/**
 * The weekly message, if it is Monday morning where the founder is.
 *
 * The job runs hourly for every project and asks this question per project, because
 * one cron cannot be Monday 08:00 in forty timezones. `report_runs` carries the
 * founder's own local date as the period key, and its unique index is what stops a
 * founder in Auckland getting two.
 *
 * Sent every week once there is a map (M24): a quiet week is still the week's
 * numbers, and "nothing needs you" is worth knowing.
 */
export async function runWeeklyReport(
  projectId: number,
  now: Date,
  options: { send: SendEmail; appUrl?: string | null; force?: boolean },
): Promise<ReportRunResult> {
  return withProject(
    projectId,
    async (db) => {
      const project = await currentProject(db);

      if (options.force !== true) {
        if (localWeekday(now, project.timezone) !== REPORT_WEEKDAY) {
          return skip('It is not Monday there yet.');
        }
        if (localHour(now, project.timezone) < REPORT_HOUR) {
          return skip('It is Monday but not yet morning there.');
        }
      }

      const periodKey = localDayKey(now, project.timezone);
      if (await reportAlreadySent(db, 'weekly', periodKey)) {
        return skip(`This week's message already went out (${periodKey}).`);
      }

      const built = await buildWeeklyMessage(db, now, { appUrl: options.appUrl ?? null });
      if (built === null) {
        // Not recorded: the map may be drawn later this morning, and then it goes.
        return skip('There is no map yet, so there is nothing to report.');
      }

      const wanted = (await reportRecipients(db)).filter((person) => person.weeklyReport);
      for (const person of wanted) {
        const message = await buildWeeklyMessage(db, now, {
          appUrl: options.appUrl ?? null,
          unsubscribeUrl: unsubscribeUrl(options.appUrl, project.publicId, person.unsubscribeToken),
        });
        if (message === null) continue;
        await options.send({
          to: person.email,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
      }

      await recordReportRun(db, {
        kind: 'weekly',
        periodKey,
        recipients: wanted.length,
        subject: built.subject,
        skippedBecause: null,
        sentAt: now,
        momentKeys: built.momentKeys,
      });
      return { ran: true, why: 'Sent.', recipients: wanted.length, subject: built.subject };
    },
    { worker: true },
  );
}

/**
 * The daily message: at most one a day, in the evening, and only when something new
 * needs the founder (M24). For founders with neither chat app (brief §9); a project
 * with Slack or Discord gets instant alerts instead.
 *
 * A day with no news records nothing, so the hourly sweep keeps looking until the
 * quiet hours: a card that fails at 19:00 is in that evening's message.
 */
export async function runDailyDigest(
  projectId: number,
  now: Date,
  options: { send: SendEmail; appUrl?: string | null; force?: boolean },
): Promise<ReportRunResult> {
  return withProject(
    projectId,
    async (db) => {
      const project = await currentProject(db);
      if (
        project.settings.alertChannel === 'slack' ||
        project.settings.alertChannel === 'discord'
      ) {
        return skip('This project has a chat app, so it gets instant alerts instead.');
      }
      if (options.force !== true) {
        const hour = localHour(now, project.timezone);
        if (hour < DIGEST_HOUR) return skip('Too early in the day there.');
        if (hour >= DIGEST_LAST_HOUR) return skip('Quiet hours there; news waits for tomorrow.');
      }

      const periodKey = localDayKey(now, project.timezone);
      if (await reportAlreadySent(db, 'digest', periodKey)) {
        return skip(`Today's message already went out (${periodKey}).`);
      }

      const built = await buildDailyMessage(db, now, { appUrl: options.appUrl ?? null });
      if (built === null) return skip('Nothing new needs you today.');

      const recipients = (await reportRecipients(db)).filter((person) => person.dailyDigest);
      for (const person of recipients) {
        const message = await buildDailyMessage(db, now, {
          appUrl: options.appUrl ?? null,
          unsubscribeUrl: unsubscribeUrl(options.appUrl, project.publicId, person.unsubscribeToken),
        });
        if (message === null) continue;
        await options.send({
          to: person.email,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
      }

      await recordReportRun(db, {
        kind: 'digest',
        periodKey,
        recipients: recipients.length,
        subject: built.subject,
        skippedBecause: null,
        sentAt: now,
        momentKeys: built.momentKeys,
      });
      return { ran: true, why: 'Sent.', recipients: recipients.length, subject: built.subject };
    },
    { worker: true },
  );
}

function skip(why: string): ReportRunResult {
  return { ran: false, why, recipients: 0, subject: '' };
}

function mapUrl(appUrl: string | null | undefined, publicId: string): string | null {
  return appUrl === null || appUrl === undefined ? null : `${appUrl}/projects/${publicId}/journey`;
}

function unsubscribeUrl(
  appUrl: string | null | undefined,
  publicId: string,
  token: string | null,
): string | null {
  if (appUrl === null || appUrl === undefined || token === null) return null;
  return `${appUrl}/projects/${publicId}/reports/unsubscribe?token=${token}`;
}
