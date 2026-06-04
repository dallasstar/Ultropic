-- Per-user display time zone. "Today" on the dashboard must be the user's local
-- calendar day, not the server's UTC day (which made Friday-morning SGT read as
-- Thursday). Default to Asia/Singapore (the app's core market). Adding a NOT NULL
-- column with a constant default backfills every existing user to Singapore,
-- which also satisfies the "migrate existing users to Singapore time" decision.
ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Singapore';

-- Defensive backfill (a no-op once the NOT NULL column exists): guarantee every
-- existing user is on Singapore time. Never overwrites a user's chosen zone,
-- because a set timezone is non-null.
UPDATE user_profiles SET timezone = 'Asia/Singapore' WHERE timezone IS NULL;
