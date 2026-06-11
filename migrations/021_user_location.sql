-- 021_user_location.sql
-- Geocoded home-base coordinates for the user (from their postal code via
-- OneMap). Open-Meteo's geocoder can't resolve Singapore postal codes, so
-- weather fell back to the island centre — and route recommendations need a
-- real origin for proximity ranking. NULL until a postal code geocodes.
ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS latitude NUMERIC;
ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS longitude NUMERIC;
