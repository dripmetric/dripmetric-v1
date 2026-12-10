-- 0022_journey_tree.sql — M21. The journey: one map of the product, every person on it.
--
-- Written only by the journey engine (engine/, Rust), rebuilt whole on every run, read
-- by the dashboard and the messages. Derived state: a full run reproduces every row
-- from raw events and settings (CLAUDE.md rule 10).
--
-- No identity is stored here: people are their user_key, and the dashboard decides
-- what a founder may see about them through can(project, 'reveal_identity').

-- ---------------------------------------------------------------------------
-- The places on the map: sources, the founder's own steps, Paid, and the outcomes
-- that hang off them (stuck, gone quiet; renewed, card failed, cancelled, …).
--
-- `col` and `row` are the layout: sources in column 0, steps left to right, outcomes
-- under their step or to the right of Paid. The engine decides it so every screen
-- draws the same map.
-- ---------------------------------------------------------------------------
CREATE TABLE journey_nodes (
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  key         text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('source', 'step', 'paid', 'outcome')),
  label       text NOT NULL,
  col         integer NOT NULL,
  "row"       integer NOT NULL,
  step_id     integer,
  optional    boolean NOT NULL DEFAULT false,
  people      integer NOT NULL DEFAULT 0,
  -- reached, through, moving, stuck, left, cameBack, visitors, paid.
  counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
  health      text NOT NULL CHECK (health IN ('good', 'bad', 'unknown')),
  severity    smallint NOT NULL DEFAULT 0 CHECK (severity BETWEEN 0 AND 3),
  -- One plain sentence with the numbers in it, and the shares it compared.
  reason      text NOT NULL,
  rate        double precision,
  benchmark   double precision,
  -- Per currency: minor units, real or estimate, and how it was computed.
  money       jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (project_id, key),
  -- Bad has a range; good and unknown have none.
  CHECK ((health = 'bad') = (severity > 0))
);

-- ---------------------------------------------------------------------------
-- The branches between places, each judged on its own: a step's "got through",
-- a source's sign-up rate, an outcome's share of paying customers.
-- ---------------------------------------------------------------------------
CREATE TABLE journey_edges (
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  from_key    text NOT NULL,
  to_key      text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('source', 'next', 'stuck', 'left', 'outcome')),
  people      integer NOT NULL DEFAULT 0,
  health      text NOT NULL CHECK (health IN ('good', 'bad', 'unknown')),
  severity    smallint NOT NULL DEFAULT 0 CHECK (severity BETWEEN 0 AND 3),
  reason      text NOT NULL,
  rate        double precision,
  benchmark   double precision,
  money       jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (project_id, from_key, to_key),
  CHECK ((health = 'bad') = (severity > 0))
);

-- ---------------------------------------------------------------------------
-- Where each person is now. One row per person in the picture (first seen in the
-- last 90 days, billed in them, or paying now).
-- ---------------------------------------------------------------------------
CREATE TABLE journey_people (
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_key    integer NOT NULL,
  node_key    text NOT NULL,
  state       text NOT NULL CHECK (state IN (
                'moving', 'stuck', 'left', 'first-period', 'renewed', 'upgraded',
                'quiet-payer', 'cancelling', 'card-failed', 'cancelled', 'refunded')),
  since       timestamptz NOT NULL,
  source_key  text NOT NULL,
  furthest_position integer,
  came_back_at timestamptz,
  last_seen_at timestamptz,
  -- What they pay, failed to pay, or (an estimate) were worth; minor units.
  value_minor    bigint,
  value_currency text,
  value_basis    text CHECK (value_basis IN ('real', 'estimate')),
  PRIMARY KEY (project_id, user_key),
  FOREIGN KEY (project_id, user_key) REFERENCES end_users (project_id, user_key) ON DELETE CASCADE
);
CREATE INDEX journey_people_place_idx ON journey_people (project_id, node_key, state);

-- The run's headline numbers, so a screen or a message reads one row.
ALTER TABLE journey_runs ADD COLUMN summary jsonb;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['journey_nodes', 'journey_edges', 'journey_people'] LOOP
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
