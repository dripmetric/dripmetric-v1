/**
 * The landing page's facts, as data.
 *
 * One source for everything that appears in more than one place — the page, the
 * JSON-LD and the checks — so they cannot drift apart. The page sells the done-for-you
 * service described in the landing-page guide (8 Dec 2026) and docs/build-plan.md
 * (M14–M19). Every product claim below names the milestone that built it, and every
 * outside figure names who published it and links the page it came from. When a fact
 * changes, change it here, then update content/index.body.md and run `pnpm site:markdown`.
 *
 * Words the page never uses (the guide, "Claims we can and cannot make"): "we fix",
 * "we recover", a recovery percentage, "real-time", "AI-powered", "proven", a compliance
 * badge. The client approves every change, so the verbs are see, find, show, measure and
 * work with you.
 */
import inventory from '../../content/inventory.json';

const pages = inventory.pages.filter((page) => page.disposition === 'publish');
const urlOf = (id: string): string => {
  const page = pages.find((p) => p.id === id);
  if (!page) throw new Error(`content/inventory.json has no published page "${id}"`);
  return page.url;
};

export const SITE = {
  name: 'Dripmetric',
  origin: inventory.origin,
  homeUrl: urlOf('home'),
  privacyUrl: urlOf('privacy'),
  contactEmail: 'hello@dripmetric.com',
  /**
   * Where the form posts. On Vercel, the site's own endpoint (src/app/api/waitlist),
   * which stores nothing until WAITLIST_INTAKE=open. NEXT_PUBLIC_WAITLIST_ENDPOINT
   * overrides it, and is the only option for the static export, which has no server;
   * with neither, the form opens a pre-filled email. Read at build time.
   */
  waitlistEndpoint:
    process.env.NEXT_PUBLIC_WAITLIST_ENDPOINT ||
    (process.env.NEXT_PUBLIC_STATIC_EXPORT
      ? ''
      : `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/api/waitlist`),
  /** The date the home page was last reviewed against the guide and the code. */
  updated: '2026-12-08',
} as const;

/**
 * One sentence that says what Dripmetric is. The FAQ, the footer, the JSON-LD and
 * llms.txt all start from it, because an answer engine describes a product the way the
 * product most consistently describes itself (apps/site/LAUNCH.md §4).
 */
export const DEFINITION = 'Dripmetric is a done-for-you revenue-leak audit for self-serve SaaS.';

/** What it does, in one sentence after the definition. Same words everywhere. */
export const DEFINITION_MORE =
  'It reads your product’s events and your Stripe account, read-only, finds where likely buyers and payments slip away between a first visit and a renewal, puts a number on each leak, and works with you every month to stop it.';

/**
 * The one action on the site, worded the same everywhere it appears. It opens the
 * waitlist form: invitations go out in small groups, and the audit is set up with each
 * founder once invited (the guide's handoff checklist, decision "the ask").
 */
export const CTA_LABEL = 'Get your free money audit';

export interface Source {
  /** Who published it, as the page shows it. */
  name: string;
  /** When, and on what, as the page shows it. */
  detail: string;
  url: string;
}

/**
 * The figure the hero is built on. Checked at the source on 8 Dec 2026: "For SaaS
 * companies, involuntary churn rate averages at 22% of all churn", from a table whose
 * SaaS row is sourced to Stripe. Involuntary churn is churn from failed payments. The
 * guide's wording: "Churnkey, using Stripe data, puts failed payments at 22% of SaaS
 * churn." Never the "20–40%" range: that is a vendor's recovery claim, not a churn share.
 */
export const HERO_SOURCE: Source = {
  name: 'Churnkey',
  detail: 'using Stripe’s data, 2025',
  url: 'https://churnkey.co/blog/involuntary-churn-benchmarks/',
};

export interface Finding {
  id: string;
  /** Where in the journey the money goes. */
  stage: string;
  /** The loss, as the page shows it large. */
  figure: string;
  /** What the figure counts, in a sentence a founder can repeat. */
  finding: string;
  /** The published number the figure comes from, so the arithmetic is visible. */
  basis: string;
  source: Source;
}

/**
 * The problem, from outside research rather than our own examples (founder's call,
 * 21 Nov 2026). Third-party numbers, never Dripmetric data, each checked at its source
 * on 8 Dec 2026. Two figures are the complement of what the source publishes, and the
 * page prints the published number beside them, so anyone can check the subtraction:
 *  - Userpilot: an average activation rate of 37.5% across 62 B2B SaaS companies, so
 *    62.5% of new users, on average, do not activate;
 *  - ChartMogul with Kyle Poyar: "The median free-to-paid conversion rate across all
 *    products is 8%", counted within six months, so 92% do not convert in that window;
 *  - Churnkey: 22% of SaaS churn is involuntary (failed payments), from Stripe's data.
 * Not used: Stripe's checkout-abandonment range (50% to nearly 90%), which is about
 * online shopping, not SaaS; Recurly's benchmarks, which do not state a share of churn.
 */
export const RESEARCH: Finding[] = [
  {
    id: 'activation',
    stage: 'Before they activate',
    figure: '62.5%',
    finding: 'of new users don’t reach the point where the product works for them.',
    basis: 'Average activation rate: 37.5%, across 62 B2B SaaS companies.',
    source: {
      name: 'Userpilot',
      detail: 'SaaS Product Metrics Benchmark Report, 2025',
      url: 'https://userpilot.com/saas-product-metrics/',
    },
  },
  {
    id: 'conversion',
    stage: 'Before they pay',
    figure: '92%',
    finding: 'of free signups don’t become paying customers within six months.',
    basis: 'Median free-to-paid conversion: 8%, across 200 software products.',
    source: {
      name: 'ChartMogul and Kyle Poyar',
      detail: 'The SaaS Conversion Report, February 2026',
      url: 'https://chartmogul.com/reports/saas-conversion-report/',
    },
  },
  {
    id: 'failed-payments',
    stage: 'After they pay',
    figure: '22%',
    finding: 'of SaaS churn is a payment that failed, not a customer who chose to leave.',
    basis: 'Involuntary churn as a share of all churn, SaaS, from Stripe’s data.',
    source: {
      name: 'Churnkey',
      detail: 'Involuntary churn benchmarks, 2025',
      url: HERO_SOURCE.url,
    },
  },
];

export interface Step {
  id: string;
  /** When it happens, from the founder's side. */
  when: string;
  title: string;
  body: string;
}

/**
 * How the service runs, from the founder's side. Only the first step needs them.
 *  - setup: event matching (M5), the builder prompt (M12), the setup kit (M16), the
 *    Stripe connector with a 90-day backfill (M15);
 *  - the audit: the money audit (M16), the full audit after about a week of events;
 *  - every month: recommendations and before-and-after proof (M18), the monthly report
 *    read by a person before it is sent (M19).
 */
export const STEPS: Step[] = [
  {
    id: 'setup',
    when: 'Day one',
    title: 'We set it up.',
    body: 'You paste one snippet, or give your AI app builder a prompt we write. You add a read-only Stripe key. Your last 90 days of payments arrive the same day.',
  },
  {
    id: 'audit',
    when: 'Week one',
    title: 'We show you the money.',
    body: 'One page: what you lost or put at risk in the last 30 and 90 days, by cause, at your real prices, with the sum beside every number.',
  },
  {
    id: 'monthly',
    when: 'Every month',
    title: 'We work on it with you.',
    body: 'One change per leak, approved by you. We measure what happened and send you a report a person has read.',
  },
];

export interface AuditLine {
  label: string;
  formula: string;
  amount: string;
  kind: 'lost' | 'at-risk';
}

/**
 * A SIMULATED audit, shown labelled as one. The labels and the shape of each formula are
 * the money audit's own (packages/engine/src/audit/money.ts, M16), so the sample looks
 * like the page a client receives; the numbers are made up and add up. Never present it
 * as a client's result (the guide, "Trust and proof").
 */
export const AUDIT_SAMPLE: { lines: AuditLine[]; lost: string; atRisk: string } = {
  lines: [
    {
      label: 'Renewals that failed and were not recovered',
      formula: '9 payments at the amount due',
      amount: '$1,053',
      kind: 'lost',
    },
    {
      label: 'People who used their trial and did not pay',
      formula: '14 × your list price of $49',
      amount: '$686',
      kind: 'at-risk',
    },
    {
      label: 'People who started checkout and did not pay',
      formula: '8 checkouts at the amount in them',
      amount: '$472',
      kind: 'at-risk',
    },
    {
      label: 'People whose first payment was declined and who never paid',
      formula: '4 payments at the amount attempted',
      amount: '$196',
      kind: 'lost',
    },
  ],
  lost: '$1,249',
  atRisk: '$1,158',
};

export interface Feature {
  id: string;
  title: string;
  body: string;
}

/**
 * What a client receives each month (the guide, section 4), built and tested:
 *  - the report: monthly report and share link (M19);
 *  - told in time: the leak engine (M8) and the operator's alerts (M10);
 *  - a change you approve: recommendations (M18);
 *  - honest proof: before-and-after measurement, "too few to tell" (M18);
 *  - tracking health (M11).
 * "Told in time" says WE hear about it: in the service the operator gets the alerts and
 * the client gets the report (docs/build-plan.md, M14 step 7).
 */
export const FEATURES: Feature[] = [
  {
    id: 'report',
    title: 'The monthly report.',
    body: 'Read by a person before it reaches you, with a link you can forward to a cofounder or investor.',
  },
  {
    id: 'in-time',
    title: 'Told in time.',
    body: 'When a likely buyer stalls or a card fails, we hear about it while there is still time to act.',
  },
  {
    id: 'change',
    title: 'A change you approve.',
    body: 'The words, the setting, or the prompt for your builder. Nothing changes until you say yes.',
  },
  {
    id: 'proof',
    title: 'Honest proof.',
    body: 'Before and after, compared fairly. When there are too few people to tell, we say so.',
  },
  {
    id: 'health',
    title: 'Tracking you can trust.',
    body: 'If your tracking breaks, we tell you. Silence never reads as good news.',
  },
];

/**
 * The answer to "is it safe to give them my Stripe?", before it is asked. Each line is
 * enforced by the product (the guide, "Trust and proof"; docs/security.md §3–4):
 * restricted keys only, a full secret key refused before it is stored (M15); the client
 * is owner and the operator a member they can remove (M17); no feature sends anything
 * to a client's users; the formula beside every figure (M16, M19).
 */
export const TRUST: Feature[] = [
  {
    id: 'read-only',
    title: 'Read-only.',
    body: 'Your Stripe key can read payments. It cannot charge, refund or change anything, and you can revoke it in Stripe at any time.',
  },
  {
    id: 'yours',
    title: 'Yours.',
    body: 'You own the project. Remove us in one click, at any time.',
  },
  {
    id: 'hands-off',
    title: 'Hands off your customers.',
    body: 'We never email, message or contact the people who use your product.',
  },
  {
    id: 'shown',
    title: 'Shown, not asserted.',
    body: 'Every number shows how it was counted.',
  },
];
