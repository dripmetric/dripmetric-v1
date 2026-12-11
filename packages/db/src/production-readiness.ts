/**
 * Is this environment safe to hold a client's data? (M14)
 *
 * `dbEnv()` answers "can the app start". This answers the stricter question the
 * service raises: the app will hold OTHER businesses' customers' data and their
 * payment-provider keys, so a deployment that starts is not the same as one that is
 * safe. Every rule below is a mistake that starts cleanly and fails later — a dev
 * placeholder secret, a plaintext database connection, an OAuth mock still wired in,
 * a test-only Stripe host.
 *
 * Pure: it takes the environment as an argument, so the rules are tested without
 * touching process.env (CLAUDE.md rule 9 in spirit: no hidden inputs).
 */
import { BACKUP_INTERVAL_HOURS_ALLOWED } from './backup.js';

export interface ReadinessReport {
  /** True when there are no problems. Warnings do not block. */
  ok: boolean;
  /** Things that must be fixed before real client data. */
  problems: string[];
  /** Things that are allowed but worth knowing. */
  warnings: string[];
}

type Env = Readonly<Record<string, string | undefined>>;

/** The development placeholders committed in `.env.example`. Never valid in production. */
const DEV_AUTH_SECRET_PREFIX = 'dev-only';
const DEV_ENCRYPTION_KEY = 'ZGV2LW9ubHktMzItYnl0ZS1rZXktZm9yLWxvY2FsISE=';

/** AES-256-GCM needs exactly 32 bytes (settled decision D4). */
const ENCRYPTION_KEY_BYTES = 32;
/** `openssl rand -base64 32` is 44 characters; anything under 32 is guessable. */
const MIN_AUTH_SECRET_LENGTH = 32;

/** The only host a client's Stripe key may ever be sent to (M15). */
export const STRIPE_PRODUCTION_API_BASE = 'https://api.stripe.com';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres']);

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function portOf(url: string): string | null {
  try {
    return new URL(url).port || null;
  } catch {
    return null;
  }
}

/** Same host, database and project. Supabase's pooler serves many projects from one
 *  host and tells them apart by the user name (`postgres.<project ref>`), and serves
 *  one database on two ports (5432 session, 6543 transaction), so the port is ignored. */
function sameDatabase(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return (
      x.hostname === y.hostname &&
      x.pathname === y.pathname &&
      projectRef(x.username) === projectRef(y.username)
    );
  } catch {
    return a === b;
  }
}

/** `postgres.abcd` → `abcd`; a user name without a dot names no project. */
function projectRef(user: string): string {
  const name = decodeURIComponent(user);
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1) : '';
}

function isLocal(url: string | undefined): boolean {
  if (!url) return false;
  const host = hostOf(url);
  return host !== null && LOCAL_HOSTS.has(host);
}

function present(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function checkProductionEnv(env: Env): ReadinessReport {
  const problems: string[] = [];
  const warnings: string[] = [];

  if (env['NODE_ENV'] !== 'production') {
    problems.push(
      `NODE_ENV is "${env['NODE_ENV'] ?? ''}", not "production": the security headers, the backups gate and the OAuth mock guard only switch on in production.`,
    );
  }

  // --- The app's own address ----------------------------------------------------
  const appUrl = env['APP_URL'];
  if (!present(appUrl)) {
    problems.push('APP_URL is not set: magic links and report links would point nowhere.');
  } else if (!appUrl.startsWith('https://')) {
    problems.push(`APP_URL is "${appUrl}": production links must be https.`);
  } else if (isLocal(appUrl)) {
    problems.push(`APP_URL points at a local host (${hostOf(appUrl) ?? ''}).`);
  }

  // --- Secrets --------------------------------------------------------------------
  const authSecret = env['AUTH_SECRET'];
  if (!present(authSecret)) {
    problems.push('AUTH_SECRET is not set: sessions and magic links cannot be signed.');
  } else if (authSecret.startsWith(DEV_AUTH_SECRET_PREFIX)) {
    problems.push(
      'AUTH_SECRET is the development placeholder from .env.example: anyone with this repository could forge a session.',
    );
  } else if (authSecret.length < MIN_AUTH_SECRET_LENGTH) {
    problems.push(
      `AUTH_SECRET is ${authSecret.length} characters; use at least ${MIN_AUTH_SECRET_LENGTH} (openssl rand -base64 48).`,
    );
  }

  const keys = env['ENCRYPTION_KEYS'];
  if (!present(keys)) {
    problems.push('ENCRYPTION_KEYS is not set: client keys and emails cannot be encrypted.');
  } else {
    const ids = new Set<string>();
    for (const entry of keys.split(',').map((s) => s.trim())) {
      const separator = entry.indexOf(':');
      const id = separator > 0 ? entry.slice(0, separator) : '';
      const material = separator > 0 ? entry.slice(separator + 1) : '';
      if (id === '' || material === '') {
        problems.push('ENCRYPTION_KEYS has an entry that is not "<keyId>:<base64 key>".');
        continue;
      }
      if (ids.has(id)) problems.push(`ENCRYPTION_KEYS uses the key id "${id}" twice.`);
      ids.add(id);
      if (material === DEV_ENCRYPTION_KEY) {
        problems.push(
          `ENCRYPTION_KEYS key "${id}" is the development key from .env.example: it is public, so it protects nothing.`,
        );
        continue;
      }
      const bytes = Buffer.from(material, 'base64');
      if (bytes.length !== ENCRYPTION_KEY_BYTES) {
        problems.push(
          `ENCRYPTION_KEYS key "${id}" is ${bytes.length} bytes; AES-256-GCM needs ${ENCRYPTION_KEY_BYTES}.`,
        );
      }
    }
  }

  // --- The database -----------------------------------------------------------------
  const databaseUrl = env['DATABASE_URL'];
  if (!present(databaseUrl)) {
    problems.push('DATABASE_URL is not set.');
  } else {
    if (isLocal(databaseUrl)) {
      problems.push(`DATABASE_URL points at a local database (${hostOf(databaseUrl) ?? ''}).`);
    } else if (!present(env['DATABASE_CA_CERT'])) {
      problems.push(
        'DATABASE_CA_CERT is not set for a remote database: the connection would be unverified, or refused (packages/db/src/tls.ts).',
      );
    }
    if (/^postgres(ql)?:\/\/dripmetric_app:dripmetric_app@/.test(databaseUrl)) {
      problems.push(
        'DATABASE_URL uses the published development password for dripmetric_app. Set your own (docs/publishing.md Step 2).',
      );
    }
    if (portOf(databaseUrl) === '6543' && !present(env['WORKER_DATABASE_URL'])) {
      warnings.push(
        'DATABASE_URL is the transaction pooler (port 6543) and WORKER_DATABASE_URL is not set. That is right for the web app, but the worker needs a direct or session connection: pg-boss uses advisory locks and LISTEN/NOTIFY.',
      );
    }
  }

  // --- Backups (settled decision 1, as changed on 2026-12-11) -----------------------
  const backups: string[] = [];
  for (const target of ['A', 'B'] as const) {
    const url = env[`BACKUP_${target}_DATABASE_URL`];
    if (!present(url)) continue;
    backups.push(target);
    if (isLocal(url)) {
      problems.push(
        `BACKUP_${target}_DATABASE_URL points at a local database (${hostOf(url) ?? ''}).`,
      );
    } else if (
      !present(env[`BACKUP_${target}_CA_CERT`]) &&
      !present(env['DATABASE_CA_CERT']) &&
      !/[?&]sslmode=verify-full/.test(url)
    ) {
      problems.push(
        `BACKUP_${target}_CA_CERT is not set: the copy would travel unverified, or be refused (packages/db/src/tls.ts). Download it from that project's Database Settings → SSL Configuration.`,
      );
    }
    if (present(databaseUrl) && sameDatabase(url, databaseUrl)) {
      problems.push(
        `BACKUP_${target}_DATABASE_URL is the primary database itself. A backup has to live somewhere else.`,
      );
    }
  }
  const backupA = env['BACKUP_A_DATABASE_URL'];
  const backupB = env['BACKUP_B_DATABASE_URL'];
  if (present(backupA) && present(backupB) && sameDatabase(backupA, backupB)) {
    problems.push(
      'BACKUP_A_DATABASE_URL and BACKUP_B_DATABASE_URL are the same database: two names for one copy.',
    );
  }
  const interval = env['BACKUP_INTERVAL_HOURS'];
  if (
    present(interval) &&
    !BACKUP_INTERVAL_HOURS_ALLOWED.some((h) => String(h) === interval.trim())
  ) {
    problems.push(
      `BACKUP_INTERVAL_HOURS must be one of ${BACKUP_INTERVAL_HOURS_ALLOWED.join(', ')}.`,
    );
  }
  if (backups.length === 1) {
    warnings.push(
      'Only one backup database is set. With two, one always holds a complete copy while the other is being written.',
    );
  }
  if (env['BACKUPS_CONFIRMED'] !== 'true') {
    warnings.push(
      'BACKUPS_CONFIRMED is not "true": only test projects can be created. Set it once `pnpm backup:status` shows a complete copy on both backup databases.',
    );
  } else if (backups.length === 0) {
    warnings.push(
      'BACKUPS_CONFIRMED is "true" but no backup database is set. That is only right if the primary has backups of its own (a paid Supabase plan).',
    );
  }

  // --- Email ------------------------------------------------------------------------
  if (!present(env['RESEND_API_KEY'])) {
    problems.push(
      'RESEND_API_KEY is not set: magic links go to a console mailbox, so nobody can sign in.',
    );
  }

  // --- Chat OAuth: a client id with the mock still wired in ------------------------
  for (const kind of ['SLACK', 'DISCORD'] as const) {
    const clientId = env[`${kind}_CLIENT_ID`];
    const base = env[`${kind}_OAUTH_BASE`];
    if (present(clientId) && (!present(base) || base.includes('/dev/oauth'))) {
      problems.push(
        `${kind}_CLIENT_ID is set but ${kind}_OAUTH_BASE still points at the in-app mock: installs would hand out webhooks to .test hosts.`,
      );
    }
    if (present(base) && !base.startsWith('https://')) {
      problems.push(`${kind}_OAUTH_BASE is "${base}": it must be https.`);
    }
  }

  // --- Stripe (M15): a client's key may only ever go to Stripe -----------------------
  const stripeBase = env['STRIPE_API_BASE'];
  if (present(stripeBase) && stripeBase.replace(/\/+$/, '') !== STRIPE_PRODUCTION_API_BASE) {
    problems.push(
      `STRIPE_API_BASE is "${stripeBase}". It exists only to point tests at stripe-mock; in production a client's Stripe key must go to ${STRIPE_PRODUCTION_API_BASE} and nowhere else.`,
    );
  }

  // --- Noise ------------------------------------------------------------------------
  if (env['LOG_LEVEL'] === 'debug') {
    warnings.push('LOG_LEVEL is "debug": fine for a day, noisy and costly as a habit.');
  }
  if (!present(env['SENTRY_DSN'])) {
    warnings.push(
      'SENTRY_DSN is not set: errors are still logged as JSON, but nobody is paged (docs/publishing.md Step 5).',
    );
  }

  return { ok: problems.length === 0, problems, warnings };
}
