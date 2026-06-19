import type {
  Race,
  TrainingConfiguration,
} from "@/lib/dashboard/user-settings";

export type GoalElevationSource = "user" | "surface_default" | "road_default";

type Surface = "technical_trail" | "runnable_trail" | "pavement" | null;
type DistanceUnit = "km" | "mi" | null;
type ElevationUnit = "m" | "ft" | null;

const KM_PER_MI = 1.609344;
const FT_TO_M = 0.3048;
export const DEFAULT_ELEVATION_MAX_M = 30_000;

function clampElevationM(metres: number) {
  return Math.max(0, Math.min(DEFAULT_ELEVATION_MAX_M, Math.round(metres)));
}

export function distanceToKm(
  distance: number | null | undefined,
  unit: DistanceUnit,
): number | null {
  if (distance == null || !Number.isFinite(distance) || distance <= 0) {
    return null;
  }
  return unit === "mi" ? distance * KM_PER_MI : distance;
}

function explicitElevationM(
  elevationGain: number | null | undefined,
  unit: ElevationUnit,
): number | null {
  if (
    elevationGain == null ||
    !Number.isFinite(elevationGain) ||
    elevationGain <= 0
  ) {
    return null;
  }
  return clampElevationM(unit === "ft" ? elevationGain * FT_TO_M : elevationGain);
}

export function defaultElevationGainM(
  distanceKm: number | null | undefined,
  surface: Surface,
): number {
  if (!distanceKm || !Number.isFinite(distanceKm) || distanceKm <= 0) {
    return 0;
  }
  const distanceM = distanceKm * 1000;
  if (surface === "technical_trail") {
    return clampElevationM(distanceM / 25);
  }
  if (surface === "runnable_trail") {
    return clampElevationM(distanceM / 50);
  }
  return 0;
}

export function resolveGoalElevationGainM(args: {
  distanceKm: number | null | undefined;
  surface: Surface;
  elevationGain: number | null | undefined;
  elevationUnit: ElevationUnit;
}): { valueM: number; source: GoalElevationSource } {
  const explicit = explicitElevationM(args.elevationGain, args.elevationUnit);
  if (explicit != null) {
    return { valueM: explicit, source: "user" };
  }
  const valueM = defaultElevationGainM(args.distanceKm, args.surface);
  return {
    valueM,
    source: valueM > 0 ? "surface_default" : "road_default",
  };
}

export function goalDistanceKmFromTraining(
  training: Pick<
    TrainingConfiguration,
    | "targetDistance"
    | "targetDistanceUnit"
    | "priorityRaceDistanceKm"
  >,
): number | null {
  const target = distanceToKm(
    training.targetDistance,
    training.targetDistanceUnit,
  );
  if (target != null) return target;
  return training.priorityRaceDistanceKm != null &&
    training.priorityRaceDistanceKm > 0
    ? training.priorityRaceDistanceKm
    : null;
}

export function resolveGoalElevationGainForTraining(
  training: Pick<
    TrainingConfiguration,
    | "targetDistance"
    | "targetDistanceUnit"
    | "priorityRaceDistanceKm"
    | "targetSurface"
    | "targetElevationGain"
    | "targetElevationUnit"
  >,
) {
  return resolveGoalElevationGainM({
    distanceKm: goalDistanceKmFromTraining(training),
    surface: training.targetSurface,
    elevationGain: training.targetElevationGain,
    elevationUnit: training.targetElevationUnit,
  });
}

export function resolveGoalElevationGainForRace(
  race: Pick<
    Race,
    "distance" | "distanceUnit" | "targetSurface" | "elevationGain" | "elevationUnit"
  >,
) {
  return resolveGoalElevationGainM({
    distanceKm: distanceToKm(race.distance, race.distanceUnit),
    surface: race.targetSurface,
    elevationGain: race.elevationGain,
    elevationUnit: race.elevationUnit,
  });
}

