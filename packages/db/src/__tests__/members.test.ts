import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePools } from '../pool.js';
import { createProject } from '../projects.js';
import { withProject } from '../scope.js';
import {
  acceptPendingInvites,
  cancelInvite,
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

  it('never lets an invitation sent during setup take the project back (security review)', async () => {
    // The operator, still owner during setup, invites a second address of their own
    // as owner, then hands the project to the client.
    const operator = await founder('op@dripmetric.test');
    const client = await founder('owner@client.test');
    const { live } = await createProject({ name: 'Client Co', ownerUserId: operator });
    await withProject(live.id, (db) =>
      createInvite(db, operator, 'op+alt@dripmetric.test', 'owner', NOW),
    );
    await withProject(live.id, (db) =>
      createInvite(db, operator, 'cofounder@client.test', 'member', NOW),
    );
    await withProject(live.id, (db) =>
      createInvite(db, operator, 'owner@client.test', 'owner', NOW),
    );
    expect(await acceptPendingInvites(client, 'owner@client.test', NOW)).toEqual([live.id]);

    // The handover cancelled everything else the operator had sent.
    expect(await withProject(live.id, (db) => pendingInvites(db, NOW))).toEqual([]);
    const alt = await founder('op+alt@dripmetric.test');
    expect(await acceptPendingInvites(alt, 'op+alt@dripmetric.test', NOW)).toEqual([]);
    expect(await withProject(live.id, (db) => roleOf(db, alt))).toBeNull();
    expect(await withProject(live.id, (db) => roleOf(db, client))).toBe('owner');
  });

  it('accepts an invitation only while its sender is still an owner', async () => {
    // Even an invitation that escaped the handover's clean-up (written straight to
    // the table here) is refused at acceptance once its sender is no longer owner.
    const { operator, client, id } = await handedOver();
    const admin = await adminClient();
    try {
      await admin.query(
        `INSERT INTO project_invites (project_id, email, role, invited_by, created_at, expires_at)
         VALUES ($1, 'op+late@dripmetric.test', 'owner', $2, $3, $4)`,
        [id, operator, NOW, new Date(NOW.getTime() + 86_400_000)],
      );
    } finally {
      await admin.end();
    }
    const late = await founder('op+late@dripmetric.test');
    expect(await acceptPendingInvites(late, 'op+late@dripmetric.test', NOW)).toEqual([]);
    expect(await withProject(id, (db) => roleOf(db, late))).toBeNull();
    expect(await withProject(id, (db) => roleOf(db, client))).toBe('owner');
  });

  it('never lowers an owner through an invitation', async () => {
    const { operator, client, id } = await handedOver();
    // The client, now owner, invites their own address as a member by mistake.
    await withProject(id, (db) => createInvite(db, client, 'owner@client.test', 'member', NOW));
    await acceptPendingInvites(client, 'owner@client.test', NOW);
    expect(await withProject(id, (db) => roleOf(db, client))).toBe('owner');
    expect(await withProject(id, (db) => roleOf(db, operator))).toBe('member');
  });

  it('lets an owner cancel an invitation, and nobody else', async () => {
    const { operator, client, id } = await handedOver();
    const invite = await withProject(id, (db) =>
      createInvite(db, client, 'typo@client.test', 'member', NOW),
    );
    await expect(
      withProject(id, (db) => cancelInvite(db, operator, invite.id, NOW)),
    ).rejects.toThrow(MembershipRefused);
    await withProject(id, (db) => cancelInvite(db, client, invite.id, NOW));
    const typo = await founder('typo@client.test');
    expect(await acceptPendingInvites(typo, 'typo@client.test', NOW)).toEqual([]);
    await expect(withProject(id, (db) => cancelInvite(db, client, invite.id, NOW))).rejects.toThrow(
      /No such open invitation/,
    );
  });

  it('cancels what a removed person sent', async () => {
    const { operator, client, id } = await handedOver();
    // An invitation from the operator's time as owner (written straight to the table:
    // the handover would have cancelled a real one).
    const admin = await adminClient();
    try {
      await admin.query(
        `INSERT INTO project_invites (project_id, email, role, invited_by, created_at, expires_at)
         VALUES ($1, 'helper@dripmetric.test', 'member', $2, $3, $4)`,
        [id, operator, NOW, new Date(NOW.getTime() + 86_400_000)],
      );
    } finally {
      await admin.end();
    }
    expect((await withProject(id, (db) => pendingInvites(db, NOW))).length).toBe(1);
    await withProject(id, (db) => removeMember(db, client, operator, NOW));
    expect(await withProject(id, (db) => pendingInvites(db, NOW))).toEqual([]);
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
