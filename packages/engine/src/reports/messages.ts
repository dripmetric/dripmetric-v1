import { formatMoney, plural } from '../money.js';

/**
 * The two messages (M24): a daily one only when something new needs the founder, and
 * a weekly one every Monday. Both are built from the journey engine's ranked moments
 * and link into the map, so the order a founder reads is the product's own order:
 * message first, then the map, then the person.
 *
 * Pure: the job hands in the moments, the summary and what was last sent; this decides
 * what to say. Nothing here reads a clock (CLAUDE.md rule 9).
 */

/** Starter's monthly price in USD cents, for the payback line. Matches the seeded plan. */
export const STARTER_PRICE_MINOR = 2_499;

/** The daily message is about what needs the founder today or this week, not later. */
export const DAILY_MIN_URGENCY = 2;

/** The weekly message lists this many moments, then a count. */
export const WEEKLY_MOMENTS_SHOWN = 5;

export interface MessageMoney {
  currency: string;
  minor: number;
  basis: 'real' | 'estimate';
}

export interface MessageMoment {
  key: string;
  nodeKey: string | null;
  /** When the newest part of it began: how "new since the last message" is decided. */
  latest: Date | null;
  urgency: 1 | 2 | 3;
  certainty: 'sure' | 'likely';
  headline: string;
  money: readonly MessageMoney[];
}

export interface MessageSummary {
  windowDays: number;
  paying: number;
  payingMoney: readonly MessageMoney[];
  atRiskMoney: readonly MessageMoney[];
  lostMoney: readonly MessageMoney[];
}

export interface MessageStep {
  label: string;
  health: 'good' | 'bad' | 'unknown';
  severity: number;
  reason: string;
}

export interface Message {
  subject: string;
  text: string;
  html: string;
  /** The moments this message told the founder about, kept to decide "new" tomorrow. */
  momentKeys: string[];
}

const URGENCY_WORDS: Record<MessageMoment['urgency'], string> = {
  3: 'Today',
  2: 'This week',
  1: 'When you can',
};

export function moneyText(list: readonly MessageMoney[]): string | null {
  if (list.length === 0) return null;
  return list
    .map((m) =>
      m.basis === 'estimate'
        ? `~${formatMoney(Number(m.minor), m.currency)} (estimate)`
        : formatMoney(Number(m.minor), m.currency),
    )
    .join(' + ');
}

function placeUrl(mapUrl: string | null, nodeKey: string | null): string | null {
  if (mapUrl === null) return null;
  return nodeKey === null ? mapUrl : `${mapUrl}?at=${encodeURIComponent(nodeKey)}#place`;
}

interface Line {
  text: string;
  href?: string | null;
}

interface Section {
  heading: string;
  lines: Line[];
}

function momentLine(m: MessageMoment, mapUrl: string | null, prefix = ''): Line {
  const money = moneyText(m.money);
  return {
    text: `${prefix}[${URGENCY_WORDS[m.urgency]}, ${m.certainty}] ${m.headline}${money === null ? '' : ` ${money}.`}`,
    href: placeUrl(mapUrl, m.nodeKey),
  };
}

/** The founder's own subject, one line, without the closing full stop. */
function subjectFrom(projectName: string, headline: string): string {
  const line = headline.replace(/\.$/, '');
  return `${projectName}: ${line.length > 110 ? `${line.slice(0, 109)}…` : line}`;
}

// --- Daily -------------------------------------------------------------------

export interface DailyInput {
  projectName: string;
  dayLabel: string;
  /** Ranked, most important first, as the engine wrote them. */
  moments: readonly MessageMoment[];
  /** The last daily message that went out, and what it was about. */
  lastSent: { at: Date; keys: readonly string[] } | null;
  /** `/projects/<id>/journey` on the app, or null where there is no app URL. */
  mapUrl: string | null;
  unsubscribeUrl: string | null;
}

/**
 * Today's message, or null when nothing new needs the founder.
 *
 * New means a moment the last message did not mention, or one that has grown since
 * (a second card failing makes `card-failed` new again). Only today and this week
 * count: "when you can" waits for Monday.
 */
export function dailyMessage(input: DailyInput): Message | null {
  const urgent = input.moments.filter((m) => m.urgency >= DAILY_MIN_URGENCY);
  const told = new Set(input.lastSent?.keys ?? []);
  const isNew = (m: MessageMoment) =>
    input.lastSent === null ||
    !told.has(m.key) ||
    (m.latest !== null && m.latest.getTime() > input.lastSent.at.getTime());
  const fresh = urgent.filter(isNew);
  if (fresh.length === 0) return null;
  const still = urgent.filter((m) => !isNew(m));

  const sections: Section[] = [
    {
      heading: fresh.length === 1 ? 'New since yesterday' : `${fresh.length} new since yesterday`,
      lines: fresh.map((m) => momentLine(m, input.mapUrl)),
    },
  ];
  if (still.length > 0) {
    sections.push({
      heading: 'Still open',
      lines: still.map((m) => momentLine(m, input.mapUrl)),
    });
  }
  const subject = subjectFrom(input.projectName, fresh[0]!.headline);
  return render({
    subject,
    projectName: input.projectName,
    intro: `${input.dayLabel}. Only what needs you; everything else waits for Monday.`,
    sections,
    mapUrl: input.mapUrl,
    unsubscribeUrl: input.unsubscribeUrl,
    momentKeys: urgent.map((m) => m.key),
  });
}

// --- Weekly ------------------------------------------------------------------

export interface WeeklyInput {
  projectName: string;
  weekLabel: string;
  summary: MessageSummary | null;
  moments: readonly MessageMoment[];
  /** The founder's steps and Paid, in order. */
  steps: readonly MessageStep[];
  /** The latest change the founder marked, and what happened. */
  change: { note: string; says: string } | null;
  /** From `paybackLine`, or null. */
  payback: string | null;
  mapUrl: string | null;
  unsubscribeUrl: string | null;
}

/** Monday's message. Always sent once there is a map: it is the week in one place. */
export function weeklyMessage(input: WeeklyInput): Message {
  const sections: Section[] = [];

  const s = input.summary;
  if (s !== null) {
    const lines: Line[] = [
      {
        text:
          `${plural(s.paying, 'customer')} paying now` +
          (moneyText(s.payingMoney) === null ? '.' : `, ${moneyText(s.payingMoney)} each period.`),
      },
    ];
    const risk = moneyText(s.atRiskMoney);
    if (risk !== null)
      lines.push({ text: `At risk: ${risk} (failed cards, cancellations booked, quiet payers).` });
    const lost = moneyText(s.lostMoney);
    if (lost !== null) lines.push({ text: `Lost in the last ${s.windowDays} days: ${lost}.` });
    sections.push({ heading: 'Money', lines });
  }

  const shown = input.moments.slice(0, WEEKLY_MOMENTS_SHOWN);
  sections.push({
    heading: 'What needs you',
    lines:
      shown.length === 0
        ? [{ text: 'Nothing. Every step is doing as well as before, and no payment is at risk.' }]
        : [
            ...shown.map((m) => momentLine(m, input.mapUrl)),
            ...(input.moments.length > shown.length
              ? [{ text: `And ${input.moments.length - shown.length} more on the map.` }]
              : []),
          ],
  });

  const worse = input.steps.filter((step) => step.health === 'bad');
  const grey = input.steps.filter((step) => step.health === 'unknown').length;
  sections.push({
    heading: 'Your steps',
    lines: [
      ...(worse.length === 0
        ? [{ text: 'No step is doing worse than before.' }]
        : worse.map((step) => ({
            text: `${step.label} (severity ${step.severity} of 3): ${step.reason}`,
          }))),
      ...(grey > 0 ? [{ text: `${plural(grey, 'step')} with too few people to tell yet.` }] : []),
    ],
  });

  if (input.change !== null) {
    sections.push({
      heading: 'Did your last change work',
      lines: [{ text: `“${input.change.note}”: ${input.change.says}` }],
    });
  }
  if (input.payback !== null) {
    sections.push({ heading: 'Starter', lines: [{ text: input.payback }] });
  }

  const top = input.moments[0];
  const subject =
    top === undefined
      ? `${input.projectName}: ${plural(s?.paying ?? 0, 'customer')} paying, nothing needs you this week`
      : subjectFrom(input.projectName, top.headline);
  return render({
    subject,
    projectName: input.projectName,
    intro: `The week to ${input.weekLabel}.`,
    sections,
    mapUrl: input.mapUrl,
    unsubscribeUrl: input.unsubscribeUrl,
    momentKeys: input.moments.map((m) => m.key),
  });
}

// --- Payback -----------------------------------------------------------------

/**
 * "Starter is $24.99; at your $9.00 price, saving 3 users covers it."
 *
 * Only in USD: the plan is priced in dollars and converting the founder's price would
 * be a guess dressed as a number.
 */
export function paybackLine(
  listPriceMinor: number | null,
  currency: string,
  usersAtStake: number,
): string | null {
  if (listPriceMinor === null || listPriceMinor <= 0) return null;
  if (currency.toLowerCase() !== 'usd') return null;

  // Both sides in minor units, so the division stays integer arithmetic.
  const m = Math.ceil(STARTER_PRICE_MINOR / listPriceMinor);
  const covers =
    usersAtStake > 0 && m <= usersAtStake
      ? `saving ${m.toLocaleString('en-US')} of these users covers it`
      : `saving ${plural(m, 'user')} covers it`;

  return `Starter is ${formatMoney(STARTER_PRICE_MINOR, 'usd')}; at your ${formatMoney(listPriceMinor, currency)} price, ${covers}.`;
}

// --- Rendering ---------------------------------------------------------------

function render(input: {
  subject: string;
  projectName: string;
  intro: string;
  sections: readonly Section[];
  mapUrl: string | null;
  unsubscribeUrl: string | null;
  momentKeys: string[];
}): Message {
  const text = [
    input.intro,
    ...input.sections.map((section) =>
      [
        section.heading,
        ...section.lines.map((line) => `  · ${line.text}${line.href ? `\n    ${line.href}` : ''}`),
      ].join('\n'),
    ),
    ...(input.mapUrl === null ? [] : [`Your map: ${input.mapUrl}`]),
    ...(input.unsubscribeUrl === null
      ? []
      : [`Stop these emails in one click: ${input.unsubscribeUrl}`]),
  ].join('\n\n');

  const body = input.sections
    .map((section) => {
      const lines = section.lines
        .map((line) => {
          const inner = escapeHtml(line.text);
          const linked = line.href
            ? `${inner} <a href="${escapeHtml(line.href)}" style="color:#2f5fd9">See them</a>`
            : inner;
          return `<p style="margin:0 0 6px;font-size:15px;line-height:1.5;color:#1f2430">${linked}</p>`;
        })
        .join('');
      return (
        `<tr><td style="padding:14px 0;border-bottom:1px solid #eceef2">` +
        `<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b7280">${escapeHtml(section.heading)}</p>` +
        `${lines}</td></tr>`
      );
    })
    .join('');

  const footer: string[] = [];
  if (input.mapUrl !== null) {
    footer.push(`<a href="${escapeHtml(input.mapUrl)}" style="color:#2f5fd9">Open your map</a>`);
  }
  if (input.unsubscribeUrl !== null) {
    footer.push(
      `<a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#6b7280">Unsubscribe in one click</a>`,
    );
  }

  const html =
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(input.subject)}</title></head>` +
    `<body style="margin:0;padding:24px 12px;background:#f6f7f9;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#fff;border-radius:10px;padding:20px 22px">` +
    `<tr><td style="padding-bottom:4px"><p style="margin:0;font-size:18px;font-weight:600;color:#1f2430">${escapeHtml(input.subject)}</p>` +
    `<p style="margin:4px 0 0;font-size:13px;color:#6b7280">${escapeHtml(input.projectName)} · ${escapeHtml(input.intro)}</p></td></tr>` +
    body +
    `<tr><td style="padding-top:16px;font-size:13px;color:#6b7280">${footer.join(' &nbsp;·&nbsp; ')}</td></tr>` +
    `</table></body></html>`;

  return { subject: input.subject, text, html, momentKeys: input.momentKeys };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
