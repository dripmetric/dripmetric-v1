#!/usr/bin/env tsx
/**
 * `pnpm project:plan <public id> <plan>` — move a project onto a plan (M17).
 *
 *   pnpm project:plan 7f86f242-… managed
 *
 * Nothing in the product takes payment yet (docs/publishing.md, "What is not built"),
 * so a client who has agreed to the service is moved onto `managed` by hand, after
 * the invoice. Runs as the database OWNER (ADMIN_DATABASE_URL), changes the live
 * project and its test sibling together, and writes the change to the audit log.
 */
import pg from 'pg';
import { loadRootEnv } from '../load-env.js';
import { connectionOptions } from '../tls.js';

loadRootEnv();

const [publicId, planCode] = process.argv.slice(2);
if (!publicId || !planCode) {
  console.error('Usage: pnpm project:plan <project public id> <plan code>');
  process.exit(2);
}

const url = process.env['ADMIN_DATABASE_URL'];
if (!url) {
  console.error('ADMIN_DATABASE_URL is not set: changing a plan needs the owner connection.');
  process.exit(2);
}

// Like the other owner-connection commands: a remote database is reached over verified
// TLS or not at all, so the owner password never crosses the network in plaintext.
const client = new pg.Client(
  connectionOptions(url, { caCert: process.env['DATABASE_CA_CERT'], requireTls: true }),
);
await client.connect();
try {
  await client.query('BEGIN');
  const plan = await client.query('SELECT code FROM plans WHERE code = $1', [planCode]);
  if (plan.rowCount === 0) {
    const known = await client.query('SELECT code FROM plans ORDER BY price_amount');
    throw new Error(`No plan "${planCode}". Plans: ${known.rows.map((r) => r.code).join(', ')}.`);
  }
  const updated = await client.query<{ id: number; name: string; previous: string }>(
    `UPDATE projects p SET plan_code = $2
       FROM projects live
      WHERE live.public_id = $1 AND live.deleted_at IS NULL
        AND (p.id = live.id OR p.live_project_id = live.id)
      RETURNING p.id, p.name, live.plan_code AS previous`,
    [publicId, planCode],
  );
  if (updated.rowCount === 0) throw new Error(`No live project with public id ${publicId}.`);
  for (const row of updated.rows) {
    await client.query(
      `INSERT INTO audit_log (project_id, action, subject) VALUES ($1, 'plan.changed', $2)`,
      [row.id, `${row.previous} → ${planCode}`],
    );
  }
  await client.query('COMMIT');
  console.log(`${updated.rows[0]?.name}: now on "${planCode}" (${updated.rowCount} project rows).`);
} catch (error) {
  await client.query('ROLLBACK');
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end();
}
