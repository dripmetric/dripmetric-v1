import type { Metadata } from 'next';
import { SITE } from '@/content/site';

/**
 * The home page's search result: the brand, then what it shows in the words a founder
 * searches for ("SaaS signups drop", "before they pay"). The description opens with the
 * hero's pain (founder's words, 11 Dec 2026) and says what is read and what is shown.
 * Under 160 characters. The JSON-LD WebPage node uses the same two strings, and the
 * title matches the home row in content/inventory.json.
 */
export const HOME_TITLE = 'Dripmetric — See where your SaaS signups drop before they pay';
export const HOME_DESCRIPTION =
  'Too many dashboards, no answer? Dripmetric joins your product events and Stripe, read-only, into one map of where signups drop and what it costs.';

/** What a shared link shows: the hero's headline, word for word. */
export const SHARE_TITLE =
  'Too many dashboards and tools, yet you fail to know where your signups drop';

/**
 * Open Graph fields every page shares.
 *
 * Next.js merges metadata shallowly: a page that sets `openGraph` replaces the layout's
 * whole `openGraph` object, image included. So each page spreads these in rather than
 * relying on the layout.
 */
export const OPEN_GRAPH: NonNullable<Metadata['openGraph']> = {
  type: 'website',
  siteName: SITE.name,
  locale: 'en_US',
  images: [
    {
      url: '/og.png',
      width: 1200,
      height: 630,
      alt: 'Dripmetric: too many dashboards and tools, yet you fail to know where your signups drop. One map from first visit to first payment.',
    },
  ],
};
