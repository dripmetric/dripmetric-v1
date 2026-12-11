import { ASSURANCES, STEPS } from '@/content/site';

/**
 * How it runs, top to bottom like a trace on the map: what the founder does on day one,
 * what they see in week one, what arrives from then on. Only the first step needs them.
 * Under the steps, the three doubts in a few words each; the FAQ answers them in full.
 *
 * `pnpm site:check` reads this file for event names in quotes and fails on one that is
 * not in the catalog; this section names no events.
 */
export function HowItWorks() {
  return (
    <section className="section" id="how-it-works" aria-labelledby="how-title">
      <div className="wrap split">
        <header className="split__head">
          <h2 id="how-title" className="h2">
            How it works
          </h2>
          <p className="lede">Only the first step needs you.</p>
        </header>
        <div className="split__body">
          <ol className="timeline">
            {STEPS.map((step, index) => (
              <li className="timeline__item" key={step.id} id={`step-${step.id}`}>
                <span className="timeline__node num" aria-hidden="true">
                  {index + 1}
                </span>
                <p className="timeline__when">{step.when}</p>
                <h3 className="timeline__title">{step.title}</h3>
                <p className="timeline__body">{step.body}</p>
              </li>
            ))}
          </ol>
          <ul className="assure">
            {ASSURANCES.map((item) => (
              <li key={item.id} id={`assure-${item.id}`}>
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
                {item.text}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
