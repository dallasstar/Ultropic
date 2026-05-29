-- Coach-driven plan adaptation: store the "Plan updated" summary alongside the
-- coach message that triggered it. Idempotent.

ALTER TABLE coach_messages
  ADD COLUMN IF NOT EXISTS adaptations JSONB;
