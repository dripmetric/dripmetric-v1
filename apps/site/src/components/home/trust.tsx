import type { ReactNode } from 'react';
import { TRUST } from '@/content/site';
import { withBase } from '@/lib/paths';

/** One small line drawing per promise. Decorative: the words carry the meaning. */
const ICONS: Record<string, ReactNode> = {
  // A key.
  'read-only': (
    <>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M10.7 12.3 20 3M16 7l3 3M14 9l2 2" />
    </>
  ),
  // A face behind a mask: identities stay hidden on the free level.
  masked: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.5 10h17M8 10v2.5M16 10v2.5" />
    </>
  ),
  // A closed envelope, struck through.
  'hands-off': (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6 8.5 7 8.5-7M3 21 21 3" />
    </>
  ),
  // A sum.
  shown: <path d="M18 4H6l7 8-7 8h12" />,
};

/**
 * The question every founder has before handing over a Stripe key, answered before it
 * is asked (the guide, §5). Every line is enforced by the product; /security has the
 * eight Stripe permissions and what each is used for.
 */
export function Trust() {
  return (
    <section className="section" id="trust" aria-labelledby="trust-title">
      <div className="wrap">
        <header className="section-head">
          <h2 id="trust-title" className="h2">
            Your data, your Stripe, your customers.
          </h2>
        </header>
        <dl className="trust">
          {TRUST.map((item) => (
            <div className="trust__item" key={item.id}>
              <span className="trust__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false">
                  {ICONS[item.id]}
                </svg>
              </span>
              <dt>{item.title}</dt>
              <dd>{item.body}</dd>
            </div>
          ))}
        </dl>
        <p className="section__foot">
          <a href={withBase('/security')}>Exactly what we read from Stripe, and why</a>
        </p>
      </div>
    </section>
  );
}
