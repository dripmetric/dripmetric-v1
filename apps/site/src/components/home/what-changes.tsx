import { CONTRASTS, WORKS_WITH } from '@/content/site';

/**
 * The problem and the answer, five lines (founder's call, 11 Dec 2026): each line is
 * today on the left and the answer on the right, and the "+" opens the detail of both.
 * Native <details>, so it works without JavaScript and the text is in the HTML whether
 * open or closed. Then one quiet line on the tools, with two names only.
 */
export function WhatChanges() {
  return (
    <section className="section" id="what-changes" aria-labelledby="changes-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="changes-title" className="h2">
            What it costs you today, and what changes.
          </h2>
        </header>
        <div className="rows">
          <p className="rows__head" aria-hidden="true">
            <span>Today</span>
            <span>With Dripmetric</span>
          </p>
          {CONTRASTS.map((row, index) => (
            <details className="row" key={row.id} id={`changes-${row.id}`}>
              <summary className="row__summary">
                <span className="row__n num" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span className="row__today">{row.today}</span>
                <span className="row__instead">
                  <span className="visually-hidden">With Dripmetric: </span>
                  {row.instead}
                </span>
                <span className="row__toggle" aria-hidden="true" />
              </summary>
              <div className="row__more">
                <p className="row__today-more">
                  <span className="row__label">Today</span>
                  {row.todayMore}
                </p>
                <p className="row__instead-more">
                  <span className="row__label">With Dripmetric</span>
                  {row.insteadMore}
                </p>
              </div>
            </details>
          ))}
        </div>
        <p className="works-with">
          Works with <strong>{WORKS_WITH[0]}</strong> and <strong>{WORKS_WITH[1]}</strong>, beside
          the tools you already use.
        </p>
      </div>
    </section>
  );
}
