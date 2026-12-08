import Link from 'next/link';
import { SignupForm } from '@/components/signup-form';
import { CTA_LABEL, SITE } from '@/content/site';
import { WAITLIST_ID } from './site-header';

/**
 * The end of the story, and the only form on the page: the waitlist. Every "Get your
 * free money audit" on the site lands here. The note under it says plainly what pressing
 * the button does: it puts you on the waitlist, and the audit is set up when you are
 * invited. No date and no promise of when.
 */
export function FinalCta() {
  return (
    <section className="cta-final band" aria-labelledby="cta-title">
      <div className="wrap cta-final__inner">
        <h2 id="cta-title" className="h2">
          See what last month cost you.
        </h2>
        <p className="lede">
          A free money audit, from your own Stripe and your own events. If there is nothing to find,
          we will tell you that too.
        </p>
        <SignupForm
          source="final"
          id={WAITLIST_ID}
          endpoint={SITE.waitlistEndpoint}
          contactEmail={SITE.contactEmail}
          label={CTA_LABEL}
          noteId="waitlist-note"
        >
          <p className="signup__fine" id="waitlist-note">
            This puts you on the waitlist. We invite founders in small groups and email you to set
            up your audit.{' '}
            <Link prefetch={false} href="/privacy">
              Privacy
            </Link>
            . Questions? <a href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a>
          </p>
        </SignupForm>
      </div>
    </section>
  );
}
