import {
  formatPace,
  renderActualIntervals,
  renderPlannedStructure,
} from "@/lib/coach/session-format";
import { pool } from "@/lib/db";
import { loadSessionActual } from "@/lib/runs/sessions";
import { routesForWorkout } from "@/lib/routes/for-workout";
import { matchStartToRoute } from "@/lib/routes/match-activity";
import type { WorkoutSegment } from "@/lib/training-plans/store";

// Compact planned-vs-actual snapshot of ONE workout/run, used to focus the coach
// when the athlete asks about a specific session. The actual side comes from
// loadSessionActual, so an accidental stop/restart recorded as several
// activities is presented as one merged session. Shared renderers live in
// coach/session-format.ts (mirrored in training-plans/feedback.ts).

type Row = {
  workout_date: string | Date;
  description: string;
  workout_type: string | null;
  status: string;
  planned_distance_km: string | null;
  planned_duration_min: number | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  planned_elev: number | null;
  structure: WorkoutSegment[] | null;
  coach_feedback: string | null;
  act_id: string | null;
};

function num(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function ymd(date: string | Date): string {
  return date instanceof Date ? date.toISOString().slice(0, 10) : date;
}

/**
 * Build a focused context block for a single workout, ownership-checked.
 * Returns null if the workout isn't found or isn't the user's (the caller then
 * simply omits the block and the chat proceeds as general coaching).
 */
export async function buildWorkoutContext(
  userId: string,
  workoutId: string,
): Promise<string | null> {
  const result = await pool.query<Row>(
    `SELECT w.workout_date, w.description, w.workout_type, w.status,
            w.planned_distance_km, w.planned_duration_min,
            w.target_pace_min_s_per_km, w.target_pace_max_s_per_km,
            w.target_hr_zone, w.target_elevation_gain_m AS planned_elev,
            w.coach_feedback, w.structure,
            w.completed_activity_id AS act_id
     FROM training_plan_workouts w
     WHERE w.id = $1 AND w.user_id = $2
     LIMIT 1`,
    [workoutId, userId],
  );
  if (result.rowCount === 0) {
    return null;
  }
  const row = result.rows[0];

  // Merge the whole session (a stop/restart shows as one run); lazily fetches
  // each fragment's per-lap breakdown. Best-effort — never breaks the chat.
  const session = row.act_id
    ? await loadSessionActual(userId, row.act_id, { fetchIfMissing: true })
    : null;

  const plannedDist = num(row.planned_distance_km);
  const targetPace =
    row.target_pace_min_s_per_km && row.target_pace_max_s_per_km
      ? `${formatPace(row.target_pace_min_s_per_km)}–${formatPace(row.target_pace_max_s_per_km)}`
      : formatPace(row.target_pace_min_s_per_km ?? row.target_pace_max_s_per_km);
  const actualKm = session?.distanceM == null ? null : session.distanceM / 1000;
  const actualPace = formatPace(session?.avgPaceSPerKm ?? null);

  const plannedStructure = renderPlannedStructure(row.structure);
  const actualIntervals = renderActualIntervals(session?.intervals ?? null);
  const maxHr = session?.maxHr ?? null;

  const lines = [
    `The athlete is asking about this specific session (date ${ymd(
      row.workout_date,
    )}, status: ${row.status}):`,
    "Planned:",
    `- Type: ${row.workout_type ?? "run"}`,
    `- Description: ${row.description}`,
    plannedDist != null ? `- Planned distance: ${plannedDist} km` : "",
    row.planned_duration_min != null
      ? `- Planned duration: ${row.planned_duration_min} min`
      : "",
    targetPace ? `- Target pace: ${targetPace}` : "",
    row.target_hr_zone != null ? `- Target HR zone: ${row.target_hr_zone}` : "",
    row.planned_elev != null
      ? `- Target elevation gain: ~${row.planned_elev} m`
      : "",
    ...(plannedStructure.length ? plannedStructure : []),
  ];

  const hasActual =
    session != null &&
    (actualKm != null ||
      session.movingTimeS != null ||
      actualPace !== null ||
      session.avgHr != null);
  if (hasActual && session) {
    lines.push(
      "What the athlete actually did:",
      session.fragmentCount > 1
        ? `- (Recorded in ${session.fragmentCount} parts — a stop/restart; figures below are the combined session.)`
        : "",
      actualKm != null ? `- Distance: ${actualKm.toFixed(2)} km` : "",
      session.movingTimeS != null
        ? `- Moving time: ${Math.round(session.movingTimeS / 60)} min`
        : "",
      actualPace ? `- Average pace (whole session): ${actualPace}` : "",
      session.avgHr != null ? `- Average HR: ${session.avgHr} bpm` : "",
      maxHr != null && actualIntervals.length === 0
        ? `- Max HR: ${maxHr} bpm`
        : "",
      session.load != null ? `- Training load: ${session.load}` : "",
      session.rpe != null ? `- Perceived effort (RPE): ${session.rpe}/10` : "",
      session.note ? `- Athlete's note: ${session.note}` : "",
      session.isManual
        ? "- (Logged manually — no device data, so treat these as approximate.)"
        : "",
      session.startLatLon && matchStartToRoute(session.startLatLon)
        ? `- Where (matched from the run's start point): likely ${matchStartToRoute(session.startLatLon)}`
        : "",
      ...(actualIntervals.length ? actualIntervals : []),
    );
  } else {
    lines.push("(Not yet completed.)");
  }

  if (row.coach_feedback) {
    lines.push(
      "",
      `Feedback already given to the athlete on this run: ${row.coach_feedback}`,
    );
  }

  // For sessions still ahead: the same route options the UI shows, so "where
  // should I run this?" gets a concrete, consistent answer. Best-effort.
  if (row.status !== "completed") {
    try {
      const routes = await routesForWorkout(userId, {
        workoutType: row.workout_type,
        description: row.description,
        plannedDistanceKm: num(row.planned_distance_km),
        plannedDurationMin: row.planned_duration_min,
        targetElevationGainM: row.planned_elev,
        structure: Array.isArray(row.structure) ? row.structure : [],
        date: ymd(row.workout_date),
      });
      if (routes.length) {
        lines.push(
          "Suggested places to run it (already shown to the athlete — reference by name):",
          ...routes.map((r) => {
            const facts = [
              r.distanceKm != null ? `${r.distanceKm.toFixed(1)} km` : null,
              r.surface,
              r.proximityKm != null
                ? `~${r.proximityKm.toFixed(r.proximityKm < 10 ? 1 : 0)} km away`
                : null,
            ]
              .filter(Boolean)
              .join(", ");
            const how = [r.detail, r.approach].filter(Boolean).join(". ");
            return `- ${r.title}${facts ? ` (${facts})` : ""}${how ? `: ${how}` : ""}${r.note ? ` — ${r.note}` : ""}`;
          }),
        );
      }
    } catch {
      // route suggestions are enrichment, never break the chat
    }
  }

  return lines.filter((l) => l !== "").join("\n");
}

type ActivityRow = {
  start_date: string | Date;
  w_description: string | null;
  w_type: string | null;
  w_pace_min: number | null;
  w_pace_max: number | null;
  w_hr_zone: number | null;
  w_structure: WorkoutSegment[] | null;
  w_feedback: string | null;
};

/**
 * Focused context for a self-directed run (keyed by activity). Mirrors
 * buildWorkoutContext but actual-first; includes the prescription only if the
 * run happens to be matched to a plan day. Ownership-checked; the session merge
 * + lazy per-rep fetch happen in loadSessionActual. Returns null if the activity
 * isn't the user's.
 */
export async function buildActivityContext(
  userId: string,
  activityId: string,
): Promise<string | null> {
  const result = await pool.query<ActivityRow>(
    `SELECT a.start_date,
            w.description AS w_description, w.workout_type AS w_type,
            w.target_pace_min_s_per_km AS w_pace_min,
            w.target_pace_max_s_per_km AS w_pace_max,
            w.target_hr_zone AS w_hr_zone, w.structure AS w_structure,
            w.coach_feedback AS w_feedback
     FROM intervals_activities a
     LEFT JOIN training_plan_workouts w
       ON w.completed_activity_id = a.id AND w.user_id = a.user_id
     WHERE a.id = $1 AND a.user_id = $2
     LIMIT 1`,
    [activityId, userId],
  );
  if (result.rowCount === 0) {
    return null;
  }
  const row = result.rows[0];

  const session = await loadSessionActual(userId, activityId, {
    fetchIfMissing: true,
  });
  if (!session) {
    return null;
  }

  const actualKm = session.distanceM == null ? null : session.distanceM / 1000;
  const actualPace = formatPace(session.avgPaceSPerKm);
  const maxHr = session.maxHr;
  const actualIntervals = renderActualIntervals(session.intervals);
  const plannedStructure = renderPlannedStructure(row.w_structure);

  const lines: string[] = [
    `The athlete is asking about this run (date ${ymd(row.start_date)}${
      row.w_description
        ? ""
        : ", a self-directed run that wasn't part of the plan"
    }):`,
  ];

  if (row.w_description) {
    const targetPace =
      row.w_pace_min && row.w_pace_max
        ? `${formatPace(row.w_pace_min)}–${formatPace(row.w_pace_max)}`
        : formatPace(row.w_pace_min ?? row.w_pace_max);
    lines.push(
      "Planned:",
      `- Type: ${row.w_type ?? "run"}`,
      `- Description: ${row.w_description}`,
      targetPace ? `- Target pace: ${targetPace}` : "",
      row.w_hr_zone != null ? `- Target HR zone: ${row.w_hr_zone}` : "",
      ...(plannedStructure.length ? plannedStructure : []),
    );
  }

  lines.push(
    "What the athlete actually did:",
    session.fragmentCount > 1
      ? `- (Recorded in ${session.fragmentCount} parts — a stop/restart; figures below are the combined session.)`
      : "",
    session.name ? `- Title: ${session.name}` : "",
    actualKm != null ? `- Distance: ${actualKm.toFixed(2)} km` : "",
    session.movingTimeS != null
      ? `- Moving time: ${Math.round(session.movingTimeS / 60)} min`
      : "",
    actualPace ? `- Average pace (whole session): ${actualPace}` : "",
    session.avgHr != null ? `- Average HR: ${session.avgHr} bpm` : "",
    maxHr != null && actualIntervals.length === 0
      ? `- Max HR: ${maxHr} bpm`
      : "",
    session.load != null ? `- Training load: ${session.load}` : "",
    session.rpe != null ? `- Perceived effort (RPE): ${session.rpe}/10` : "",
    session.note ? `- Athlete's note: ${session.note}` : "",
    session.isManual
      ? "- (Logged manually — no device data, so treat these as approximate.)"
      : "",
    session.startLatLon && matchStartToRoute(session.startLatLon)
      ? `- Where (matched from the run's start point): likely ${matchStartToRoute(session.startLatLon)}`
      : "",
    ...(actualIntervals.length ? actualIntervals : []),
  );

  if (row.w_feedback) {
    lines.push(
      "",
      `Feedback already given to the athlete on this run: ${row.w_feedback}`,
    );
  }

  return lines.filter((l) => l !== "").join("\n");
}
