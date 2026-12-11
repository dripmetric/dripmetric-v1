-- 0025_connect.sql — M25. They collect, we connect.
--
-- A founder who already runs DataFast keeps it. Dripmetric stores the founder's
-- DataFast website key (encrypted, like every credential) and asks DataFast where a
-- visitor first came from, once per visitor id that the founder's own events or their
-- Stripe Checkout metadata carried. The answers are raw facts from outside, like
-- Stripe's: the journey engine reads them, and recompute never has to recreate them.

ALTER TABLE sources DROP CONSTRAINT sources_kind_check;
ALTER TABLE sources ADD CONSTRAINT sources_kind_check
  CHECK (kind IN ('segment', 'rudderstack', 'posthog', 'stripe', 'datafast'));

CREATE TABLE datafast_sync (
  source_id   bigint PRIMARY KEY REFERENCES sources (id) ON DELETE CASCADE,
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  -- The key's last four characters, for recognising it. Never more.
  key_hint    text NOT NULL,
  -- Events received after this have not been searched for visitor ids yet.
  searched_through timestamptz,
  last_run_at timestamptz,
  last_ok_at  timestamptz,
  last_error_kind text CHECK (last_error_kind IN ('auth', 'rate', 'network', 'other')),
  -- Our own words (the client writes them), never DataFast's body or the key.
  last_error  text
);
CREATE UNIQUE INDEX datafast_sync_project_idx ON datafast_sync (project_id);

CREATE TABLE datafast_visitors (
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  visitor_id  uuid NOT NULL,
  user_key    integer NOT NULL,
  -- When one of our events first carried this visitor id.
  seen_at     timestamptz NOT NULL,
  -- pending: not asked yet; found: DataFast answered; unknown: DataFast never saw them.
  state       text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'found', 'unknown')),
  fetched_at  timestamptz,
  referrer_domain text,
  utm_source  text,
  utm_medium  text,
  utm_campaign text,
  country     text,
  first_seen_at timestamptz,
  PRIMARY KEY (project_id, visitor_id),
  -- Erasing a person erases what DataFast said about them (delete-user.ts relies on it).
  FOREIGN KEY (project_id, user_key) REFERENCES end_users (project_id, user_key) ON DELETE CASCADE,
  CHECK ((state = 'pending') = (fetched_at IS NULL))
);
CREATE INDEX datafast_visitors_pending_idx ON datafast_visitors (project_id, seen_at)
  WHERE state = 'pending';
CREATE INDEX datafast_visitors_user_idx ON datafast_visitors (project_id, user_key);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['datafast_sync', 'datafast_visitors'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (project_id = app_current_project_id()) WITH CHECK (project_id = app_current_project_id())',
      t || '_scoped', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (app_rls_bypassed()) WITH CHECK (app_rls_bypassed())',
      t || '_bypass', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO dripmetric_app', t);
  END LOOP;
END
$$;
