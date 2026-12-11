#!/usr/bin/env tsx
/**
 * The backups, by hand (backup.ts; docs/setup.md, "Backups").
 *
 *   pnpm backup:now            # copy to the next backup database in turn, now
 *   pnpm backup:now b          # …or to that one
 *   pnpm backup:status         # what each backup database holds, and the last runs
 *   pnpm backup:restore --from a          # says what it would do, changes nothing
 *   pnpm backup:restore --from a --yes    # copies A into ADMIN_DATABASE_URL (must be empty)
 *   pnpm backup:local          # creates two local backup databases for development
 *
 * `now` and `status` use the worker's connection, like the worker's own job. `restore`
 * writes as the database OWNER (ADMIN_DATABASE_URL), the only role that can set the
 * foreign keys aside while the rows go in. Every remote database is reached over
 * verified TLS (tls.ts). Nothing here prints a connection string.
 */
import pg from 'pg';
import {
  BACKUP_TARGETS,
  backupIntervalHours,
  backupStatus,
  configuredBackupTargets,
  runBackup,
  type BackupTarget,
} from '../backup.js';
import { readBackupMeta, restoreBackup, RestoreRefused } from '../backup-restore.js';
import { loadRootEnv } from '../load-env.js';
import { closePools } from '../pool.js';
import { connectionOptions, isLocalDatabase } from '../tls.js';

loadRootEnv();

const [command, ...args] = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const isTarget = (value: unknown): value is BackupTarget =>
  (BACKUP_TARGETS as readonly unknown[]).includes(value);

const USAGE =
  'Usage: pnpm backup:now [a|b]  |  pnpm backup:status  |  pnpm backup:restore --from a|b [--yes]  |  pnpm backup:local';

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function when(date: Date | null | undefined): string {
  return date ? `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'never';
}

function client(url: string, caCert: string | undefined): pg.Client {
  const made = new pg.Client({
    // A database on this machine has no certificate to check, and the practice restore
    // (docs/setup.md, step 9.3) runs with production's CA loaded for the other side.
    ...connectionOptions(url, {
      caCert: isLocalDatabase(url) ? undefined : caCert,
      requireTls: true,
    }),
    connectionTimeoutMillis: 15_000,
    application_name: 'dripmetric-backup-cli',
  });
  made.on('error', () => {});
  return made;
}

async function now(): Promise<number> {
  const target = args[0]?.toLowerCase();
  if (target !== undefined && !isTarget(target)) {
    console.error(USAGE);
    return 2;
  }
  const result = await runBackup(new Date(), target ? { target } : {});
  const label = result.target?.toUpperCase() ?? '-';
  switch (result.status) {
    case 'not-configured':
      console.error(
        result.error ??
          'No backup database is set. Set BACKUP_A_DATABASE_URL and BACKUP_B_DATABASE_URL (docs/setup.md, "Backups").',
      );
      return 1;
    case 'busy':
      console.error('Another backup is running. Try again when it has finished.');
      return 1;
    case 'ok':
      console.log(
        `Backed up to ${label}: ${result.tables} tables, ${result.rows} rows, ${mb(result.bytes)}.`,
      );
      return 0;
    default:
      console.error(`Backup to ${label} ${result.status}: ${result.error}`);
      return 1;
  }
}

async function status(): Promise<number> {
  const targets = configuredBackupTargets();
  const hours = backupIntervalHours();
  const at = new Date();
  const rows = await backupStatus(at, targets, hours);
  console.log(`Backups every ${hours} hours, to each database in turn.\n`);
  let healthy = 0;
  for (const row of rows) {
    const label = row.target.toUpperCase();
    if (!row.configured) {
      console.log(`${label}: not set (BACKUP_${label}_DATABASE_URL).\n`);
      continue;
    }
    console.log(`${label}:`);
    // What the database itself holds: the only proof that the copy is really there.
    const config = targets[row.target];
    if (config) {
      const source = client(config.url, config.caCert);
      try {
        await source.connect();
        const meta = await readBackupMeta(source);
        if (meta) {
          console.log(
            `  holds a complete copy from ${when(meta.copiedAt)}: ${Object.keys(meta.tables).length} tables, ${meta.rows} rows, schema ${meta.schemaVersion}.`,
          );
          healthy += 1;
        } else {
          console.log('  holds no complete copy yet.');
        }
      } catch {
        console.log('  could not be reached. If it is a paused Supabase Free project, resume it.');
      } finally {
        await source.end().catch(() => {});
      }
    }
    const last = row.lastAttempt;
    console.log(
      last
        ? `  last run ${last.status} at ${when(last.startedAt)}${last.error ? `: ${last.error}` : '.'}`
        : '  never run.',
    );
    if (row.late) console.log('  LATE: its newest copy is older than it should be.');
    console.log('');
  }
  const configured = rows.filter((r) => r.configured).length;
  if (configured < 2) {
    console.log('Set both backup databases: while one is being written, the other is the copy.');
  }
  return healthy === configured && configured > 0 ? 0 : 1;
}

async function restore(): Promise<number> {
  const from = option('--from')?.toLowerCase();
  if (!isTarget(from)) {
    console.error(USAGE);
    return 2;
  }
  const config = configuredBackupTargets()[from];
  if (!config) {
    console.error(`BACKUP_${from.toUpperCase()}_DATABASE_URL is not set.`);
    return 2;
  }
  const url = process.env['ADMIN_DATABASE_URL'];
  if (!url) {
    console.error(
      'ADMIN_DATABASE_URL is not set: a restore writes as the owner of the new database.',
    );
    return 2;
  }

  const source = client(config.url, config.caCert);
  const target = client(url, process.env['DATABASE_CA_CERT']);
  await source.connect();
  try {
    const meta = await readBackupMeta(source);
    if (!meta) {
      console.error(`${from.toUpperCase()} holds no complete copy. Try the other backup database.`);
      return 1;
    }
    console.log(
      `${from.toUpperCase()} holds a copy from ${when(meta.copiedAt)}: ${Object.keys(meta.tables).length} tables, ${meta.rows} rows, schema ${meta.schemaVersion}.`,
    );
    if (!args.includes('--yes')) {
      console.log(
        '\nNothing changed. Add --yes to copy it into ADMIN_DATABASE_URL, which must be a new, empty database.',
      );
      return 0;
    }
    await target.connect();
    const result = await restoreBackup(source, target);
    console.log(`Restored ${result.tables} tables, ${result.rows} rows.`);
    if (result.migratedAfter.length > 0) {
      console.log(`Then applied ${result.migratedAfter.length} newer migrations.`);
    }
    console.log(`
Next:
  1. Point DATABASE_URL and WORKER_DATABASE_URL at this database (as dripmetric_app), and
     give dripmetric_app and dripmetric_site their passwords (docs/setup.md, step 3.4).
  2. Keep the SAME ENCRYPTION_KEYS as before: connected Stripe and DataFast keys are
     stored encrypted with them.
  3. Start the worker. It carries on from the copy: the map, messages and syncs.
  4. The landing-page waitlist is not in the backup: restore it from your last
     \`pnpm waitlist:export\` if you need it.
  5. Founders sign in again: sessions are not backed up.`);
    return 0;
  } catch (error) {
    if (error instanceof RestoreRefused) {
      console.error(error.message);
      return 1;
    }
    const code = String((error as { code?: unknown })?.code ?? '');
    console.error(
      `The restore stopped${code ? ` (Postgres error ${code})` : ''} and was rolled back: the new database is as it was.`,
    );
    return 1;
  } finally {
    await source.end().catch(() => {});
    await target.end().catch(() => {});
  }
}

/** Two backup databases on the local Postgres, so the job runs end to end in development. */
async function local(): Promise<number> {
  const url = process.env['ADMIN_DATABASE_URL'];
  if (!url || !isLocalDatabase(url) || process.env['NODE_ENV'] === 'production') {
    console.error('backup:local only works against the local development Postgres.');
    return 2;
  }
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    for (const target of BACKUP_TARGETS) {
      const name = `dripmetric_backup_${target}`;
      const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
      if (found.rowCount === 0) await admin.query(`CREATE DATABASE ${name}`);
      const base = new URL(url);
      base.pathname = `/${name}`;
      console.log(`BACKUP_${target.toUpperCase()}_DATABASE_URL=${base.toString()}`);
    }
    console.log('\nPut those two lines in .env (local development passwords only).');
    return 0;
  } finally {
    await admin.end();
  }
}

let code: number;
try {
  if (command === 'now') code = await now();
  else if (command === 'status') code = await status();
  else if (command === 'restore') code = await restore();
  else if (command === 'local') code = await local();
  else {
    console.error(USAGE);
    code = 2;
  }
} finally {
  await closePools();
}
process.exit(code);
