import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools } from '../pool.js';
import { createProject } from '../projects.js';
import { withProject } from '../scope.js';
import { adminClient, ensureMigrated, truncateAll } from './helpers.js';

/**
 * Row-level security covers EVERY table that holds a project's data — including the
 * ones a later milestone adds (security hardening after M19).
 *
 * `withProject` is the first wall; RLS is the backstop (CLAUDE.md, hard invariants).
 * A new table that forgets `ENABLE` and `FORCE ROW LEVEL SECURITY` would pass every
 * test written for it, because those tests go through `withProject`. This test reads
 * the catalog instead, so forgetting fails here, for any table, by name.
 */

/**
 * Tables with a project_id that are not tenant data: reachable through the named
 * escape hatch only, never from inside a project's scope.
 */
const ESCAPE_HATCH_ONLY = ['magic_link_tokens'];
/** Our own account tables (0018): RLS on, as a backstop for a scoped query's bug. */
const ACCOUNT_TABLES = [
  'founder_sessions',
  'founder_users',
  'magic_link_tokens',
  'signup_attempts',
];

beforeAll(ensureMigrated);
afterAll(closePools);

describe('row-level security coverage', () => {
  it('is enabled, forced and scoped on every table with a project_id', async () => {
    const admin = await adminClient();
    try {
      const { rows } = await admin.query<{
        table: string;
        enabled: boolean;
        forced: boolean;
        scoped_policies: string;
      }>(
        `SELECT c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                (SELECT count(*) FROM pg_policy p
                  WHERE p.polrelid = c.oid
                    AND pg_get_expr(p.polqual, p.polrelid) LIKE '%app_current_project_id()%') AS scoped_policies
           FROM pg_class c
           JOIN pg_namespace ns ON ns.oid = c.relnamespace AND ns.nspname = 'public'
          WHERE c.relkind IN ('r', 'p')
            AND EXISTS (SELECT 1 FROM pg_attribute a
                         WHERE a.attrelid = c.oid AND a.attname = 'project_id' AND NOT a.attisdropped)
          ORDER BY c.relname`,
      );
      // The M14–M19 tables are among them, so the query itself is checked too.
      expect(rows.map((r) => r.table)).toEqual(
        expect.arrayContaining([
          'recommendations',
          'monthly_reports',
          'project_invites',
          'operator_time',
        ]),
      );
      const uncovered = rows.filter(
        (r) =>
          !r.enabled ||
          !r.forced ||
          (Number(r.scoped_policies) === 0 && !ESCAPE_HATCH_ONLY.includes(r.table)),
      );
      expect(uncovered.map((r) => r.table)).toEqual([]);
    } finally {
      await admin.end();
    }
  });

  it('is enabled and forced on our own account tables', async () => {
    const admin = await adminClient();
    try {
      const { rows } = await admin.query<{ table: string; enabled: boolean; forced: boolean }>(
        `SELECT relname AS table, relrowsecurity AS enabled, relforcerowsecurity AS forced
           FROM pg_class WHERE relname = ANY($1::text[]) ORDER BY relname`,
        [ACCOUNT_TABLES],
      );
      expect(rows).toEqual(ACCOUNT_TABLES.map((table) => ({ table, enabled: true, forced: true })));
    } finally {
      await admin.end();
    }
  });

  it('shows a project only its own members’ accounts, and no sessions or tokens at all', async () => {
    await truncateAll();
    const admin = await adminClient();
    let mine: string;
    let theirs: string;
    try {
      const insert = async (email: string) =>
        (
          await admin.query<{ id: string }>(
            `INSERT INTO founder_users (email) VALUES ($1) RETURNING id`,
            [email],
          )
        ).rows[0]!.id;
      mine = await insert('mine@client.test');
      theirs = await insert('theirs@other.test');
      await admin.query(
        `INSERT INTO founder_sessions (user_id, token_hash, expires_at)
         VALUES ($1, sha256('s1'), now() + interval '1 day'), ($2, sha256('s2'), now() + interval '1 day')`,
        [mine, theirs],
      );
      await admin.query(
        `INSERT INTO magic_link_tokens (email, token_hash, expires_at)
         VALUES ('theirs@other.test', sha256('t1'), now() + interval '15 minutes')`,
      );
    } finally {
      await admin.end();
    }
    const project = await createProject({ name: 'Mine', ownerUserId: mine });
    await createProject({ name: 'Theirs', ownerUserId: theirs });

    // A careless query with no WHERE at all, from inside one project's scope.
    const seen = await withProject(project.live.id, async (db) => ({
      users: await db.query<{ email: string }>(`SELECT email FROM founder_users ORDER BY email`),
      sessions: await db.query(`SELECT * FROM founder_sessions`),
      tokens: await db.query(`SELECT * FROM magic_link_tokens`),
    }));
    expect(seen.users.map((u) => u.email)).toEqual(['mine@client.test']);
    expect(seen.sessions).toEqual([]);
    expect(seen.tokens).toEqual([]);
  });

  it('grants nothing on public tables to PUBLIC', async () => {
    const admin = await adminClient();
    try {
      const { rows } = await admin.query<{ table: string; privilege: string }>(
        `SELECT table_name AS table, privilege_type AS privilege
           FROM information_schema.role_table_grants
          WHERE table_schema = 'public' AND grantee = 'PUBLIC'`,
      );
      expect(rows).toEqual([]);
    } finally {
      await admin.end();
    }
  });
});
