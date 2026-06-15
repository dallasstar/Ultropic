-- 027_training_config_anchor.sql
-- Pointer from the active training block to the race it's anchored on. NULL =
-- general / no anchor (legacy general users, and the fall-back state after the
-- last A passes). ON DELETE SET NULL so deleting a race never orphans the config;
-- recomputeAnchor() re-promotes the next A immediately after. The scalar race
-- columns on training_configurations stay as-is and remain what the whole engine
-- reads — now a denormalized cache of the anchor, written only by recomputeAnchor.
ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS anchor_race_id TEXT REFERENCES races(race_id) ON DELETE SET NULL;
