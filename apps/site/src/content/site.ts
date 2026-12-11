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
 * product most consistently describes itself (apps/site/LAUNCH.md §4). Since 11 Dec 2026
 * it leads with where signups drop, not with "revenue leaks" (founder's call: "we have a
 * bit moved past the revenue leaks thing").
 */
export const DEFINITION =
  'Dripmetric shows founders of self-serve SaaS where their signups drop before they pay.';

/** What it does, in one sentence after the definition. Same words everywhere. */
export const DEFINITION_MORE =
  'It joins your product’s events and your Stripe account, read-only, into one map from first visit to renewal, marks the steps where people stop and what that costs, and tells you when something needs you.';

/**
 * The one action on the site, worded the same everywhere it appears. The money audit is
 * no longer offered on the site (founder's call, 11 Dec 2026: "get rid of free money
 * audit currently"), so the action says only what it does.
 */
export const CTA_LABEL = 'Join the waitlist';

export interface Source {
  /** Who published it, and when, as the page shows it. */
  name: string;
  url: string;
}

export interface Finding {
  id: string;
  /** The figure, as the page shows it large. */
  figure: string;
  /** What the figure counts, in a few words a founder can repeat. */
  finding: string;
  /** The published number the figure comes from, so the arithmetic is visible. */
  basis?: string;
  source: Source;
}

/**
 * The evidence under the headline: why "you can't see where your signups drop" is not
 * one founder's bad month. Third-party numbers, never Dripmetric data, each read at its
 * source on 11 Dec 2026 (founder's call, 21 Nov 2026: outside research, not our own
 * examples). Two figures are the complement of what the source publishes, and the page
 * prints the published number beside them, so anyone can check the subtraction:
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
    finding: 'of free signups don’t pay within six months',
    basis: 'Median conversion 8%',
    source: {
      name: 'ChartMogul, 2026',
      url: 'https://chartmogul.com/reports/saas-conversion-report/',
    },
  },
  {
    id: 'activation',
    figure: '62.5%',
    finding: 'of new users never activate',
    basis: 'Average activation 37.5%',
    source: { name: 'Userpilot, 2025', url: 'https://userpilot.com/saas-product-metrics/' },
  },
  {
    id: 'failed-payments',
    figure: '22%',
    finding: 'of SaaS churn is a failed card, not a choice',
    source: {
      name: 'Churnkey, Stripe data, 2025',
      url: 'https://churnkey.co/blog/involuntary-churn-benchmarks/',
    },
  },
  {
    id: 'hours',
    figure: '10 hrs',
    finding: 'a week on manual data analysis',
    basis: '500 US businesses',
    source: {
      name: 'Mailchimp, 2026',
      url: 'https://mailchimp.com/business-owners-ai-survey/',
    },
  },
];

export interface Contrast {
  id: string;
  /** Today, in one line: the problem as the founder lives it. */
  today: string;
  /** With Dripmetric, in one line. */
  instead: string;
  /** What it costs today, behind the "+". */
  todayMore: string;
  /** How it works instead, behind the "+". */
  insteadMore: string;
}

/**
 * Five lines, each a problem on the left and the answer on the right, with the detail
 * behind a "+" (founder's call, 11 Dec 2026: "just 5 lines with expandable + sign").
 * Every answer is a built, tested part of the product:
 *  - the path: the journey engine and its map (M20, M21, M23), with the step states
 *    fine / worse than usual / too few to tell (M21);
 *  - the tools: Stripe read-only (M15), DataFast (M25), the Segment, RudderStack and
 *    PostHog adapters (M12), all joined on the person (M5);
 *  - in time: moments (M22) and the daily message on news only (M24);
 *  - likely buyers: the buying-intent score (M6) and the high-intent-quiet leak alert;
 *  - honest numbers: each step against its own history, the working beside each figure
 *    (M16, M21).
 * The "today" side describes the founder's situation, never a made-up user.
 */
export const CONTRASTS: Contrast[] = [
  {
    id: 'path',
    today: 'You see signups and payments, not the path between.',
    instead: 'One map of your journey, every drop marked.',
    todayMore:
      'Onboarding, trials and checkout happen out of sight. Everyone who stalls there is a payment that never arrives.',
    insteadMore:
      'Your own steps, from first visit to renewal. Each is marked fine, worse than usual or too few to tell, with the people stuck there and the money at stake.',
  },
  {
    id: 'tools',
    today: 'Four tabs and a spreadsheet to answer one question.',
    instead: 'One place that joins the tools you already use.',
    todayMore:
      'Stripe for money, one tool for clicks, another for traffic. Joining them by hand takes hours, every week.',
    insteadMore:
      'Keep them. Dripmetric reads each one and ties every visit, signup and payment to the same person.',
  },
  {
    id: 'in-time',
    today: 'A card fails, and you hear about it weeks later.',
    instead: 'A short message by the next evening.',
    todayMore:
      'Stripe retries quietly. You notice when the monthly number dips, after the moment to act has passed.',
    insteadMore:
      'When a card fails or a step gets worse, you are told what happened and what it is worth. Quiet days send nothing.',
  },
  {
    id: 'buyers',
    today: 'Likely buyers go quiet, and nobody notices.',
    instead: 'Told when someone close to paying stalls.',
    todayMore:
      'In a crowd of signups, the few close to paying look like everyone else, until they are gone.',
    insteadMore:
      'Every person gets a buying-intent score from what they do in your product, and an alert goes out when a likely buyer goes quiet.',
  },
  {
    id: 'honest',
    today: 'Numbers move, and you can’t tell if it matters.',
    instead: 'Each step checked against its own history.',
    todayMore:
      'A real drop and a quiet week look the same on a chart, so you chase noise or miss the drop that matters.',
    insteadMore:
      'When too few people pass through a step, the map says so instead of guessing. Every figure shows how it was counted.',
  },
];

/**
 * The tools, in one line with two names (founder's call, 11 Dec 2026: "generalize it all
 * by only using 1-2 famous names"). Both are built: Stripe read with a restricted key
 * (M15); PostHog events through its webhook destination (M12) and person links (M25).
 * The full list lives on /docs and /security. Names only, no logos.
 */
export const WORKS_WITH = ['Stripe', 'PostHog'] as const;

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
    stuck: { people: '8 stuck', money: '$472' },
  },
  { label: 'Paid', people: '14', state: 'few' },
];

/** The sample map's one line of news, in the daily message's own shape (M24). */
export const MAP_NEWS = 'Checkout is worse than usual: 8 stuck, $472 at stake.';

export interface Step {
  id: string;
  /** When it happens, from the founder's side. */
  when: string;
  title: string;
  body: string;
}

/**
 * How it runs, from the founder's side, top to bottom. Only the first step needs them.
 *  - connect: the snippet, the builder prompt (M12), the Stripe connector (M15);
 *  - the map: the 90-day Stripe backfill (M15), the journey engine and its map (M20,
 *    M21, M23);
 *  - in time: moments (M22), the daily message on news only, the weekly one on Monday
 *    (M24).
 */
export const STEPS: Step[] = [
  {
    id: 'connect',
    when: 'Day one',
    title: 'Connect',
    body: 'Paste one snippet, or hand your AI app builder our prompt. Add a read-only Stripe key.',
  },
  {
    id: 'map',
    when: 'Week one',
    title: 'See your map',
    body: 'Your last 90 days of payments arrive on day one. The map fills in as events come in.',
  },
  {
    id: 'in-time',
    when: 'From then on',
    title: 'Hear about it in time',
    body: 'A message only when something needs you, and a summary every Monday.',
  },
];

/**
 * The three doubts a founder has before adding anything to a live product, in a few
 * words each beside the steps; the FAQ answers them in full. What the code enforces:
 *  - speed: the browser core is under 5 KB gzipped and the build fails past it
 *    (packages/sdk/build.mjs); it batches off the rendering path and never throws;
 *  - money: restricted keys only, a full secret key refused before it is stored (M15);
 *  - their users: nothing we run messages a client's users.
 */
export const ASSURANCES: { id: string; text: string }[] = [
  { id: 'speed', text: 'Under 5 KB, never blocks a page' },
  { id: 'money', text: 'Read-only Stripe key' },
  { id: 'users', text: 'Never contacts your users' },
];
