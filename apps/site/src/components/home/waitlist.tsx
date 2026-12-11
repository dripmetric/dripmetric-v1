import Link from 'next/link';
import { SignupForm } from '@/components/signup-form';
import { CTA_LABEL, SITE } from '@/content/site';
import { WAITLIST_ID } from './site-header';

/**
 * The ask, once more, on its own: a heading, one line, the form. Every "Join the
 * waitlist" link on the site lands here.
 */
export function Waitlist() {
  return (
    <section className="section section--tight" id="join" aria-labelledby="join-title">
      <div className="wrap">
        <div className="join">
          <h2 id="join-title" className="h2">
            See where your signups drop.
          </h2>
          <p className="lede">Invites go out in small groups.</p>
          <SignupForm
            source="final"
            id={WAITLIST_ID}
            endpoint={SITE.waitlistEndpoint}
            contactEmail={SITE.contactEmail}
            label={CTA_LABEL}
            noteId="waitlist-note"
            compact
          >
            <p className="signup__fine" id="waitlist-note">
              Free to join.{' '}
              <Link prefetch={false} href="/privacy">
                Privacy
              </Link>
            </p>
          </SignupForm>
        </div>
      </div>
    </section>
  );
}
