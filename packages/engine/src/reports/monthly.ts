import { localDayKey, startOfLocalDay } from '../alerts/quiet-hours.js';
import { ALERT_TITLES } from '../alerts/payload.js';
import type { AuditLine, Money, MoneyAudit } from '../audit/money.js';
import type { LeakType } from '../leaks/types.js';
import { formatMoney } from '../money.js';

/**
 * The monthly client report (M19). Pure: facts in, report out.
 *
 * What a client of the done-for-you service reads each month to decide whether to
 * keep paying, so it leads with EFFECTS, in this order (docs/build-plan.md M19):
 *
 *   1. Money: paid in, lost, at risk, returned — by cause, in real amounts.
 *   2. What we changed and what happened, "too early to tell" included.
 *   3. Money that arrived after we flagged it — timing, never claimed as cause.
 *   4. Next month's focus.
 *   5. Data health.
 *
 * Aggregate by construction: counts, money and sentences, never a person. The built
 * report is stored as it is (monthly_reports.content), so it holds only strings.
 */

/** How long after a flag a payment still counts in the ledger. The audit's own window. */
export const LEDGER_WINDOW_DAYS = 30;

/** The words the ledger is labelled with. Pinned by a test: never "because of us". */
export const LEDGER_HEADING = 'Money that arrived after we flagged it';
export const LEDGER_CAVEAT =
  'This shows timing, not cause: these people paid after we flagged them. It does not prove the flag is why.';

export interface MonthPeriod {
  /** '2026-11'. */
  key: string;
  /** 'November 2026'. */
  label: string;
  /** Local midnight on the 1st, as an instant. */
  from: Date;
  /** Local midnight on the 1st of the next month. */
  to: Date;
  days: number;
}

function localMidnightOf(year: number, month: number, timeZone: string): Date {
  // month is 1–12 and may be 13 (January of the next year).
  const y = month > 12 ? year + 1 : year;
  const m = month > 12 ? 1 : month;
  const target = `${y}-${String(m).padStart(2, '0')}-01`;
  // Noon UTC is that local date for every zone from −12 to +11; for +12 to +14 it is
  // already the next day, and midnight UTC is the right one.
  let probe = new Date(Date.UTC(y, m - 1, 1, 12));
  if (localDayKey(probe, timeZone) !== target) probe = new Date(Date.UTC(y, m - 1, 1, 0));
  return startOfLocalDay(probe, timeZone);
}

/** The month a key names, in the client's time zone. */
export function monthPeriod(key: string, timeZone: string): MonthPeriod {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(key);
  if (!match) throw new Error(`Not a month: ${key}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const from = localMidnightOf(year, month, timeZone);
  const to = localMidnightOf(year, month + 1, timeZone);
  const label = new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 15)));
  return { key, label, from, to, days: new Date(Date.UTC(year, month, 0)).getUTCDate() };
}

/** The last full month before `now`, where the client is. */
export function previousMonthKey(now: Date, timeZone: string): string {
  const [year, month] = localDayKey(now, timeZone).split('-').map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

export interface MonthlyRecommendationFact {
  title: string;
  status: 'proposed' | 'approved' | 'shipped' | 'measured' | 'dropped';
  liveFrom: Date | null;
  /** When a shipped one can be judged, or null when it is measured by a funnel step. */
  judgedFrom: Date | null;
  says: string | null;
  formula: string | null;
}

/** One payment that arrived after a leak was flagged for the SAME person. */
export interface LedgerFact {
  leakType: LeakType;
  amount: number | null;
  currency: string | null;
}

export interface MonthlyReportFacts {
  projectName: string;
  period: MonthPeriod;
  simulated: boolean;
  paidIn: { payments: number; totals: Money[] };
  /** The money audit over exactly this month. */
  audit: MoneyAudit;
  recommendations: MonthlyRecommendationFact[];
  /** Causes that already have an open recommendation. */
  causesInHand: string[];
  ledger: LedgerFact[];
  /** Plain sentences: tracking problems, unlinked payments, readiness gaps. */
  health: string[];
}

export interface MonthlyReportSection {
  key: 'money' | 'changes' | 'ledger' | 'focus' | 'health';
  heading: string;
  lines: string[];
}

export interface MonthlyReport {
  subject: string;
  periodKey: string;
  periodLabel: string;
  simulated: boolean;
  sections: MonthlyReportSection[];
  totals: {
    paidIn: Money[];
    lost: Money[];
    atRisk: Money[];
    returned: Money[];
    afterFlag: Money[];
  };
}

function sum(items: readonly { amount: number | null; currency: string | null }[]): Money[] {
  const byCurrency = new Map<string, number>();
  for (const item of items) {
    if (item.amount === null || item.currency === null || !Number.isFinite(item.amount)) continue;
    const currency = item.currency.toLowerCase();
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + Math.round(item.amount));
  }
  return [...byCurrency.entries()]
    .map(([currency, amount]) => ({ amount, currency }))
    .sort((a, b) => b.amount - a.amount);
}

function addTotals(lines: readonly AuditLine[]): Money[] {
  return sum(lines.flatMap((line) => line.totals));
}

export function moneyWords(totals: readonly Money[]): string {
  return totals.length === 0
    ? 'nothing'
    : totals.map((t) => formatMoney(t.amount, t.currency)).join(' and ');
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const day = (date: Date) => date.toISOString().slice(0, 10);

export function buildMonthlyReport(facts: MonthlyReportFacts): MonthlyReport {
  const { audit } = facts;
  const lost = addTotals(audit.lines.filter((l) => l.kind === 'lost'));
  const atRisk = addTotals(audit.lines.filter((l) => l.kind === 'at-risk'));
  const returned = addTotals(audit.lines.filter((l) => l.kind === 'returned'));
  const afterFlag = sum(facts.ledger);

  // 1. Money.
  const money: string[] = [
    facts.paidIn.payments === 0
      ? 'No payments arrived this month.'
      : `Paid in: ${moneyWords(facts.paidIn.totals)} from ${facts.paidIn.payments} ${facts.paidIn.payments === 1 ? 'payment' : 'payments'}.`,
  ];
  if (audit.lines.length === 0) {
    money.push('Nothing lost or at risk was found this month.');
  } else {
    money.push(`Lost: ${moneyWords(lost)}. At risk: ${moneyWords(atRisk)}.`);
    if (returned.length > 0) money.push(`Returned to buyers: ${moneyWords(returned)}.`);
    for (const line of audit.lines) {
      const few = line.confidence === 'few' ? ' Few people: a signal, not yet a pattern.' : '';
      money.push(
        `${line.label}: ${people(line.people)}, ${moneyWords(line.totals)}. How: ${line.formula}.${few}`,
      );
    }
  }

  // 2. What we changed and what happened.
  const changes: string[] = [];
  for (const r of facts.recommendations) {
    if (r.status === 'measured') {
      changes.push(`${r.title}: ${r.says ?? 'measured.'}${r.formula ? ` How: ${r.formula}.` : ''}`);
    } else if (r.status === 'shipped') {
      changes.push(
        `${r.title}: live from ${r.liveFrom ? day(r.liveFrom) : 'this month'}. Too early to tell${
          r.judgedFrom ? `; it can be judged from ${day(r.judgedFrom)}` : ''
        }.`,
      );
    } else if (r.status === 'approved') {
      changes.push(`${r.title}: approved, waiting to go live.`);
    } else if (r.status === 'proposed') {
      changes.push(`${r.title}: waiting for your approval.`);
    }
  }
  if (changes.length === 0) changes.push('Nothing was changed this month.');

  // 3. The ledger: grouped by what was flagged, never called a result of ours.
  const ledger: string[] = [];
  if (facts.ledger.length === 0) {
    ledger.push('No payments arrived from people we had flagged.');
  } else {
    const byLeak = new Map<LeakType, LedgerFact[]>();
    for (const fact of facts.ledger) {
      byLeak.set(fact.leakType, [...(byLeak.get(fact.leakType) ?? []), fact]);
    }
    const groups = [...byLeak.entries()].sort((a, b) => b[1].length - a[1].length);
    for (const [leak, items] of groups) {
      ledger.push(
        `After "${ALERT_TITLES[leak]}": ${people(items.length)} paid, ${moneyWords(sum(items))}.`,
      );
    }
    ledger.push(
      `In all: ${moneyWords(afterFlag)} from ${people(facts.ledger.length)}, each paying within ${LEDGER_WINDOW_DAYS} days of being flagged.`,
    );
    ledger.push(LEDGER_CAVEAT);
  }

  // 4. Next month's focus.
  const focus: string[] = [];
  for (const key of audit.topCauses) {
    const line = audit.lines.find((l) => l.key === key);
    if (!line) continue;
    const inHand = facts.causesInHand.includes(key) ? ' A recommendation is already in hand.' : '';
    focus.push(`${line.label} (${moneyWords(line.totals)}).${inHand}`);
  }
  if (focus.length === 0) focus.push('Nothing stands out as a pattern yet; we keep watching.');

  // 5. Data health.
  const health = facts.health.length === 0 ? ['No tracking problems found.'] : [...facts.health];

  const sections: MonthlyReportSection[] = [
    { key: 'money', heading: 'Money', lines: money },
    { key: 'changes', heading: 'What we changed and what happened', lines: changes },
    { key: 'ledger', heading: LEDGER_HEADING, lines: ledger },
    { key: 'focus', heading: 'Next month’s focus', lines: focus },
    { key: 'health', heading: 'Data health', lines: health },
  ];

  const label = facts.simulated ? 'Simulated data — ' : '';
  return {
    // "Lost or at risk", not "lost": a subject saying "nothing lost" above a month with
    // thousands at risk would be the one line the client reads, and it would mislead.
    subject: `${label}${facts.projectName}, ${facts.period.label}: ${moneyWords(facts.paidIn.totals)} paid in, ${moneyWords(audit.atStake)} lost or at risk`,
    periodKey: facts.period.key,
    periodLabel: facts.period.label,
    simulated: facts.simulated,
    sections,
    totals: { paidIn: facts.paidIn.totals, lost, atRisk, returned, afterFlag },
  };
}

export interface RenderOptions {
  projectName: string;
  operatorNote: string | null;
  /** The read-only share link, when there is one. */
  shareUrl: string | null;
  shareExpires: Date | null;
}

/** Text and inline-styled HTML for the email (email clients strip <style>). */
export function renderMonthlyReport(
  report: MonthlyReport,
  options: RenderOptions,
): { text: string; html: string } {
  const text: string[] = [report.subject, ''];
  if (report.simulated) text.push('SIMULATED DATA: none of these people or payments are real.', '');
  if (options.operatorNote) text.push(options.operatorNote, '');
  for (const section of report.sections) {
    text.push(section.heading.toUpperCase(), ...section.lines.map((l) => `- ${l}`), '');
  }
  if (options.shareUrl) {
    text.push(
      `A read-only copy you can forward: ${options.shareUrl}` +
        (options.shareExpires ? ` (works until ${day(options.shareExpires)})` : ''),
    );
  }

  const p = (
    value: string,
    style = 'margin:0 0 6px;font-size:15px;line-height:1.5;color:#1f2430',
  ) => `<p style="${style}">${escapeHtml(value)}</p>`;
  const body = report.sections
    .map(
      (section) =>
        `<tr><td style="padding:14px 0;border-bottom:1px solid #eceef2">` +
        p(
          section.heading,
          'margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b7280',
        ) +
        section.lines.map((line) => p(line)).join('') +
        `</td></tr>`,
    )
    .join('');
  const banner = report.simulated
    ? `<tr><td>${p('Simulated data: none of these people or payments are real.', 'margin:8px 0;padding:8px 10px;background:#fff4d6;border-radius:6px;font-size:14px;color:#6b4b00')}</td></tr>`
    : '';
  const note = options.operatorNote
    ? `<tr><td style="padding:10px 0">${options.operatorNote
        .split(/\n+/)
        .map((line) => p(line))
        .join('')}</td></tr>`
    : '';
  const share = options.shareUrl
    ? `<tr><td style="padding-top:16px;font-size:13px;color:#6b7280"><a href="${escapeHtml(options.shareUrl)}" style="color:#2f5fd9">A read-only copy you can forward</a>${
        options.shareExpires ? ` (works until ${escapeHtml(day(options.shareExpires))})` : ''
      }</td></tr>`
    : '';
  const html =
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(report.subject)}</title></head>` +
    `<body style="margin:0;padding:24px 12px;background:#f6f7f9;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:10px;padding:20px 22px">` +
    `<tr><td>${p(report.subject, 'margin:0;font-size:18px;font-weight:600;color:#1f2430')}${p(options.projectName, 'margin:4px 0 0;font-size:13px;color:#6b7280')}</td></tr>` +
    banner +
    note +
    body +
    share +
    `</table></body></html>`;
  return { text: text.join('\n'), html };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
