import { FEATURES } from '@/content/site';

/**
 * The map's parts, left to right, as the map page draws them (apps/web/src/app/
 * projects/[publicId]/journey/map.tsx, M23): where people come from, your own steps,
 * then what happens to them after the first payment. The tracking-health part is the
 * "Tracking you can trust" tile, so it is not repeated here.
 */
const MAP_PARTS = [
  'Where your visitors come from',
  'Your own steps, in order',
  'Who is stuck, and who left',
  'Who pays, renews or cancels',
];

/**
 * What a founder holds once it runs, as things they use rather than features we built
 * (the guide, §4). The map is the largest tile, drawn as its own contents, because it
 * is the one page everything else links to. Each line names its milestone in
 * src/content/site.ts.
 */
export function Features() {
  const [map, ...rest] = FEATURES;
  return (
    <section className="section section--alt" id="what-you-get" aria-labelledby="features-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="features-title" className="h2">
            What you get.
          </h2>
        </header>
        <dl className="gets">
          {map ? (
            <div className="gets__item">
              <dt>{map.title}</dt>
              {/* Drawn above the title (CSS order), read after it. */}
              <dd className="gets__contents">
                <ol className="gets__parts" aria-label="What the map shows, left to right">
                  {MAP_PARTS.map((part) => (
                    <li key={part}>{part}</li>
                  ))}
                </ol>
              </dd>
              <dd>{map.body}</dd>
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
