import { notFound } from "next/navigation";

import {
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { buildWorkoutDetail } from "@/lib/runs/detail";
import { routesForWorkout } from "@/lib/routes/for-workout";
import type { RouteSuggestion } from "@/lib/routes/recommend";
import { requireUserId } from "@/lib/session";
import { todayInTimeZone } from "@/lib/time";
import { displayModeFor } from "@/lib/training-plans/display";
import { getLatestTrainingPlanByUserId } from "@/lib/training-plans/store";

import SessionDetail from "../../run/session-detail";

// Plan day (keyed by workout id) — future, missed or completed.
export default async function WorkoutDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const userId = await requireUserId();
  const detail = await buildWorkoutDetail(userId, id, { fetchIfMissing: true });
  if (!detail) {
    notFound();
  }
  const [tz, training, plan] = await Promise.all([
    getUserTimezone(userId),
    getTrainingConfigurationByUserId(userId),
    getLatestTrainingPlanByUserId(userId),
  ]);
  const today = todayInTimeZone(tz);
  const displayMode = displayModeFor(training, plan?.plan);

  // Where to run it — for sessions still ahead (today or future, not yet run).
  let routes: RouteSuggestion[] = [];
  let basePostal: string | null = null;
  if (detail.planned && detail.status === "planned" && detail.date >= today) {
    routes = await routesForWorkout(userId, {
      workoutType: detail.planned.type,
      description: detail.planned.description,
      plannedDistanceKm: detail.planned.plannedDistanceKm,
      plannedDurationMin: detail.planned.plannedDurationMin,
      targetElevationGainM: detail.planned.targetElevationGainM,
      structure: detail.planned.structure,
      date: detail.date,
    });
    basePostal = (await getUserProfileByUserId(userId))?.postalCode ?? null;
  }

  return (
    <SessionDetail
      detail={detail}
      today={today}
      routes={routes}
      basePostal={basePostal}
      displayMode={displayMode}
    />
  );
}
