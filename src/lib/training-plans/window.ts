import { postPlanMilestone } from "@/lib/coach/plan-milestone";
import {
  getRacesInRange,
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import {
  deleteFutureUltropicWorkoutsFromIntervals,
  pushTrainingPlanWorkoutsToIntervals,
} from "@/lib/intervals/calendar";
import { withUserLock } from "@/lib/locks";
import { todayInTimeZone } from "@/lib/time";
import { displayModeFor, formatDurationShort } from "@/lib/training-plans/display";
import { freeStartWorkout } from "@/lib/training-plans/free-start";
import { generateWindowWorkouts } from "@/lib/training-plans/generate";
import { buildAthleteHistorySummary } from "@/lib/training-plans/history-summary";
import { isVertGoal } from "@/lib/training-plans/methodology";
import {
  getPlanRollState,
  getPlanWeeks,
  type PlanWeek,
} from "@/lib/training-plans/macro-store";
import {
  getPublishedBeyond,
  getWorkoutsInRange,
  getTrainingPlanById,
  markWindowPublished,
  replaceWindowWorkouts,
  unpublishWorkouts,
} from "@/lib/training-plans/store";
import {
  addDaysUTC as addDays,
  daySpanInclusive,
  effectiveWindowStructuredStart,
  rollingWindowDays,
  rollingWindowEnd,
} from "@/lib/training-plans/window-range";
import { isRunningType } from "@/lib/training-plans/workout-types";
import { weeksToRace } from "@/lib/training-plans/views";
import { getActiveNoRunWindows } from "@/lib/dashboard/no-run-windows";

function weeksOverlapping(weeks: PlanWeek[], start: string, end: string) {
  return weeks.filter((w) => {
    const weekEnd = addDays(w.startDate, 6);
    return w.startDate <= end && weekEnd >= start;
  });
}

function macroContext(
  weeks: PlanWeek[],
  isVert: boolean,
  timeFirst: boolean,
): string | null {
  if (weeks.length === 0) {
    return null;
  }
  return weeks
    .map((w) => {
      const phaseLabel = w.trainingPhaseTitle ?? w.phase ?? "training";
      const parts = [`Week ${w.weekNumber} (${phaseLabel})`];
      if (timeFirst && w.targetDurationMin != null) {
        parts.push(`target ${formatDurationShort(w.targetDurationMin)}`);
      }
      if (timeFirst && w.longRunDurationMin != null) {
        parts.push(`long run ${formatDurationShort(w.longRunDurationMin)}`);
      }
      if (w.targetKm != null) {
        parts.push(
          `${timeFirst ? "estimated " : "target "}${Math.round(w.targetKm)}km`,
        );
      }
      if (!timeFirst && w.longRunKm != null) {
        parts.push(`long run ${Math.round(w.longRunKm)}km`);
      }
      // Read-path guard: a flat goal never feeds a climbing target into the
      // detailer prompt, even if a pre-fix plan left a stale value in storage.
      if (isVert && w.targetElevationGainM != null && w.targetElevationGainM > 0) {
        parts.push(`↑${w.targetElevationGainM}m climbing`);
      }
      const head = parts.join(", ");
      const purpose = w.trainingPhaseGoal ? ` Purpose: ${w.trainingPhaseGoal}` : "";
      return w.focus ? `${head} — ${w.focus}.${purpose}` : `${head}.${purpose}`;
    })
    .join("\n");
}

function weekByDate(
  weeks: PlanWeek[],
  dates: string[],
  structuredStart: string,
): Record<string, number | null> {
  const map: Record<string, number | null> = {};
  for (const date of dates) {
    if (date < structuredStart) {
      map[date] = null;
      continue;
    }
    const week = weeks.find((w) => date >= w.startDate && date <= addDays(w.startDate, 6));
    map[date] = week ? week.weekNumber : null;
  }
  return map;
}

/**
 * Generate (or re-detail) the daily workouts for the rolling window, guided by
 * the macro week targets + recent actuals. The window always includes two full
 * Monday-Sunday weeks after any partial first week. Non-destructive to completed
 * days.
 */
export async function detailWindow(
  userId: string,
  planId: string,
  structuredStartDate?: string,
) {
  const training = await getTrainingConfigurationByUserId(userId);
  if (!training) {
    throw new Error("Training configuration is missing.");
  }

  const start = todayInTimeZone(await getUserTimezone(userId));
  const plan = await getTrainingPlanById(planId, userId);
  let structuredStart = structuredStartDate ?? plan?.structuredStartDate ?? undefined;
  structuredStart = effectiveWindowStructuredStart(start, structuredStart);
  const end = rollingWindowEnd(start, structuredStart);
  const windowDays = rollingWindowDays(start, structuredStart);
  const detailStart = structuredStart;
  const detailDays = detailStart <= end ? daySpanInclusive(detailStart, end) : 0;
  const [weeks, history, races, profile] = await Promise.all([
    getPlanWeeks(userId),
    buildAthleteHistorySummary(userId),
    getRacesInRange(userId, start, end),
    getUserProfileByUserId(userId),
  ]);
  const displayMode = displayModeFor(training);
  const overlapping = detailDays > 0 ? weeksOverlapping(weeks, detailStart, end) : [];
  // The phase of the first structured macro week in the window, so the detailer
  // picks phase-appropriate key sessions (e.g. taper → a single sharpener).
  const currentWeek = weeks.find(
    (w) => detailStart >= w.startDate && detailStart <= addDays(w.startDate, 6),
  );

  const dates = Array.from({ length: windowDays }, (_, i) => addDays(start, i));
  const freeWorkouts = dates
    .filter((date) => date < structuredStart)
    .map((date) => freeStartWorkout(date, start, structuredStart));
  const generated =
    detailDays > 0
      ? await generateWindowWorkouts({
          userId,
          training,
          startDate: detailStart,
          days: detailDays,
          macroContext: macroContext(
            overlapping,
            isVertGoal(training),
            displayMode === "time_vert_first",
          ),
          historySummary: history,
          countryCode: profile?.countryCode ?? "SG",
          phaseHint: currentWeek?.phase ?? null,
          phaseStrategyMode:
            typeof plan?.phaseStrategyAudit?.mode === "string"
              ? plan.phaseStrategyAudit.mode
              : null,
          races: races.filter((r) => r.raceDate >= detailStart),
          // Phase 7: race countdown + this week's macro targets, for course-simulation
          // framing + the long-run vert floor (the vert ramp still owns the numbers).
          weeksToRace: weeksToRace(training.raceDate, detailStart),
          macroWeek: currentWeek
            ? {
                targetElevationGainM: currentWeek.targetElevationGainM,
                targetKm: currentWeek.targetKm,
                longRunKm: currentWeek.longRunKm,
                targetDurationMin: currentWeek.targetDurationMin ?? null,
                longRunDurationMin: currentWeek.longRunDurationMin ?? null,
                phase: currentWeek.phase,
                trainingPhaseKey: currentWeek.trainingPhaseKey ?? null,
                trainingPhaseTitle: currentWeek.trainingPhaseTitle ?? null,
                trainingPhaseGoal: currentWeek.trainingPhaseGoal ?? null,
              }
            : null,
          macroWeeks: overlapping.map((w) => ({
            startDate: w.startDate,
            targetKm: w.targetKm,
            targetDurationMin: w.targetDurationMin ?? null,
            targetElevationGainM: w.targetElevationGainM,
          })),
        })
      : { workouts: [] };
  await replaceWindowWorkouts({
    planId,
    userId,
    windowStart: start,
    windowEnd: end,
    workouts: [...freeWorkouts, ...generated.workouts],
    weekByDate: weekByDate(weeks, dates, structuredStart),
  });
}

/**
 * Reconcile the rolling window to Intervals.icu: upsert the window's workouts,
 * and remove anything previously published beyond the window. Never touches
 * the athlete's past calendar.
 */
export async function publishWindow(userId: string, planId: string) {
  const start = todayInTimeZone(await getUserTimezone(userId));
  const plan = await getTrainingPlanById(planId, userId);
  const end = rollingWindowEnd(start, plan?.structuredStartDate);

  const windowWorkouts = await getWorkoutsInRange(userId, start, end);

  // No-run windows (travel / illness / injury pause): don't push runs onto
  // paused days. A race still wins (it survived enforceNoRunWindows by design).
  const activeWindows = await getActiveNoRunWindows(userId, start);
  const inNoRunWindow = (date: string) =>
    activeWindows.some((w) => date >= w.startDate && date <= w.endDate);

  // Push only runnable, non-paused days (the push itself also drops non-runs —
  // strength/mobility/rest are local-only). markWindowPublished marks the range;
  // the event-id map only covers what actually went up.
  const pushable = windowWorkouts.filter(
    (w) => !inNoRunWindow(w.date) || w.workoutType === "race",
  );
  if (pushable.length > 0) {
    const eventIds = await pushTrainingPlanWorkoutsToIntervals({
      userId,
      workouts: pushable,
    });
    await markWindowPublished(planId, start, end, eventIds);
  }

  // Remove stale events from the watch: a day that ALREADY has an Intervals event
  // (intervals_event_id set) but is now a non-run (local-only) or a run that fell
  // inside a no-run window (races exempt). Keyed on the event id, so it's a
  // one-time delete (unpublishWorkouts nulls the id) — never a per-publish churn.
  const stale = windowWorkouts.filter(
    (w) =>
      w.intervalsEventId != null &&
      (!isRunningType(w.workoutType) ||
        (inNoRunWindow(w.date) && w.workoutType !== "race")),
  );
  if (stale.length > 0) {
    await deleteFutureUltropicWorkoutsFromIntervals({ userId, workouts: stale });
    await unpublishWorkouts(stale.map((w) => w.id));
  }

  const beyond = await getPublishedBeyond(userId, end);
  if (beyond.length > 0) {
    await deleteFutureUltropicWorkoutsFromIntervals({ userId, workouts: beyond });
    await unpublishWorkouts(beyond.map((w) => w.id));
  }
}

/**
 * Keep the rolling window at two full visible weeks without a manual regenerate.
 * Called opportunistically on app load. Re-details the window from recent
 * actuals and republishes when the visible Sunday boundary moves.
 * Cheap pre-check; serialized with a global advisory lock; never throws.
 */
export async function maybeRollForward(userId: string) {
  const state = await getPlanRollState(userId);
  if (!state) return;
  if (state.status === "queued" || state.status === "generating") return;
  // Only maintain plans already on the rolling-window system.
  if (!state.publishedThrough) return;

  const today = todayInTimeZone(await getUserTimezone(userId));
  const targetEnd = rollingWindowEnd(today, state.structuredStartDate);
  if (state.publishedThrough >= targetEnd) return; // still has two full weeks

  // Non-blocking: if generation or another roll holds the lock, skip this load.
  await withUserLock(userId, { blocking: false }, async () => {
    try {
      // Re-check under the lock in case a concurrent load already rolled,
      // or generation just finished and moved the window forward.
      const fresh = await getPlanRollState(userId);
      if (
        !fresh ||
        fresh.status === "queued" ||
        fresh.status === "generating" ||
        !fresh.publishedThrough ||
        fresh.publishedThrough >= rollingWindowEnd(today, fresh.structuredStartDate)
      ) {
        return;
      }
      await detailWindow(userId, fresh.planId);
      await publishWindow(userId, fresh.planId);
      await postPlanMilestone(userId, "rolled");
    } catch {
      // Opportunistic background maintenance — ignore failures; retry next load.
    }
  });
}
