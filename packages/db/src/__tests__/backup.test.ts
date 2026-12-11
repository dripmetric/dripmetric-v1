import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_SCHEMA,
  BACKUP_SKIPPED_TABLES,
  backupCron,
  backupIntervalHours,
  backupStatus,
  runBackup,
  tablesToCopy,
  type BackupTargets,
} from '../backup.js';
import { readBackupMeta, restoreBackup, RestoreRefused } from '../backup-restore.js';
import { connectDataFast } from '../datafast.js';
import { closePools } from '../pool.js';
import { createProject } from '../projects.js';
import { withProject } from '../scope.js';
import { adminClient, ensureMigrated, truncateAll } from './helpers.js';

/**
 * Backups to two databases, written in turn (settled decision 1, as changed on
 * 2026-12-11). Two local databases stand in for the two Supabase Free projects, and a
 * third, empty one for the new primary a restore goes into.
 */

const A = 'dripmetric_backup_test_a';
const B = 'dripmetric_backup_test_b';
const RESTORED = 'dripmetric_restore_test';

function urlFor(database: string): string {
  const url = new URL(process.env['ADMIN_DATABASE_URL'] as string);
  url.pathname = `/${database}`;
  return url.toString();
}

const TARGET_A = { url: urlFor(A) };
const TARGET_B = { url: urlFor(B) };
const TARGETS: BackupTargets = { a: TARGET_A, b: TARGET_B };

async function freshDatabase(name: string): Promise<void> {
  const admin = await adminClient();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
}

async function connect(database: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: urlFor(database) });
  await client.connect();
  return client;
}

async function count(client: pg.Client, table: string): Promise<number> {
  const { rows } = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
  return Number(rows[0]?.n);
}

/** A project with the awkward types a copy has to carry: bytea, jsonb, numeric, uuid. */
async function seed(): Promise<number> {
  const project = await createProject({ name: 'Backed up' });
  await withProject(project.live.id, async (db) => {
    await connectDataFast(db, 'df_backupbackupbackup', null, new Date('2026-12-01T00:00:00Z'));
    await db.exec(
      `INSERT INTO event_names (id, project_id, raw_name, canonical, median_sequence_position)
       VALUES (1, $1, 'Signed Up', 'Signed Up', 1.25)`,
      [db.projectId],
    );
    await db.exec(
      `INSERT INTO end_users (user_key, project_id, external_id, email_ciphertext, traits, signed_up_at)
       VALUES (1, $1, 'u-1', '\\x0102ff'::bytea, '{"plan": "pro", "seats": [1, 2]}', '2026-12-01T10:00:00.123456Z')`,
      [db.projectId],
    );
    await db.exec(
      `INSERT INTO events (project_id, message_hash, name_id, user_key, occurred_at, props, source)
       SELECT $1, gen_random_uuid(), 1, 1, '2026-12-01T10:00:00Z'::timestamptz + make_interval(secs => g),
              jsonb_build_object('n', g, 'nested', jsonb_build_object('quote', 'it''s "fine"')), 1
         FROM generate_series(1, 25) g`,
      [db.projectId],
    );
  });
  return project.live.id;
}

beforeAll(async () => {
  await ensureMigrated();
  await freshDatabase(A);
  await freshDatabase(B);
});
beforeEach(async () => {
  await truncateAll();
  const admin = await adminClient();
  try {
    await admin.query('DELETE FROM backup_runs');
  } finally {
    await admin.end();
  }
});
afterAll(closePools);

describe('backups to two databases', () => {
  it('copies every table it should, in turns, and leaves out only what it names', async () => {
    await seed();
    const first = await runBackup(new Date('2026-12-11T06:17:00Z'), {
      targets: TARGETS,
      chunkRows: 7, // several chunks for the 25 events
    });
    expect(first).toMatchObject({ ran: true, target: 'a', status: 'ok', errorKind: null });

    const a = await connect(A);
    try {
      const meta = await readBackupMeta(a);
      expect(meta?.tables['events']).toBe(await primaryCount('events'));
      expect(meta?.tables['projects']).toBe(await primaryCount('projects'));
      expect(meta?.schemaVersion).toMatch(/^\d{4}_/);
      for (const skipped of Object.keys(BACKUP_SKIPPED_TABLES)) {
        expect(meta?.tables).not.toHaveProperty(skipped);
      }
      // The awkward types arrive as themselves.
      const user = await a.query(
        `SELECT encode(email_ciphertext, 'hex') AS email, traits, signed_up_at
           FROM ${BACKUP_SCHEMA}.end_users WHERE external_id = 'u-1'`,
      );
      expect(user.rows[0]).toEqual({
        email: '0102ff',
        traits: { plan: 'pro', seats: [1, 2] },
        signed_up_at: new Date('2026-12-01T10:00:00.123Z'),
      });
      const event = await a.query(
        `SELECT props FROM ${BACKUP_SCHEMA}.events ORDER BY occurred_at LIMIT 1`,
      );
      expect(event.rows[0].props).toEqual({ n: 1, nested: { quote: 'it\'s "fine"' } });
      const median = await a.query(
        `SELECT median_sequence_position::text AS m FROM ${BACKUP_SCHEMA}.event_names`,
      );
      expect(median.rows[0].m).toBe('1.25');
      // No staging schema left behind, and nothing for Supabase's API roles.
      const schemas = await a.query(
        `SELECT nspname FROM pg_namespace WHERE nspname LIKE 'dripmetric_backup%' ORDER BY 1`,
      );
      expect(schemas.rows.map((r) => r.nspname)).toEqual([BACKUP_SCHEMA]);
    } finally {
      await a.end();
    }

    // The next run writes the other database; the one after comes back to the first.
    const second = await runBackup(new Date('2026-12-11T12:17:00Z'), { targets: TARGETS });
    expect(second).toMatchObject({ target: 'b', status: 'ok' });
    const third = await runBackup(new Date('2026-12-11T18:17:00Z'), { targets: TARGETS });
    expect(third).toMatchObject({ target: 'a', status: 'ok' });
  });

  it('keeps the old copy when a run fails, and moves on to the other database', async () => {
    await seed();
    await runBackup(new Date('2026-12-11T06:17:00Z'), { targets: TARGETS, target: 'a' });
    const before = await connect(A);
    const copiedAt = (await readBackupMeta(before))?.copiedAt;
    await before.end();

    // A refuses the login, as a paused Supabase project does.
    const broken: BackupTargets = {
      a: { url: urlFor(A).replace('dripmetric:dripmetric@', 'dripmetric:wrong@') },
      b: TARGET_B,
    };
    const failed = await runBackup(new Date('2026-12-11T12:17:00Z'), {
      targets: broken,
      target: 'a',
    });
    expect(failed).toMatchObject({ ran: true, status: 'failed', errorKind: 'connect' });
    expect(failed.error).toMatch(/Resume project/);
    expect(failed.error).not.toMatch(/wrong|localhost|dripmetric_backup_test/);

    const after = await connect(A);
    expect((await readBackupMeta(after))?.copiedAt).toEqual(copiedAt);
    await after.end();

    // Strict turns: B is next even though A failed.
    const next = await runBackup(new Date('2026-12-11T18:17:00Z'), { targets: broken });
    expect(next).toMatchObject({ target: 'b', status: 'ok' });
  });

  it('refuses a copy too big for a free project before writing anything', async () => {
    await seed();
    const result = await runBackup(new Date('2026-12-11T06:17:00Z'), {
      targets: TARGETS,
      target: 'b',
      maxBytes: 1024,
    });
    expect(result).toMatchObject({ status: 'refused', errorKind: 'size', rows: 0 });
    expect(result.error).toMatch(/Nothing was written/);
  });

  it('runs one at a time, and says when a database is late', async () => {
    const admin = await adminClient();
    try {
      await admin.query(
        `INSERT INTO backup_runs (target, started_at) VALUES ('a', '2026-12-11T06:00:00Z')`,
      );
    } finally {
      await admin.end();
    }
    const busy = await runBackup(new Date('2026-12-11T06:30:00Z'), { targets: TARGETS });
    expect(busy).toMatchObject({ ran: false, status: 'busy' });

    // Hours later that run is clearly dead: it is closed, and the next one goes ahead.
    const later = await runBackup(new Date('2026-12-11T12:17:00Z'), { targets: TARGETS });
    expect(later).toMatchObject({ ran: true, target: 'b', status: 'ok' });

    const status = await backupStatus(new Date('2026-12-14T12:00:00Z'), TARGETS, 6);
    const byTarget = Object.fromEntries(status.map((s) => [s.target, s]));
    expect(byTarget['a']?.lastAttempt?.error).toMatch(/worker stopped/);
    expect(byTarget['a']?.late).toBe(true); // never a complete copy
    expect(byTarget['b']?.late).toBe(true); // 3 days old, with a 12-hour turn
    const fresh = await backupStatus(new Date('2026-12-11T13:00:00Z'), TARGETS, 6);
    expect(fresh.find((s) => s.target === 'b')?.late).toBe(false);
  });

  it('decides about every table: copied, or skipped with a reason', async () => {
    const admin = await adminClient();
    try {
      const { rows } = await admin.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
          WHERE c.relkind IN ('r', 'p')`,
      );
      const tables = rows.map((r) => r.relname);
      // A skipped table that no longer exists is a stale decision.
      for (const skipped of Object.keys(BACKUP_SKIPPED_TABLES)) expect(tables).toContain(skipped);
      expect(tablesToCopy(tables).length + Object.keys(BACKUP_SKIPPED_TABLES).length).toBe(
        tables.length,
      );
      // The worker's role can read every table it copies.
      const unreadable = await admin.query<{ relname: string }>(
        `SELECT relname FROM pg_class
          WHERE relname = ANY($1::text[]) AND relnamespace = 'public'::regnamespace
            AND NOT has_table_privilege('dripmetric_app', oid, 'SELECT')`,
        [tablesToCopy(tables)],
      );
      expect(unreadable.rows).toEqual([]);
    } finally {
      await admin.end();
    }
  });

  it('schedules on the hour pattern it says, and refuses an interval that does not divide a day', () => {
    expect(backupIntervalHours(undefined)).toBe(6);
    expect(backupIntervalHours('12')).toBe(12);
    expect(() => backupIntervalHours('5')).toThrow(/must be one of/);
    expect(backupCron(6)).toBe('17 */6 * * *');
    expect(backupCron(1)).toBe('17 * * * *');
    expect(backupCron(24)).toBe('17 3 * * *');
  });
});

async function primaryCount(table: string): Promise<number> {
  const admin = await adminClient();
  try {
    await admin.query("SELECT set_config('app.bypass_rls', 'on', false)");
    const { rows } = await admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
    return Number(rows[0]?.n);
  } finally {
    await admin.end();
  }
}

describe('restoring a backup', () => {
  it('puts every row back into an empty database, keys and counters included', async () => {
    const projectId = await seed();
    await runBackup(new Date('2026-12-11T06:17:00Z'), { targets: TARGETS, target: 'a' });
    await freshDatabase(RESTORED);

    const source = await connect(A);
    const target = await connect(RESTORED);
    try {
      const meta = await readBackupMeta(source);
      const result = await restoreBackup(source, target, { chunkRows: 7 });
      expect(result.rows).toBe(meta?.rows);
      expect(result.migratedAfter).toEqual([]);

      await target.query("SELECT set_config('app.bypass_rls', 'on', false)");
      expect(await count(target, 'events')).toBe(meta?.tables['events']);
      expect(await count(target, 'projects')).toBe(meta?.tables['projects']);
      const user = await target.query(
        `SELECT encode(email_ciphertext, 'hex') AS email, traits FROM end_users WHERE project_id = $1`,
        [projectId],
      );
      expect(user.rows[0]).toEqual({ email: '0102ff', traits: { plan: 'pro', seats: [1, 2] } });

      // Every foreign key is back, and a new row gets an id after the copied ones.
      const fks = await target.query(
        `SELECT count(*)::int AS n FROM pg_constraint
          WHERE contype = 'f' AND connamespace = 'public'::regnamespace`,
      );
      expect(fks.rows[0].n).toBeGreaterThan(20);
      const next = await target.query<{ id: number }>(
        `INSERT INTO event_names (project_id, raw_name) VALUES ($1, 'Next') RETURNING id`,
        [projectId],
      );
      expect(next.rows[0]?.id).toBeGreaterThan(1);

      // A second restore into the same, no longer empty, database is refused.
      await expect(restoreBackup(source, target)).rejects.toBeInstanceOf(RestoreRefused);
    } finally {
      await source.end();
      await target.end();
    }
  });
});
