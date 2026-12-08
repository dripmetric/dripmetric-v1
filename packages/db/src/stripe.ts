import { SOURCES } from '@dripmetric/catalog';
import { decryptText, encrypt } from './crypto.js';
import type { ScopedDb, UnscopedDb } from './scope.js';
import { withoutProject } from './scope.js';

/**
 * Stripe, read-only (M15).
 *
 * Same contract as `sources.ts` and `integrations.ts`: the client's key is a bearer
 * credential, so it is encrypted at rest and leaves this file in exactly one direction
 * — `stripeCredentials`, which only the worker calls, inside the project's own scope.
 * The settings screen gets `stripeConnection`, which cannot return it.
 */

/**
 * The read permissions a client ticks when creating the restricted key, in Stripe's
 * own resource names. Everything else stays at "None". Shown on the connect screen
 * and listed in docs/security.md for the client's data processing agreement.
 */
export const STRIPE_READ_PERMISSIONS = [
  'Events',
  'Customers',
  'Checkout Sessions',
  'Invoices',
  'Subscriptions',
  'PaymentIntents',
  'Charges',
  'Disputes',
] as const;

/**
 * Why a pasted key is refused before anything is stored, or null when it is fine.
 *
 * Only a RESTRICTED key (`rk_`) is accepted. A full secret key (`sk_`) can move money,
 * refund charges and delete customers; we never need any of that, so we never hold
 * one, even though it would technically work. A publishable key (`pk_`) cannot read
 * anything.
 */
export function stripeKeyProblem(key: string): string | null {
  const trimmed = key.trim();
  if (trimmed === '') return 'Paste the restricted key from your Stripe dashboard.';
  if (/^sk_(live|test)_/.test(trimmed)) {
    return 'That is a full secret key, which can move money. Create a restricted key with read permissions only, and paste that instead.';
  }
  if (/^pk_(live|test)_/.test(trimmed)) {
    return 'That is a publishable key, which cannot read anything. Create a restricted key with read permissions.';
  }
  if (!/^rk_(live|test)_[A-Za-z0-9]{8,}$/.test(trimmed)) {
    return 'That does not look like a Stripe restricted key (they start with rk_live_ or rk_test_).';
  }
  return null;
}

function modeOf(key: string): 'live' | 'test' {
  return key.startsWith('rk_live_') ? 'live' : 'test';
}

export interface StripeConnection {
  sourceId: string;
  connectedAt: Date;
  keyMode: 'live' | 'test';
  /** The key's last four characters, for recognising it. Never more. */
  keyHint: string;
  ownsBillingSince: Date;
  backfillState: 'pending' | 'running' | 'done' | 'failed';
  backfillFrom: Date | null;
  backfillDoneAt: Date | null;
  lastPollAt: Date | null;
  lastOkAt: Date | null;
  lastErrorKind: 'auth' | 'permission' | 'rate' | 'network' | 'other' | null;
  lastError: string | null;
  objectsRead: number;
  messagesSent: number;
  unlinkedMessages: number;
}

interface ConnectionRow {
  source_id: string;
  created_at: Date;
  key_mode: 'live' | 'test';
  key_hint: string;
  owns_billing_since: Date;
  backfill_state: StripeConnection['backfillState'];
  backfill_from: Date | null;
  backfill_done_at: Date | null;
  last_poll_at: Date | null;
  last_ok_at: Date | null;
  last_error_kind: StripeConnection['lastErrorKind'];
  last_error: string | null;
  objects_read: string;
  messages_sent: string;
  unlinked_messages: string;
}

const CONNECTION_COLUMNS = `
  ss.source_id, src.created_at, ss.key_mode, ss.key_hint, ss.owns_billing_since,
  ss.backfill_state, ss.backfill_from, ss.backfill_done_at, ss.last_poll_at,
  ss.last_ok_at, ss.last_error_kind, ss.last_error, ss.objects_read,
  ss.messages_sent, ss.unlinked_messages
`;

function toConnection(row: ConnectionRow): StripeConnection {
  return {
    sourceId: row.source_id,
    connectedAt: row.created_at,
    keyMode: row.key_mode,
    keyHint: row.key_hint,
    ownsBillingSince: row.owns_billing_since,
    backfillState: row.backfill_state,
    backfillFrom: row.backfill_from,
    backfillDoneAt: row.backfill_done_at,
    lastPollAt: row.last_poll_at,
    lastOkAt: row.last_ok_at,
    lastErrorKind: row.last_error_kind,
    lastError: row.last_error,
    objectsRead: Number(row.objects_read),
    messagesSent: Number(row.messages_sent),
    unlinkedMessages: Number(row.unlinked_messages),
  };
}

/** The live connection, without the key. Null when Stripe is not connected. */
export async function stripeConnection(db: ScopedDb): Promise<StripeConnection | null> {
  const row = await db.maybeOne<ConnectionRow>(
    `SELECT ${CONNECTION_COLUMNS}
       FROM stripe_sync ss
       JOIN sources src ON src.id = ss.source_id AND src.revoked_at IS NULL
      WHERE ss.project_id = $1`,
    [db.projectId],
  );
  return row ? toConnection(row) : null;
}

/**
 * When Stripe took over this project's billing events, or null when it is not
 * connected. Read once per ingest batch (the pipeline's `stripeOwnsBillingSince`).
 */
export async function stripeOwnsBillingSince(db: ScopedDb): Promise<Date | null> {
  const row = await db.maybeOne<{ owns_billing_since: Date }>(
    `SELECT ss.owns_billing_since
       FROM stripe_sync ss
       JOIN sources src ON src.id = ss.source_id AND src.revoked_at IS NULL
      WHERE ss.project_id = $1`,
    [db.projectId],
  );
  return row?.owns_billing_since ?? null;
}

export class StripeKeyRefused extends Error {}

/**
 * Connects Stripe with a restricted key the caller has ALREADY checked against Stripe
 * (the web action reads one event before calling this, so a mistyped or revoked key
 * is refused before anything is stored).
 *
 * Replaces any earlier connection: one live Stripe source per project, as for every
 * other kind. The key is encrypted with the project-independent envelope keys
 * (settled decision D4) and the audit log records that a key was connected and its
 * last four characters — never the key.
 */
export async function connectStripe(
  db: ScopedDb,
  restrictedKey: string,
  actorUserId: string | null,
  now: Date,
): Promise<StripeConnection> {
  const key = restrictedKey.trim();
  const problem = stripeKeyProblem(key);
  if (problem) throw new StripeKeyRefused(problem);

  // The ingest key the worker's messages are rate-limited and audited against.
  const ingestKey = await db.maybeOne<{ id: string }>(
    `SELECT id FROM api_keys
      WHERE project_id = $1 AND kind = 'secret' AND mode = 'live' AND revoked_at IS NULL
      ORDER BY created_at LIMIT 1`,
    [db.projectId],
  );
  if (!ingestKey) {
    throw new StripeKeyRefused('This project has no live secret key, so nothing could be sent in.');
  }

  await db.exec(
    `UPDATE sources SET revoked_at = $2
      WHERE project_id = $1 AND kind = 'stripe' AND revoked_at IS NULL`,
    [db.projectId, now],
  );

  const sealed = encrypt(key);
  const source = await db.one<{ id: string }>(
    `INSERT INTO sources
       (project_id, kind, secret_ciphertext, secret_key_id, api_key_id, created_by, created_at)
     VALUES ($1, 'stripe', $2, $3, $4, $5, $6)
     RETURNING id`,
    [db.projectId, sealed.bytes, sealed.keyId, ingestKey.id, actorUserId, now],
  );

  const hint = key.slice(-4);
  await db.exec(
    `INSERT INTO stripe_sync (source_id, project_id, key_mode, key_hint, owns_billing_since)
     VALUES ($1, $2, $3, $4, $5)`,
    [source.id, db.projectId, modeOf(key), hint, now],
  );

  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'stripe.connected', $3, $4)`,
    [db.projectId, actorUserId, `${modeOf(key)} key ending ${hint}`, now],
  );

  const connection = await stripeConnection(db);
  if (!connection) throw new Error('The Stripe connection was written but cannot be read back.');
  return connection;
}

/**
 * Disconnects Stripe. The encrypted key is overwritten as well as revoked: a revoked
 * row that still holds a working key is a liability with no use.
 */
export async function disconnectStripe(
  db: ScopedDb,
  actorUserId: string | null,
  now: Date,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE sources
        SET revoked_at = $2, secret_ciphertext = '\\x00'::bytea
      WHERE project_id = $1 AND kind = 'stripe' AND revoked_at IS NULL
      RETURNING id`,
    [db.projectId, now],
  );
  if (rows.length === 0) return false;
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'stripe.disconnected', NULL, $3)`,
    [db.projectId, actorUserId, now],
  );
  return true;
}

// ---------------------------------------------------------------------------
// The worker's side
// ---------------------------------------------------------------------------

/** Projects with a live Stripe connection, for the sync fan-out. */
export async function projectsWithStripe(): Promise<number[]> {
  return withoutProject(
    'worker-sweep',
    async (db: UnscopedDb) => {
      const rows = await db.query<{ project_id: number }>(
        `SELECT DISTINCT src.project_id
           FROM sources src
           JOIN projects p ON p.id = src.project_id AND p.deleted_at IS NULL
          WHERE src.kind = 'stripe' AND src.revoked_at IS NULL
          ORDER BY src.project_id`,
      );
      return rows.map((row) => row.project_id);
    },
    { worker: true },
  );
}

export interface StripeCredentials {
  sourceId: string;
  projectId: number;
  /** The decrypted restricted key. Only the worker's sync holds it, only in memory. */
  restrictedKey: string;
  /** The ingest key id `handleBatch` rate-limits against; null when it was revoked. */
  apiKeyId: string | null;
  projectMode: 'live' | 'test';
  connection: StripeConnection;
}

/**
 * The one read that returns the client's key. Scoped: the worker opens the project
 * first, so row-level security still stands between one client's key and another's.
 */
export async function stripeCredentials(db: ScopedDb): Promise<StripeCredentials | null> {
  const row = await db.maybeOne<
    ConnectionRow & {
      project_id: number;
      secret_ciphertext: Buffer;
      secret_key_id: string;
      api_key_id: string | null;
      mode: 'live' | 'test';
    }
  >(
    `SELECT ${CONNECTION_COLUMNS}, src.project_id, src.secret_ciphertext, src.secret_key_id,
            k.id AS api_key_id, p.mode
       FROM stripe_sync ss
       JOIN sources src ON src.id = ss.source_id AND src.revoked_at IS NULL
       JOIN projects p ON p.id = src.project_id AND p.deleted_at IS NULL
       LEFT JOIN api_keys k ON k.id = src.api_key_id AND k.revoked_at IS NULL
      WHERE ss.project_id = $1`,
    [db.projectId],
  );
  if (!row) return null;
  return {
    sourceId: row.source_id,
    projectId: row.project_id,
    restrictedKey: decryptText(row.secret_ciphertext, row.secret_key_id),
    apiKeyId: row.api_key_id,
    projectMode: row.mode,
    connection: toConnection(row),
  };
}

export interface StripePollOutcome {
  at: Date;
  ok: boolean;
  errorKind?: NonNullable<StripeConnection['lastErrorKind']>;
  /** Our own words, never Stripe's raw response. */
  error?: string;
  objectsRead?: number;
  messagesSent?: number;
  unlinked?: number;
  /** Set only when the newest processed event moved. */
  eventsCursor?: string;
  backfill?: { state: StripeConnection['backfillState']; from?: Date; doneAt?: Date };
}

/** Records what a poll or backfill step did. One statement, so counters cannot race. */
export async function recordStripePoll(
  db: ScopedDb,
  sourceId: string,
  outcome: StripePollOutcome,
): Promise<void> {
  await db.exec(
    `UPDATE stripe_sync
        SET last_poll_at = $3,
            last_ok_at = CASE WHEN $4 THEN $3 ELSE last_ok_at END,
            last_error_kind = CASE WHEN $4 THEN NULL ELSE $5 END,
            last_error = CASE WHEN $4 THEN NULL ELSE $6 END,
            objects_read = objects_read + $7,
            messages_sent = messages_sent + $8,
            unlinked_messages = unlinked_messages + $9,
            events_cursor = COALESCE($10, events_cursor),
            backfill_state = COALESCE($11, backfill_state),
            backfill_from = COALESCE($12, backfill_from),
            backfill_done_at = COALESCE($13, backfill_done_at)
      WHERE project_id = $1 AND source_id = $2`,
    [
      db.projectId,
      sourceId,
      outcome.at,
      outcome.ok,
      outcome.errorKind ?? null,
      outcome.error ?? null,
      outcome.objectsRead ?? 0,
      outcome.messagesSent ?? 0,
      outcome.unlinked ?? 0,
      outcome.eventsCursor ?? null,
      outcome.backfill?.state ?? null,
      outcome.backfill?.from ?? null,
      outcome.backfill?.doneAt ?? null,
    ],
  );
}

/**
 * The project's people for a set of Stripe customer ids: customer → the founder's own
 * user id. Built from the `stripeCustomerId` trait the founder's server sends, and
 * from links the sync itself recorded through `client_reference_id`.
 */
export async function usersForStripeCustomers(
  db: ScopedDb,
  customerIds: readonly string[],
): Promise<Map<string, { externalId: string; paid: boolean }>> {
  if (customerIds.length === 0) return new Map();
  const rows = await db.query<{ stripe_customer_id: string; external_id: string; paid: boolean }>(
    `SELECT stripe_customer_id, external_id, paid_at IS NOT NULL AS paid
       FROM end_users
      WHERE project_id = $1 AND stripe_customer_id = ANY($2::text[]) AND deleted_at IS NULL`,
    [db.projectId, customerIds],
  );
  return new Map(
    rows.map((row) => [row.stripe_customer_id, { externalId: row.external_id, paid: row.paid }]),
  );
}

/**
 * Billing event names the founder sent from their own code before Stripe took over.
 *
 * The history import skips Stripe facts with these names dated before the takeover:
 * the founder's own copies already cover that time, and importing Stripe's as well
 * would count each payment twice. Names the founder never sent (a declined card, a
 * failed renewal) are imported, because nothing else has them.
 */
export async function founderBillingNamesBefore(db: ScopedDb, before: Date): Promise<Set<string>> {
  const rows = await db.query<{ canonical: string }>(
    `SELECT DISTINCT n.canonical
       FROM events e
       JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
      WHERE e.project_id = $1 AND e.source = $2 AND e.occurred_at < $3
        AND n.canonical IS NOT NULL`,
    [db.projectId, SOURCES.indexOf('billing'), before],
  );
  return new Set(rows.map((row) => row.canonical));
}

/** The canonical events that mean "this customer has paid more than zero". */
const PAID_EVENTS = ['Subscription Started', 'Subscription Renewed', 'Payment Recovered'];

/**
 * Which of these Stripe customers this project has already seen paying.
 *
 * The mapper needs it to tell a first payment from a renewal. It looks in two places,
 * because a customer is either linked to a person (the `stripeCustomerId` trait, or a
 * `client_reference_id` link the sync recorded) or still anonymous as `stripe:<id>`.
 * Reading the events themselves, not `end_users.paid_at`, means a payment written a
 * minute ago counts before the hourly facts job has run.
 */
export async function stripeCustomersWhoPaid(
  db: ScopedDb,
  customerIds: readonly string[],
): Promise<Set<string>> {
  if (customerIds.length === 0) return new Set();
  const rows = await db.query<{ customer_id: string }>(
    `SELECT c.customer_id
       FROM unnest($2::text[]) AS c(customer_id)
      WHERE EXISTS (
              SELECT 1
                FROM end_users u
                JOIN events e ON e.project_id = u.project_id AND e.user_key = u.user_key
                JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
               WHERE u.project_id = $1 AND u.stripe_customer_id = c.customer_id
                 AND n.canonical = ANY($3::text[]))
         OR EXISTS (
              SELECT 1
                FROM anonymous_visitors av
                JOIN events e ON e.project_id = av.project_id AND e.anon_key = av.anon_key
                JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
               WHERE av.project_id = $1 AND av.anonymous_id = 'stripe:' || c.customer_id
                 AND n.canonical = ANY($3::text[]))`,
    [db.projectId, customerIds, PAID_EVENTS],
  );
  return new Set(rows.map((row) => row.customer_id));
}

/**
 * Connect attempts per project per hour (M15 hardening).
 *
 * The connect form checks a pasted key against Stripe before storing it. Without a
 * limit, a signed-in account could use that check as an oracle for testing stolen
 * Stripe keys. Five tries an hour is plenty for a person fixing a typo and useless for
 * someone working through a list.
 */
export const STRIPE_CONNECT_ATTEMPTS_PER_HOUR = 5;

/** Connect attempts (accepted or refused) on this project in the hour before `now`. */
export async function stripeConnectAttemptsInLastHour(db: ScopedDb, now: Date): Promise<number> {
  const row = await db.one<{ count: string }>(
    `SELECT count(*) AS count FROM audit_log
      WHERE project_id = $1
        AND action IN ('stripe.connected', 'stripe.connect_refused')
        AND created_at > $2::timestamptz - interval '1 hour'`,
    [db.projectId, now],
  );
  return Number(row.count);
}

/**
 * Records a refused connect attempt: who, and a reason CODE from our own short list.
 * Never the key, never Stripe's words.
 */
export async function recordStripeConnectRefused(
  db: ScopedDb,
  actorUserId: string | null,
  reasonCode: 'format' | 'auth' | 'permission' | 'unreachable' | 'rate',
  now: Date,
): Promise<void> {
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'stripe.connect_refused', $3, $4)`,
    [db.projectId, actorUserId, reasonCode, now],
  );
}
