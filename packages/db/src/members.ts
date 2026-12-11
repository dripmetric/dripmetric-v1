import { INVITES_PER_PROJECT_PER_DAY } from './send-limits.js';
import type { ScopedDb, UnscopedDb } from './scope.js';
import { withoutProject } from './scope.js';

/**
 * Members and invitations.
 *
 * A member can do the work: read everything, connect Stripe, mark changes. Only an
 * owner decides who is in the room: invite, remove, or hand over ownership. So the
 * person who owns the data can always remove anyone else, and nobody can remove them.
 */

export type ProjectRole = 'owner' | 'member';

/** How long an invitation waits to be accepted. */
export const INVITE_DAYS = 7;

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
 * other owner becomes a member (for example, a founder handing a project to a
 * cofounder or a buyer).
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
  // Each invitation sends our email; a day's cap keeps a project from being used to
  // send it to a list (send-limits.ts).
  const today = await db.one<{ n: string }>(
    `SELECT count(*) AS n FROM project_invites WHERE project_id = $1 AND created_at > $2`,
    [db.projectId, new Date(now.getTime() - 86_400_000)],
  );
  if (Number(today.n) >= INVITES_PER_PROJECT_PER_DAY) {
    throw new MembershipRefused(
      'Too many invitations from this project today. Try again tomorrow.',
    );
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
 *
 * Found in the security review after M19: an invitation used to outlive its sender's
 * authority. A former owner who, before a handover, invited a second address of
 * their own as owner could sign in with it afterwards and take the project back. So, each in this one transaction:
 *   - an invitation counts only while the person who sent it is still an OWNER;
 *     otherwise it is cancelled, not accepted;
 *   - accepting an owner invitation (a handover) cancels every other open invitation
 *     on the project: what the previous owner sent is theirs to re-send, not ours;
 *   - an invitation never lowers anyone: an owner invited as a member stays owner.
 */
export async function acceptPendingInvites(
  userId: string,
  provenEmail: string,
  now: Date,
): Promise<number[]> {
  return withoutProject('founder-auth', async (db: UnscopedDb) => {
    const invites = await db.query<{
      id: string;
      project_id: number;
      role: ProjectRole;
      invited_by: string | null;
    }>(
      `SELECT i.id, i.project_id, i.role, i.invited_by
         FROM project_invites i
         JOIN projects p ON p.id = i.project_id AND p.deleted_at IS NULL
        WHERE i.email = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > $2
        ORDER BY i.created_at
        FOR UPDATE OF i`,
      [provenEmail.trim().toLowerCase(), now],
    );

    const accepted: number[] = [];
    for (const invite of invites) {
      // Checked here, not when the invitation was sent: what matters is whether its
      // sender may still decide who is in the room NOW. Rows locked so a handover
      // racing this one cannot slip between the check and the change.
      const sender = await db.maybeOne<{ role: ProjectRole }>(
        `SELECT role FROM project_members
          WHERE project_id = $1 AND user_id = $2
          FOR UPDATE`,
        [invite.project_id, invite.invited_by],
      );
      if (sender?.role !== 'owner') {
        await db.exec(`UPDATE project_invites SET revoked_at = $2 WHERE id = $1`, [invite.id, now]);
        await db.exec(
          `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
           VALUES ($1, $2, 'member.invite-void', 'the sender is no longer an owner', $3)`,
          [invite.project_id, userId, now],
        );
        continue;
      }

      await db.exec(
        `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (project_id, user_id) DO UPDATE
           SET role = CASE WHEN project_members.role = 'owner' THEN 'owner' ELSE EXCLUDED.role END`,
        [invite.project_id, userId, invite.role],
      );
      await db.exec(`UPDATE project_invites SET accepted_at = $2, accepted_by = $3 WHERE id = $1`, [
        invite.id,
        now,
        userId,
      ]);
      if (invite.role === 'owner') {
        await db.exec(
          `UPDATE project_members SET role = 'member'
            WHERE project_id = $1 AND user_id <> $2 AND role = 'owner'`,
          [invite.project_id, userId],
        );
        await db.exec(
          `UPDATE project_invites SET revoked_at = $2
            WHERE project_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL`,
          [invite.project_id, now],
        );
      }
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
      accepted.push(invite.project_id);
    }
    return accepted;
  });
}

/**
 * Cancels an open invitation. Owner only. The email already sent stays in the inbox,
 * but signing in with it no longer adds anyone.
 */
export async function cancelInvite(
  db: ScopedDb,
  actorUserId: string,
  inviteId: string,
  now: Date,
): Promise<void> {
  await requireOwner(db, actorUserId);
  if (!/^[0-9a-f-]{36}$/i.test(inviteId)) throw new MembershipRefused('No such invitation.');
  const row = await db.maybeOne<{ email: string; role: ProjectRole }>(
    `UPDATE project_invites SET revoked_at = $3
      WHERE project_id = $1 AND id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
      RETURNING email, role`,
    [db.projectId, inviteId, now],
  );
  if (!row) throw new MembershipRefused('No such open invitation.');
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'member.invite-cancelled', $3, $4)`,
    [db.projectId, actorUserId, `${row.role}: ${row.email}`, now],
  );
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
  // What they sent goes with them (acceptPendingInvites would refuse it anyway, as its
  // sender is no longer an owner; cancelling it keeps the People page honest).
  await db.exec(
    `UPDATE project_invites SET revoked_at = $3
      WHERE project_id = $1 AND invited_by = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [db.projectId, targetUserId, now],
  );
  await db.exec(
    `INSERT INTO audit_log (project_id, actor_user_id, action, subject, created_at)
     VALUES ($1, $2, 'member.removed', $3, $4)`,
    [db.projectId, actorUserId, targetUserId, now],
  );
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
