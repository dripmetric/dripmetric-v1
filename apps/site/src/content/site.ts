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
  updated: '2026-12-11',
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

export interface Finding {
  id: string;
  /** The figure, as the page shows it large. */
  figure: string;
  /** What the figure counts, in a sentence a founder can repeat. */
  finding: string;
  /** The published number the figure comes from, so the arithmetic is visible. */
  basis: string;
  source: Source;
  /** A figure about money lost is red; one about hours spent is ink. */
  kind: 'money' | 'effort';
}

/**
 * The hero's evidence: why "most signups never pay, and you can't see where" is not
 * just one founder's bad month. Third-party numbers, never Dripmetric data, each checked
 * at its source on 11 Dec 2026 (founder's call, 21 Nov 2026: outside research, not our
 * own examples). Two figures are the complement of what the source publishes, and the
 * page prints the published number beside them, so anyone can check the subtraction:
 *  - ChartMogul with Kyle Poyar: "The median free-to-paid conversion rate across all
 *    products was 8%", within six months, 200 B2B software products, so 92% do not;
 *  - Userpilot: average activation rate 37.5% across 62 B2B SaaS companies, so 62.5% of
 *    new users, on average, do not activate;
 *  - Churnkey, with Stripe: "For SaaS companies, involuntary churn rate averages at 22%
 *    of all churn" (the SaaS row of a table sourced to Stripe);
 *  - Intuit Mailchimp, 27 May 2026: "Businesses report spending an average of 10 hours
 *    per week on manual data analysis", 500 US businesses. The effort half of the pain.
 * Not used: the "20–40%" involuntary-churn range (a vendor's recovery claim, not a churn
 * share), Baremetrics' "9% of MRR" (no dated method), Stripe's checkout-abandonment
 * range (online shopping, not SaaS).
 */
export const RESEARCH: Finding[] = [
  {
    id: 'conversion',
    figure: '92%',
    finding: 'of free signups don’t pay within six months.',
    basis: 'Median free-to-paid conversion: 8%, across 200 B2B software products.',
    source: {
      name: 'ChartMogul and Kyle Poyar',
      detail: 'The SaaS Conversion Report, February 2026',
      url: 'https://chartmogul.com/reports/saas-conversion-report/',
    },
    kind: 'money',
  },
  {
    id: 'activation',
    figure: '62.5%',
    finding: 'of new users never reach the moment your product works for them.',
    basis: 'Average activation rate: 37.5%, across 62 B2B SaaS companies.',
    source: {
      name: 'Userpilot',
      detail: 'SaaS Product Metrics Benchmark Report, 2025',
      url: 'https://userpilot.com/saas-product-metrics/',
    },
    kind: 'money',
  },
  {
    id: 'failed-payments',
    figure: '22%',
    finding: 'of SaaS churn is a card that failed, not a customer who chose to leave.',
    basis: 'Involuntary churn as a share of all churn, SaaS, from Stripe’s data.',
    source: {
      name: 'Churnkey with Stripe',
      detail: 'Involuntary churn benchmarks, 2025',
      url: 'https://churnkey.co/blog/involuntary-churn-benchmarks/',
    },
    kind: 'money',
  },
  {
    id: 'hours',
    figure: '10 hours',
    finding: 'a week is what businesses say they spend on manual data analysis.',
    basis: 'Average across 500 US businesses surveyed.',
    source: {
      name: 'Intuit Mailchimp',
      detail: 'business owners survey, May 2026',
      url: 'https://mailchimp.com/business-owners-ai-survey/',
    },
    kind: 'effort',
  },
];

export interface Contrast {
  id: string;
  /** Today: what it costs the founder, in money or in hours. */
  today: { title: string; body: string };
  /** With Dripmetric: what they see instead. */
  instead: { title: string; body: string };
}

/**
 * The left-right rows: the cost of each leak today, then what changes. Every "instead"
 * is a built, tested part of the product:
 *  - the gap: the journey engine and the map (M20, M21, M23), with the step states
 *    fine / worse than usual / too few to tell (M21);
 *  - in time: moments (M22) and the daily and weekly messages (M24);
 *  - the tools: Stripe read-only (M15), DataFast (M25), the source adapters for Segment,
 *    RudderStack and PostHog (M12), the person link (M25), joined on the person (M5);
 *  - honest numbers: each step against its own history, the formula beside each figure
 *    (M16, M21).
 * The "today" side describes the founder's situation, never a made-up user.
 */
export const CONTRASTS: Contrast[] = [
  {
    id: 'gap',
    today: {
      title: 'You see signups. You see payments. Not the path between.',
      body: 'Onboarding, the trial and the checkout happen out of sight. Everyone who stalls there is a payment that never arrives, and nothing tells you which step lost them.',
    },
    instead: {
      title: 'One map of your real journey.',
      body: 'Your own steps, left to right, from first visit to renewal. Each step is marked fine, worse than usual, or too few to tell, with the people stuck there and the money at stake.',
    },
  },
  {
    id: 'in-time',
    today: {
      title: 'A card fails, and you find out weeks later.',
      body: 'Stripe retries quietly. You notice when the monthly number dips, after the moment to act has passed.',
    },
    instead: {
      title: 'Told by the next evening.',
      body: 'When a card fails, a step gets worse or a likely buyer stalls, a short message says what happened and what it is worth. Quiet days send nothing. A summary comes every Monday.',
    },
  },
  {
    id: 'tools',
    today: {
      title: 'Four tabs and a spreadsheet.',
      body: 'Stripe for money, an analytics tool for clicks, another for traffic. Joining them by hand takes hours and still doesn’t say who is stuck.',
    },
    instead: {
      title: 'It joins the tools you already use.',
      body: 'Keep them. Dripmetric reads each one and ties every visit, signup and payment to the same person, so the answer is in one place.',
    },
  },
  {
    id: 'honest',
    today: {
      title: 'Numbers move, and you can’t tell why.',
      body: 'A real drop and a quiet week look the same on a chart. So you worry about noise, or miss the one that matters.',
    },
    instead: {
      title: 'Numbers you can check.',
      body: 'Each step is compared with its own history. When too few people pass through, the map says so in grey. Every figure shows how it was counted.',
    },
  },
];

export interface Integration {
  id: string;
  /** What the connection does, from the founder's side. */
  role: string;
  tools: string[];
  /** A short condition, when there is one. */
  note?: string;
}

/**
 * "They collect, we connect" (docs/decisions.md). Only what is built and tested:
 *  - Stripe, read-only restricted key, 90 days of history (M15); DataFast website key,
 *    where each visitor came from (M25);
 *  - events from our snippet and server library, and from Segment, RudderStack and
 *    PostHog through their webhook destinations (packages/ingest/src/adapters, M12);
 *  - a person's page in PostHog or any tool with a page per user, a link built from the
 *    founder's template, shown only where names show: paid plans (M25);
 *  - messages by email, Slack or Discord (M10, M24);
 *  - the setup prompt for AI app builders (M12);
 *  - billing outside Stripe, sent as the catalog's billing events (source `billing`).
 * Names only, no logos: no third-party requests, and no implied partnership.
 */
export const INTEGRATIONS: Integration[] = [
  { id: 'reads', role: 'Reads, read-only', tools: ['Stripe', 'DataFast'] },
  {
    id: 'events',
    role: 'Takes your events from',
    tools: ['our snippet', 'Segment', 'RudderStack', 'PostHog'],
  },
  {
    id: 'person',
    role: 'Opens a person in',
    tools: ['PostHog', 'any tool with a page per user'],
    note: 'paid level',
  },
  { id: 'messages', role: 'Tells you in', tools: ['email', 'Slack', 'Discord'] },
  {
    id: 'builders',
    role: 'Sets up from',
    tools: ['Lovable', 'Bolt', 'Cursor'],
    note: 'a prompt we write',
  },
  {
    id: 'billing',
    role: 'Billing outside Stripe',
    tools: ['Paddle', 'Lemon Squeezy', 'Razorpay'],
    note: 'sent as events',
  },
];

export type StepState = 'fine' | 'worse' | 'few';

export interface MapStep {
  label: string;
  people: string;
  state: StepState;
  /** The stuck people and the money at stake, on the step that is worse than usual. */
  stuck?: { people: string; money: string };
}

/**
 * A SIMULATED journey map, shown labelled as one (CLAUDE.md rule 7). The three states
 * are the map's own (M21, M23); the steps are catalog events in plain words; the numbers
 * are made up and consistent (each step no larger than the one before it).
 */
export const MAP_SAMPLE: MapStep[] = [
  { label: 'Visited', people: '1,240', state: 'fine' },
  { label: 'Signed up', people: '212', state: 'fine' },
  { label: 'Activated', people: '96', state: 'fine' },
  {
    label: 'Checkout',
    people: '31',
    state: 'worse',
    stuck: { people: '8 stuck', money: '$472 at stake' },
  },
  { label: 'Paid', people: '14', state: 'few' },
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
 *  - setup: the snippet, the builder prompt (M12), the Stripe connector with a 90-day
 *    backfill (M15);
 *  - the map: the journey engine and its map (M20, M21, M23);
 *  - in time: moments (M22), the daily message on news only and the weekly message
 *    every Monday (M24).
 */
export const STEPS: Step[] = [
  {
    id: 'setup',
    when: 'Day one',
    title: 'Connect.',
    body: 'Paste one snippet, or give your AI app builder the prompt we write. Add a read-only Stripe key. Your last 90 days of payments arrive the same day.',
  },
  {
    id: 'map',
    when: 'Week one',
    title: 'See your map.',
    body: 'It fills in as your events arrive, and is worth reading after about a week.',
  },
  {
    id: 'in-time',
    when: 'From then on',
    title: 'Hear about it in time.',
    body: 'A message only when something needs you, and a summary every Monday.',
  },
];

export interface Doubt {
  id: string;
  q: string;
  a: string;
}

/**
 * The doubts a founder has before adding anything to their product, answered with what
 * the code enforces:
 *  - speed: the browser core is under 5 KB gzipped and the build fails past it
 *    (packages/sdk/build.mjs); sending is batched off the rendering path, every call is
 *    wrapped, requests time out after 3 seconds (packages/sdk/README.md, "Promises");
 *  - money: restricted keys only, a full secret key refused before it is stored (M15);
 *  - privacy: identity masked on the free level, server-side (M3, M23); connected keys
 *    stored encrypted (docs/security.md);
 *  - their users: nothing we run messages a client's users.
 */
export const DOUBTS: Doubt[] = [
  {
    id: 'speed',
    q: 'Will it slow my product down?',
    a: 'No. The browser code is under 5 KB, sends in small batches away from page rendering, and never throws an error into your app. If our servers are down, your pages don’t notice.',
  },
  {
    id: 'money',
    q: 'Can it touch my money?',
    a: 'No. We accept only a restricted, read-only Stripe key and refuse full secret keys. It can’t charge, refund or change a setting, and you can revoke it in Stripe at any time.',
  },
  {
    id: 'privacy',
    q: 'Are my customers’ details safe?',
    a: 'On the free level your customers are anonymous tags: names and emails never reach a page or a message. The keys you connect are stored encrypted.',
  },
  {
    id: 'users',
    q: 'Will you contact my users?',
    a: 'Never. Nothing we run emails or messages the people who use your product. Every message comes to you.',
  },
];

/**
 * What joining gets you, beside the form. Prices are not on the site until launch
 * (founder's call, 25 Nov 2026): only that the audit and the free level cost nothing.
 */
export const WAITLIST_POINTS: string[] = [
  'A free money audit: what last month cost you, by cause, from your own Stripe and events.',
  'The free level: where you leak and how much, at no cost.',
  'Invites go out in small groups. We email you when yours is ready.',
];
