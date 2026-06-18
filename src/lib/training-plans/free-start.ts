// "Free start" days. A freshly (re)generated plan shouldn't hand the runner a
// must-do session on the very day they built it — at 10pm there's no time, and
// even a morning generation isn't reliably runnable (heat, evening plans). So
// every day from today up to the chosen STRUCTURED start is kept free of
// prescribed training. Modeled as a rest-type day, which already (a) never
// counts as a missed run and (b) isn't pushed to the watch as a session. Default:
// today is free, structured training starts tomorrow. The runner can choose
// "today" (start now) or "next_monday" (a clean first week) instead.

import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { shiftDays, todayInTimeZone } from "@/lib/time";
import {
  getWorkoutsInRange,
  overwriteWorkoutPrescription,
  type GeneratedWorkout,
  type WorkoutPrescriptionFields,
} from "@/lib/training-plans/store";

export type StartChoice = "today" | "tomorrow" | "next_monday";

/** Resolve a runner's start choice to the concrete date structured training begins. */
export function resolveStructuredStart(
  today: string,
  choice: StartChoice | undefined,
): string {
  if (choice === "today") return today;
  if (choice === "next_monday") {
    let d = shiftDays(today, 1);
    while (new Date(`${d}T00:00:00.000Z`).getUTCDay() !== 1) {
      d = shiftDays(d, 1);
    }
    return d;
  }
  return shiftDays(today, 1); // "tomorrow" — the default
}

export function startLabel(today: string, structuredStart: string): string {
  if (structuredStart === shiftDays(today, 1)) return "tomorrow";
  return new Intl.DateTimeFormat("en", {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${structuredStart}T00:00:00.000Z`));
}

function freeDayPrescription(label: string): WorkoutPrescriptionFields {
  return {
    workoutType: "rest",
    description: `Free day — no prescribed training. Your structured plan starts ${label}.`,
    plannedDistanceKm: null,
    plannedDurationMin: null,
    targetPaceMinSPerKm: null,
    targetPaceMaxSPerKm: null,
    targetHrZone: null,
    targetElevationGainM: null,
    structure: [],
    coachRationale: "Free start day — the runner's choice; structured training begins on the chosen start date.",
  };
}

export function freeStartWorkout(
  date: string,
  today: string,
  structuredStart: string,
): GeneratedWorkout {
  const p = freeDayPrescription(startLabel(today, structuredStart));
  return {
    date,
    description: p.description,
    workoutType: p.workoutType ?? "rest",
    plannedDistanceKm: p.plannedDistanceKm,
    plannedDurationMin: p.plannedDurationMin,
    targetPaceMinSPerKm: p.targetPaceMinSPerKm,
    targetPaceMaxSPerKm: p.targetPaceMaxSPerKm,
    targetHrZone: p.targetHrZone,
    targetElevationGainM: p.targetElevationGainM,
    structure: p.structure,
    coachRationale: p.coachRationale,
  };
}

/**
 * Overwrite every day in [today, structuredStart) to a free day. Run at the end
 * of plan generation, after the window is detailed and before it's published, so
 * the published window already reflects the free start. A null structuredStart
 * defaults to tomorrow (just today is free). Completed days are never touched.
 */
export async function applyFreeStartDays(
  userId: string,
  structuredStartDate?: string,
): Promise<void> {
  const today = todayInTimeZone(await getUserTimezone(userId));
  const structuredStart = structuredStartDate ?? shiftDays(today, 1);
  if (structuredStart <= today) return; // "start today" → no free days

  const lastFree = shiftDays(structuredStart, -1);
  const days = await getWorkoutsInRange(userId, today, lastFree);
  if (days.length === 0) return;

  const presc = freeDayPrescription(startLabel(today, structuredStart));
  for (const w of days) {
    if (w.status === "completed") continue; // never blank a done session
    await overwriteWorkoutPrescription(w.id, presc);
  }
}
