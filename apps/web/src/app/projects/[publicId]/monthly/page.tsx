import Link from 'next/link';
import {
  can,
  entitlements,
  getMonthlyReport,
  listMonthlyReports,
  ownerEmails,
} from '@dripmetric/db';
import { previousMonthKey, type MonthlyReport } from '@dripmetric/engine';
import { withOwnedProject } from '@/lib/project-access';
import { MonthlyReportView } from '../../../monthly-report-view';
import { draftAction, noteAction, sendAction, shareOffAction } from './actions';

export const dynamic = 'force-dynamic';

/**
 * The monthly client report (M19): the worker drafts it at the start of the client's
 * month; the operator reads it here, adds a note, and sends it to the owner. Once
 * sent it is frozen; the share link can be turned off at any time.
 */

const NOTICES: Record<string, string> = {
  drafted: 'Drafted. Read it, add a note, then send it.',
  rebuilt: 'Rebuilt from today’s data.',
  noted: 'Note saved.',
  sent: 'Sent to the owner, with a read-only link they can forward.',
  shareoff: 'The share link is off. Anyone who had it now sees “not found”.',
};
const REFUSALS: Record<string, string> = {
  draft: 'That report has been sent; a sent report is never changed.',
  exists: 'That month already has a report.',
  early: 'That month is not over yet where the client is.',
  plan: 'The monthly report comes with the managed plan.',
  note: 'Only a draft takes a note, of at most 2,000 characters.',
  send: 'It was already sent, or the project has no owner to send it to.',
  share: 'Only someone on this project can turn the link off.',
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export default async function MonthlyPage({
  params,
  searchParams,
}: {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { publicId } = await params;
  const query = await searchParams;
  const now = new Date();
  const asked =
    typeof query['month'] === 'string' && MONTH.test(query['month']) ? query['month'] : null;

  const view = await withOwnedProject(publicId, async (db, project) => {
    const reports = await listMonthlyReports(db, now);
    const month = asked ?? reports[0]?.periodKey ?? null;
    return {
      project,
      entitled: can(await entitlements(db), 'monthly_report'),
      reports,
      selected: month ? await getMonthlyReport(db, month, now) : null,
      owners: await ownerEmails(db),
      lastMonth: previousMonthKey(now, project.timezone),
    };
  });

  const notice = Object.keys(NOTICES).find((key) => query[key] === '1');
  const refused = typeof query['refused'] === 'string' ? REFUSALS[query['refused']] : undefined;
  const selected = view.selected;

  return (
    <>
      <h1>Monthly report · {view.project.name}</h1>
      <p className="lede">
        What the client reads each month: money first, then what we changed and what happened.{' '}
        <Link href={`/projects/${publicId}/recommendations`}>Recommendations</Link> ·{' '}
        <Link href={`/projects/${publicId}/dashboard`}>Dashboard</Link>
      </p>
      {notice && <p className="note">{NOTICES[notice]}</p>}
      {refused && <p className="warn">{refused}</p>}

      {!view.entitled ? (
        <div className="card">
          <p>The monthly report comes with the managed plan.</p>
        </div>
      ) : (
        <div className="card">
          <h2>Draft a month</h2>
          <p className="note">
            Last month is drafted on its own each night once it is over. Draft an earlier month
            here, for example when a client joins mid-month.
          </p>
          <form action={draftAction}>
            <input type="hidden" name="publicId" value={publicId} />
            <label htmlFor="month">Month</label>
            <input
              id="month"
              name="month"
              type="month"
              defaultValue={view.lastMonth}
              max={view.lastMonth}
              required
            />
            <button type="submit">Draft it</button>
          </form>
        </div>
      )}

      {view.reports.length > 0 && (
        <p>
          {view.reports.map((r, index) => (
            <span key={r.periodKey}>
              {index > 0 && ' · '}
              <Link href={`/projects/${publicId}/monthly?month=${r.periodKey}`}>
                {r.periodKey} ({r.status === 'sent' ? 'sent' : 'draft'})
              </Link>
            </span>
          ))}
        </p>
      )}

      {selected && (
        <>
          <MonthlyReportView
            report={selected.content as MonthlyReport}
            note={selected.operatorNote}
          />

          {selected.status === 'draft' ? (
            <div className="card">
              <h2>Review and send</h2>
              <form action={noteAction}>
                <input type="hidden" name="publicId" value={publicId} />
                <input type="hidden" name="month" value={selected.periodKey} />
                <label htmlFor="note">A note to the client, shown first</label>
                <textarea
                  id="note"
                  name="note"
                  rows={4}
                  maxLength={2000}
                  defaultValue={selected.operatorNote ?? ''}
                  placeholder="What we did this month, in your own words."
                />
                <button type="submit" className="secondary">
                  Save the note
                </button>
              </form>
              <form action={draftAction}>
                <input type="hidden" name="publicId" value={publicId} />
                <input type="hidden" name="month" value={selected.periodKey} />
                <input type="hidden" name="rebuild" value="1" />
                <p className="note">
                  Drafted {selected.draftedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC.
                </p>
                <button type="submit" className="secondary">
                  Rebuild from today’s data
                </button>
              </form>
              <form action={sendAction}>
                <input type="hidden" name="publicId" value={publicId} />
                <input type="hidden" name="month" value={selected.periodKey} />
                <p>
                  Goes to{' '}
                  {view.owners.length === 0
                    ? 'nobody yet: the project has no owner'
                    : view.owners.join(', ')}
                  , once. It cannot be changed after.
                </p>
                <button type="submit" disabled={view.owners.length === 0}>
                  Send it
                </button>
              </form>
            </div>
          ) : (
            <div className="card">
              <p>
                Sent {selected.sentAt?.toISOString().slice(0, 10)} to {selected.recipients}{' '}
                {selected.recipients === 1 ? 'person' : 'people'}.{' '}
                {selected.shareActive
                  ? `The read-only link works until ${selected.shareExpiresAt?.toISOString().slice(0, 10)}.`
                  : 'The read-only link is off.'}
              </p>
              {selected.shareActive && (
                <form action={shareOffAction}>
                  <input type="hidden" name="publicId" value={publicId} />
                  <input type="hidden" name="month" value={selected.periodKey} />
                  <button type="submit" className="secondary">
                    Turn the link off
                  </button>
                </form>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
