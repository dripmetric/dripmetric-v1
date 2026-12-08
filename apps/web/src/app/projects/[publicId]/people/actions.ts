'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  cancelInvite,
  createInvite,
  INVITE_DAYS,
  logOperatorTime,
  MembershipRefused,
  removeMember,
  type ProjectRole,
} from '@dripmetric/db';
import { requestMagicLink } from '@/lib/auth';
import { withOwnedProject } from '@/lib/project-access';
import { webEnv } from '@/lib/env';

/**
 * Who is on a project, and the hours spent on it (M17). Thin adapters: the rules —
 * only an owner invites or removes, never the last owner — live in
 * `@dripmetric/db/members.ts`, where they are tested, and are enforced there whatever
 * this page shows or hides.
 */

function back(publicId: string, outcome: string): never {
  revalidatePath(`/projects/${publicId}/people`);
  redirect(`/projects/${publicId}/people?${outcome}`);
}

export async function inviteAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const email = String(formData.get('email') ?? '')
    .trim()
    .toLowerCase();
  const role: ProjectRole = formData.get('role') === 'owner' ? 'owner' : 'member';
  const now = new Date();

  const outcome = await withOwnedProject(publicId, async (db, project, user) => {
    try {
      await createInvite(db, user.id, email, role, now);
    } catch (error) {
      if (error instanceof MembershipRefused) return 'refused';
      throw error;
    }
    return { projectId: project.id, projectName: project.name, from: user.email };
  });
  if (outcome === 'refused') back(publicId, 'refused=invite');

  await requestMagicLink(email, outcome.projectId, {
    subject: `You are invited to ${outcome.projectName} on Dripmetric`,
    intro: [
      role === 'owner'
        ? `${outcome.from} has invited you to own ${outcome.projectName} on Dripmetric. It is your data: as the owner you decide who else can see it, and you can remove anyone, including whoever set it up.`
        : `${outcome.from} has invited you to ${outcome.projectName} on Dripmetric.`,
      // Signing in accepts, so say who is asking (security review after M19).
      `If you do not know ${outcome.from}, ignore this email: nothing happens unless you sign in with this address.`,
      `The invitation waits for ${INVITE_DAYS} days. If the link below has expired, sign in at ${webEnv().APP_URL}/login with this address and you will be added.`,
    ],
  });
  back(publicId, 'invited=1');
}

export async function removeAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const target = String(formData.get('userId') ?? '');
  const outcome = await withOwnedProject(publicId, async (db, _project, user) => {
    try {
      await removeMember(db, user.id, target, new Date());
      return 'removed=1';
    } catch (error) {
      if (error instanceof MembershipRefused) return 'refused=remove';
      throw error;
    }
  });
  back(publicId, outcome);
}

export async function cancelInviteAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const inviteId = String(formData.get('inviteId') ?? '');
  const outcome = await withOwnedProject(publicId, async (db, _project, user) => {
    try {
      await cancelInvite(db, user.id, inviteId, new Date());
      return 'cancelled=1';
    } catch (error) {
      if (error instanceof MembershipRefused) return 'refused=cancel';
      throw error;
    }
  });
  back(publicId, outcome);
}

export async function logTimeAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const minutes = Number(formData.get('minutes') ?? 0);
  const note = String(formData.get('note') ?? '').trim();
  const outcome = await withOwnedProject(publicId, async (db, _project, user) => {
    try {
      await logOperatorTime(db, user.id, new Date(), Math.round(minutes), note);
      return 'logged=1';
    } catch (error) {
      if (error instanceof MembershipRefused) return 'refused=time';
      throw error;
    }
  });
  back(publicId, outcome);
}
