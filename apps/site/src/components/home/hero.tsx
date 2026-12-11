import { CTA_LABEL, HERO_SOURCE } from '@/content/site';
import { WAITLIST_ID } from './site-header';

/** The id of the hero's button, which the sticky phone bar watches. */
export const HERO_CTA_ID = 'hero-cta';

/**
 * The first screen: the most expensive leak a founder can name, with its source, then
 * what Dripmetric does about all of them, then one button.
 *
 * The headline is a published figure, not ours, so its source sits directly under it
 * (src/content/site.ts, HERO_SOURCE). The lede holds the definition an answer engine
 * should lift: the brand, what it reads, what it finds, and that we do the work. One
 * button, which goes to the waitlist at the end of the story rather than asking before
 * it is told. Nothing else on the first screen: no illustration, no sample numbers and
 * no row of reassurance ticks (the founder removed those on 21 Nov 2026).
 */
export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap hero__inner">
        <h1 id="hero-title" className="display">
          22% of SaaS churn isn’t customers leaving.{' '}
          <span className="display__turn">
            <span className="hl">It’s cards failing.</span>
          </span>
        </h1>
        <p className="hero__source">
          <a href={HERO_SOURCE.url} rel="noopener">
            {HERO_SOURCE.name}, {HERO_SOURCE.detail}
          </a>
        </p>
        <p className="lede">
          That’s the leak you can name. The rest goes quietly, somewhere between a visitor’s first
          visit and their renewal. Dripmetric reads your product’s events and your Stripe, draws
          your journey as one map, marks where buyers and payments slip away, and puts a number on
          each leak. When something new needs you, it tells you that evening.
        </p>
        <p className="hero__cta" id={HERO_CTA_ID}>
          <a className="btn btn--primary btn--lg" href={`#${WAITLIST_ID}`}>
            {CTA_LABEL}
            <span className="btn__arrow" aria-hidden="true">
              ↓
            </span>
          </a>
        </p>
      </div>
    </section>
  );
}
