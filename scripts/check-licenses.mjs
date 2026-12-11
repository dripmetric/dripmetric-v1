#!/usr/bin/env node
/**
 * Licence check (brief working agreement 10 / CLAUDE.md rule 8).
 * Nothing GPL or AGPL may ship to customers. This fails CI on the first offender.
 * `ua-parser-js` is named explicitly because recent versions are AGPL-3.0-or-later
 * and it is the obvious thing to reach for when parsing a user agent.
 */
import { execFileSync } from 'node:child_process';

const FORBIDDEN = /\b(a?gpl)\b/i;
const ALLOWED_COPYLEFT_EXCEPTIONS = new Set([
  // LGPL and MPL are file-level copyleft and do not infect a larger work, but we
  // still want to see them, so nothing is listed here yet. Add with a reason.
]);

let raw;
try {
  raw = execFileSync('pnpm', ['licenses', 'list', '--json', '--prod'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (error) {
  // `pnpm licenses list` exits non-zero when nothing is installed yet.
  const out = error.stdout?.toString() ?? '';
  if (!out.trim()) {
    console.error('Could not read licences. Run `pnpm install` first.');
    process.exit(1);
  }
  raw = out;
}

const byLicense = JSON.parse(raw);
const offenders = [];
for (const [license, packages] of Object.entries(byLicense)) {
  if (!FORBIDDEN.test(license)) continue;
  for (const pkg of packages) {
    if (ALLOWED_COPYLEFT_EXCEPTIONS.has(pkg.name)) continue;
    offenders.push(`${pkg.name}@${pkg.versions?.join(',') ?? '?'} — ${license}`);
  }
}

/*
 * The journey engine's Rust crates (M20). It runs on our servers and never ships to a
 * customer, but the rule is the same and so is the check: no GPL/AGPL, and every
 * crate must declare a licence at all.
 */
let rustLicences;
{
  let metadata;
  try {
    metadata = JSON.parse(
      execFileSync(
        'cargo',
        ['metadata', '--format-version', '1', '--locked', '--manifest-path', 'engine/Cargo.toml'],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] },
      ),
    );
  } catch (error) {
    console.error(
      error.code === 'ENOENT'
        ? 'cargo was not found. Install Rust (https://rustup.rs): the engine needs it.'
        : 'Could not read the engine crates’ licences (cargo metadata failed).',
    );
    process.exit(1);
  }
  const members = new Set(metadata.workspace_members);
  const seen = new Set();
  for (const pkg of metadata.packages) {
    if (members.has(pkg.id)) continue;
    const license = pkg.license ?? '';
    seen.add(license);
    if (!license) offenders.push(`${pkg.name}@${pkg.version} (Rust) — no licence declared`);
    else if (FORBIDDEN.test(license) && !ALLOWED_COPYLEFT_EXCEPTIONS.has(pkg.name)) {
      offenders.push(`${pkg.name}@${pkg.version} (Rust) — ${license}`);
    }
  }
  rustLicences = seen.size;
}

if (offenders.length > 0) {
  console.error('GPL/AGPL dependencies found. They cannot ship to customers:\n');
  for (const o of offenders) console.error(`  ${o}`);
  console.error('\nSee CLAUDE.md rule 8 and docs/decisions.md.');
  process.exit(1);
}

console.log(
  `Licence check passed: ${Object.keys(byLicense).length} distinct licences in the workspace and ${rustLicences} in the engine's crates, no GPL/AGPL.`,
);
