import { decryptText, encrypt } from './crypto.js';
import type { ScopedDb, UnscopedDb } from './scope.js';
import { withoutProject } from './scope.js';

/**
 * DataFast, read-only (M25): "they collect, we connect".
 *
 * Same contract as `stripe.ts`: the founder's key is a bearer credential, encrypted
 * at rest, and it leaves this file in one direction only — `dataFastCredentials`,
 * which only the worker calls, inside the project's own scope. The settings screen
 * gets `dataFastConnection`, which cannot return it.
 */

/** Visitor lookups per project per run. DataFast publishes no quota; this stays polite. */
export const DATAFAST_LOOKUPS_PER_RUN = 50;
/** Connect attempts per project per hour, so the key check is not an oracle (as for Stripe). */
export const DATAFAST_CONNECT_ATTEMPTS_PER_HOUR = 5;
/** The event property that carries DataFast's visitor id (catalog: Signed Up, Checkout Completed). */
export const DATAFAST_VISITOR_PROPERTY = 'datafastVisitorId';

export interface DataFastConnection {
  sourceId: string;
  connectedAt: Date;
  /** The key's last four characters, for recognising it. Never more. */
  keyHint: string;
  lastRunAt: Date | null;
  lastOkAt: Date | null;
  lastErrorKind: 'auth' | 'rate' | 'network' | 'other' | null;
  lastError: string | null;
  /** Visitor ids seen in your events, and how many DataFast has answered for. */
  visitorsSeen: number;
  visitorsFound: number;
  visitorsPending: number;
}

interface ConnectionRow {
  source_id: string;
  created_at: Date;
  key_hint: string;
  last_run_at: Date | null;
  last_ok_at: Date | null;
  last_error_kind: DataFastConnection['lastErrorKind'];
  last_error: string | null;
  seen: string;
  found: string;
  pending: string;
}

const CONNECTION_SQL = `
  SELECT ds.source_id, src.created_at, ds.key_hint, ds.last_run_at, ds.last_ok_at,
         ds.last_error_kind, ds.last_error,
         (SELECT count(*) FROM datafast_visitors v WHERE v.project_id = ds.project_id) AS seen,
         (SELECT count(*) FROM datafast_visitors v
           WHERE v.project_id = ds.project_id AND v.state = 'found') AS found,
         (SELECT count(*) FROM datafast_visitors v
           WHERE v.project_id = ds.project_id AND v.state = 'pending') AS pending
    FROM datafast_sync ds
    JOIN sources src ON src.id = ds.source_id AND src.revoked_at IS NULL
   WHERE ds.project_id = $1`;

function toConnection(row: ConnectionRow): DataFastConnection {
  return {
    sourceId: row.source_id,
    connectedAt: row.created_at,
    keyHint: row.key_hint,
    lastRunAt: row.last_run_at,
    lastOkAt: row.last_ok_at,
    lastErrorKind: row.last_error_kind,
    lastError: row.last_error,
    visitorsSeen: Number(row.seen),
    visitorsFound: Number(row.found),
    visitorsPending: Number(row.pending),
  };
}

/** The live connection, without the key. Null when DataFast is not connected. */
export async function dataFastConnection(db: ScopedDb): Promise<DataFastConnection | null> {
  const row = await db.maybeOne<ConnectionRow>(CONNECTION_SQL, [db.projectId]);
  return row ? toConnection(row) : null;
}

/**
 * Connects DataFast with a website key the caller has ALREADY checked against DataFast
 * and against `dataFastKeyProblem` (in @dripmetric/ingest, beside the client). Replaces
 * any earlier connection. The audit log records the last four characters, never the key.
 */
export async function connectDataFast(
  db: ScopedDb,
  websiteKey: string,
  actorUserId: string | null,
  now: Date,
): Promise<DataFastConnection> {
  const key = websiteKey.trim();
  await db.exec(
    `UPDATE sources SET revoked_at = $2, secret_ciphertext = '\\x00'::bytea
      WHERE project_id = $1 AND kind = 'datafast' AND revoked_at IS NULL`,
    [db.projectId, now],
  );
  await db.exec(`DELETE FROM datafast_sync WHERE project_id = $1`, [db.projectId]);
  const sealed = encrypt(key);
  const source = await db.one<{ id: string }>(
    `INSERT INTO sources (project_id, kind, secret_ciphertext, secret_key_id, created_by, created_at)
     VALUES ($1, 'datafast', $2, $3, $4, $5)
     RETURNING id`,
    [db.projectId, sealed.bytes, sealed.keyId, actorUserId, now],
  );
  const hint = key.slice(-4);
  await db.exec(`INSERT INTO datafast_sync (source_id, project_id, key_hint) VALUES ($1, $2, $3)`, [
    source.id,
    db.projectId,
    hint,
  ]);
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'datafast.connected', $3, $4)`,
    [db.projectId, actorUserId, `website key ending ${hint}`, now],
  );
  const connection = await dataFastConnection(db);
  if (!connection) throw new Error('The DataFast connection was written but cannot be read back.');
  return connection;
}

/**
 * Disconnects DataFast. The encrypted key is overwritten as well as revoked. What
 * DataFast already told us stays: it is the founder's data, and the map keeps its
 * sources. Connecting again picks up where this left off.
 */
export async function disconnectDataFast(
  db: ScopedDb,
  actorUserId: string | null,
  now: Date,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE sources SET revoked_at = $2, secret_ciphertext = '\\x00'::bytea
      WHERE project_id = $1 AND kind = 'datafast' AND revoked_at IS NULL
      RETURNING id`,
    [db.projectId, now],
  );
  if (rows.length === 0) return false;
  await db.exec(`DELETE FROM datafast_sync WHERE project_id = $1`, [db.projectId]);
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'datafast.disconnected', NULL, $3)`,
    [db.projectId, actorUserId, now],
  );
  return true;
}

export async function dataFastConnectAttemptsInLastHour(db: ScopedDb, now: Date): Promise<number> {
  const row = await db.one<{ count: string }>(
    `SELECT count(*) AS count FROM audit_log
      WHERE project_id = $1
        AND action IN ('datafast.connected', 'datafast.connect_refused')
        AND created_at > $2::timestamptz - interval '1 hour'`,
    [db.projectId, now],
  );
  return Number(row.count);
}

/** A refused connect attempt: who, and a reason CODE from our own short list. Never the key. */
export async function recordDataFastConnectRefused(
  db: ScopedDb,
  actorUserId: string | null,
  reasonCode: 'format' | 'auth' | 'unreachable' | 'rate',
  now: Date,
): Promise<void> {
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'datafast.connect_refused', $3, $4)`,
    [db.projectId, actorUserId, reasonCode, now],
  );
}

// ---------------------------------------------------------------------------
// The worker's side
// ---------------------------------------------------------------------------

/** Projects with a live DataFast connection, for the fan-out. */
export async function projectsWithDataFast(): Promise<number[]> {
  return withoutProject(
    'worker-sweep',
    async (db: UnscopedDb) => {
      const rows = await db.query<{ project_id: number }>(
        `SELECT DISTINCT src.project_id
           FROM sources src
           JOIN projects p ON p.id = src.project_id AND p.deleted_at IS NULL
          WHERE src.kind = 'datafast' AND src.revoked_at IS NULL
          ORDER BY src.project_id`,
      );
      return rows.map((row) => row.project_id);
    },
    { worker: true },
  );
}

/** The key, decrypted, for the worker only. Null when not connected. */
export async function dataFastCredentials(
  db: ScopedDb,
): Promise<{ sourceId: string; websiteKey: string } | null> {
  const row = await db.maybeOne<{
    source_id: string;
    secret_ciphertext: Buffer;
    secret_key_id: string;
  }>(
    `SELECT ds.source_id, src.secret_ciphertext, src.secret_key_id
       FROM datafast_sync ds
       JOIN sources src ON src.id = ds.source_id AND src.revoked_at IS NULL
       JOIN projects p ON p.id = src.project_id AND p.deleted_at IS NULL
      WHERE ds.project_id = $1`,
    [db.projectId],
  );
  if (!row) return null;
  return {
    sourceId: row.source_id,
    websiteKey: decryptText(row.secret_ciphertext, row.secret_key_id),
  };
}

/** A visitor id as DataFast issues them (a UUID); checked in SQL as well as here. */
const UUID_SQL = `'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'`;

/**
 * Finds visitor ids in events received since the last search, for people we know, and
 * queues each new one once. Returns how many were new. Events with no person (still
 * anonymous) are skipped: there is nobody on the map to give the source to yet.
 */
export async function findDataFastVisitors(db: ScopedDb, now: Date): Promise<number> {
  const sync = await db.maybeOne<{ searched_through: Date | null }>(
    `SELECT searched_through FROM datafast_sync WHERE project_id = $1`,
    [db.projectId],
  );
  if (!sync) return 0;
  const added = await db.exec(
    `INSERT INTO datafast_visitors (project_id, visitor_id, user_key, seen_at)
     SELECT DISTINCT ON (vid) $1, vid::uuid, user_key, occurred_at
       FROM (
         SELECT e.props->>'${DATAFAST_VISITOR_PROPERTY}' AS vid, e.user_key, e.occurred_at
           FROM events e
          WHERE e.project_id = $1
            AND e.user_key IS NOT NULL
            AND e.props ? '${DATAFAST_VISITOR_PROPERTY}'
            AND e.received_at <= $2
            AND ($3::timestamptz IS NULL OR e.received_at > $3)
       ) found
      WHERE vid ~ ${UUID_SQL}
      ORDER BY vid, occurred_at
     ON CONFLICT (project_id, visitor_id) DO NOTHING`,
    [db.projectId, now, sync.searched_through],
  );
  await db.exec(`UPDATE datafast_sync SET searched_through = $2 WHERE project_id = $1`, [
    db.projectId,
    now,
  ]);
  return added;
}

/** The oldest visitor ids not asked about yet, at most `limit`. */
export async function pendingDataFastVisitors(db: ScopedDb, limit: number): Promise<string[]> {
  const rows = await db.query<{ visitor_id: string }>(
    `SELECT visitor_id::text FROM datafast_visitors
      WHERE project_id = $1 AND state = 'pending'
      ORDER BY seen_at, visitor_id
      LIMIT $2`,
    [db.projectId, limit],
  );
  return rows.map((row) => row.visitor_id);
}

export interface DataFastAnswer {
  referrerDomain: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  country: string | null;
  firstSeenAt: Date | null;
}

/** Stores DataFast's answer for one visitor; null means DataFast never saw them. */
export async function recordDataFastVisitor(
  db: ScopedDb,
  visitorId: string,
  answer: DataFastAnswer | null,
  now: Date,
): Promise<void> {
  await db.exec(
    `UPDATE datafast_visitors
        SET state = $3, fetched_at = $4, referrer_domain = $5, utm_source = $6,
            utm_medium = $7, utm_campaign = $8, country = $9, first_seen_at = $10
      WHERE project_id = $1 AND visitor_id = $2::uuid`,
    [
      db.projectId,
      visitorId,
      answer === null ? 'unknown' : 'found',
      now,
      answer?.referrerDomain ?? null,
      answer?.utmSource ?? null,
      answer?.utmMedium ?? null,
      answer?.utmCampaign ?? null,
      answer?.country ?? null,
      answer?.firstSeenAt ?? null,
    ],
  );
}

/** How a run went, for the connection screen. `error` is the client's own words. */
export async function recordDataFastRun(
  db: ScopedDb,
  now: Date,
  error: { kind: 'auth' | 'rate' | 'network' | 'other'; message: string } | null,
): Promise<void> {
  await db.exec(
    `UPDATE datafast_sync
        SET last_run_at = $2,
            last_ok_at = CASE WHEN $3::text IS NULL THEN $2 ELSE last_ok_at END,
            last_error_kind = $3, last_error = $4
      WHERE project_id = $1`,
    [db.projectId, now, error?.kind ?? null, error?.message ?? null],
  );
}
