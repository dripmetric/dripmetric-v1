import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { reportByShareToken, withProjectByPublicId } from '@dripmetric/db';
import type { MonthlyReport } from '@dripmetric/engine';
import { MonthlyReportView } from '../../../monthly-report-view';

export const dynamic = 'force-dynamic';

/** Never in a search index, never a referrer: the token is the only key. */
export const metadata: Metadata = {
  title: 'Monthly report',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/**
 * The read-only monthly report a client can forward (M19).
 *
 * No sign-in: the 256-bit token is the authorisation, and only its hash is stored.
 * It opens one SENT report of the project in the link, until it expires or is turned
 * off. The report is aggregate by construction — no person appears in it on any plan —
 * and the operator's note, written to the client, is left off.
 *
 * Every failure looks the same ("not found"), so the page cannot be used to learn
 * whether a project or a month exists.
 */
export default async function SharedReportPage({
  params,
}: {
  params: Promise<{ publicId: string; token: string }>;
}) {
  const { publicId, token } = await params;
  if (!/^[0-9a-f-]{36}$/.test(publicId) || !/^[A-Za-z0-9_-]{43}$/.test(token)) notFound();

  const found = await withProjectByPublicId(publicId, async (db, project) => {
    const report = await reportByShareToken(db, token, new Date());
    return report ? { report, projectName: project.name } : null;
  });
  if (!found) notFound();

  return (
    <>
      <p className="lede">
        A read-only copy of {found.projectName}’s monthly report, shared with you by its owner. The
        link stops working on {found.report.shareExpiresAt?.toISOString().slice(0, 10)}.
      </p>
      <MonthlyReportView report={found.report.content as MonthlyReport} note={null} />
    </>
  );
}
