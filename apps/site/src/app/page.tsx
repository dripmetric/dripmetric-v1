import type { Metadata } from 'next';
import { Faq, HOME_FAQ } from '@/components/home/faq';
import { Features } from '@/components/home/features';
import { FinalCta } from '@/components/home/final-cta';
import { Fit } from '@/components/home/fit';
import { HERO_CTA_ID, Hero } from '@/components/home/hero';
import { HowItWorks } from '@/components/home/how-it-works';
import { Problem } from '@/components/home/problem';
import { SiteFooter } from '@/components/home/site-footer';
import { SiteHeader, WAITLIST_ID } from '@/components/home/site-header';
import { Trust } from '@/components/home/trust';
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
 * One page, one story, one action (the landing-page guide, 8 Dec 2026):
 *   the pain        — Hero: the most expensive leak a founder can name, with its source
 *   the problem     — Problem: where the rest goes, stage by stage, from outside research
 *   the answer      — HowItWorks: three steps, only the first needs you, and the audit
 *   what you hold   — Features: what arrives each month
 *   the objection   — Trust: is it safe to give them my Stripe?
 *   the fit         — Fit: who it is for, and who it is not for (prices at launch)
 *   the last doubts — Faq
 *   the ask         — FinalCta: the waitlist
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
        <Problem />
        <HowItWorks />
        <Features />
        <Trust />
        <Fit />
        <Faq />
        <FinalCta />
      </main>
      <SiteFooter />
      <MobileCta heroFormId={HERO_CTA_ID} finalFormId={WAITLIST_ID} label={CTA_LABEL} />
    </>
  );
}
