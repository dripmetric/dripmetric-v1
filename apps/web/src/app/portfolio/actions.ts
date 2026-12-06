'use server';

import { redirect } from 'next/navigation';
import { createInvite, createProject, INVITE_DAYS, withProject } from '@dripmetric/db';
import { currentUser, requestMagicLink } from '@/lib/auth';
import { webEnv } from '@/lib/env';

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

  const created = await createProject({ name, ownerUserId: user.id });
  await withProject(created.live.id, (db) => createInvite(db, user.id, email, 'owner', new Date()));
  await requestMagicLink(email, created.live.id, {
    subject: `Your Dripmetric project, ${name}, is ready`,
    intro: [
      `A project for ${name} has been set up for you on Dripmetric. It is your data: when you sign in it becomes yours, and you decide who else can see it.`,
      `The invitation waits for ${INVITE_DAYS} days. If the link below has expired, sign in at ${webEnv().APP_URL}/login with this address.`,
    ],
  });
  redirect(`/projects/${created.live.publicId}/setup`);
}
