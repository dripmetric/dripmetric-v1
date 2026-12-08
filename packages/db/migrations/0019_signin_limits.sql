-- 0019_signin_limits.sql — security review after M19.
--
-- Sign-in links are counted per network, not across everyone.
--
-- The first version of the limit (send-limits.ts) capped sign-in links across ALL
-- addresses at 300 an hour. The review found the flaw: one person spraying 300
-- addresses would lock every founder out of signing in for an hour. Counting per
-- network stops the spray and leaves everyone else alone.
--
-- The address is HASHED, like signup_attempts.ip_hash (0012): it is only ever
-- counted, and an IP address is personal data. Null when no forwarded address could
-- be read, and for links we send on someone's behalf (invitations, new clients),
-- which have their own per-project and per-person limits.

ALTER TABLE magic_link_tokens ADD COLUMN requester_ip_hash bytea;

-- The limit's own queries: the last hour, by network and by address.
CREATE INDEX magic_link_tokens_ip_recent_idx
  ON magic_link_tokens (requester_ip_hash, created_at DESC)
  WHERE requester_ip_hash IS NOT NULL;
CREATE INDEX magic_link_tokens_created_idx ON magic_link_tokens (created_at);
