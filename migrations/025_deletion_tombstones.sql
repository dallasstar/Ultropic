-- 025_deletion_tombstones.sql
-- Minimal tombstone retained for ~6 months after account deletion. Lets us
-- (a) honour the privacy policy's stated 6-month retention window, and (b) stop
-- trial-farming: a re-signup with the same email within 6 months carries over
-- the prior trial instead of getting a fresh one. Holds NO plaintext PII — only
-- a peppered HMAC of the normalised email (pseudonymous), the prior trial end,
-- and the deletion time. NOT foreign-keyed to "user" (it must SURVIVE the user
-- cascade). A daily job hard-purges rows older than 6 months, after which a
-- fresh trial is allowed again.
CREATE TABLE IF NOT EXISTS deletion_tombstones (
  email_hash TEXT PRIMARY KEY,
  last_trial_ended_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS deletion_tombstones_deleted_at_idx
  ON deletion_tombstones (deleted_at);
