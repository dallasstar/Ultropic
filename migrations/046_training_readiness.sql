-- Capture the runner's recent readiness for structured stress. These are
-- self-reported inputs: device history can help, but a watch blob often cannot
-- tell whether the runner deliberately did intervals, tempo, trail descent, or
-- race-specific climbing.

ALTER TABLE onboarding_inputs
  ADD COLUMN IF NOT EXISTS readiness_hard_effort_frequency TEXT,
  ADD COLUMN IF NOT EXISTS readiness_recent_long_run_km NUMERIC,
  ADD COLUMN IF NOT EXISTS readiness_trail_vert_exposure TEXT,
  ADD COLUMN IF NOT EXISTS readiness_has_niggle BOOLEAN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_inputs_readiness_hard_effort_frequency_check'
      AND conrelid = 'onboarding_inputs'::regclass
  ) THEN
    ALTER TABLE onboarding_inputs
      ADD CONSTRAINT onboarding_inputs_readiness_hard_effort_frequency_check
      CHECK (
        readiness_hard_effort_frequency IS NULL OR
        readiness_hard_effort_frequency IN ('none', 'occasional', 'weekly', 'twice_or_more_weekly')
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_inputs_readiness_recent_long_run_km_check'
      AND conrelid = 'onboarding_inputs'::regclass
  ) THEN
    ALTER TABLE onboarding_inputs
      ADD CONSTRAINT onboarding_inputs_readiness_recent_long_run_km_check
      CHECK (
        readiness_recent_long_run_km IS NULL OR readiness_recent_long_run_km >= 0
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_inputs_readiness_trail_vert_exposure_check'
      AND conrelid = 'onboarding_inputs'::regclass
  ) THEN
    ALTER TABLE onboarding_inputs
      ADD CONSTRAINT onboarding_inputs_readiness_trail_vert_exposure_check
      CHECK (
        readiness_trail_vert_exposure IS NULL OR
        readiness_trail_vert_exposure IN ('none', 'some', 'weekly', 'regular')
      );
  END IF;
END $$;

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS readiness_hard_effort_frequency TEXT,
  ADD COLUMN IF NOT EXISTS readiness_recent_long_run_km NUMERIC,
  ADD COLUMN IF NOT EXISTS readiness_trail_vert_exposure TEXT,
  ADD COLUMN IF NOT EXISTS readiness_has_niggle BOOLEAN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'training_configurations_readiness_hard_effort_frequency_check'
      AND conrelid = 'training_configurations'::regclass
  ) THEN
    ALTER TABLE training_configurations
      ADD CONSTRAINT training_configurations_readiness_hard_effort_frequency_check
      CHECK (
        readiness_hard_effort_frequency IS NULL OR
        readiness_hard_effort_frequency IN ('none', 'occasional', 'weekly', 'twice_or_more_weekly')
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'training_configurations_readiness_recent_long_run_km_check'
      AND conrelid = 'training_configurations'::regclass
  ) THEN
    ALTER TABLE training_configurations
      ADD CONSTRAINT training_configurations_readiness_recent_long_run_km_check
      CHECK (
        readiness_recent_long_run_km IS NULL OR readiness_recent_long_run_km >= 0
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'training_configurations_readiness_trail_vert_exposure_check'
      AND conrelid = 'training_configurations'::regclass
  ) THEN
    ALTER TABLE training_configurations
      ADD CONSTRAINT training_configurations_readiness_trail_vert_exposure_check
      CHECK (
        readiness_trail_vert_exposure IS NULL OR
        readiness_trail_vert_exposure IN ('none', 'some', 'weekly', 'regular')
      );
  END IF;
END $$;
