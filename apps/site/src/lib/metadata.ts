import type { Metadata } from 'next';
import { SITE } from '@/content/site';

/**
 * The home page's search result (docs/seo/2026-12-08/page-structure.md, "Title and
 * description"): the brand, then the category in the words a founder searches for
 * ("revenue leak", "audit", "Stripe"), then the offer that is true today (the audit is
 * free). The description opens with the sourced figure the hero is built on and says
 * what is read and what is shown. Under 160 characters. The hook follows the hero
 * (11 Dec 2026): most signups never pay, from the ChartMogul median the hero cites. The JSON-LD
 * WebPage node uses the same two strings.
 */
export const HOME_TITLE = 'Dripmetric — Free revenue-leak audit for SaaS on Stripe';
export const HOME_DESCRIPTION =
  'Most SaaS signups never pay. Dripmetric reads your Stripe, read-only, and your product events, maps your journey, and puts a number on every leak.';

/** What a shared link shows: the hook, not the category. */
export const SHARE_TITLE = 'Most signups never pay. Can you see where yours stop?';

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
      alt: 'Dripmetric: most signups never pay. Can you see where yours stop? A map of where a SaaS loses money, from first visit to payment.',
    },
  ],
};
