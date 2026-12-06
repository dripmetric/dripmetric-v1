import { createHash, randomBytes } from 'node:crypto';
import { roleOf } from './members.js';
import type { ScopedDb } from './scope.js';

/**
 * The monthly client report's storage (M19): draft → operator review → send, once.
 *
 * The report is built in `packages/ingest` (reports/monthly.ts) and stored here as it
 * was built. Sending is a claim — `UPDATE … WHERE status = 'draft'` — so two clicks,
 * two tabs or a retry cannot send it twice; `report_runs` records it beside the weekly
 * report with the same unique key.
 */

/** How long a share link works. Long enough to forward to a board meeting. */
export const SHARE_LINK_DAYS = 90;

export class MonthlyReportRefused extends Error {}

export interface StoredMonthlyReport {
  id: string;
  periodKey: string;
  status: 'draft' | 'sent';
  content: unknown;
  operatorNote: string | null;
  draftedAt: Date;
  sentAt: Date | null;
  recipients: number;
  shareActive: boolean;
  shareExpiresAt: Date | null;
}

interface Row {
  id: string;
  period_key: string;
  status: 'draft' | 'sent';
  content: unknown;
  operator_note: string | null;
  drafted_at: Date;
  sent_at: Date | null;
  recipients: number;
  share_token_hash: Buffer | null;
  share_expires_at: Date | null;
}

function toReport(row: Row, now: Date): StoredMonthlyReport {
  return {
    id: row.id,
    periodKey: row.period_key,
    status: row.status,
    content: row.content,
    operatorNote: row.operator_note,
    draftedAt: row.drafted_at,
    sentAt: row.sent_at,
    recipients: row.recipients,
    shareActive:
      row.share_token_hash !== null &&
      row.share_expires_at !== null &&
      row.share_expires_at.getTime() > now.getTime(),
    shareExpiresAt: row.share_expires_at,
  };
}

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

async function requireOnProject(db: ScopedDb, userId: string): Promise<void> {
  if ((await roleOf(db, userId)) === null) {
    throw new MonthlyReportRefused('Only someone on this project can do that.');
  }
}

async function audit(
  db: ScopedDb,
  actor: string | null,
  action: string,
  subject: string,
  now: Date,
) {
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [db.projectId, actor, action, subject, now],
  );
}

/**
 * Stores a draft. Returns false when the month already has a report and `rebuild` was
 * not asked for — which is what makes the nightly drafting job safe to run every day.
 * A rebuild replaces a DRAFT's content; a sent report is never rewritten.
 */
export async function storeMonthlyDraft(
  db: ScopedDb,
  periodKey: string,
  content: unknown,
  now: Date,
  options: { rebuild?: boolean } = {},
): Promise<boolean> {
  if (!PERIOD.test(periodKey)) throw new MonthlyReportRefused('Not a month.');
  const inserted = await db.maybeOne<{ id: string }>(
    `INSERT INTO monthly_reports (project_id, period_key, content, drafted_at)
     VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (project_id, period_key) DO NOTHING
     RETURNING id`,
    [db.projectId, periodKey, JSON.stringify(content), now],
  );
  if (inserted) return true;
  if (options.rebuild !== true) return false;
  const updated = await db.exec(
    `UPDATE monthly_reports SET content = $3::jsonb, drafted_at = $4
      WHERE project_id = $1 AND period_key = $2 AND status = 'draft'`,
    [db.projectId, periodKey, JSON.stringify(content), now],
  );
  if (updated === 0)
    throw new MonthlyReportRefused('It has been sent; a sent report is never changed.');
  return true;
}

export async function getMonthlyReport(
  db: ScopedDb,
  periodKey: string,
  now: Date,
): Promise<StoredMonthlyReport | null> {
  if (!PERIOD.test(periodKey)) return null;
  const row = await db.maybeOne<Row>(
    `SELECT * FROM monthly_reports WHERE project_id = $1 AND period_key = $2`,
    [db.projectId, periodKey],
  );
  return row ? toReport(row, now) : null;
}

export async function listMonthlyReports(db: ScopedDb, now: Date): Promise<StoredMonthlyReport[]> {
  const rows = await db.query<Row>(
    `SELECT * FROM monthly_reports WHERE project_id = $1 ORDER BY period_key DESC LIMIT 24`,
    [db.projectId],
  );
  return rows.map((row) => toReport(row, now));
}

/** The operator's note to the client. Draft only: what was sent stays what was sent. */
export async function setOperatorNote(
  db: ScopedDb,
  actorUserId: string,
  periodKey: string,
  note: string,
  now: Date,
): Promise<void> {
  await requireOnProject(db, actorUserId);
  const trimmed = note.trim();
  if (trimmed.length > 2000) throw new MonthlyReportRefused('A note is at most 2,000 characters.');
  const updated = await db.exec(
    `UPDATE monthly_reports SET operator_note = $3
      WHERE project_id = $1 AND period_key = $2 AND status = 'draft'`,
    [db.projectId, periodKey, trimmed || null],
  );
  if (updated === 0) throw new MonthlyReportRefused('Only a draft can be edited.');
  await audit(db, actorUserId, 'report.monthly.note', periodKey, now);
}

/** Who a monthly report goes to: the project's owners — the client. */
export async function ownerEmails(db: ScopedDb): Promise<string[]> {
  const rows = await db.query<{ email: string }>(
    `SELECT fu.email FROM project_members pm
       JOIN founder_users fu ON fu.id = pm.user_id
      WHERE pm.project_id = $1 AND pm.role = 'owner'
      ORDER BY fu.email`,
    [db.projectId],
  );
  return rows.map((row) => row.email);
}

/**
 * Claims the send: draft → sent, once. Creates the share link at the same moment and
 * returns its token — the only time the token exists outside an email.
 *
 * Call it in the same transaction as the sending, so a failed send rolls the claim
 * back and the operator can try again.
 */
export async function claimMonthlySend(
  db: ScopedDb,
  actorUserId: string | null,
  periodKey: string,
  recipients: number,
  subject: string,
  now: Date,
): Promise<{ report: StoredMonthlyReport; shareToken: string }> {
  if (actorUserId !== null) await requireOnProject(db, actorUserId);
  const shareToken = randomBytes(32).toString('base64url');
  const expires = new Date(now.getTime() + SHARE_LINK_DAYS * 86_400_000);
  const row = await db.maybeOne<Row>(
    `UPDATE monthly_reports
        SET status = 'sent', sent_at = $3, sent_by = $4, recipients = $5,
            share_token_hash = $6, share_expires_at = $7
      WHERE project_id = $1 AND period_key = $2 AND status = 'draft'
      RETURNING *`,
    [db.projectId, periodKey, now, actorUserId, recipients, hashToken(shareToken), expires],
  );
  if (!row) throw new MonthlyReportRefused('Already sent, or there is no draft for that month.');
  await db.exec(
    `INSERT INTO report_runs (project_id, kind, period_key, sent_at, recipients, subject)
     VALUES ($1, 'monthly', $2, $3, $4, $5)
     ON CONFLICT (project_id, kind, period_key) DO NOTHING`,
    [db.projectId, periodKey, now, recipients, subject.slice(0, 500)],
  );
  await audit(db, actorUserId, 'report.monthly.sent', periodKey, now);
  return { report: toReport(row, now), shareToken };
}

/**
 * The report a share link opens, if the link is real, unexpired and not turned off.
 * Scoped to the project in the link, so a token can only ever open its own project's
 * report, and only a SENT one.
 */
export async function reportByShareToken(
  db: ScopedDb,
  token: string,
  now: Date,
): Promise<StoredMonthlyReport | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = await db.maybeOne<Row>(
    `SELECT * FROM monthly_reports
      WHERE project_id = $1 AND share_token_hash = $2 AND status = 'sent'
        AND share_expires_at > $3`,
    [db.projectId, hashToken(token), now],
  );
  return row ? toReport(row, now) : null;
}

/** Turns the share link off at once. The report itself stays in the app. */
export async function turnOffShareLink(
  db: ScopedDb,
  actorUserId: string,
  periodKey: string,
  now: Date,
): Promise<void> {
  await requireOnProject(db, actorUserId);
  await db.exec(
    `UPDATE monthly_reports SET share_token_hash = NULL, share_expires_at = NULL
      WHERE project_id = $1 AND period_key = $2`,
    [db.projectId, periodKey],
  );
  await audit(db, actorUserId, 'report.monthly.share-off', periodKey, now);
}

/** Months with a draft nobody has sent yet: the operator's to-do. */
export async function draftsWaiting(db: ScopedDb): Promise<number> {
  const row = await db.one<{ n: string }>(
    `SELECT count(*) AS n FROM monthly_reports WHERE project_id = $1 AND status = 'draft'`,
    [db.projectId],
  );
  return Number(row.n);
}
