#!/usr/bin/env node
/**
 * The journey engine's commands (M20). The engine is Rust (`engine/`); these wrap
 * cargo so `pnpm verify` and CI run the same steps.
 *
 *   node scripts/engine.mjs build    release build: engine/target/release/dripmetric-engine
 *   node scripts/engine.mjs check    rustfmt, clippy (warnings are errors), cargo test
 *
 * `cargo test` includes the store's row-level security test, which needs the local
 * Postgres (`pnpm db:up`). The database URLs default to the development ones in
 * .env.example, exactly as vitest.setup.ts does for the TypeScript tests.
 */
import { spawnSync } from 'node:child_process';

const manifest = ['--manifest-path', 'engine/Cargo.toml'];
const env = {
  ...process.env,
  DATABASE_URL:
    process.env.DATABASE_URL ??
    'postgres://dripmetric_app:dripmetric_app@localhost:54329/dripmetric',
  ADMIN_DATABASE_URL:
    process.env.ADMIN_DATABASE_URL ?? 'postgres://dripmetric:dripmetric@localhost:54329/dripmetric',
};

function cargo(args) {
  const result = spawnSync('cargo', args, { stdio: 'inherit', env });
  if (result.error?.code === 'ENOENT') {
    console.error('cargo was not found. Install Rust (https://rustup.rs), then run this again.');
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const command = process.argv[2];
if (command === 'build') {
  cargo(['build', '--release', '--locked', ...manifest]);
} else if (command === 'check') {
  cargo(['fmt', '--check', ...manifest, '--all']);
  cargo(['clippy', '--locked', ...manifest, '--all-targets', '--', '-D', 'warnings']);
  cargo(['test', '--locked', ...manifest]);
} else {
  console.error('usage: node scripts/engine.mjs build|check');
  process.exit(2);
}
