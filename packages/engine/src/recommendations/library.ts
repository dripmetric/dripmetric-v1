import type { AuditLineKey } from '../audit/money.js';

/**
 * The fix library (M18): for each cause the money audit finds, a starting point for
 * the recommendation — what to change, how it will be measured, and how long until
 * the measurement can say anything.
 *
 * Every template is a STARTING point the operator edits for the client before the
 * client sees it; none is sent as it stands. They live in code because they are rules
 * (CLAUDE.md rule 11): a template that worked for three clients is promoted to the
 * self-serve level later (docs/build-plan.md M22), and that needs them named and
 * tested, not remembered.
 *
 * One rule runs through all of them: Dripmetric never messages the founder's users
 * (the site's promise, docs/decisions.md 18 Nov). Where the fix is "talk to these
 * people", the deliverable is `founder-contact`: we say who and why; the founder writes.
 */

export type Deliverable =
  'copy' | 'pricing' | 'flow' | 'code' | 'builder-prompt' | 'settings' | 'founder-contact';

export interface FixTemplate {
  title: string;
  whatToChange: string;
  howMeasured: string;
  deliverable: Deliverable;
  /** Days after shipping before the comparison can say anything. */
  signalDays: number;
}

export const FIX_LIBRARY: Readonly<Record<AuditLineKey, FixTemplate>> = {
  'declined-first-payments': {
    title: 'Give a declined buyer a second way to pay',
    whatToChange:
      'When a first payment is declined, show the reason in plain words and offer another way to pay on the same screen (a wallet such as Apple Pay or Google Pay, or a local method where many declines come from one country). Check the decline reasons in the audit: "insufficient funds" and "do not honor" need a second method; "expired card" needs a clearer card form.',
    howMeasured:
      'The share of people whose first payment is declined who then pay, before and after the change.',
    deliverable: 'flow',
    signalDays: 14,
  },
  'failed-renewals': {
    title: 'Win back failed renewals before the card is given up on',
    whatToChange:
      'In Stripe, turn on Smart Retries and the card account updater, and let the customer update their card from the email Stripe sends. For your most active customers in the audit, write to them yourself within a day of the failure.',
    howMeasured: 'The share of failed renewals recovered within 14 days, before and after.',
    deliverable: 'settings',
    signalDays: 21,
  },
  'checkout-drops': {
    title: 'Take the surprises out of checkout',
    whatToChange:
      'Make the price on the pricing page the price at checkout (show tax up front), ask for nothing checkout does not need, and offer the payment methods your buyers use. Check where checkout starters come from: a new traffic source often explains a jump.',
    howMeasured:
      'The share of people who start checkout and pay within two hours, before and after.',
    deliverable: 'flow',
    signalDays: 14,
  },
  'trials-ended-unpaid': {
    title: 'Ask for the decision before the trial ends',
    whatToChange:
      'Three days before a trial ends, remind the person what they did with the product and what happens when the trial ends, with one link to pay. If most unpaid trials never reached the activation step, fix that step first: a reminder will not sell an unused product.',
    howMeasured: 'The share of trials that end with a payment, before and after.',
    deliverable: 'copy',
    signalDays: 21,
  },
  'high-intent-quiet': {
    title: 'Talk to the people who were about to buy',
    whatToChange:
      'These people looked at pricing and used the product like buyers, then went quiet without paying. Write to them yourself — one short personal email asking what stopped them. Dripmetric never messages your users; the list and the reasons are yours to act on.',
    howMeasured:
      'How many of the people written to pay within 14 days, against those not written to.',
    deliverable: 'founder-contact',
    signalDays: 14,
  },
  cancellations: {
    title: 'Ask why customers cancel, and fix the top reason',
    whatToChange:
      'Ask one question in the cancel flow — why are you leaving — with a short list of reasons and a free-text box. Act on the most common reason; when it is price, test a cheaper plan or a pause option rather than a discount for everyone.',
    howMeasured: 'Cancellations per hundred paying customers per month, before and after.',
    deliverable: 'flow',
    signalDays: 30,
  },
  refunds: {
    title: 'Find out what refunded customers expected',
    whatToChange:
      'Read the refund requests in the audit window and look for one promise the product did not keep. Fix the page that made it, or the product, rather than the refund policy.',
    howMeasured: 'Refunds per hundred payments, before and after.',
    deliverable: 'copy',
    signalDays: 30,
  },
  disputes: {
    title: 'Make your charges recognisable on a bank statement',
    whatToChange:
      'Set a statement descriptor buyers will recognise (your product name, not your company name) and send a receipt with every renewal. Many disputes are "I do not know this charge".',
    howMeasured: 'Disputes per hundred payments, before and after.',
    deliverable: 'settings',
    signalDays: 45,
  },
};

export function fixFor(cause: AuditLineKey): FixTemplate {
  return FIX_LIBRARY[cause];
}
