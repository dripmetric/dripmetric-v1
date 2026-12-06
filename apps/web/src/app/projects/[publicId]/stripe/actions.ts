'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  connectStripe,
  disconnectStripe,
  recordStripeConnectRefused,
  stripeConnectAttemptsInLastHour,
  stripeKeyProblem,
  STRIPE_CONNECT_ATTEMPTS_PER_HOUR,
} from '@dripmetric/db';
import { createStripeHttp, StripeRequestError } from '@dripmetric/ingest';
import { withOwnedProject } from '@/lib/project-access';

/**
 * Connect and disconnect Stripe (M15). Thin adapters, as the other actions are.
 *
 * The key travels once: from the form, through one GET to Stripe to prove it works,
 * into `connectStripe`, which encrypts it. It is never logged, never put in a URL and
 * never echoed back — a refusal redirects with a reason CODE that the page turns into
 * words.
 */

export type ConnectRefusal = 'format' | 'auth' | 'permission' | 'unreachable' | 'rate';

function stripeHttpFor(apiKey: string) {
  return createStripeHttp({
    apiKey,
    // Only the local stack sets this, to reach stripe-mock; the client refuses any
    // host but Stripe in production, and `pnpm check:prod-env` refuses the variable.
    ...(process.env['STRIPE_API_BASE'] ? { baseUrl: process.env['STRIPE_API_BASE'] } : {}),
    allowTestBase: process.env['NODE_ENV'] !== 'production',
  });
}

export async function connectStripeAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  const key = String(formData.get('restrictedKey') ?? '').trim();
  const now = new Date();

  const outcome = await withOwnedProject(publicId, async (db, _project, user) => {
    if ((await stripeConnectAttemptsInLastHour(db, now)) >= STRIPE_CONNECT_ATTEMPTS_PER_HOUR) {
      await recordStripeConnectRefused(db, user.id, 'rate', now);
      return 'rate' as const;
    }
    if (stripeKeyProblem(key) !== null) {
      await recordStripeConnectRefused(db, user.id, 'format', now);
      return 'format' as const;
    }
    try {
      // One event, read-only: proves the key works and can read Events before we keep it.
      await stripeHttpFor(key).get('/v1/events', { limit: 1 });
    } catch (error) {
      const code: ConnectRefusal =
        error instanceof StripeRequestError &&
        (error.kind === 'auth' || error.kind === 'permission')
          ? error.kind
          : 'unreachable';
      await recordStripeConnectRefused(db, user.id, code, now);
      return code;
    }
    await connectStripe(db, key, user.id, now);
    return 'connected' as const;
  });

  revalidatePath(`/projects/${publicId}/stripe`);
  redirect(
    outcome === 'connected'
      ? `/projects/${publicId}/stripe?connected=1`
      : `/projects/${publicId}/stripe?refused=${outcome}`,
  );
}

export async function disconnectStripeAction(formData: FormData): Promise<void> {
  const publicId = String(formData.get('publicId') ?? '');
  await withOwnedProject(publicId, async (db, _project, user) => {
    await disconnectStripe(db, user.id, new Date());
  });
  revalidatePath(`/projects/${publicId}/stripe`);
  redirect(`/projects/${publicId}/stripe?disconnected=1`);
}
