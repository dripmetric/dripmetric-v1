import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Running the journey engine (M20).
 *
 * The engine is a separate Rust program (`engine/`), so it can be replaced or moved
 * without touching anything here: its contract is the database (migration 0021) and
 * one JSON line on stdout. This is the only TypeScript that knows it exists.
 *
 * It connects with the same environment the worker has (WORKER_DATABASE_URL or
 * DATABASE_URL, DATABASE_CA_CERT), sets the project scope itself, and refuses a role
 * that would skip row-level security.
 */

export type JourneyMode = 'full' | 'incremental';

export interface JourneyRunOptions {
  projectId: number;
  mode: JourneyMode;
  /** Always passed: the engine never decides what time it is (CLAUDE.md rule 9). */
  now: Date;
  /** Include the per-step funnel in the result (the parity test reads it). */
  printFunnel?: boolean;
}

export interface JourneyRunResult {
  ok: true;
  project: number;
  runId: number;
  mode: JourneyMode;
  /** Microseconds since the epoch: the `now` it was given. */
  asOf: number;
  people: number;
  refolded: number;
  /** A fingerprint of every result row; equal digests mean equal results. */
  digest: string;
  durationMs: number;
  /** Places on the map, and how many of them are judged bad (M21). */
  nodes: number;
  bad: number;
  /** Things that need the founder, ranked (M22). */
  moments: number;
  funnel?: EngineFunnelStep[];
}

export interface EngineFunnelStep {
  stepId: number;
  position: number;
  label: string;
  entered: number;
  completed: number;
  droppedOff: number;
  stuckNow: number;
  elapsed: { count: number; median: number | null; p90: number | null; enough: boolean };
  thresholds: { stuckElapsedSeconds: number; completions: number; frozen: boolean };
}

export class JourneyEngineError extends Error {
  override name = 'JourneyEngineError';
}

/** How long one project's run may take before it is stopped. */
export const JOURNEY_RUN_TIMEOUT_MS = 10 * 60_000;

/**
 * The binary: `JOURNEY_ENGINE_BIN` when set (the worker image sets it), else the
 * workspace's own build, release first.
 */
export function engineBinary(): string {
  const configured = process.env['JOURNEY_ENGINE_BIN']?.trim();
  if (configured) return configured;
  // packages/ingest/{src,dist}/journey/ -> the repository root. Not `new URL(…,
  // import.meta.url)`: a bundler (the web app's) reads that as an asset to include.
  const root = `${resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')}/`;
  for (const profile of ['release', 'debug']) {
    const candidate = `${root}engine/target/${profile}/dripmetric-engine`;
    if (existsSync(candidate)) return candidate;
  }
  throw new JourneyEngineError(
    'The journey engine is not built. Run `pnpm engine:build`, or set JOURNEY_ENGINE_BIN.',
  );
}

export async function runJourneyEngine(options: JourneyRunOptions): Promise<JourneyRunResult> {
  const args = [
    'run',
    '--project',
    String(options.projectId),
    '--mode',
    options.mode,
    '--now',
    options.now.toISOString(),
  ];
  if (options.printFunnel) args.push('--print', 'funnel');

  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      engineBinary(),
      args,
      { timeout: JOURNEY_RUN_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, out) => {
        // A failed run still prints its one JSON line; prefer it to the exit code.
        if (out.trim()) resolve(out);
        else reject(new JourneyEngineError(`The journey engine did not answer: ${String(error)}`));
      },
    );
  });

  const line = stdout.trim().split('\n').pop() ?? '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new JourneyEngineError('The journey engine printed something that is not JSON.');
  }
  const result = parsed as { ok?: boolean; error?: string };
  if (result.ok !== true) {
    throw new JourneyEngineError(result.error ?? 'The journey engine failed without a reason.');
  }
  return parsed as JourneyRunResult;
}
