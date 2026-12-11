import Link from 'next/link';
import {
  journeyCancelReasons,
  journeyPlacePeople,
  readJourney,
  serializeContext,
  type JourneyMoment,
  type JourneyMoney,
  type JourneyNode,
  type JourneyPersonRow,
} from '@dripmetric/db';
import { formatMoney } from '@dripmetric/engine';
import { cancelFeedbackWords } from '@/lib/cancel-feedback';
import { withOwnedProject } from '@/lib/project-access';
import { JourneyMap, healthClass, healthMark, healthWords, moneyPhrase } from './map';

export const dynamic = 'force-dynamic';

/**
 * The project's home once data arrives (M23): what needs you, then the map, then the
 * people at whichever place you pick.
 *
 * "Message first, then map, then person": the ranked moments are the first thing on
 * the page, each one links to its place on the map, and each place lists its people,
 * who link to their own page. A free project sees tags, never names (the people come
 * through the same serializer as every other list).
 */

const URGENCY: Record<JourneyMoment['urgency'], string> = {
  3: 'Today',
  2: 'This week',
  1: 'When you can',
};

const STATE_WORDS: Record<JourneyPersonRow['state'], string> = {
  moving: 'Moving',
  stuck: 'Stuck',
  left: 'Gone quiet',
  'first-period': 'First period',
  renewed: 'Renewed',
  upgraded: 'Upgraded',
  'quiet-payer': 'Paying, gone quiet',
  cancelling: 'Cancelling',
  'card-failed': 'Card failed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

function money(list: JourneyMoney[]): string | null {
  if (list.length === 0) return null;
  return list
    .map(
      (m) =>
        `${formatMoney(Number(m.minor), m.currency)}${m.basis === 'estimate' ? ' (estimate)' : ''}`,
    )
    .join(' + ');
}

/** How an estimate was worked out, with its own numbers (CLAUDE.md rule 7). */
function howMoney(list: JourneyMoney[]): string | null {
  const parts = list.map((m) =>
    m.basis === 'estimate' && m.shareBp !== null && m.each !== null
      ? `${m.people} people × ${(m.shareBp / 100).toFixed(1)}% who went on to pay × ` +
        `${formatMoney(Number(m.each), m.currency)} typical first payment = ` +
        `${formatMoney(Number(m.minor), m.currency)}`
      : `${m.people} ${m.people === 1 ? 'person' : 'people'}, real amounts added up: ` +
        formatMoney(Number(m.minor), m.currency),
  );
  return parts.length === 0 ? null : parts.join('; ');
}

function day(at: Date): string {
  return at.toISOString().slice(0, 16).replace('T', ' ');
}

export default async function JourneyPage({
  params,
  searchParams,
}: {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<{ at?: string }>;
}) {
  const { publicId } = await params;
  const { at } = await searchParams;

  const data = await withOwnedProject(publicId, async (db, project) => {
    const view = await readJourney(db);
    const context = await serializeContext(db, new Date());
    const selected = view?.nodes.find((n) => n.key === at) ?? null;
    const people = selected ? await journeyPlacePeople(db, context, selected.key) : [];
    // What people who cancelled picked in Stripe's cancellation flow (M25): counts only.
    const reasons =
      selected?.key === CANCELLED_PLACE ? await journeyCancelReasons(db, selected.key) : [];
    return { project, view, selected, people, reasons };
  });
  const { project, view, selected, people, reasons } = data;
  const base = `/projects/${publicId}/journey`;
  const hrefFor = (key: string) => `${base}?at=${encodeURIComponent(key)}#place`;

  if (!view) {
    return (
      <>
        <h1>{project.name}</h1>
        <div className="card">
          <p>
            The map draws itself a few minutes after your first events arrive, and refreshes every
            five minutes after that.
          </p>
          <p className="note">
            <Link href={`/projects/${publicId}/setup`}>Set up your product</Link> ·{' '}
            <Link href={`/projects/${publicId}/dashboard`}>Dashboard</Link>
          </p>
        </div>
      </>
    );
  }

  const summary = view.summary;
  const spine = view.nodes.filter((n) => n.kind === 'step' || n.kind === 'paid');
  const top = view.moments.slice(0, 8);

  return (
    <>
      <h1>{project.name}</h1>
      {project.settings.simulatedData && (
        <p className="warn">
          Simulated data. Everything on this page comes from the simulator, not from real customers.
        </p>
      )}
      <p className="lede">
        The last {summary?.windowDays ?? 90} days, as of {day(view.asOf)} UTC.{' '}
        {summary && (
          <>
            {summary.paying} paying now
            {money(summary.payingMoney) !== null && (
              <> ({money(summary.payingMoney)} each period)</>
            )}
            {money(summary.atRiskMoney) !== null && <>; {money(summary.atRiskMoney)} at risk</>}
            {money(summary.lostMoney) !== null && <>; {money(summary.lostMoney)} lost</>}.
          </>
        )}{' '}
        <Link href={`/projects/${publicId}/dashboard`}>Details</Link> ·{' '}
        <Link href={`/projects/${publicId}/money-audit`}>Money audit</Link> ·{' '}
        <Link href={`/projects/${publicId}/settings`}>Settings</Link>
      </p>

      <h2>What needs you</h2>
      {top.length === 0 ? (
        <div className="card">
          <p>Nothing needs you right now. The map below shows how everyone is doing.</p>
        </div>
      ) : (
        <ol className="moments">
          {top.map((m) => (
            <li key={m.key} className={`moment u-${m.urgency}`}>
              <p>
                <span className="chip">{URGENCY[m.urgency]}</span>{' '}
                <span className="chip chip-quiet">{m.certainty}</span> <strong>{m.headline}</strong>
                {money(m.money) !== null && <> {money(m.money)}.</>}{' '}
                {m.nodeKey !== null && <Link href={hrefFor(m.nodeKey)}>See them on the map</Link>}
              </p>
              <details>
                <summary>How this was worked out</summary>
                <p className="note">
                  {m.detail} {howMoney(m.money)}
                </p>
              </details>
            </li>
          ))}
        </ol>
      )}
      {view.moments.length > top.length && (
        <p className="note">
          {view.moments.length - top.length} more, all less urgent, are marked on the map.
        </p>
      )}

      <h2>The journey</h2>
      <div className="bleed">
        <JourneyMap view={view} selected={selected?.key ?? null} hrefFor={hrefFor} />
      </div>
      <p className="note legend">
        <span className="h-good">{healthMark('good', 0)} fine</span> ·{' '}
        <span className="h-bad-1">{healthMark('bad', 1)} worse</span> ·{' '}
        <span className="h-bad-2">{healthMark('bad', 2)} much worse</span> ·{' '}
        <span className="h-bad-3">{healthMark('bad', 3)} far worse</span> ·{' '}
        <span className="h-unknown">? too few to tell</span>. Percentages on a branch are the share
        who got through. Pick any place to see who is there.
      </p>

      {selected && <Place node={selected} people={people} reasons={reasons} publicId={publicId} />}

      <h2>Step by step</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Step</th>
              <th>Reached</th>
              <th>Got through</th>
              <th>Stuck</th>
              <th>Gone quiet</th>
            </tr>
          </thead>
          <tbody>
            {spine.map((n) => (
              <tr key={n.key}>
                <td>
                  <Link href={hrefFor(n.key)}>{n.label}</Link>{' '}
                  <span className={healthClass(n.health, n.severity)}>
                    {healthMark(n.health, n.severity)}
                  </span>
                  <br />
                  <span className="note">{n.reason}</span>
                </td>
                <td>{n.counts.reached}</td>
                <td>{n.kind === 'paid' ? '—' : n.counts.through}</td>
                <td>{n.counts.stuck}</td>
                <td>{n.counts.left}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">
        Drawn by the journey engine at {day(view.finishedAt)} UTC. It refreshes every five minutes
        and rebuilds everything from your raw events every night.
      </p>
    </>
  );
}

/** The outcome node for customers who cancelled (engine/crates/core/src/journey.rs). */
const CANCELLED_PLACE = 'paid:cancelled';

function Place({
  node,
  people,
  reasons,
  publicId,
}: {
  node: JourneyNode;
  people: JourneyPersonRow[];
  reasons: { feedback: string | null; people: number }[];
  publicId: string;
}) {
  const worth = moneyPhrase(node);
  const picked = reasons.filter((r) => r.feedback !== null);
  return (
    <section id="place" className="card">
      <h2 style={{ marginTop: 0 }}>
        {node.label}{' '}
        <span className={healthClass(node.health, node.severity)}>
          {healthMark(node.health, node.severity)} {healthWords(node.health, node.severity)}
        </span>
      </h2>
      <p>{node.reason}</p>
      {worth !== null && <p className="note">{howMoney(node.money)}</p>}
      {picked.length > 0 && (
        <>
          <h3>What they told Stripe when they cancelled</h3>
          <ul>
            {reasons.map((r) => (
              <li key={r.feedback ?? 'none'}>
                {cancelFeedbackWords(r.feedback)}: {r.people} {r.people === 1 ? 'person' : 'people'}
              </li>
            ))}
          </ul>
          <p className="note">
            From the reason list in Stripe&rsquo;s cancellation page, for people who saw it. Their
            own comments are never read.
          </p>
        </>
      )}
      {people.length === 0 ? (
        <p className="note">Nobody is here right now.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Who</th>
              <th>Where</th>
              <th>Since</th>
              <th>Money</th>
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.userKey}>
                <td>
                  <Link href={`/projects/${publicId}/journey/person/${p.userKey}`}>
                    {p.person.masked
                      ? p.person.tag
                      : (p.person.name ?? p.person.email ?? p.person.userId)}
                  </Link>
                </td>
                <td>{STATE_WORDS[p.state]}</td>
                <td>{p.person.masked ? p.since : p.since.slice(0, 10)}</td>
                <td>
                  {p.value === null
                    ? '—'
                    : `${formatMoney(p.value.minor, p.value.currency)}${p.value.basis === 'estimate' ? ' (estimate)' : ''}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {people.some((p) => p.value?.basis === 'estimate') && (
        <p className="note">
          An estimate is what one person here is worth on average: the share of people who got this
          far and went on to pay, times a typical first payment.
        </p>
      )}
      {people.some((p) => p.person.masked) && (
        <p className="note">
          On the free plan people are shown as tags, and times are coarse. The paid plan shows who
          they are.
        </p>
      )}
    </section>
  );
}
