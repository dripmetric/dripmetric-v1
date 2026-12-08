'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { MonthlyReportRefused, setOperatorNote, turnOffShareLink } from '@dripmetric/db';
import { draftMonthlyReport, sendMonthlyReport } from '@dripmetric/ingest';
import { sendEmail } from '@/lib/mailer';
import { webEnv } from '@/lib/env';
import { withOwnedProject } from '@/lib/project-access';

/**
 * The monthly client report (M19): draft, note, send, share. Thin adapters; the rules
 * (managed plan only, one send per month, only a draft takes a note, the share link
 * opens one project's sent report) live in `@dripmetric/db` and `@dripmetric/ingest`.
 * Outcomes return as fixed codes, never text from the request.
 */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function back(publicId: string, month: string | null, outcome: string): never {
  revalidatePath(`/projects/${publicId}/monthly`);
  const m = month && MONTH.test(month) ? `month=${month}&` : '';
  redirect(`/projects/${publicId}/monthly?${m}${outcome}`);
}

function monthOf(formData: FormData): string | null {
  const value = String(formData.get('month') ?? '');
  return MONTH.test(value) ? value : null;
}

async function run(
  publicId: string,
  month: string | null,
  refused: string,
  fn: Parameters<typeof withOwnedProject<string>>[1],
): Promise<never> {
  const outcome = await withOwnedProject(publicId, async (db, project, user) => {
    try {
      return await fn(db, project, user);
    } catch (error) {
      if (error instanceof MonthlyReportRefused) return `refused=${refused}`;
      throw error;
    }
  });
  back(publicId, month, outcome);
}

export async function draftAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const month = monthOf(formData);
  const rebuild = formData.get('rebuild') === '1';
  await run(publicId, month, 'draft', async (db) => {
    const result = await draftMonthlyReport(db, new Date(), {
      ...(month ? { periodKey: month } : {}),
      rebuild,
    });
    if (result.drafted) return rebuild ? 'rebuilt=1' : 'drafted=1';
    if (result.why === 'Already drafted.') return 'refused=exists';
    if (result.why === 'That month is not over yet.') return 'refused=early';
    return 'refused=plan';
  });
}

export async function noteAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const month = monthOf(formData);
  const note = String(formData.get('note') ?? '');
  if (!month) back(publicId, null, 'refused=note');
  await run(publicId, month, 'note', async (db, _project, user) => {
    await setOperatorNote(db, user.id, month, note, new Date());
    return 'noted=1';
  });
}

export async function sendAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const month = monthOf(formData);
  if (!month) back(publicId, null, 'refused=send');
  await run(publicId, month, 'send', async (db, _project, user) => {
    await sendMonthlyReport(db, user.id, month, new Date(), {
      send: async (email) => {
        await sendEmail(email);
      },
      appUrl: webEnv().APP_URL,
    });
    return 'sent=1';
  });
}

export async function shareOffAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const month = monthOf(formData);
  if (!month) back(publicId, null, 'refused=share');
  await run(publicId, month, 'share', async (db, _project, user) => {
    await turnOffShareLink(db, user.id, month, new Date());
    return 'shareoff=1';
  });
}
