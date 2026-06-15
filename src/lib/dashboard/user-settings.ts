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

export type MetricSource = "self_reported" | "device";
export type GoalType = "general" | "race";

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
  // Progressive-onboarding survey fields (migration 024). goalType drives the
  // no-race "general improvement" path, which specialises on priorityRaceDistanceKm.
  goalType: GoalType | null;
  priorityRaceDistanceKm: number | null;
  availableDays: string[] | null;
  // Frozen-at-plan-creation snapshot the volume/pace ramps were built from.
  reportedWeeklyVolumeKm: number | null;
  reportedWeeklyVolumeKmSource: MetricSource | null;
  reportedWeeklyVolumeKmCapturedAt: Date | null;
  reportedZone2PaceSPerKm: number | null;
  reportedZone2PaceSource: MetricSource | null;
  reportedZone2PaceCapturedAt: Date | null;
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
  goal_type: GoalType | null;
  priority_race_distance_km: string | null;
  available_days: string[] | null;
  reported_weekly_volume_km: string | null;
  reported_weekly_volume_km_source: MetricSource | null;
  reported_weekly_volume_km_captured_at: Date | null;
  reported_zone2_pace_s_per_km: number | null;
  reported_zone2_pace_source: MetricSource | null;
  reported_zone2_pace_captured_at: Date | null;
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
    goalType: row.goal_type,
    priorityRaceDistanceKm: numOrNull(row.priority_race_distance_km),
    availableDays: row.available_days,
    reportedWeeklyVolumeKm: numOrNull(row.reported_weekly_volume_km),
    reportedWeeklyVolumeKmSource: row.reported_weekly_volume_km_source,
    reportedWeeklyVolumeKmCapturedAt: row.reported_weekly_volume_km_captured_at,
    reportedZone2PaceSPerKm: row.reported_zone2_pace_s_per_km,
    reportedZone2PaceSource: row.reported_zone2_pace_source,
    reportedZone2PaceCapturedAt: row.reported_zone2_pace_captured_at,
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
       goal_type,
       priority_race_distance_km,
       available_days,
       reported_weekly_volume_km,
       reported_weekly_volume_km_source,
       reported_weekly_volume_km_captured_at,
       reported_zone2_pace_s_per_km,
       reported_zone2_pace_source,
       reported_zone2_pace_captured_at,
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
       goal_type,
       priority_race_distance_km,
       available_days,
       reported_weekly_volume_km,
       reported_weekly_volume_km_source,
       reported_weekly_volume_km_captured_at,
       reported_zone2_pace_s_per_km,
       reported_zone2_pace_source,
       reported_zone2_pace_captured_at,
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

/**
 * Whether a config has enough to generate a plan: EITHER a fully-specified race
 * goal, OR a no-race "general improvement" goal (goal type + a priority distance
 * + an ambition). Used to gate plan generation/regeneration so the no-race path
 * isn't blocked by the race-only completeness check.
 */
export function isPlannableConfiguration(t: TrainingConfiguration): boolean {
  if (isTrainingConfigurationComplete(t)) return true;
  return Boolean(
    t.goalType === "general" &&
      t.priorityRaceDistanceKm != null &&
      t.priorityRaceDistanceKm > 0 &&
      t.raceAmbition,
  );
}

// --- Progressive onboarding: survey capture + frozen reported metrics --------

type Surface = "technical_trail" | "runnable_trail" | "pavement";
type Ambition = "finish" | "finish_strong" | "personal_best";

export type OnboardingInputs = {
  userId: string;
  goalType: GoalType | null;
  priorityRaceDistanceKm: number | null;
  ambition: Ambition | null;
  availableDays: string[];
  weeklyVolumeKm: number | null;
  weeklyVolumeKmCapturedAt: Date | null;
  weeklyVolumeKmSource: MetricSource | null;
  zone2PaceSPerKm: number | null;
  zone2PaceCapturedAt: Date | null;
  zone2PaceSource: MetricSource | null;
  upcomingRaceDistanceKm: number | null;
  upcomingRaceElevationGainM: number | null;
  upcomingRaceSurface: Surface | null;
  upcomingRaceTargetTimeMinutes: number | null;
  upcomingRaceDate: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type OnboardingInputsRow = {
  user_id: string;
  goal_type: GoalType | null;
  priority_race_distance_km: string | null;
  ambition: Ambition | null;
  available_days: string[];
  weekly_volume_km: string | null;
  weekly_volume_km_captured_at: Date | null;
  weekly_volume_km_source: MetricSource | null;
  zone2_pace_s_per_km: number | null;
  zone2_pace_captured_at: Date | null;
  zone2_pace_source: MetricSource | null;
  upcoming_race_distance_km: string | null;
  upcoming_race_elevation_gain_m: string | null;
  upcoming_race_surface: Surface | null;
  upcoming_race_target_time_minutes: number | null;
  upcoming_race_date: string | Date | null;
  created_at: Date;
  updated_at: Date;
};

function mapOnboardingInputs(row: OnboardingInputsRow): OnboardingInputs {
  return {
    userId: row.user_id,
    goalType: row.goal_type,
    priorityRaceDistanceKm: numOrNull(row.priority_race_distance_km),
    ambition: row.ambition,
    availableDays: row.available_days ?? [],
    weeklyVolumeKm: numOrNull(row.weekly_volume_km),
    weeklyVolumeKmCapturedAt: row.weekly_volume_km_captured_at,
    weeklyVolumeKmSource: row.weekly_volume_km_source,
    zone2PaceSPerKm: row.zone2_pace_s_per_km,
    zone2PaceCapturedAt: row.zone2_pace_captured_at,
    zone2PaceSource: row.zone2_pace_source,
    upcomingRaceDistanceKm: numOrNull(row.upcoming_race_distance_km),
    upcomingRaceElevationGainM: numOrNull(row.upcoming_race_elevation_gain_m),
    upcomingRaceSurface: row.upcoming_race_surface,
    upcomingRaceTargetTimeMinutes: row.upcoming_race_target_time_minutes,
    upcomingRaceDate:
      row.upcoming_race_date instanceof Date
        ? row.upcoming_race_date.toISOString().slice(0, 10)
        : row.upcoming_race_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const ONBOARDING_INPUTS_COLUMNS = `
  user_id, goal_type, priority_race_distance_km, ambition, available_days,
  weekly_volume_km, weekly_volume_km_captured_at, weekly_volume_km_source,
  zone2_pace_s_per_km, zone2_pace_captured_at, zone2_pace_source,
  upcoming_race_distance_km, upcoming_race_elevation_gain_m, upcoming_race_surface,
  upcoming_race_target_time_minutes, upcoming_race_date, created_at, updated_at`;

export async function getOnboardingInputsByUserId(
  userId: string,
): Promise<OnboardingInputs | null> {
  const result = await pool.query<OnboardingInputsRow>(
    `SELECT ${ONBOARDING_INPUTS_COLUMNS} FROM onboarding_inputs WHERE user_id = $1`,
    [userId],
  );
  return result.rowCount === 0 ? null : mapOnboardingInputs(result.rows[0]);
}

export type OnboardingInputsWrite = {
  goalType: GoalType | null;
  priorityRaceDistanceKm: number | null;
  ambition: Ambition | null;
  availableDays: string[];
  weeklyVolumeKm: number | null;
  weeklyVolumeKmSource: MetricSource | null;
  zone2PaceSPerKm: number | null;
  zone2PaceSource: MetricSource | null;
  upcomingRaceDistanceKm: number | null;
  upcomingRaceElevationGainM: number | null;
  upcomingRaceSurface: Surface | null;
  upcomingRaceTargetTimeMinutes: number | null;
  upcomingRaceDate: string | null;
};

/**
 * Upsert the survey capture. The captured-at timestamp for each metric is
 * stamped to NOW() when (and only when) a value is present, so reconciliation
 * can later measure how stale a self-report is.
 */
export async function upsertOnboardingInputs(
  userId: string,
  v: OnboardingInputsWrite,
): Promise<OnboardingInputs> {
  const result = await pool.query<OnboardingInputsRow>(
    `INSERT INTO onboarding_inputs (
       user_id, goal_type, priority_race_distance_km, ambition, available_days,
       weekly_volume_km, weekly_volume_km_source, weekly_volume_km_captured_at,
       zone2_pace_s_per_km, zone2_pace_source, zone2_pace_captured_at,
       upcoming_race_distance_km, upcoming_race_elevation_gain_m,
       upcoming_race_surface, upcoming_race_target_time_minutes,
       upcoming_race_date, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, CASE WHEN $6::numeric IS NULL THEN NULL ELSE NOW() END,
       $8, $9, CASE WHEN $8::integer IS NULL THEN NULL ELSE NOW() END,
       $10, $11, $12, $13, $14, NOW()
     )
     ON CONFLICT (user_id) DO UPDATE SET
       goal_type = EXCLUDED.goal_type,
       priority_race_distance_km = EXCLUDED.priority_race_distance_km,
       ambition = EXCLUDED.ambition,
       available_days = EXCLUDED.available_days,
       weekly_volume_km = EXCLUDED.weekly_volume_km,
       weekly_volume_km_source = EXCLUDED.weekly_volume_km_source,
       weekly_volume_km_captured_at = EXCLUDED.weekly_volume_km_captured_at,
       zone2_pace_s_per_km = EXCLUDED.zone2_pace_s_per_km,
       zone2_pace_source = EXCLUDED.zone2_pace_source,
       zone2_pace_captured_at = EXCLUDED.zone2_pace_captured_at,
       upcoming_race_distance_km = EXCLUDED.upcoming_race_distance_km,
       upcoming_race_elevation_gain_m = EXCLUDED.upcoming_race_elevation_gain_m,
       upcoming_race_surface = EXCLUDED.upcoming_race_surface,
       upcoming_race_target_time_minutes = EXCLUDED.upcoming_race_target_time_minutes,
       upcoming_race_date = EXCLUDED.upcoming_race_date,
       updated_at = NOW()
     RETURNING ${ONBOARDING_INPUTS_COLUMNS}`,
    [
      userId,
      v.goalType,
      v.priorityRaceDistanceKm,
      v.ambition,
      v.availableDays,
      v.weeklyVolumeKm,
      v.weeklyVolumeKmSource,
      v.zone2PaceSPerKm,
      v.zone2PaceSource,
      v.upcomingRaceDistanceKm,
      v.upcomingRaceElevationGainM,
      v.upcomingRaceSurface,
      v.upcomingRaceTargetTimeMinutes,
      v.upcomingRaceDate,
    ],
  );
  return mapOnboardingInputs(result.rows[0]);
}

/**
 * Mirror every plan-relevant survey field into training_configurations in one
 * upsert (a brand-new user may have no config row yet). Terrain + elevation apply
 * to BOTH general and race goals — the engine's vertical ramp keys off them for
 * the priority distance, not just races. Race-only fields (target distance/time/
 * race date) are passed null for a general goal.
 */
/**
 * After a goal race has been run (and there's no next race), convert the goal to
 * general fitness so the engine builds a continuous block instead of pointing at
 * a past date. Clears race_date (and target time, which only meant the race);
 * keeps priority distance, terrain, elevation, and ambition as the general
 * specialization so the new block trains the same shape.
 */
export async function convertRaceGoalToGeneral(userId: string): Promise<void> {
  await pool.query(
    `UPDATE training_configurations
     SET goal_type = 'general',
         race_date = NULL,
         target_race_time_minutes = NULL,
         updated_at = NOW()
     WHERE user_id = $1`,
    [userId],
  );
}

export async function setTrainingConfigSurveyFields(
  userId: string,
  v: {
    goalType: GoalType | null;
    priorityRaceDistanceKm: number | null;
    availableDays: string[] | null;
    raceAmbition: Ambition | null;
    goalsDescription?: string | null;
    targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
    targetElevationGain: number | null;
    targetElevationUnit: "m" | "ft" | null;
    targetDistance: number | null;
    targetDistanceUnit: "km" | "mi" | null;
    targetRaceTimeMinutes: number | null;
    raceDate: string | null;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, goal_type, priority_race_distance_km, available_days, race_ambition,
        goals_description, target_surface, target_elevation_gain, target_elevation_unit,
        target_distance, target_distance_unit, target_race_time_minutes, race_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (user_id) DO UPDATE SET
       goal_type = EXCLUDED.goal_type,
       priority_race_distance_km = EXCLUDED.priority_race_distance_km,
       available_days = EXCLUDED.available_days,
       race_ambition = EXCLUDED.race_ambition,
       -- Preserve any prior free-text note when this submit didn't include one.
       goals_description = COALESCE(EXCLUDED.goals_description, training_configurations.goals_description),
       target_surface = EXCLUDED.target_surface,
       target_elevation_gain = EXCLUDED.target_elevation_gain,
       target_elevation_unit = EXCLUDED.target_elevation_unit,
       target_distance = EXCLUDED.target_distance,
       target_distance_unit = EXCLUDED.target_distance_unit,
       target_race_time_minutes = EXCLUDED.target_race_time_minutes,
       race_date = EXCLUDED.race_date,
       updated_at = NOW()`,
    [
      userId,
      v.goalType,
      v.priorityRaceDistanceKm,
      v.availableDays,
      v.raceAmbition,
      v.goalsDescription ?? null,
      v.targetSurface,
      v.targetElevationGain,
      v.targetElevationUnit,
      v.targetDistance,
      v.targetDistanceUnit,
      v.targetRaceTimeMinutes,
      v.raceDate,
    ],
  );
}

/**
 * Freeze the volume/pace snapshot the engine actually built the plan from
 * (value + source + the original capture time, NOT now). Written only by the
 * plan engine at creation time.
 */
export async function freezeReportedMetrics(
  userId: string,
  v: {
    weeklyVolumeKm: number | null;
    weeklyVolumeKmSource: MetricSource | null;
    weeklyVolumeKmCapturedAt: Date | null;
    zone2PaceSPerKm: number | null;
    zone2PaceSource: MetricSource | null;
    zone2PaceCapturedAt: Date | null;
  },
): Promise<void> {
  await pool.query(
    `UPDATE training_configurations SET
       reported_weekly_volume_km = $2,
       reported_weekly_volume_km_source = $3,
       reported_weekly_volume_km_captured_at = $4,
       reported_zone2_pace_s_per_km = $5,
       reported_zone2_pace_source = $6,
       reported_zone2_pace_captured_at = $7,
       updated_at = NOW()
     WHERE user_id = $1`,
    [
      userId,
      v.weeklyVolumeKm,
      v.weeklyVolumeKmSource,
      v.weeklyVolumeKmCapturedAt,
      v.zone2PaceSPerKm,
      v.zone2PaceSource,
      v.zone2PaceCapturedAt,
    ],
  );
}
