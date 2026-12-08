import {
  currentProject,
  openTrackingFindings,
  stripeConnection,
  type ScopedDb,
  type StripeConnection,
} from '@dripmetric/db';
import type {
  CancellationFact,
  DeclinedFirstPaymentFact,
  FailedRenewalFact,
  MoneyAuditFacts,
  PaymentFact,
  TrialFact,
} from '@dripmetric/engine';

/**
 * The facts the money audit is built from (M16). The engine is pure; this is the only
 * part that knows about rows. Every fact carries a person KEY (`u:<user_key>` or
 * `a:<anon_key>`), never an identity: the audit is aggregate, so a free project's
 * audit cannot show a name even by accident (the masking invariant).
 */

/** How far back the loader reads: the audit's longest window. */
export const AUDIT_LOOKBACK_DAYS = 90;

/** The canonical names the audit reads. Named, never inline (CLAUDE.md rule 11). */
export const AUDIT_EVENTS = {
  paymentFailed: 'Payment Failed',
  paymentRecovered: 'Payment Recovered',
  renewed: 'Subscription Renewed',
  started: 'Subscription Started',
  checkoutCompleted: 'Checkout Completed',
  checkoutStarted: 'Checkout Started',
  declined: 'Checkout Payment Declined',
  cancelled: 'Subscription Cancelled',
  refund: 'Refund Issued',
  dispute: 'Dispute Opened',
} as const;

interface PaymentRow {
  person: string;
  at: Date;
  amount: string | null;
  currency: string | null;
  decline_code: string | null;
  followed: boolean;
  reason: string | null;
}

function toPayment(row: PaymentRow): PaymentFact {
  const amount = row.amount === null ? null : Number(row.amount);
  return {
    personKey: row.person,
    at: row.at,
    amount: amount !== null && Number.isFinite(amount) ? amount : null,
    currency: row.currency ? row.currency.toLowerCase() : null,
  };
}

/**
 * One billing event, with whether a later event of `followedBy` arrived for the same
 * person. `amountFrom` lets cancellations borrow the amount of the person's last
 * payment, because a cancellation event itself carries none.
 */
async function paymentFacts(
  db: ScopedDb,
  now: Date,
  event: string,
  followedBy: readonly string[],
  amountFrom: 'self' | 'last-payment' = 'self',
): Promise<PaymentRow[]> {
  return db.query<PaymentRow>(
    `WITH named AS MATERIALIZED (
       SELECT CASE WHEN e.user_key IS NOT NULL THEN 'u:' || e.user_key ELSE 'a:' || e.anon_key END AS person,
              e.user_key, e.anon_key, e.occurred_at, e.props, n.canonical
         FROM events e
         JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
        WHERE e.project_id = $1 AND n.canonical IS NOT NULL
          AND (e.user_key IS NOT NULL OR e.anon_key IS NOT NULL)
     )
     SELECT x.person, x.occurred_at AS at,
            CASE WHEN $5 = 'self' THEN x.props->>'amount' ELSE last_paid.amount END AS amount,
            CASE WHEN $5 = 'self' THEN x.props->>'currency' ELSE last_paid.currency END AS currency,
            x.props->>'declineCode' AS decline_code,
            x.props->>'reason' AS reason,
            EXISTS (
              SELECT 1 FROM named later
               WHERE later.person = x.person AND later.canonical = ANY($4::text[])
                 AND later.occurred_at > x.occurred_at AND later.occurred_at <= $2
            ) AS followed
       FROM named x
       LEFT JOIN LATERAL (
         SELECT p.props->>'amount' AS amount, p.props->>'currency' AS currency
           FROM named p
          WHERE p.person = x.person AND p.occurred_at <= x.occurred_at
            AND p.canonical = ANY($6::text[]) AND p.props ? 'amount'
          ORDER BY p.occurred_at DESC
          LIMIT 1
       ) last_paid ON true
      WHERE x.canonical = $3
        AND x.occurred_at > $2::timestamptz - make_interval(days => $7)
        AND x.occurred_at <= $2
      ORDER BY x.occurred_at`,
    [
      db.projectId,
      now,
      event,
      followedBy,
      amountFrom,
      [AUDIT_EVENTS.started, AUDIT_EVENTS.renewed, AUDIT_EVENTS.paymentRecovered],
      AUDIT_LOOKBACK_DAYS,
    ],
  );
}

/**
 * A recorded leak of one type, with the amount of the checkout it was about when
 * there was one (the person's last `Checkout Started` before the leak fired).
 */
async function leakFacts(db: ScopedDb, now: Date, leakType: string): Promise<PaymentFact[]> {
  const rows = await db.query<{
    person: string;
    at: Date;
    amount: string | null;
    currency: string | null;
  }>(
    `SELECT 'u:' || l.subject_key AS person, l.fired_at AS at,
            checkout.amount, checkout.currency
       FROM leak_instances l
       LEFT JOIN LATERAL (
         SELECT e.props->>'amount' AS amount, e.props->>'currency' AS currency
           FROM events e
           JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
          WHERE e.project_id = l.project_id AND e.user_key = l.subject_key
            AND n.canonical = $4 AND e.occurred_at <= l.fired_at AND e.props ? 'amount'
          ORDER BY e.occurred_at DESC
          LIMIT 1
       ) checkout ON $3 = 'last-moment-drop'
      WHERE l.project_id = $1 AND l.leak_type = $3 AND l.subject_kind = 'user'
        AND l.state <> 'suppressed'
        AND l.fired_at > $2::timestamptz - make_interval(days => $5)
        AND l.fired_at <= $2
      ORDER BY l.fired_at`,
    [db.projectId, now, leakType, AUDIT_EVENTS.checkoutStarted, AUDIT_LOOKBACK_DAYS],
  );
  return rows.map((row) =>
    toPayment({ ...row, decline_code: null, followed: false, reason: null }),
  );
}

/**
 * What says a person USED the product: the catalog's activation and core action,
 * whatever the founder's own event is called (mapped at setup).
 */
const USAGE_EVENTS = ['Activated', 'Core Action'] as const;

/**
 * Trials that ended unpaid, each with whether the person used the product before
 * the trial ended. When the project has never sent a usage event, nothing can be
 * told apart, so `used` is left out and every trial counts as before — better an
 * honest over-count with its formula than an empty line that hides the trials.
 */
async function trialFacts(db: ScopedDb, now: Date): Promise<TrialFact[]> {
  const trials = await leakFacts(db, now, 'trial-ended-unpaid');
  if (trials.length === 0) return trials;
  const signal = await db.maybeOne(
    `SELECT 1 FROM events e
       JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
      WHERE e.project_id = $1 AND n.canonical = ANY($2::text[]) LIMIT 1`,
    [db.projectId, USAGE_EVENTS],
  );
  if (signal === null) return trials;
  const rows = await db.query<{ person: string; at: Date }>(
    `SELECT 'u:' || l.subject_key AS person, l.fired_at AS at
       FROM leak_instances l
      WHERE l.project_id = $1 AND l.leak_type = 'trial-ended-unpaid' AND l.subject_kind = 'user'
        AND l.state <> 'suppressed'
        AND l.fired_at > $2::timestamptz - make_interval(days => $3) AND l.fired_at <= $2
        AND EXISTS (
          SELECT 1 FROM events e
            JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
           WHERE e.project_id = l.project_id AND e.user_key = l.subject_key
             AND n.canonical = ANY($4::text[]) AND e.occurred_at <= l.fired_at
        )`,
    [db.projectId, now, AUDIT_LOOKBACK_DAYS, USAGE_EVENTS],
  );
  const used = new Set(rows.map((row) => `${row.person}@${row.at.getTime()}`));
  return trials.map((trial) => ({
    ...trial,
    used: used.has(`${trial.personKey}@${trial.at.getTime()}`),
  }));
}

export async function loadMoneyAuditFacts(db: ScopedDb, now: Date): Promise<MoneyAuditFacts> {
  const project = await currentProject(db);
  const settings = project.settings;

  const failed = await paymentFacts(db, now, AUDIT_EVENTS.paymentFailed, [
    AUDIT_EVENTS.paymentRecovered,
    AUDIT_EVENTS.renewed,
  ]);
  const declined = await paymentFacts(db, now, AUDIT_EVENTS.declined, [
    AUDIT_EVENTS.started,
    AUDIT_EVENTS.checkoutCompleted,
  ]);
  const cancelled = await paymentFacts(db, now, AUDIT_EVENTS.cancelled, [], 'last-payment');
  const refunds = await paymentFacts(db, now, AUDIT_EVENTS.refund, []);
  const disputes = await paymentFacts(db, now, AUDIT_EVENTS.dispute, []);

  const failedRenewals: FailedRenewalFact[] = failed.map((row) => ({
    ...toPayment(row),
    recovered: row.followed,
    declineCode: row.decline_code,
  }));
  const declinedFirstPayments: DeclinedFirstPaymentFact[] = declined.map((row) => ({
    ...toPayment(row),
    laterPaid: row.followed,
    declineCode: row.decline_code,
  }));
  const cancellations: CancellationFact[] = cancelled.map((row) => ({
    ...toPayment(row),
    reason: row.reason,
  }));

  return {
    now,
    listPrice: { amount: settings.listPriceAmount, currency: settings.listPriceCurrency },
    failedRenewals,
    declinedFirstPayments,
    checkoutDrops: await leakFacts(db, now, 'last-moment-drop'),
    trialsEndedUnpaid: await trialFacts(db, now),
    highIntentQuiet: await leakFacts(db, now, 'high-intent-quiet'),
    cancellations,
    refunds: refunds.map(toPayment),
    disputes: disputes.map(toPayment),
  };
}

// ---------------------------------------------------------------------------
// Is there enough to call it an audit?
// ---------------------------------------------------------------------------

/** A week of events before an audit call: enough for most products to show a week's pattern. */
export const AUDIT_MIN_DAYS_OF_DATA = 7;
/**
 * Events should have arrived within this many days. Older than that, an audit that
 * says "nothing lost in the last 30 days" may only mean the tracking stopped — so the
 * page says that instead of letting silence read as good news.
 */
export const AUDIT_MAX_DAYS_SINCE_LAST_EVENT = 3;

export interface ReadinessCheck {
  key: 'days-of-data' | 'recent-data' | 'payments' | 'checkout-started' | 'tracking-healthy';
  ok: boolean;
  /** What is true now, in plain words. */
  says: string;
}

export interface AuditReadiness {
  ready: boolean;
  checks: ReadinessCheck[];
  stripe: StripeConnection | null;
  /** Open tracking findings: the audit shows them, because a gap in data is a gap in money. */
  findings: { says: string; fix: string }[];
  simulated: boolean;
  /** When the newest event happened, or null with no events. */
  lastEventAt: Date | null;
  /**
   * The moment the audit's windows count back from. Now, for a real project. For a
   * simulated one, the day its data ends — a demo filled months ago would otherwise
   * show an empty audit, and the page says "as of" that day.
   */
  asOf: Date;
}

export async function loadAuditReadiness(db: ScopedDb, now: Date): Promise<AuditReadiness> {
  const project = await currentProject(db);
  const stripe = await stripeConnection(db);
  const facts = await db.one<{
    first_event: Date | null;
    last_event: Date | null;
    paid: string;
    checkout: string;
  }>(
    `SELECT min(e.occurred_at) AS first_event, max(e.occurred_at) AS last_event,
            count(*) FILTER (WHERE n.canonical = ANY($2::text[])) AS paid,
            count(*) FILTER (WHERE n.canonical = $3) AS checkout
       FROM events e
       JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
      WHERE e.project_id = $1`,
    [
      db.projectId,
      [AUDIT_EVENTS.started, AUDIT_EVENTS.renewed, AUDIT_EVENTS.checkoutCompleted],
      AUDIT_EVENTS.checkoutStarted,
    ],
  );
  const findings = await openTrackingFindings(db);

  const simulated = project.settings.simulatedData;
  const asOf = simulated && facts.last_event !== null ? facts.last_event : now;
  const days =
    facts.first_event === null
      ? 0
      : Math.floor((asOf.getTime() - facts.first_event.getTime()) / 86_400_000);
  const quietDays =
    facts.last_event === null
      ? null
      : Math.floor((now.getTime() - facts.last_event.getTime()) / 86_400_000);
  const checks: ReadinessCheck[] = [
    {
      key: 'days-of-data',
      ok: days >= AUDIT_MIN_DAYS_OF_DATA,
      says:
        facts.first_event === null
          ? 'No events yet.'
          : `${days} ${days === 1 ? 'day' : 'days'} of events (an audit wants at least ${AUDIT_MIN_DAYS_OF_DATA}).`,
    },
    {
      key: 'recent-data',
      ok: simulated || (quietDays !== null && quietDays <= AUDIT_MAX_DAYS_SINCE_LAST_EVENT),
      says:
        quietDays === null
          ? 'Nothing has arrived yet.'
          : simulated
            ? `Simulated data, ending ${facts.last_event?.toISOString().slice(0, 10)}: the audit is as of that day.`
            : quietDays <= AUDIT_MAX_DAYS_SINCE_LAST_EVENT
              ? 'Events are arriving.'
              : `No events for ${quietDays} days. "Nothing lost" below may only mean the tracking stopped.`,
    },
    {
      key: 'payments',
      ok: stripe !== null || Number(facts.paid) > 0,
      says:
        stripe !== null
          ? `Payments are read from Stripe (${stripe.backfillState === 'done' ? 'history imported' : 'history importing'}).`
          : Number(facts.paid) > 0
            ? 'Payments arrive from your own code. Connecting Stripe adds declined cards and failed renewals.'
            : 'No payments yet: connect Stripe, or send Subscription Started.',
    },
    {
      key: 'checkout-started',
      ok: Number(facts.checkout) > 0,
      says:
        Number(facts.checkout) > 0
          ? 'Checkout Started arrives, so abandoned checkouts can be counted.'
          : 'Checkout Started has not arrived: send it from your server where you create the checkout.',
    },
    {
      key: 'tracking-healthy',
      ok: findings.length === 0,
      says:
        findings.length === 0
          ? 'No tracking problems found.'
          : `${findings.length} tracking ${findings.length === 1 ? 'problem' : 'problems'} to fix first; they are listed below.`,
    },
  ];

  return {
    ready: checks.every((check) => check.ok),
    checks,
    stripe,
    findings: findings.map((finding) => ({ says: finding.says, fix: finding.fix })),
    simulated,
    lastEventAt: facts.last_event,
    asOf,
  };
}
