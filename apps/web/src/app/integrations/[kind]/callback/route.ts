import { NextResponse } from 'next/server';
import { consumeInstallState, saveIntegration, updateSettings } from '@dripmetric/db';
import { webEnv } from '@/lib/env';
import { withOwnedProject } from '@/lib/project-access';
import { exchangeCode, parseInstallState, type IntegrationKind } from '@/lib/oauth';

/**
 * Finishes the install, for every project, at one address per provider.
 *
 * One address because Discord only accepts a redirect it has been told about exactly,
 * so a per-project address could never be registered in advance. The project travels
 * in the `state` instead, beside the one-time nonce. It is only routing: the nonce must
 * be one this project issued, and the signed-in founder must own the project, or
 * nothing happens.
 *
 * The order matters. The state is spent FIRST, in an UPDATE whose own WHERE clause
 * requires it to be unused — so a replayed callback fails before a code is ever
 * exchanged. Only then is the code swapped for a webhook URL, and only then stored.
 *
 * Errors come back as a message on the settings page rather than a stack trace: the
 * founder is in a browser, mid-flow, and "Slack refused the install" is something
 * they can act on.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ kind: string }> },
): Promise<Response> {
  const { kind } = await context.params;
  if (kind !== 'slack' && kind !== 'discord') {
    return new NextResponse('Unknown provider', { status: 404 });
  }

  const url = new URL(request.url);
  const parsed = parseInstallState(url.searchParams.get('state'));
  if (!parsed) {
    // No project to send them back to: the link did not come from us.
    return new NextResponse('That install link is not valid. Start again from settings.', {
      status: 400,
    });
  }
  const { publicId, nonce } = parsed;
  const code = url.searchParams.get('code');
  /*
   * Back to our own address, never the request's: its host comes from a header the
   * client controls, and behind `next start` it reads `localhost` whatever was typed.
   */
  const settingsUrl = new URL(`/projects/${publicId}/settings`, webEnv().APP_URL);

  // The founder pressed Cancel on the provider's screen. Not an error.
  const denied = url.searchParams.get('error');
  if (denied) {
    settingsUrl.searchParams.set('integration', `cancelled:${denied}`);
    return NextResponse.redirect(settingsUrl.toString());
  }

  if (!code) {
    settingsUrl.searchParams.set('integration', 'error:the provider sent no code');
    return NextResponse.redirect(settingsUrl.toString());
  }

  const outcome = await withOwnedProject(publicId, async (db, _project, user) => {
    const spent = await consumeInstallState(db, kind as IntegrationKind, nonce, new Date());
    if (!spent) {
      // Expired, already used, or not ours. All three mean: start again.
      return 'error:that install link was already used or has expired';
    }

    try {
      const exchanged = await exchangeCode(kind as IntegrationKind, code);
      const saved = await saveIntegration(
        db,
        {
          kind: kind as IntegrationKind,
          webhookUrl: exchanged.webhookUrl,
          channelLabel: exchanged.channelLabel,
          workspaceLabel: exchanged.workspaceLabel,
        },
        user.id,
      );

      /*
       * Installing a channel also selects it.
       *
       * A founder who has just connected Slack means "send my alerts there". Leaving
       * `alertChannel` on `none` would make the install appear to work and change
       * nothing, which is the worst of both.
       */
      await updateSettings(db, user.id, { alertChannel: kind });
      return `connected:${saved.channelLabel}`;
    } catch (error) {
      return `error:${error instanceof Error ? error.message : 'the install failed'}`;
    }
  });

  settingsUrl.searchParams.set('integration', outcome);
  return NextResponse.redirect(settingsUrl.toString());
}
