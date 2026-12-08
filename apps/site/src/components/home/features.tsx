import { FEATURES } from '@/content/site';

/**
 * The report's parts, in the order the report gives them (packages/engine/src/reports/
 * monthly.ts, M19): the money first, then what changed, then what comes next. Its money
 * is by cause and in real amounts. The data-health part is the "Tracking you can trust"
 * tile, so it is not repeated here.
 */
const REPORT_PARTS = [
  'Money paid in',
  'Money lost, by cause',
  'What we changed and what happened',
  'Next month’s focus',
];

/**
 * What a client receives each month, as things they hold rather than features we
 * built (the guide, §4). The report is the largest tile, drawn as its own contents,
 * because it is the one thing that arrives whether or not anything went wrong. Each
 * line names its milestone in src/content/site.ts.
 */
export function Features() {
  const [report, ...rest] = FEATURES;
  return (
    <section className="section section--alt" id="each-month" aria-labelledby="features-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="features-title" className="h2">
            What you get each month.
          </h2>
        </header>
        <dl className="gets">
          {report ? (
            <div className="gets__item">
              <dt>{report.title}</dt>
              {/* Drawn above the title (CSS order), read after it. */}
              <dd className="gets__contents">
                <ol className="gets__parts" aria-label="What the monthly report contains">
                  {REPORT_PARTS.map((part) => (
                    <li key={part}>{part}</li>
                  ))}
                </ol>
              </dd>
              <dd>{report.body}</dd>
            </div>
          ) : null}
          {rest.map((feature) => (
            <div className="gets__item" key={feature.id}>
              <dt>{feature.title}</dt>
              <dd>{feature.body}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
