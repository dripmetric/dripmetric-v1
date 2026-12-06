import Link from 'next/link';
import { redirect } from 'next/navigation';
import { formatMoney } from '@dripmetric/engine';
import { loadPortfolio } from '@dripmetric/ingest';
import { MANAGED_HOURS_CAP_MINUTES } from '@dripmetric/db';
import { currentUser } from '@/lib/auth';
import { startClientAction } from './actions';

export const dynamic = 'force-dynamic';

/**
 * The portfolio (M17): every client on one screen, so one operator can see where to
 * look today — money at stake, what is not ready, what is broken, and the month's time
 * against the cap. Only projects this person is on are listed, each read in its own
 * scope.
 */
export default async function PortfolioPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await currentUser();
  if (!user) redirect('/login');
  const query = await searchParams;
  const rows = await loadPortfolio(user.id, new Date());

  return (
    <>
      <h1>Portfolio</h1>
      <p className="lede">
        Every project you are on. <Link href="/">All projects</Link>
      </p>
      {query['refused'] === 'start' && (
        <p className="warn">A client needs a name and a real email address.</p>
      )}
      {query['refused'] === 'backups' && (
        <p className="warn">
          Client projects are switched off until backups are confirmed (BACKUPS_CONFIRMED=true).
        </p>
      )}
      {query['refused'] === 'limit' && (
        <p className="warn">That is a lot of new projects for one day. Try again tomorrow.</p>
      )}

      {rows.length === 0 ? (
        <p>No projects yet. Start a client below.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Project</th>
              <th>At stake, 30 days</th>
              <th>Ready</th>
              <th>Stripe</th>
              <th>Problems</th>
              <th>Time this month</th>
              <th>Recommendations</th>
              <th>Last report</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.projectId}>
                <td>
                  <Link href={`/projects/${row.publicId}/money-audit`}>{row.name}</Link>
                  <div className="note">
                    {row.role === 'owner' ? 'You own it' : 'Member'} · {row.planCode}
                  </div>
                </td>
                <td>
                  {row.atStake.length === 0
                    ? '—'
                    : row.atStake.map((t) => formatMoney(t.amount, t.currency)).join(' and ')}
                </td>
                <td>{row.ready ? 'Yes' : <span className="note">{row.notReadyBecause}</span>}</td>
                <td>
                  {row.stripe === 'connected'
                    ? 'Connected'
                    : row.stripe === 'error'
                      ? 'Needs attention'
                      : '—'}
                </td>
                <td>{row.openTrackingProblems === 0 ? '—' : row.openTrackingProblems}</td>
                <td>
                  {row.minutesThisMonth} / {MANAGED_HOURS_CAP_MINUTES} min
                  {row.overCap && <div className="warn">Over the cap</div>}
                </td>
                <td>
                  <Link href={`/projects/${row.publicId}/recommendations`}>
                    {row.openRecommendations === 0
                      ? 'None open'
                      : `${row.openRecommendations} open`}
                  </Link>
                </td>
                <td>
                  {row.lastReportAt ? row.lastReportAt.toISOString().slice(0, 10) : '—'}
                  {row.monthlyDraftsWaiting > 0 && (
                    <div>
                      <Link href={`/projects/${row.publicId}/monthly`}>
                        {row.monthlyDraftsWaiting === 1
                          ? 'A monthly draft to review'
                          : `${row.monthlyDraftsWaiting} monthly drafts to review`}
                      </Link>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="card">
        <h2>Start a client</h2>
        <p className="note">
          You create the project and set it up; the client is invited as its owner. When they sign
          in it is theirs, and you stay on it as a member they can remove.
        </p>
        <form action={startClientAction}>
          <label htmlFor="name">Their product</label>
          <input id="name" name="name" type="text" required maxLength={120} />
          <label htmlFor="email">The client&rsquo;s email</label>
          <input id="email" name="email" type="email" required autoComplete="off" />
          <button type="submit">Create and invite</button>
        </form>
      </div>
    </>
  );
}
