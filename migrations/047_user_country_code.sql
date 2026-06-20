ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS country_code TEXT NOT NULL DEFAULT 'SG';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_profiles_country_code_check'
      AND conrelid = 'user_profiles'::regclass
  ) THEN
    ALTER TABLE user_profiles
      ADD CONSTRAINT user_profiles_country_code_check
      CHECK (country_code IN ('SG', 'OTHER'));
  END IF;
END $$;

UPDATE user_profiles
SET country_code = 'SG'
WHERE country_code IS NULL;
