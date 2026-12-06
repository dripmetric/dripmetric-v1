/**
 * The money audit (M16): where a founder lost money in a window, by cause, with the
 * formula beside every figure (settled decision 14). Pure: facts in, lines out, no
 * clock and no I/O (CLAUDE.md rule 9).
 *
 * Three rules shape every line:
 *
 *  - **Real money first.** When Stripe (or the founder's own billing events) carries
 *    an amount, that amount is used and the line says so. Only when there is no
 *    amount does a line fall back to the founder's list price × a count — and then
 *    the formula says "list price", so the two can never be confused.
 *  - **No currency conversion.** Money is minor units plus a currency code (a hard
 *    invariant). A line holds one total per currency; an audit with euros and dollars
 *    shows both, never a converted sum.
 *  - **Few is not a pattern.** A line with fewer people than
 *    `AUDIT_PATTERN_MIN_PEOPLE` is marked `few`, and the page says so, so a founder is
 *    not told to rebuild their checkout because of two declined cards.
 */

import { formatMoney } from '../money.js';

/** Below this many people a line is reported but not called a pattern. */
export const AUDIT_PATTERN_MIN_PEOPLE = 5;

/** The windows the audit reports, in days: the last month and the last quarter. */
export const AUDIT_WINDOWS_DAYS = [30, 90] as const;

export interface Money {
  amount: number;
  currency: string;
}

export interface ListPrice {
  amount: number | null;
  currency: string;
}

/** One person's billing fact, already joined to a stable key (never an identity). */
export interface PaymentFact {
  personKey: string;
  at: Date;
  amount: number | null;
  currency: string | null;
}

/**
 * A trial that ended unpaid, and whether the person used the product before it ended
 * (Activated or the Core Action). Absent when the project sends neither, so nothing
 * can be told apart and every trial is counted as before.
 */
export interface TrialFact extends PaymentFact {
  used?: boolean;
}

export interface FailedRenewalFact extends PaymentFact {
  recovered: boolean;
  declineCode: string | null;
}

export interface DeclinedFirstPaymentFact extends PaymentFact {
  laterPaid: boolean;
  declineCode: string | null;
}

export interface CancellationFact extends PaymentFact {
  reason: string | null;
}

export interface MoneyAuditFacts {
  now: Date;
  listPrice: ListPrice;
  failedRenewals: FailedRenewalFact[];
  declinedFirstPayments: DeclinedFirstPaymentFact[];
  /** "Started checkout, no payment within 2 hours" leaks, with Checkout Started's amount. */
  checkoutDrops: PaymentFact[];
  /** "Trial ended, never paid" leaks. Valued at the list price: there is no invoice. */
  trialsEndedUnpaid: TrialFact[];
  /** "Showed buying intent, then went quiet, never paid" leaks. */
  highIntentQuiet: PaymentFact[];
  cancellations: CancellationFact[];
  refunds: PaymentFact[];
  disputes: PaymentFact[];
}

export type AuditLineKey =
  | 'failed-renewals'
  | 'declined-first-payments'
  | 'checkout-drops'
  | 'trials-ended-unpaid'
  | 'high-intent-quiet'
  | 'cancellations'
  | 'refunds'
  | 'disputes';

export interface AuditLine {
  key: AuditLineKey;
  /** Plain words for the founder (CLAUDE.md rule 7). */
  label: string;
  /** What kind of money this is, so lost revenue and returned money are not added up. */
  kind: 'lost' | 'at-risk' | 'returned';
  people: number;
  /** One total per currency, largest first. Never converted. */
  totals: Money[];
  /** How the totals were computed, in words a founder can check by hand. */
  formula: string;
  /** Where the amounts came from. */
  basis: 'payments' | 'list price' | 'mixed';
  confidence: 'pattern' | 'few';
  /** The most common decline reasons, for payment lines. */
  topReasons: { reason: string; people: number }[];
}

export interface MoneyAudit {
  windowDays: number;
  from: Date;
  to: Date;
  /** Lines with something in them, largest first (by their largest currency total). */
  lines: AuditLine[];
  /** The three biggest lines that are a pattern: what the sales call is about. */
  topCauses: AuditLineKey[];
  /** Lost plus at-risk money, per currency. Returned money is reported apart. */
  atStake: Money[];
}

const LABELS: Record<AuditLineKey, { label: string; kind: AuditLine['kind'] }> = {
  'failed-renewals': { label: 'Renewals that failed and were not recovered', kind: 'lost' },
  'declined-first-payments': {
    label: 'People whose first payment was declined and who never paid',
    kind: 'lost',
  },
  'checkout-drops': { label: 'People who started checkout and did not pay', kind: 'at-risk' },
  'trials-ended-unpaid': {
    label: 'People who used their trial and did not pay',
    kind: 'at-risk',
  },
  'high-intent-quiet': {
    label: 'People who showed buying intent, went quiet and never paid',
    kind: 'at-risk',
  },
  cancellations: { label: 'Paying customers who cancelled', kind: 'lost' },
  refunds: { label: 'Money refunded', kind: 'returned' },
  disputes: { label: 'Money disputed by the bank', kind: 'returned' },
};

/**
 * What a fact's own amount IS, for the formula. A checkout that was abandoned was
 * never charged, so calling its amount "charged" would be a small lie on the one line
 * a founder checks by hand. Found by rendering the page (M16).
 */
const AMOUNT_PHRASE: Record<AuditLineKey, [one: string, many: string]> = {
  'failed-renewals': ['payment at the amount due', 'payments at the amount due'],
  'declined-first-payments': [
    'payment at the amount attempted',
    'payments at the amount attempted',
  ],
  'checkout-drops': ['checkout at the amount in it', 'checkouts at the amount in them'],
  'trials-ended-unpaid': ['trial at its amount', 'trials at their amount'],
  'high-intent-quiet': ['person at a known amount', 'people at a known amount'],
  cancellations: ['customer at their last payment', 'customers at their last payment'],
  refunds: ['refund at the amount refunded', 'refunds at the amount refunded'],
  disputes: ['dispute at the amount disputed', 'disputes at the amount disputed'],
};

function format(money: Money): string {
  return formatMoney(money.amount, money.currency);
}

function inWindow(at: Date, from: Date, to: Date): boolean {
  return at.getTime() >= from.getTime() && at.getTime() <= to.getTime();
}

/**
 * One line from its facts. `valueOf` returns the fact's own amount, or null when it
 * has none; then the list price stands in and the formula says so.
 */
function line(
  key: AuditLineKey,
  facts: readonly (PaymentFact & { declineCode?: string | null })[],
  listPrice: ListPrice,
): AuditLine | null {
  if (facts.length === 0) return null;
  const totals = new Map<string, number>();
  const terms: string[] = [];
  let fromPayments = 0;
  let fromList = 0;

  for (const fact of facts) {
    if (fact.amount !== null && fact.currency !== null) {
      fromPayments++;
      const currency = fact.currency.toLowerCase();
      totals.set(currency, (totals.get(currency) ?? 0) + fact.amount);
    } else if (listPrice.amount !== null) {
      fromList++;
      const currency = listPrice.currency.toLowerCase();
      totals.set(currency, (totals.get(currency) ?? 0) + listPrice.amount);
    }
  }

  const sorted = [...totals.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => b.amount - a.amount);

  if (fromPayments > 0) {
    const [one, many] = AMOUNT_PHRASE[key];
    terms.push(`${fromPayments} ${fromPayments === 1 ? one : many}`);
  }
  if (fromList > 0 && listPrice.amount !== null) {
    terms.push(
      `${fromList} × your list price of ${format({ amount: listPrice.amount, currency: listPrice.currency })}`,
    );
  }
  const unvalued = facts.length - fromPayments - fromList;
  if (unvalued > 0) terms.push(`${unvalued} with no amount and no list price set, not counted`);

  const formula =
    sorted.length === 0
      ? terms.join('; ')
      : `${terms.join(' + ')} = ${sorted.map(format).join(' and ')}`;

  const reasons = new Map<string, number>();
  for (const fact of facts) {
    if (fact.declineCode) reasons.set(fact.declineCode, (reasons.get(fact.declineCode) ?? 0) + 1);
  }

  const people = new Set(facts.map((fact) => fact.personKey)).size;
  return {
    key,
    label: LABELS[key].label,
    kind: LABELS[key].kind,
    people,
    totals: sorted,
    formula,
    basis:
      fromPayments > 0 && fromList > 0 ? 'mixed' : fromPayments > 0 ? 'payments' : 'list price',
    confidence: people >= AUDIT_PATTERN_MIN_PEOPLE ? 'pattern' : 'few',
    topReasons: [...reasons.entries()]
      .map(([reason, count]) => ({ reason, people: count }))
      .sort((a, b) => b.people - a.people)
      .slice(0, 3),
  };
}

/**
 * Unpaid trials, counting as money only the ones where the person used the product.
 *
 * Found in the real-world check (docs/real-world-check.md): most trials end unpaid —
 * published figures put opt-in trial-to-paid at roughly 5–25% — and most of those
 * people never used the product. Valuing every one at the list price would put a
 * typical $10k-a-month client's "money at risk" near half their revenue, a number a
 * founder rightly would not believe. A trial nobody used is an activation problem,
 * not revenue at risk: it is counted, in the formula, and not added as money.
 */
function trialsLine(facts: readonly TrialFact[], listPrice: ListPrice): AuditLine | null {
  const unused = facts.filter((fact) => fact.used === false).length;
  const built = line(
    'trials-ended-unpaid',
    facts.filter((fact) => fact.used !== false),
    listPrice,
  );
  if (built === null) return null;
  // Without a usage signal nothing was told apart, so the line cannot claim the
  // product was used: it keeps the plain label.
  if (facts.some((fact) => fact.used === undefined)) {
    return { ...built, label: TRIALS_UNSPLIT_LABEL };
  }
  if (unused === 0) return built;
  return {
    ...built,
    formula: `${built.formula}; ${unused} more ${unused === 1 ? 'trial' : 'trials'} ended without the product being used, not counted as money`,
  };
}

/** The trials line's label when the project sends no Activated or Core Action event. */
const TRIALS_UNSPLIT_LABEL = 'Trials that ended without a payment';

export function buildMoneyAudit(facts: MoneyAuditFacts, windowDays: number): MoneyAudit {
  const to = facts.now;
  const from = new Date(to.getTime() - windowDays * 86_400_000);
  const within = <T extends PaymentFact>(items: readonly T[]) =>
    items.filter((item) => inWindow(item.at, from, to));

  const candidates: (AuditLine | null)[] = [
    line(
      'failed-renewals',
      within(facts.failedRenewals).filter((f) => !f.recovered),
      facts.listPrice,
    ),
    line(
      'declined-first-payments',
      within(facts.declinedFirstPayments).filter((f) => !f.laterPaid),
      facts.listPrice,
    ),
    line('checkout-drops', within(facts.checkoutDrops), facts.listPrice),
    trialsLine(within(facts.trialsEndedUnpaid), facts.listPrice),
    line('high-intent-quiet', within(facts.highIntentQuiet), facts.listPrice),
    line('cancellations', within(facts.cancellations), facts.listPrice),
    line('refunds', within(facts.refunds), facts.listPrice),
    line('disputes', within(facts.disputes), facts.listPrice),
  ];

  const largest = (l: AuditLine) => l.totals[0]?.amount ?? 0;
  const lines = candidates
    .filter((l): l is AuditLine => l !== null)
    .sort((a, b) => largest(b) - largest(a) || b.people - a.people);

  const atStake = new Map<string, number>();
  for (const l of lines) {
    if (l.kind === 'returned') continue;
    for (const total of l.totals) {
      atStake.set(total.currency, (atStake.get(total.currency) ?? 0) + total.amount);
    }
  }

  return {
    windowDays,
    from,
    to,
    lines,
    topCauses: lines
      .filter((l) => l.kind !== 'returned' && l.confidence === 'pattern')
      .slice(0, 3)
      .map((l) => l.key),
    atStake: [...atStake.entries()]
      .map(([currency, amount]) => ({ currency, amount }))
      .sort((a, b) => b.amount - a.amount),
  };
}
