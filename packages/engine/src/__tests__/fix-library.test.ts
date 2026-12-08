import { describe, expect, it } from 'vitest';
import { buildMoneyAudit, type MoneyAuditFacts } from '../audit/money.js';
import { FIX_LIBRARY } from '../recommendations/library.js';

/**
 * The fix library (M18): a starting point for every cause the audit can find, and
 * never a promise the product does not keep.
 */

const NOW = new Date('2026-12-06T12:00:00Z');
const fact = {
  personKey: 'u:1',
  at: new Date(NOW.getTime() - 86_400_000),
  amount: 100,
  currency: 'usd',
};

/** An audit with one fact of every kind, so every line key the audit can produce appears. */
function everyLine(): string[] {
  const facts: MoneyAuditFacts = {
    now: NOW,
    listPrice: { amount: 100, currency: 'usd' },
    failedRenewals: [{ ...fact, recovered: false, declineCode: null }],
    declinedFirstPayments: [{ ...fact, laterPaid: false, declineCode: null }],
    checkoutDrops: [fact],
    trialsEndedUnpaid: [fact],
    highIntentQuiet: [fact],
    cancellations: [{ ...fact, reason: null }],
    refunds: [fact],
    disputes: [fact],
  };
  return buildMoneyAudit(facts, 30).lines.map((line) => line.key);
}

describe('FIX_LIBRARY', () => {
  it('has a template for every cause the money audit can report', () => {
    expect(Object.keys(FIX_LIBRARY).sort()).toEqual(everyLine().sort());
  });

  it('says what to change, how it is measured, and when it can be judged', () => {
    for (const [cause, template] of Object.entries(FIX_LIBRARY)) {
      expect(template.title.length, cause).toBeGreaterThan(10);
      expect(template.whatToChange.length, cause).toBeGreaterThan(80);
      expect(template.howMeasured, cause).toMatch(/before and after|against those not/);
      expect(template.signalDays, cause).toBeGreaterThanOrEqual(14);
    }
  });

  it('never has Dripmetric message the founder’s users: people are the founder’s to contact', () => {
    expect(FIX_LIBRARY['high-intent-quiet'].deliverable).toBe('founder-contact');
    expect(FIX_LIBRARY['high-intent-quiet'].whatToChange).toMatch(
      /Dripmetric never messages your users/,
    );
    for (const template of Object.values(FIX_LIBRARY)) {
      expect(template.whatToChange).not.toMatch(/\bwe (will )?(email|message|contact|send)\b/i);
      expect(template.whatToChange).not.toMatch(
        /Dripmetric (will )?(emails|messages|contacts|sends)/i,
      );
    }
  });
});
