import type { MonthlyReport } from '@dripmetric/engine';

/**
 * One monthly report, as stored (M19). Shared by the operator's review page and the
 * read-only share link, so the client's forwarded copy is the same report, word for
 * word. The content is aggregate by construction; React escapes every string.
 */
export function MonthlyReportView({
  report,
  note,
}: {
  report: MonthlyReport;
  /** The operator's note to the client. Left off the share link: it was written to them. */
  note: string | null;
}) {
  return (
    <article className="report">
      <h2>{report.subject}</h2>
      {report.simulated && (
        <p className="warn">Simulated data: none of these people or payments are real.</p>
      )}
      {note && (
        <div className="card">
          {note.split(/\n+/).map((line, index) => (
            <p key={index}>{line}</p>
          ))}
        </div>
      )}
      {report.sections.map((section) => (
        <section key={section.key}>
          <h3>{section.heading}</h3>
          <ul>
            {section.lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </section>
      ))}
    </article>
  );
}
