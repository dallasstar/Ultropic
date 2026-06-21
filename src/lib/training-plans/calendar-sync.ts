import { after } from "next/server";

import { getConnectionByUserId } from "@/lib/intervals/connections";
import { deleteFutureUltropicWorkoutsFromIntervals } from "@/lib/intervals/calendar";
import { withUserLock } from "@/lib/locks";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
import { getPlanRollState } from "@/lib/training-plans/macro-store";
import {
  getFuturePublishedWorkoutsByUserId,
  markTrainingPlanPushFailed,
  unpublishWorkouts,
} from "@/lib/training-plans/store";
import { detailWindow, publishWindow } from "@/lib/training-plans/window";
import { rollingWindowEnd } from "@/lib/training-plans/window-range";

export type CalendarSyncResult =
  | { ok: true; skipped?: "no_plan" | "no_connection" | "no_workouts" | "in_flight" }
  | { ok: false; error: string };

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function calendarSyncWarning(result: CalendarSyncResult | undefined): string {
  if (!result || result.ok) return "";
  return " The plan changed in Ultropic, but I couldn't update the watch calendar yet. Ask the runner to retry watch sync from the dashboard if it doesn't update soon.";
}

export async function publishCurrentWindow(userId: string): Promise<CalendarSyncResult> {
  const state = await getPlanRollState(userId);
  if (!state) return { ok: true, skipped: "no_plan" };
  try {
    await publishWindow(userId, state.planId);
    return { ok: true };
  } catch (error) {
    const message = errorMessage(error, "Failed to publish the plan to Intervals.icu.");
    await markTrainingPlanPushFailed(state.planId, message).catch(() => {});
    return { ok: false, error: message };
  }
}

export async function cleanupFuturePublishedWorkouts(
  userId: string,
  opts: { strict?: boolean } = {},
): Promise<CalendarSyncResult & { deleted?: number }> {
  const today = todayInTimeZone(await getUserTimezone(userId));
  const workouts = await getFuturePublishedWorkoutsByUserId(userId, today);
  if (workouts.length === 0) return { ok: true, skipped: "no_workouts", deleted: 0 };

  const connection = await getConnectionByUserId(userId);
  if (!connection) {
    console.warn(
      `[calendar-sync] no Intervals connection for ${userId}; cannot delete ${workouts.length} future published workout(s) remotely`,
    );
    return { ok: true, skipped: "no_connection", deleted: 0 };
  }

  try {
    const deleted = await deleteFutureUltropicWorkoutsFromIntervals({ userId, workouts });
    await unpublishWorkouts(workouts.map((w) => w.id));
    return { ok: true, deleted };
  } catch (error) {
    const message = errorMessage(error, "Failed to delete future Intervals.icu workouts.");
    if (opts.strict) throw new Error(message);
    return { ok: false, error: message, deleted: 0 };
  }
}

export async function raceDateTouchesCurrentWindow(
  userId: string,
  ...dates: Array<string | null | undefined>
): Promise<boolean> {
  const relevant = dates.filter((date): date is string => Boolean(date));
  if (relevant.length === 0) return false;
  const state = await getPlanRollState(userId);
  if (!state) return false;
  const today = todayInTimeZone(await getUserTimezone(userId));
  const end = rollingWindowEnd(today, state.structuredStartDate);
  return relevant.some((date) => date >= today && date <= end);
}

async function refreshCurrentWindow(userId: string): Promise<CalendarSyncResult> {
  let sync: CalendarSyncResult = { ok: true, skipped: "no_plan" };
  await withUserLock(userId, { blocking: true }, async () => {
    const state = await getPlanRollState(userId);
    if (!state) {
      sync = { ok: true, skipped: "no_plan" };
      return;
    }
    if (state.status === "queued" || state.status === "generating") {
      sync = { ok: true, skipped: "in_flight" };
      return;
    }
    await detailWindow(userId, state.planId);
    sync = await publishCurrentWindow(userId);
  });
  return sync;
}

export async function refreshCurrentWindowInBackground(userId: string): Promise<void> {
  try {
    after(() => {
      void refreshCurrentWindow(userId);
    });
  } catch {
    void refreshCurrentWindow(userId);
  }
}
