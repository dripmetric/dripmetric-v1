import type { Metadata } from 'next';
import { SITE } from '@/content/site';

/**
 * The home page's search result (docs/seo/2026-12-08/page-structure.md, "Title and
 * description"): the brand, then the category in the words a founder searches for
 * ("revenue leak", "audit", "Stripe"), then the offer that is true today (the audit is
 * free). The description opens with the sourced figure the hero is built on and says
 * what is read, what is found and that we do the work. Under 160 characters. The JSON-LD
 * WebPage node uses the same two strings.
 */
export const HOME_TITLE = 'Dripmetric — Free revenue-leak audit for SaaS on Stripe';
export const HOME_DESCRIPTION =
  'Failed cards are 22% of SaaS churn. Dripmetric reads your Stripe, read-only, and your product events, prices every leak and works with you monthly to stop it.';

/** What a shared link shows: the hook, not the category. */
export const SHARE_TITLE = '22% of SaaS churn isn’t customers leaving. It’s cards failing.';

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
      alt: 'Dripmetric: 22% of SaaS churn isn’t customers leaving, it’s cards failing. A free revenue-leak audit for SaaS on Stripe.',
    },
  ],
};
