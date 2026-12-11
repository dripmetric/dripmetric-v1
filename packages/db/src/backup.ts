import pg from 'pg';
import { dbEnv } from './env.js';
import { withoutProject, type UnscopedDb } from './scope.js';
import { connectionOptions, DatabaseTlsError, isLocalDatabase } from './tls.js';

/**
 * Backups to two databases, written in turn (settled decision 1, as changed on
 * 2026-12-11).
 *
 * The founder keeps two Supabase Free projects as backup databases, A and B. Every few
 * hours the worker copies the whole primary into the one written longest ago:
 *
 *  - **One consistent moment.** Every table is read inside one REPEATABLE READ, READ
 *    ONLY transaction, so a copy never holds an event without its person.
 *  - **Never half a copy.** On the backup database the copy is written into a staging
 *    schema and swapped in by the same transaction that drops the old one. A run that
 *    dies leaves that database's previous copy exactly as it was.
 *  - **Two of them.** While one database is being written, the other holds the last
 *    complete copy. Regular writes also keep a free project from pausing for
 *    inactivity (Supabase pauses a Free project after 7 days without activity).
 *  - **Plain tables.** Columns and rows only, no constraints or indexes: a backup is
 *    for reading back (`pnpm backup:restore`), and indexes would double its size.
 *
 * Secrets stay encrypted in the copy (`sources` holds ciphertext). Restoring needs the
 * same ENCRYPTION_KEYS, which is why the setup guide says to keep them somewhere other
 * than the backup databases.
 */

export const BACKUP_TARGETS = ['a', 'b'] as const;
export type BackupTarget = (typeof BACKUP_TARGETS)[number];

/** Where each backup database holds its copy. Not `public`, so Supabase's Data API
 *  never serves it (it only exposes the schemas you name). */
export const BACKUP_SCHEMA = 'dripmetric_backup';
/** Written first, renamed to BACKUP_SCHEMA in the transaction that drops the old copy. */
export const BACKUP_STAGING_SCHEMA = 'dripmetric_backup_next';

/** Rows per read and per insert. About a megabyte of JSON for an events chunk. */
export const BACKUP_CHUNK_ROWS = 2_000;

/*
 * The largest copy we will write to a free project.
 *
 * Supabase Free allows a 500 MB database. Until the swap commits, the new copy and the
 * one it replaces both exist, so each copy must stay under half of that, with room for
 * Supabase's own tables. A copy over this is refused before anything is written, and
 * the message says to move the backups to a paid plan.
 */
export const BACKUP_MAX_BYTES = 200 * 1024 * 1024;

/** Hours between runs unless BACKUP_INTERVAL_HOURS says otherwise. With two databases,
 *  each is written every 12 hours, well inside Supabase's 7-day pause. */
export const BACKUP_INTERVAL_HOURS_DEFAULT = 6;
/** Intervals that divide a day, so the schedule is the same every day. */
export const BACKUP_INTERVAL_HOURS_ALLOWED = [1, 2, 3, 4, 6, 8, 12, 24] as const;

/** A database whose newest complete copy is older than this many of its own turns is
 *  "late", and the worker says so in its log. */
export const BACKUP_LATE_AFTER_TURNS = 2;

/** A run still marked running after this long belongs to a worker that stopped. */
export const BACKUP_STALE_RUN_HOURS = 3;

/*
 * Tables the copy leaves out, each with its reason. Everything else in `public` is
 * copied, including tables added later: `backup.test.ts` fails if a table is in
 * neither list, so leaving one out is always a decision someone wrote down.
 */
export const BACKUP_SKIPPED_TABLES: Readonly<Record<string, string>> = {
  schema_migrations:
    'The restored database records its own migrations. The copy names the version it came from.',
  backup_runs: "The primary's own log of backups. It describes the old database, not the new one.",
  rate_buckets: 'Counters that empty themselves within the hour.',
  magic_link_tokens: 'Sign-in links last minutes. A restored one would be a stale credential.',
  founder_sessions: 'Signed-in browsers. After a restore everyone signs in again.',
  waitlist:
    'The worker cannot read it, on purpose (migration 0013). `pnpm waitlist:export` keeps a copy.',
};

export type BackupErrorKind = 'connect' | 'tls' | 'size' | 'other';

export interface BackupTargetConfig {
  url: string;
  /** PEM text or a path. Falls back to DATABASE_CA_CERT. */
  caCert?: string | undefined;
}

export type BackupTargets = Partial<Record<BackupTarget, BackupTargetConfig>>;

export interface BackupResult {
  /** False when no backup database is set, or another run is in progress. */
  ran: boolean;
  target: BackupTarget | null;
  status: 'ok' | 'failed' | 'refused' | 'busy' | 'not-configured';
  tables: number;
  rows: number;
  bytes: number;
  errorKind: BackupErrorKind | null;
  /** Our own words, never a connection string, a password or a row's contents. */
  error: string | null;
}

export interface BackupOptions {
  /** Write this database instead of the next one in turn. */
  target?: BackupTarget;
  /** Instead of reading the environment. Tests point these at local databases. */
  targets?: BackupTargets;
  maxBytes?: number;
  chunkRows?: number;
}

/** The backup databases the environment names. */
export function configuredBackupTargets(): BackupTargets {
  const env = dbEnv();
  const targets: BackupTargets = {};
  if (env.BACKUP_A_DATABASE_URL) {
    targets.a = {
      url: env.BACKUP_A_DATABASE_URL,
      caCert: env.BACKUP_A_CA_CERT || env.DATABASE_CA_CERT,
    };
  }
  if (env.BACKUP_B_DATABASE_URL) {
    targets.b = {
      url: env.BACKUP_B_DATABASE_URL,
      caCert: env.BACKUP_B_CA_CERT || env.DATABASE_CA_CERT,
    };
  }
  return targets;
}

/** Hours between runs, from BACKUP_INTERVAL_HOURS. Refuses a value that does not divide
 *  a day rather than quietly picking another. */
export function backupIntervalHours(value: string | undefined = dbEnv().BACKUP_INTERVAL_HOURS) {
  if (value === undefined || value.trim() === '') return BACKUP_INTERVAL_HOURS_DEFAULT;
  const hours = Number(value);
  if (!(BACKUP_INTERVAL_HOURS_ALLOWED as readonly number[]).includes(hours)) {
    throw new Error(
      `BACKUP_INTERVAL_HOURS must be one of ${BACKUP_INTERVAL_HOURS_ALLOWED.join(', ')}; got "${value}".`,
    );
  }
  return hours;
}

/** The worker's schedule: 17 minutes past the hour, away from the busy :00. Once a
 *  day it runs at 04:29, clear of the nightly retention pass at 03:17. */
export function backupCron(hours: number): string {
  if (hours >= 24) return '29 4 * * *';
  if (hours === 1) return '17 * * * *';
  return `17 */${hours} * * *`;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function targetLabel(target: BackupTarget): string {
  return target.toUpperCase();
}

interface TableInfo {
  table: string;
  bytes: string;
  columns: Array<{ name: string; type: string }>;
}

/** Every table in `public` with its columns, as the primary has them right now. */
async function publicTables(db: UnscopedDb): Promise<TableInfo[]> {
  return db.query<TableInfo>(
    `SELECT c.relname AS table,
            pg_table_size(c.oid)::text AS bytes,
            json_agg(json_build_object('name', a.attname,
                                       'type', format_type(a.atttypid, a.atttypmod))
                     ORDER BY a.attnum) AS columns
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relkind IN ('r', 'p')
      GROUP BY c.oid, c.relname
      ORDER BY c.relname`,
  );
}

/** The tables a backup copies: every table in `public` except the skipped ones. */
export function tablesToCopy(all: readonly string[]): string[] {
  return all.filter((table) => !(table in BACKUP_SKIPPED_TABLES));
}

/**
 * Which database the next run writes: one never written, else the one whose last
 * attempt is oldest. Strict turns, so a database that keeps failing does not stop the
 * other one being refreshed.
 */
export async function nextBackupTarget(
  db: UnscopedDb,
  configured: readonly BackupTarget[],
): Promise<BackupTarget | null> {
  if (configured.length === 0) return null;
  const rows = await db.query<{ target: BackupTarget; last: Date }>(
    `SELECT target, max(started_at) AS last FROM backup_runs GROUP BY target`,
  );
  const last = new Map(rows.map((r) => [r.target, r.last.getTime()]));
  return [...configured].sort((x, y) => {
    const diff = (last.get(x) ?? -Infinity) - (last.get(y) ?? -Infinity);
    return diff !== 0 ? diff : x.localeCompare(y);
  })[0] as BackupTarget;
}

class BackupRefused extends Error {
  constructor(
    readonly kind: BackupErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const TLS_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);
const CONNECT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
  'EAI_AGAIN',
  '28P01', // wrong password
  '28000', // no such role, or not allowed in
  '3D000', // no such database
  '57P03', // starting up or shutting down
  'XX000', // Supabase's pooler: "Tenant or user not found", a paused project among them
]);
const FULL_CODES = new Set(['53100', '25006']); // disk full; read-only

/** An error in our own words. Never the driver's message: it can carry a host, a user
 *  name, or a row's values. */
function describeFailure(
  error: unknown,
  target: BackupTarget,
): { kind: BackupErrorKind; words: string } {
  const label = targetLabel(target);
  if (error instanceof BackupRefused) return { kind: error.kind, words: error.message };
  if (error instanceof DatabaseTlsError) {
    return {
      kind: 'tls',
      words: `Backup database ${label} would be reached without encryption. Set BACKUP_${label}_CA_CERT to its CA certificate.`,
    };
  }
  const code = String((error as { code?: unknown })?.code ?? '');
  const message = String((error as { message?: unknown })?.message ?? '');
  if (TLS_CODES.has(code) || /certificate/i.test(message)) {
    return {
      kind: 'tls',
      words: `Backup database ${label}'s certificate did not verify. Check BACKUP_${label}_CA_CERT is that project's CA certificate.`,
    };
  }
  if (CONNECT_CODES.has(code) || /timeout|terminated|Connection/i.test(message)) {
    return {
      kind: 'connect',
      words: `Backup database ${label} did not answer or refused the login. A Supabase Free project pauses after a week without activity: open it in the dashboard and press "Resume project", then check BACKUP_${label}_DATABASE_URL.`,
    };
  }
  if (FULL_CODES.has(code)) {
    return {
      kind: 'size',
      words: `Backup database ${label} is full or read-only. Supabase makes a project read-only when its disk is nearly full.`,
    };
  }
  return {
    kind: 'other',
    words: `Backup to ${label} failed${code ? ` (Postgres error ${code})` : ''}. Nothing on ${label} changed: its previous copy is intact.`,
  };
}

/**
 * Copies the primary to one backup database. Never throws for a backup that fails: the
 * failure is recorded in `backup_runs` and returned, because the worker's job is to
 * keep going and say so.
 */
export async function runBackup(now: Date, options: BackupOptions = {}): Promise<BackupResult> {
  const targets = options.targets ?? configuredBackupTargets();
  const configured = BACKUP_TARGETS.filter((t) => targets[t] !== undefined);
  const empty = { tables: 0, rows: 0, bytes: 0, errorKind: null, error: null };
  if (configured.length === 0) {
    return { ran: false, target: null, status: 'not-configured', ...empty };
  }
  if (options.target && !targets[options.target]) {
    return {
      ran: false,
      target: options.target,
      status: 'not-configured',
      ...empty,
      error: `Backup database ${targetLabel(options.target)} is not set.`,
    };
  }

  // Claim the run. The partial unique index allows one running row at a time.
  const claim = await withoutProject(
    'backup',
    async (db) => {
      await db.exec(
        `UPDATE backup_runs
            SET status = 'failed', finished_at = $1, error_kind = 'other',
                error = 'The worker stopped during this run. The database it was writing kept its previous copy.'
          WHERE status = 'running' AND started_at < $1::timestamptz - make_interval(hours => $2)`,
        [now, BACKUP_STALE_RUN_HOURS],
      );
      const target = options.target ?? (await nextBackupTarget(db, configured));
      if (!target) return null;
      const row = await db.maybeOne<{ id: string }>(
        `INSERT INTO backup_runs (target, started_at) VALUES ($1, $2)
         ON CONFLICT ((true)) WHERE status = 'running' DO NOTHING
         RETURNING id`,
        [target, now],
      );
      return row ? { id: row.id, target } : { id: null, target };
    },
    { worker: true },
  );
  if (!claim) return { ran: false, target: null, status: 'not-configured', ...empty };
  if (claim.id === null) return { ran: false, target: claim.target, status: 'busy', ...empty };

  const { id: runId, target } = claim;
  // Finished = `now` plus how long the copy really took, so the log stays on the
  // caller's clock (tests pass a fixed `now`).
  const startedMs = Date.now();
  const config = targets[target] as BackupTargetConfig;
  let tables = 0;
  let rows = 0;
  let bytes = 0;
  let outcome: {
    status: 'ok' | 'failed' | 'refused';
    kind: BackupErrorKind | null;
    words: string | null;
  };

  try {
    ({ tables, rows, bytes } = await copyTo(config, target, options));
    outcome = { status: 'ok', kind: null, words: null };
  } catch (error) {
    const { kind, words } = describeFailure(error, target);
    outcome = {
      status: kind === 'size' && error instanceof BackupRefused ? 'refused' : 'failed',
      kind,
      words,
    };
  }

  await withoutProject(
    'backup',
    (db) =>
      db.exec(
        `UPDATE backup_runs
            SET status = $2, finished_at = $8,
                tables = $3, rows_copied = $4, bytes_copied = $5, error_kind = $6, error = $7
          WHERE id = $1`,
        [
          runId,
          outcome.status,
          tables,
          rows,
          bytes,
          outcome.kind,
          outcome.words,
          new Date(now.getTime() + (Date.now() - startedMs)),
        ],
      ),
    { worker: true },
  );

  return {
    ran: true,
    target,
    status: outcome.status,
    tables,
    rows,
    bytes,
    errorKind: outcome.kind,
    error: outcome.words,
  };
}

/** The copy itself: a snapshot of the primary into a staging schema, then the swap. */
async function copyTo(
  config: BackupTargetConfig,
  target: BackupTarget,
  options: BackupOptions,
): Promise<{ tables: number; rows: number; bytes: number }> {
  const maxBytes = options.maxBytes ?? BACKUP_MAX_BYTES;
  const chunkRows = options.chunkRows ?? BACKUP_CHUNK_ROWS;

  // Verified TLS to anything that is not this machine (tls.ts). Throws before
  // connecting when a remote database has no CA certificate and no sslmode.
  const client = new pg.Client({
    ...connectionOptions(config.url, {
      caCert: isLocalDatabase(config.url) ? undefined : config.caCert,
      requireTls: true,
    }),
    connectionTimeoutMillis: 15_000,
    application_name: 'dripmetric-backup',
  });
  // An error on an idle client must not take the worker down.
  client.on('error', () => {});

  return withoutProject(
    'backup',
    async (db) => {
      const all = await publicTables(db);
      const copy = all.filter((t) => tablesToCopy([t.table]).length === 1);
      const estimate = copy.reduce((sum, t) => sum + Number(t.bytes), 0);
      if (estimate > maxBytes) {
        throw new BackupRefused(
          'size',
          `The copy would be about ${Math.ceil(estimate / 1024 / 1024)} MB, over the ${Math.floor(maxBytes / 1024 / 1024)} MB a free backup database can hold while it swaps. Nothing was written. Move the backups to a paid plan (docs/setup.md, "Backups").`,
        );
      }
      const meta = await db.one<{ version: string | null; at: Date }>(
        `SELECT (SELECT max(name) FROM schema_migrations) AS version, now() AS at`,
      );

      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '10min'");
        await client.query("SET LOCAL idle_in_transaction_session_timeout = '10min'");
        await client.query(`DROP SCHEMA IF EXISTS ${BACKUP_STAGING_SCHEMA} CASCADE`);
        await client.query(`CREATE SCHEMA ${BACKUP_STAGING_SCHEMA}`);

        const counts: Record<string, number> = {};
        let rows = 0;
        let bytes = 0;
        for (const table of copy) {
          const into = `${BACKUP_STAGING_SCHEMA}.${quoteIdent(table.table)}`;
          const columns = table.columns.map((c) => `${quoteIdent(c.name)} ${c.type}`).join(', ');
          await client.query(`CREATE TABLE ${into} (${columns})`);
          // No policies: anyone but the owner reads nothing, wherever the schema ends up.
          await client.query(`ALTER TABLE ${into} ENABLE ROW LEVEL SECURITY`);

          let copied = 0;
          await db.exec(
            `DECLARE backup_rows NO SCROLL CURSOR FOR
               SELECT row_to_json(t)::text AS r FROM public.${quoteIdent(table.table)} t`,
          );
          for (;;) {
            const chunk = await db.query<{ r: string }>(
              `FETCH ${Math.trunc(chunkRows)} FROM backup_rows`,
            );
            if (chunk.length === 0) break;
            const json = `[${chunk.map((c) => c.r).join(',')}]`;
            bytes += Buffer.byteLength(json);
            await client.query(
              `INSERT INTO ${into} SELECT * FROM json_populate_recordset(NULL::${into}, $1::json)`,
              [json],
            );
            copied += chunk.length;
            if (chunk.length < chunkRows) break;
          }
          await db.exec('CLOSE backup_rows');
          counts[table.table] = copied;
          rows += copied;
        }

        // Written last, inside the same transaction: a copy with this row is whole.
        await client.query(
          `CREATE TABLE ${BACKUP_STAGING_SCHEMA}.backup_meta (
             copied_at      timestamptz NOT NULL,
             schema_version text NOT NULL,
             tables         jsonb NOT NULL,
             skipped        jsonb NOT NULL,
             rows_copied    bigint NOT NULL,
             bytes_copied   bigint NOT NULL
           )`,
        );
        await client.query(
          `ALTER TABLE ${BACKUP_STAGING_SCHEMA}.backup_meta ENABLE ROW LEVEL SECURITY`,
        );
        await client.query(
          `INSERT INTO ${BACKUP_STAGING_SCHEMA}.backup_meta
             (copied_at, schema_version, tables, skipped, rows_copied, bytes_copied)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            meta.at,
            meta.version ?? '',
            JSON.stringify(counts),
            JSON.stringify(Object.keys(BACKUP_SKIPPED_TABLES)),
            rows,
            bytes,
          ],
        );

        // Supabase's Data API roles get nothing here, even if someone exposes the schema.
        await client.query(`
          DO $$
          DECLARE api_role text;
          BEGIN
            REVOKE ALL ON SCHEMA ${BACKUP_STAGING_SCHEMA} FROM PUBLIC;
            FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
              IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
                EXECUTE format('REVOKE ALL ON SCHEMA ${BACKUP_STAGING_SCHEMA} FROM %I', api_role);
                EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA ${BACKUP_STAGING_SCHEMA} FROM %I', api_role);
              END IF;
            END LOOP;
          END
          $$`);

        // The swap: the old copy is dropped and the new one takes its name, or neither.
        await client.query(`DROP SCHEMA IF EXISTS ${BACKUP_SCHEMA} CASCADE`);
        await client.query(`ALTER SCHEMA ${BACKUP_STAGING_SCHEMA} RENAME TO ${BACKUP_SCHEMA}`);
        await client.query('COMMIT');
        return { tables: copy.length, rows, bytes };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        await client.end().catch(() => {});
      }
    },
    { worker: true, snapshot: true },
  );
}

export interface BackupTargetStatus {
  target: BackupTarget;
  configured: boolean;
  lastAttempt: {
    status: string;
    startedAt: Date;
    finishedAt: Date | null;
    errorKind: BackupErrorKind | null;
    error: string | null;
  } | null;
  lastGood: { finishedAt: Date; tables: number; rows: number; bytes: number } | null;
  /** The newest complete copy is older than BACKUP_LATE_AFTER_TURNS of its turns. */
  late: boolean;
}

/** What the primary's log says about each backup database. */
export async function backupStatus(
  now: Date,
  targets: BackupTargets = configuredBackupTargets(),
  intervalHours: number = backupIntervalHours(),
): Promise<BackupTargetStatus[]> {
  const configured = BACKUP_TARGETS.filter((t) => targets[t] !== undefined);
  // Each database is written once per turn of all of them.
  const turnMs = intervalHours * Math.max(configured.length, 1) * 3_600_000;
  return withoutProject(
    'backup',
    async (db) => {
      const out: BackupTargetStatus[] = [];
      for (const target of BACKUP_TARGETS) {
        const attempt = await db.maybeOne<{
          status: string;
          started_at: Date;
          finished_at: Date | null;
          error_kind: BackupErrorKind | null;
          error: string | null;
        }>(
          `SELECT status, started_at, finished_at, error_kind, error FROM backup_runs
            WHERE target = $1 ORDER BY started_at DESC, id DESC LIMIT 1`,
          [target],
        );
        const good = await db.maybeOne<{
          finished_at: Date;
          tables: number;
          rows_copied: string;
          bytes_copied: string;
        }>(
          `SELECT finished_at, tables, rows_copied, bytes_copied FROM backup_runs
            WHERE target = $1 AND status = 'ok' ORDER BY started_at DESC, id DESC LIMIT 1`,
          [target],
        );
        const isConfigured = configured.includes(target);
        out.push({
          target,
          configured: isConfigured,
          lastAttempt: attempt
            ? {
                status: attempt.status,
                startedAt: attempt.started_at,
                finishedAt: attempt.finished_at,
                errorKind: attempt.error_kind,
                error: attempt.error,
              }
            : null,
          lastGood: good
            ? {
                finishedAt: good.finished_at,
                tables: good.tables,
                rows: Number(good.rows_copied),
                bytes: Number(good.bytes_copied),
              }
            : null,
          late:
            isConfigured &&
            (!good ||
              now.getTime() - good.finished_at.getTime() > BACKUP_LATE_AFTER_TURNS * turnMs),
        });
      }
      return out;
    },
    { worker: true },
  );
}
