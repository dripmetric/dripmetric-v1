import { createHash } from 'node:crypto';
import { withoutProject, type UnscopedDb } from './scope.js';

/**
 * Limits on what can make us send an email or create a project (security hardening,
 * after M19).
 *
 * Found in the review: nothing stopped the login form, an invitation, or "Start a
 * client" from being used to send our email to any address, as often as someone
 * liked. That makes us a free mail-bomb for anyone who wants to flood an inbox, burns
 * the sending domain's reputation — and with it the magic links every founder needs to
 * sign in — and costs money per email. Each limit below is counted from rows that
 * already exist, so there is no new state to keep or to forget.
 */

/** Sign-in links to one address in an hour. A person who mistypes needs two or three. */
export const MAGIC_LINKS_PER_ADDRESS_PER_HOUR = 5;
/**
 * Sign-in links one network may ask for in an hour, across all addresses: a stop on
 * spraying many addresses. An office of founders signing in shares one network, so
 * this is far above real use.
 *
 * It replaced a cap across EVERYONE (300 an hour), which the review showed would let
 * one person lock every founder out of signing in for an hour.
 */
export const MAGIC_LINKS_PER_NETWORK_PER_HOUR = 20;
/** Invitations one project can send in a day. A client team is a handful of people. */
export const INVITES_PER_PROJECT_PER_DAY = 20;
/** Projects one person can create in a day. An operator starts a few clients a week. */
export const PROJECTS_PER_USER_PER_DAY = 10;
/**
 * How long a used or expired sign-in record is kept. The limits need one hour; a week
 * shows an abuse pattern after the fact. Older rows are only a list of addresses that
 * once asked for a link — including ones typed by someone else — so they go.
 */
export const SIGN_IN_RECORD_DAYS = 7;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * The network, hashed: only ever counted, and an IP address is personal data. The same
 * hashing as the free audit's guard (audit-signup.ts).
 */
export function hashRequesterIp(ip: string): Buffer {
  return createHash('sha256').update(ip, 'utf8').digest();
}

/**
 * May we send another sign-in link to this address now? When not, the caller sends
 * nothing and says the same as when it does — so the limit cannot be used to learn
 * whether an address has an account.
 *
 * `requesterIp` is the network of whoever filled in the login form, when known. Links
 * we send on someone's behalf (an invitation) pass null: their limits are per project
 * and per person, and the operator's own network must not be what stops an invite.
 */
export async function magicLinkAllowed(
  email: string,
  requesterIp: string | null,
  now: Date,
): Promise<boolean> {
  return withoutProject('founder-auth', async (db: UnscopedDb) => {
    const since = new Date(now.getTime() - HOUR_MS);
    const address = await db.one<{ n: string }>(
      `SELECT count(*) AS n FROM magic_link_tokens
        WHERE lower(email) = lower($1) AND created_at > $2`,
      [email.trim(), since],
    );
    if (Number(address.n) >= MAGIC_LINKS_PER_ADDRESS_PER_HOUR) return false;
    if (requesterIp === null) return true;
    const network = await db.one<{ n: string }>(
      `SELECT count(*) AS n FROM magic_link_tokens
        WHERE requester_ip_hash = $1 AND created_at > $2`,
      [hashRequesterIp(requesterIp), since],
    );
    return Number(network.n) < MAGIC_LINKS_PER_NETWORK_PER_HOUR;
  });
}

/** May this person create another project today? */
export async function projectCreationAllowed(userId: string, now: Date): Promise<boolean> {
  return withoutProject('create-project', async (db: UnscopedDb) => {
    const row = await db.one<{ n: string }>(
      `SELECT count(*) AS n FROM audit_log
        WHERE action = 'project.created' AND actor_user_id = $1 AND created_at > $2`,
      [userId, new Date(now.getTime() - DAY_MS)],
    );
    return Number(row.n) < PROJECTS_PER_USER_PER_DAY;
  });
}

/**
 * Deletes sign-in records nobody needs any more: links older than
 * SIGN_IN_RECORD_DAYS (each expired 15 minutes after it was made), and sessions that
 * ended that long ago. Run nightly by the worker.
 */
export async function pruneSignInRecords(now: Date): Promise<{ links: number; sessions: number }> {
  return withoutProject(
    'worker-sweep',
    async (db: UnscopedDb) => {
      const before = new Date(now.getTime() - SIGN_IN_RECORD_DAYS * DAY_MS);
      const links = await db.exec(`DELETE FROM magic_link_tokens WHERE created_at < $1`, [before]);
      const sessions = await db.exec(
        `DELETE FROM founder_sessions
          WHERE expires_at < $1 OR (revoked_at IS NOT NULL AND revoked_at < $1)`,
        [before],
      );
      return { links, sessions };
    },
    { worker: true },
  );
}
