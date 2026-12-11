import { CTA_LABEL, RESEARCH } from '@/content/site';
import { WAITLIST_ID } from './site-header';

/** The id of the hero's button, which the sticky phone bar watches. */
export const HERO_CTA_ID = 'hero-cta';

/**
 * The first screen: the pain a founder feels most, in their own words, then what
 * Dripmetric does about it, then one button. Under it, the evidence that it is not just
 * them: four outside findings, each with the number its source published and a link
 * (src/content/site.ts, RESEARCH). Money figures are red; the hours figure is ink.
 *
 * The headline is a general fact the findings back, then a question about the reader's
 * own product: no claim about their numbers that we cannot know.
 */
export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap">
        <div className="hero__inner">
          <h1 id="hero-title" className="display">
            Most signups <span className="hl">never pay.</span>{' '}
            <span className="display__turn">Can you see where yours stop?</span>
          </h1>
          <p className="lede">
            Between a visitor’s first visit and their first payment, people stall, cards fail and
            buyers go quiet. Your analytics shows clicks. Stripe shows payments. Nothing shows the
            gap. Dripmetric draws it as one map and puts a number on every leak.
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
        <div className="evidence" aria-labelledby="evidence-title">
          <h2 id="evidence-title" className="evidence__title">
            It isn’t only you. What the research says:
          </h2>
          <ul className="evidence__list">
            {RESEARCH.map((item) => (
              <li className="evidence__item" key={item.id} data-kind={item.kind}>
                <p className="evidence__figure num">{item.figure}</p>
                <p className="evidence__finding">{item.finding}</p>
                <p className="evidence__basis">
                  {item.basis}{' '}
                  <a href={item.source.url} rel="noopener">
                    {item.source.name}, {item.source.detail}
                  </a>
                </p>
              </li>
            ))}
          </ul>
          <p className="evidence__foot">
            Industry figures, not ours. Yours are counted from your own data, with the sum beside
            every number.
          </p>
        </div>
      </div>
    </section>
  );
}
