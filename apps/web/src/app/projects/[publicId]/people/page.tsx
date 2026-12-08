import Link from 'next/link';
import {
  listMembers,
  MANAGED_HOURS_CAP_MINUTES,
  minutesThisMonth,
  pendingInvites,
  roleOf,
} from '@dripmetric/db';
import { withOwnedProject } from '@/lib/project-access';
import { cancelInviteAction, inviteAction, logTimeAction, removeAction } from './actions';

export const dynamic = 'force-dynamic';

/**
 * People and hours (M17). The owner sees the invite and remove controls; a member
 * does not — and could not use them anyway, because the rule is enforced below the
 * page, in `members.ts`.
 */

const NOTICES: Record<string, string> = {
  invited: 'Invitation sent. It waits a week; signing in with that address accepts it.',
  removed: 'Removed. Their access ended immediately, and invitations they sent were cancelled.',
  cancelled: 'Invitation cancelled. Signing in with that address no longer adds anyone.',
  logged: 'Time logged.',
};
const REFUSALS: Record<string, string> = {
  invite: 'Only an owner can invite people, and it needs a real email address.',
  remove: 'Only an owner can remove people, and a project always keeps at least one owner.',
  cancel: 'Only an owner can cancel an invitation, and only one that is still open.',
  time: 'Time is logged in whole minutes, between 1 and 600 at a time.',
};

export default async function PeoplePage({
  params,
  searchParams,
}: {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { publicId } = await params;
  const query = await searchParams;
  const now = new Date();
  const view = await withOwnedProject(publicId, async (db, project, user) => ({
    project,
    me: user.id,
    myRole: await roleOf(db, user.id),
    members: await listMembers(db),
    invites: await pendingInvites(db, now),
    minutes: await minutesThisMonth(db, now),
  }));
  const isOwner = view.myRole === 'owner';
  const notice = Object.keys(NOTICES).find((key) => query[key] === '1');
  const refused = typeof query['refused'] === 'string' ? REFUSALS[query['refused']] : undefined;

  return (
    <>
      <h1>People · {view.project.name}</h1>
      <p className="lede">
        <Link href={`/projects/${publicId}/settings`}>Back to settings</Link>
      </p>
      {notice && <p className="note">{NOTICES[notice]}</p>}
      {refused && <p className="warn">{refused}</p>}

      <h2>Who can see this project</h2>
      <table>
        <tbody>
          {view.members.map((member) => (
            <tr key={member.userId}>
              <td>{member.email}</td>
              <td>{member.role === 'owner' ? 'Owner' : 'Member'}</td>
              <td>
                {isOwner && member.userId !== view.me && (
                  <form action={removeAction}>
                    <input type="hidden" name="publicId" value={publicId} />
                    <input type="hidden" name="userId" value={member.userId} />
                    <button type="submit" className="secondary">
                      Remove
                    </button>
                  </form>
                )}
              </td>
            </tr>
          ))}
          {view.invites.map((invite) => (
            <tr key={invite.id}>
              <td>{invite.email}</td>
              <td>Invited as {invite.role}</td>
              <td className="note">
                until {invite.expiresAt.toISOString().slice(0, 10)}
                {isOwner && (
                  <form action={cancelInviteAction}>
                    <input type="hidden" name="publicId" value={publicId} />
                    <input type="hidden" name="inviteId" value={invite.id} />
                    <button type="submit" className="secondary">
                      Cancel
                    </button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">
        The owner decides who is here and can remove anyone, including whoever set the project up.
        Inviting someone as owner hands the project over to them, and cancels every other open
        invitation: the new owner decides who else to invite.
      </p>

      {isOwner && (
        <div className="card">
          <h2>Invite someone</h2>
          <form action={inviteAction}>
            <input type="hidden" name="publicId" value={publicId} />
            <label htmlFor="email">Their email</label>
            <input id="email" name="email" type="email" required autoComplete="off" />
            <label htmlFor="role">As</label>
            <select id="role" name="role" defaultValue="member">
              <option value="member">Member: sees everything, can do the work</option>
              <option value="owner">Owner: hand the project over to them</option>
            </select>
            <button type="submit">Send the invitation</button>
          </form>
        </div>
      )}

      <div className="card">
        <h2>Time spent this month</h2>
        <p>
          {view.minutes} of {MANAGED_HOURS_CAP_MINUTES} minutes
          {view.minutes > MANAGED_HOURS_CAP_MINUTES && <strong> — over the monthly cap</strong>}
        </p>
        <form action={logTimeAction}>
          <input type="hidden" name="publicId" value={publicId} />
          <label htmlFor="minutes">Minutes</label>
          <input id="minutes" name="minutes" type="text" inputMode="numeric" required />
          <label htmlFor="note">What for</label>
          <input id="note" name="note" type="text" maxLength={500} placeholder="Audit call" />
          <button type="submit">Log it</button>
        </form>
      </div>
    </>
  );
}
