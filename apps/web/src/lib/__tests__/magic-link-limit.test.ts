import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { closePools, MAGIC_LINKS_PER_ADDRESS_PER_HOUR } from '@dripmetric/db';
import { runMigrations } from '@dripmetric/db/admin';
import { requestMagicLink } from '../auth';
import { mailbox } from '../mailer';

/**
 * The login form cannot be used to flood an inbox (security hardening after M19).
 * Proven at the choke point every sign-in, invitation and new client goes through.
 */

const ADDRESS = `limit-${Date.now()}@example.test`;

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env['ADMIN_DATABASE_URL'] });
  await client.connect();
  try {
    await runMigrations(client);
    await client.query(`ALTER ROLE dripmetric_app LOGIN PASSWORD 'dripmetric_app'`);
    await client.query(`DELETE FROM magic_link_tokens WHERE email = $1`, [ADDRESS]);
  } finally {
    await client.end();
  }
});
afterAll(closePools);

describe('requestMagicLink', () => {
  it(`sends ${MAGIC_LINKS_PER_ADDRESS_PER_HOUR} links an hour to one address, then nothing, silently`, async () => {
    const sentTo = () => mailbox().filter((m) => m.to === ADDRESS).length;
    for (let n = 0; n < MAGIC_LINKS_PER_ADDRESS_PER_HOUR + 3; n++) {
      // Resolves the same way over the limit: the caller cannot tell the difference.
      await expect(requestMagicLink(ADDRESS)).resolves.toBeUndefined();
    }
    expect(sentTo()).toBe(MAGIC_LINKS_PER_ADDRESS_PER_HOUR);
  });
});
