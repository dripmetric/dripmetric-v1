import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closePools,
  connectDataFast,
  dataFastConnection,
  DATAFAST_LOOKUPS_PER_RUN,
  disconnectDataFast,
  withProject,
} from '@dripmetric/db';
import { syncDataFast } from '../datafast/sync.js';
import { deleteUser } from '../delete-user.js';
import {
  adminClient,
  ensureMigrated,
  newFixture,
  postBatch,
  resetData,
  track,
  type Fixture,
} from './helpers.js';

/**
 * DataFast end to end (M25): visitor ids found in the founder's own events, asked about
 * once, answers stored for the engine; a refusal stops the run in our words and never
 * stores the key; erasing a person erases what DataFast said about them.
 */

const KEY = 'df_syncfixture_abcdefgh';
const BASE = 'http://datafast.test';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const V3 = '33333333-3333-4333-8333-333333333333';

interface Answer {
  status: number;
  body?: unknown;
}

/** A DataFast that answers from a table, and remembers who was asked. */
function fakeDataFast(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>)['Authorization'];
    if (auth !== `Bearer ${KEY}`) return new Response('{}', { status: 401 });
    const id = url.split('/').pop() ?? '';
    asked.push(id);
    const answer = answers[id] ?? { status: 404 };
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
}

const found = (acquisition: Record<string, string>) => ({
  status: 200,
  body: {
    status: 'success',
    data: { acquisition, activity: { visitorFirstSeenAt: '2026-11-01T10:00:00Z' } },
  },
});

async function rows(projectId: number) {
  const admin = await adminClient();
  try {
    const { rows: list } = await admin.query<{
      visitor_id: string;
      state: string;
      utm_source: string | null;
      referrer_domain: string | null;
      external_id: string;
    }>(
      `SELECT v.visitor_id::text, v.state, v.utm_source, v.referrer_domain, u.external_id
         FROM datafast_visitors v
         JOIN end_users u ON u.project_id = v.project_id AND u.user_key = v.user_key
        WHERE v.project_id = $1 ORDER BY v.visitor_id`,
      [projectId],
    );
    return list;
  } finally {
    await admin.end();
  }
}

let fx: Fixture;
const run = (fetch: typeof globalThis.fetch) =>
  syncDataFast(fx.project.live.id, new Date(), { baseUrl: BASE, allowTestBase: true, fetch });

beforeAll(ensureMigrated);
beforeEach(async () => {
  await resetData();
  fx = await newFixture();
});
afterAll(closePools);

describe('syncDataFast', () => {
  it('does nothing for a project without DataFast', async () => {
    const { fetch, asked } = fakeDataFast({});
    expect(await run(fetch)).toMatchObject({ ran: false, asked: 0 });
    expect(asked).toEqual([]);
  });

  it('asks once per visitor id found in events, and stores what DataFast said', async () => {
    await withProject(fx.project.live.id, (db) => connectDataFast(db, KEY, null, new Date()));
    await postBatch(
      [
        track('Signed Up', { userId: 'ada', properties: { datafastVisitorId: V1 } }),
        track('Signed Up', { userId: 'bo', properties: { datafastVisitorId: V2 } }),
        // The same visitor again, and an id that is not one: neither is asked twice.
        track('Activated', { userId: 'ada', properties: { datafastVisitorId: V1 } }),
        track('Signed Up', { userId: 'cy', properties: { datafastVisitorId: 'nope' } }),
        // Anonymous: nobody on the map to give a source to yet.
        {
          type: 'track',
          messageId: 'anon-1',
          anonymousId: 'a-1',
          event: 'Signed Up',
          properties: { datafastVisitorId: V3 },
        },
      ],
      { key: fx.secretKey },
    );

    const dataFast = fakeDataFast({
      [V1]: found({ utm_source: 'Newsletter', referrer: 'https://x.com/a' }),
    });
    const result = await run(dataFast.fetch);
    expect(result).toEqual({ ran: true, found: 2, asked: 2, known: 1, errorKind: null });
    expect(dataFast.asked.sort()).toEqual([V1, V2]);
    expect(await rows(fx.project.live.id)).toEqual([
      {
        visitor_id: V1,
        state: 'found',
        utm_source: 'newsletter',
        referrer_domain: 'x.com',
        external_id: 'ada',
      },
      {
        visitor_id: V2,
        state: 'unknown',
        utm_source: null,
        referrer_domain: null,
        external_id: 'bo',
      },
    ]);

    // A second run finds nothing new and asks nothing.
    const again = fakeDataFast({});
    expect(await run(again.fetch)).toMatchObject({ found: 0, asked: 0 });
    expect(again.asked).toEqual([]);

    const connection = await withProject(fx.project.live.id, (db) => dataFastConnection(db));
    expect(connection).toMatchObject({
      visitorsSeen: 2,
      visitorsFound: 1,
      visitorsPending: 0,
      lastErrorKind: null,
    });
    expect(connection?.keyHint).toBe('efgh');
  });

  it('stops at a refusal, says so in its own words, and carries on next time', async () => {
    await withProject(fx.project.live.id, (db) => connectDataFast(db, KEY, null, new Date()));
    await postBatch(
      [
        track('Signed Up', { userId: 'ada', properties: { datafastVisitorId: V1 } }),
        track('Signed Up', { userId: 'bo', properties: { datafastVisitorId: V2 } }),
      ],
      { key: fx.secretKey },
    );
    const limited = fakeDataFast({
      [V1]: { status: 429, body: { error: KEY } },
      [V2]: { status: 429 },
    });
    expect(await run(limited.fetch)).toMatchObject({ asked: 0, errorKind: 'rate' });

    const connection = await withProject(fx.project.live.id, (db) => dataFastConnection(db));
    expect(connection).toMatchObject({ visitorsPending: 2, lastErrorKind: 'rate' });
    expect(connection?.lastError).not.toContain(KEY);

    const recovered = fakeDataFast({ [V1]: found({ referrer: 'google.com' }) });
    expect(await run(recovered.fetch)).toMatchObject({ asked: 2, known: 1, errorKind: null });
    const after = await withProject(fx.project.live.id, (db) => dataFastConnection(db));
    expect(after).toMatchObject({ visitorsPending: 0, lastErrorKind: null });
  });

  it('asks about at most a set number of visitors per run, oldest first', async () => {
    await withProject(fx.project.live.id, (db) => connectDataFast(db, KEY, null, new Date()));
    const ids = Array.from(
      { length: DATAFAST_LOOKUPS_PER_RUN + 3 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    await postBatch(
      ids.map((id, i) =>
        track('Signed Up', { userId: `u${i}`, properties: { datafastVisitorId: id } }),
      ),
      { key: fx.secretKey },
    );
    const dataFast = fakeDataFast({});
    expect(await run(dataFast.fetch)).toMatchObject({
      found: ids.length,
      asked: DATAFAST_LOOKUPS_PER_RUN,
    });
    expect(await run(fakeDataFast({}).fetch)).toMatchObject({ found: 0, asked: 3 });
  });

  it('keeps no key after disconnecting, and erases a person with their visitor', async () => {
    await withProject(fx.project.live.id, (db) => connectDataFast(db, KEY, null, new Date()));
    await postBatch(
      [track('Signed Up', { userId: 'ada', properties: { datafastVisitorId: V1 } })],
      {
        key: fx.secretKey,
      },
    );
    await run(fakeDataFast({ [V1]: found({ utm_source: 'x' }) }).fetch);

    await deleteUser(fx.secretKey, 'ada');
    expect(await rows(fx.project.live.id)).toEqual([]);

    await withProject(fx.project.live.id, (db) => disconnectDataFast(db, null, new Date()));
    const admin = await adminClient();
    try {
      const { rows: sources } = await admin.query<{ secret: Buffer; revoked: boolean }>(
        `SELECT secret_ciphertext AS secret, revoked_at IS NOT NULL AS revoked
           FROM sources WHERE project_id = $1 AND kind = 'datafast'`,
        [fx.project.live.id],
      );
      expect(sources).toHaveLength(1);
      expect(sources[0]!.revoked).toBe(true);
      expect(sources[0]!.secret.equals(Buffer.from([0]))).toBe(true);
      const { rows: audit } = await admin.query<{ action: string; subject: string | null }>(
        `SELECT action, subject FROM audit_log WHERE project_id = $1 AND action LIKE 'datafast.%' ORDER BY created_at`,
        [fx.project.live.id],
      );
      expect(audit.map((a) => a.action)).toEqual(['datafast.connected', 'datafast.disconnected']);
      expect(audit.every((a) => !(a.subject ?? '').includes(KEY))).toBe(true);
    } finally {
      await admin.end();
    }
    expect(await run(fakeDataFast({}).fetch)).toMatchObject({ ran: false });
  });
});
