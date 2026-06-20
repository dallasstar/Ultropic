ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS country_code TEXT NOT NULL DEFAULT 'SG';

ALTER TABLE user_profiles
  ADD CONSTRAINT user_profiles_country_code_check
  CHECK (country_code IN ('SG', 'OTHER'));

UPDATE user_profiles
SET country_code = 'SG'
WHERE country_code IS NULL;
