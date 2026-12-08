'use server';

import { redirect } from 'next/navigation';
import {
  createInvite,
  createProject,
  INVITE_DAYS,
  projectCreationAllowed,
  withProject,
} from '@dripmetric/db';
import { currentUser, requestMagicLink } from '@/lib/auth';
import { liveProjectsAllowed, webEnv } from '@/lib/env';

/**
 * Starts a client (M17): the operator creates the project, so they can set it up
 * before anyone has signed in, and invites the client as OWNER. When the client signs
 * in, the project is theirs and the operator becomes a member they can remove.
 */
export async function startClientAction(formData: FormData): Promise<void> {
  const user = await currentUser();
  if (!user) redirect('/login');

  const name = String(formData.get('name') ?? '')
    .trim()
    .slice(0, 120);
  const email = String(formData.get('email') ?? '')
    .trim()
    .toLowerCase();
  if (name === '' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    redirect('/portfolio?refused=start');
  // Settled decision 1, as on the home page: no client's data until backups exist.
  // Found in the security review — this path skipped the gate.
  if (!liveProjectsAllowed()) redirect('/portfolio?refused=backups');
  if (!(await projectCreationAllowed(user.id, new Date()))) redirect('/portfolio?refused=limit');

  const created = await createProject({ name, ownerUserId: user.id });
  await withProject(created.live.id, (db) => createInvite(db, user.id, email, 'owner', new Date()));
  await requestMagicLink(email, created.live.id, {
    subject: `Your Dripmetric project, ${name}, is ready`,
    intro: [
      `${user.email} has set up a project for ${name} on Dripmetric for you. It is your data: when you sign in it becomes yours, and you decide who else can see it, including ${user.email}.`,
      // Said plainly because signing in accepts: someone you do not know should not
      // end up in a project with you (security review after M19).
      `If you do not know ${user.email}, ignore this email: nothing happens unless you sign in.`,
      `The invitation waits for ${INVITE_DAYS} days. If the link below has expired, sign in at ${webEnv().APP_URL}/login with this address.`,
    ],
  });
  redirect(`/projects/${created.live.publicId}/setup`);
}
