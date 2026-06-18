// The single way to stand up a runner's training from scratch — used by BOTH the
// onboarding survey route AND the coach's set_up_training chat tool, so a plan
// created conversationally is identical to one from the form (same persisted
// fields, same anchor mirror, same generation). Validates + clamps the inputs,
// writes the onboarding audit + the plan-relevant config + the races-calendar
// anchor, marks onboarding complete, and kicks off generation in the background.

import {
  clearSurveyRace,
  markOnboardingCompleted,
  setTrainingConfigSurveyFields,
  upsertOnboardingInputs,
  upsertSurveyRace,
} from "@/lib/dashboard/user-settings";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";

export type Ambition = "finish" | "finish_strong" | "personal_best";
export type Surface = "technical_trail" | "runnable_trail" | "pavement";

const AMBITIONS = new Set<Ambition>(["finish", "finish_strong", "personal_best"]);
const SURFACES = new Set<Surface>(["technical_trail", "runnable_trail", "pavement"]);
const DAYS = new Set(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

// Sane bounds so a fat-fingered entry can't drive an absurd ramp before device
// data can correct it (reconcile.ts trusts the number at plan-creation time).
const VOLUME_MAX_KM = 250;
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
  // Current typical weekly running volume (km). null ONLY with useDeviceVolume.
  weeklyVolumeKm: number | null;
  useDeviceVolume?: boolean;
  zone2PaceSPerKm?: number | null;
  useDevicePace?: boolean;
  surface?: Surface | null;
  elevationGainM?: number | null;
  goalsDescription?: string | null;
  // Concrete race (race goal only): needs both a distance and a date to count.
  raceDistanceKm?: number | null;
  raceTargetTimeMinutes?: number | null;
  raceDate?: string | null;
};

export type SetupTrainingResult = { ok: true } | { ok: false; error: string };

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

  const useDeviceVolume = input.useDeviceVolume === true;
  let weeklyVolumeKm: number | null = null;
  if (!useDeviceVolume) {
    const v = input.weeklyVolumeKm;
    if (typeof v !== "number" || !(v >= 0)) {
      return { ok: false, error: "current weekly running volume in km is required." };
    }
    weeklyVolumeKm = Math.min(v, VOLUME_MAX_KM);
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
  const elevationGainM =
    input.elevationGainM != null && input.elevationGainM >= 0
      ? Math.min(Math.round(input.elevationGainM), ELEV_MAX_M)
      : null;

  const goalsDescription = input.goalsDescription?.trim()
    ? input.goalsDescription.trim().slice(0, 1000)
    : null;

  const raceDistanceKm =
    typeof input.raceDistanceKm === "number" ? input.raceDistanceKm : null;
  const raceTargetTimeMinutes =
    typeof input.raceTargetTimeMinutes === "number" ? input.raceTargetTimeMinutes : null;
  const raceDate =
    typeof input.raceDate === "string" && input.raceDate ? input.raceDate : null;

  // PLANNABILITY GUARANTEE. A config counts as a RACE plan only when fully
  // specified — the engine's race periodization needs a date AND a target time
  // (surface/elevation we can default). Anything short of that is set up as
  // GENERAL fitness at the target distance, which is always plannable (distance +
  // ambition). So neither chat- nor form-onboarding can ever leave the runner
  // with a non-generating plan — the failure that prompted this path.
  const fullyDatedRace =
    goalType === "race" &&
    raceDistanceKm != null &&
    raceDistanceKm > 0 &&
    raceDate != null &&
    raceTargetTimeMinutes != null &&
    raceTargetTimeMinutes > 0;
  const effectiveGoalType: "race" | "general" = fullyDatedRace ? "race" : "general";
  // For a full race, default the soft fields so the completeness check passes;
  // for general keep whatever terrain was given (the vert ramp uses it) or null.
  const resolvedSurface: Surface | null = fullyDatedRace ? surface ?? "pavement" : surface;
  const resolvedElevationGainM = fullyDatedRace ? elevationGainM ?? 0 : elevationGainM;

  await upsertOnboardingInputs(userId, {
    goalType: effectiveGoalType,
    priorityRaceDistanceKm,
    ambition,
    availableDays,
    weeklyVolumeKm,
    weeklyVolumeKmSource: useDeviceVolume ? "device" : "self_reported",
    zone2PaceSPerKm,
    zone2PaceSource: useDevicePace ? "device" : zone2PaceSPerKm != null ? "self_reported" : null,
    upcomingRaceDistanceKm: fullyDatedRace ? raceDistanceKm : null,
    upcomingRaceElevationGainM: fullyDatedRace ? resolvedElevationGainM : null,
    upcomingRaceSurface: fullyDatedRace ? resolvedSurface : null,
    upcomingRaceTargetTimeMinutes: fullyDatedRace ? raceTargetTimeMinutes : null,
    upcomingRaceDate: fullyDatedRace ? raceDate : null,
  });

  await setTrainingConfigSurveyFields(userId, {
    goalType: effectiveGoalType,
    priorityRaceDistanceKm,
    availableDays,
    raceAmbition: ambition,
    goalsDescription: fullyDatedRace
      ? goalsDescription ?? `${Math.round(raceDistanceKm ?? 0)} km race`
      : goalsDescription,
    targetSurface: resolvedSurface,
    targetElevationGain: resolvedElevationGainM,
    targetElevationUnit: resolvedElevationGainM != null ? "m" : null,
    targetDistance: fullyDatedRace ? raceDistanceKm : null,
    targetDistanceUnit: fullyDatedRace ? "km" : null,
    targetRaceTimeMinutes: fullyDatedRace ? raceTargetTimeMinutes : null,
    raceDate: fullyDatedRace ? raceDate : null,
  });

  // Mirror the race into the calendar (the anchor model's source of truth) so a
  // chat- or survey-created runner is first-class on the races system; the
  // general path clears any prior survey race. Both recompute the anchor.
  if (fullyDatedRace) {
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
  // Kick off generation. Best-effort: the config is already committed (ok means
  // "set up"), and the dashboard's empty-state lets them retry if the kick fails.
  try {
    await regeneratePlanInBackground(userId);
  } catch {
    // e.g. called outside a request scope — the plan can still be generated on
    // next dashboard load; don't unwind a completed setup over the kick.
  }
  return { ok: true };
}
