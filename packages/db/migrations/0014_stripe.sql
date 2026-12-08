-- 0014_stripe.sql — M15. Stripe, read-only.
--
-- A client connects Stripe by pasting a RESTRICTED key with read permissions only. The
-- worker polls Stripe's Events API and, once, reads 90 days of history; both turn
-- Stripe's objects into the catalog's own billing events and send them through the
-- same pipeline as every other source (docs/build-plan.md M15).
--
-- Stripe is a `sources` row like Segment or PostHog: same encrypted secret column,
-- same link to the project's ingest key, same "one live source per kind" index, same
-- row-level security. What is new is the sync state, because a poll has a cursor and a
-- webhook does not.

ALTER TABLE sources DROP CONSTRAINT sources_kind_check;
ALTER TABLE sources ADD CONSTRAINT sources_kind_check
  CHECK (kind IN ('segment', 'rudderstack', 'posthog', 'stripe'));

CREATE TABLE stripe_sync (
  source_id   bigint PRIMARY KEY REFERENCES sources (id) ON DELETE CASCADE,
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,

  /*
   * The one-time history read.
   *
   * `pending` until the worker picks it up, `done` once 90 days are in. Stripe keeps
   * events for about 30 days, so the oldest 60 come from the list endpoints and carry
   * only facts with exact timestamps (paid invoices, trials, cancellations) — never a
   * guessed failure date.
   */
  backfill_state   text NOT NULL DEFAULT 'pending'
                   CHECK (backfill_state IN ('pending', 'running', 'done', 'failed')),
  backfill_from    timestamptz,
  backfill_done_at timestamptz,

  /*
   * The newest Stripe event already turned into messages. Stripe lists events newest
   * first; the next poll asks for everything after this id. Null until the first
   * successful read.
   */
  events_cursor    text,

  /*
   * When this project stopped trusting its own billing events and started trusting
   * Stripe's. Before it, history skips any billing event the founder already sent
   * themselves (so nothing counts twice and nothing is deleted); after it, the
   * pipeline filters the founder's copies as `billing_owned_by_stripe`.
   */
  owns_billing_since timestamptz NOT NULL DEFAULT now(),

  /*
   * Enough to recognise the key on the settings screen ("rk_live_…a1b2"), and no more.
   * The key itself is only in `sources.secret_ciphertext`; this is so the screen never
   * has to decrypt it to show which key is connected.
   */
  key_mode text NOT NULL CHECK (key_mode IN ('live', 'test')),
  key_hint text NOT NULL CHECK (char_length(key_hint) = 4),

  last_poll_at  timestamptz,
  last_ok_at    timestamptz,
  /*
   * Why the last read failed, in a word the settings screen can explain:
   * `auth` (key revoked or wrong), `permission` (a read permission is missing),
   * `rate` (Stripe said slow down), `network`, `other`. The text is ours, never
   * Stripe's raw response, so it cannot carry anything Stripe echoed back.
   */
  last_error_kind text CHECK (last_error_kind IN ('auth', 'permission', 'rate', 'network', 'other')),
  last_error      text,

  objects_read   bigint NOT NULL DEFAULT 0,
  messages_sent  bigint NOT NULL DEFAULT 0,
  /* Payments we could not tie to a person: counted in totals, shown as unlinked. */
  unlinked_messages bigint NOT NULL DEFAULT 0,

  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX stripe_sync_project_idx ON stripe_sync (project_id);

ALTER TABLE stripe_sync ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_sync FORCE ROW LEVEL SECURITY;
CREATE POLICY stripe_sync_scoped ON stripe_sync
  USING (project_id = app_current_project_id())
  WITH CHECK (project_id = app_current_project_id());
CREATE POLICY stripe_sync_bypass ON stripe_sync
  USING (app_rls_bypassed()) WITH CHECK (app_rls_bypassed());

GRANT SELECT, INSERT, UPDATE, DELETE ON stripe_sync TO dripmetric_app;
