-- 030_agentic_coach_foundation.sql
-- Data-model foundation for the agentic coach (see the agentic-coach roadmap).
-- Additive + idempotent. No consumers yet for the daily-state / no-run-window
-- tables — those land with their feature phases; this lays the schema so the
-- agent substrate (audit/undo, memory) and the flexible-mode settings exist.

-- The agent's action log: every tool that CHANGES the plan/config records here,
-- with a before-snapshot for one-tap Undo and a "why" for the runner. Tier: 0
-- silent (state/memory), 1 edit (14-day adjust), 2 regen (goal/race/ambition).
-- Status walks proposed → accepted/applied → undone (or rejected). With
-- propose-and-accept as the default autonomy model, most start 'proposed'.
CREATE TABLE IF NOT EXISTS coach_actions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  tier SMALLINT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed', 'accepted', 'applied', 'undone', 'rejected')),
  reason TEXT,
  params JSONB,
  before_snapshot JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS coach_actions_user_idx
  ON coach_actions (user_id, created_at DESC);

-- Parsed daily subjective state — the runner logs PROSE (they never fill forms),
-- we parse it into these signals and live-reference them when detailing the
-- window. One row per athlete per local day (upsert).
CREATE TABLE IF NOT EXISTS athlete_daily_state (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  sleep_hours NUMERIC,
  sleep_quality TEXT,
  soreness JSONB,                 -- {location, severity, pattern}
  fatigue_level TEXT,             -- low | moderate | high
  fatigue_trajectory TEXT,        -- improving | stable | worsening
  fatigue_type TEXT,              -- training | stress | illness
  work_stress TEXT,               -- none | moderate | high
  motivation TEXT,
  rpe TEXT,                       -- reported effort (trusted; HR is a cross-check)
  fueling JSONB,                  -- {carbs_g, type, gi}
  source TEXT,                    -- chat | run_feedback
  raw TEXT,                       -- the prose this was parsed from
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, date)
);

-- Durable per-athlete memory: discrete facts/preferences/constraints the coach
-- should always remember (no-gym, all-or-nothing risk, route inventory, gear,
-- injury history). The rolling free-text narrative lives on
-- training_configurations.coach_narrative (below).
CREATE TABLE IF NOT EXISTS athlete_memory (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'fact'
    CHECK (kind IN ('fact', 'preference', 'constraint', 'injury', 'gear', 'route')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key)
);

-- Explicit no-run windows (travel / illness / vacation) — the publisher skips
-- these days and the coach plans around them.
CREATE TABLE IF NOT EXISTS no_run_windows (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS no_run_windows_user_idx
  ON no_run_windows (user_id, start_date);

-- Coaching-policy + personalization settings on the training config.
--   plan_mode: 'structured' (dated, ramping) | 'flexible' (undated run menu,
--     ramp suspended) — the anti-churn off-ramp. min_runs_per_week is the
--     flexible-mode maintenance FLOOR (default 4; below that, no coaching value).
ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS plan_mode TEXT NOT NULL DEFAULT 'structured'
    CHECK (plan_mode IN ('structured', 'flexible')),
  ADD COLUMN IF NOT EXISTS min_runs_per_week SMALLINT NOT NULL DEFAULT 4,
  ADD COLUMN IF NOT EXISTS weekday_time_cap_min SMALLINT,
  ADD COLUMN IF NOT EXISTS equipment_profile TEXT,        -- e.g. 'no_gym'
  ADD COLUMN IF NOT EXISTS fun_vs_competition TEXT
    CHECK (fun_vs_competition IN ('fun', 'balanced', 'competitive')),
  ADD COLUMN IF NOT EXISTS all_or_nothing_risk BOOLEAN,
  ADD COLUMN IF NOT EXISTS coach_narrative TEXT;
