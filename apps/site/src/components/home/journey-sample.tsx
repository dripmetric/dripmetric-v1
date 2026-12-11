import type { CSSProperties } from 'react';
import { MAP_ALERT, MAP_SAMPLE } from '@/content/site';

const MOST = Math.max(...MAP_SAMPLE.map((step) => step.people));

/** The trace into a step, in pixels: wide where many people pass, thin where few do. */
function traceWidth(people: number): string {
  return `${(2 + 6 * (people / MOST) ** 0.4).toFixed(1)}px`;
}

/**
 * A SIMULATED journey map, labelled "Sample data" in its corner and in its caption
 * (CLAUDE.md rule 7). Drawn like the board the product's map is (the founder's brief:
 * left to right, a circuit, good and bad in their own colours): one trace that narrows
 * as people drop, a pad at each step, a short exit under each, and the one step that is
 * worse than usual routed out in red to what it costs. On a narrow screen the same steps
 * run top to bottom. The words are HTML, not SVG text, so they stay sharp and readable on
 * a phone; the drawing is CSS and decorative.
 */
export function JourneySample() {
  return (
    <figure className="board" aria-labelledby="board-caption">
      <div className="board__head">
        <p className="board__title">
          Your journey <span>· last 30 days</span>
        </p>
        <p className="board__tag">Sample data</p>
      </div>
      <ol className="board__steps">
        {MAP_SAMPLE.map((step) => (
          <li
            className="board__step"
            data-state={step.state}
            key={step.label}
            style={{ '--w': traceWidth(step.people) } as CSSProperties}
          >
            <span className="board__label">{step.label}</span>
            <span className="board__count num">{step.people.toLocaleString('en-US')}</span>
            <span className="board__pad" aria-hidden="true" />
            {step.state === 'worse' ? (
              <span className="board__alert">
                <strong>{MAP_ALERT.title}</strong>
                <span className="num">{MAP_ALERT.detail}</span>
              </span>
            ) : null}
          </li>
        ))}
      </ol>
      <figcaption id="board-caption" className="visually-hidden">
        A sample journey map with simulated numbers. Yours uses your own steps and your own numbers.
      </figcaption>
    </figure>
  );
}
