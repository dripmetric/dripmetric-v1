-- 0020_observe_only.sql — the product runs without a person in the loop.
--
-- The done-for-you service (M17–M19) is dropped: no operator console, no hours log,
-- no recommendations an operator proposes, no monthly report a person reviews. The
-- engine watches and the founder is told. Applied migrations are never edited, so
-- the removal is its own migration.
--
-- Kept from M17: members and invitations (a cofounder still needs a seat).

-- Projects that were moved onto the managed plan go to the paid self-serve plan,
-- which has every feature the managed plan had.
UPDATE projects SET plan_code = 'starter' WHERE plan_code = 'managed';
DELETE FROM plans WHERE code = 'managed';

-- The monthly report feature flag existed only for the managed plan.
UPDATE plans SET features = features - 'monthly_report';

DROP TABLE IF EXISTS monthly_reports;
DROP TABLE IF EXISTS recommendations;
DROP TABLE IF EXISTS operator_time;

DELETE FROM report_runs WHERE kind = 'monthly';
ALTER TABLE report_runs DROP CONSTRAINT IF EXISTS report_runs_kind_check;
ALTER TABLE report_runs
  ADD CONSTRAINT report_runs_kind_check CHECK (kind IN ('weekly', 'digest'));
