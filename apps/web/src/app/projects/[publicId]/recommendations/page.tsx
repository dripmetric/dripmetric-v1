import Link from 'next/link';
import {
  can,
  entitlements,
  listRecommendations,
  roleOf,
  type Recommendation,
} from '@dripmetric/db';
import {
  buildMoneyAudit,
  FIX_LIBRARY,
  fixFor,
  formatMoney,
  type AuditLineKey,
  type CauseComparison,
  type Money,
} from '@dripmetric/engine';
import {
  EVIDENCE_WINDOW_DAYS,
  isAuditCause,
  loadAuditReadiness,
  loadMoneyAuditFacts,
  measurableFrom,
  nextJudgementAt,
} from '@dripmetric/ingest';
import { withOwnedProject } from '@/lib/project-access';
import { approveAction, dropAction, measureAction, proposeAction, shipAction } from './actions';

export const dynamic = 'force-dynamic';

/**
 * Recommendations and proof (M18): what we found, what to change, whether it worked.
 *
 * The operator proposes; the client (the owner) approves, because it is their product;
 * shipping marks a change; and the result is measured when its window is over — by
 * the nightly job, or by the button here, which gives the same answer.
 */

const NOTICES: Record<string, string> = {
  proposed: 'Proposed. The owner sees it here and approves it before anything changes.',
  approved: 'Approved. Mark it shipped on the day it goes live.',
  shipped: 'Marked shipped. The before-and-after is measured when its window is over.',
  measured: 'Measured. The result is frozen and will not drift.',
  dropped: 'Dropped, with the reason kept.',
};
const REFUSALS: Record<string, string> = {
  form: 'A recommendation needs a title, what to change, how it is measured and what is delivered.',
  propose: 'Recommendations come with the paid plans, and evidence is aggregate only.',
  approve:
    'Only the project’s owner approves a change to their product, and only one waiting for approval.',
  ship: 'Only an approved recommendation can be marked shipped, on a day that is not in the future.',
  measure:
    'Not yet: the before-and-after has not finished its window, or it held too few people and is waiting for a wider one (the date is shown beside it), or it was shipped without a funnel step to measure by.',
  drop: 'It is already finished.',
};

const DELIVERABLE_WORDS: Record<string, string> = {
  copy: 'Copy',
  pricing: 'Pricing',
  flow: 'A change to a flow',
  code: 'Code',
  'builder-prompt': 'A prompt for your site builder',
  settings: 'A settings change',
  'founder-contact': 'People for you to contact (we never message them)',
};

const STATUS_WORDS: Record<Recommendation['status'], string> = {
  proposed: 'Waiting for the owner',
  approved: 'Approved, not shipped',
  shipped: 'Shipped, being measured',
  measured: 'Measured',
  dropped: 'Dropped',
};

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : '—');
const money = (totals: Money[]) =>
  totals.length === 0 ? '—' : totals.map((t) => formatMoney(t.amount, t.currency)).join(' + ');

function causeLabel(cause: string, labels: Map<string, string>): string {
  if (cause === 'custom') return 'Custom';
  return labels.get(cause) ?? FIX_LIBRARY[cause as AuditLineKey]?.title ?? cause;
}

function Evidence({ evidence }: { evidence: Record<string, unknown> }) {
  const people = typeof evidence['people'] === 'number' ? evidence['people'] : null;
  if (people === null) return null;
  const totals = Array.isArray(evidence['totals']) ? (evidence['totals'] as Money[]) : [];
  const formula = typeof evidence['formula'] === 'string' ? evidence['formula'] : null;
  return (
    <p className="note">
      Found: {people} {people === 1 ? 'person' : 'people'}, {money(totals)} in the{' '}
      {String(evidence['windowDays'] ?? EVIDENCE_WINDOW_DAYS)} days to{' '}
      {String(evidence['asOf'] ?? '')}
      {evidence['simulated'] === true && ' (simulated data)'}.{formula && <> How: {formula}</>}
    </p>
  );
}

function Result({ result }: { result: unknown }) {
  if (result === null || typeof result !== 'object') return null;
  const r = result as Partial<CauseComparison> & { says?: string; formula?: string };
  return (
    <div>
      <p>
        <strong>{r.says ?? 'Measured.'}</strong>
      </p>
      {r.formula && <p className="note">How: {r.formula}</p>}
    </div>
  );
}

export default async function RecommendationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { publicId } = await params;
  const query = await searchParams;
  const now = new Date();

  const view = await withOwnedProject(publicId, async (db, project, user) => {
    const readiness = await loadAuditReadiness(db, now);
    const facts = await loadMoneyAuditFacts(db, readiness.asOf);
    return {
      project,
      myRole: await roleOf(db, user.id),
      paid: can(await entitlements(db), 'suggested_actions'),
      recommendations: await listRecommendations(db),
      audit: buildMoneyAudit(facts, EVIDENCE_WINDOW_DAYS),
      simulated: readiness.simulated,
      steps: await db.query<{ id: number; label: string }>(
        `SELECT id, label FROM funnel_steps WHERE project_id = $1 ORDER BY position`,
        [db.projectId],
      ),
    };
  });

  const isOwner = view.myRole === 'owner';
  const labels = new Map(view.audit.lines.map((line) => [line.key, line.label]));
  const open = new Set(
    view.recommendations
      .filter((r) => r.status !== 'measured' && r.status !== 'dropped')
      .map((r) => r.cause),
  );
  const startFrom = view.audit.lines.filter((line) => !open.has(line.key));

  const chosen = typeof query['cause'] === 'string' ? query['cause'] : null;
  const template = chosen && isAuditCause(chosen) ? fixFor(chosen) : null;
  const notice = Object.keys(NOTICES).find((key) => query[key] === '1');
  const refused = typeof query['refused'] === 'string' ? REFUSALS[query['refused']] : undefined;

  return (
    <>
      <h1>Recommendations · {view.project.name}</h1>
      <p className="lede">
        What we found, what to change, and whether it worked.{' '}
        <Link href={`/projects/${publicId}/money-audit`}>Money audit</Link> ·{' '}
        <Link href={`/projects/${publicId}/dashboard`}>Dashboard</Link>
      </p>
      {notice && <p className="note">{NOTICES[notice]}</p>}
      {refused && <p className="warn">{refused}</p>}

      {!view.paid && (
        <div className="card">
          <p>
            Recommendations come with the paid plans. The money audit shows where money is lost; a
            recommendation says what to change and then measures whether it worked.
          </p>
        </div>
      )}

      {view.recommendations.length === 0 && view.paid && (
        <p className="note">No recommendations yet. Start one from the audit below.</p>
      )}

      {view.recommendations.map((r) => {
        const first = measurableFrom(r);
        const next = nextJudgementAt(r, now);
        // Past the first date and still shipped: the first window held too few, so it
        // waits for a wider one (CAUSE_MEASURE_WIDENINGS) rather than say "too few".
        const widening = first !== null && first.getTime() <= now.getTime();
        return (
          <section className="card" key={r.id}>
            <h2>{r.title}</h2>
            <p className="note">
              {STATUS_WORDS[r.status]} · {causeLabel(r.cause, labels)} ·{' '}
              {DELIVERABLE_WORDS[r.deliverable] ?? r.deliverable}
            </p>
            <Evidence evidence={r.evidence} />
            <h3>What to change</h3>
            <p>{r.whatToChange}</p>
            <h3>How we will know it worked</h3>
            <p>{r.howMeasured}</p>
            <p className="note">
              Proposed {day(r.createdAt)}
              {r.approvedAt && <> · approved {day(r.approvedAt)}</>}
              {r.shippedAt && <> · live from {day(r.shippedAt)}</>}
              {r.measuredAt && <> · measured {day(r.measuredAt)}</>}
            </p>

            {r.status === 'measured' && <Result result={r.result} />}
            {r.status === 'dropped' && r.dropReason && <p className="note">Why: {r.dropReason}</p>}

            {r.status === 'proposed' &&
              (isOwner ? (
                <form action={approveAction}>
                  <input type="hidden" name="publicId" value={publicId} />
                  <input type="hidden" name="id" value={r.id} />
                  <button type="submit">Approve this change</button>
                </form>
              ) : (
                <p className="note">The owner approves it before anything changes.</p>
              ))}

            {r.status === 'approved' && (
              <form action={shipAction}>
                <input type="hidden" name="publicId" value={publicId} />
                <input type="hidden" name="id" value={r.id} />
                <label htmlFor={`live-${r.id}`}>The day it went live (UTC)</label>
                <input
                  id={`live-${r.id}`}
                  name="liveOn"
                  type="date"
                  defaultValue={day(now)}
                  max={day(now)}
                  required
                />
                {r.cause === 'custom' && (
                  <>
                    <label htmlFor={`step-${r.id}`}>
                      The funnel step it changes (to measure it by)
                    </label>
                    <select id={`step-${r.id}`} name="stepId" defaultValue="">
                      <option value="">No step: it cannot be measured automatically</option>
                      {view.steps.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                <button type="submit">Mark it shipped</button>
              </form>
            )}

            {r.status === 'shipped' && (
              <form action={measureAction}>
                <input type="hidden" name="publicId" value={publicId} />
                <input type="hidden" name="id" value={r.id} />
                <p className="note">
                  {next === null
                    ? 'Measured by its funnel step once that comparison finishes.'
                    : widening
                      ? `Too few people so far for a fair comparison, so the window widens: judged again from ${day(next)}, that night on its own.`
                      : `Can be judged from ${day(next)}. It is measured that night on its own.`}
                </p>
                <button type="submit" className="secondary">
                  Measure now
                </button>
              </form>
            )}

            {(r.status === 'proposed' || r.status === 'approved' || r.status === 'shipped') && (
              <form action={dropAction}>
                <input type="hidden" name="publicId" value={publicId} />
                <input type="hidden" name="id" value={r.id} />
                <label htmlFor={`reason-${r.id}`}>Drop it, and say why</label>
                <input id={`reason-${r.id}`} name="reason" type="text" maxLength={500} />
                <button type="submit" className="secondary">
                  Drop
                </button>
              </form>
            )}
          </section>
        );
      })}

      {view.paid && (
        <div className="card">
          <h2>Propose a recommendation</h2>
          {startFrom.length > 0 && (
            <p>
              Start from the audit{view.simulated && ' (simulated data)'}:{' '}
              {startFrom.map((line, index) => (
                <span key={line.key}>
                  {index > 0 && ' · '}
                  <Link href={`/projects/${publicId}/recommendations?cause=${line.key}`}>
                    {line.label} ({line.people})
                  </Link>
                </span>
              ))}
            </p>
          )}
          <p className="note">
            The text below is a starting point. Edit it for this client before proposing: the owner
            reads exactly what you write.
          </p>
          <form action={proposeAction}>
            <input type="hidden" name="publicId" value={publicId} />
            <label htmlFor="cause">About</label>
            <select id="cause" name="cause" defaultValue={template ? (chosen as string) : 'custom'}>
              {Object.keys(FIX_LIBRARY).map((key) => (
                <option key={key} value={key}>
                  {causeLabel(key, labels)}
                </option>
              ))}
              <option value="custom">Something else (measured by a funnel step)</option>
            </select>
            <label htmlFor="title">Title</label>
            <input
              id="title"
              name="title"
              type="text"
              maxLength={200}
              required
              defaultValue={template?.title ?? ''}
            />
            <label htmlFor="whatToChange">What to change</label>
            <textarea
              id="whatToChange"
              name="whatToChange"
              rows={6}
              maxLength={4000}
              required
              defaultValue={template?.whatToChange ?? ''}
            />
            <label htmlFor="howMeasured">How we will know it worked</label>
            <textarea
              id="howMeasured"
              name="howMeasured"
              rows={2}
              maxLength={1000}
              required
              defaultValue={template?.howMeasured ?? ''}
            />
            <label htmlFor="deliverable">What we deliver</label>
            <select
              id="deliverable"
              name="deliverable"
              defaultValue={template?.deliverable ?? 'flow'}
            >
              {Object.entries(DELIVERABLE_WORDS).map(([key, words]) => (
                <option key={key} value={key}>
                  {words}
                </option>
              ))}
            </select>
            <button type="submit">Propose it to the owner</button>
          </form>
        </div>
      )}
    </>
  );
}
