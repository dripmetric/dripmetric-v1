import Link from 'next/link';
import { Brand } from '@/components/ui/brand';
import { DEFINITION, SITE } from '@/content/site';
import { withBase } from '@/lib/paths';

/**
 * The definition, then three short lists. The guides live here rather than in the
 * header (11 Dec 2026): they stay published for search and answer engines without
 * competing with the one action.
 */
export function SiteFooter({ full = true }: { full?: boolean }) {
  return (
    <footer className="site-footer">
      {full ? (
        <div className="wrap site-footer__grid">
          <div className="site-footer__brand">
            <Brand />
            <p>{DEFINITION}</p>
          </div>
          <nav aria-label="Product">
            <p className="site-footer__h">Product</p>
            <ul>
              <li>
                <a href={withBase('/#how-it-works')}>How it works</a>
              </li>
              <li>
                <a href={withBase('/security')}>Security</a>
              </li>
              <li>
                <a href={withBase('/docs')}>Setup</a>
              </li>
              <li>
                <a href={withBase('/#faq')}>FAQ</a>
              </li>
            </ul>
          </nav>
          <nav aria-label="Guides">
            <p className="site-footer__h">Guides</p>
            <ul>
              <li>
                <a href={withBase('/leaks')}>Where signups drop</a>
              </li>
              <li>
                <a href={withBase('/guides/trial-to-paid-conversion')}>Trial-to-paid benchmarks</a>
              </li>
              <li>
                <a href={withBase('/buying-intent')}>Buying-intent score</a>
              </li>
              <li>
                <a href={withBase('/compare/posthog')}>Dripmetric with PostHog</a>
              </li>
            </ul>
          </nav>
          <nav aria-label="Company">
            <p className="site-footer__h">Company</p>
            <ul>
              <li>
                <a href={withBase('/about')}>About</a>
              </li>
              <li>
                <a href={`mailto:${SITE.contactEmail}`}>Contact</a>
              </li>
              <li>
                <Link prefetch={false} href="/privacy">
                  Privacy
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      ) : null}
      <div className="wrap">
        <div className="site-footer__base">
          <p>© 2026 Dripmetric</p>
          {full ? (
            <p>
              Outside figures link to their source. The sample map is simulated. ·{' '}
              <a href={withBase('/guides')}>All guides</a> ·{' '}
              <a href={withBase('/llms.txt')}>llms.txt</a>
            </p>
          ) : (
            <p>
              <Link prefetch={false} href="/">
                Back to dripmetric.com
              </Link>
            </p>
          )}
        </div>
      </div>
    </footer>
  );
}
