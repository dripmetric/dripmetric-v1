import { describe, expect, it } from 'vitest';
import { CATALOG_EVENTS_BY_NAME } from '@dripmetric/catalog';
import {
  AUDIT_PATTERN_MIN_PEOPLE,
  buildMoneyAudit,
  type MoneyAuditFacts,
  type PaymentFact,
} from '../audit/money.js';
import { generateBuilderKit, SECRET_KEY_ENV } from '../snippets/builder.js';

/**
 * The money audit (M16). The rules the page promises, each as a fixture:
 * real money before list price, never a converted currency, the formula beside every
 * figure, and "few" said out loud.
 */

const NOW = new Date('2026-12-06T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

function empty(overrides: Partial<MoneyAuditFacts> = {}): MoneyAuditFacts {
  return {
    now: NOW,
    listPrice: { amount: 4900, currency: 'usd' },
    failedRenewals: [],
    declinedFirstPayments: [],
    checkoutDrops: [],
    trialsEndedUnpaid: [],
    highIntentQuiet: [],
    cancellations: [],
    refunds: [],
    disputes: [],
    ...overrides,
  };
}

const person = (
  n: number,
  days: number,
  amount: number | null = null,
  currency: string | null = null,
): PaymentFact => ({
  personKey: `u:${n}`,
  at: daysAgo(days),
  amount,
  currency,
});

describe('buildMoneyAudit', () => {
  it('values a line at the amounts actually charged, and says so in the formula', () => {
    const audit = buildMoneyAudit(
      empty({
        failedRenewals: [1, 2, 3, 4, 5].map((n) => ({
          ...person(n, 3, 2900, 'usd'),
          recovered: false,
          declineCode: n <= 3 ? 'insufficient_funds' : 'expired_card',
        })),
      }),
      30,
    );
    const line = audit.lines[0]!;
    expect(line).toMatchObject({
      key: 'failed-renewals',
      people: 5,
      totals: [{ amount: 14500, currency: 'usd' }],
      basis: 'payments',
      confidence: 'pattern',
    });
    expect(line.formula).toBe('5 payments at the amount due = $145.00');
    expect(line.topReasons).toEqual([
      { reason: 'insufficient_funds', people: 3 },
      { reason: 'expired_card', people: 2 },
    ]);
  });

  it('falls back to the list price only when there is no amount, and names it', () => {
    const audit = buildMoneyAudit(empty({ trialsEndedUnpaid: [person(1, 2), person(2, 4)] }), 30);
    expect(audit.lines[0]).toMatchObject({
      key: 'trials-ended-unpaid',
      // No usage signal on these facts: nothing told apart, so the plain label.
      label: 'Trials that ended without a payment',
      totals: [{ amount: 9800, currency: 'usd' }],
      basis: 'list price',
      formula: '2 × your list price of $49.00 = $98.00',
    });
  });

  it('counts as money only the trials where the product was used (real-world check)', () => {
    const audit = buildMoneyAudit(
      empty({
        trialsEndedUnpaid: [
          { ...person(1, 2), used: true },
          { ...person(2, 3), used: true },
          ...[3, 4, 5, 6, 7, 8, 9].map((n) => ({ ...person(n, 4), used: false })),
        ],
      }),
      30,
    );
    expect(audit.lines[0]).toMatchObject({
      key: 'trials-ended-unpaid',
      label: 'People who used their trial and did not pay',
      people: 2,
      totals: [{ amount: 9800, currency: 'usd' }],
      formula:
        '2 × your list price of $49.00 = $98.00; 7 more trials ended without the product being used, not counted as money',
    });
    expect(audit.atStake).toEqual([{ amount: 9800, currency: 'usd' }]);

    // Nobody used it: an activation problem, not money at risk — no money line.
    const unused = buildMoneyAudit(
      empty({ trialsEndedUnpaid: [{ ...person(1, 2), used: false }] }),
      30,
    );
    expect(unused.lines).toEqual([]);
  });

  it('never converts currencies: each keeps its own total', () => {
    const audit = buildMoneyAudit(
      empty({
        declinedFirstPayments: [
          { ...person(1, 1, 2900, 'eur'), laterPaid: false, declineCode: null },
          { ...person(2, 1, 4900, 'USD'), laterPaid: false, declineCode: null },
        ],
      }),
      30,
    );
    expect(audit.lines[0]?.totals).toEqual([
      { amount: 4900, currency: 'usd' },
      { amount: 2900, currency: 'eur' },
    ]);
    expect(audit.atStake).toEqual(audit.lines[0]?.totals);
  });

  it('does not count what recovered, what later paid, or what is outside the window', () => {
    const audit = buildMoneyAudit(
      empty({
        failedRenewals: [
          { ...person(1, 3, 2900, 'usd'), recovered: true, declineCode: null },
          { ...person(2, 45, 2900, 'usd'), recovered: false, declineCode: null },
        ],
        declinedFirstPayments: [
          { ...person(3, 2, 2900, 'usd'), laterPaid: true, declineCode: null },
        ],
      }),
      30,
    );
    expect(audit.lines).toEqual([]);
    expect(
      buildMoneyAudit(
        empty({
          failedRenewals: [{ ...person(2, 45, 2900, 'usd'), recovered: false, declineCode: null }],
        }),
        90,
      ).lines,
    ).toHaveLength(1);
  });

  it(`calls fewer than ${AUDIT_PATTERN_MIN_PEOPLE} people "few", and leaves them out of the top causes`, () => {
    const audit = buildMoneyAudit(
      empty({
        checkoutDrops: [person(1, 1), person(2, 1)],
        trialsEndedUnpaid: [1, 2, 3, 4, 5, 6].map((n) => person(n, 2)),
      }),
      30,
    );
    expect(audit.lines.find((l) => l.key === 'checkout-drops')?.confidence).toBe('few');
    expect(audit.topCauses).toEqual(['trials-ended-unpaid']);
  });

  it('keeps refunds and disputes apart from money at stake', () => {
    const audit = buildMoneyAudit(
      empty({
        refunds: [person(1, 1, 1500, 'usd')],
        cancellations: [{ ...person(2, 1, 4900, 'usd'), reason: null }],
      }),
      30,
    );
    expect(audit.atStake).toEqual([{ amount: 4900, currency: 'usd' }]);
    expect(audit.lines.find((l) => l.key === 'refunds')?.kind).toBe('returned');
  });
});

describe('generateBuilderKit', () => {
  const input = {
    host: 'https://app.dripmetric.com',
    publishableKey: 'pk_live_example',
    steps: [
      { label: 'Connect a bank', eventName: 'Integration Connected', position: 2 },
      { label: 'Sign up', eventName: 'Signed Up', position: 1 },
    ],
    stripeConnected: true,
  };

  it('names the founder’s own steps with real catalog events, in order', () => {
    const { prompt } = generateBuilderKit(input);
    expect(prompt.indexOf('"Sign up"')).toBeLessThan(prompt.indexOf('"Connect a bank"'));
    for (const name of ['Signed Up', 'Integration Connected', 'Checkout Started']) {
      expect(CATALOG_EVENTS_BY_NAME.has(name)).toBe(true);
      expect(prompt).toContain(`"${name}"`);
    }
  });

  it('asks for the two Checkout lines that tie a Stripe payment to a person', () => {
    const { prompt, checkoutCode } = generateBuilderKit(input);
    expect(checkoutCode).toContain('client_reference_id: user.id');
    expect(checkoutCode).toContain('subscription_data: { metadata: { userId: user.id } }');
    expect(prompt).toContain(checkoutCode);
  });

  it('keeps the secret key in an environment variable, never a literal', () => {
    const { prompt } = generateBuilderKit(input);
    expect(prompt).toContain(SECRET_KEY_ENV);
    expect(prompt).not.toMatch(/sk_(live|test)_/);
  });

  it('tells the app not to send payment events when Stripe is connected, and how when it is not', () => {
    expect(generateBuilderKit(input).prompt).toMatch(/Do NOT send payment events/);
    expect(generateBuilderKit({ ...input, stripeConnected: false }).prompt).toMatch(
      /send "Subscription Started"/,
    );
  });
});

describe('the words in a formula', () => {
  it('never calls an abandoned checkout "charged" — it says what the amount is', () => {
    const audit = buildMoneyAudit(
      empty({
        checkoutDrops: [person(1, 1, 2900, 'usd'), person(2, 1, 2900, 'usd'), person(3, 1)],
      }),
      30,
    );
    const formula = audit.lines[0]?.formula ?? '';
    expect(formula).toBe(
      '2 checkouts at the amount in them + 1 × your list price of $49.00 = $107.00',
    );
    expect(formula).not.toMatch(/charged/);
  });
});
