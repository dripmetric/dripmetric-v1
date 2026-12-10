/**
 * The landing page's facts, as data.
 *
 * One source for everything that appears in more than one place — the page, the
 * JSON-LD and the checks — so they cannot drift apart. The page sells the product as
 * it is built: analytical only, no person in the loop (founder's call, 10 Dec 2026;
 * docs/decisions.md, "Analytical only"). Every product claim below names the milestone
 * that built it, and every outside figure names who published it and links the page it
 * came from. When a fact changes, change it here, then update content/index.body.md and
 * run `pnpm site:markdown`.
 *
 * Words the page never uses (the guide, "Claims we can and cannot make"): "we fix",
 * "we recover", a recovery percentage, "real-time", "AI-powered", "proven", a compliance
 * badge, and nothing that promises a person: no "done-for-you", no "we work with you",
 * no report "read by a person". The founder makes every change, so the verbs are see,
 * find, show, measure and tell.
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
  updated: '2026-12-10',
} as const;

/**
 * One sentence that says what Dripmetric is. The FAQ, the footer, the JSON-LD and
 * llms.txt all start from it, because an answer engine describes a product the way the
 * product most consistently describes itself (apps/site/LAUNCH.md §4).
 */
export const DEFINITION = 'Dripmetric is a revenue-leak map for self-serve SaaS.';

/** What it does, in one sentence after the definition. Same words everywhere. */
export const DEFINITION_MORE =
  'It reads your product’s events and your Stripe account, read-only, draws your real journey from first visit to renewal, marks where people get stuck or payments fail, puts a number on each leak, and tells you when something needs you.';

/**
 * The one action on the site, worded the same everywhere it appears. It opens the
 * waitlist form: invitations go out in small groups, and the money audit (M16) is the
 * first page an invited founder sees once their Stripe history is in.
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
 * How it runs, from the founder's side. Only the first step needs them.
 *  - setup: event matching (M5), the builder prompt (M12), the setup kit (M16), the
 *    Stripe connector with a 90-day backfill (M15);
 *  - the map: the journey engine and its map (M20, M21, M23), the money audit (M16);
 *  - in time: moments (M22), the daily message on news only and the weekly message
 *    every Monday (M24).
 */
export const STEPS: Step[] = [
  {
    id: 'setup',
    when: 'Day one',
    title: 'Connect it in minutes.',
    body: 'You paste one snippet, or give your AI app builder a prompt we write. You add a read-only Stripe key. Your last 90 days of payments arrive the same day.',
  },
  {
    id: 'map',
    when: 'Week one',
    title: 'See your journey.',
    body: 'Your own steps, left to right, from where visitors come from to who pays and who leaves. Each step is marked fine, worse than usual, or too few to tell, with the money at stake beside it.',
  },
  {
    id: 'in-time',
    when: 'From then on',
    title: 'Hear about it in time.',
    body: 'A short message in the evening only when something new needs you, and a summary every Monday. Each one links to the place on the map and the people there.',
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
 * What a founder holds once it runs, built and tested:
 *  - the map: the journey engine and the map page (M20, M21, M23);
 *  - told in time: moments (M22) and the daily and weekly messages (M24);
 *  - down to the person: the place and person pages, masked on the free level (M23);
 *  - honest numbers: each step against its own history, "too few to tell" (M21);
 *  - tracking health (M11), which the map and the messages put first (M22).
 * The first is drawn as the largest tile, with the parts of the map listed in it.
 */
export const FEATURES: Feature[] = [
  {
    id: 'map',
    title: 'One map of your product.',
    body: 'Your real steps, from the first visit to the renewal, with the stuck people and the money marked on it.',
  },
  {
    id: 'in-time',
    title: 'Told in time.',
    body: 'When a card fails, a step gets worse or a likely buyer stalls, you hear about it by the next evening.',
  },
  {
    id: 'person',
    title: 'Down to the person.',
    body: 'Open any place on the map and see who is there and how long they have waited. On the free level, as anonymous tags.',
  },
  {
    id: 'honest',
    title: 'Honest numbers.',
    body: 'Each step is compared with its own history. When there are too few people to tell, the map says so in grey.',
  },
  {
    id: 'health',
    title: 'Tracking you can trust.',
    body: 'If your tracking breaks, that comes first. Silence never reads as good news.',
  },
];

/**
 * The answer to "is it safe to give them my Stripe?", before it is asked. Each line is
 * enforced by the product (the guide, "Trust and proof"; docs/security.md §3–4):
 * restricted keys only, a full secret key refused before it is stored (M15); identity
 * masked on the free level, server-side (M3, M23); no feature sends anything to a
 * client's users; the formula beside every figure (M16, M21).
 */
export const TRUST: Feature[] = [
  {
    id: 'read-only',
    title: 'Read-only.',
    body: 'Your Stripe key can read payments. It cannot charge, refund or change anything, and you can revoke it in Stripe at any time.',
  },
  {
    id: 'masked',
    title: 'Masked by default.',
    body: 'On the free level your customers are anonymous tags. Names and emails never reach the page or a message.',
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
