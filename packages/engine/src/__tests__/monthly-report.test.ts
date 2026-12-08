import { describe, expect, it } from 'vitest';
import { buildMoneyAudit } from '../audit/money.js';
import {
  buildMonthlyReport,
  LEDGER_CAVEAT,
  monthPeriod,
  previousMonthKey,
  renderMonthlyReport,
  type MonthlyReportFacts,
} from '../reports/monthly.js';

/**
 * The monthly client report (M19): the month is the client's own, the order is
 * effects first, and every line says what it is without claiming what it is not.
 */

describe('the month, where the client is', () => {
  it('starts and ends at local midnight, daylight saving included', () => {
    const berlin = monthPeriod('2026-10', 'Europe/Berlin');
    // October 2026 in Berlin: summer time on the 1st, winter time on 1 November.
    expect(berlin.from.toISOString()).toBe('2026-09-30T22:00:00.000Z');
    expect(berlin.to.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(berlin).toMatchObject({ key: '2026-10', label: 'October 2026', days: 31 });
  });

  it('works for zones far from UTC, both ways, and across the year', () => {
    expect(monthPeriod('2026-12', 'Pacific/Auckland').from.toISOString()).toBe(
      '2026-11-30T11:00:00.000Z',
    );
    expect(monthPeriod('2026-12', 'Pacific/Kiritimati').from.toISOString()).toBe(
      '2026-11-30T10:00:00.000Z',
    );
    expect(monthPeriod('2026-12', 'America/Los_Angeles').to.toISOString()).toBe(
      '2027-01-01T08:00:00.000Z',
    );
    expect(monthPeriod('2028-02', 'UTC').days).toBe(29);
  });

  it('names last month by the local calendar, not UTC', () => {
    // 1 December 01:00 in Auckland is still 30 November in UTC.
    expect(previousMonthKey(new Date('2026-11-30T12:00:00Z'), 'Pacific/Auckland')).toBe('2026-11');
    expect(previousMonthKey(new Date('2026-11-30T12:00:00Z'), 'UTC')).toBe('2026-10');
    expect(previousMonthKey(new Date('2027-01-05T12:00:00Z'), 'UTC')).toBe('2026-12');
    expect(() => monthPeriod('2026-13', 'UTC')).toThrow();
  });
});

function facts(overrides: Partial<MonthlyReportFacts> = {}): MonthlyReportFacts {
  const period = monthPeriod('2026-11', 'UTC');
  return {
    projectName: 'Client',
    period,
    simulated: false,
    paidIn: { payments: 0, totals: [] },
    audit: buildMoneyAudit(
      {
        now: period.to,
        listPrice: { amount: 1900, currency: 'usd' },
        failedRenewals: [],
        declinedFirstPayments: [],
        checkoutDrops: [],
        trialsEndedUnpaid: [],
        highIntentQuiet: [],
        cancellations: [],
        refunds: [],
        disputes: [],
      },
      period.days,
    ),
    recommendations: [],
    causesInHand: [],
    ledger: [],
    health: [],
    ...overrides,
  };
}

describe('buildMonthlyReport', () => {
  it('says a quiet month plainly, in the five parts, effects first', () => {
    const report = buildMonthlyReport(facts());
    expect(report.sections.map((s) => s.heading)).toEqual([
      'Money',
      'What we changed and what happened',
      'Money that arrived after we flagged it',
      'Next month’s focus',
      'Data health',
    ]);
    expect(report.sections.flatMap((s) => s.lines)).toEqual([
      'No payments arrived this month.',
      'Nothing lost or at risk was found this month.',
      'Nothing was changed this month.',
      'No payments arrived from people we had flagged.',
      'Nothing stands out as a pattern yet; we keep watching.',
      'No tracking problems found.',
    ]);
  });

  it('says "too early to tell" for a shipped change, with the day it can be judged', () => {
    const report = buildMonthlyReport(
      facts({
        recommendations: [
          {
            title: 'Ask before the trial ends',
            status: 'shipped',
            liveFrom: new Date('2026-11-10T00:00:00Z'),
            judgedFrom: new Date('2026-12-08T00:00:00Z'),
            says: null,
            formula: null,
          },
          {
            title: 'Second way to pay',
            status: 'measured',
            liveFrom: new Date('2026-10-01T00:00:00Z'),
            judgedFrom: null,
            says: 'It worked: 20.0% before and 70.0% after.',
            formula: 'before: 6 of 30; after: 21 of 30',
          },
        ],
      }),
    );
    expect(report.sections[1]?.lines).toEqual([
      'Ask before the trial ends: live from 2026-11-10. Too early to tell; it can be judged from 2026-12-08.',
      'Second way to pay: It worked: 20.0% before and 70.0% after. How: before: 6 of 30; after: 21 of 30.',
    ]);
  });

  it('labels the ledger as timing, sums it per currency, and never claims the money', () => {
    const report = buildMonthlyReport(
      facts({
        ledger: [
          { leakType: 'trial-ended-unpaid', amount: 1900, currency: 'usd' },
          { leakType: 'trial-ended-unpaid', amount: 1900, currency: 'usd' },
          { leakType: 'last-moment-drop', amount: 4900, currency: 'eur' },
        ],
      }),
    );
    expect(report.totals.afterFlag).toEqual([
      { amount: 4900, currency: 'eur' },
      { amount: 3800, currency: 'usd' },
    ]);
    const lines = report.sections[2]?.lines ?? [];
    expect(lines[0]).toBe('After "A trial ended with no payment": 2 people paid, $38.00.');
    expect(lines.at(-1)).toBe(LEDGER_CAVEAT);
    expect(lines.join(' ')).not.toMatch(/because of us|thanks to us|we recovered|we saved/i);
  });

  it('labels simulated data in the subject and at the top of the email', () => {
    const report = buildMonthlyReport(facts({ simulated: true }));
    expect(report.subject).toBe(
      'Simulated data — Client, November 2026: nothing paid in, nothing lost or at risk',
    );
    const { text, html } = renderMonthlyReport(report, {
      projectName: 'Client',
      operatorNote: null,
      shareUrl: null,
      shareExpires: null,
    });
    expect(text).toContain('SIMULATED DATA');
    expect(html).toContain('Simulated data: none of these people or payments are real.');
  });

  it('escapes everything it puts in HTML, the operator note included', () => {
    const report = buildMonthlyReport(facts({ projectName: '<b>Acme</b>' }));
    const { html } = renderMonthlyReport(report, {
      projectName: '<b>Acme</b>',
      operatorNote: '<script>alert(1)</script>\nSecond line',
      shareUrl: 'https://app.test/r/x/y"onmouseover="z',
      shareExpires: new Date('2027-03-01T00:00:00Z'),
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>Acme</b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('"onmouseover="');
  });
});
