import { headers } from 'next/headers';

/**
 * The caller's IP, for the per-network limits (the free audit, the login form).
 *
 * `x-forwarded-for` is a list when there are several proxies, and the FIRST entry is
 * the client. On Vercel the platform sets this header itself, so a visitor cannot
 * choose it; behind a proxy that passes a visitor's own header through, they could,
 * which is why every limit keyed on it has a second limit beside it (per address,
 * per project, per person). Behind a proxy that strips it there is nothing to read,
 * and the guards treat that as "allow" rather than refusing everyone.
 */
export async function callerIp(): Promise<string | null> {
  const header = (await headers()).get('x-forwarded-for');
  if (!header) return null;
  const first = header.split(',')[0]?.trim();
  return first && first.length > 0 ? first : null;
}
