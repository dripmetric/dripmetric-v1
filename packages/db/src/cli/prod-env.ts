#!/usr/bin/env tsx
/**
 * `pnpm check:prod-env` — is this environment safe to hold a client's data? (M14)
 *
 *   pnpm check:prod-env                      # checks the current process environment
 *   pnpm check:prod-env --file prod.env  # checks a file, e.g. exported from Vercel
 *
 * (`--file`, not `--env-file`: tsx hands `--env-file` to Node itself, which loads it
 * relative to packages/db before this script ever runs.)
 *
 * It deliberately does NOT load the repository's `.env`: that file is the
 * development placeholder set and would fail every rule, which is the point of the
 * rules but useless as a report. Run it where the production variables are, or hand
 * it the file. Exit code 1 when there is anything to fix.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { checkProductionEnv } from '../production-readiness.js';

const args = process.argv.slice(2);
const at = args.indexOf('--file');
const file = at >= 0 ? args[at + 1] : undefined;

if (at >= 0 && !file) {
  console.error('Usage: pnpm check:prod-env [--file <path>]');
  process.exit(2);
}

// pnpm runs the package script from packages/db; a relative path means the caller's.
const path = file ? resolve(process.env['INIT_CWD'] ?? process.cwd(), file) : undefined;

const env: Record<string, string | undefined> = path
  ? parseEnv(readFileSync(path, 'utf8'))
  : { ...process.env };

const report = checkProductionEnv(env);

// Values are never printed: a report pasted into a chat must not carry a secret.
for (const problem of report.problems) console.log(`✗ ${problem}`);
for (const warning of report.warnings) console.log(`! ${warning}`);
console.log(
  report.ok
    ? `\nReady: no problems, ${report.warnings.length} warning(s).`
    : `\nNot ready: ${report.problems.length} problem(s), ${report.warnings.length} warning(s).`,
);
process.exit(report.ok ? 0 : 1);
