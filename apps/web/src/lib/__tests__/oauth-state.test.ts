import { afterEach, describe, expect, it, vi } from 'vitest';
import { installState, parseInstallState } from '../oauth';

/**
 * One chat callback address per provider (decisions, 2026-12-11). Discord accepts only
 * a redirect registered exactly, so the project travels in the state instead of the
 * address. The state is routing only; these tests pin its shape so nothing else can
 * ride in it.
 */
const PROJECT = '7f86f242-0c3e-4f7a-9a51-2b7d3c1e9f00';
const NONCE = 'A'.repeat(20) + '_-' + 'z'.repeat(21); // 43 base64url characters

describe('the install state', () => {
  it('carries the project and the nonce, and reads back exactly', () => {
    expect(parseInstallState(installState(PROJECT, NONCE))).toEqual({
      publicId: PROJECT,
      nonce: NONCE,
    });
  });

  it('refuses anything that is not a project id and a nonce', () => {
    for (const bad of [
      null,
      '',
      NONCE,
      `${PROJECT}.`,
      `${PROJECT}.${NONCE}.extra`,
      `../../admin.${NONCE}`,
      `${PROJECT}.${NONCE.slice(1)}`,
      `not-a-uuid.${NONCE}`,
    ]) {
      expect(parseInstallState(bad)).toBeNull();
    }
  });
});

describe('an empty line in .env', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('means "not set": the chat install falls back to the in-app mock', async () => {
    // `.env.example` ships `SLACK_OAUTH_BASE=`; copied as is, it must not break installs.
    vi.stubEnv('SLACK_OAUTH_BASE', '');
    vi.stubEnv('DISCORD_OAUTH_BASE', '  ');
    vi.stubEnv('APP_URL', 'http://localhost:3000');
    vi.resetModules();
    const { endpointsFor } = await import('../oauth');
    expect(endpointsFor('slack').authorizeUrl).toBe(
      'http://localhost:3000/dev/oauth/slack/authorize',
    );
    expect(endpointsFor('discord').tokenUrl).toBe('http://localhost:3000/dev/oauth/discord/token');
    expect(() => new URL(endpointsFor('slack').authorizeUrl)).not.toThrow();
  });
});
