import { describe, expect, it } from 'vitest';
import {
  dailyMessage,
  paybackLine,
  STARTER_PRICE_MINOR,
  weeklyMessage,
  type MessageMoment,
  type WeeklyInput,
} from '../reports/messages.js';
import {
  compareChange,
  equalWindows,
  FREE_WINDOW_DAYS_MAX,
  MIN_USERS_PER_WINDOW,
  type ChangeWindow,
} from '../reports/changes.js';

const MONDAY = new Date('2026-11-02T08:00:00Z');
const DAY = 86_400_000;

function moment(over: Partial<MessageMoment> = {}): MessageMoment {
  return {
    key: 'card-failed',
    nodeKey: 'paid:card-failed',
    latest: new Date(MONDAY.getTime() - DAY),
    urgency: 3,
    certainty: 'sure',
    headline: "2 paying customers' cards failed and nothing has been paid since.",
    money: [{ currency: 'usd', minor: 5_800, basis: 'real' }],
    ...over,
  };
}

const QUIET = moment({
  key: 'quiet-payers',
  nodeKey: 'paid:quiet-payer',
  urgency: 1,
  certainty: 'likely',
  headline: '4 paying customers have not used the product for 14 days or more.',
  money: [{ currency: 'usd', minor: 11_600, basis: 'real' }],
});

const STUCK = moment({
  key: 'stuck-now:step:3',
  nodeKey: 'step:3:stuck',
  urgency: 2,
  certainty: 'likely',
  headline: '3 people are stuck at \u201cConnect a bank\u201d right now.',
  money: [{ currency: 'usd', minor: 1_843, basis: 'estimate' }],
});

describe('the daily message', () => {
  const base = {
    projectName: 'Ledgerly',
    dayLabel: '2026-11-02',
    mapUrl: 'https://app.example.test/projects/p1/journey',
    unsubscribeUrl: 'https://app.example.test/u',
  };

  it('says nothing when nothing needs the founder today or this week', () => {
    expect(dailyMessage({ ...base, moments: [QUIET], lastSent: null })).toBeNull();
    expect(dailyMessage({ ...base, moments: [], lastSent: null })).toBeNull();
  });

  it('leads with what is new, links to the place on the map, and shows estimates as such', () => {
    const message = dailyMessage({ ...base, moments: [moment(), STUCK, QUIET], lastSent: null });
    expect(message).not.toBeNull();
    expect(message!.subject).toBe(
      "Ledgerly: 2 paying customers' cards failed and nothing has been paid since",
    );
    expect(message!.text).toContain('2 new since yesterday');
    expect(message!.text).toContain('[Today, sure]');
    expect(message!.text).toContain('$58.00');
    expect(message!.text).toContain('~$18.43 (estimate)');
    expect(message!.text).toContain('journey?at=paid%3Acard-failed#place');
    // "When you can" waits for Monday.
    expect(message!.text).not.toContain('quiet');
    expect(message!.momentKeys).toEqual(['card-failed', 'stuck-now:step:3']);
    expect(message!.text).toContain('https://app.example.test/u');
  });

  it('does not repeat itself, but speaks again when a moment grows', () => {
    const lastSent = { at: MONDAY, keys: ['card-failed', 'stuck-now:step:3'] };
    expect(dailyMessage({ ...base, moments: [moment(), STUCK], lastSent })).toBeNull();

    const grown = moment({ latest: new Date(MONDAY.getTime() + 3_600_000) });
    const again = dailyMessage({ ...base, moments: [grown, STUCK], lastSent });
    expect(again!.text).toContain('New since yesterday');
    expect(again!.text).toContain('Still open');
  });

  it('escapes the founder\u2019s own words in the HTML', () => {
    const message = dailyMessage({
      ...base,
      moments: [moment({ headline: '1 person is stuck at \u201c<script>\u201d right now.' })],
      lastSent: null,
    });
    expect(message!.html).not.toContain('<script>');
    expect(message!.html).toContain('&lt;script&gt;');
  });
});

describe('the weekly message', () => {
  const input: WeeklyInput = {
    projectName: 'Ledgerly',
    weekLabel: '2026-11-02',
    summary: {
      windowDays: 90,
      paying: 34,
      payingMoney: [{ currency: 'usd', minor: 64_600, basis: 'real' }],
      atRiskMoney: [{ currency: 'usd', minor: 17_400, basis: 'real' }],
      lostMoney: [],
    },
    moments: [moment(), STUCK, QUIET],
    steps: [
      { label: 'Verify email', health: 'good', severity: 0, reason: '81% got through.' },
      {
        label: 'Connect a bank',
        health: 'bad',
        severity: 2,
        reason: '69% got through in the last 30 days, against 86% in the 60 days before.',
      },
      { label: 'Paid', health: 'unknown', severity: 0, reason: 'Nothing to compare it with yet.' },
    ],
    change: { note: 'shortened the form', says: 'went from 40.0% to 60.0%.' },
    payback: paybackLine(900, 'usd', 3),
    mapUrl: 'https://app.example.test/projects/p1/journey',
    unsubscribeUrl: 'https://app.example.test/u',
  };

  it('is the week in one place: money, what needs you, the steps, the last change', () => {
    const message = weeklyMessage(input);
    expect(message.subject).toBe(
      "Ledgerly: 2 paying customers' cards failed and nothing has been paid since",
    );
    expect(message.text).toContain('34 customers paying now, $646.00 each period.');
    expect(message.text).toContain('At risk: $174.00');
    expect(message.text).toContain('Connect a bank (severity 2 of 3)');
    expect(message.text).toContain('1 step with too few people to tell yet.');
    expect(message.text).toContain('shortened the form');
    expect(message.text).toContain('Starter is $24.99');
    // All moments go in the weekly, "when you can" included.
    expect(message.text).toContain('[When you can, likely] 4 paying customers');
  });

  it('still goes out in a quiet week, and says so plainly', () => {
    const message = weeklyMessage({
      ...input,
      moments: [],
      steps: [],
      change: null,
      payback: null,
    });
    expect(message.subject).toBe('Ledgerly: 34 customers paying, nothing needs you this week');
    expect(message.text).toContain('Nothing. Every step is doing as well as before');
  });
});

describe('the payback line', () => {
  it('is the brief’s sentence, with m = ceil(24.99 / price)', () => {
    // $49.00 → ceil(2499/4900) = 1.
    expect(paybackLine(4_900, 'usd', 7)).toBe(
      'Starter is $24.99; at your $49.00 price, saving 1 of these users covers it.',
    );
    // $9.00 → ceil(2499/900) = 3.
    expect(paybackLine(900, 'usd', 7)).toBe(
      'Starter is $24.99; at your $9.00 price, saving 3 of these users covers it.',
    );
    // $5.00 → ceil(2499/500) = 5, and only 2 users at stake, so not "of these".
    expect(paybackLine(500, 'usd', 2)).toBe(
      'Starter is $24.99; at your $5.00 price, saving 5 users covers it.',
    );
  });

  it('is shown only when the project’s currency is USD', () => {
    // Converting would need a rate, and a rate has a date we cannot show working for.
    expect(paybackLine(4_900, 'eur', 7)).toBeNull();
    expect(paybackLine(4_900, 'gbp', 7)).toBeNull();
  });

  it('is absent when there is no price to divide into', () => {
    expect(paybackLine(null, 'usd', 7)).toBeNull();
    expect(paybackLine(0, 'usd', 7)).toBeNull();
  });

  it('keeps 24.99 in config, matching the seeded starter plan', () => {
    expect(STARTER_PRICE_MINOR).toBe(2_499);
  });
});

function window_(entered: number, completed: number): ChangeWindow {
  return { from: new Date(), to: new Date(), entered, completed };
}

describe('the before-and-after comparison', () => {
  it('says "too early to tell" under 100 users in a window', () => {
    // M10's exit check.
    const result = compareChange({
      stepLabel: 'Connect a data source',
      before: window_(140, 60),
      after: window_(41, 22),
      windows: equalWindows(new Date(MONDAY.getTime() - 9 * DAY), MONDAY, FREE_WINDOW_DAYS_MAX),
    });

    expect(result.verdict).toBe('too-early');
    expect(result.says).toContain('Too early to tell');
    // Said as a number, so the wait has an end.
    expect(result.says).toContain('140 before and 41 after');
    expect(result.says).toContain(`${MIN_USERS_PER_WINDOW - 41} more users`);
    expect(result.final).toBe(false);
  });

  it('is too early when EITHER side is short, not when the total is', () => {
    const result = compareChange({
      stepLabel: 'Sign up',
      before: window_(900, 400),
      after: window_(99, 60),
      windows: equalWindows(new Date(MONDAY.getTime() - 30 * DAY), MONDAY, FREE_WINDOW_DAYS_MAX),
    });
    expect(result.verdict).toBe('too-early');
  });

  it('prints the brief’s sentence once both windows are full', () => {
    const result = compareChange({
      stepLabel: 'step 2',
      before: window_(300, 120),
      after: window_(300, 180),
      windows: equalWindows(new Date(MONDAY.getTime() - 30 * DAY), MONDAY, FREE_WINDOW_DAYS_MAX),
    });
    expect(result.verdict).toBe('improved');
    expect(result.says).toBe(
      'Since you changed step 2, completion went from 40.0% to 60.0% across 600 users.',
    );
    // Brief §9: "Freeze the result when it is computed."
    expect(result.final).toBe(true);
  });

  it('calls a move inside the tolerance unchanged rather than a win', () => {
    const result = compareChange({
      stepLabel: 'step 2',
      before: window_(400, 200),
      after: window_(400, 208),
      windows: equalWindows(new Date(MONDAY.getTime() - 30 * DAY), MONDAY, FREE_WINDOW_DAYS_MAX),
    });
    expect(result.verdict).toBe('no-change');
    expect(result.says).toContain('close enough to call it unchanged');
  });

  it('reports a change for the worse as plainly as one for the better', () => {
    const result = compareChange({
      stepLabel: 'step 2',
      before: window_(300, 180),
      after: window_(300, 120),
      windows: equalWindows(new Date(MONDAY.getTime() - 30 * DAY), MONDAY, FREE_WINDOW_DAYS_MAX),
    });
    expect(result.verdict).toBe('worse');
    expect(result.says).toContain('from 60.0% to 40.0%');
  });

  it('shows its working', () => {
    const result = compareChange({
      stepLabel: 'step 2',
      before: window_(300, 120),
      after: window_(300, 180),
      windows: equalWindows(new Date(MONDAY.getTime() - 30 * DAY), MONDAY, FREE_WINDOW_DAYS_MAX),
    });
    expect(result.formula).toContain('Before: 120 of 300');
    expect(result.formula).toContain('After: 180 of 300');
  });

  it('measures equal windows either side, widening until the plan’s cap', () => {
    const happenedAt = new Date(MONDAY.getTime() - 10 * DAY);
    const early = equalWindows(happenedAt, MONDAY, FREE_WINDOW_DAYS_MAX);
    expect(early.days).toBe(10);
    expect(early.before.from.toISOString()).toBe(
      new Date(happenedAt.getTime() - 10 * DAY).toISOString(),
    );
    expect(early.after.to.toISOString()).toBe(MONDAY.toISOString());
    expect(early.cappedByPlan).toBe(false);
  });

  it('caps the free comparison at 45 days a side', () => {
    const happenedAt = new Date(MONDAY.getTime() - 200 * DAY);
    const capped = equalWindows(happenedAt, MONDAY, FREE_WINDOW_DAYS_MAX);
    expect(capped.days).toBe(FREE_WINDOW_DAYS_MAX);
    expect(capped.cappedByPlan).toBe(true);
    // Equal by construction, whatever the cap did.
    const beforeSpan = capped.before.to.getTime() - capped.before.from.getTime();
    const afterSpan = capped.after.to.getTime() - capped.after.from.getTime();
    expect(beforeSpan).toBe(afterSpan);
  });
});
