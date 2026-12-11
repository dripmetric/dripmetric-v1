import type { Metadata } from 'next';
import { Faq, HOME_FAQ } from '@/components/home/faq';
import { Hero } from '@/components/home/hero';
import { HowItWorks } from '@/components/home/how-it-works';
import { SiteFooter } from '@/components/home/site-footer';
import { SiteHeader } from '@/components/home/site-header';
import { Waitlist } from '@/components/home/waitlist';
import { WhatChanges } from '@/components/home/what-changes';
import { SITE } from '@/content/site';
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
 * One page, one story, one action, in the founder's order, kept short on purpose
 * (11 Dec 2026, "keep it simple and concise"):
 *   the pain        — Hero: the headline, two lines, the form, the sample map; four
 *                     outside findings under it
 *   what changes    — WhatChanges: five lines, today and with Dripmetric, detail
 *                     behind a "+"; one line on the tools
 *   the process     — HowItWorks: three steps, top to bottom, and three doubts in a few
 *                     words
 *   the ask         — Waitlist: a heading, one line, the form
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
    </>
  );
}
