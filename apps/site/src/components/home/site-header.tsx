import { Brand } from '@/components/ui/brand';
import { CTA_LABEL } from '@/content/site';
import { withBase } from '@/lib/paths';

/** The id of the waitlist form at the end of the home page: every call to action lands on it. */
export const WAITLIST_ID = 'waitlist';

/**
 * The brand on the left, three places on the home page in the middle, the one action on
 * the right. The guides are not here: they live in the footer (11 Dec 2026), so the bar
 * stays about the product. On a phone the links give way and the button stays, so the
 * action is one tap away on every screen.
 */
export function SiteHeader({ nav = true }: { nav?: boolean }) {
  return (
    <header className="site-header">
      <div className="wrap site-header__inner">
        <Brand />
        {nav ? (
          <nav className="site-nav" aria-label="Main">
            <ul>
              <li>
                <a href={withBase('/#how-it-works')}>How it works</a>
              </li>
              <li>
                <a href={withBase('/security')}>Security</a>
              </li>
              <li>
                <a href={withBase('/#faq')}>FAQ</a>
              </li>
            </ul>
          </nav>
        ) : null}
        <a
          className="btn btn--primary btn--sm site-header__cta"
          href={withBase(`/#${WAITLIST_ID}`)}
        >
          {CTA_LABEL}
        </a>
      </div>
    </header>
  );
}
