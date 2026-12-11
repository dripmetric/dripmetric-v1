import { Brand } from '@/components/ui/brand';
import { withBase } from '@/lib/paths';

/** The id of the waitlist form at the end of the home page: every call to action lands on it. */
export const WAITLIST_ID = 'waitlist';

/**
 * The brand on the left, three places on the home page on the right, and nothing else:
 * the founder took the button out of the bar (11 Dec 2026), since the hero form and the
 * waitlist section carry the one action. The guides live in the footer, so the bar stays
 * about the product. The links stay on a phone too, smaller, so the bar is never empty;
 * below 380px Security gives way (the footer links it).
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
              <li className="site-nav__roomy">
                <a href={withBase('/security')}>Security</a>
              </li>
              <li>
                <a href={withBase('/#faq')}>FAQ</a>
              </li>
            </ul>
          </nav>
        ) : null}
      </div>
    </header>
  );
}
