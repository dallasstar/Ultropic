import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { pool } from "@/lib/db";
import { getUserProfileByUserId } from "@/lib/dashboard/user-settings";
import { geocodeSingaporePostal } from "@/lib/location/onemap";
import { routesForWorkout } from "@/lib/routes/for-workout";
import { requireSession } from "@/lib/session";
import type { WorkoutSegment } from "@/lib/training-plans/store";

// Re-run route suggestions for a workout from a different start point — "I'm
// staying in Changi this week". The override is per-request only; the stored
// home base is untouched.

type WorkoutRow = {
  workout_type: string | null;
  description: string;
  planned_distance_km: string | null;
  planned_duration_min: number | null;
  target_elevation_gain_m: number | null;
  structure: WorkoutSegment[] | null;
  workout_date: string | Date;
};

export async function POST(request: Request) {
  const session = await requireSession();
  const gate = await apiEntitlementGate(session.user.id);
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as
    | { workoutId?: string; postalCode?: string }
    | null;
  const workoutId = typeof body?.workoutId === "string" ? body.workoutId : "";
  const postalCode =
    typeof body?.postalCode === "string" ? body.postalCode.trim() : "";
  if (!workoutId) {
    return NextResponse.json({ error: "workoutId is required." }, { status: 400 });
  }

  const result = await pool.query<WorkoutRow>(
    `SELECT workout_type, description, planned_distance_km, planned_duration_min,
            target_elevation_gain_m, structure, workout_date
     FROM training_plan_workouts
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [workoutId, session.user.id],
  );
  if (result.rowCount === 0) {
    return NextResponse.json({ error: "Workout not found." }, { status: 404 });
  }
  const w = result.rows[0];

  const profile = await getUserProfileByUserId(session.user.id);
  if (profile?.countryCode !== "SG") {
    return NextResponse.json({ routes: [] });
  }

  let origin: { lat: number; lon: number } | null = null;
  if (postalCode) {
    origin = await geocodeSingaporePostal(postalCode);
    if (!origin) {
      return NextResponse.json(
        { error: "Couldn't locate that postal code." },
        { status: 422 },
      );
    }
  }

  const routes = await routesForWorkout(
    session.user.id,
    {
      workoutType: w.workout_type,
      description: w.description,
      plannedDistanceKm:
        w.planned_distance_km === null
          ? null
          : Number.parseFloat(w.planned_distance_km) || null,
      plannedDurationMin: w.planned_duration_min,
      targetElevationGainM: w.target_elevation_gain_m,
      structure: Array.isArray(w.structure) ? w.structure : [],
      date:
        w.workout_date instanceof Date
          ? w.workout_date.toISOString().slice(0, 10)
          : w.workout_date,
    },
    origin,
  );

  return NextResponse.json({ routes });
}
