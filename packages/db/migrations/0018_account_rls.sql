-- 0018_account_rls.sql — security hardening after M19. Row-level security on our own
-- account tables.
--
-- 0001 left founder_users, founder_sessions and magic_link_tokens without RLS: they
-- are OUR customers' accounts, not tenant data, and the auth code reaches them through
-- the named escape hatch (`withoutProject('founder-auth')`). That was the gap: a bug
-- in a SCOPED query — a join, a missing WHERE — could read every founder's email,
-- every session hash, every sign-in token hash, across all projects. RLS is the
-- backstop the rest of the schema has (CLAUDE.md, hard invariants); these now have it.
--
--   founder_users      inside a project's scope, only that project's own members —
--                      what "who is on this project" and the report emails need;
--                      everything else through the escape hatch.
--   founder_sessions   the escape hatch only.
--   magic_link_tokens  the escape hatch only.
--   signup_attempts    the escape hatch only (the free audit's abuse guard, M12).

ALTER TABLE founder_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE founder_users FORCE ROW LEVEL SECURITY;
CREATE POLICY founder_users_members ON founder_users FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM project_members pm
     WHERE pm.user_id = founder_users.id AND pm.project_id = app_current_project_id()
  ));
CREATE POLICY founder_users_bypass ON founder_users
  USING (app_rls_bypassed()) WITH CHECK (app_rls_bypassed());

ALTER TABLE founder_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE founder_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY founder_sessions_bypass ON founder_sessions
  USING (app_rls_bypassed()) WITH CHECK (app_rls_bypassed());

ALTER TABLE magic_link_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE magic_link_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY magic_link_tokens_bypass ON magic_link_tokens
  USING (app_rls_bypassed()) WITH CHECK (app_rls_bypassed());

ALTER TABLE signup_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE signup_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY signup_attempts_bypass ON signup_attempts
  USING (app_rls_bypassed()) WITH CHECK (app_rls_bypassed());
