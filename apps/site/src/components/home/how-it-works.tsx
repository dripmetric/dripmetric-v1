import { AUDIT_SAMPLE, STEPS } from '@/content/site';

/**
 * The money audit a founder opens in week one, filled with SIMULATED numbers and labelled
 * as such twice: in the corner and in the caption (CLAUDE.md rule 7; the guide, "Trust
 * and proof"). Its line labels and formulas are the money audit's own wording
 * (src/content/site.ts, AUDIT_SAMPLE), so it shows the real format without claiming a
 * real result. A table, so a screen reader hears each cause with its sum.
 */
function AuditSample() {
  return (
    <figure className="audit" aria-labelledby="audit-caption">
      <div className="audit__head">
        <p className="audit__title">Money audit · last 90 days</p>
        <p className="audit__sim">Simulated</p>
      </div>
      <table>
        <tbody>
          {AUDIT_SAMPLE.lines.map((line) => (
            <tr key={line.label}>
              <th scope="row">
                {line.label}
                <span className="audit__formula">
                  {line.formula} = {line.amount}
                </span>
              </th>
              <td className="num" data-kind={line.kind}>
                {line.amount}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Lost</th>
            <td className="num" data-kind="lost">
              {AUDIT_SAMPLE.lost}
            </td>
          </tr>
          <tr>
            <th scope="row">At risk</th>
            <td className="num">{AUDIT_SAMPLE.atRisk}</td>
          </tr>
        </tfoot>
      </table>
      <figcaption id="audit-caption">
        A simulated audit, in the format yours arrives in. Yours is counted from your own Stripe and
        your own events.
      </figcaption>
    </figure>
  );
}

/**
 * The answer, step by step: what the founder does on day one, what they see in week
 * one, and what arrives from then on. Only the first step needs them (the guide, §3).
 * The timing is what the product does: Stripe history on the first day, a map worth
 * reading after about a week of product events, then the daily and weekly messages.
 */
export function HowItWorks() {
  return (
    <section className="section" id="how-it-works" aria-labelledby="how-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="how-title" className="h2">
            Three steps. Only the first one needs you.
          </h2>
          <p className="lede">
            Analytics tools give you a dashboard and a weekend of setup. You wanted the answer:
            where the money goes, and who is stuck right now.
          </p>
        </header>
        <div className="how">
          <ol className="timeline">
            {STEPS.map((step) => (
              <li className="timeline__step" key={step.id} id={`step-${step.id}`}>
                <p className="timeline__when">{step.when}</p>
                <h3 className="timeline__title">{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
          <AuditSample />
        </div>
      </div>
    </section>
  );
}
