# Runbook

What to do when something breaks. `docs/setup.md` covers setting everything up.

Commands that touch production run from your machine with the production variables
loaded (`docs/setup.md`, step 8). Nothing in this repository holds a production
credential (CLAUDE.md rule 3).

---

## The one gate that matters

**Settled decision 1: no real founder data until backups exist.** Supabase Free has
none of its own, so Dripmetric makes them: two backup databases, written in turn by the
worker (`docs/setup.md`, step 4).

The code enforces the gate. In production, creating a live project is refused unless
`BACKUPS_CONFIRMED=true` is set (`liveProjectsAllowed()` in `apps/web/src/lib/env.ts`).
Setting it is a statement that backups exist and were checked; it does not create
them. The worker says at startup when no backup database is set.

---

## Local setup

```
pnpm install
pnpm dev              # Postgres in Docker, migrations, web on :3000 and the worker
```

To run the backups locally too:

```
pnpm backup:local     # creates two local backup databases and prints two lines
```

Put the two lines in `.env`, restart `pnpm dev`, then `pnpm backup:now` and
`pnpm backup:status`.

---

## When a backup fails or is late

The worker logs `backup failed` with the database (A or B) and a reason in plain words,
and `backups are late` when a database's newest complete copy is more than two of its
turns old (24 hours at the default interval). `pnpm backup:status` shows both databases:
what each actually holds, read from the database itself, and its last run.

A failed run never damages the copy already there: the new copy is written beside it
and swapped in by one transaction. The next run goes to the other database.

| What it says                         | What it means, and what to do                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| did not answer or refused the login  | Usually a paused Supabase Free project. Open that account's dashboard, press **Resume project**, then `pnpm backup:now a` (or `b`). Otherwise the password or pooler string changed. |
| certificate did not verify           | `BACKUP_A_CA_CERT` (or `_B_`) is not that project's CA certificate. Download it again (Database Settings → SSL Configuration).                                                       |
| would be about N MB, over the 200 MB | The data has outgrown a free backup project. Nothing was written. Move the backups to paid projects (any Postgres works: they only need a connection string and a certificate).      |
| is full or read-only                 | The backup project's disk is nearly full. Supabase makes it read-only. Check its usage page; delete anything else stored there, or move to a paid project.                           |
| The worker stopped during this run   | The worker restarted mid-copy. Nothing to do: the next run starts fresh.                                                                                                             |
| failed (Postgres error …)            | Anything else. The previous copy on that database is intact. Look up the code; run `pnpm backup:now` to retry.                                                                       |

---

## Restoring from a backup

When the main database is lost or damaged beyond repair.

1. **Stop the worker**, so nothing writes while you restore.
2. **Pick the copy.** `pnpm backup:status` shows when each was taken. Use the newer
   complete one; if it is suspect (the damage was copied), use the other.
3. **Create a new, empty database**: a new Supabase project, set up as in
   `docs/setup.md` steps 3.1 and 3.2 (no migrations: the restore runs them).
4. **Restore**, with the production variables loaded and `ADMIN_DATABASE_URL` pointing
   at the new project's owner connection (session pooler):

   ```
   pnpm backup:restore --from a
   pnpm backup:restore --from a --yes
   ```

   The first only says what it would restore. The second migrates the new database to
   the copy's version, copies every row in one transaction, puts every foreign key back
   (which checks every row), moves the id counters on, compares every table's count,
   then applies any newer migrations. If anything is wrong it rolls back and the new
   database is as empty as it was.

5. **Give the roles their passwords** (`docs/setup.md`, step 3.4) and write the new
   connection strings into Vercel (`DATABASE_URL`) and the worker (`DATABASE_URL`,
   `WORKER_DATABASE_URL`), with the new project's `DATABASE_CA_CERT`.
6. **Keep the same `ENCRYPTION_KEYS`.** Founders' connected keys and their customers'
   emails are in the copy, still encrypted with them.
7. **Start the worker** and open one founder's map.
8. **What the copy does not hold:** signed-in sessions (founders sign in again),
   sign-in links, rate counters, and the waitlist (restore it from your last
   `pnpm waitlist:export` if you need it).

Practise this once before you need it (`docs/setup.md`, step 9.3).

---

## When the landing page's waitlist misbehaves

`POST /api/waitlist` answers with a reason (`apps/site/README.md`, "The waitlist").

- **`waitlist_closed`** is the switch, not a fault: `WAITLIST_INTAKE` is not exactly
  `open` in this deployment. Vercel applies a variable only to the next deployment.
- **`waitlist_unavailable`** means the site could not reach the database. The Vercel
  function log has a `waitlist not configured` or `waitlist store failed` line with the
  cause. The usual three: `SITE_DATABASE_URL` missing; the user written as
  `dripmetric_site` instead of `dripmetric_site.<project-ref>` ("tenant or user not
  found"); or `DATABASE_CA_CERT` missing, which is refused on purpose rather than
  connecting in plaintext.
- **Nobody got a welcome mail.** Check `WAITLIST_AUTOMATION=on` and the log for
  `waitlist automation is on but incomplete` or `waitlist hand-off failed`. Nothing is
  lost: `pnpm waitlist:forward` shows how many are waiting, and `--send` sends them.
- **Someone asks to be removed** (the privacy page promises it): in the Supabase SQL editor,
  `DELETE FROM waitlist WHERE lower(email) = lower('them@example.com');`
- **Backups.** The waitlist is not in the automatic backups (the worker cannot read
  it, on purpose): `pnpm waitlist:export` weekly is its copy.

---

## When ingest is slow

Check these in order, because the cheap answers are also the common ones.

1. **Is it the rate limiter?** A burst of 429s is the limiter working, not a fault.
   `pnpm load` reports them separately for this reason, and the per-project ceiling
   measured on one laptop is in `docs/load-test.json`.
2. **Queue depth.** The worker logs `queue health` every minute when anything is
   pending. A growing `recompute` queue means the worker is behind, not that ingest is.
3. **Round trips.** A batch is about 38 SQL statements and 5 transactions, so ingest is
   round-trip bound rather than CPU bound. A slower network between app and database
   shows up as a proportional slowdown. This is the known shape; see
   `docs/decisions.md`, "the simulator's tiny batches are deliberate".

---

## When an alert channel stops working

The founder's settings screen shows `last_error` for each integration, and the alert
feed shows what became of every alert — sent, held, retried, failed or skipped. Nothing
is lost: the feed is the record and a channel is a convenience on top of it.

A 404 or 410 from a webhook ends the retries deliberately: the channel or the app is
gone, and the useful action is telling the founder rather than retrying four more
times.

---

## When tracking looks broken

`tracking_findings` is the table. The alerts it raises say TRACKING, never "users
vanished" — that wording is a requirement, not a style choice, because a missing
`Signed Up` is indistinguishable in the data from nobody signing up.

The baseline deliberately excludes the window it judges, so an outage cannot drag its
own baseline down and quietly stop firing.

---

## Deleting a person

`DELETE /v1/users/:userId` with the **secret** key. It is idempotent, it is audited,
and it removes every row that holds that user key — verified against
`information_schema` rather than against a hand-written list, because that list was
wrong twice.

---

## Rotating a key

Keys are stored hashed; a secret key's token is never stored at all. So a lost secret
key cannot be recovered, only replaced. Rotate in settings, then update the
environment variable wherever it is set. Any source feed using the old key stops
working, by design — see `liveSourceSecret`, which refuses a feed whose key is revoked.

---

## When the journey map is not drawn

The worker runs the Rust engine for every project every 5 minutes, and rebuilds each
in full at 02:37 UTC and after a recompute. A run logs `journey` with the project, the
people and how long it took; a failure logs `journey failed` with the engine's own
message, which never contains a connection string or a key.

- **"The journey engine is not built."** The worker cannot find the binary. The
  container sets `JOURNEY_ENGINE_BIN`; without the container, run `pnpm engine:build`
  and start the worker from the repository.
- **"…skips row-level security. Check WORKER_DATABASE_URL."** The engine will not run
  as a superuser or a role that bypasses RLS. `WORKER_DATABASE_URL` must be
  `dripmetric_app`, never the owner.
- **A map that looks wrong** is rebuilt from raw events by the next full run; nothing
  in `journey_*` is ever the only copy of anything.
