import { isValidElement, type ReactNode } from 'react';
import { DEFINITION, DEFINITION_MORE } from '@/content/site';
import type { FaqItem } from '@/lib/markdown';
import { withBase } from '@/lib/paths';

interface Qa {
  id: string;
  q: string;
  a: ReactNode;
}

/**
 * The last questions before someone joins, and the ones answer engines are asked about
 * Dripmetric (docs/seo/2026-12-08/page-structure.md, "Question map"). The doubts about
 * speed, Stripe, privacy and contacting users are answered in "Before you ask" above
 * (how-it-works.tsx), so they are not repeated here. Each answer starts with the answer,
 * then one reason, and stands alone with the product named. They are restated in
 * content/index.body.md for the Markdown copy.
 *
 * The price answer says only what is decided: the audit and the free level cost
 * nothing, and the paid plans' prices come at launch. No amounts and no plan names
 * (founder's call, 18 Nov 2026). Who it is for is the guide's fit (8 Dec 2026).
 */
const FAQ: Qa[] = [
  {
    id: 'faq-what',
    q: 'What is Dripmetric?',
    a: `${DEFINITION} ${DEFINITION_MORE}`,
  },
  {
    id: 'faq-who',
    q: 'Who is it for?',
    a: 'Founders of self-serve SaaS, where customers pay in a checkout, making roughly $1,000 to $50,000 a month. If your deals close on sales calls, or nobody pays yet, it isn’t for you yet.',
  },
  {
    id: 'faq-other-billing',
    q: 'I don’t use Stripe. Can I still use it?',
    a: 'Yes. You send payment events the same way as any other event, so Paddle, Lemon Squeezy, Razorpay or your own billing table all work. Stripe is the only billing system we read directly today.',
  },
  {
    id: 'faq-posthog',
    q: 'How is this different from PostHog or Mixpanel?',
    a: (
      <>
        Those are tools you build reports in yourself. Dripmetric reads your product and payment
        data together and draws the one map that shows where money is lost. Many founders keep their
        analytics tool, and it can send its events to us.{' '}
        <a href={withBase('/compare/posthog')}>Dripmetric vs PostHog</a>.
      </>
    ),
  },
  {
    id: 'faq-soon',
    q: 'How soon will I see something?',
    a: 'Your Stripe history from the last 90 days on the first day. A map worth reading once about a week of product events has come in.',
  },
  {
    id: 'faq-cost',
    q: 'How much does Dripmetric cost?',
    a: 'The money audit is free, and so is the free level. Prices for the paid plans are published at launch.',
  },
  {
    id: 'faq-join',
    q: 'What happens after I join the waitlist?',
    a: 'We invite founders in small groups and email you when yours is ready. Nothing is charged, and you can ask us to remove your address at any time.',
  },
];

/** The visible text of an answer, for the FAQPage JSON-LD: same words, no markup. */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return '';
}

/** The questions and answers exactly as shown, for structured data. */
export const HOME_FAQ: FaqItem[] = FAQ.map((item) => ({
  question: item.q,
  answer: textOf(item.a).replace(/\s+/g, ' ').trim(),
}));

/**
 * Native <details>: the answers are in the HTML whether open or closed, so nothing
 * depends on JavaScript. The FAQPage JSON-LD is built from HOME_FAQ, so it can only
 * describe what is on the page.
 */
export function Faq() {
  return (
    <section className="section" id="faq" aria-labelledby="faq-title">
      <div className="wrap faq">
        <header className="section-head">
          <h2 id="faq-title" className="h2">
            Questions founders ask.
          </h2>
        </header>
        <div className="faq__list">
          {FAQ.map((item, index) => (
            <details className="qa" id={item.id} key={item.id} open={index === 0}>
              <summary>
                <h3>{item.q}</h3>
              </summary>
              <p className="qa__a">{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
