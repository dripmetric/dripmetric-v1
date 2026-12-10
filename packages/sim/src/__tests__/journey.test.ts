import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createProject, withProject } from '@dripmetric/db';
import { currentFunnelReport, refreshLifecycle, runJourneyEngine } from '@dripmetric/ingest';
import { runSimulation } from '../run.js';
import { configureProject } from '../setup.js';
import { product } from '../products/index.js';
import { deliveryOrder } from '../faults.js';
import { ensureMigrated, resetData } from './db.js';
import { keysOf, sendRun } from './send.js';

/** Loading a simulated run through real ingest takes about half a minute. */
const SIM_LOAD_TIMEOUT_MS = 1_200_000;

/**
 * M20 exit checks for the journey engine (Rust, `engine/`):
 *
 *  1. Parity. On the same simulated product, the Rust engine counts every step the
 *     way the TypeScript funnel engine does: reached, finished, dropped, stuck now,
 *     how many timed completions, and the stuck bar itself.
 *  2. Incremental equals full. Loading the product in two halves and running the
 *     engine incrementally after each lands on exactly the results a full rebuild
 *     gives, compared by the run's digest of every result row.
 */
async function loadedProject(name: string) {
  const created = await createProject({ name, settings: {} });
  await withProject(created.live.id, (db) => configureProject(db, product('selfserve')));
  const run = runSimulation({ product: 'selfserve', users: 200, seed: 1 });
  return { created, run, now: new Date(run.truthFile.endedAt) };
}

describe('the journey engine', () => {
  beforeAll(async () => {
    await ensureMigrated();
    await resetData();
  });
  afterAll(closePools);

  it(
    'counts every step exactly as the TypeScript funnel engine does',
    async () => {
      const { created, run, now } = await loadedProject('Parity');
      await sendRun(run.messages, keysOf(created));
      await withProject(created.live.id, refreshLifecycle);

      const ts = await withProject(created.live.id, (db) => currentFunnelReport(db, now));
      const rust = await runJourneyEngine({
        projectId: created.live.id,
        mode: 'full',
        now,
        printFunnel: true,
      });

      expect(rust.people).toBeGreaterThan(50);
      expect(rust.funnel?.map((s) => s.label)).toEqual(ts.steps.map((s) => s.label));
      for (const [index, step] of ts.steps.entries()) {
        const other = rust.funnel![index]!;
        const label = step.label;
        expect(other.entered, `${label} entered`).toBe(step.entered);
        expect(other.completed, `${label} completed`).toBe(step.completed);
        expect(other.droppedOff, `${label} dropped off`).toBe(step.droppedOff);
        expect(other.stuckNow, `${label} stuck now`).toBe(step.stuckNow);
        expect(other.elapsed.count, `${label} timed completions`).toBe(step.elapsed.count);
        expect(other.thresholds.completions, `${label} completions`).toBe(
          step.thresholds.completions,
        );
        expect(other.thresholds.stuckElapsedSeconds, `${label} stuck bar`).toBeCloseTo(
          step.thresholds.stuckElapsedSeconds,
          6,
        );
        if (step.elapsed.median === null) expect(other.elapsed.median).toBeNull();
        else expect(other.elapsed.median, `${label} median`).toBeCloseTo(step.elapsed.median, 6);
      }
      // The comparison means something: people really are stuck somewhere.
      expect(ts.steps.some((s) => s.stuckNow > 0)).toBe(true);
    },
    SIM_LOAD_TIMEOUT_MS,
  );

  it(
    'lands on the same results incrementally as a full rebuild does',
    async () => {
      const { created, run, now } = await loadedProject('Incremental');
      const keys = keysOf(created);
      const ordered = deliveryOrder(run.messages);
      const half = Math.floor(ordered.length / 2);

      await sendRun(ordered.slice(0, half), keys);
      await withProject(created.live.id, refreshLifecycle);
      const first = await runJourneyEngine({
        projectId: created.live.id,
        mode: 'incremental',
        now,
      });

      await sendRun(ordered.slice(half), keys);
      await withProject(created.live.id, refreshLifecycle);
      const second = await runJourneyEngine({
        projectId: created.live.id,
        mode: 'incremental',
        now,
      });
      const full = await runJourneyEngine({ projectId: created.live.id, mode: 'full', now });

      // The second run really was incremental: it refolded only people with new
      // billing, not everyone the full rebuild folds.
      expect(first.refolded).toBeGreaterThan(0);
      expect(second.refolded).toBeGreaterThan(0);
      expect(second.refolded).toBeLessThan(full.refolded);

      expect(second.digest).toBe(full.digest);
      expect(second.people).toBe(full.people);
      // And a run is reproducible: the same facts and `now` give the same digest.
      const again = await runJourneyEngine({ projectId: created.live.id, mode: 'full', now });
      expect(again.digest).toBe(full.digest);
    },
    SIM_LOAD_TIMEOUT_MS,
  );
});
