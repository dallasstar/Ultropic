import type { CoachAdaptation } from "@/lib/coach/store";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { withUserLock } from "@/lib/locks";
import { todayInTimeZone } from "@/lib/time";
import { getPlanRollState } from "@/lib/training-plans/macro-store";
import {
  getWorkoutByDate,
  updateWorkoutFields,
} from "@/lib/training-plans/store";
import { publishWindow, WINDOW_DAYS } from "@/lib/training-plans/window";

export type ProposedChange = {
  date: string;
  type: string | null;
  description: string | null;
  planned_distance_km: number | null;
  planned_duration_min: number | null;
};

function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekday(date: string) {
  return new Intl.DateTimeFormat("en", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function label(type: string | null, km: number | null) {
  const t = type ?? "session";
  return km != null ? `${t} ${km}km` : t;
}

/**
 * Apply coach-proposed workout changes. Guardrails: only future,
 * not-yet-completed days inside the rolling 2-week window; capped; only the
 * fields the coach set. Re-publishes the window so Intervals stays in sync.
 * Returns human-readable old→new summaries for the "Plan updated" card.
 */
export async function applyPlanAdjustments(
  userId: string,
  changes: ProposedChange[],
): Promise<CoachAdaptation[]> {
  const today = todayInTimeZone(await getUserTimezone(userId));
  // Hold the per-user lock so the edits + republish are atomic with respect to
  // background generation / roll-forward (the coach's explicit edits win).
  const result = await withUserLock(userId, { blocking: true }, async () => {
    const windowEnd = addDays(today, WINDOW_DAYS - 1);
    const applied: CoachAdaptation[] = [];

  for (const change of changes.slice(0, 10)) {
    if (!change?.date || change.date < today || change.date > windowEnd) {
      continue;
    }
    const workout = await getWorkoutByDate(userId, change.date);
    if (!workout || workout.status === "completed") {
      continue;
    }

    const before = label(workout.workoutType, workout.plannedDistanceKm);
    const after = label(
      change.type ?? workout.workoutType,
      change.planned_distance_km ?? workout.plannedDistanceKm,
    );

    await updateWorkoutFields(workout.id, {
      workoutType: change.type,
      description: change.description,
      plannedDistanceKm: change.planned_distance_km,
      plannedDurationMin: change.planned_duration_min,
    });

    applied.push({
      date: change.date,
      summary:
        before === after
          ? `${weekday(change.date)}: ${after}`
          : `${weekday(change.date)}: ${before} → ${after}`,
    });
  }

    if (applied.length > 0) {
      const state = await getPlanRollState(userId);
      if (state) {
        try {
          await publishWindow(userId, state.planId);
        } catch {
          // Edits are saved; calendar will reconcile on the next publish.
        }
      }
    }

    return applied;
  });

  return result ?? [];
}
