import { createHash, randomUUID } from "node:crypto";

import { pool } from "@/lib/db";
import { DEFAULT_TIMEZONE, todayInTimeZone } from "@/lib/time";
import type {
  VolumeSanityAudit,
  VolumeSanityStatus,
} from "@/lib/training-plans/volume-sanity";
import type {
  ReadinessHardEffortFrequency,
  ReadinessTrailVertExposure,
} from "@/lib/training-plans/readiness";

export type UserProfile = {
  userId: string;
  name: string | null;
  email: string | null;
  countryCode: CountryCode;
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

export type CountryCode = "SG" | "OTHER";
export type MetricSource = "self_reported" | "device";
export type GoalType = "general" | "race";
export type RacePriority = "A" | "B" | "C";
export type RaceStatus = "planned" | "completed" | "skipped";
export type WeekdayAbbr = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";

// A first-class race on the athlete's calendar (migration 026). Field names
// mirror the training_configurations scalar names INCLUDING units, so promoting
// the anchor race onto the config (recomputeAnchor) is a copy with no conversion.
export type Race = {
  raceId: string;
  userId: string;
  name: string | null;
  raceDate: string; // YYYY-MM-DD
  priority: RacePriority;
  distance: number | null;
  distanceUnit: "km" | "mi" | null;
  elevationGain: number | null;
  elevationUnit: "m" | "ft" | null;
  targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
  targetTimeMinutes: number | null;
  ambition: "finish" | "finish_strong" | "personal_best" | null;
  notes: string | null;
  status: RaceStatus;
  completedAt: Date | null;
  resultTimeMinutes: number | null;
  resultDistance: number | null;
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
  // Progressive-onboarding survey fields (migration 024). goalType drives the
  // no-race "general improvement" path, which specialises on priorityRaceDistanceKm.
  goalType: GoalType | null;
  priorityRaceDistanceKm: number | null;
  availableDays: string[] | null;
  preferredLongRunDay: WeekdayAbbr | null;
  // The race whose scalars + goal_type currently populate this row's race
  // columns (the "anchor"). NULL = general / no anchor. Written only by
  // recomputeAnchor (migration 027).
  anchorRaceId: string | null;
  // Frozen-at-plan-creation snapshot the volume/pace ramps were built from.
  reportedWeeklyVolumeKm: number | null;
  reportedWeeklyVolumeKmSource: MetricSource | null;
  reportedWeeklyVolumeKmCapturedAt: Date | null;
  weeklyVolumeRawKm: number | null;
  weeklyVolumeSanityStatus: VolumeSanityStatus | null;
  weeklyVolumeSanityAudit: VolumeSanityAudit | null;
  readinessHardEffortFrequency: ReadinessHardEffortFrequency | null;
  readinessRecentLongRunKm: number | null;
  readinessTrailVertExposure: ReadinessTrailVertExposure | null;
  readinessHasNiggle: boolean | null;
  reportedWeeklyDurationMin: number | null;
  reportedWeeklyDurationSource: MetricSource | null;
  reportedWeeklyDurationCapturedAt: Date | null;
  reportedZone2PaceSPerKm: number | null;
  reportedZone2PaceSource: MetricSource | null;
  reportedZone2PaceCapturedAt: Date | null;
  // Agentic-coach settings (migration 030). plan_mode = the structured/flexible
  // off-ramp; minRunsPerWeek = flexible-mode maintenance floor (default 4).
  planMode: "structured" | "flexible";
  minRunsPerWeek: number;
  weekdayTimeCapMin: number | null;
  equipmentProfile: string | null;
  funVsCompetition: "fun" | "balanced" | "competitive" | null;
  allOrNothingRisk: boolean | null;
  coachNarrative: string | null;
  // Phase 6: coach communication cadence. feedback = how sparse post-run comments
  // are; checkIn = the proactive weekly check-in cadence.
  coachFeedbackFrequency: "minimal" | "balanced" | "detailed";
  checkInFrequency: "weekly" | "biweekly" | "off";
  // P1a: whether the runner muted coach notification emails (the unsubscribe flag).
  coachEmailPaused: boolean;
  createdAt: Date;
  updatedAt: Date;
};

type UserProfileRow = {
  user_id: string;
  name: string | null;
  email: string | null;
  country_code: CountryCode | null;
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
  preferred_long_run_day: WeekdayAbbr | null;
  anchor_race_id: string | null;
  reported_weekly_volume_km: string | null;
  reported_weekly_volume_km_source: MetricSource | null;
  reported_weekly_volume_km_captured_at: Date | null;
  weekly_volume_raw_km: string | null;
  weekly_volume_sanity_status: VolumeSanityStatus | null;
  weekly_volume_sanity_audit: VolumeSanityAudit | null;
  readiness_hard_effort_frequency: ReadinessHardEffortFrequency | null;
  readiness_recent_long_run_km: string | null;
  readiness_trail_vert_exposure: ReadinessTrailVertExposure | null;
  readiness_has_niggle: boolean | null;
  reported_weekly_duration_min: number | null;
  reported_weekly_duration_source: MetricSource | null;
  reported_weekly_duration_captured_at: Date | null;
  reported_zone2_pace_s_per_km: number | null;
  reported_zone2_pace_source: MetricSource | null;
  reported_zone2_pace_captured_at: Date | null;
  plan_mode: "structured" | "flexible";
  min_runs_per_week: number;
  weekday_time_cap_min: number | null;
  equipment_profile: string | null;
  fun_vs_competition: "fun" | "balanced" | "competitive" | null;
  all_or_nothing_risk: boolean | null;
  coach_narrative: string | null;
  coach_feedback_frequency: string | null;
  check_in_frequency: string | null;
  coach_email_paused: boolean | null;
  created_at: Date;
  updated_at: Date;
};

function numOrNull(value: string | null): number | null {
  if (value === null) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function distanceToKm(
  distance: number | null,
  unit: "km" | "mi" | string | null,
): number | null {
  if (distance == null || !(distance > 0)) return null;
  return unit === "mi" ? distance * 1.609344 : distance;
}

function mapUserProfile(row: UserProfileRow): UserProfile {
  return {
    userId: row.user_id,
    name: row.name,
    email: row.email,
    countryCode: row.country_code === "OTHER" ? "OTHER" : "SG",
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
    preferredLongRunDay: row.preferred_long_run_day,
    anchorRaceId: row.anchor_race_id,
    reportedWeeklyVolumeKm: numOrNull(row.reported_weekly_volume_km),
    reportedWeeklyVolumeKmSource: row.reported_weekly_volume_km_source,
    reportedWeeklyVolumeKmCapturedAt: row.reported_weekly_volume_km_captured_at,
    weeklyVolumeRawKm: numOrNull(row.weekly_volume_raw_km),
    weeklyVolumeSanityStatus: row.weekly_volume_sanity_status,
    weeklyVolumeSanityAudit: row.weekly_volume_sanity_audit,
    readinessHardEffortFrequency: row.readiness_hard_effort_frequency,
    readinessRecentLongRunKm: numOrNull(row.readiness_recent_long_run_km),
    readinessTrailVertExposure: row.readiness_trail_vert_exposure,
    readinessHasNiggle: row.readiness_has_niggle,
    reportedWeeklyDurationMin: row.reported_weekly_duration_min,
    reportedWeeklyDurationSource: row.reported_weekly_duration_source,
    reportedWeeklyDurationCapturedAt: row.reported_weekly_duration_captured_at,
    reportedZone2PaceSPerKm: row.reported_zone2_pace_s_per_km,
    reportedZone2PaceSource: row.reported_zone2_pace_source,
    reportedZone2PaceCapturedAt: row.reported_zone2_pace_captured_at,
    planMode: row.plan_mode ?? "structured",
    minRunsPerWeek: row.min_runs_per_week ?? 4,
    coachFeedbackFrequency: (
      ["minimal", "balanced", "detailed"] as const
    ).includes(row.coach_feedback_frequency as "minimal" | "balanced" | "detailed")
      ? (row.coach_feedback_frequency as "minimal" | "balanced" | "detailed")
      : "balanced",
    checkInFrequency: (["weekly", "biweekly", "off"] as const).includes(
      row.check_in_frequency as "weekly" | "biweekly" | "off",
    )
      ? (row.check_in_frequency as "weekly" | "biweekly" | "off")
      : "weekly",
    coachEmailPaused: row.coach_email_paused ?? false,
    weekdayTimeCapMin: row.weekday_time_cap_min,
    equipmentProfile: row.equipment_profile,
    funVsCompetition: row.fun_vs_competition,
    allOrNothingRisk: row.all_or_nothing_risk,
    coachNarrative: row.coach_narrative,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Race calendar (migration 026/027). `races` is the source of truth; the config's
// scalar race columns are a denormalized cache of the nearest future A-race,
// written only by recomputeAnchor().
// ---------------------------------------------------------------------------

type RaceRow = {
  race_id: string;
  user_id: string;
  name: string | null;
  race_date: string | Date;
  priority: RacePriority;
  distance: string | null;
  distance_unit: "km" | "mi" | null;
  elevation_gain: string | null;
  elevation_unit: "m" | "ft" | null;
  target_surface: "technical_trail" | "runnable_trail" | "pavement" | null;
  target_time_minutes: number | null;
  ambition: "finish" | "finish_strong" | "personal_best" | null;
  notes: string | null;
  status: RaceStatus;
  completed_at: Date | null;
  result_time_minutes: number | null;
  result_distance: string | null;
  created_at: Date;
  updated_at: Date;
};

const RACE_COLUMNS = `race_id, user_id, name, race_date, priority, distance,
  distance_unit, elevation_gain, elevation_unit, target_surface,
  target_time_minutes, ambition, notes, status, completed_at,
  result_time_minutes, result_distance, created_at, updated_at`;

function mapRace(row: RaceRow): Race {
  return {
    raceId: row.race_id,
    userId: row.user_id,
    name: row.name,
    raceDate:
      row.race_date instanceof Date
        ? row.race_date.toISOString().slice(0, 10)
        : row.race_date,
    priority: row.priority,
    distance: numOrNull(row.distance),
    distanceUnit: row.distance_unit,
    elevationGain: numOrNull(row.elevation_gain),
    elevationUnit: row.elevation_unit,
    targetSurface: row.target_surface,
    targetTimeMinutes: row.target_time_minutes,
    ambition: row.ambition,
    notes: row.notes,
    status: row.status,
    completedAt: row.completed_at,
    resultTimeMinutes: row.result_time_minutes,
    resultDistance: numOrNull(row.result_distance),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** All of a user's races, soonest first (includes past/completed). */
export async function getRacesByUserId(userId: string): Promise<Race[]> {
  const result = await pool.query<RaceRow>(
    `SELECT ${RACE_COLUMNS} FROM races WHERE user_id = $1 ORDER BY race_date ASC`,
    [userId],
  );
  return result.rows.map(mapRace);
}

export async function getRaceById(raceId: string): Promise<Race | null> {
  const result = await pool.query<RaceRow>(
    `SELECT ${RACE_COLUMNS} FROM races WHERE race_id = $1`,
    [raceId],
  );
  return result.rows[0] ? mapRace(result.rows[0]) : null;
}

/** Races whose date lands within [startDate, endDate] inclusive (the window seam). */
export async function getRacesInRange(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<Race[]> {
  const result = await pool.query<RaceRow>(
    `SELECT ${RACE_COLUMNS} FROM races
     WHERE user_id = $1 AND race_date >= $2 AND race_date <= $3
     ORDER BY race_date ASC`,
    [userId, startDate, endDate],
  );
  return result.rows.map(mapRace);
}

export type RaceInput = {
  name?: string | null;
  raceDate: string;
  priority: RacePriority;
  distance?: number | null;
  distanceUnit?: "km" | "mi" | null;
  elevationGain?: number | null;
  elevationUnit?: "m" | "ft" | null;
  targetSurface?: "technical_trail" | "runnable_trail" | "pavement" | null;
  targetTimeMinutes?: number | null;
  ambition?: "finish" | "finish_strong" | "personal_best" | null;
  notes?: string | null;
};

/**
 * THE chokepoint that keeps training_configurations' race columns in sync with
 * the calendar. Promotes the nearest *planned* A-race with race_date >= today
 * (in the user's timezone) onto the config — its scalars AND goal_type='race' AND
 * target_race_time_minutes — so the whole existing engine keeps reading a
 * single anchor. With no future A, flips to general (mirrors
 * convertRaceGoalToGeneral). Called after every calendar mutation and on app load.
 *
 * Guard: if the user has NO races rows and NO anchor set, this is a NO-OP — so a
 * race user whose race isn't seeded into `races` yet (e.g. before onboarding
 * seeding ships) is never clobbered into general.
 */
export async function recomputeAnchor(userId: string): Promise<boolean> {
  const cfg = await pool.query<{
    anchor_race_id: string | null;
    goal_type: string | null;
    race_date: string | Date | null;
    target_distance: string | null;
    target_distance_unit: string | null;
    target_elevation_gain: string | null;
    target_elevation_unit: string | null;
    target_surface: string | null;
    target_race_time_minutes: number | null;
    race_ambition: string | null;
    priority_race_distance_km: string | null;
  }>(
    `SELECT anchor_race_id, goal_type, race_date, target_distance,
            target_distance_unit, target_elevation_gain, target_elevation_unit,
            target_surface, target_race_time_minutes, race_ambition,
            priority_race_distance_km
     FROM training_configurations WHERE user_id = $1`,
    [userId],
  );
  if (!cfg.rows[0]) return false; // no config yet → nothing to anchor
  const cur = cfg.rows[0];
  const currentAnchor = cur.anchor_race_id;
  const curDate =
    cur.race_date instanceof Date
      ? cur.race_date.toISOString().slice(0, 10)
      : cur.race_date;

  const today = todayInTimeZone(await getUserTimezone(userId));
  const found = await pool.query<RaceRow>(
    `SELECT ${RACE_COLUMNS} FROM races
     WHERE user_id = $1 AND priority = 'A' AND status = 'planned' AND race_date >= $2
     ORDER BY race_date ASC LIMIT 1`,
    [userId, today],
  );
  const anchor = found.rows[0] ? mapRace(found.rows[0]) : null;

  if (anchor) {
    // Did any race-defining field actually move? (distance / date / ambition /
    // elevation / surface / time / the anchor itself.) Only then is a re-
    // periodization warranted — adding a B/C race that doesn't touch the anchor
    // leaves every field identical and reports no change.
    const changed =
      currentAnchor !== anchor.raceId ||
      cur.goal_type !== "race" ||
      curDate !== anchor.raceDate ||
      numOrNull(cur.target_distance) !== anchor.distance ||
      cur.target_distance_unit !== anchor.distanceUnit ||
      numOrNull(cur.priority_race_distance_km) !==
        distanceToKm(anchor.distance, anchor.distanceUnit) ||
      numOrNull(cur.target_elevation_gain) !== anchor.elevationGain ||
      cur.target_elevation_unit !== anchor.elevationUnit ||
      cur.target_surface !== anchor.targetSurface ||
      cur.target_race_time_minutes !== anchor.targetTimeMinutes ||
      cur.race_ambition !== anchor.ambition;
    if (changed) {
      await pool.query(
        `UPDATE training_configurations SET
           anchor_race_id = $2,
           goal_type = 'race',
           race_date = $3,
           target_distance = $4,
           target_distance_unit = $5,
           priority_race_distance_km = $6,
           target_elevation_gain = $7,
           target_elevation_unit = $8,
           target_surface = $9,
           target_race_time_minutes = $10,
           race_ambition = $11,
           updated_at = NOW()
         WHERE user_id = $1`,
        [
          userId,
          anchor.raceId,
          anchor.raceDate,
          anchor.distance,
          anchor.distanceUnit,
          distanceToKm(anchor.distance, anchor.distanceUnit),
          anchor.elevationGain,
          anchor.elevationUnit,
          anchor.targetSurface,
          anchor.targetTimeMinutes,
          anchor.ambition,
        ],
      );
    }
    return changed;
  }

  // No future A. Only flip to general for users on the races system (managed
  // anchor, or any race rows) — never touch a pre-seed race user.
  if (currentAnchor === null) {
    const any = await pool.query(`SELECT 1 FROM races WHERE user_id = $1 LIMIT 1`, [
      userId,
    ]);
    if (any.rowCount === 0) return false;
  }
  const changed =
    currentAnchor !== null ||
    cur.goal_type !== "general" ||
    curDate !== null ||
    cur.target_race_time_minutes !== null;
  if (changed) {
    await pool.query(
      `UPDATE training_configurations SET
         anchor_race_id = NULL,
         goal_type = 'general',
         race_date = NULL,
         target_race_time_minutes = NULL,
         updated_at = NOW()
       WHERE user_id = $1`,
      [userId],
    );
  }
  return changed;
}

/**
 * Create a race, then re-promote the anchor. Returns whether the anchor moved
 * (so the caller can regenerate the plan — adding/changing the goal race must
 * re-periodize, like the onboarding race path does; a B/C race that doesn't
 * touch the anchor reports false and triggers nothing).
 */
export async function createRace(
  userId: string,
  input: RaceInput,
): Promise<{ race: Race; anchorChanged: boolean }> {
  const result = await pool.query<RaceRow>(
    `INSERT INTO races (race_id, user_id, name, race_date, priority, distance,
       distance_unit, elevation_gain, elevation_unit, target_surface,
       target_time_minutes, ambition, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING ${RACE_COLUMNS}`,
    [
      randomUUID(),
      userId,
      input.name ?? null,
      input.raceDate,
      input.priority,
      input.distance ?? null,
      input.distanceUnit ?? null,
      input.elevationGain ?? null,
      input.elevationUnit ?? null,
      input.targetSurface ?? null,
      input.targetTimeMinutes ?? null,
      input.ambition ?? null,
      input.notes ?? null,
    ],
  );
  const anchorChanged = await recomputeAnchor(userId);
  return { race: mapRace(result.rows[0]), anchorChanged };
}

/** Replace a race's editable fields, then re-promote the anchor. */
export async function updateRace(
  raceId: string,
  userId: string,
  input: RaceInput,
): Promise<{ race: Race | null; anchorChanged: boolean }> {
  const result = await pool.query<RaceRow>(
    `UPDATE races SET
       name = $3, race_date = $4, priority = $5, distance = $6,
       distance_unit = $7, elevation_gain = $8, elevation_unit = $9,
       target_surface = $10, target_time_minutes = $11, ambition = $12,
       notes = $13, updated_at = NOW()
     WHERE race_id = $1 AND user_id = $2
     RETURNING ${RACE_COLUMNS}`,
    [
      raceId,
      userId,
      input.name ?? null,
      input.raceDate,
      input.priority,
      input.distance ?? null,
      input.distanceUnit ?? null,
      input.elevationGain ?? null,
      input.elevationUnit ?? null,
      input.targetSurface ?? null,
      input.targetTimeMinutes ?? null,
      input.ambition ?? null,
      input.notes ?? null,
    ],
  );
  if (!result.rows[0]) return { race: null, anchorChanged: false };
  const anchorChanged = await recomputeAnchor(userId);
  return { race: mapRace(result.rows[0]), anchorChanged };
}

/** Delete a race, re-promote the anchor; returns whether the anchor moved. */
export async function deleteRace(
  raceId: string,
  userId: string,
): Promise<boolean> {
  await pool.query(`DELETE FROM races WHERE race_id = $1 AND user_id = $2`, [
    raceId,
    userId,
  ]);
  return recomputeAnchor(userId);
}

/** Mark a race completed/skipped with optional result, then re-promote the anchor. */
export async function completeRace(
  raceId: string,
  userId: string,
  result: {
    status?: "completed" | "skipped";
    resultTimeMinutes?: number | null;
    resultDistance?: number | null;
  } = {},
): Promise<{ race: Race | null; anchorChanged: boolean }> {
  const r = await pool.query<RaceRow>(
    `UPDATE races SET
       status = $3, completed_at = COALESCE(completed_at, NOW()),
       result_time_minutes = $4, result_distance = $5, updated_at = NOW()
     WHERE race_id = $1 AND user_id = $2
     RETURNING ${RACE_COLUMNS}`,
    [
      raceId,
      userId,
      result.status ?? "completed",
      result.resultTimeMinutes ?? null,
      result.resultDistance ?? null,
    ],
  );
  if (!r.rows[0]) return { race: null, anchorChanged: false };
  const anchorChanged = await recomputeAnchor(userId);
  return { race: mapRace(r.rows[0]), anchorChanged };
}

/** Internal: flip a single planned race to completed (no anchor recompute). */
export async function markRaceCompleted(
  raceId: string,
  userId: string,
): Promise<void> {
  await pool.query(
    `UPDATE races SET status = 'completed',
       completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
     WHERE race_id = $1 AND user_id = $2 AND status = 'planned'`,
    [raceId, userId],
  );
}

/** Internal: flip every planned race already in the past to completed (bulk). */
export async function markPassedRacesCompleted(
  userId: string,
  today: string,
): Promise<void> {
  await pool.query(
    `UPDATE races SET status = 'completed',
       completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
     WHERE user_id = $1 AND status = 'planned' AND race_date < $2`,
    [userId, today],
  );
}

// The deterministic id for the race the onboarding survey owns — matches
// migration 028's md5(user_id || '-anchor') so the survey and the backfill
// converge on a SINGLE row rather than creating two.
function surveyRaceId(userId: string): string {
  return createHash("md5").update(`${userId}-anchor`).digest("hex");
}

/**
 * Seed (or update) the survey's race as a first-class A-race row, so a survey
 * race user is on the races system exactly like a backfilled one. Without this,
 * their race lives only as a training_configurations.race_date with no row — and
 * adding any B/C race via /races would make recomputeAnchor (finding no planned
 * A) flip them to general, silently dropping the goal. Idempotent on re-submit.
 */
export async function upsertSurveyRace(
  userId: string,
  input: {
    raceDate: string;
    distanceKm: number | null;
    elevationGainM: number | null;
    targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
    targetTimeMinutes: number | null;
    ambition: "finish" | "finish_strong" | "personal_best" | null;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO races (race_id, user_id, race_date, priority, distance,
       distance_unit, elevation_gain, elevation_unit, target_surface,
       target_time_minutes, ambition, status)
     VALUES ($1, $2, $3, 'A', $4, 'km', $5, 'm', $6, $7, $8, 'planned')
     ON CONFLICT (race_id) DO UPDATE SET
       race_date = EXCLUDED.race_date,
       priority = 'A',
       distance = EXCLUDED.distance,
       distance_unit = EXCLUDED.distance_unit,
       elevation_gain = EXCLUDED.elevation_gain,
       elevation_unit = EXCLUDED.elevation_unit,
       target_surface = EXCLUDED.target_surface,
       target_time_minutes = EXCLUDED.target_time_minutes,
       ambition = EXCLUDED.ambition,
       status = 'planned',
       updated_at = NOW()`,
    [
      surveyRaceId(userId),
      userId,
      input.raceDate,
      input.distanceKm,
      input.elevationGainM,
      input.targetSurface,
      input.targetTimeMinutes,
      input.ambition,
    ],
  );
  await recomputeAnchor(userId);
}

/** Remove the survey-owned race when the user switches the survey to general. */
export async function clearSurveyRace(userId: string): Promise<void> {
  await pool.query(`DELETE FROM races WHERE race_id = $1 AND user_id = $2`, [
    surveyRaceId(userId),
    userId,
  ]);
  await recomputeAnchor(userId);
}

export async function getUserProfileByUserId(userId: string) {
  const result = await pool.query<UserProfileRow>(
    `SELECT user_id, name, email, country_code, postal_code, latitude, longitude, timezone,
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
    countryCode?: CountryCode | null;
    postalCode: string | null;
    timezone?: string | null;
  },
) {
  const result = await pool.query<UserProfileRow>(
    `INSERT INTO user_profiles (user_id, name, email, country_code, postal_code, timezone)
     VALUES ($1, $2, $3, COALESCE($4, 'SG'), $5, COALESCE($6, 'Asia/Singapore'))
     ON CONFLICT (user_id) DO UPDATE SET
       name = EXCLUDED.name,
       email = EXCLUDED.email,
       country_code = EXCLUDED.country_code,
       postal_code = EXCLUDED.postal_code,
       timezone = COALESCE($6, user_profiles.timezone),
       updated_at = NOW()
     RETURNING user_id, name, email, country_code, postal_code, latitude, longitude, timezone,
               onboarding_completed, created_at, updated_at`,
    [
      userId,
      values.name,
      values.email,
      values.countryCode ?? "SG",
      values.postalCode,
      values.timezone ?? null,
    ],
  );

  return mapUserProfile(result.rows[0]);
}

export async function clearUserCoordinates(userId: string) {
  await pool.query(
    `UPDATE user_profiles
     SET latitude = NULL, longitude = NULL, updated_at = NOW()
     WHERE user_id = $1`,
    [userId],
  );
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

/** Switch the plan mode (structured ↔ flexible off-ramp). The caller regenerates. */
export async function setPlanMode(
  userId: string,
  mode: "structured" | "flexible",
): Promise<void> {
  await pool.query(
    `UPDATE training_configurations SET plan_mode = $2, updated_at = NOW()
     WHERE user_id = $1`,
    [userId, mode],
  );
}

/** Mute (or re-enable) notification emails for a user — the one-click unsubscribe. */
export async function setCoachEmailPaused(
  userId: string,
  paused: boolean,
): Promise<void> {
  await pool.query(
    `UPDATE training_configurations SET coach_email_paused = $2, updated_at = NOW()
     WHERE user_id = $1`,
    [userId, paused],
  );
}

/** How often the coach proactively checks in: weekly, every 2 weeks, or never. */
export async function setCheckInFrequency(
  userId: string,
  frequency: "weekly" | "biweekly" | "off",
): Promise<void> {
  await pool.query(
    `UPDATE training_configurations SET check_in_frequency = $2, updated_at = NOW()
     WHERE user_id = $1`,
    [userId, frequency],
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
       preferred_long_run_day,
       anchor_race_id,
       reported_weekly_volume_km,
       reported_weekly_volume_km_source,
       reported_weekly_volume_km_captured_at,
       weekly_volume_raw_km,
       weekly_volume_sanity_status,
       weekly_volume_sanity_audit,
       readiness_hard_effort_frequency,
       readiness_recent_long_run_km,
       readiness_trail_vert_exposure,
       readiness_has_niggle,
       reported_weekly_duration_min,
       reported_weekly_duration_source,
       reported_weekly_duration_captured_at,
       reported_zone2_pace_s_per_km,
       reported_zone2_pace_source,
       reported_zone2_pace_captured_at,
       plan_mode,
       min_runs_per_week,
       weekday_time_cap_min,
       equipment_profile,
       fun_vs_competition,
       all_or_nothing_risk,
       coach_narrative,
       coach_feedback_frequency,
       check_in_frequency,
       coach_email_paused,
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
    preferredLongRunDay?: WeekdayAbbr | null;
  },
) {
  const priorityDistanceKm = distanceToKm(
    values.targetDistance,
    values.targetDistanceUnit,
  );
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
       race_date,
       priority_race_distance_km,
       preferred_long_run_day
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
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
       priority_race_distance_km = EXCLUDED.priority_race_distance_km,
       preferred_long_run_day = COALESCE(EXCLUDED.preferred_long_run_day, training_configurations.preferred_long_run_day),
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
       preferred_long_run_day,
       anchor_race_id,
       reported_weekly_volume_km,
       reported_weekly_volume_km_source,
       reported_weekly_volume_km_captured_at,
       weekly_volume_raw_km,
       weekly_volume_sanity_status,
       weekly_volume_sanity_audit,
       reported_weekly_duration_min,
       reported_weekly_duration_source,
       reported_weekly_duration_captured_at,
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
      priorityDistanceKm,
      values.preferredLongRunDay ?? null,
    ],
  );

  const training = mapTrainingConfiguration(result.rows[0]);
  await syncAnchorRaceFromTrainingConfiguration(userId, training);
  return (await getTrainingConfigurationByUserId(userId)) ?? training;
}

async function syncAnchorRaceFromTrainingConfiguration(
  userId: string,
  training: TrainingConfiguration,
): Promise<void> {
  if (
    !training.raceDate ||
    training.targetDistance == null ||
    !(training.targetDistance > 0) ||
    !training.targetDistanceUnit
  ) {
    return;
  }

  if (training.anchorRaceId) {
    await pool.query(
      `UPDATE races SET
         race_date = $3,
         priority = 'A',
         distance = $4,
         distance_unit = $5,
         elevation_gain = $6,
         elevation_unit = $7,
         target_surface = $8,
         target_time_minutes = $9,
         ambition = $10,
         status = 'planned',
         updated_at = NOW()
       WHERE race_id = $1 AND user_id = $2`,
      [
        training.anchorRaceId,
        userId,
        training.raceDate,
        training.targetDistance,
        training.targetDistanceUnit,
        training.targetElevationGain,
        training.targetElevationUnit,
        training.targetSurface,
        training.targetRaceTimeMinutes,
        training.raceAmbition,
      ],
    );
    await recomputeAnchor(userId);
    return;
  }

  await upsertSurveyRace(userId, {
    raceDate: training.raceDate,
    distanceKm: distanceToKm(training.targetDistance, training.targetDistanceUnit),
    elevationGainM:
      training.targetElevationGain == null
        ? null
        : training.targetElevationUnit === "ft"
          ? training.targetElevationGain * 0.3048
          : training.targetElevationGain,
    targetSurface: training.targetSurface,
    targetTimeMinutes: training.targetRaceTimeMinutes,
    ambition: training.raceAmbition,
  });
}

export function isUserProfileComplete(profile: {
  name: string | null;
  email: string | null;
  countryCode?: CountryCode | null;
  postalCode: string | null;
}) {
  const countryCode = profile.countryCode === "OTHER" ? "OTHER" : "SG";
  return Boolean(
    profile.name?.trim() &&
      profile.email?.trim() &&
      (countryCode === "OTHER" || profile.postalCode?.trim()),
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
  // A goal time is OPTIONAL: a runner can train for a dated race to "see where
  // they land", paced by effort/RPE. The pace model already falls back to a
  // Zone-2 seed or pure effort when there's no race time (generate-zones.ts), so
  // requiring one here only blocked a legitimate, RPE-first race goal.
  return Boolean(
    training.goalsDescription?.trim() &&
      training.targetDistance !== null &&
      training.targetDistance > 0 &&
      training.targetDistanceUnit &&
      (training.targetElevationGain === null ||
        (training.targetElevationGain >= 0 && training.targetElevationUnit)) &&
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
  preferredLongRunDay: WeekdayAbbr | null;
  weeklyVolumeKm: number | null;
  weeklyVolumeRawKm: number | null;
  weeklyVolumeSanityStatus: VolumeSanityStatus | null;
  weeklyVolumeSanityAudit: VolumeSanityAudit | null;
  readinessHardEffortFrequency: ReadinessHardEffortFrequency | null;
  readinessRecentLongRunKm: number | null;
  readinessTrailVertExposure: ReadinessTrailVertExposure | null;
  readinessHasNiggle: boolean | null;
  weeklyVolumeKmCapturedAt: Date | null;
  weeklyVolumeKmSource: MetricSource | null;
  weeklyDurationMin: number | null;
  weeklyDurationCapturedAt: Date | null;
  weeklyDurationSource: MetricSource | null;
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
  preferred_long_run_day: WeekdayAbbr | null;
  weekly_volume_km: string | null;
  weekly_volume_raw_km: string | null;
  weekly_volume_sanity_status: VolumeSanityStatus | null;
  weekly_volume_sanity_audit: VolumeSanityAudit | null;
  readiness_hard_effort_frequency: ReadinessHardEffortFrequency | null;
  readiness_recent_long_run_km: string | null;
  readiness_trail_vert_exposure: ReadinessTrailVertExposure | null;
  readiness_has_niggle: boolean | null;
  weekly_volume_km_captured_at: Date | null;
  weekly_volume_km_source: MetricSource | null;
  weekly_duration_min: number | null;
  weekly_duration_captured_at: Date | null;
  weekly_duration_source: MetricSource | null;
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
    preferredLongRunDay: row.preferred_long_run_day,
    weeklyVolumeKm: numOrNull(row.weekly_volume_km),
    weeklyVolumeRawKm: numOrNull(row.weekly_volume_raw_km),
    weeklyVolumeSanityStatus: row.weekly_volume_sanity_status,
    weeklyVolumeSanityAudit: row.weekly_volume_sanity_audit,
    readinessHardEffortFrequency: row.readiness_hard_effort_frequency,
    readinessRecentLongRunKm: numOrNull(row.readiness_recent_long_run_km),
    readinessTrailVertExposure: row.readiness_trail_vert_exposure,
    readinessHasNiggle: row.readiness_has_niggle,
    weeklyVolumeKmCapturedAt: row.weekly_volume_km_captured_at,
    weeklyVolumeKmSource: row.weekly_volume_km_source,
    weeklyDurationMin: row.weekly_duration_min,
    weeklyDurationCapturedAt: row.weekly_duration_captured_at,
    weeklyDurationSource: row.weekly_duration_source,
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
  preferred_long_run_day,
  weekly_volume_km, weekly_volume_raw_km, weekly_volume_sanity_status,
  weekly_volume_sanity_audit, weekly_volume_km_captured_at, weekly_volume_km_source,
  readiness_hard_effort_frequency, readiness_recent_long_run_km,
  readiness_trail_vert_exposure, readiness_has_niggle,
  weekly_duration_min, weekly_duration_captured_at, weekly_duration_source,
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
  preferredLongRunDay: WeekdayAbbr | null;
  weeklyVolumeKm: number | null;
  weeklyVolumeRawKm?: number | null;
  weeklyVolumeSanityStatus?: VolumeSanityStatus | null;
  weeklyVolumeSanityAudit?: VolumeSanityAudit | null;
  readinessHardEffortFrequency?: ReadinessHardEffortFrequency | null;
  readinessRecentLongRunKm?: number | null;
  readinessTrailVertExposure?: ReadinessTrailVertExposure | null;
  readinessHasNiggle?: boolean | null;
  weeklyVolumeKmSource: MetricSource | null;
  weeklyDurationMin: number | null;
  weeklyDurationSource: MetricSource | null;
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
       preferred_long_run_day,
       weekly_volume_km, weekly_volume_raw_km, weekly_volume_sanity_status,
       weekly_volume_sanity_audit, weekly_volume_km_source, weekly_volume_km_captured_at,
       readiness_hard_effort_frequency, readiness_recent_long_run_km,
       readiness_trail_vert_exposure, readiness_has_niggle,
       weekly_duration_min, weekly_duration_source, weekly_duration_captured_at,
       zone2_pace_s_per_km, zone2_pace_source, zone2_pace_captured_at,
       upcoming_race_distance_km, upcoming_race_elevation_gain_m,
       upcoming_race_surface, upcoming_race_target_time_minutes,
       upcoming_race_date, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6,
       $7, $8, $9, $10::jsonb, $11, CASE WHEN $7::numeric IS NULL THEN NULL ELSE NOW() END,
       $12, $13, $14, $15,
       $16, $17, CASE WHEN $16::integer IS NULL THEN NULL ELSE NOW() END,
       $18, $19, CASE WHEN $18::integer IS NULL THEN NULL ELSE NOW() END,
       $20, $21, $22, $23, $24, NOW()
     )
     ON CONFLICT (user_id) DO UPDATE SET
       goal_type = EXCLUDED.goal_type,
       priority_race_distance_km = EXCLUDED.priority_race_distance_km,
       ambition = EXCLUDED.ambition,
       available_days = EXCLUDED.available_days,
       preferred_long_run_day = EXCLUDED.preferred_long_run_day,
       weekly_volume_km = EXCLUDED.weekly_volume_km,
       weekly_volume_raw_km = EXCLUDED.weekly_volume_raw_km,
       weekly_volume_sanity_status = EXCLUDED.weekly_volume_sanity_status,
       weekly_volume_sanity_audit = EXCLUDED.weekly_volume_sanity_audit,
       weekly_volume_km_source = EXCLUDED.weekly_volume_km_source,
       weekly_volume_km_captured_at = EXCLUDED.weekly_volume_km_captured_at,
       readiness_hard_effort_frequency = EXCLUDED.readiness_hard_effort_frequency,
       readiness_recent_long_run_km = EXCLUDED.readiness_recent_long_run_km,
       readiness_trail_vert_exposure = EXCLUDED.readiness_trail_vert_exposure,
       readiness_has_niggle = EXCLUDED.readiness_has_niggle,
       weekly_duration_min = EXCLUDED.weekly_duration_min,
       weekly_duration_source = EXCLUDED.weekly_duration_source,
       weekly_duration_captured_at = EXCLUDED.weekly_duration_captured_at,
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
      v.preferredLongRunDay,
      v.weeklyVolumeKm,
      v.weeklyVolumeRawKm ?? v.weeklyVolumeKm,
      v.weeklyVolumeSanityStatus ?? null,
      v.weeklyVolumeSanityAudit ? JSON.stringify(v.weeklyVolumeSanityAudit) : null,
      v.weeklyVolumeKmSource,
      v.readinessHardEffortFrequency ?? null,
      v.readinessRecentLongRunKm ?? null,
      v.readinessTrailVertExposure ?? null,
      v.readinessHasNiggle ?? null,
      v.weeklyDurationMin,
      v.weeklyDurationSource,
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
    preferredLongRunDay?: WeekdayAbbr | null;
    raceAmbition: Ambition | null;
    goalsDescription?: string | null;
    targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
    targetElevationGain: number | null;
    targetElevationUnit: "m" | "ft" | null;
    targetDistance: number | null;
    targetDistanceUnit: "km" | "mi" | null;
    targetRaceTimeMinutes: number | null;
    raceDate: string | null;
    readinessHardEffortFrequency?: ReadinessHardEffortFrequency | null;
    readinessRecentLongRunKm?: number | null;
    readinessTrailVertExposure?: ReadinessTrailVertExposure | null;
    readinessHasNiggle?: boolean | null;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, goal_type, priority_race_distance_km, available_days,
        preferred_long_run_day, race_ambition,
        goals_description, target_surface, target_elevation_gain, target_elevation_unit,
        target_distance, target_distance_unit, target_race_time_minutes, race_date,
        readiness_hard_effort_frequency, readiness_recent_long_run_km,
        readiness_trail_vert_exposure, readiness_has_niggle)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18)
     ON CONFLICT (user_id) DO UPDATE SET
       goal_type = EXCLUDED.goal_type,
       priority_race_distance_km = EXCLUDED.priority_race_distance_km,
       available_days = EXCLUDED.available_days,
       preferred_long_run_day = EXCLUDED.preferred_long_run_day,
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
       readiness_hard_effort_frequency = EXCLUDED.readiness_hard_effort_frequency,
       readiness_recent_long_run_km = EXCLUDED.readiness_recent_long_run_km,
       readiness_trail_vert_exposure = EXCLUDED.readiness_trail_vert_exposure,
       readiness_has_niggle = EXCLUDED.readiness_has_niggle,
       updated_at = NOW()`,
    [
      userId,
      v.goalType,
      v.priorityRaceDistanceKm,
      v.availableDays,
      v.preferredLongRunDay ?? null,
      v.raceAmbition,
      v.goalsDescription ?? null,
      v.targetSurface,
      v.targetElevationGain,
      v.targetElevationUnit,
      v.targetDistance,
      v.targetDistanceUnit,
      v.targetRaceTimeMinutes,
      v.raceDate,
      v.readinessHardEffortFrequency ?? null,
      v.readinessRecentLongRunKm ?? null,
      v.readinessTrailVertExposure ?? null,
      v.readinessHasNiggle ?? null,
    ],
  );
}

export async function setTrainingVolumeSanityAudit(
  userId: string,
  v: {
    rawWeeklyVolumeKm: number | null;
    status: VolumeSanityStatus | null;
    audit: VolumeSanityAudit | null;
  },
): Promise<void> {
  await pool.query(
    `UPDATE training_configurations SET
       weekly_volume_raw_km = $2::numeric,
       weekly_volume_sanity_status = $3,
       weekly_volume_sanity_audit = $4::jsonb,
       updated_at = NOW()
     WHERE user_id = $1`,
    [
      userId,
      v.rawWeeklyVolumeKm,
      v.status,
      v.audit ? JSON.stringify(v.audit) : null,
    ],
  );
}

/**
 * Partial update of the plan-driving preferences on an EXISTING config — the
 * coach's update_training tool. COALESCE: a null arg leaves that field as-is, so
 * the runner can change just their training days, or just their goal, etc.
 * Setting weekly volume re-stamps it as a fresh self-report (so the next plan
 * builds from it). Returns whether a config row was actually updated.
 */
export async function updateTrainingPreferences(
  userId: string,
  p: {
    availableDays?: string[] | null;
    raceAmbition?: "finish" | "finish_strong" | "personal_best" | null;
    targetSurface?: "technical_trail" | "runnable_trail" | "pavement" | null;
    targetElevationGainM?: number | null;
    targetRaceTimeMinutes?: number | null;
    priorityRaceDistanceKm?: number | null;
    weeklyVolumeKm?: number | null;
    weeklyVolumeRawKm?: number | null;
    weeklyVolumeSanityStatus?: VolumeSanityStatus | null;
    weeklyVolumeSanityAudit?: VolumeSanityAudit | null;
    weeklyDurationMin?: number | null;
    preferredLongRunDay?: WeekdayAbbr | null;
    readinessHardEffortFrequency?: ReadinessHardEffortFrequency | null;
    readinessRecentLongRunKm?: number | null;
    readinessTrailVertExposure?: ReadinessTrailVertExposure | null;
    readinessHasNiggle?: boolean | null;
  },
): Promise<boolean> {
  const r = await pool.query(
    `UPDATE training_configurations SET
       available_days = COALESCE($2::text[], available_days),
       race_ambition = COALESCE($3, race_ambition),
       target_surface = COALESCE($4, target_surface),
       target_elevation_gain = COALESCE($5, target_elevation_gain),
       target_elevation_unit =
         CASE WHEN $5 IS NOT NULL THEN 'm' ELSE target_elevation_unit END,
       target_race_time_minutes = COALESCE($6, target_race_time_minutes),
       target_distance =
         CASE
           WHEN $7::numeric IS NOT NULL AND (goal_type = 'race' OR race_date IS NOT NULL)
             THEN $7::numeric
           ELSE target_distance
         END,
       target_distance_unit =
         CASE
           WHEN $7::numeric IS NOT NULL AND (goal_type = 'race' OR race_date IS NOT NULL)
             THEN 'km'
           ELSE target_distance_unit
         END,
       priority_race_distance_km = COALESCE($7::numeric, priority_race_distance_km),
       reported_weekly_volume_km = COALESCE($8::numeric, reported_weekly_volume_km),
       reported_weekly_volume_km_source =
         CASE WHEN $8::numeric IS NOT NULL THEN 'self_reported' ELSE reported_weekly_volume_km_source END,
       reported_weekly_volume_km_captured_at =
         CASE WHEN $8::numeric IS NOT NULL THEN NOW() ELSE reported_weekly_volume_km_captured_at END,
       weekly_volume_raw_km =
         CASE WHEN $8::numeric IS NOT NULL THEN COALESCE($9::numeric, $8::numeric) ELSE weekly_volume_raw_km END,
       weekly_volume_sanity_status =
         CASE WHEN $8::numeric IS NOT NULL THEN $10 ELSE weekly_volume_sanity_status END,
       weekly_volume_sanity_audit =
         CASE WHEN $8::numeric IS NOT NULL THEN $11::jsonb ELSE weekly_volume_sanity_audit END,
       reported_weekly_duration_min = COALESCE($12::integer, reported_weekly_duration_min),
       reported_weekly_duration_source =
         CASE WHEN $12::integer IS NOT NULL THEN 'self_reported' ELSE reported_weekly_duration_source END,
       reported_weekly_duration_captured_at =
         CASE WHEN $12::integer IS NOT NULL THEN NOW() ELSE reported_weekly_duration_captured_at END,
       preferred_long_run_day = COALESCE($13::text, preferred_long_run_day),
       readiness_hard_effort_frequency = COALESCE($14::text, readiness_hard_effort_frequency),
       readiness_recent_long_run_km = COALESCE($15::numeric, readiness_recent_long_run_km),
       readiness_trail_vert_exposure = COALESCE($16::text, readiness_trail_vert_exposure),
       readiness_has_niggle = COALESCE($17::boolean, readiness_has_niggle),
       updated_at = NOW()
     WHERE user_id = $1`,
    [
      userId,
      p.availableDays ?? null,
      p.raceAmbition ?? null,
      p.targetSurface ?? null,
      p.targetElevationGainM ?? null,
      p.targetRaceTimeMinutes ?? null,
      p.priorityRaceDistanceKm ?? null,
      p.weeklyVolumeKm ?? null,
      p.weeklyVolumeRawKm ?? null,
      p.weeklyVolumeSanityStatus ?? null,
      p.weeklyVolumeSanityAudit ? JSON.stringify(p.weeklyVolumeSanityAudit) : null,
      p.weeklyDurationMin ?? null,
      p.preferredLongRunDay ?? null,
      p.readinessHardEffortFrequency ?? null,
      p.readinessRecentLongRunKm ?? null,
      p.readinessTrailVertExposure ?? null,
      p.readinessHasNiggle ?? null,
    ],
  );
  if ((r.rowCount ?? 0) === 0) return false;
  const training = await getTrainingConfigurationByUserId(userId);
  if (training) {
    await syncAnchorRaceFromTrainingConfiguration(userId, training);
  }
  return true;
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
    weeklyDurationMin: number | null;
    weeklyDurationSource: MetricSource | null;
    weeklyDurationCapturedAt: Date | null;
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
       reported_weekly_duration_min = $5,
       reported_weekly_duration_source = $6,
       reported_weekly_duration_captured_at = $7,
       reported_zone2_pace_s_per_km = $8,
       reported_zone2_pace_source = $9,
       reported_zone2_pace_captured_at = $10,
       updated_at = NOW()
     WHERE user_id = $1`,
    [
      userId,
      v.weeklyVolumeKm,
      v.weeklyVolumeKmSource,
      v.weeklyVolumeKmCapturedAt,
      v.weeklyDurationMin,
      v.weeklyDurationSource,
      v.weeklyDurationCapturedAt,
      v.zone2PaceSPerKm,
      v.zone2PaceSource,
      v.zone2PaceCapturedAt,
    ],
  );
}
