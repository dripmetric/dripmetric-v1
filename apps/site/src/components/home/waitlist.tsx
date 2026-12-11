import Link from 'next/link';
import { SignupForm } from '@/components/signup-form';
import { CTA_LABEL, SITE, WAITLIST_POINTS } from '@/content/site';
import { WAITLIST_ID } from './site-header';

/**
 * The waitlist, as a column of its own: what joining gets you on one side, the form on
 * the other. Every "Get your free money audit" on the site lands on the form. The note
 * under it says plainly what pressing the button does: it puts you on the waitlist, and
 * the audit is set up when you are invited. No date and no promise of when.
 */
export function Waitlist() {
  return (
    <section className="section" id="join" aria-labelledby="join-title">
      <div className="wrap">
        <div className="join">
          <div className="join__copy">
            <p className="label">Join the waitlist</p>
            <h2 id="join-title" className="h2">
              See what last month cost you.
            </h2>
            <ul className="join__points">
              {WAITLIST_POINTS.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </div>
          <div className="join__form">
            <SignupForm
              source="final"
              id={WAITLIST_ID}
              endpoint={SITE.waitlistEndpoint}
              contactEmail={SITE.contactEmail}
              label={CTA_LABEL}
              noteId="waitlist-note"
            >
              <p className="signup__fine" id="waitlist-note">
                This puts you on the waitlist. Nothing to pay.{' '}
                <Link prefetch={false} href="/privacy">
                  Privacy
                </Link>
                . Questions? <a href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a>
              </p>
            </SignupForm>
          </div>
        </div>
      </div>
    </section>
  );
}
