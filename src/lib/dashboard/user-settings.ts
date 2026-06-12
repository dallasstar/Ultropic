import { pool } from "@/lib/db";
import { DEFAULT_TIMEZONE } from "@/lib/time";

export type UserProfile = {
  userId: string;
  name: string | null;
  email: string | null;
  postalCode: string | null;
  // Geocoded from the postal code via OneMap at save time (migration 021).
  // NULL when geocoding hasn't run or failed; consumers must degrade.
  latitude: number | null;
  longitude: number | null;
  timezone: string;
  onboardingCompleted: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type TrainingConfiguration = {
  userId: string;
  goalsDescription: string | null;
  targetDistance: number | null;
  targetDistanceUnit: "km" | "mi" | null;
  targetElevationGain: number | null;
  targetElevationUnit: "m" | "ft" | null;
  targetRaceTimeMinutes: number | null;
  targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
  raceAmbition: "finish" | "finish_strong" | "personal_best" | null;
  raceDate: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type UserProfileRow = {
  user_id: string;
  name: string | null;
  email: string | null;
  postal_code: string | null;
  latitude: string | null;
  longitude: string | null;
  timezone: string | null;
  onboarding_completed: boolean;
  created_at: Date;
  updated_at: Date;
};

type TrainingConfigurationRow = {
  user_id: string;
  goals_description: string | null;
  target_distance: string | null;
  target_distance_unit: "km" | "mi" | null;
  target_elevation_gain: string | null;
  target_elevation_unit: "m" | "ft" | null;
  target_race_time_minutes: number | null;
  target_surface: "technical_trail" | "runnable_trail" | "pavement" | null;
  race_ambition: "finish" | "finish_strong" | "personal_best" | null;
  race_date: string | Date | null;
  created_at: Date;
  updated_at: Date;
};

function numOrNull(value: string | null): number | null {
  if (value === null) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function mapUserProfile(row: UserProfileRow): UserProfile {
  return {
    userId: row.user_id,
    name: row.name,
    email: row.email,
    postalCode: row.postal_code,
    latitude: numOrNull(row.latitude),
    longitude: numOrNull(row.longitude),
    timezone: row.timezone ?? DEFAULT_TIMEZONE,
    onboardingCompleted: row.onboarding_completed,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTrainingConfiguration(
  row: TrainingConfigurationRow,
): TrainingConfiguration {
  return {
    userId: row.user_id,
    goalsDescription: row.goals_description,
    targetDistance:
      row.target_distance === null ? null : Number.parseFloat(row.target_distance),
    targetDistanceUnit: row.target_distance_unit,
    targetElevationGain:
      row.target_elevation_gain === null
        ? null
        : Number.parseFloat(row.target_elevation_gain),
    targetElevationUnit: row.target_elevation_unit,
    targetRaceTimeMinutes: row.target_race_time_minutes,
    targetSurface: row.target_surface,
    raceAmbition: row.race_ambition,
    raceDate:
      row.race_date instanceof Date
        ? row.race_date.toISOString().slice(0, 10)
        : row.race_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getUserProfileByUserId(userId: string) {
  const result = await pool.query<UserProfileRow>(
    `SELECT user_id, name, email, postal_code, latitude, longitude, timezone,
            onboarding_completed, created_at, updated_at
     FROM user_profiles
     WHERE user_id = $1`,
    [userId],
  );

  if (result.rowCount === 0) {
    return null;
  }

  return mapUserProfile(result.rows[0]);
}

export async function upsertUserProfile(
  userId: string,
  values: {
    name: string | null;
    email: string | null;
    postalCode: string | null;
    timezone?: string | null;
  },
) {
  const result = await pool.query<UserProfileRow>(
    `INSERT INTO user_profiles (user_id, name, email, postal_code, timezone)
     VALUES ($1, $2, $3, $4, COALESCE($5, 'Asia/Singapore'))
     ON CONFLICT (user_id) DO UPDATE SET
       name = EXCLUDED.name,
       email = EXCLUDED.email,
       postal_code = EXCLUDED.postal_code,
       timezone = COALESCE($5, user_profiles.timezone),
       updated_at = NOW()
     RETURNING user_id, name, email, postal_code, latitude, longitude, timezone,
               onboarding_completed, created_at, updated_at`,
    [userId, values.name, values.email, values.postalCode, values.timezone ?? null],
  );

  return mapUserProfile(result.rows[0]);
}

/**
 * Store geocoded home-base coordinates (best-effort enrichment written after a
 * postal-code save; never part of the main profile upsert so a failed geocode
 * can't clobber a previously good fix with NULLs).
 */
export async function setUserCoordinates(
  userId: string,
  lat: number,
  lon: number,
) {
  await pool.query(
    `UPDATE user_profiles
     SET latitude = $2, longitude = $3, updated_at = NOW()
     WHERE user_id = $1`,
    [userId, lat, lon],
  );
}

export async function getUserTimezone(userId: string): Promise<string> {
  const result = await pool.query<{ timezone: string | null }>(
    `SELECT timezone FROM user_profiles WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0]?.timezone || DEFAULT_TIMEZONE;
}

export async function markOnboardingCompleted(userId: string) {
  await pool.query(
    `INSERT INTO user_profiles (user_id, onboarding_completed)
     VALUES ($1, TRUE)
     ON CONFLICT (user_id) DO UPDATE SET
       onboarding_completed = TRUE,
       updated_at = NOW()`,
    [userId],
  );
}

export async function getTrainingConfigurationByUserId(userId: string) {
  const result = await pool.query<TrainingConfigurationRow>(
    `SELECT
       user_id,
       goals_description,
       target_distance,
       target_distance_unit,
       target_elevation_gain,
       target_elevation_unit,
       target_race_time_minutes,
       target_surface,
       race_ambition,
       race_date,
       created_at,
       updated_at
     FROM training_configurations
     WHERE user_id = $1`,
    [userId],
  );

  if (result.rowCount === 0) {
    return null;
  }

  return mapTrainingConfiguration(result.rows[0]);
}

export async function upsertTrainingConfiguration(
  userId: string,
  values: {
    goalsDescription: string | null;
    targetDistance: number | null;
    targetDistanceUnit: "km" | "mi" | null;
    targetElevationGain: number | null;
    targetElevationUnit: "m" | "ft" | null;
    targetRaceTimeMinutes: number | null;
    targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
    raceAmbition: "finish" | "finish_strong" | "personal_best" | null;
    raceDate: string | null;
  },
) {
  const result = await pool.query<TrainingConfigurationRow>(
    `INSERT INTO training_configurations (
       user_id,
       goals_description,
       target_distance,
       target_distance_unit,
       target_elevation_gain,
       target_elevation_unit,
       target_race_time_minutes,
       target_surface,
       race_ambition,
       race_date
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (user_id) DO UPDATE SET
       goals_description = EXCLUDED.goals_description,
       target_distance = EXCLUDED.target_distance,
       target_distance_unit = EXCLUDED.target_distance_unit,
       target_elevation_gain = EXCLUDED.target_elevation_gain,
       target_elevation_unit = EXCLUDED.target_elevation_unit,
       target_race_time_minutes = EXCLUDED.target_race_time_minutes,
       target_surface = EXCLUDED.target_surface,
       race_ambition = EXCLUDED.race_ambition,
       race_date = EXCLUDED.race_date,
       updated_at = NOW()
     RETURNING
       user_id,
       goals_description,
       target_distance,
       target_distance_unit,
       target_elevation_gain,
       target_elevation_unit,
       target_race_time_minutes,
       target_surface,
       race_ambition,
       race_date,
       created_at,
       updated_at`,
    [
      userId,
      values.goalsDescription,
      values.targetDistance,
      values.targetDistanceUnit,
      values.targetElevationGain,
      values.targetElevationUnit,
      values.targetRaceTimeMinutes,
      values.targetSurface,
      values.raceAmbition,
      values.raceDate,
    ],
  );

  return mapTrainingConfiguration(result.rows[0]);
}

export function isUserProfileComplete(profile: {
  name: string | null;
  email: string | null;
  postalCode: string | null;
}) {
  return Boolean(
    profile.name?.trim() && profile.email?.trim() && profile.postalCode?.trim(),
  );
}

export function isTrainingConfigurationComplete(training: {
  goalsDescription: string | null;
  targetDistance: number | null;
  targetDistanceUnit: "km" | "mi" | null;
  targetElevationGain: number | null;
  targetElevationUnit: "m" | "ft" | null;
  targetRaceTimeMinutes: number | null;
  targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
  raceAmbition: "finish" | "finish_strong" | "personal_best" | null;
  raceDate: string | null;
}) {
  return Boolean(
    training.goalsDescription?.trim() &&
      training.targetDistance !== null &&
      training.targetDistance > 0 &&
      training.targetDistanceUnit &&
      training.targetElevationGain !== null &&
      training.targetElevationGain >= 0 &&
      training.targetElevationUnit &&
      training.targetRaceTimeMinutes !== null &&
      training.targetRaceTimeMinutes > 0 &&
      training.targetSurface &&
      training.raceAmbition &&
      training.raceDate,
  );
}
