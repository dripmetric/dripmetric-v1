import { isValidElement, type ReactNode } from 'react';
import { DEFINITION, DEFINITION_MORE, SITE } from '@/content/site';
import type { FaqItem } from '@/lib/markdown';
import { withBase } from '@/lib/paths';

interface Qa {
  id: string;
  q: string;
  a: ReactNode;
}

/**
 * The questions before someone joins, and the ones answer engines are asked about
 * Dripmetric (docs/seo/2026-12-08/page-structure.md, "Question map"). The doubts about
 * speed, Stripe, privacy and your users live here in full; the steps above carry them
 * in a few words (src/content/site.ts, ASSURANCES). Each answer starts with the answer,
 * then one reason, and stands alone with the product named. They are restated in
 * content/index.body.md for the Markdown copy.
 *
 * What the code enforces behind each doubt: the browser core is under 5 KB gzipped and
 * its build fails past it (packages/sdk/build.mjs), batches off the rendering path,
 * never throws and times out after 3 seconds; only restricted Stripe keys are accepted
 * (M15); identity is masked on the free level, server-side (M3, M23); connected keys
 * are stored encrypted (docs/security.md); nothing we run messages a client's users.
 *
 * The price answer says only what is decided: joining is free, there is a free level,
 * and paid prices come at launch. No amounts and no plan names (founder's call,
 * 18 Nov 2026).
 */
const FAQ: Qa[] = [
  {
    id: 'faq-what',
    q: 'What is Dripmetric?',
    a: `${DEFINITION} ${DEFINITION_MORE}`,
  },
  {
    id: 'faq-speed',
    q: 'Will it slow my product down?',
    a: 'No. The browser code is under 5 KB, sends in small batches away from page rendering, and never throws an error into your app. If our servers are down, your pages don’t notice.',
  },
  {
    id: 'faq-money',
    q: 'Can it touch my money?',
    a: 'No. Dripmetric accepts only a restricted, read-only Stripe key and refuses full secret keys. It can’t charge, refund or change a setting, and you can revoke the key in Stripe at any time.',
  },
  {
    id: 'faq-privacy',
    q: 'Are my customers’ details safe?',
    a: 'On the free level your customers are anonymous tags: names and emails never reach a page or a message. The keys you connect are stored encrypted.',
  },
  {
    id: 'faq-users',
    q: 'Will Dripmetric contact my users?',
    a: 'Never. Nothing Dripmetric runs emails or messages the people who use your product. Every message goes to you.',
  },
  {
    id: 'faq-who',
    q: 'Who is it for?',
    a: 'Founders of self-serve SaaS, where customers pay at a checkout. If your deals close on sales calls, or nobody pays yet, it isn’t for you yet.',
  },
  {
    id: 'faq-other-billing',
    q: 'I don’t use Stripe. Can I still use it?',
    a: 'Yes. Send payment events like any other event, from Paddle, Lemon Squeezy, Razorpay or your own billing. Stripe is the only billing system read directly today.',
  },
  {
    id: 'faq-posthog',
    q: 'Can I use it alongside PostHog or Mixpanel?',
    a: (
      <>
        Yes. Keep them for exploring your product. Dripmetric does one job beside them: it joins
        your product events with your payments and shows where people stop. PostHog sends its events
        to Dripmetric with no code; with any other tool, send the same events from the places you
        already track them. <a href={withBase('/compare/posthog')}>Dripmetric with PostHog</a>.
      </>
    ),
  },
  {
    id: 'faq-cost',
    q: 'How much does Dripmetric cost?',
    a: 'Joining the waitlist is free, and there is a free level. Prices for the paid plans are published at launch.',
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
      <div className="wrap split">
        <header className="split__head">
          <h2 id="faq-title" className="h2">
            FAQ
          </h2>
          <p className="faq__more">
            Something else? <a href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a>
          </p>
        </header>
        <div className="split__body faq__list">
          {FAQ.map((item) => (
            <details className="qa" id={item.id} key={item.id}>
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
