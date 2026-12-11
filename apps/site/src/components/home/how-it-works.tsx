import { DOUBTS, STEPS } from '@/content/site';

/**
 * How it runs, briefly: what the founder does on day one, what they see in week one, and
 * what arrives from then on. Only the first step needs them. Then the doubts a founder
 * has before adding anything to a live product, answered with what the code enforces
 * (src/content/site.ts, DOUBTS): speed first, because it is the first thing asked.
 *
 * `pnpm site:check` reads this file for event names in quotes and fails on one that is
 * not in the catalog; this section names no events.
 */
export function HowItWorks() {
  return (
    <section className="section section--alt" id="how-it-works" aria-labelledby="how-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="how-title" className="h2">
            How it works. Only the first step needs you.
          </h2>
        </header>
        <ol className="steps">
          {STEPS.map((step, index) => (
            <li className="steps__item" key={step.id} id={`step-${step.id}`}>
              <p className="steps__when">
                <span className="steps__n num" aria-hidden="true">
                  {index + 1}
                </span>
                {step.when}
              </p>
              <h3 className="steps__title">{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
        <div className="doubts">
          <h3 className="doubts__title">Before you ask.</h3>
          <dl className="doubts__list">
            {DOUBTS.map((doubt) => (
              <div className="doubts__item" key={doubt.id} id={`doubt-${doubt.id}`}>
                <dt>{doubt.q}</dt>
                <dd>{doubt.a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
