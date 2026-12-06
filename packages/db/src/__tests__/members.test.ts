import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePools } from '../pool.js';
import { createProject } from '../projects.js';
import { withProject } from '../scope.js';
import {
  acceptPendingInvites,
  createInvite,
  listMembers,
  logOperatorTime,
  memberships,
  MembershipRefused,
  minutesThisMonth,
  pendingInvites,
  removeMember,
  roleOf,
} from '../members.js';
import { adminClient, ensureMigrated, truncateAll } from './helpers.js';

/**
 * The operator console's rule (M17): the client owns the project, the operator is a
 * member. A member does the work; only an owner decides who is in the room.
 */

const NOW = new Date('2026-12-06T12:00:00Z');

async function founder(email: string): Promise<string> {
  const client = await adminClient();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO founder_users (email) VALUES ($1) RETURNING id`,
      [email],
    );
    return rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** The operator sets up a client's project, then hands it over. */
async function handedOver() {
  const operator = await founder('operator@dripmetric.test');
  const client = await founder('Owner@Client.test');
  const project = await createProject({ name: 'Client Co', ownerUserId: operator });
  const id = project.live.id;
  await withProject(id, (db) => createInvite(db, operator, 'owner@client.test', 'owner', NOW));
  const accepted = await acceptPendingInvites(client, 'OWNER@client.test', NOW);
  return { operator, client, id, accepted };
}

beforeAll(ensureMigrated);
beforeEach(truncateAll);
afterAll(closePools);

describe('handing a project over', () => {
  it('makes the client the owner and the operator a member, and audits it', async () => {
    const { operator, client, id, accepted } = await handedOver();
    expect(accepted).toEqual([id]);
    expect(await withProject(id, (db) => roleOf(db, client))).toBe('owner');
    expect(await withProject(id, (db) => roleOf(db, operator))).toBe('member');

    const audit = await adminClient();
    try {
      const { rows } = await audit.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE project_id = $1 ORDER BY id`,
        [id],
      );
      expect(rows.map((r) => r.action)).toEqual([
        'project.created',
        'member.invited',
        'owner.transferred',
      ]);
    } finally {
      await audit.end();
    }
  });

  it('accepts an invite only for the address the magic link proved, only once, only in time', async () => {
    const operator = await founder('op@dripmetric.test');
    const stranger = await founder('stranger@else.test');
    const late = await founder('late@client.test');
    const { live } = await createProject({ name: 'P', ownerUserId: operator });
    await withProject(live.id, (db) =>
      createInvite(db, operator, 'member@client.test', 'member', NOW),
    );
    await withProject(live.id, (db) =>
      createInvite(db, operator, 'late@client.test', 'member', NOW),
    );

    expect(await acceptPendingInvites(stranger, 'stranger@else.test', NOW)).toEqual([]);
    const eightDays = new Date(NOW.getTime() + 8 * 86_400_000);
    expect(await acceptPendingInvites(late, 'late@client.test', eightDays)).toEqual([]);

    const member = await founder('member@client.test');
    expect(await acceptPendingInvites(member, 'member@client.test', NOW)).toEqual([live.id]);
    expect(await acceptPendingInvites(member, 'member@client.test', NOW)).toEqual([]);
    expect(await withProject(live.id, (db) => roleOf(db, member))).toBe('member');
  });

  it('replaces an earlier invite to the same address instead of piling them up', async () => {
    const operator = await founder('op2@dripmetric.test');
    const { live } = await createProject({ name: 'P2', ownerUserId: operator });
    await withProject(live.id, (db) => createInvite(db, operator, 'x@client.test', 'member', NOW));
    await withProject(live.id, (db) => createInvite(db, operator, 'X@client.test', 'owner', NOW));
    const open = await withProject(live.id, (db) => pendingInvites(db, NOW));
    expect(open.map((i) => [i.email, i.role])).toEqual([['x@client.test', 'owner']]);
  });
});

describe('who decides who is in the room', () => {
  it('lets the client remove the operator, and access ends at once', async () => {
    const { operator, client, id } = await handedOver();
    await withProject(id, (db) => removeMember(db, client, operator, NOW));
    expect(await withProject(id, (db) => roleOf(db, operator))).toBeNull();
    expect((await memberships(operator)).map((m) => m.projectId)).toEqual([]);
  });

  it('never lets the operator invite, remove the client, or take the project', async () => {
    const { operator, client, id } = await handedOver();
    await expect(withProject(id, (db) => removeMember(db, operator, client, NOW))).rejects.toThrow(
      MembershipRefused,
    );
    await expect(
      withProject(id, (db) => createInvite(db, operator, 'friend@dripmetric.test', 'owner', NOW)),
    ).rejects.toThrow(MembershipRefused);
    expect(await withProject(id, (db) => roleOf(db, client))).toBe('owner');
  });

  it('never removes the last owner', async () => {
    const { client, id } = await handedOver();
    await expect(withProject(id, (db) => removeMember(db, client, client, NOW))).rejects.toThrow(
      /needs an owner/,
    );
  });

  it('lists members with their roles, owners first', async () => {
    const { id } = await handedOver();
    const members = await withProject(id, (db) => listMembers(db));
    expect(members.map((m) => [m.email, m.role])).toEqual([
      ['Owner@Client.test', 'owner'],
      ['operator@dripmetric.test', 'member'],
    ]);
  });
});

describe('scope', () => {
  it('shows a person only their own projects, and one project’s invites never from another', async () => {
    const a = await founder('a@one.test');
    const b = await founder('b@two.test');
    const one = await createProject({ name: 'One', ownerUserId: a });
    const two = await createProject({ name: 'Two', ownerUserId: b });
    await withProject(one.live.id, (db) => createInvite(db, a, 'guest@one.test', 'member', NOW));

    expect((await memberships(a)).map((m) => m.name)).toEqual(['One']);
    const leaked = await withProject(two.live.id, (db) =>
      db.query(`SELECT * FROM project_invites WHERE project_id = $1`, [one.live.id]),
    );
    expect(leaked).toEqual([]);
  });
});

describe('the hours log', () => {
  it('lets anyone on the project log time, nobody else, and sums the month', async () => {
    const { operator, id } = await handedOver();
    const outsider = await founder('outsider@else.test');
    await withProject(id, (db) => logOperatorTime(db, operator, NOW, 90, 'Audit call'));
    await withProject(id, (db) =>
      logOperatorTime(db, operator, new Date('2026-12-01T09:00:00Z'), 45, ''),
    );
    await withProject(id, (db) =>
      logOperatorTime(db, operator, new Date('2026-11-30T09:00:00Z'), 60, 'last month'),
    );
    await expect(
      withProject(id, (db) => logOperatorTime(db, outsider, NOW, 30, '')),
    ).rejects.toThrow(MembershipRefused);
    await expect(
      withProject(id, (db) => logOperatorTime(db, operator, NOW, 0, '')),
    ).rejects.toThrow(/between 1 and 600/);
    expect(await withProject(id, (db) => minutesThisMonth(db, NOW))).toBe(135);
  });
});
