import type { ScopedDb, UnscopedDb } from './scope.js';
import { withoutProject } from './scope.js';

/**
 * Members, invitations and the operator's hours (M17).
 *
 * The rule the service runs on: the CLIENT owns a project and the operator is a
 * member. A member can do the work — read everything, connect Stripe, mark changes,
 * write recommendations. Only an owner can decide who is in the room: invite, remove,
 * or hand over ownership. So a client can always remove the operator, and an operator
 * can never remove the client.
 */

export type ProjectRole = 'owner' | 'member';

/** How long an invitation waits to be accepted. */
export const INVITE_DAYS = 7;

/**
 * The operator's minutes per client per month before the portfolio warns (founder
 * decision 5, default 3 hours). A warning, never a block: the cap is there to show
 * where the service stops scaling, not to stop a client being helped.
 */
export const MANAGED_HOURS_CAP_MINUTES = 180;

export class MembershipRefused extends Error {}

/** This person's role on the project, or null when they are not on it. */
export async function roleOf(db: ScopedDb, userId: string): Promise<ProjectRole | null> {
  const row = await db.maybeOne<{ role: ProjectRole }>(
    `SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2`,
    [db.projectId, userId],
  );
  return row?.role ?? null;
}

export interface Member {
  userId: string;
  email: string;
  role: ProjectRole;
}

export async function listMembers(db: ScopedDb): Promise<Member[]> {
  // founder_users holds OUR customers, not tenant data, so it has no project scope;
  // the join is confined by project_members, which is scoped.
  const rows = await db.query<{ user_id: string; email: string; role: ProjectRole }>(
    `SELECT m.user_id, f.email, m.role
       FROM project_members m
       JOIN founder_users f ON f.id = m.user_id
      WHERE m.project_id = $1
      ORDER BY m.role DESC, f.email`,
    [db.projectId],
  );
  return rows.map((row) => ({ userId: row.user_id, email: row.email, role: row.role }));
}

async function requireOwner(db: ScopedDb, actorUserId: string): Promise<void> {
  if ((await roleOf(db, actorUserId)) !== 'owner') {
    throw new MembershipRefused('Only an owner of this project can do that.');
  }
}

export interface Invite {
  id: string;
  email: string;
  role: ProjectRole;
  expiresAt: Date;
}

/**
 * Invites an email address. Owner only.
 *
 * Inviting someone as `owner` means handing the project over: when they accept, every
 * other owner becomes a member. That is the operator's last step in setting up a
 * client.
 */
export async function createInvite(
  db: ScopedDb,
  actorUserId: string,
  email: string,
  role: ProjectRole,
  now: Date,
): Promise<Invite> {
  await requireOwner(db, actorUserId);
  const normalised = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalised)) {
    throw new MembershipRefused('That is not an email address.');
  }
  const expiresAt = new Date(now.getTime() + INVITE_DAYS * 86_400_000);

  // A second invite to the same address replaces the first, rather than piling up.
  await db.exec(
    `UPDATE project_invites SET revoked_at = $3
      WHERE project_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [db.projectId, normalised, now],
  );
  const row = await db.one<{ id: string }>(
    `INSERT INTO project_invites (project_id, email, role, invited_by, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [db.projectId, normalised, role, actorUserId, now, expiresAt],
  );
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'member.invited', $3, $4)`,
    [db.projectId, actorUserId, `${role}: ${normalised}`, now],
  );
  return { id: row.id, email: normalised, role, expiresAt };
}

export async function pendingInvites(db: ScopedDb, now: Date): Promise<Invite[]> {
  const rows = await db.query<{ id: string; email: string; role: ProjectRole; expires_at: Date }>(
    `SELECT id, email, role, expires_at FROM project_invites
      WHERE project_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2
      ORDER BY created_at`,
    [db.projectId, now],
  );
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
  }));
}

/**
 * Accepts every open invitation for this address. Called right after a magic link is
 * spent, which is the proof that this person controls the address.
 *
 * Unscoped by necessity — the invitations are for projects the person is not yet in
 * — and that is exactly why it only ever acts on rows whose email matches the one the
 * magic link proved.
 */
export async function acceptPendingInvites(
  userId: string,
  provenEmail: string,
  now: Date,
): Promise<number[]> {
  return withoutProject('founder-auth', async (db: UnscopedDb) => {
    const invites = await db.query<{ id: string; project_id: number; role: ProjectRole }>(
      `SELECT i.id, i.project_id, i.role
         FROM project_invites i
         JOIN projects p ON p.id = i.project_id AND p.deleted_at IS NULL
        WHERE i.email = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > $2
        ORDER BY i.created_at
        FOR UPDATE OF i`,
      [provenEmail.trim().toLowerCase(), now],
    );

    for (const invite of invites) {
      await db.exec(
        `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [invite.project_id, userId, invite.role],
      );
      if (invite.role === 'owner') {
        await db.exec(
          `UPDATE project_members SET role = 'member'
            WHERE project_id = $1 AND user_id <> $2 AND role = 'owner'`,
          [invite.project_id, userId],
        );
      }
      await db.exec(`UPDATE project_invites SET accepted_at = $2, accepted_by = $3 WHERE id = $1`, [
        invite.id,
        now,
        userId,
      ]);
      await db.exec(
        `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          invite.project_id,
          userId,
          invite.role === 'owner' ? 'owner.transferred' : 'member.joined',
          invite.role,
          now,
        ],
      );
    }
    return invites.map((invite) => invite.project_id);
  });
}

/**
 * Removes someone from the project. Owner only, and never the last owner: a project
 * with no owner is one nobody can hand over or remove anyone from.
 *
 * Access ends on the next request — membership is checked on every one
 * (`withOwnedProject`) — so there is no session to chase down.
 */
export async function removeMember(
  db: ScopedDb,
  actorUserId: string,
  targetUserId: string,
  now: Date,
): Promise<void> {
  await requireOwner(db, actorUserId);
  const target = await roleOf(db, targetUserId);
  if (target === null) return;
  if (target === 'owner') {
    const owners = await db.one<{ n: string }>(
      `SELECT count(*) AS n FROM project_members WHERE project_id = $1 AND role = 'owner'`,
      [db.projectId],
    );
    if (Number(owners.n) <= 1) {
      throw new MembershipRefused('A project needs an owner. Hand it over before leaving.');
    }
  }
  await db.exec(`DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`, [
    db.projectId,
    targetUserId,
  ]);
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'member.removed', $3, $4)`,
    [db.projectId, actorUserId, targetUserId, now],
  );
}

// ---------------------------------------------------------------------------
// The hours log
// ---------------------------------------------------------------------------

export async function logOperatorTime(
  db: ScopedDb,
  userId: string,
  workedOn: Date,
  minutes: number,
  note: string,
): Promise<void> {
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 600) {
    throw new MembershipRefused('Minutes must be a whole number between 1 and 600.');
  }
  if ((await roleOf(db, userId)) === null) {
    throw new MembershipRefused('Only someone on this project can log time to it.');
  }
  await db.exec(
    `INSERT INTO operator_time (project_id, user_id, worked_on, minutes, note)
     VALUES ($1, $2, $3::date, $4, $5)`,
    [db.projectId, userId, workedOn.toISOString().slice(0, 10), minutes, note.slice(0, 500)],
  );
}

/** Minutes logged on this project in the calendar month (UTC) containing `now`. */
export async function minutesThisMonth(db: ScopedDb, now: Date): Promise<number> {
  const row = await db.one<{ minutes: string | null }>(
    `SELECT sum(minutes) AS minutes FROM operator_time
      WHERE project_id = $1
        AND worked_on >= date_trunc('month', $2::timestamptz AT TIME ZONE 'UTC')::date
        AND worked_on <= ($2::timestamptz AT TIME ZONE 'UTC')::date`,
    [db.projectId, now],
  );
  return Number(row.minutes ?? 0);
}

/** Every live project this person is on, with their role there. */
export async function memberships(
  userId: string,
): Promise<
  { projectId: number; publicId: string; name: string; role: ProjectRole; planCode: string }[]
> {
  return withoutProject('founder-auth', async (db) => {
    const rows = await db.query<{
      id: number;
      public_id: string;
      name: string;
      role: ProjectRole;
      plan_code: string;
    }>(
      `SELECT p.id, p.public_id, p.name, m.role, p.plan_code
         FROM project_members m
         JOIN projects p ON p.id = m.project_id
        WHERE m.user_id = $1 AND p.deleted_at IS NULL AND p.mode = 'live'
        ORDER BY p.name`,
      [userId],
    );
    return rows.map((row) => ({
      projectId: row.id,
      publicId: row.public_id,
      name: row.name,
      role: row.role,
      planCode: row.plan_code,
    }));
  });
}
