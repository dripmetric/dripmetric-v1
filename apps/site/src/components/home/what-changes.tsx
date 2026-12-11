import { CONTRASTS, INTEGRATIONS, MAP_SAMPLE, type StepState } from '@/content/site';
import { withBase } from '@/lib/paths';

const STATE_WORDS: Record<StepState, string> = {
  fine: 'fine',
  worse: 'worse than usual',
  few: 'too few to tell',
};

/**
 * A SIMULATED journey map, labelled twice (corner and caption). The steps run left to
 * right like the product's own map (M23); on a phone they run top to bottom. Each step
 * carries its state in words for screen readers and as a shape, not only a colour, so
 * the map still reads in greyscale.
 */
function MapSample() {
  return (
    <figure className="journey" aria-labelledby="journey-caption">
      <div className="journey__head">
        <p className="journey__title">Your journey · last 30 days</p>
        <p className="journey__sim">Simulated</p>
      </div>
      <ol className="journey__steps">
        {MAP_SAMPLE.map((step) => (
          <li className="journey__step" data-state={step.state} key={step.label}>
            <span className="journey__node" aria-hidden="true" />
            <span className="journey__label">{step.label}</span>
            <span className="journey__people num">{step.people}</span>
            <span className="visually-hidden">, {STATE_WORDS[step.state]}</span>
            {step.stuck ? (
              <span className="journey__stuck num">
                <span>{step.stuck.people}</span> <span>{step.stuck.money}</span>
              </span>
            ) : null}
          </li>
        ))}
      </ol>
      <ul className="journey__legend" aria-hidden="true">
        <li data-state="fine">Fine</li>
        <li data-state="worse">Worse than usual</li>
        <li data-state="few">Too few to tell</li>
      </ul>
      <figcaption id="journey-caption" className="visually-hidden">
        A simulated journey map. Yours uses your own steps and your own numbers.
      </figcaption>
    </figure>
  );
}

/**
 * The problem and the answer, side by side: on the left what each leak costs today, in
 * money or in hours; on the right what the founder sees instead (src/content/site.ts,
 * CONTRASTS). On a phone each pair stacks, problem first. Then the tools it works with,
 * as names, because "they collect, we connect" is half the answer to the hours.
 */
export function WhatChanges() {
  return (
    <section className="section" id="what-changes" aria-labelledby="changes-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="changes-title" className="h2">
            What it costs you today, and what changes.
          </h2>
          <p className="lede">Every leak costs you money, or hours, usually both.</p>
        </header>
        <ol className="contrast">
          {CONTRASTS.map((row) => (
            <li className="contrast__row" key={row.id} id={`changes-${row.id}`}>
              <div className="contrast__side contrast__side--today">
                <p className="contrast__tag">Today</p>
                <h3 className="contrast__title">{row.today.title}</h3>
                <p>{row.today.body}</p>
              </div>
              <span className="contrast__arrow" aria-hidden="true">
                →
              </span>
              <div className="contrast__side contrast__side--instead">
                <p className="contrast__tag">With Dripmetric</p>
                <h3 className="contrast__title">{row.instead.title}</h3>
                <p>{row.instead.body}</p>
                {row.id === 'gap' ? <MapSample /> : null}
              </div>
            </li>
          ))}
        </ol>
        <div className="works-with">
          <h3 className="works-with__title">Works with what you already use.</h3>
          <dl className="works-with__list">
            {INTEGRATIONS.map((group) => (
              <div className="works-with__group" key={group.id}>
                <dt>{group.role}</dt>
                <dd>
                  <ul className="chips">
                    {group.tools.map((tool) => (
                      <li className="chip" key={tool}>
                        {tool}
                      </li>
                    ))}
                  </ul>
                  {group.note ? <span className="works-with__note">{group.note}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
          <p className="section__foot">
            Exactly what we read from Stripe, and why: <a href={withBase('/security')}>Security</a>.
          </p>
        </div>
      </div>
    </section>
  );
}
