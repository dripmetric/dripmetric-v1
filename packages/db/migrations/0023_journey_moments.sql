-- 0023_journey_moments.sql — M22. What on the map needs the founder, ranked.
--
-- Written only by the journey engine, rebuilt whole on every run like the map itself
-- (CLAUDE.md rule 10). A moment groups people ("3 paying customers' cards failed")
-- and points at a place on the map, where the people are listed.
--
-- No identity here either: the headline is the same sentence on a free project and a
-- paid one. Money and dates are added by the screen or message, in the founder's own
-- currency format and time zone.
CREATE TABLE journey_moments (
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  -- Stable across runs for the same thing: `card-failed`, `stuck-now:step:12`.
  key         text NOT NULL,
  kind        text NOT NULL CHECK (kind IN (
                'tracking-quiet', 'card-failed', 'disputed', 'step-worse', 'stuck-now',
                'cancelling', 'source-weaker', 'quiet-payers', 'cancelled', 'refunded')),
  -- 1 is the most important: tracking first, then how soon, how sure, money, people.
  rank        integer NOT NULL CHECK (rank > 0),
  node_key    text,
  people      integer NOT NULL DEFAULT 0,
  -- When the oldest of it began and the newest: a message is about what is newer
  -- than the last one it sent.
  since       timestamptz,
  latest      timestamptz,
  -- 3 today, 2 this week, 1 when you can.
  urgency     smallint NOT NULL CHECK (urgency BETWEEN 1 AND 3),
  certainty   text NOT NULL CHECK (certainty IN ('sure', 'likely')),
  headline    text NOT NULL,
  detail      text NOT NULL,
  money       jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (project_id, key)
);
CREATE INDEX journey_moments_rank_idx ON journey_moments (project_id, rank);

ALTER TABLE journey_moments ENABLE ROW LEVEL SECURITY;
ALTER TABLE journey_moments FORCE ROW LEVEL SECURITY;
CREATE POLICY journey_moments_scoped ON journey_moments
  USING (project_id = app_current_project_id())
  WITH CHECK (project_id = app_current_project_id());
CREATE POLICY journey_moments_bypass ON journey_moments
  USING (app_rls_bypassed()) WITH CHECK (app_rls_bypassed());
GRANT SELECT, INSERT, UPDATE, DELETE ON journey_moments TO dripmetric_app;
