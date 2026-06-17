-- 031_coach_action_links_and_injury.sql
-- Phase 4 (agentic tools). Additive + idempotent (030 style). No new tables —
-- coach_actions, athlete_daily_state and no_run_windows already exist from 030.
--   (a) Link a surfaced coach_action to the coach message that proposed/applied
--       it, so Accept / Dismiss / Undo cards hydrate on reload + on other devices
--       via the existing whole-thread fetch. Nullable, no FK — coach_actions and
--       coach_messages stay decoupled (an orphaned link is harmless).
--   (b) Acute-injury signal parsed from the runner's prose (transient daily
--       state; durable injury history lives in athlete_memory.kind='injury').
--   (c) A partial index for the pending/applied action lookups the cards drive.

ALTER TABLE coach_messages
  ADD COLUMN IF NOT EXISTS action_id TEXT;
CREATE INDEX IF NOT EXISTS coach_messages_action_idx
  ON coach_messages (action_id) WHERE action_id IS NOT NULL;

ALTER TABLE athlete_daily_state
  ADD COLUMN IF NOT EXISTS injury_severity TEXT
    CHECK (injury_severity IS NULL OR injury_severity IN ('mild', 'moderate', 'severe'));

CREATE INDEX IF NOT EXISTS coach_actions_pending_idx
  ON coach_actions (user_id, created_at DESC)
  WHERE status IN ('proposed', 'applied');
