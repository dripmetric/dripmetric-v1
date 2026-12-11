import type pg from 'pg';
import { BACKUP_CHUNK_ROWS, BACKUP_SCHEMA } from './backup.js';
import { appliedMigrations, MIGRATIONS_DIR, runMigrations } from './migrate.js';

/**
 * `pnpm backup:restore` — a backup database's copy, back into a new primary.
 *
 * Into an EMPTY database only: a new Supabase project, or a fresh local one. It:
 *
 *  1. reads the copy's version and migrates the new database to exactly that version;
 *  2. copies every table back in ONE transaction, with the foreign keys set aside and
 *     put back (which checks every row against them) before it commits;
 *  3. moves each id counter past the highest id copied, so new rows do not collide;
 *  4. checks every table holds as many rows as the copy says it should;
 *  5. runs any migrations newer than the copy.
 *
 * Anything wrong at any step rolls the whole copy back: the database is either
 * restored or as empty as it was.
 */

export interface BackupMeta {
  copiedAt: Date;
  schemaVersion: string;
  tables: Record<string, number>;
  rows: number;
  bytes: number;
}

export interface RestoreResult {
  meta: BackupMeta;
  tables: number;
  rows: number;
  /** Migrations newer than the copy, applied after it. */
  migratedAfter: string[];
}

export class RestoreRefused extends Error {
  override name = 'RestoreRefused';
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** The copy's own record of itself, or null when the database holds no complete copy. */
export async function readBackupMeta(source: pg.Client): Promise<BackupMeta | null> {
  const exists = await source.query<{ found: string | null }>(
    `SELECT to_regclass($1)::text AS found`,
    [`${BACKUP_SCHEMA}.backup_meta`],
  );
  if (!exists.rows[0]?.found) return null;
  const { rows } = await source.query<{
    copied_at: Date;
    schema_version: string;
    tables: Record<string, number>;
    rows_copied: string;
    bytes_copied: string;
  }>(`SELECT copied_at, schema_version, tables, rows_copied, bytes_copied
        FROM ${BACKUP_SCHEMA}.backup_meta LIMIT 1`);
  const row = rows[0];
  if (!row) return null;
  return {
    copiedAt: row.copied_at,
    schemaVersion: row.schema_version,
    tables: row.tables,
    rows: Number(row.rows_copied),
    bytes: Number(row.bytes_copied),
  };
}

export async function restoreBackup(
  source: pg.Client,
  target: pg.Client,
  {
    chunkRows = BACKUP_CHUNK_ROWS,
    dir = MIGRATIONS_DIR,
  }: { chunkRows?: number; dir?: string } = {},
): Promise<RestoreResult> {
  const meta = await readBackupMeta(source);
  if (!meta) {
    throw new RestoreRefused(
      `That backup database holds no complete copy (no ${BACKUP_SCHEMA}.backup_meta). Try the other one.`,
    );
  }

  // 1. The new database at exactly the copy's version.
  const already = [...(await appliedMigrations(target))];
  const newer = already.filter((name) => name > meta.schemaVersion).sort();
  if (newer.length > 0) {
    throw new RestoreRefused(
      `This database is already migrated past the copy (${newer.at(-1)} is newer than ${meta.schemaVersion}). Restore into a new, empty database.`,
    );
  }
  await runMigrations(target, dir, { until: meta.schemaVersion });

  const occupied = await target.query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM projects) + (SELECT count(*) FROM founder_users))::text AS n`,
  );
  if (Number(occupied.rows[0]?.n ?? 0) > 0) {
    throw new RestoreRefused(
      'This database already has projects or founders in it. A restore only goes into an empty database, so nothing is ever overwritten.',
    );
  }

  // 2–4. One transaction on each side: a consistent read, an all-or-nothing write.
  await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await target.query('BEGIN');
  let rows = 0;
  const tables = Object.keys(meta.tables).sort();
  try {
    await target.query("SELECT set_config('app.bypass_rls', 'on', true)");
    await target.query('SET LOCAL statement_timeout = 0');

    const fks = await target.query<{ tbl: string; name: string; def: string }>(
      `SELECT c.conrelid::regclass::text AS tbl, c.conname AS name,
              pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_namespace n ON n.oid = c.connamespace AND n.nspname = 'public'
        WHERE c.contype = 'f'`,
    );
    for (const fk of fks.rows) {
      await target.query(`ALTER TABLE ${fk.tbl} DROP CONSTRAINT ${quoteIdent(fk.name)}`);
    }

    for (const table of tables) {
      const into = `public.${quoteIdent(table)}`;
      const cols = await target.query<{ name: string }>(
        `SELECT a.attname AS name
           FROM pg_attribute a
          WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped
            AND a.attgenerated = ''
          ORDER BY a.attnum`,
        [into],
      );
      if (cols.rows.length === 0) {
        throw new RestoreRefused(`The copy has a table "${table}" this database does not.`);
      }
      const list = cols.rows.map((c) => quoteIdent(c.name)).join(', ');

      // Reference rows a migration seeded (plans) are replaced by the copy's own.
      await target.query(`DELETE FROM ${into}`);
      await source.query(
        `DECLARE restore_rows NO SCROLL CURSOR FOR
           SELECT row_to_json(t)::text AS r FROM ${BACKUP_SCHEMA}.${quoteIdent(table)} t`,
      );
      for (;;) {
        const chunk = await source.query<{ r: string }>(
          `FETCH ${Math.trunc(chunkRows)} FROM restore_rows`,
        );
        if (chunk.rows.length === 0) break;
        await target.query(
          `INSERT INTO ${into} (${list}) OVERRIDING SYSTEM VALUE
           SELECT ${list} FROM json_populate_recordset(NULL::${into}, $1::json)`,
          [`[${chunk.rows.map((c) => c.r).join(',')}]`],
        );
        rows += chunk.rows.length;
        if (chunk.rows.length < chunkRows) break;
      }
      await source.query('CLOSE restore_rows');
    }

    // Back on, which checks every copied row against every foreign key.
    for (const fk of fks.rows) {
      await target.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT ${quoteIdent(fk.name)} ${fk.def}`);
    }

    // 3. Id counters past the highest id copied.
    const sequences = await target.query<{ tbl: string; col: string; seq: string }>(
      `SELECT c.relname AS tbl, a.attname AS col,
              pg_get_serial_sequence(format('public.%I', c.relname), a.attname) AS seq
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relkind = 'r' AND c.relname = ANY($1::text[])
          AND pg_get_serial_sequence(format('public.%I', c.relname), a.attname) IS NOT NULL`,
      [tables],
    );
    for (const s of sequences.rows) {
      await target.query(
        `SELECT setval($1::regclass, coalesce(max(${quoteIdent(s.col)}), 1), max(${quoteIdent(s.col)}) IS NOT NULL)
           FROM public.${quoteIdent(s.tbl)}`,
        [s.seq],
      );
    }

    // 4. Every table as full as the copy says.
    for (const table of tables) {
      const counted = await target.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM public.${quoteIdent(table)}`,
      );
      const have = Number(counted.rows[0]?.n ?? 0);
      if (have !== meta.tables[table]) {
        throw new RestoreRefused(
          `"${table}" has ${have} rows after copying; the copy says ${meta.tables[table]}. Nothing was restored.`,
        );
      }
    }

    await target.query('COMMIT');
    await source.query('COMMIT');
  } catch (error) {
    await target.query('ROLLBACK').catch(() => {});
    await source.query('ROLLBACK').catch(() => {});
    throw error;
  }

  // 5. Anything newer than the copy.
  const after = await runMigrations(target, dir);
  return { meta, tables: tables.length, rows, migratedAfter: after.applied };
}
