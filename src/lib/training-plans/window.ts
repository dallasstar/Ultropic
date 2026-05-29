import { getTrainingConfigurationByUserId } from "@/lib/dashboard/user-settings";
import {
  deleteFutureUltropicWorkoutsFromIntervals,
  pushTrainingPlanWorkoutsToIntervals,
} from "@/lib/intervals/calendar";
import { generateWindowWorkouts } from "@/lib/training-plans/generate";
import { buildAthleteHistorySummary } from "@/lib/training-plans/history-summary";
import { getPlanWeeks, type PlanWeek } from "@/lib/training-plans/macro-store";
import {
  getPublishedBeyond,
  getWorkoutsInRange,
  markWindowPublished,
  replaceWindowWorkouts,
  unpublishWorkouts,
} from "@/lib/training-plans/store";

export const WINDOW_DAYS = 14;

function todayString() {
  return new Date().toISOString().slice(0, 10);
}

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weeksOverlapping(weeks: PlanWeek[], start: string, end: string) {
  return weeks.filter((w) => {
    const weekEnd = addDays(w.startDate, 6);
    return w.startDate <= end && weekEnd >= start;
  });
}

function macroContext(weeks: PlanWeek[]): string | null {
  if (weeks.length === 0) {
    return null;
  }
  return weeks
    .map((w) => {
      const parts = [`Week ${w.weekNumber} (${w.phase || "training"})`];
      if (w.targetKm != null) parts.push(`target ${Math.round(w.targetKm)}km`);
      if (w.longRunKm != null) parts.push(`long run ${Math.round(w.longRunKm)}km`);
      const head = parts.join(", ");
      return w.focus ? `${head} — ${w.focus}` : head;
    })
    .join("\n");
}

function weekByDate(
  weeks: PlanWeek[],
  dates: string[],
): Record<string, number | null> {
  const map: Record<string, number | null> = {};
  for (const date of dates) {
    const week = weeks.find((w) => date >= w.startDate && date <= addDays(w.startDate, 6));
    map[date] = week ? week.weekNumber : null;
  }
  return map;
}

/**
 * Generate (or re-detail) the daily workouts for the rolling window, guided by
 * the macro week targets + recent actuals. Non-destructive to completed days.
 */
export async function detailWindow(userId: string, planId: string) {
  const training = await getTrainingConfigurationByUserId(userId);
  if (!training) {
    throw new Error("Training configuration is missing.");
  }

  const start = todayString();
  const end = addDays(start, WINDOW_DAYS - 1);
  const [weeks, history] = await Promise.all([
    getPlanWeeks(userId),
    buildAthleteHistorySummary(userId),
  ]);
  const overlapping = weeksOverlapping(weeks, start, end);

  const generated = await generateWindowWorkouts({
    userId,
    training,
    startDate: start,
    days: WINDOW_DAYS,
    macroContext: macroContext(overlapping),
    historySummary: history,
  });

  const dates = Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(start, i));
  await replaceWindowWorkouts({
    planId,
    userId,
    windowStart: start,
    windowEnd: end,
    workouts: generated.workouts,
    weekByDate: weekByDate(weeks, dates),
  });
}

/**
 * Reconcile the rolling window to Intervals.icu: upsert the window's workouts,
 * and remove anything previously published beyond the window. Never touches
 * the athlete's past calendar.
 */
export async function publishWindow(userId: string, planId: string) {
  const start = todayString();
  const end = addDays(start, WINDOW_DAYS - 1);

  const windowWorkouts = await getWorkoutsInRange(userId, start, end);
  if (windowWorkouts.length > 0) {
    const eventIds = await pushTrainingPlanWorkoutsToIntervals({
      userId,
      workouts: windowWorkouts,
    });
    await markWindowPublished(planId, start, end, eventIds);
  }

  const beyond = await getPublishedBeyond(userId, end);
  if (beyond.length > 0) {
    await deleteFutureUltropicWorkoutsFromIntervals({ userId, workouts: beyond });
    await unpublishWorkouts(beyond.map((w) => w.id));
  }
}
