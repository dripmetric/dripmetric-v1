import { SignupForm } from '@/components/signup-form';
import { CTA_LABEL, RESEARCH, SITE } from '@/content/site';
import { JourneySample } from './journey-sample';

/** The id of the hero's form. */
export const HERO_FORM_ID = 'hero-waitlist';

/**
 * The first screen, in the founder's words (11 Dec 2026): the headline, two lines, the
 * form. The headline runs the full width in two clauses, the first in a lighter ink, so
 * the weight falls on "where your signups drop" without bold. Under it the page splits:
 * the two lines and the form on the left, the map the product draws on the right
 * (simulated, and labelled so). Under it, the research as four plain figures on a
 * rule: outside numbers, never ours, each linked to where it was published
 * (src/content/site.ts, RESEARCH).
 */
export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap">
        <div className="hero__grid">
          <h1 id="hero-title" className="display hero__title">
            <span className="display__quiet">Too many dashboards and tools,</span>{' '}
            <span className="display__main">yet you fail to know where your signups drop</span>
          </h1>
          <div className="hero__copy">
            <p className="lede hero__lede">
              Dripmetric joins your product events and Stripe into one map of where people stop, and
              what it costs you.
            </p>
            <SignupForm
              source="hero"
              id={HERO_FORM_ID}
              endpoint={SITE.waitlistEndpoint}
              contactEmail={SITE.contactEmail}
              label={CTA_LABEL}
              compact
            />
          </div>
          <div className="hero__visual">
            <JourneySample />
          </div>
        </div>

        <div className="facts" aria-labelledby="facts-title">
          <h2 id="facts-title" className="facts__title">
            Industry research, not our data
          </h2>
          <ul className="facts__list">
            {RESEARCH.map((item) => (
              <li className="facts__item" key={item.id}>
                <p className="facts__figure num">{item.figure}</p>
                <p className="facts__finding">{item.finding}</p>
                <p className="facts__source">
                  {item.basis ? <>{item.basis} · </> : null}
                  <a href={item.source.url} rel="noopener">
                    {item.source.name}
                  </a>
                </p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
