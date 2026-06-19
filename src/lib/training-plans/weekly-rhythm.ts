import type { WeekdayAbbr } from "@/lib/dashboard/user-settings";
import {
  selectedRunDaysOrAll,
  WEEKDAYS,
} from "@/lib/training-plans/rest-day-policy";
import type { GeneratedWorkout } from "@/lib/training-plans/store";
import { hasRoomForKeyEndurance } from "@/lib/training-plans/week-policy";
import type { KeySession } from "@/lib/training-plans/workout-library";

const QUALITY_TYPES = new Set(["tempo", "threshold", "intervals"]);
const HARD_TYPES = new Set(["tempo", "threshold", "intervals", "long", "race"]);

export type WeeklyRhythmSlot = {
  date: string;
  weekday: WeekdayAbbr;
  kind: "rest" | "easy" | "recovery" | "quality" | "long" | "race";
  workoutType: "easy" | "recovery" | "long" | "tempo" | "threshold" | "intervals" | "rest" | "race";
  session: KeySession | null;
  label: string;
  reason: string;
};

export type PickedWeekSessions = {
  quality: KeySession[];
  endurance: KeySession[];
};

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function mondayOf(date: string) {
  const day = (parseUTC(date).getUTCDay() + 6) % 7;
  return addDays(date, -day);
}

function weekdayOf(date: string): WeekdayAbbr {
  return WEEKDAYS[(parseUTC(date).getUTCDay() + 6) % 7];
}

function daySpan(start: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => addDays(start, i));
}

function sessionLabel(session: KeySession | null): string {
  switch (session) {
    case "vo2max":
      return "VO2max intervals";
    case "ltTempo":
      return "lactate-threshold tempo";
    case "ltIntervals":
      return "threshold intervals";
    case "mpLongRun":
      return "marathon-pace long run";
    case "longRun":
      return "long run";
    case "hillReps":
      return "hill repeats";
    case "downhillReps":
      return "downhill reps";
    case "effortClimb":
      return "sustained climb by effort";
    case "strides":
      return "easy run with strides";
    case "backToBack":
      return "back-to-back long run";
    default:
      return "easy aerobic run";
  }
}

function typeForSession(
  session: KeySession,
): WeeklyRhythmSlot["workoutType"] {
  switch (session) {
    case "vo2max":
    case "hillReps":
    case "downhillReps":
      return "intervals";
    case "ltTempo":
    case "ltIntervals":
    case "effortClimb":
      return "threshold";
    case "mpLongRun":
    case "longRun":
    case "backToBack":
      return "long";
    case "strides":
      return "easy";
  }
}

function slot(
  date: string,
  kind: WeeklyRhythmSlot["kind"],
  workoutType: WeeklyRhythmSlot["workoutType"],
  session: KeySession | null,
  reason: string,
): WeeklyRhythmSlot {
  return {
    date,
    weekday: weekdayOf(date),
    kind,
    workoutType,
    session,
    label: sessionLabel(session),
    reason,
  };
}

function chooseByWeekday(
  dates: string[],
  order: WeekdayAbbr[],
): string | null {
  for (const day of order) {
    const found = dates.find((d) => weekdayOf(d) === day);
    if (found) return found;
  }
  return dates.length ? dates[dates.length - 1] : null;
}

function adjacent(date: string) {
  return [addDays(date, -1), addDays(date, 1)];
}

function isHardSlot(s: WeeklyRhythmSlot | undefined) {
  return s ? s.kind === "quality" || s.kind === "long" || s.kind === "race" : false;
}

function hasAdjacentHard(date: string, slots: Map<string, WeeklyRhythmSlot>) {
  return adjacent(date).some((d) => isHardSlot(slots.get(d)));
}

function chooseLongDate(
  dates: string[],
  preferredLongRunDay: WeekdayAbbr | null | undefined,
  slots: Map<string, WeeklyRhythmSlot>,
): string | null {
  const nonAdjacentRace = dates.filter(
    (d) => !adjacent(d).some((x) => slots.get(x)?.kind === "race"),
  );
  const pool = nonAdjacentRace.length ? nonAdjacentRace : dates;
  const order = [
    preferredLongRunDay ?? null,
    "Sun",
    "Sat",
    "Fri",
    "Thu",
    "Wed",
    "Tue",
    "Mon",
  ].filter(Boolean) as WeekdayAbbr[];
  return chooseByWeekday(pool, order);
}

function chooseBackToBack(
  dates: string[],
  preferredLongRunDay: WeekdayAbbr | null | undefined,
  slots: Map<string, WeeklyRhythmSlot>,
): [string, string] | null {
  const set = new Set(dates);
  const pairs = dates
    .map((d): [string, string] | null => {
      const next = addDays(d, 1);
      return set.has(next) ? [d, next] : null;
    })
    .filter((p): p is [string, string] => Boolean(p))
    .filter((p) => !p.some((d) => adjacent(d).some((x) => slots.get(x)?.kind === "race")));
  if (!pairs.length) return null;
  const preferred = preferredLongRunDay
    ? pairs.find(([first]) => weekdayOf(first) === preferredLongRunDay) ??
      pairs.find(([, second]) => weekdayOf(second) === preferredLongRunDay)
    : null;
  if (preferred) return preferred;
  return (
    pairs.find(([first, second]) => weekdayOf(first) === "Sat" && weekdayOf(second) === "Sun") ??
    pairs[pairs.length - 1] ??
    null
  );
}

function chooseQualityDate(
  dates: string[],
  slots: Map<string, WeeklyRhythmSlot>,
): string | null {
  const open = dates.filter((d) => {
    const s = slots.get(d);
    return s?.kind === "easy";
  });
  const spaced = open.filter((d) => !hasAdjacentHard(d, slots));
  const pool = spaced.length ? spaced : open;
  return chooseByWeekday(pool, ["Tue", "Thu", "Wed", "Fri", "Mon", "Sat", "Sun"]);
}

function chooseAutomaticRestDate(
  dates: string[],
  slots: Map<string, WeeklyRhythmSlot>,
): string | null {
  const restable = dates.filter((d) => {
    const kind = slots.get(d)?.kind;
    return kind === "easy" || kind === "recovery";
  });
  const choose = (pool: string[], order: WeekdayAbbr[]) => chooseByWeekday(pool, order);

  const afterHard = restable.filter((d) => isHardSlot(slots.get(addDays(d, -1))));
  const afterLong = restable.filter((d) => {
    const prev = slots.get(addDays(d, -1));
    return prev?.kind === "long" || prev?.kind === "race";
  });
  return (
    choose(afterLong, ["Mon", "Sun", "Sat", "Fri", "Tue", "Thu", "Wed"]) ??
    choose(afterHard, ["Mon", "Fri", "Tue", "Thu", "Wed", "Sat", "Sun"]) ??
    choose(
      restable.filter((d) => isHardSlot(slots.get(addDays(d, 1)))),
      ["Mon", "Fri", "Tue", "Thu", "Wed", "Sat", "Sun"],
    ) ??
    choose(restable, ["Mon", "Fri", "Tue", "Thu", "Wed", "Sat", "Sun"])
  );
}

function weekKeys(dates: string[]) {
  return [...new Set(dates.map(mondayOf))].sort();
}

export function buildWeeklyRhythm(params: {
  startDate: string;
  days: number;
  availableDays: string[] | null | undefined;
  preferredLongRunDay?: WeekdayAbbr | null;
  picked: PickedWeekSessions;
  raceDates?: string[];
}): WeeklyRhythmSlot[] {
  const dates = daySpan(params.startDate, params.days);
  const available = new Set(selectedRunDaysOrAll(params.availableDays));
  const raceDates = new Set(params.raceDates ?? []);
  const slots = new Map<string, WeeklyRhythmSlot>();

  for (const date of dates) {
    if (raceDates.has(date)) {
      slots.set(date, slot(date, "race", "race", null, "race day"));
    } else if (!available.has(weekdayOf(date))) {
      slots.set(date, slot(date, "rest", "rest", null, "unavailable day"));
    } else {
      slots.set(date, slot(date, "easy", "easy", null, "aerobic support day"));
    }
  }

  for (const weekStart of weekKeys(dates)) {
    const weekDates = dates.filter((d) => mondayOf(d) === weekStart);
    const runnable = weekDates.filter((d) => slots.get(d)?.kind === "easy");
    const weekRaceCount = weekDates.filter((d) => slots.get(d)?.kind === "race").length;
    const isPartialWeek = weekDates.length < 7;
    const allowKeyEndurance = hasRoomForKeyEndurance(weekDates.length);

    let enduranceCount = 0;
    if (allowKeyEndurance && params.picked.endurance.includes("backToBack")) {
      const pair = chooseBackToBack(runnable, params.preferredLongRunDay, slots);
      if (pair) {
        for (const [i, date] of pair.entries()) {
          slots.set(
            date,
            slot(
              date,
              "long",
              "long",
              "backToBack",
              `ultra/trail endurance day ${i + 1}`,
            ),
          );
        }
        enduranceCount = 2;
      }
    }

    if (
      allowKeyEndurance &&
      enduranceCount === 0 &&
      params.picked.endurance.length > 0
    ) {
      const longSession = params.picked.endurance[0] === "mpLongRun" ? "mpLongRun" : "longRun";
      const date = chooseLongDate(runnable, params.preferredLongRunDay, slots);
      if (date) {
        slots.set(
          date,
          slot(date, "long", "long", longSession, "primary weekly endurance session"),
        );
        enduranceCount = 1;
      }
    }

    const openAfterEndurance = weekDates.filter((d) => slots.get(d)?.kind === "easy");
    const roomForQuality = isPartialWeek ? 0 : Math.max(0, openAfterEndurance.length);
    const quality = params.picked.quality
      .slice(Math.min(weekRaceCount, params.picked.quality.length))
      .slice(0, roomForQuality);
    for (const session of quality) {
      const date = chooseQualityDate(weekDates, slots);
      if (!date) continue;
      const workoutType = typeForSession(session);
      slots.set(
        date,
        slot(
          date,
          session === "strides" ? "easy" : "quality",
          workoutType,
          session,
          "book-specific key session with hard days spaced",
        ),
      );
    }
  }

  for (const s of [...slots.values()]) {
    if (s.kind !== "long") continue;
    const next = addDays(s.date, 1);
    const nextSlot = slots.get(next);
    if (nextSlot?.kind === "easy") {
      slots.set(
        next,
        slot(next, "recovery", "recovery", null, "recovery after long run"),
      );
    }
  }

  for (const weekStart of weekKeys(dates)) {
    const weekDates = dates.filter((d) => mondayOf(d) === weekStart);
    if (weekDates.length < 7) continue;
    if (weekDates.some((d) => slots.get(d)?.kind === "rest")) continue;
    const restDate = chooseAutomaticRestDate(weekDates, slots);
    if (!restDate) continue;
    slots.set(
      restDate,
      slot(
        restDate,
        "rest",
        "rest",
        null,
        "automatic no-running rest day",
      ),
    );
  }

  return dates.map((d) => slots.get(d) as WeeklyRhythmSlot);
}

export function renderWeeklyRhythm(slots: WeeklyRhythmSlot[]): string {
  const lines = slots.map((s) => {
    const backToBackDetail =
      s.session === "backToBack" && s.reason.endsWith("day 1")
        ? "long - back-to-back primary long run (main/longer day)"
        : s.session === "backToBack" && s.reason.endsWith("day 2")
          ? "long - back-to-back medium-long support run (shorter adjacent day)"
          : null;
    const detail =
      s.kind === "rest"
        ? "rest"
        : s.kind === "race"
          ? "race"
          : backToBackDetail ?? `${s.workoutType}${s.session ? ` - ${s.label}` : ""}`;
    return `- ${s.date} ${s.weekday}: ${detail} (${s.reason})`;
  });
  return [
    "Deterministic weekly rhythm - follow these dates and workout types exactly; scale distance/duration inside the macro targets:",
    ...lines,
    "Spacing rules: keep hard sessions non-consecutive, keep long runs on the assigned long-run day(s), use recovery/easy days around long runs and races, and keep rest dates as full no-running days.",
  ].join("\n");
}

function matchesSlot(w: GeneratedWorkout, s: WeeklyRhythmSlot) {
  const type = (w.workoutType ?? "").toLowerCase();
  if (s.kind === "long") return type === "long";
  if (s.kind === "quality") return type === s.workoutType || QUALITY_TYPES.has(type);
  if (s.kind === "race") return type === "race";
  return type === s.workoutType;
}

function prescriptionOf(w: GeneratedWorkout): Omit<GeneratedWorkout, "date"> {
  return {
    description: w.description,
    workoutType: w.workoutType,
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

function withPrescription(
  date: string,
  p: Omit<GeneratedWorkout, "date">,
): GeneratedWorkout {
  return { date, ...p };
}

function restRewrite(w: GeneratedWorkout, reason: string): GeneratedWorkout {
  return {
    ...w,
    description: `Rest day - ${reason}.`,
    workoutType: "rest",
    plannedDistanceKm: 0,
    plannedDurationMin: 0,
    targetPaceMinSPerKm: null,
    targetPaceMaxSPerKm: null,
    targetHrZone: null,
    targetElevationGainM: null,
    structure: [],
    coachRationale: reason,
  };
}

function easyRewrite(
  w: GeneratedWorkout,
  type: "easy" | "recovery",
  reason: string,
): GeneratedWorkout {
  const label = type === "recovery" ? "Recovery run" : "Easy run";
  return {
    ...w,
    description: `${label} - ${reason}.`,
    workoutType: type,
    targetPaceMinSPerKm: null,
    targetPaceMaxSPerKm: null,
    targetHrZone: 2,
    targetElevationGainM: null,
    structure: [],
    coachRationale: reason,
  };
}

export function enforceWeeklyRhythm(
  workouts: GeneratedWorkout[],
  slots: WeeklyRhythmSlot[],
): GeneratedWorkout[] {
  const slotByDate = new Map(slots.map((s) => [s.date, s]));
  const out = workouts.map((w) => ({ ...w }));
  const indexByDate = new Map(out.map((w, i) => [w.date, i]));

  for (const target of slots.filter((s) => s.kind === "long" || s.kind === "quality")) {
    const targetIdx = indexByDate.get(target.date);
    if (targetIdx == null || matchesSlot(out[targetIdx], target)) continue;

    const sourceIdx = out.findIndex((w) => {
      if (w.date === target.date || mondayOf(w.date) !== mondayOf(target.date)) {
        return false;
      }
      const sourceSlot = slotByDate.get(w.date);
      return sourceSlot?.kind !== target.kind && matchesSlot(w, target);
    });
    if (sourceIdx < 0) continue;

    const targetPrescription = prescriptionOf(out[targetIdx]);
    const sourcePrescription = prescriptionOf(out[sourceIdx]);
    out[targetIdx] = withPrescription(out[targetIdx].date, sourcePrescription);
    out[sourceIdx] = withPrescription(out[sourceIdx].date, targetPrescription);
  }

  return out.map((w) => {
    const expected = slotByDate.get(w.date);
    if (!expected || w.workoutType === "race") return w;
    const type = (w.workoutType ?? "").toLowerCase();
    if (expected.kind === "rest") {
      return type === "rest" ? w : restRewrite(w, expected.reason);
    }
    if (expected.kind === "long") {
      return type === "long"
        ? w
        : { ...w, workoutType: "long", coachRationale: expected.reason };
    }
    if (expected.kind === "quality") {
      return type === expected.workoutType
        ? w
        : { ...w, workoutType: expected.workoutType, coachRationale: expected.reason };
    }
    if (expected.kind === "easy" || expected.kind === "recovery") {
      if (HARD_TYPES.has(type)) {
        return easyRewrite(w, expected.workoutType as "easy" | "recovery", expected.reason);
      }
      if (type !== expected.workoutType && expected.kind === "recovery") {
        return { ...w, workoutType: "recovery", coachRationale: expected.reason };
      }
    }
    return w;
  });
}
