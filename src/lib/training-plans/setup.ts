// The single way to stand up a runner's training from scratch — used by BOTH the
// onboarding survey route AND the coach's set_up_training chat tool, so a plan
// created conversationally is identical to one from the form (same persisted
// fields, same anchor mirror, same generation). Validates + clamps the inputs,
// writes the onboarding audit + the plan-relevant config + the races-calendar
// anchor, marks onboarding complete, and kicks off generation in the background.

import {
  clearSurveyRace,
  getUserTimezone,
  markOnboardingCompleted,
  setTrainingConfigSurveyFields,
  setTrainingVolumeSanityAudit,
  type TrainingConfiguration,
  type WeekdayAbbr,
  upsertOnboardingInputs,
  upsertSurveyRace,
} from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
import {
  resolveStructuredStart,
  type StartChoice,
} from "@/lib/training-plans/free-start";
import {
  macroStartDateForStructuredStart,
  racePlanWeeksFromStart,
} from "@/lib/training-plans/generate-macro";
import {
  evaluateAvailabilityFeasibility,
  type AvailabilityStatus,
} from "@/lib/training-plans/availability-feasibility";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";
import {
  evaluateWeeklyVolumeSanityForUser,
} from "@/lib/training-plans/volume-sanity";
import {
  normalizeReadinessForSetup,
  type ReadinessHardEffortFrequency,
  type ReadinessTrailVertExposure,
} from "@/lib/training-plans/readiness";

export type Ambition = "finish" | "finish_strong" | "personal_best";
export type Surface = "technical_trail" | "runnable_trail" | "pavement";

const AMBITIONS = new Set<Ambition>(["finish", "finish_strong", "personal_best"]);
const SURFACES = new Set<Surface>(["technical_trail", "runnable_trail", "pavement"]);
const DAYS = new Set(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
const HARD_EFFORT_FREQUENCIES = new Set<ReadinessHardEffortFrequency>([
  "none",
  "occasional",
  "weekly",
  "twice_or_more_weekly",
]);
const TRAIL_VERT_EXPOSURES = new Set<ReadinessTrailVertExposure>([
  "none",
  "some",
  "weekly",
  "regular",
]);

// Sane bounds so a fat-fingered entry can't drive an absurd ramp before device
// data can correct it (reconcile.ts trusts the number at plan-creation time).
const DURATION_MAX_MIN = 60 * 60; // 60 h / week
const PACE_MIN_S = 180; // 3:00 / km
const PACE_MAX_S = 900; // 15:00 / km
const ELEV_MAX_M = 30000;
// Range (not the survey's preset allowlist) so a custom distance — an 80 km
// ultra, say — is accepted; the engine interpolates its ramp between anchors.
const DISTANCE_MAX_KM = 500;

export type SetupTrainingInput = {
  goalType: "race" | "general";
  priorityRaceDistanceKm: number;
  ambition: Ambition;
  availableDays: string[];
  preferredLongRunDay?: string | null;
  // Current typical weekly running volume (km). null ONLY with useDeviceVolume.
  weeklyVolumeKm: number | null;
  useDeviceVolume?: boolean;
  confirmUnusualVolume?: boolean;
  // Optional current weekly running time, used for trail/ultra display context.
  weeklyDurationMin?: number | null;
  useDeviceDuration?: boolean;
  zone2PaceSPerKm?: number | null;
  useDevicePace?: boolean;
  surface?: Surface | null;
  elevationGainM?: number | null;
  goalsDescription?: string | null;
  // Concrete race (race goal only): needs both a distance and a date to count.
  raceDistanceKm?: number | null;
  raceTargetTimeMinutes?: number | null;
  raceDate?: string | null;
  readinessHardEffortFrequency?: ReadinessHardEffortFrequency | null;
  readinessRecentLongRunKm?: number | null;
  readinessTrailVertExposure?: ReadinessTrailVertExposure | null;
  readinessHasNiggle?: boolean | null;
  // When structured training begins: 'tomorrow' (default, today is free), 'today',
  // or 'next_monday' (a clean first week).
  startChoice?: StartChoice;
};

export type SetupTrainingResult =
  | {
      ok: true;
      availabilityStatus: AvailabilityStatus;
      availabilityMessage: string;
    }
  | {
      ok: false;
      error: string;
      code?: "weekly_volume_unusual" | "weekly_volume_rejected";
      volumeSanity?: Record<string, unknown>;
    };

/**
 * Validate + persist a runner's training setup and start plan generation.
 * Returns a typed error (caller relays it) rather than throwing on bad input.
 */
export async function setupTraining(
  userId: string,
  input: SetupTrainingInput,
): Promise<SetupTrainingResult> {
  const goalType =
    input.goalType === "race" ? "race" : input.goalType === "general" ? "general" : null;
  if (!goalType) {
    return { ok: false, error: "goal_type must be 'race' or 'general'." };
  }
  const ambition = AMBITIONS.has(input.ambition) ? input.ambition : null;
  if (!ambition) {
    return { ok: false, error: "ambition must be finish, finish_strong, or personal_best." };
  }
  const priorityRaceDistanceKm = input.priorityRaceDistanceKm;
  if (
    typeof priorityRaceDistanceKm !== "number" ||
    !(priorityRaceDistanceKm > 0 && priorityRaceDistanceKm <= DISTANCE_MAX_KM)
  ) {
    return { ok: false, error: "distance_km must be a positive number of kilometres." };
  }
  const availableDays = Array.isArray(input.availableDays)
    ? input.availableDays.filter((d) => DAYS.has(d))
    : [];
  if (availableDays.length < 1) {
    return { ok: false, error: "at least one available training day (Mon–Sun) is required." };
  }
  const preferredLongRunDay: WeekdayAbbr | null =
    input.preferredLongRunDay && DAYS.has(input.preferredLongRunDay)
      ? (input.preferredLongRunDay as WeekdayAbbr)
      : null;

  const useDeviceVolume = input.useDeviceVolume === true;
  let rawWeeklyVolumeKm: number | null = null;
  if (!useDeviceVolume) {
    const v = input.weeklyVolumeKm;
    if (typeof v !== "number" || !(v >= 0)) {
      return { ok: false, error: "current weekly running volume in km is required." };
    }
    rawWeeklyVolumeKm = v;
  }
  const volumeSanity = await evaluateWeeklyVolumeSanityForUser({
    userId,
    weeklyVolumeKm: rawWeeklyVolumeKm,
    source: useDeviceVolume ? "device" : "self_reported",
    confirmUnusualVolume: input.confirmUnusualVolume,
  });
  if (!volumeSanity.ok) {
    return {
      ok: false,
      error: volumeSanity.userMessage,
      code: volumeSanity.code,
      volumeSanity: volumeSanity.audit,
    };
  }
  const weeklyVolumeKm = volumeSanity.planningWeeklyVolumeKm;

  const useDeviceDuration = input.useDeviceDuration === true || useDeviceVolume;
  let weeklyDurationMin: number | null = null;
  if (!useDeviceDuration && input.weeklyDurationMin != null) {
    if (typeof input.weeklyDurationMin !== "number" || input.weeklyDurationMin < 0) {
      return { ok: false, error: "weekly running time must be a positive duration." };
    }
    weeklyDurationMin = Math.min(
      Math.round(input.weeklyDurationMin),
      DURATION_MAX_MIN,
    );
  }

  const useDevicePace = input.useDevicePace === true;
  let zone2PaceSPerKm: number | null = null;
  if (!useDevicePace && input.zone2PaceSPerKm != null) {
    zone2PaceSPerKm = Math.max(
      PACE_MIN_S,
      Math.min(Math.round(input.zone2PaceSPerKm), PACE_MAX_S),
    );
  }

  const surface =
    input.surface && SURFACES.has(input.surface) ? input.surface : null;
  if (input.elevationGainM != null && input.elevationGainM < 0) {
    return { ok: false, error: "elevation gain must be zero or higher." };
  }
  const elevationGainM =
    input.elevationGainM != null
      ? Math.min(Math.round(input.elevationGainM), ELEV_MAX_M)
      : null;

  const readinessHardEffortFrequency =
    input.readinessHardEffortFrequency &&
    HARD_EFFORT_FREQUENCIES.has(input.readinessHardEffortFrequency)
      ? input.readinessHardEffortFrequency
      : null;
  const readinessRecentLongRunKm =
    typeof input.readinessRecentLongRunKm === "number" &&
    Number.isFinite(input.readinessRecentLongRunKm) &&
    input.readinessRecentLongRunKm >= 0
      ? Math.min(input.readinessRecentLongRunKm, DISTANCE_MAX_KM)
      : null;
  const readinessTrailVertExposure =
    input.readinessTrailVertExposure &&
    TRAIL_VERT_EXPOSURES.has(input.readinessTrailVertExposure)
      ? input.readinessTrailVertExposure
      : null;
  const readinessHasNiggle =
    typeof input.readinessHasNiggle === "boolean" ? input.readinessHasNiggle : null;

  const goalsDescription = input.goalsDescription?.trim()
    ? input.goalsDescription.trim().slice(0, 1000)
    : null;

  const raceDistanceKm =
    typeof input.raceDistanceKm === "number" ? input.raceDistanceKm : null;
  const raceTargetTimeMinutes =
    typeof input.raceTargetTimeMinutes === "number" ? input.raceTargetTimeMinutes : null;
  const raceDate =
    typeof input.raceDate === "string" && input.raceDate ? input.raceDate : null;

  // PLANNABILITY GUARANTEE. A config counts as a RACE plan when it has a date +
  // distance (surface/elevation we default; a goal TIME is optional — without one
  // the plan paces by effort/RPE, so the runner can just "see where they land").
  // Anything short of a dated race is set up as GENERAL fitness at the target
  // distance, which is always plannable (distance + ambition). So neither chat-
  // nor form-onboarding can ever leave the runner with a non-generating plan.
  const datedRace =
    goalType === "race" &&
    raceDistanceKm != null &&
    raceDistanceKm > 0 &&
    raceDate != null;
  const effectiveGoalType: "race" | "general" = datedRace ? "race" : "general";
  let structuredStartForGeneration: string | null = null;
  if (datedRace) {
    const today = todayInTimeZone(await getUserTimezone(userId));
    structuredStartForGeneration = resolveStructuredStart(today, input.startChoice);
    const horizon = racePlanWeeksFromStart(
      macroStartDateForStructuredStart(structuredStartForGeneration),
      raceDate,
    );
    if (!horizon.ok) {
      return { ok: false, error: horizon.reason };
    }
  }
  // For a dated race, default the soft fields so the completeness check passes;
  // for general keep whatever terrain was given (the vert ramp uses it) or null.
  const resolvedSurface: Surface | null = datedRace ? surface ?? "pavement" : surface;
  const resolvedElevationGainM = elevationGainM;
  const readiness = normalizeReadinessForSetup({
    distanceKm: priorityRaceDistanceKm,
    surface: resolvedSurface,
    ambition,
    currentWeeklyKm: weeklyVolumeKm,
    hardEffortFrequency: readinessHardEffortFrequency,
    recentLongRunKm: readinessRecentLongRunKm,
    trailVertExposure: readinessTrailVertExposure,
    hasNiggle: readinessHasNiggle,
  });
  const candidateTraining = {
    targetDistance: datedRace ? raceDistanceKm : null,
    targetDistanceUnit: datedRace ? "km" : null,
    targetElevationGain: resolvedElevationGainM,
    targetElevationUnit: resolvedElevationGainM != null ? "m" : null,
    targetRaceTimeMinutes: raceTargetTimeMinutes,
    targetSurface: resolvedSurface,
    raceAmbition: ambition,
    raceDate: datedRace ? raceDate : null,
    goalType: effectiveGoalType,
    priorityRaceDistanceKm,
    availableDays,
    preferredLongRunDay,
    readinessHardEffortFrequency: readiness.hardEffortFrequency,
    readinessRecentLongRunKm: readiness.recentLongRunKm,
    readinessTrailVertExposure: readiness.trailVertExposure,
    readinessHasNiggle: readiness.hasNiggle,
    planMode: "structured",
  } as TrainingConfiguration;
  const feasibility = evaluateAvailabilityFeasibility(candidateTraining, {
    currentWeeklyKm: weeklyVolumeKm,
    currentWeeklyDurationMin: weeklyDurationMin,
  });
  if (feasibility.status === "infeasible") {
    return { ok: false, error: feasibility.userMessage };
  }

  await upsertOnboardingInputs(userId, {
    goalType: effectiveGoalType,
    priorityRaceDistanceKm,
    ambition,
    availableDays,
    preferredLongRunDay,
    weeklyVolumeKm,
    weeklyVolumeRawKm: volumeSanity.rawWeeklyVolumeKm,
    weeklyVolumeSanityStatus: volumeSanity.status,
    weeklyVolumeSanityAudit: volumeSanity.audit,
    readinessHardEffortFrequency: readiness.hardEffortFrequency,
    readinessRecentLongRunKm: readiness.recentLongRunKm,
    readinessTrailVertExposure: readiness.trailVertExposure,
    readinessHasNiggle: readiness.hasNiggle,
    weeklyVolumeKmSource: useDeviceVolume ? "device" : "self_reported",
    weeklyDurationMin,
    weeklyDurationSource: useDeviceDuration
      ? "device"
      : weeklyDurationMin != null
        ? "self_reported"
        : null,
    zone2PaceSPerKm,
    zone2PaceSource: useDevicePace ? "device" : zone2PaceSPerKm != null ? "self_reported" : null,
    upcomingRaceDistanceKm: datedRace ? raceDistanceKm : null,
    upcomingRaceElevationGainM: datedRace ? resolvedElevationGainM : null,
    upcomingRaceSurface: datedRace ? resolvedSurface : null,
    upcomingRaceTargetTimeMinutes: datedRace ? raceTargetTimeMinutes : null,
    upcomingRaceDate: datedRace ? raceDate : null,
  });

  await setTrainingConfigSurveyFields(userId, {
    goalType: effectiveGoalType,
    priorityRaceDistanceKm,
    availableDays,
    preferredLongRunDay,
    raceAmbition: ambition,
    goalsDescription: datedRace
      ? goalsDescription ?? `${Math.round(raceDistanceKm ?? 0)} km race`
      : goalsDescription,
    targetSurface: resolvedSurface,
    targetElevationGain: resolvedElevationGainM,
    targetElevationUnit: resolvedElevationGainM != null ? "m" : null,
    targetDistance: datedRace ? raceDistanceKm : null,
    targetDistanceUnit: datedRace ? "km" : null,
    targetRaceTimeMinutes: datedRace ? raceTargetTimeMinutes : null,
    raceDate: datedRace ? raceDate : null,
    readinessHardEffortFrequency: readiness.hardEffortFrequency,
    readinessRecentLongRunKm: readiness.recentLongRunKm,
    readinessTrailVertExposure: readiness.trailVertExposure,
    readinessHasNiggle: readiness.hasNiggle,
  });
  await setTrainingVolumeSanityAudit(userId, {
    rawWeeklyVolumeKm: volumeSanity.rawWeeklyVolumeKm,
    status: volumeSanity.status,
    audit: volumeSanity.audit,
  });

  // Mirror the race into the calendar (the anchor model's source of truth) so a
  // chat- or survey-created runner is first-class on the races system; the
  // general path clears any prior survey race. Both recompute the anchor.
  if (datedRace) {
    await upsertSurveyRace(userId, {
      raceDate: raceDate as string,
      distanceKm: raceDistanceKm,
      elevationGainM: resolvedElevationGainM,
      targetSurface: resolvedSurface,
      targetTimeMinutes: raceTargetTimeMinutes,
      ambition,
    });
  } else {
    await clearSurveyRace(userId);
  }

  await markOnboardingCompleted(userId);
  // Kick off generation with the chosen start. Best-effort: the config is already
  // committed (ok means "set up"), and the dashboard's empty-state lets them retry.
  try {
    const structuredStart =
      structuredStartForGeneration ??
      resolveStructuredStart(
        todayInTimeZone(await getUserTimezone(userId)),
        input.startChoice,
      );
    await regeneratePlanInBackground(userId, { structuredStartDate: structuredStart });
  } catch {
    // e.g. called outside a request scope — the plan can still be generated on
    // next dashboard load; don't unwind a completed setup over the kick.
  }
  return {
    ok: true,
    availabilityStatus: feasibility.status,
    availabilityMessage: feasibility.userMessage,
  };
}
