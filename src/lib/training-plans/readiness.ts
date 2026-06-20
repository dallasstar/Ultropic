import type { TrainingConfiguration } from "@/lib/dashboard/user-settings";
import { effectiveDistanceKm, raceAmbition } from "@/lib/training-plans/book-backbone";

export const TRAINING_READINESS_VERSION = "training-readiness-v1";

export type ReadinessHardEffortFrequency =
  | "none"
  | "occasional"
  | "weekly"
  | "twice_or_more_weekly";

export type ReadinessTrailVertExposure =
  | "none"
  | "some"
  | "weekly"
  | "regular";

export type TrainingReadinessAssessment = {
  version: string;
  transitionWeeks: number;
  normalQualityStartsWeek: number;
  qualityReadiness: "ready" | "transition" | "unknown";
  longRunReadiness: "ready" | "caution" | "unknown";
  terrainReadiness: "ready" | "transition" | "unknown";
  recoveryReadiness: "ready" | "caution" | "unknown";
  dataConfidence: "self_reported" | "unknown";
  hardEffortFrequency: ReadinessHardEffortFrequency | null;
  recentLongRunKm: number | null;
  trailVertExposure: ReadinessTrailVertExposure | null;
  hasNiggle: boolean | null;
  reasons: string[];
};

export function isReadinessQuestionnaireRecommended(params: {
  distanceKm: number | null | undefined;
  surface: TrainingConfiguration["targetSurface"] | null | undefined;
  ambition: TrainingConfiguration["raceAmbition"] | null | undefined;
  currentWeeklyKm?: number | null;
}) {
  const distanceKm = params.distanceKm ?? 0;
  return (
    params.ambition === "personal_best" ||
    params.surface === "technical_trail" ||
    params.surface === "runnable_trail" ||
    distanceKm >= 42 ||
    (params.currentWeeklyKm ?? 0) >= 60
  );
}

export function isReadinessQuestionnaireRecommendedForTraining(
  training: TrainingConfiguration,
  currentWeeklyKm?: number | null,
) {
  return isReadinessQuestionnaireRecommended({
    distanceKm: effectiveDistanceKm(training),
    surface: training.targetSurface,
    ambition: raceAmbition(training) as TrainingConfiguration["raceAmbition"],
    currentWeeklyKm,
  });
}

export function normalizeReadinessForSetup(params: {
  distanceKm: number;
  surface: TrainingConfiguration["targetSurface"] | null;
  ambition: TrainingConfiguration["raceAmbition"];
  currentWeeklyKm: number | null;
  hardEffortFrequency?: ReadinessHardEffortFrequency | null;
  recentLongRunKm?: number | null;
  trailVertExposure?: ReadinessTrailVertExposure | null;
  hasNiggle?: boolean | null;
}) {
  const recommended = isReadinessQuestionnaireRecommended({
    distanceKm: params.distanceKm,
    surface: params.surface,
    ambition: params.ambition,
    currentWeeklyKm: params.currentWeeklyKm,
  });
  const trailOrUltra =
    params.surface === "technical_trail" ||
    params.surface === "runnable_trail" ||
    params.distanceKm >= 50;

  return {
    hardEffortFrequency:
      recommended ? params.hardEffortFrequency ?? "none" : null,
    recentLongRunKm:
      recommended && params.recentLongRunKm != null && params.recentLongRunKm >= 0
        ? params.recentLongRunKm
        : null,
    trailVertExposure:
      recommended && trailOrUltra ? params.trailVertExposure ?? "none" : null,
    hasNiggle: recommended ? params.hasNiggle ?? null : null,
  };
}

export function assessTrainingReadiness(
  training: TrainingConfiguration,
): TrainingReadinessAssessment {
  const distanceKm = effectiveDistanceKm(training) ?? 0;
  const recommended = isReadinessQuestionnaireRecommendedForTraining(
    training,
    training.reportedWeeklyVolumeKm ?? null,
  );
  const trailOrUltra =
    training.targetSurface === "technical_trail" ||
    training.targetSurface === "runnable_trail" ||
    distanceKm >= 50;
  const hardEffortFrequency = training.readinessHardEffortFrequency ?? null;
  const recentLongRunKm = training.readinessRecentLongRunKm ?? null;
  const trailVertExposure = training.readinessTrailVertExposure ?? null;
  const hasNiggle = training.readinessHasNiggle ?? null;
  const reasons: string[] = [];

  if (!recommended) {
    return {
      version: TRAINING_READINESS_VERSION,
      transitionWeeks: 0,
      normalQualityStartsWeek: 1,
      qualityReadiness: hardEffortFrequency == null ? "unknown" : "ready",
      longRunReadiness: recentLongRunKm == null ? "unknown" : "ready",
      terrainReadiness: trailOrUltra ? "unknown" : "ready",
      recoveryReadiness: hasNiggle == null ? "unknown" : hasNiggle ? "caution" : "ready",
      dataConfidence:
        hardEffortFrequency != null ||
        recentLongRunKm != null ||
        trailVertExposure != null ||
        hasNiggle != null
          ? "self_reported"
          : "unknown",
      hardEffortFrequency,
      recentLongRunKm,
      trailVertExposure,
      hasNiggle,
      reasons,
    };
  }

  let transitionWeeks = 0;
  let qualityReadiness: TrainingReadinessAssessment["qualityReadiness"] =
    hardEffortFrequency == null ? "unknown" : "ready";

  if (hardEffortFrequency === "none") {
    transitionWeeks = Math.max(transitionWeeks, 4);
    qualityReadiness = "transition";
    reasons.push("no recent purposeful harder running reported");
  } else if (hardEffortFrequency === "occasional") {
    transitionWeeks = Math.max(transitionWeeks, 2);
    qualityReadiness = "transition";
    reasons.push("recent harder running has been occasional, so quality should ramp in");
  } else if (hardEffortFrequency == null) {
    qualityReadiness = "unknown";
  }

  let longRunReadiness: TrainingReadinessAssessment["longRunReadiness"] =
    recentLongRunKm == null ? "unknown" : "ready";
  if (recentLongRunKm != null && distanceKm >= 21.1) {
    const readinessFloor = Math.min(30, Math.max(14, distanceKm * 0.35));
    if (recentLongRunKm < readinessFloor) {
      longRunReadiness = "caution";
      transitionWeeks = Math.max(transitionWeeks, 2);
      reasons.push("recent long run is modest for the target distance");
    }
  }

  let terrainReadiness: TrainingReadinessAssessment["terrainReadiness"] =
    trailOrUltra ? "unknown" : "ready";
  if (trailOrUltra) {
    if (trailVertExposure === "none") {
      terrainReadiness = "transition";
      transitionWeeks = Math.max(transitionWeeks, 4);
      reasons.push("little recent trail or climbing exposure reported");
    } else if (trailVertExposure === "some") {
      terrainReadiness = "transition";
      transitionWeeks = Math.max(transitionWeeks, 2);
      reasons.push("trail and climbing exposure should be built progressively");
    } else if (trailVertExposure === "weekly" || trailVertExposure === "regular") {
      terrainReadiness = "ready";
    }
  }

  const recoveryReadiness: TrainingReadinessAssessment["recoveryReadiness"] =
    hasNiggle == null ? "unknown" : hasNiggle ? "caution" : "ready";
  if (hasNiggle) {
    transitionWeeks = Math.max(transitionWeeks, 4);
    reasons.push("runner reported a current niggle, pain, or unusual fatigue");
  }

  transitionWeeks = Math.min(4, transitionWeeks);

  return {
    version: TRAINING_READINESS_VERSION,
    transitionWeeks,
    normalQualityStartsWeek: transitionWeeks + 1,
    qualityReadiness,
    longRunReadiness,
    terrainReadiness,
    recoveryReadiness,
    dataConfidence:
      hardEffortFrequency != null ||
      recentLongRunKm != null ||
      trailVertExposure != null ||
      hasNiggle != null
        ? "self_reported"
        : "unknown",
    hardEffortFrequency,
    recentLongRunKm,
    trailVertExposure,
    hasNiggle,
    reasons,
  };
}
