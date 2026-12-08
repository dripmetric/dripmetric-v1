import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acceptPendingInvites,
  connectStripe,
  createInvite,
  createProject,
  logOperatorTime,
  MANAGED_HOURS_CAP_MINUTES,
  withProject,
} from '@dripmetric/db';
import { createStripeHttp } from '../stripe/client.js';
import { fakeStripe } from '../stripe/fake.js';
import { runStripeSync } from '../stripe/sync.js';
import { loadPortfolio } from '../portfolio.js';
import { adminClient, ensureMigrated, resetData } from './helpers.js';

/**
 * The portfolio (M17): one operator, their clients, and nobody else's.
 */

const NOW = new Date('2026-12-06T12:00:00Z');
const ago = (days: number) => Math.floor(NOW.getTime() / 1000) - days * 86_400;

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

beforeAll(ensureMigrated);
beforeEach(resetData);

describe('loadPortfolio', () => {
  it('lists only the operator’s clients, with money at stake and time against the cap', async () => {
    const operator = await founder('operator@dripmetric.test');
    const owner = await founder('owner@client.test');
    const stranger = await founder('someone@else.test');

    const client = await createProject({ name: 'Client Co', ownerUserId: operator });
    await withProject(client.live.id, (db) =>
      createInvite(db, operator, 'owner@client.test', 'owner', NOW),
    );
    await acceptPendingInvites(owner, 'owner@client.test', NOW);
    await createProject({ name: 'Not Mine', ownerUserId: stranger });

    // Seven declined first payments in Stripe: money at stake, and a pattern.
    const stripe = fakeStripe('rk_test_portfolio');
    for (let n = 1; n <= 7; n++) {
      stripe.addEvent(
        'payment_intent.payment_failed',
        {
          id: `pi_${n}`,
          customer: `cus_${n}`,
          amount: 1900,
          currency: 'usd',
          last_payment_error: { decline_code: 'insufficient_funds' },
        },
        ago(n),
      );
    }
    await withProject(client.live.id, (db) =>
      connectStripe(db, 'rk_test_portfolio', operator, NOW),
    );
    await runStripeSync(client.live.id, NOW, {
      http: (key) => createStripeHttp({ apiKey: key, fetch: stripe.fetch, sleep: async () => {} }),
      sleep: async () => {},
    });
    await withProject(client.live.id, (db) =>
      logOperatorTime(
        db,
        operator,
        NOW,
        MANAGED_HOURS_CAP_MINUTES + 15,
        'Audit, setup and the call',
      ),
    );

    const rows = await loadPortfolio(operator, NOW);
    expect(rows.map((r) => r.name)).toEqual(['Client Co']);
    expect(rows[0]).toMatchObject({
      role: 'member',
      atStake: [{ amount: 13300, currency: 'usd' }],
      topCause: 'declined-first-payments',
      stripe: 'connected',
      minutesThisMonth: MANAGED_HOURS_CAP_MINUTES + 15,
      overCap: true,
      ready: false,
    });

    expect((await loadPortfolio(owner, NOW)).map((r) => [r.name, r.role])).toEqual([
      ['Client Co', 'owner'],
    ]);
    expect((await loadPortfolio(stranger, NOW)).map((r) => r.name)).toEqual(['Not Mine']);
  });
});
