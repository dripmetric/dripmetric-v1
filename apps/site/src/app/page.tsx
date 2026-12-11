import type { Metadata } from 'next';
import { Faq, HOME_FAQ } from '@/components/home/faq';
import { HERO_CTA_ID, Hero } from '@/components/home/hero';
import { HowItWorks } from '@/components/home/how-it-works';
import { SiteFooter } from '@/components/home/site-footer';
import { SiteHeader, WAITLIST_ID } from '@/components/home/site-header';
import { Waitlist } from '@/components/home/waitlist';
import { WhatChanges } from '@/components/home/what-changes';
import { MobileCta } from '@/components/mobile-cta';
import { CTA_LABEL, SITE } from '@/content/site';
import { HOME_DESCRIPTION, HOME_TITLE, OPEN_GRAPH, SHARE_TITLE } from '@/lib/metadata';
import { homeStructuredData, jsonLd } from '@/lib/structured-data';

export const metadata: Metadata = {
  title: { absolute: HOME_TITLE },
  description: HOME_DESCRIPTION,
  alternates: {
    canonical: SITE.homeUrl,
    types: { 'text/markdown': `${SITE.origin}/index.md` },
  },
  robots: { index: true, follow: true, 'max-image-preview': 'large' },
  openGraph: {
    ...OPEN_GRAPH,
    url: SITE.homeUrl,
    title: SHARE_TITLE,
    description: HOME_DESCRIPTION,
  },
};

/** Fully prerendered at build time: the HTML every crawler gets is the whole page. */
export const dynamic = 'force-static';

/**
 * One page, one story, one action, in the founder's order (11 Dec 2026):
 *   the pain        — Hero: most signups never pay, and you can't see where; four
 *                     outside findings under it, money and hours
 *   what changes    — WhatChanges: today vs with Dripmetric, left and right, and the
 *                     tools it works with
 *   the process     — HowItWorks: three steps, then the doubts (speed, Stripe, privacy,
 *                     your users)
 *   the ask         — Waitlist: what joining gets you, and the form
 *   the last doubts — Faq
 * `pnpm site:check` holds it to 8 sections and 1,400 words, so depth goes on the linked
 * pages and never back onto this one.
 */
export default function HomePage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(homeStructuredData(HOME_FAQ)) }}
      />
      <SiteHeader />
      <main id="main">
        <Hero />
        <WhatChanges />
        <HowItWorks />
        <Waitlist />
        <Faq />
      </main>
      <SiteFooter />
      <MobileCta heroFormId={HERO_CTA_ID} finalFormId={WAITLIST_ID} label={CTA_LABEL} />
    </>
  );
}
