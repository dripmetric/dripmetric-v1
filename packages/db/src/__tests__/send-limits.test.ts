import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePools } from '../pool.js';
import { createProject } from '../projects.js';
import { withProject } from '../scope.js';
import { createInvite } from '../members.js';
import {
  INVITES_PER_PROJECT_PER_DAY,
  hashRequesterIp,
  MAGIC_LINKS_PER_ADDRESS_PER_HOUR,
  MAGIC_LINKS_PER_NETWORK_PER_HOUR,
  magicLinkAllowed,
  projectCreationAllowed,
  PROJECTS_PER_USER_PER_DAY,
  pruneSignInRecords,
  SIGN_IN_RECORD_DAYS,
} from '../send-limits.js';
import { adminClient, ensureMigrated, truncateAll } from './helpers.js';

/**
 * Nothing we run can be used to flood an inbox (security hardening after M19): sign-in
 * links, invitations and new projects are each capped, counted from rows that exist.
 */

const NOW = new Date('2026-12-06T12:00:00Z');
const MINUTE = 60_000;

async function links(email: string, count: number, minutesAgo: number): Promise<void> {
  const admin = await adminClient();
  try {
    for (let i = 0; i < count; i++) {
      await admin.query(
        `INSERT INTO magic_link_tokens (email, token_hash, created_at, expires_at)
         VALUES ($1, sha256(gen_random_uuid()::text::bytea), $2, $2::timestamptz + interval '15 minutes')`,
        [email, new Date(NOW.getTime() - minutesAgo * MINUTE)],
      );
    }
  } finally {
    await admin.end();
  }
}

async function founder(email: string): Promise<string> {
  const admin = await adminClient();
  try {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO founder_users (email) VALUES ($1) RETURNING id`,
      [email],
    );
    return rows[0]!.id;
  } finally {
    await admin.end();
  }
}

beforeAll(ensureMigrated);
beforeEach(truncateAll);
afterAll(closePools);

describe('sign-in links', () => {
  it(`stops at ${MAGIC_LINKS_PER_ADDRESS_PER_HOUR} an hour to one address, whatever its case`, async () => {
    await links('victim@example.test', MAGIC_LINKS_PER_ADDRESS_PER_HOUR - 1, 10);
    expect(await magicLinkAllowed('victim@example.test', null, NOW)).toBe(true);
    await links('Victim@Example.test', 1, 5);
    expect(await magicLinkAllowed('VICTIM@example.test', null, NOW)).toBe(false);
    // Someone else is not held up by it, and the hour passes.
    expect(await magicLinkAllowed('someone@example.test', null, NOW)).toBe(true);
    expect(
      await magicLinkAllowed('victim@example.test', null, new Date(NOW.getTime() + 61 * MINUTE)),
    ).toBe(true);
  });

  it(`stops one network at ${MAGIC_LINKS_PER_NETWORK_PER_HOUR} an hour across addresses, and only that network`, async () => {
    const admin = await adminClient();
    try {
      await admin.query(
        `INSERT INTO magic_link_tokens (email, token_hash, created_at, expires_at, requester_ip_hash)
         SELECT 'spray' || n || '@example.test', sha256(gen_random_uuid()::text::bytea), $1,
                $1::timestamptz + interval '15 minutes', $3
           FROM generate_series(1, $2) AS n`,
        [
          new Date(NOW.getTime() - 30 * MINUTE),
          MAGIC_LINKS_PER_NETWORK_PER_HOUR,
          hashRequesterIp('203.0.113.7'),
        ],
      );
    } finally {
      await admin.end();
    }
    expect(await magicLinkAllowed('fresh@example.test', '203.0.113.7', NOW)).toBe(false);
    // The review's point: a spray from one network must not lock anyone else out.
    expect(await magicLinkAllowed('fresh@example.test', '198.51.100.2', NOW)).toBe(true);
    // Links sent on someone's behalf (an invitation) are not held to the network.
    expect(await magicLinkAllowed('fresh@example.test', null, NOW)).toBe(true);
  });

  it(`deletes sign-in links and ended sessions after ${SIGN_IN_RECORD_DAYS} days`, async () => {
    await links('old@example.test', 2, (SIGN_IN_RECORD_DAYS + 1) * 24 * 60);
    await links('new@example.test', 1, 30);
    const user = await founder('old@example.test');
    const admin = await adminClient();
    try {
      await admin.query(
        `INSERT INTO founder_sessions (user_id, token_hash, expires_at)
         VALUES ($1, sha256('ended'::bytea), $2), ($1, sha256('live'::bytea), $3)`,
        [
          user,
          new Date(NOW.getTime() - (SIGN_IN_RECORD_DAYS + 1) * 86_400_000),
          new Date(NOW.getTime() + 86_400_000),
        ],
      );
      expect(await pruneSignInRecords(NOW)).toEqual({ links: 2, sessions: 1 });
      const left = await admin.query<{ email: string }>(`SELECT email FROM magic_link_tokens`);
      expect(left.rows.map((r) => r.email)).toEqual(['new@example.test']);
    } finally {
      await admin.end();
    }
  });
});

describe('invitations and new projects', () => {
  it(`lets a project invite ${INVITES_PER_PROJECT_PER_DAY} people a day, then refuses`, async () => {
    const owner = await founder('owner@client.test');
    const project = await createProject({ name: 'Client', ownerUserId: owner });
    await withProject(project.live.id, async (db) => {
      for (let n = 0; n < INVITES_PER_PROJECT_PER_DAY; n++) {
        await createInvite(db, owner, `person${n}@example.test`, 'member', NOW);
      }
    });
    await expect(
      withProject(project.live.id, (db) =>
        createInvite(db, owner, 'one-more@example.test', 'member', NOW),
      ),
    ).rejects.toThrow(/Too many invitations/);
    const tomorrow = new Date(NOW.getTime() + 25 * 60 * MINUTE);
    await expect(
      withProject(project.live.id, (db) =>
        createInvite(db, owner, 'one-more@example.test', 'member', tomorrow),
      ),
    ).resolves.toMatchObject({ email: 'one-more@example.test' });
  });

  it(`lets one person create ${PROJECTS_PER_USER_PER_DAY} projects a day`, async () => {
    const operator = await founder('operator@dripmetric.test');
    for (let n = 0; n < PROJECTS_PER_USER_PER_DAY - 1; n++) {
      await createProject({ name: `Client ${n}`, ownerUserId: operator });
    }
    const now = new Date();
    expect(await projectCreationAllowed(operator, now)).toBe(true);
    await createProject({ name: 'One more', ownerUserId: operator });
    expect(await projectCreationAllowed(operator, now)).toBe(false);
    expect(await projectCreationAllowed(await founder('other@x.test'), now)).toBe(true);
  });
});
