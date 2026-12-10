-- 0024_message_moments.sql — M24. What each message told the founder.
--
-- The daily message speaks only when something new needs the founder: a moment the
-- last message did not mention, or one that has grown since. Remembering which
-- moments a message mentioned is how "new" is decided the next day.
ALTER TABLE report_runs ADD COLUMN moment_keys text[] NOT NULL DEFAULT '{}';
