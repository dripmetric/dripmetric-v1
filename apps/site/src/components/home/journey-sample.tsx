import { MAP_NEWS, MAP_SAMPLE, type StepState } from '@/content/site';

const STATE_WORDS: Record<StepState, string> = {
  fine: 'fine',
  worse: 'worse than usual',
  few: 'too few to tell',
};

/**
 * A SIMULATED journey map, labelled in its corner and its caption (CLAUDE.md rule 7).
 * The steps run left to right like the product's own map (M23), or top to bottom when
 * the box is narrow. Each step carries its state in words for screen readers and as a
 * shape, not only a colour, so the map still reads in greyscale. Under it, the one line
 * of news the daily message would send about it (M24).
 */
export function JourneySample() {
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
      <p className="journey__news">
        <span className="journey__dot" aria-hidden="true" />
        {MAP_NEWS}
      </p>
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
