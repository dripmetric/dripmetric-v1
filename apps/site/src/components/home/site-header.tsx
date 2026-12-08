import { Brand } from '@/components/ui/brand';
import { CTA_LABEL } from '@/content/site';
import { withBase } from '@/lib/paths';

/** The id of the waitlist form at the end of the home page: every call to action lands on it. */
export const WAITLIST_ID = 'waitlist';

/**
 * The brand small on the left, four places to read more, and the one action. On a
 * phone the button gives way to the brand: the hero's own button and the sticky phone
 * bar carry the action there.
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
                <a href={withBase('/leaks')}>Where revenue leaks</a>
              </li>
              <li>
                <a href={withBase('/security')}>Security</a>
              </li>
              <li>
                <a href={withBase('/guides')}>Guides</a>
              </li>
              <li>
                <a href={withBase('/compare')}>Compare</a>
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
