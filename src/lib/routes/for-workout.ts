import {
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import type { WorkoutSegment } from "@/lib/training-plans/store";

import { recommendRoutes, type RouteSuggestion } from "./recommend";

/**
 * Route suggestions for a plan workout — curated Singapore paths/hills/tracks
 * matched to the prescription and the athlete's home base (OneMap-geocoded;
 * proximity is skipped when unknown). Empty for rest days, non-running
 * sessions, or users far from Singapore.
 */
export async function routesForWorkout(
  userId: string,
  workout: {
    workoutType: string | null;
    description: string;
    plannedDistanceKm: number | null;
    plannedDurationMin: number | null;
    targetElevationGainM: number | null;
    structure: WorkoutSegment[];
    date?: string | null;
  },
  origin?: { lat: number; lon: number } | null,
): Promise<RouteSuggestion[]> {
  const [profile, config] = await Promise.all([
    getUserProfileByUserId(userId),
    getTrainingConfigurationByUserId(userId),
  ]);
  if (profile?.countryCode !== "SG") {
    return [];
  }
  return recommendRoutes(
    {
      type: workout.workoutType,
      description: workout.description,
      plannedDistanceKm: workout.plannedDistanceKm,
      plannedDurationMin: workout.plannedDurationMin,
      targetElevationGainM: workout.targetElevationGainM,
      structure: workout.structure,
      date: workout.date ?? null,
    },
    {
      lat: origin?.lat ?? profile?.latitude ?? null,
      lon: origin?.lon ?? profile?.longitude ?? null,
      prefersTrail:
        config?.targetSurface === "technical_trail" ||
        config?.targetSurface === "runnable_trail",
    },
  );
}
