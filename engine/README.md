# The journey engine

A separate Rust program that turns what ingest has stored into the journey every screen
reads: who reached each step, who moved on, who is stuck or gone, and what each branch is
worth. It is separate on purpose. Its whole contract is the database, plus one JSON line
on stdout, so it can be rewritten, moved or scaled without touching the rest.

```
engine/
  crates/core     pure: facts and `now` in, results out. No I/O, no clock (clippy.toml)
  crates/store    Postgres: scoped reads of facts, scoped writes of journey_* tables
  crates/engine   the binary: one project, one run, a JSON summary on stdout
```

## Contract

| Reads (kept by ingest)                                                                                                                                                 | Writes (nothing else writes these)                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `funnel_steps`, `user_step_state`, `step_thresholds`, `end_users`, `sessions`, `anonymous_*`, `events`, `event_names`, `tracking_findings`, `datafast_visitors` (0025) | `journey_runs`, `journey_billing` (0021); `journey_nodes`, `journey_edges`, `journey_people` (0022); `journey_moments` (0023) |

Every query runs inside `with_project`, which opens a transaction and sets
`app.project_id`, so row-level security applies. The engine refuses to run as a role
that skips row-level security (a superuser or `BYPASSRLS`), and refuses a remote database
without `DATABASE_CA_CERT`. Errors print the server's message and code, never a
connection string or a row's values.

## Running it

```
pnpm engine:build        # engine/target/release/dripmetric-engine
pnpm check:engine        # rustfmt, clippy (warnings are errors), cargo test (needs pnpm db:up)

dripmetric-engine run --project <id> [--mode full|incremental] [--now <ISO 8601>] [--print funnel]
```

It reads `WORKER_DATABASE_URL` (or `DATABASE_URL`) and `DATABASE_CA_CERT`, like the
worker. It prepares statements, so it needs a direct or session-pooler connection (port
5432), not Supabase's transaction pooler. The worker runs it every five minutes
(incremental) and nightly (full); see `apps/worker/src/main.ts`.

## Rules it keeps

- **Time is a parameter.** The core counts time in microseconds it is given. Clippy fails
  the build on a clock read inside `crates/core` (CLAUDE.md rule 9).
- **Rebuildable.** Every `journey_*` row is derived. A full run rebuilds all of it; an
  incremental run refolds only the people with new billing events and must land on the
  same rows, which `packages/sim/src/__tests__/journey.test.ts` proves by digest.
- **Parity.** Its per-step funnel counts equal the TypeScript engine's on the simulator
  (same test file).
- **Named rules.** Every threshold is a named constant with where it comes from
  (`crates/core/src/rules.rs`, `funnel.rs`).
