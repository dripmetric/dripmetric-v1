/**
 * Who the service is for, and who it is not for, said plainly (the guide, "Positioning"
 * and §6 before launch). This is the section that becomes the price cards at launch;
 * until then no price, plan name or Offer markup appears anywhere (founder's call,
 * 18 Nov 2026). The revenue band is the guide's: from $1,000 to $50,000 a month.
 */
const FOR_YOU = [
  'You sell self-serve, and customers pay in a checkout.',
  'You make between $1,000 and $50,000 a month.',
  'Nobody on the team has time to watch the numbers.',
];
const NOT_FOR_YOU = [
  'Your deals close on sales calls.',
  'Nobody pays yet, so there is no money to audit.',
  'You want an analytics tool to explore yourself.',
];

export function Fit() {
  return (
    <section className="section section--alt" id="who-its-for" aria-labelledby="fit-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="fit-title" className="h2">
            Built for self-serve SaaS on Stripe.
          </h2>
        </header>
        <div className="fit">
          <div className="fit__col fit__col--yes">
            <h3 className="fit__title">It’s for you if</h3>
            <ul>
              {FOR_YOU.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
          <div className="fit__col fit__col--no">
            <h3 className="fit__title">It isn’t, if</h3>
            <ul>
              {NOT_FOR_YOU.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
        <p className="fit__also">
          If it isn’t for you, we’ll say so before your audit. Prefer to look for yourself? The free
          level shows where you leak and how much, at no cost.
        </p>
      </div>
    </section>
  );
}
