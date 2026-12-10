import type { JourneyEdge, JourneyHealth, JourneyNode, JourneyView } from '@dripmetric/db';
import { formatMoney } from '@dripmetric/engine';

/**
 * The journey map, drawn as a circuit (M23).
 *
 * Left to right: sources, the founder's own steps, Paid, and what happened after
 * paying. Stuck and gone hang under each step. Traces are orthogonal, joins are pads,
 * and the layout (column and row) comes from the engine, so every screen and every
 * message draws the same map.
 *
 * Colour is never the only signal (decisions, 2026-12-10): good is one colour with a
 * tick, bad is a range of three with a triangle and its severity number, and "too
 * few to tell" is grey, dashed, with a question mark. Every place is a link, and every
 * number has its sentence in a <title> for hover and for screen readers.
 */

const PAD_W = 136;
const PAD_H = 48;
const LEAF_W = PAD_W - 30;
const COL_W = PAD_W + 52;
const ROW_H = 70;
const MARGIN = 20;

interface Point {
  x: number;
  y: number;
}

export function healthClass(health: JourneyHealth, severity: number): string {
  if (health === 'bad') return `h-bad-${Math.min(3, Math.max(1, severity))}`;
  return health === 'good' ? 'h-good' : 'h-unknown';
}

export function healthMark(health: JourneyHealth, severity: number): string {
  if (health === 'bad') return `▲${severity}`;
  return health === 'good' ? '✓' : '?';
}

export function healthWords(health: JourneyHealth, severity: number): string {
  if (health === 'bad') return `needs attention, severity ${severity} of 3`;
  return health === 'good' ? 'fine' : 'too few to tell';
}

function short(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The money on a place, in one short phrase: "$87.00" or "~$165.94". */
export function moneyPhrase(node: Pick<JourneyNode, 'money'>): string | null {
  if (node.money.length === 0) return null;
  return node.money
    .map((m) => `${m.basis === 'estimate' ? '~' : ''}${formatMoney(Number(m.minor), m.currency)}`)
    .join(' + ');
}

function pct(rate: number | null): string | null {
  return rate === null ? null : `${Math.round(rate * 100)}%`;
}

interface Layout {
  width: number;
  height: number;
  at: Map<string, Point & { w: number }>;
  spineY: number;
}

function layout(view: JourneyView): Layout {
  const nodes = view.nodes;
  const spine = nodes.filter((n) => n.kind === 'step' || n.kind === 'paid');
  const paidCol = Math.max(0, ...spine.map((n) => n.col));
  const sources = nodes.filter((n) => n.kind === 'source').sort((a, b) => a.row - b.row);
  const after = nodes
    .filter((n) => n.kind === 'outcome' && n.col > paidCol)
    .sort((a, b) => a.row - b.row);
  const tallest = Math.max(sources.length, after.length, 1);
  const spineY = MARGIN + ((tallest - 1) / 2) * ROW_H + PAD_H / 2;
  const x = (col: number) => MARGIN + col * COL_W;

  const at = new Map<string, Point & { w: number }>();
  sources.forEach((n, i) => {
    at.set(n.key, { x: x(0), y: spineY + (i - (sources.length - 1) / 2) * ROW_H, w: PAD_W });
  });
  for (const n of spine) at.set(n.key, { x: x(n.col), y: spineY, w: PAD_W });
  for (const n of nodes.filter((n) => n.kind === 'outcome' && n.col <= paidCol)) {
    at.set(n.key, { x: x(n.col), y: spineY + n.row * ROW_H, w: LEAF_W });
  }
  after.forEach((n, i) => {
    at.set(n.key, {
      x: x(paidCol + 1),
      y: spineY + (i - (after.length - 1) / 2) * ROW_H,
      w: PAD_W,
    });
  });

  let bottom = 0;
  let right = 0;
  for (const p of at.values()) {
    bottom = Math.max(bottom, p.y + PAD_H / 2);
    right = Math.max(right, p.x + p.w);
  }
  return { width: right + MARGIN, height: bottom + MARGIN, at, spineY };
}

/** The orthogonal path of one branch, and where its label sits. */
function trace(edge: JourneyEdge, l: Layout): { d: string; label: Point; vias: Point[] } | null {
  const from = l.at.get(edge.from);
  const to = l.at.get(edge.to);
  if (!from || !to) return null;
  const right = from.x + from.w;
  const top = to.y - PAD_H / 2;
  switch (edge.kind) {
    case 'next': {
      const d = `M${right},${from.y} H${to.x}`;
      return { d, label: { x: (right + to.x) / 2, y: from.y - 8 }, vias: [] };
    }
    case 'stuck': {
      const cx = from.x + 36;
      const d = `M${cx},${from.y + PAD_H / 2} V${top}`;
      return { d, label: { x: cx + 6, y: (from.y + PAD_H / 2 + top) / 2 + 4 }, vias: [] };
    }
    case 'left': {
      // Down the right of the stuck pad, then in to this one's right edge.
      const cx = from.x + from.w - 14;
      const d = `M${cx},${from.y + PAD_H / 2} V${to.y} H${to.x + to.w}`;
      return { d, label: { x: cx + 6, y: to.y - 10 }, vias: [{ x: cx, y: to.y }] };
    }
    case 'source':
    case 'outcome': {
      const bus = right + (COL_W - PAD_W) / 2;
      const d = `M${right},${from.y} H${bus} V${to.y} H${to.x}`;
      const label =
        edge.kind === 'source' ? { x: right + 4, y: from.y - 6 } : { x: bus + 6, y: to.y - 6 };
      return {
        d,
        label,
        vias: [
          { x: bus, y: from.y },
          { x: bus, y: to.y },
        ],
      };
    }
  }
}

function edgeText(edge: JourneyEdge): string | null {
  switch (edge.kind) {
    case 'next':
      return pct(edge.rate);
    case 'source':
      return edge.people > 0 ? String(edge.people) : null;
    default:
      return null;
  }
}

function nodeLine(node: JourneyNode): string {
  const money = moneyPhrase(node);
  switch (node.kind) {
    case 'source':
      return node.counts.visitors > 0
        ? `${node.counts.reached} of ${node.people} signed up`
        : `${node.counts.reached} people`;
    case 'step':
    case 'paid':
      return `${node.counts.reached} reached`;
    default:
      return money === null ? `${node.people}` : `${node.people} · ${money}`;
  }
}

export function JourneyMap({
  view,
  selected,
  hrefFor,
}: {
  view: JourneyView;
  selected: string | null;
  hrefFor: (key: string) => string;
}) {
  const l = layout(view);
  const byKey = new Map(view.nodes.map((n) => [n.key, n]));
  const steps = view.nodes.filter((n) => n.kind === 'step').length;
  const bad = view.nodes.filter((n) => n.health === 'bad').length;

  return (
    <svg
      className="journey-map"
      viewBox={`0 0 ${l.width} ${l.height}`}
      width={l.width}
      height={l.height}
      role="img"
      aria-labelledby="journey-map-title"
    >
      <title id="journey-map-title">
        {`Journey map: ${steps} steps, then Paid. ${bad} ${bad === 1 ? 'place needs' : 'places need'} attention.`}
      </title>
      <g className="traces">
        {view.edges.map((edge) => {
          const t = trace(edge, l);
          if (!t) return null;
          const text = edgeText(edge);
          const cls = healthClass(edge.health, edge.severity);
          const empty = edge.kind !== 'next' && edge.kind !== 'source' && edge.people === 0;
          return (
            <g
              key={`${edge.from}>${edge.to}`}
              className={`trace ${cls}${empty ? ' trace-empty' : ''}`}
            >
              <title>{`${byKey.get(edge.from)?.label ?? edge.from} → ${byKey.get(edge.to)?.label ?? edge.to}: ${edge.reason}`}</title>
              <path d={t.d} />
              {t.vias.map((v, i) => (
                <circle key={i} className="via" cx={v.x} cy={v.y} r={3.5} />
              ))}
              {text !== null && (
                <text x={t.label.x} y={t.label.y} className="trace-label">
                  {edge.health === 'bad'
                    ? `${text} ${healthMark(edge.health, edge.severity)}`
                    : text}
                </text>
              )}
            </g>
          );
        })}
      </g>
      <g className="pads">
        {view.nodes.map((node) => {
          const p = l.at.get(node.key);
          if (!p) return null;
          const cls = healthClass(node.health, node.severity);
          const isSelected = node.key === selected;
          const label = `${node.label}: ${nodeLine(node)}. ${healthWords(node.health, node.severity)}. ${node.reason}`;
          return (
            <a key={node.key} href={hrefFor(node.key)} aria-label={label}>
              <g
                className={`pad ${cls} pad-${node.kind}${node.optional ? ' pad-optional' : ''}${isSelected ? ' pad-selected' : ''}${node.kind === 'outcome' && node.people === 0 ? ' pad-empty' : ''}`}
              >
                <title>{label}</title>
                <rect x={p.x} y={p.y - PAD_H / 2} width={p.w} height={PAD_H} rx={6} />
                <text x={p.x + 10} y={p.y - 4} className="pad-label">
                  {short(node.label, p.w === PAD_W ? 15 : 11)}
                </text>
                <text x={p.x + 10} y={p.y + 14} className="pad-number">
                  {short(nodeLine(node), p.w === PAD_W ? 19 : 15)}
                </text>
                <text x={p.x + p.w - 8} y={p.y - 4} className="pad-mark" textAnchor="end">
                  {healthMark(node.health, node.severity)}
                </text>
              </g>
            </a>
          );
        })}
      </g>
    </svg>
  );
}
