'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  approveRecommendation,
  dropRecommendation,
  proposeRecommendation,
  RecommendationRefused,
  shipRecommendation,
} from '@dripmetric/db';
import { auditEvidence, isAuditCause, measureShippedRecommendation } from '@dripmetric/ingest';
import { withOwnedProject } from '@/lib/project-access';

/**
 * Recommendations and proof (M18). Thin adapters: who may approve, what may be
 * shipped, and when something can be measured are decided in `@dripmetric/db` and
 * `@dripmetric/ingest`, where they are tested — not by what this page shows.
 *
 * Outcomes go back as fixed codes, never as text from the request or an error, so the
 * page cannot be made to display words someone put in a link.
 */

const DELIVERABLES = new Set([
  'copy',
  'pricing',
  'flow',
  'code',
  'builder-prompt',
  'settings',
  'founder-contact',
]);

function back(publicId: string, outcome: string): never {
  revalidatePath(`/projects/${publicId}/recommendations`);
  redirect(`/projects/${publicId}/recommendations?${outcome}`);
}

function text(formData: FormData, name: string, max: number): string | null {
  const value = String(formData.get(name) ?? '').trim();
  return value.length === 0 || value.length > max ? null : value;
}

/** Runs one lifecycle step; a refusal becomes a fixed code, anything else is a real error. */
async function step(
  publicId: string,
  refusedCode: string,
  fn: Parameters<typeof withOwnedProject<string>>[1],
): Promise<never> {
  const outcome = await withOwnedProject(publicId, async (db, project, user) => {
    try {
      return await fn(db, project, user);
    } catch (error) {
      if (error instanceof RecommendationRefused) return `refused=${refusedCode}`;
      throw error;
    }
  });
  back(publicId, outcome);
}

export async function proposeAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const cause = String(formData.get('cause') ?? '');
  const title = text(formData, 'title', 200);
  const whatToChange = text(formData, 'whatToChange', 4000);
  const howMeasured = text(formData, 'howMeasured', 1000);
  const deliverable = String(formData.get('deliverable') ?? '');
  if (
    !title ||
    !whatToChange ||
    !howMeasured ||
    !DELIVERABLES.has(deliverable) ||
    !(cause === 'custom' || isAuditCause(cause))
  ) {
    back(publicId, 'refused=form');
  }
  const now = new Date();
  await step(publicId, 'propose', async (db, _project, user) => {
    // Evidence is built here from the audit, never taken from the form.
    const evidence = isAuditCause(cause) ? await auditEvidence(db, cause, now) : {};
    await proposeRecommendation(
      db,
      user.id,
      { cause, title, whatToChange, howMeasured, deliverable, evidence },
      now,
    );
    return 'proposed=1';
  });
}

export async function approveAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const id = String(formData.get('id') ?? '');
  await step(publicId, 'approve', async (db, _project, user) => {
    await approveRecommendation(db, user.id, id, new Date());
    return 'approved=1';
  });
}

/** `YYYY-MM-DD` → that day at 00:00 UTC, or null. */
function dayOf(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export async function shipAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const id = String(formData.get('id') ?? '');
  const liveAt = dayOf(String(formData.get('liveOn') ?? ''));
  const stepRaw = String(formData.get('stepId') ?? '');
  const stepId = /^\d{1,9}$/.test(stepRaw) ? Number(stepRaw) : null;
  if (!liveAt) back(publicId, 'refused=ship');
  await step(publicId, 'ship', async (db, _project, user) => {
    if (stepId !== null) {
      // Only a step of this project: the id came from a form.
      const owned = await db.maybeOne(
        `SELECT 1 FROM funnel_steps WHERE project_id = $1 AND id = $2`,
        [db.projectId, stepId],
      );
      if (!owned) throw new RecommendationRefused('No such step.');
    }
    await shipRecommendation(db, user.id, id, liveAt, new Date(), stepId);
    return 'shipped=1';
  });
}

export async function measureAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const id = String(formData.get('id') ?? '');
  await step(publicId, 'measure', async (db, _project, user) => {
    await measureShippedRecommendation(db, user.id, id, new Date());
    return 'measured=1';
  });
}

export async function dropAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const id = String(formData.get('id') ?? '');
  const reason = String(formData.get('reason') ?? '').trim();
  await step(publicId, 'drop', async (db, _project, user) => {
    await dropRecommendation(db, user.id, id, reason, new Date());
    return 'dropped=1';
  });
}
