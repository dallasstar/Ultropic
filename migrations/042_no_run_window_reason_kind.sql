-- 042_no_run_window_reason_kind.sql
-- Make no-run windows machine-readable enough for safe return-to-run logic.
-- Existing rows keep NULL and retain previous behaviour.

ALTER TABLE no_run_windows
  ADD COLUMN IF NOT EXISTS reason_kind TEXT
    CHECK (reason_kind IN ('injury', 'illness', 'travel', 'life'));

CREATE INDEX IF NOT EXISTS no_run_windows_user_end_idx
  ON no_run_windows (user_id, end_date);
