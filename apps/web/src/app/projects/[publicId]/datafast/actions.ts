'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  connectDataFast,
  dataFastConnectAttemptsInLastHour,
  DATAFAST_CONNECT_ATTEMPTS_PER_HOUR,
  disconnectDataFast,
  recordDataFastConnectRefused,
} from '@dripmetric/db';
import { createDataFastHttp, dataFastKeyProblem, DataFastRequestError } from '@dripmetric/ingest';
import { withOwnedProject } from '@/lib/project-access';

/**
 * Connect and disconnect DataFast (M25). Thin adapters, as the Stripe ones are.
 *
 * The key travels once: from the form, through one GET to DataFast to prove it works,
 * into `connectDataFast`, which encrypts it. It is never logged, never put in a URL and
 * never echoed back — a refusal redirects with a reason CODE the page turns into words.
 */

export type DataFastRefusal = 'format' | 'auth' | 'unreachable' | 'rate';

export async function connectDataFastAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const key = String(formData.get('websiteKey') ?? '').trim();
  const now = new Date();

  const outcome = await withOwnedProject(publicId, async (db, _project, user) => {
    if ((await dataFastConnectAttemptsInLastHour(db, now)) >= DATAFAST_CONNECT_ATTEMPTS_PER_HOUR) {
      await recordDataFastConnectRefused(db, user.id, 'rate', now);
      return 'rate' as const;
    }
    if (dataFastKeyProblem(key) !== null) {
      await recordDataFastConnectRefused(db, user.id, 'format', now);
      return 'format' as const;
    }
    try {
      // A visitor nobody has: DataFast answers "not found" to a working key and
      // "unauthorised" to a bad one, and reads nothing real either way.
      await createDataFastHttp({ apiKey: key }).visitor(randomUUID());
    } catch (error) {
      const code: DataFastRefusal =
        error instanceof DataFastRequestError && error.kind === 'auth' ? 'auth' : 'unreachable';
      await recordDataFastConnectRefused(db, user.id, code, now);
      return code;
    }
    await connectDataFast(db, key, user.id, now);
    return 'connected' as const;
  });

  revalidatePath(`/projects/${publicId}/datafast`);
  redirect(
    outcome === 'connected'
      ? `/projects/${publicId}/datafast?connected=1`
      : `/projects/${publicId}/datafast?refused=${outcome}`,
  );
}

export async function disconnectDataFastAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  await withOwnedProject(publicId, async (db, _project, user) => {
    await disconnectDataFast(db, user.id, new Date());
  });
  revalidatePath(`/projects/${publicId}/datafast`);
  redirect(`/projects/${publicId}/datafast?disconnected=1`);
}
