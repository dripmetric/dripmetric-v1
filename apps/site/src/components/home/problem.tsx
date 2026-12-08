import { RESEARCH } from '@/content/site';
import { withBase } from '@/lib/paths';

/** The drop from the mark, on the line the money runs down. Decorative. */
function Drop() {
  return (
    <svg className="ledger__drop" viewBox="0 0 20 26" aria-hidden="true" focusable="false">
      <path d="M10 1C10 1 1 11.6 1 17a9 9 0 0 0 18 0C19 11.6 10 1 10 1z" />
    </svg>
  );
}

/**
 * The problem, as a ledger of the journey: before they activate, before they pay,
 * after they pay. Each row is an outside figure, never Dripmetric data, with the number
 * its source published and a link to it (founder's call, 21 Nov 2026; the guide, §2).
 * Dark, so it reads as the part of the story that is going wrong; the light sections
 * after it are the answer.
 */
export function Problem() {
  return (
    <section className="section band" id="problem" aria-labelledby="problem-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="problem-title" className="h2">
            The money you lose, you mostly never see leave.
          </h2>
          <p className="lede">
            You can see signups. You can see Stripe. What happens between them, and what it costs,
            you can’t.
          </p>
        </header>
        <ol className="ledger">
          {RESEARCH.map((item) => (
            <li className="ledger__row" key={item.id}>
              <Drop />
              <p className="ledger__stage">{item.stage}</p>
              <p className="ledger__figure num">{item.figure}</p>
              <div>
                <p className="ledger__finding">{item.finding}</p>
                <p className="ledger__source">
                  {item.basis}{' '}
                  <a href={item.source.url} rel="noopener">
                    {item.source.name}, {item.source.detail}
                  </a>
                </p>
              </div>
            </li>
          ))}
        </ol>
        <p className="band__foot">
          Those are industry figures. Yours are counted from your own data, with the sum beside
          every number.
          <br />
          <a href={withBase('/leaks')}>Where revenue leaks, stage by stage</a>
        </p>
      </div>
    </section>
  );
}
