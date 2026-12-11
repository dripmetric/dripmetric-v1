import type { CatalogEvent } from './types.js';

/**
 * The settled event catalog (brief Appendix A, settled 8 Oct 2026, decision 16).
 * Use these names exactly. The engines read canonical names only; a founder's own
 * name reaches them through the event dictionary (brief section 7).
 *
 * Counts, which `__tests__/catalog.test.ts` asserts so this list cannot drift:
 *   visits 3 · onboarding 12 · value 10 · team 4 · intent 15 · revenue 18 ·
 *   friction 12 · segment-compat 2  = 76 events
 * plus 18 context fields and 20 computed signals = 114 signals ("over 100").
 */
export const CATALOG_EVENTS: readonly CatalogEvent[] = [
  // --- C. Visits and sessions -------------------------------------------------
  {
    name: 'Page Viewed',
    section: 'visits',
    arrival: 'auto',
    properties: ['path', 'title'],
    job: 'Steps, pricing, journeys.',
    priority: 'must',
  },
  {
    name: 'Page Left',
    section: 'visits',
    arrival: 'auto',
    properties: ['path', 'activeSeconds', 'deepestScroll', 'pageSpeedMs', 'pageViewId'],
    job: 'Step timing and the pricing quick exit. Stored for key pages; elsewhere it only adds to session totals.',
    priority: 'must',
  },
  {
    name: 'Signed In',
    section: 'visits',
    arrival: 'line',
    properties: ['method'],
    job: 'Returns, and trouble getting in.',
    priority: 'could',
  },

  // --- D. Signup, onboarding and activation -----------------------------------
  {
    name: 'Signup Started',
    section: 'onboarding',
    arrival: 'auto',
    properties: ['method'],
    job: 'Signup abandonment by device and browser.',
    priority: 'should',
  },
  {
    name: 'Signed Up',
    section: 'onboarding',
    arrival: 'line',
    // datafastVisitorId (M25): the `datafast_visitor_id` cookie, for founders who run
    // DataFast, so the map can show where this person first came from.
    properties: ['method', 'datafastVisitorId'],
    job: 'Starts the funnel; cohorts. Send from the server: ad blockers and declined consent cannot stop it.',
    priority: 'must',
  },
  {
    name: 'Email Verified',
    section: 'onboarding',
    arrival: 'line',
    properties: [],
    job: 'Funnel step and filter.',
    priority: 'could',
  },
  {
    name: 'Onboarding Step Viewed',
    section: 'onboarding',
    arrival: 'rule',
    properties: ['step'],
    job: 'The entered time for step timing; stalls.',
    priority: 'should',
  },
  {
    name: 'Onboarding Step Completed',
    section: 'onboarding',
    arrival: 'line',
    properties: ['step'],
    job: 'The completed time; the funnel.',
    priority: 'should',
  },
  {
    name: 'Onboarding Step Skipped',
    section: 'onboarding',
    arrival: 'line',
    properties: ['step'],
    job: 'Stall risk; step highlights.',
    priority: 'could',
  },
  {
    name: 'Form Started',
    section: 'onboarding',
    arrival: 'auto',
    properties: ['form'],
    job: 'Step diagnosis. Key pages only.',
    priority: 'could',
  },
  {
    name: 'Form Submitted',
    section: 'onboarding',
    arrival: 'auto',
    properties: ['form', 'fieldsTouched', 'timeToSubmitMs'],
    job: 'Step diagnosis. Key pages only.',
    priority: 'could',
  },
  {
    name: 'Form Abandoned',
    section: 'onboarding',
    arrival: 'auto',
    properties: ['form', 'fieldsTouched'],
    job: 'Step diagnosis. Key pages only.',
    priority: 'could',
  },
  {
    name: 'Form Error',
    section: 'onboarding',
    arrival: 'auto',
    // Field NAMES only. What the visitor typed is never collected (brief section 10).
    properties: ['form', 'field'],
    job: 'Step diagnosis. Field names only, never what was typed.',
    priority: 'could',
  },
  {
    name: 'Activated',
    section: 'onboarding',
    arrival: 'line',
    properties: [],
    job: 'Funnel; time to value; intent +25. Send from the server where possible.',
    priority: 'must',
  },
  {
    name: 'Onboarding Completed',
    section: 'onboarding',
    arrival: 'derived',
    properties: [],
    job: 'Funnel. Derived from the last Key step, or sent as a line.',
    priority: 'should',
  },

  // --- E. Value and depth -----------------------------------------------------
  {
    name: 'Core Action',
    section: 'value',
    arrival: 'line',
    properties: ['object', 'count'],
    job: 'Intent +10 at 3 in 14 days; the payer path. Mapped once from the founder’s own name.',
    priority: 'should',
  },
  {
    name: 'Feature Used',
    section: 'value',
    arrival: 'line',
    properties: ['feature'],
    job: 'What paying users did differently. For the 5 to 10 features that matter.',
    priority: 'could',
  },
  {
    name: 'Data Imported',
    section: 'value',
    arrival: 'line',
    properties: ['source', 'rows'],
    job: 'Intent +10, shared with Integration Connected.',
    priority: 'could',
  },
  {
    name: 'Integration Connected',
    section: 'value',
    arrival: 'line',
    properties: ['integration'],
    job: 'Intent +10, shared with Data Imported.',
    priority: 'could',
  },
  {
    name: 'Integration Disconnected',
    section: 'value',
    arrival: 'line',
    properties: ['integration'],
    job: 'Risk: a disconnected integration often comes before a cancellation.',
  },
  {
    name: 'Result Shared',
    section: 'value',
    arrival: 'line',
    properties: ['kind'],
    job: 'Depth. kind is link, report or view-only invite.',
  },
  {
    name: 'API Key Created',
    section: 'value',
    arrival: 'line',
    properties: [],
    job: 'Activation for developer tools. From the server.',
  },
  {
    name: 'First API Call',
    section: 'value',
    arrival: 'line',
    properties: [],
    job: 'Activation for developer tools. From the server.',
  },
  {
    name: 'Plan Limit Approached',
    section: 'value',
    arrival: 'line',
    properties: ['limit', 'used', 'maximum'],
    job: 'The upgrade moment. Sent at 80% of a limit.',
    priority: 'could',
  },
  {
    name: 'Plan Limit Reached',
    section: 'value',
    arrival: 'line',
    properties: ['limit'],
    job: 'Intent +20 (shared with a paywall view); the leak "limit reached without upgrading".',
    priority: 'should',
  },

  // --- F. Team and collaboration (names follow Segment's B2B SaaS spec) --------
  {
    name: 'Account Created',
    section: 'team',
    arrival: 'line',
    properties: [],
    job: 'The account funnel.',
    priority: 'should',
  },
  {
    name: 'Invite Sent',
    section: 'team',
    arrival: 'line',
    properties: ['count'],
    job: 'Intent +15.',
    priority: 'should',
  },
  {
    name: 'Account Added User',
    section: 'team',
    arrival: 'line',
    properties: [],
    job: 'Account score: +10 with two members active.',
    priority: 'could',
  },
  {
    name: 'Account Removed User',
    section: 'team',
    arrival: 'line',
    properties: [],
    job: 'Risk: an account losing members is an account on its way out.',
  },

  // --- G. Buying intent -------------------------------------------------------
  {
    name: 'Pricing Viewed',
    section: 'intent',
    arrival: 'rule',
    properties: ['from', 'repeat', 'trialDay'],
    job: 'Intent +10 after 10 s of active time; the quick-exit rule. In the app and on the marketing site.',
    priority: 'should',
  },
  {
    name: 'Pricing Interaction',
    section: 'intent',
    arrival: 'auto',
    properties: ['kind', 'plan'],
    job: 'Deliberation. kind is toggle, plan-card, faq or comparison.',
    priority: 'could',
  },
  {
    name: 'Plan Selected',
    section: 'intent',
    arrival: 'auto',
    properties: ['plan', 'interval'],
    job: 'One step before checkout. Stored as evidence; 0 points until calibration.',
    priority: 'could',
  },
  {
    name: 'Upgrade Prompt Viewed',
    section: 'intent',
    arrival: 'line',
    properties: ['prompt', 'paywall'],
    job: 'A paywall view counts as the paywall hit: +20, shared with Plan Limit Reached.',
    priority: 'could',
  },
  {
    name: 'Upgrade Prompt Clicked',
    section: 'intent',
    arrival: 'line',
    properties: ['prompt', 'paywall'],
    job: 'Upgrade-moment diagnosis.',
    priority: 'could',
  },
  {
    name: 'Upgrade Prompt Dismissed',
    section: 'intent',
    arrival: 'line',
    properties: ['prompt', 'paywall'],
    job: 'Three dismissals flag a price objection: a different problem, not lower intent.',
    priority: 'could',
  },
  {
    name: 'Billing Page Viewed',
    section: 'intent',
    arrival: 'rule',
    properties: [],
    job: 'Context for paying or cancelling.',
    priority: 'could',
  },
  {
    name: 'Evaluation Page Viewed',
    section: 'intent',
    arrival: 'rule',
    properties: ['page'],
    job: 'Team buyers check security, compliance, integrations and API docs. 0 points for now.',
    priority: 'could',
  },
  {
    name: 'Checkout Started',
    section: 'intent',
    arrival: 'line',
    properties: ['plan', 'amount', 'currency', 'type'],
    job: 'Intent +30 except trial checkouts; the last-moment drop. Send from the server where the Stripe session is created, and pass the user id to Stripe as client_reference_id.',
    priority: 'must',
  },
  {
    name: 'Checkout Abandoned',
    section: 'intent',
    arrival: 'derived',
    properties: ['plan'],
    job: 'Leak. Our 2-hour rule after Checkout Started; Stripe checkout.session.expired is only a fallback.',
    serverOnly: true,
  },
  {
    name: 'Checkout Payment Declined',
    section: 'intent',
    arrival: 'billing',
    properties: ['declineCode'],
    job: 'Diagnosis; rescue. Stripe payment_intent.payment_failed with the bank’s decline code.',
    serverOnly: true,
  },
  {
    name: 'Payment Method Added',
    section: 'intent',
    arrival: 'billing',
    properties: [],
    job: 'Intent +15 when a card is saved before the trial ends and the trial began without one.',
    serverOnly: true,
  },
  {
    name: 'Discount Code Entered',
    section: 'intent',
    arrival: 'line',
    properties: ['code'],
    job: 'Price sensitivity (splits).',
  },
  {
    name: 'Sales Contact Requested',
    section: 'intent',
    arrival: 'line',
    properties: [],
    job: 'Intent +20; routing.',
    priority: 'could',
  },
  {
    name: 'Trial Extension Requested',
    section: 'intent',
    arrival: 'line',
    properties: [],
    job: 'Trial signal. Stored as evidence; 0 points until calibration.',
  },

  // --- H. Revenue: 18 events (source = billing) -------------------------------
  // The Stripe names in each job document the meaning for the later connector.
  {
    name: 'Trial Started',
    section: 'revenue',
    arrival: 'billing',
    properties: ['plan', 'trialEndsAt', 'cardRequired'],
    job: 'Starts the trial clock. Stripe customer.subscription.created with status trialing.',
    serverOnly: true,
  },
  {
    name: 'Trial Ending Soon',
    section: 'revenue',
    arrival: 'billing',
    properties: ['daysLeft'],
    job: 'Alert timing. Stripe customer.subscription.trial_will_end; ignored if the trial already ended.',
    serverOnly: true,
  },
  {
    name: 'Trial Ended',
    section: 'revenue',
    arrival: 'billing',
    properties: ['paid'],
    job: 'The "trial ended unpaid" leak. If never paid, a cancellation, a pause or a failed first invoice counts as unpaid, not churn.',
    serverOnly: true,
  },
  {
    name: 'Checkout Completed',
    section: 'revenue',
    arrival: 'billing',
    // datafastVisitorId (M25): read from the Checkout Session's `datafast_visitor_id`
    // metadata, which DataFast's own Stripe guide already asks founders to set.
    properties: ['plan', 'amount', 'currency', 'datafastVisitorId'],
    job: 'Funnel. Stripe checkout.session.completed with an amount above zero.',
    serverOnly: true,
  },
  {
    name: 'Subscription Started',
    section: 'revenue',
    arrival: 'billing',
    properties: ['plan', 'amount', 'currency', 'interval'],
    job: 'THE PAID EVENT: conversion, and "intent but didn’t pay". The first invoice.paid with an amount above zero; trials create zero-amount invoices.',
    priority: 'must',
    serverOnly: true,
  },
  {
    name: 'Subscription Renewed',
    section: 'revenue',
    arrival: 'billing',
    properties: ['amount', 'currency'],
    job: 'Retention. Each later invoice.paid.',
    serverOnly: true,
  },
  {
    name: 'Plan Upgraded',
    section: 'revenue',
    arrival: 'billing',
    properties: ['from', 'to', 'amount', 'currency'],
    job: 'Revenue movement. Stripe customer.subscription.updated, price changed.',
    serverOnly: true,
  },
  {
    name: 'Plan Downgraded',
    section: 'revenue',
    arrival: 'billing',
    properties: ['from', 'to', 'amount', 'currency'],
    job: 'Revenue movement. Stripe customer.subscription.updated, price changed.',
    serverOnly: true,
  },
  {
    name: 'Seats Changed',
    section: 'revenue',
    arrival: 'billing',
    properties: ['from', 'to'],
    job: 'Revenue movement. Stripe customer.subscription.updated, quantity changed.',
    serverOnly: true,
  },
  {
    name: 'Billing Interval Changed',
    section: 'revenue',
    arrival: 'billing',
    properties: ['from', 'to'],
    job: 'Retention. Monthly to annual or back.',
    serverOnly: true,
  },
  {
    name: 'Cancellation Scheduled',
    section: 'revenue',
    arrival: 'billing',
    properties: ['effectiveAt'],
    job: 'Churn decided, money not yet lost: a risk alert. cancel_at_period_end turning true, or cancel_at set.',
    serverOnly: true,
  },
  {
    name: 'Cancellation Reversed',
    section: 'revenue',
    arrival: 'billing',
    properties: [],
    job: 'A save. cancel_at_period_end turning false, or cancel_at cleared.',
    serverOnly: true,
  },
  {
    name: 'Subscription Cancelled',
    section: 'revenue',
    arrival: 'billing',
    // feedback (M25): the reason the customer picked in Stripe's cancellation flow,
    // one of Stripe's fixed values. Their free-text comment is never read.
    properties: ['reason', 'feedback'],
    job: 'Churn; leak counts. Stripe customer.subscription.deleted, after at least one payment.',
    serverOnly: true,
  },
  {
    name: 'Payment Failed',
    section: 'revenue',
    arrival: 'billing',
    properties: ['declineCode', 'amount', 'currency'],
    job: 'Involuntary churn; leak. Stripe invoice.payment_failed after at least one payment.',
    serverOnly: true,
  },
  {
    name: 'Payment Recovered',
    section: 'revenue',
    arrival: 'billing',
    properties: ['amount', 'currency'],
    job: 'Proof. Stripe invoice.paid after a failure.',
    serverOnly: true,
  },
  {
    name: 'Refund Issued',
    section: 'revenue',
    arrival: 'billing',
    properties: ['amount', 'currency'],
    job: 'Risk: revenue already counted and given back. Stripe charge.refunded.',
    serverOnly: true,
  },
  {
    name: 'Dispute Opened',
    section: 'revenue',
    arrival: 'billing',
    properties: ['amount', 'currency'],
    job: 'Risk: a chargeback costs the fee as well as the revenue. Stripe charge.dispute.created.',
    serverOnly: true,
  },
  {
    name: 'Card Expiring Soon',
    section: 'revenue',
    arrival: 'billing',
    properties: ['expiresAt'],
    job: 'Risk. Derived from the saved card’s expiry month.',
    serverOnly: true,
  },

  // --- I. Friction and risk ---------------------------------------------------
  {
    name: 'Rage Click',
    section: 'friction',
    arrival: 'auto',
    properties: ['path', 'label'],
    job: 'Step diagnosis; step highlights. Three clicks, each within 1 s and 30 px of the previous one. Key pages only.',
  },
  {
    name: 'Dead Click',
    section: 'friction',
    arrival: 'auto',
    properties: ['path', 'label'],
    job: 'Diagnosis. A click followed by no change on the page. Key pages only.',
  },
  {
    name: 'Slow Page',
    section: 'friction',
    arrival: 'auto',
    properties: ['path', 'kind', 'durationMs'],
    job: 'Diagnosis; the quick-exit rule. Main content over 4 s on a full page load, or a reply to a click over 500 ms.',
  },
  {
    name: 'Error Shown',
    section: 'friction',
    arrival: 'line',
    properties: ['message', 'where'],
    job: 'Stall cause; diagnosis. For errors the user sees.',
    priority: 'could',
  },
  {
    name: 'Help Viewed',
    section: 'friction',
    arrival: 'rule',
    properties: ['topic'],
    job: 'Stall context.',
    priority: 'could',
  },
  {
    name: 'Support Contacted',
    section: 'friction',
    arrival: 'line',
    properties: ['channel'],
    job: 'Stall context; payer risk.',
  },
  {
    name: 'Password Reset Requested',
    section: 'friction',
    arrival: 'line',
    properties: [],
    job: 'Risk: trouble getting in is a stall cause that looks like churn. From the server.',
  },
  {
    name: 'Login Failed',
    section: 'friction',
    arrival: 'line',
    properties: ['reason'],
    job: 'Risk: repeated failures are a stall cause, not disinterest. From the server.',
  },
  {
    name: 'Cancel Flow Started',
    section: 'friction',
    arrival: 'rule',
    properties: [],
    job: 'Risk alert.',
    priority: 'could',
  },
  {
    name: 'Cancel Reason Given',
    section: 'friction',
    arrival: 'line',
    properties: ['reason'],
    job: 'The weekly report.',
  },
  {
    name: 'Data Exported',
    section: 'friction',
    arrival: 'line',
    properties: ['kind'],
    job: 'Risk: a bulk export is often the last thing a leaving customer does.',
  },
  {
    name: 'Account Deletion Requested',
    section: 'friction',
    arrival: 'line',
    properties: [],
    job: 'Risk: the clearest possible churn signal.',
  },

  // --- Segment B2B spec compatibility -----------------------------------------
  // Accepted and stored, though no rule uses them yet (brief Appendix A, closing note).
  {
    name: 'Signed Out',
    section: 'segment-compat',
    arrival: 'line',
    properties: [],
    job: 'Accepted from Segment’s B2B spec and stored. No rule uses it yet.',
  },
  {
    name: 'Account Deleted',
    section: 'segment-compat',
    arrival: 'line',
    properties: [],
    job: 'Accepted from Segment’s B2B spec and stored. No rule uses it yet.',
  },
];

/** Fast lookup by canonical name. */
export const CATALOG_EVENTS_BY_NAME: ReadonlyMap<string, (typeof CATALOG_EVENTS)[number]> = new Map(
  CATALOG_EVENTS.map((e) => [e.name, e]),
);

export function isCanonicalEventName(name: string): boolean {
  return CATALOG_EVENTS_BY_NAME.has(name);
}

/**
 * Events a publishable (browser) key may never send. Brief section 5: billing events
 * are accepted from secret keys only, so a visitor cannot forge a payment.
 */
export const SERVER_ONLY_EVENT_NAMES: ReadonlySet<string> = new Set(
  CATALOG_EVENTS.filter((e) => e.serverOnly).map((e) => e.name),
);

/** The paid event. Brief, settled decision 9: required to finish setup. */
export const PAID_EVENT = 'Subscription Started';
