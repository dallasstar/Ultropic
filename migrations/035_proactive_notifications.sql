-- 035_proactive_notifications.sql
-- P1a — proactive email-notify MVP. Additive + idempotent.
--
-- delivered_at marks that the runner has been NOTIFIED of a coach message —
-- either because they were active in-app (the layout marks pending messages on
-- load) or because the hourly sweep emailed them. The sweep emails only coach
-- messages still NULL here, so an active user (who has already seen them) is
-- never emailed. The partial index keeps the sweep's "what's unseen for this
-- user" lookup cheap.
ALTER TABLE coach_messages
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz;

CREATE INDEX IF NOT EXISTS coach_messages_undelivered_idx
  ON coach_messages (user_id)
  WHERE delivered_at IS NULL AND role = 'coach';

-- Notification settings + bookkeeping live on the per-user coaching row.
--   coach_email_paused : the runner unsubscribed from notification emails
--     (coach messages stay in-app; this only mutes the email nudge). Default ON.
--   last_coach_email_at: the daily-cap key — at most ONE notification email per
--     local day. The sweep claims the day atomically before sending.
ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS coach_email_paused boolean NOT NULL DEFAULT FALSE;

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS last_coach_email_at timestamptz;
