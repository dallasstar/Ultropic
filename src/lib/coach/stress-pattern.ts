import type { ProposedChange } from "@/lib/coach/adapt";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import type { Queryable } from "@/lib/db";
import { todayInTimeZone } from "@/lib/time";
import { getPlanRollState, getPlanWeeks } from "@/lib/training-plans/macro-store";
import {
  getWorkoutByDate,
  getWorkoutsInRange,
  type StoredTrainingPlanWorkout,
  type WorkoutPrescriptionFields,
} from "@/lib/training-plans/store";
import { rollingWindowEnd } from "@/lib/training-plans/window-range";

export type StressPatternOutcome = {
  ok: boolean;
  reason: string;
  affectedDates: string[];
  violations: string[];
};

type StressWorkout = Pick<
  StoredTrainingPlanWorkout,
  | "id"
  | "date"
  | "workoutType"
  | "description"
  | "plannedDistanceKm"
  | "plannedDurationMin"
  | "status"
  | "weekNumber"
> & {
  targetPaceMinSPerKm?: number | null;
  targetPaceMaxSPerKm?: number | null;
  targetHrZone?: number | null;
  targetElevationGainM?: number | null;
  structure?: unknown[];
  coachRationale?: string | null;
};

const EMPTY_OK: StressPatternOutcome = {
  ok: true,
  reason: "accepted",
  affectedDates: [],
  violations: [],
};

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekdayGap(a: string, b: string) {
  return Math.round((parseUTC(b).getTime() - parseUTC(a).getTime()) / 86_400_000);
}

function mondayOf(date: string) {
  const day = (parseUTC(date).getUTCDay() + 6) % 7;
  return addDays(date, -day);
}

function lower(w: { workoutType: string | null; description?: string | null }) {
  return `${w.workoutType ?? ""} ${w.description ?? ""}`.toLowerCase();
}

function isRest(w: { workoutType: string | null }) {
  return (w.workoutType ?? "").toLowerCase() === "rest";
}

function isEasy(w: { workoutType: string | null; description?: string | null }) {
  return /\b(easy|recovery)\b/.test(lower(w));
}

function isLongOrRace(w: { workoutType: string | null; description?: string | null }) {
  return /\b(long|race)\b/.test(lower(w));
}

function isHard(w: { workoutType: string | null; description?: string | null }) {
  if (!w.workoutType || isRest(w) || isEasy(w)) return false;
  return /\b(long|race|tempo|threshold|intervals?|repeats?|vo2|fartlek|hills?|speed|progression|quality|workout)\b/.test(
    lower(w),
  );
}

function isQuality(w: { workoutType: string | null; description?: string | null }) {
  if (!w.workoutType || isRest(w) || isEasy(w)) return false;
  return /\b(race|tempo|threshold|intervals?|repeats?|vo2|fartlek|hills?|speed|progression|quality|workout)\b/.test(
    lower(w),
  );
}

function prescription(w: StoredTrainingPlanWorkout): WorkoutPrescriptionFields {
  return {
    workoutType: w.workoutType,
    description: w.description,
    plannedDistanceKm: w.plannedDistanceKm,
    plannedDurationMin: w.plannedDurationMin,
    targetPaceMinSPerKm: w.targetPaceMinSPerKm,
    targetPaceMaxSPerKm: w.targetPaceMaxSPerKm,
    targetHrZone: w.targetHrZone,
    targetElevationGainM: w.targetElevationGainM,
    structure: w.structure,
    coachRationale: w.coachRationale,
  };
}

function applyPrescription(
  w: StressWorkout,
  p: WorkoutPrescriptionFields,
): StressWorkout {
  return {
    ...w,
    workoutType: p.workoutType,
    description: p.description,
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

const REST_PRESCRIPTION: WorkoutPrescriptionFields = {
  workoutType: "rest",
  description: "Rest day.",
  plannedDistanceKm: null,
  plannedDurationMin: null,
  targetPaceMinSPerKm: null,
  targetPaceMaxSPerKm: null,
  targetHrZone: null,
  targetElevationGainM: null,
  structure: [],
  coachRationale: "Session moved to another day.",
};

function violations(workouts: StressWorkout[]): Set<string> {
  const ordered = workouts
    .filter((w) => w.status !== "completed")
    .sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map(ordered.map((w) => [w.date, w]));
  const out = new Set<string>();

  for (const w of ordered) {
    const d1 = addDays(w.date, 1);
    const d2 = addDays(w.date, 2);
    const w1 = byDate.get(d1);
    const w2 = byDate.get(d2);
    if (w1 && w2 && isHard(w) && isHard(w1) && isHard(w2)) {
      out.add(`three_hard_days:${w.date}:${d1}:${d2}`);
    }
    if (w1 && isLongOrRace(w) && isHard(w1)) {
      out.add(`hard_after_long_or_race:${w.date}:${d1}`);
    }
    if (w1 && isQuality(w) && isQuality(w1)) {
      out.add(`back_to_back_quality:${w.date}:${d1}`);
    }
  }

  return out;
}

function fullWeekDates(weekStart: string) {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

function restSafetyViolations(
  before: StressWorkout[],
  after: StressWorkout[],
): Set<string> {
  const out = new Set<string>();
  const beforeByDate = new Map(before.map((w) => [w.date, w]));
  const afterByDate = new Map(after.map((w) => [w.date, w]));
  const weekStarts = new Set([...afterByDate.keys()].map(mondayOf));

  for (const weekStart of weekStarts) {
    const dates = fullWeekDates(weekStart);
    if (!dates.every((d) => beforeByDate.has(d) && afterByDate.has(d))) {
      continue;
    }
    const beforeRest = dates.filter((d) => isRest(beforeByDate.get(d)!)).length;
    const afterRest = dates.filter((d) => isRest(afterByDate.get(d)!)).length;
    if (beforeRest > 0 && afterRest === 0) {
      out.add(`no_rest_day:${weekStart}`);
    }
  }

  return out;
}

function compare(
  before: StressWorkout[],
  after: StressWorkout[],
  affectedDates: string[],
): StressPatternOutcome {
  const beforeV = violations(before);
  const afterV = violations(after);
  const added = [...afterV].filter((v) => !beforeV.has(v));
  const restAdded = [...restSafetyViolations(before, after)];
  added.push(...restAdded);
  if (added.length === 0) {
    return { ...EMPTY_OK, affectedDates };
  }
  const reason = added.some((v) => v.startsWith("no_rest_day"))
    ? "no_rest_day"
    : added.some((v) => v.startsWith("three_hard_days"))
    ? "three_hard_days"
    : added.some((v) => v.startsWith("hard_after_long_or_race"))
      ? "hard_after_long_or_race"
      : "back_to_back_quality";
  return { ok: false, reason, affectedDates, violations: added };
}

async function windowEnd(userId: string, today: string) {
  const state = await getPlanRollState(userId).catch(() => null);
  return rollingWindowEnd(today, state?.structuredStartDate);
}

async function loadStressWindow(
  userId: string,
  affectedDates: string[],
  db?: Queryable,
) {
  const today = todayInTimeZone(await getUserTimezone(userId));
  const end = await windowEnd(userId, today);
  const min = affectedDates.sort()[0] ?? today;
  const max = affectedDates.sort().at(-1) ?? today;
  const from = addDays(min < today ? min : today, -2);
  const to = addDays(max > end ? max : end, 2);
  const workouts = await getWorkoutsInRange(userId, from, to, db);
  return { today, end, workouts };
}

export async function validateAdjustStressPattern(
  userId: string,
  changes: ProposedChange[],
): Promise<StressPatternOutcome> {
  const affectedDates = [
    ...new Set(changes.map((c) => c.date).filter(Boolean)),
  ].sort();
  if (affectedDates.length === 0) return EMPTY_OK;
  const { workouts } = await loadStressWindow(userId, affectedDates);
  const byDate = new Map(workouts.map((w) => [w.date, w as StressWorkout]));
  const after = workouts.map((w) => ({ ...(w as StressWorkout) }));
  const afterByDate = new Map(after.map((w) => [w.date, w]));

  for (const change of changes) {
    const current = byDate.get(change.date);
    const next = afterByDate.get(change.date);
    if (!current || !next) continue;
    next.workoutType = change.type ?? current.workoutType;
    next.description = change.description ?? current.description;
    next.plannedDistanceKm = change.planned_distance_km ?? current.plannedDistanceKm;
    next.plannedDurationMin = change.planned_duration_min ?? current.plannedDurationMin;
  }

  return compare(workouts as StressWorkout[], after, affectedDates);
}

export async function validateRescheduleStressPattern(
  userId: string,
  fromDate: string,
  toDate: string,
  mode: "swap" | "move",
  db?: Queryable,
): Promise<StressPatternOutcome> {
  const affectedDates = [fromDate, toDate].sort();
  const { workouts, today, end } = await loadStressWindow(userId, affectedDates, db);
  if (fromDate === toDate || fromDate < today || toDate < today || fromDate > end || toDate > end) {
    return { ok: false, reason: "outside_window", affectedDates, violations: [] };
  }
  const from = await getWorkoutByDate(userId, fromDate, db);
  const to = await getWorkoutByDate(userId, toDate, db);
  if (!from || !to || from.status === "completed" || to.status === "completed") {
    return { ok: false, reason: "outside_window", affectedDates, violations: [] };
  }

  const after = workouts.map((w) => ({ ...(w as StressWorkout) }));
  const afterByDate = new Map(after.map((w) => [w.date, w]));
  const aFrom = afterByDate.get(fromDate);
  const aTo = afterByDate.get(toDate);
  if (!aFrom || !aTo) return { ok: false, reason: "outside_window", affectedDates, violations: [] };
  const fromPresc = prescription(from);
  const toPresc = prescription(to);
  Object.assign(aTo, applyPrescription(aTo, fromPresc));
  Object.assign(
    aFrom,
    applyPrescription(aFrom, mode === "swap" ? toPresc : REST_PRESCRIPTION),
  );
  return compare(workouts as StressWorkout[], after, affectedDates);
}

export async function validateDelayStressPattern(
  userId: string,
  missedDate: string,
  db?: Queryable,
): Promise<StressPatternOutcome> {
  const { workouts, today, end } = await loadStressWindow(userId, [missedDate], db);
  const missed = await getWorkoutByDate(userId, missedDate, db);
  if (!missed || missed.status === "completed" || isRest(missed)) {
    return { ok: false, reason: "not_key_session", affectedDates: [missedDate], violations: [] };
  }

  const weeks = await getPlanWeeks(userId).catch(() => []);
  const affectedWeek = weeks.find(
    (w) => missedDate >= w.startDate && missedDate <= addDays(w.startDate, 6),
  );
  if (/\b(taper|race)\b/i.test(affectedWeek?.phase ?? "")) {
    return { ok: false, reason: "taper_makeup", affectedDates: [missedDate], violations: [] };
  }

  const slots = workouts
    .filter(
      (w) =>
        w.date >= today &&
        w.date <= end &&
        w.status !== "completed" &&
        !isRest(w) &&
        w.date !== missedDate,
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  if (slots.length === 0) {
    return { ok: false, reason: "outside_window", affectedDates: [missedDate], violations: [] };
  }

  const incoming = [prescription(missed), ...slots.slice(0, -1).map(prescription)];
  const before = workouts.map((w) => ({ ...(w as StressWorkout) }));
  const after = workouts.map((w) => ({ ...(w as StressWorkout) }));
  // For spacing purposes, the missed date is not a future training stress even
  // when the row still says "planned" (e.g. the runner missed today's workout).
  // The rewrite rotates its prescription forward; it does not mean they run both.
  if (missedDate >= today) {
    for (const w of [...before, ...after]) {
      if (w.date !== missedDate) continue;
      w.workoutType = "rest";
      w.description = "Missed session skipped for spacing.";
      w.plannedDistanceKm = null;
      w.plannedDurationMin = null;
    }
  }
  const afterById = new Map(after.map((w) => [w.id, w]));
  const affectedDates = slots.map((s) => s.date);
  for (let i = 0; i < slots.length; i += 1) {
    const target = afterById.get(slots[i].id);
    if (!target) continue;
    Object.assign(target, applyPrescription(target, incoming[i]));
  }

  return compare(before, after, affectedDates);
}

export function renderStressPatternFailure(reason: string): string {
  switch (reason) {
    case "no_rest_day":
      return "Do not apply that change. Every full training week needs at least one no-running rest day; ask which lower-priority run they would rather keep as rest.";
    case "not_key_session":
      return "Do not shift the plan for this missed easy/recovery run. Reassure the runner that skipping it is fine and continue with the next planned session.";
    case "taper_makeup":
      return "Do not make up this missed session during taper or race week. Reassure the runner, skip it, and keep the taper fresh.";
    case "three_hard_days":
    case "hard_after_long_or_race":
    case "back_to_back_quality":
      return "Do not apply that move. It would cram hard training too closely together; ask which lower-priority session they would rather skip or offer to ease the week.";
    default:
      return "Do not apply that plan move. Ask the runner for a safer date inside the published window.";
  }
}

export function isKeyMissedWorkout(
  workout: { workoutType: string | null; description?: string | null } | null,
) {
  return workout != null && isHard(workout);
}
