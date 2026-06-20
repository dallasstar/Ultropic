import { createHash } from "node:crypto";

import { createOpenAIClient } from "@/lib/openai/client";
import { requireOpenAIConfig, resolveVectorStore } from "@/lib/openai/config";
import type { Race, TrainingConfiguration } from "@/lib/dashboard/user-settings";
import { paceZones, formatPaceSecPerKm } from "@/lib/training-plans/generate-zones";
import {
  isVertGoal,
  methodologyFromTraining,
} from "@/lib/training-plans/methodology";
import {
  normalizeStructure,
  sanitizeWindowWorkouts,
} from "@/lib/training-plans/sanitize";
import type { GeneratedWorkout } from "@/lib/training-plans/store";
import {
  pickWeekSessions,
  renderWeekSessions,
} from "@/lib/training-plans/workout-library";
import {
  buildWeeklyRhythm,
  enforceWeeklyRhythm,
  renderWeeklyRhythm,
} from "@/lib/training-plans/weekly-rhythm";
import { racePrep } from "@/lib/training-plans/race-prep";
import { getActiveNoRunWindows } from "@/lib/dashboard/no-run-windows";
import { getAthleteMemory, getRecentDailyState } from "@/lib/coach/agent";
import { computeFuelingTarget } from "@/lib/training-plans/fueling-targets";
import { displayModeFor } from "@/lib/training-plans/display";
import {
  capLongRunDurationMin,
  MAX_LONG_RUN_DURATION_MIN,
} from "@/lib/training-plans/load-limits";
import { phaseAllowsMultipleQuality } from "@/lib/training-plans/phase-backbone";
import { effectiveRunDayCount } from "@/lib/training-plans/rest-day-policy";

export const WORKOUT_TYPES = [
  "easy",
  "recovery",
  "long",
  "tempo",
  "threshold",
  "intervals",
  "rest",
  "race",
] as const;

type RawSegment = {
  label: string;
  detail: string;
  duration_min: number;
  duration_sec: number | null;
  target_pace_min_per_km: string | null;
  target_pace_max_per_km: string | null;
  effort: string | null;
  rpe: string | null;
};

type RawWorkout = {
  date: string;
  type: string;
  description: string;
  planned_distance_km: number;
  planned_duration_min: number;
  target_pace_min_per_km: string | null;
  target_pace_max_per_km: string | null;
  target_hr_zone: number | null;
  target_elevation_gain_m: number | null;
  structure: RawSegment[];
  coach_rationale: string;
};

type RawPlanResponse = {
  workouts: RawWorkout[];
};

export type WindowMacroWeek = {
  startDate: string;
  targetKm: number | null;
  targetDurationMin: number | null;
  targetElevationGainM: number | null;
};

const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    workouts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          date: { type: "string" },
          type: { type: "string", enum: [...WORKOUT_TYPES] },
          description: { type: "string" },
          planned_distance_km: { type: "number" },
          planned_duration_min: { type: "number" },
          target_pace_min_per_km: { type: ["string", "null"] },
          target_pace_max_per_km: { type: ["string", "null"] },
          target_hr_zone: { type: ["integer", "null"] },
          target_elevation_gain_m: { type: ["integer", "null"] },
          structure: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                label: { type: "string" },
                detail: { type: "string" },
                duration_min: { type: "number" },
                duration_sec: { type: ["integer", "null"] },
                target_pace_min_per_km: { type: ["string", "null"] },
                target_pace_max_per_km: { type: ["string", "null"] },
                effort: { type: ["string", "null"] },
                rpe: { type: ["string", "null"] },
              },
              required: [
                "label",
                "detail",
                "duration_min",
                "duration_sec",
                "target_pace_min_per_km",
                "target_pace_max_per_km",
                "effort",
                "rpe",
              ],
            },
          },
          coach_rationale: { type: "string" },
        },
        required: [
          "date",
          "type",
          "description",
          "planned_distance_km",
          "planned_duration_min",
          "target_pace_min_per_km",
          "target_pace_max_per_km",
          "target_hr_zone",
          "target_elevation_gain_m",
          "structure",
          "coach_rationale",
        ],
      },
    },
  },
  required: ["workouts"],
};

function addDays(date: Date, days: number) {
  const copy = new Date(date);
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function toDateString(date: Date) {
  return date.toISOString().slice(0, 10);
}

function hashUserId(userId: string) {
  return createHash("sha256").update(userId).digest("hex");
}

function formatRaceTime(totalMinutes: number | null) {
  if (totalMinutes === null) {
    return "unspecified";
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}:${minutes.toString().padStart(2, "0")}`;
}

function paceToSeconds(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const match = value.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  if (!match) {
    return null;
  }
  return Number.parseInt(match[1], 10) * 60 + Number.parseInt(match[2], 10);
}

function parseTrainingPlanResponse(
  text: string,
  startDate: string,
  days: number,
): { workouts: GeneratedWorkout[] } {
  const parsed = JSON.parse(text) as RawPlanResponse;
  if (!Array.isArray(parsed.workouts) || parsed.workouts.length !== days) {
    throw new Error("OpenAI returned an invalid training plan.");
  }

  const firstDate = new Date(`${startDate}T00:00:00.000Z`);
  const workouts: GeneratedWorkout[] = [];

  for (const [index, raw] of parsed.workouts.entries()) {
    const expectedDate = toDateString(addDays(firstDate, index));
    if (
      raw.date !== expectedDate ||
      typeof raw.description !== "string" ||
      raw.description.trim().length < 10
    ) {
      throw new Error("OpenAI returned an invalid training plan.");
    }

    workouts.push({
      date: expectedDate,
      description: raw.description.trim(),
      workoutType: raw.type,
      plannedDistanceKm:
        typeof raw.planned_distance_km === "number" &&
        Number.isFinite(raw.planned_distance_km)
          ? raw.planned_distance_km
          : null,
      plannedDurationMin:
        typeof raw.planned_duration_min === "number" &&
        Number.isFinite(raw.planned_duration_min)
          ? Math.round(raw.planned_duration_min)
          : null,
      targetPaceMinSPerKm: paceToSeconds(raw.target_pace_min_per_km),
      targetPaceMaxSPerKm: paceToSeconds(raw.target_pace_max_per_km),
      targetHrZone:
        typeof raw.target_hr_zone === "number" ? raw.target_hr_zone : null,
      targetElevationGainM:
        typeof raw.target_elevation_gain_m === "number" &&
        Number.isFinite(raw.target_elevation_gain_m)
          ? Math.round(raw.target_elevation_gain_m)
          : null,
      structure: Array.isArray(raw.structure)
        ? raw.structure.map((segment) => ({
            label: String(segment.label),
            detail: String(segment.detail),
            durationMin: Number.isFinite(segment.duration_min)
              ? segment.duration_min
              : 0,
            durationSec:
              typeof segment.duration_sec === "number" &&
              Number.isFinite(segment.duration_sec) &&
              segment.duration_sec > 0
                ? Math.round(segment.duration_sec)
                : null,
            targetPaceMinSPerKm: paceToSeconds(segment.target_pace_min_per_km),
            targetPaceMaxSPerKm: paceToSeconds(segment.target_pace_max_per_km),
            effort:
              typeof segment.effort === "string" && segment.effort.trim()
                ? segment.effort.trim()
                : null,
            rpe:
              typeof segment.rpe === "string" && segment.rpe.trim()
                ? segment.rpe.trim()
                : null,
          }))
        : [],
      coachRationale:
        typeof raw.coach_rationale === "string"
          ? raw.coach_rationale.trim()
          : null,
    });
  }

  return { workouts };
}

// Survey weekday labels (Mon..Sun) indexed by JS getUTCDay() (0=Sun..6=Sat).
const WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_FULL = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

function weekdayIndex(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay();
}

/**
 * Hard guarantee: a day the athlete marked unavailable is ALWAYS a full rest
 * day. The prompt asks the LLM to respect availability, but we also rewrite any
 * non-rest workout that lands on an unavailable weekday so a stray prescription
 * can never slip through. No-op when availability is unset (legacy users).
 */
export function enforceAvailability(
  workouts: GeneratedWorkout[],
  availableDays: string[] | null | undefined,
): GeneratedWorkout[] {
  if (!availableDays || availableDays.length === 0) return workouts;
  const available = new Set(availableDays);
  return workouts.map((w) => {
    const idx = weekdayIndex(w.date);
    if (available.has(WEEKDAY_ABBR[idx])) return w;
    if (w.workoutType === "rest") return w;
    return {
      date: w.date,
      description: `Rest day — you've marked ${WEEKDAY_FULL[idx]} as unavailable to run.`,
      workoutType: "rest",
      plannedDistanceKm: 0,
      plannedDurationMin: null,
      targetPaceMinSPerKm: null,
      targetPaceMaxSPerKm: null,
      targetHrZone: null,
      targetElevationGainM: null,
      structure: [],
      coachRationale:
        "You marked this weekday as unavailable, so it's kept as a rest day.",
    };
  });
}

function restDay(date: string, description: string, rationale: string): GeneratedWorkout {
  return {
    date,
    description,
    workoutType: "rest",
    plannedDistanceKm: 0,
    plannedDurationMin: null,
    targetPaceMinSPerKm: null,
    targetPaceMaxSPerKm: null,
    targetHrZone: null,
    targetElevationGainM: null,
    structure: [],
    coachRationale: rationale,
  };
}

/**
 * Hard guarantee: any day inside an active no-run window (travel / illness /
 * injury pause) is forced to rest, so a (re)detail can never regenerate a run
 * onto a paused day. Mirrors enforceAvailability. Window bounds are INCLUSIVE.
 * Race injection runs AFTER this, so a deliberately-kept race still wins.
 */
export async function enforceNoRunWindows(
  workouts: GeneratedWorkout[],
  userId: string,
  today: string,
): Promise<GeneratedWorkout[]> {
  const windows = await getActiveNoRunWindows(userId, today);
  if (windows.length === 0) return workouts;
  // Direct containment per workout (bounds INCLUSIVE) — no date-set expansion,
  // so a far-future window end_date can't blow up into a huge/looping set.
  return workouts.map((w) => {
    if (w.workoutType === "rest") return w;
    const win = windows.find(
      (x) => w.date >= x.startDate && w.date <= x.endDate,
    );
    if (!win) return w;
    return restDay(
      w.date,
      `Rest — you're in a no-run window${win.reason ? ` (${win.reason})` : ""}.`,
      "No-run window — kept as rest.",
    );
  });
}

function raceDistanceKmOf(t: TrainingConfiguration): number | null {
  if (t.targetDistance == null || t.targetDistance <= 0) return null;
  return t.targetDistanceUnit === "mi" ? t.targetDistance * 1.609344 : t.targetDistance;
}

function raceElevationMOf(t: TrainingConfiguration): number | null {
  if (t.targetElevationGain == null || t.targetElevationGain <= 0) return null;
  return Math.round(
    t.targetElevationUnit === "ft" ? t.targetElevationGain * 0.3048 : t.targetElevationGain,
  );
}

function fmtHM(min: number): string {
  return `${Math.floor(min / 60)}:${(min % 60).toString().padStart(2, "0")}`;
}

const PRIORITY_RANK: Record<"A" | "B" | "C", number> = { A: 3, B: 2, C: 1 };
const QUALITY_TYPES = new Set(["tempo", "threshold", "intervals"]);

// Build the race-day workout for one race, framed by priority. A = goal race; B =
// a sharpener (race it, but ease only 1–2 days and recover quickly); C = a hard
// training effort / fun run (train through).
function buildRaceWorkout(params: {
  date: string;
  distKm: number | null;
  elevM: number | null;
  timeMin: number | null;
  surface: string | null;
  priority: "A" | "B" | "C";
}): GeneratedWorkout {
  const { date, distKm, elevM, timeMin, surface, priority } = params;
  const terrain = surface?.replaceAll("_", " ") ?? null;

  let paceMin: number | null = null;
  let paceMax: number | null = null;
  if (timeMin != null && timeMin > 0 && distKm != null && distKm > 0) {
    const goal = Math.round((timeMin * 60) / distKm);
    paceMin = goal - 5;
    paceMax = goal + 5;
  }

  const distLabel = distKm != null ? `${Math.round(distKm * 10) / 10} km` : "your race";
  const timeClause = timeMin != null && timeMin > 0 ? ` Target: ${fmtHM(timeMin)}.` : "";
  const elevClause = elevM != null ? `, ↑${elevM} m` : "";
  const terrainClause = terrain ? ` on ${terrain}` : "";
  const spec = `${distLabel}${terrainClause}${elevClause}`;

  const description =
    priority === "A"
      ? `RACE DAY — ${spec}.${timeClause} Execute your plan: controlled start, settle into goal effort, finish strong.`
      : priority === "B"
        ? `B RACE — ${spec}.${timeClause} Race it well, but it's a sharpener, not your goal: ease the day or two before, recover quickly, and get back to training.`
        : `C RACE — ${spec}.${timeClause} Treat it as a hard training effort / fun run — no taper and no real recovery needed; train through it.`;
  const coachRationale =
    priority === "A"
      ? "Your goal race — everything has pointed here."
      : priority === "B"
        ? "A B-priority race — a sharpening effort inside your build."
        : "A C-priority race — folded in as a hard session / fun run.";

  const structure =
    timeMin != null && timeMin > 0
      ? [
          {
            label: "Race",
            detail: `${distLabel}${terrainClause} at goal effort`,
            durationMin: timeMin,
            durationSec: null,
            targetPaceMinSPerKm: paceMin,
            targetPaceMaxSPerKm: paceMax,
          },
        ]
      : [];

  return {
    date,
    description,
    workoutType: "race",
    plannedDistanceKm: distKm != null ? Math.round(distKm * 10) / 10 : null,
    plannedDurationMin: timeMin ?? null,
    targetPaceMinSPerKm: paceMin,
    targetPaceMaxSPerKm: paceMax,
    targetHrZone: null,
    targetElevationGainM: elevM,
    structure,
    coachRationale,
  };
}

function shiftDate(date: string, days: number) {
  return toDateString(addDays(new Date(`${date}T00:00:00.000Z`), days));
}

function mondayOf(date: string) {
  const d = new Date(`${date}T00:00:00.000Z`);
  return shiftDate(date, -((d.getUTCDay() + 6) % 7));
}

function isQualityWorkout(w: GeneratedWorkout) {
  return QUALITY_TYPES.has((w.workoutType ?? "").toLowerCase());
}

function isScalableRun(w: GeneratedWorkout) {
  return (
    w.workoutType !== "rest" &&
    w.workoutType !== "race" &&
    (w.plannedDurationMin ?? 0) > 0
  );
}

function round1(value: number) {
  return Math.round(value * 10) / 10;
}

function minWorkoutDuration(type: string | null | undefined) {
  switch (type) {
    case "long":
      return 45;
    case "intervals":
    case "tempo":
    case "threshold":
      return 35;
    case "easy":
    case "recovery":
      return 20;
    default:
      return 15;
  }
}

function durationWeight(type: string | null | undefined) {
  switch (type) {
    case "long":
      return 5;
    case "easy":
    case "recovery":
      return 3;
    case "tempo":
    case "threshold":
    case "intervals":
      return 1;
    default:
      return 2;
  }
}

function segmentIsEasy(s: GeneratedWorkout["structure"][number]) {
  return /\b(easy|warm|cool|recover|recovery|jog|conversation)\b/i.test(
    `${s.label} ${s.detail} ${s.effort ?? ""}`,
  );
}

function segmentFloor(s: GeneratedWorkout["structure"][number]) {
  const text = `${s.label} ${s.detail}`.toLowerCase();
  if (/\brecover|recovery|jog\b/.test(text)) return 1;
  if (/\bwarm|cool\b/.test(text)) return 5;
  return 5;
}

function allocateMinuteDeltas(
  workouts: GeneratedWorkout[],
  totalDeltaMin: number,
) {
  const deltas = new Map<number, number>();
  if (totalDeltaMin === 0) return deltas;

  let remaining = Math.abs(totalDeltaMin);
  const direction = totalDeltaMin > 0 ? 1 : -1;
  while (remaining > 0) {
    const candidates = workouts
      .map((w, index) => {
        const current = w.plannedDurationMin ?? 0;
        const assigned = Math.abs(deltas.get(index) ?? 0);
        const capacity =
          direction > 0
            ? w.workoutType === "long"
              ? Math.max(0, MAX_LONG_RUN_DURATION_MIN - current - assigned)
              : Number.POSITIVE_INFINITY
            : Math.max(0, current - minWorkoutDuration(w.workoutType) - assigned);
        return {
          index,
          capacity,
          score: durationWeight(w.workoutType) / (1 + assigned),
        };
      })
      .filter((c) => c.capacity > 0)
      .sort((a, b) => b.score - a.score);
    if (candidates.length === 0) break;
    const chosen = candidates[0];
    deltas.set(chosen.index, (deltas.get(chosen.index) ?? 0) + direction);
    remaining -= 1;
  }
  return deltas;
}

function adjustStructureDuration(
  structure: GeneratedWorkout["structure"],
  deltaMin: number,
) {
  if (deltaMin === 0 || structure.length === 0) return structure;
  const next = structure.map((s) => ({ ...s }));
  let remaining = Math.abs(deltaMin);
  const direction = deltaMin > 0 ? 1 : -1;
  while (remaining > 0) {
    const candidates = next
      .map((s, index) => {
        const adjustable = s.durationSec == null && s.durationMin > 0;
        if (!adjustable) return null;
        const easy = segmentIsEasy(s);
        const capacity =
          direction > 0
            ? Number.POSITIVE_INFINITY
            : Math.max(0, s.durationMin - segmentFloor(s));
        return {
          index,
          capacity,
          score: (easy ? 3 : 1) / (1 + Math.abs((s.durationMin ?? 0) - (structure[index]?.durationMin ?? 0))),
          easy,
        };
      })
      .filter((c): c is NonNullable<typeof c> => c != null && c.capacity > 0)
      .sort((a, b) => {
        if (a.easy !== b.easy) return a.easy ? -1 : 1;
        return b.score - a.score;
      });
    if (candidates.length === 0) break;
    const chosen = candidates[0];
    next[chosen.index].durationMin += direction;
    remaining -= 1;
  }
  return next;
}

function applyWorkoutDurationDelta(w: GeneratedWorkout, deltaMin: number) {
  if (deltaMin === 0) return w;
  const current = w.plannedDurationMin ?? 0;
  const nextMin =
    w.workoutType === "long"
      ? (capLongRunDurationMin(Math.max(0, current + deltaMin)) ?? 0)
      : Math.max(0, current + deltaMin);
  return {
    ...w,
    plannedDurationMin: nextMin,
    structure: adjustStructureDuration(w.structure, nextMin - current),
  };
}

function capLongRunWorkoutDurations(workouts: GeneratedWorkout[]) {
  return workouts.map((w) => {
    if (w.workoutType !== "long") return w;
    const capped = capLongRunDurationMin(w.plannedDurationMin);
    if (capped == null || capped === w.plannedDurationMin) return w;
    return applyWorkoutDurationDelta(w, capped - (w.plannedDurationMin ?? 0));
  });
}

function reconcileWeekDuration(
  workouts: GeneratedWorkout[],
  targetDurationMin: number | null,
) {
  const cappedWorkouts = capLongRunWorkoutDurations(workouts);
  if (targetDurationMin == null || targetDurationMin <= 0) return cappedWorkouts;
  const fixed = cappedWorkouts
    .filter((w) => w.workoutType === "race")
    .reduce((sum, w) => sum + (w.plannedDurationMin ?? 0), 0);
  const candidates = cappedWorkouts.filter(isScalableRun);
  if (candidates.length === 0) return cappedWorkouts;
  const candidateTotal = candidates.reduce(
    (sum, w) => sum + (w.plannedDurationMin ?? 0),
    0,
  );
  const desiredCandidateTotal = Math.max(0, targetDurationMin - fixed);
  const delta = Math.round(desiredCandidateTotal - candidateTotal);
  if (Math.abs(delta) <= 10) return cappedWorkouts;
  const deltas = allocateMinuteDeltas(candidates, delta);
  if (deltas.size === 0) return cappedWorkouts;
  let candidateIndex = -1;
  return cappedWorkouts.map((w) => {
    if (!isScalableRun(w)) return w;
    candidateIndex += 1;
    return applyWorkoutDurationDelta(w, deltas.get(candidateIndex) ?? 0);
  });
}

function reconcileWeekDistance(
  workouts: GeneratedWorkout[],
  targetKm: number | null,
) {
  if (targetKm == null || targetKm <= 0) return workouts;
  const fixed = workouts
    .filter((w) => w.workoutType === "race")
    .reduce((sum, w) => sum + (w.plannedDistanceKm ?? 0), 0);
  const candidates = workouts.filter(isScalableRun);
  if (candidates.length === 0) return workouts;
  const currentCandidateKm = candidates.reduce(
    (sum, w) => sum + (w.plannedDistanceKm ?? 0),
    0,
  );
  const desiredCandidateKm = Math.max(0, targetKm - fixed);
  if (currentCandidateKm <= 0 || Math.abs(desiredCandidateKm - currentCandidateKm) <= 0.5) {
    return workouts;
  }
  const factor = desiredCandidateKm / currentCandidateKm;
  let candidateIndex = -1;
  let runningSum = 0;
  const lastCandidate = candidates.length - 1;
  return workouts.map((w) => {
    if (!isScalableRun(w)) return w;
    candidateIndex += 1;
    const nextKm =
      candidateIndex === lastCandidate
        ? Math.max(0, round1(desiredCandidateKm - runningSum))
        : Math.max(0, round1((w.plannedDistanceKm ?? 0) * factor));
    runningSum += nextKm;
    return { ...w, plannedDistanceKm: nextKm };
  });
}

function elevationWeight(w: GeneratedWorkout) {
  const text = `${w.workoutType ?? ""} ${w.description}`.toLowerCase();
  const hasClimbCue = /\b(hill|climb|uphill|stairs|incline|vert|hilly)\b/.test(text);
  if (w.workoutType === "long") return hasClimbCue ? 8 : 6;
  if (hasClimbCue) return 4;
  if (["tempo", "threshold", "intervals"].includes(w.workoutType ?? "")) return 2;
  if (["easy", "recovery"].includes(w.workoutType ?? "")) return 1;
  return 1;
}

function climbDescription(w: GeneratedWorkout, gainM: number | null) {
  if (gainM == null || gainM <= 0) return w.description;
  if (/\b(hill|climb|uphill|stairs|incline|vert|hilly|ascent)\b/i.test(w.description)) {
    return w.description;
  }
  const cue =
    w.workoutType === "long"
      ? "Use hilly terrain, stairs, or treadmill incline as needed for the climb target."
      : "Use runnable hills, stairs, or incline as needed for the climb target.";
  return `${w.description} ${cue}`;
}

function clearWeekElevation(workouts: GeneratedWorkout[]) {
  return workouts.map((w) =>
    w.workoutType === "race" || w.targetElevationGainM == null
      ? w
      : { ...w, targetElevationGainM: null },
  );
}

function reconcileWeekElevation(
  workouts: GeneratedWorkout[],
  targetElevationGainM: number | null,
) {
  if (targetElevationGainM == null) {
    return clearWeekElevation(workouts);
  }
  if (targetElevationGainM <= 0) return clearWeekElevation(workouts);

  const fixed = workouts
    .filter((w) => w.workoutType === "race")
    .reduce((sum, w) => sum + (w.targetElevationGainM ?? 0), 0);
  const candidates = workouts.filter(isScalableRun);
  if (candidates.length === 0) return workouts;
  const desiredCandidateGain = Math.max(0, targetElevationGainM - fixed);
  const currentCandidateGain = candidates.reduce(
    (sum, w) => sum + (w.targetElevationGainM ?? 0),
    0,
  );
  if (
    currentCandidateGain > 0 &&
    Math.abs(currentCandidateGain - desiredCandidateGain) <= 25
  ) {
    return workouts;
  }

  const weights = candidates.map(elevationWeight);
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  if (totalWeight <= 0) return workouts;
  let candidateIndex = -1;
  let runningSum = 0;
  const lastCandidate = candidates.length - 1;
  return workouts.map((w) => {
    if (!isScalableRun(w)) return w;
    candidateIndex += 1;
    const nextGain =
      candidateIndex === lastCandidate
        ? Math.max(0, desiredCandidateGain - runningSum)
        : Math.max(0, Math.round((desiredCandidateGain * weights[candidateIndex]) / totalWeight));
    runningSum += nextGain;
    return {
      ...w,
      targetElevationGainM: nextGain > 0 ? nextGain : null,
      description: climbDescription(w, nextGain),
    };
  });
}

export function reconcileTimeFirstWindowToMacro(
  workouts: GeneratedWorkout[],
  macroWeeks: WindowMacroWeek[],
) {
  if (macroWeeks.length === 0) return workouts;
  let next = workouts;
  for (const week of macroWeeks) {
    const weekEnd = shiftDate(week.startDate, 6);
    const inWeek = next.filter((w) => w.date >= week.startDate && w.date <= weekEnd);
    if (inWeek.length === 0) continue;
    const reconciledDuration = reconcileWeekDuration(
      inWeek,
      week.targetDurationMin,
    );
    const reconciled = reconcileWeekDistance(
      reconciledDuration,
      week.targetKm,
    );
    const reconciledElevation = reconcileWeekElevation(
      reconciled,
      week.targetElevationGainM,
    );
    const byDate = new Map(reconciledElevation.map((w) => [w.date, w]));
    next = next.map((w) => byDate.get(w.date) ?? w);
  }
  return next;
}

function easeAroundRace(
  w: GeneratedWorkout,
  reason: string,
  distanceMult = 0.75,
): GeneratedWorkout {
  if (w.workoutType === "rest" || w.workoutType === "race") return w;
  const km = w.plannedDistanceKm != null ? Math.round(w.plannedDistanceKm * distanceMult * 10) / 10 : null;
  const dur = w.plannedDurationMin != null ? Math.round(w.plannedDurationMin * distanceMult) : null;
  return {
    ...w,
    description: km != null
      ? `Easy ${km}km — ${reason}`
      : `Easy run — ${reason}`,
    workoutType: "easy",
    plannedDistanceKm: km,
    plannedDurationMin: dur,
    targetPaceMinSPerKm: null,
    targetPaceMaxSPerKm: null,
    targetHrZone: 2,
    targetElevationGainM: null,
    structure: [],
    coachRationale: reason,
  };
}

/**
 * B/C races are plan levers without becoming anchors. The race itself replaces
 * that week's hard session. B races also get light pre/post easing; C races do
 * not taper.
 */
export function applyRaceCalendarLevers(
  workouts: GeneratedWorkout[],
  races: Race[],
): GeneratedWorkout[] {
  let out = workouts;
  const inWindow = (date: string) => out.some((w) => w.date === date);
  const tuneUps = races
    .filter((r) => r.status === "planned" && r.priority !== "A" && inWindow(r.raceDate))
    .sort((a, b) => a.raceDate.localeCompare(b.raceDate));

  for (const race of tuneUps) {
    const prep = racePrep(race.priority);
    const weekStart = mondayOf(race.raceDate);
    const weekEnd = shiftDate(weekStart, 6);
    const quality = out.find(
      (w) =>
        w.date >= weekStart &&
        w.date <= weekEnd &&
        w.date !== race.raceDate &&
        isQualityWorkout(w),
    );
    if (quality) {
      out = out.map((w) =>
        w.date === quality.date
          ? easeAroundRace(
              w,
              `${race.priority}-priority race replaces this week's quality session.`,
              0.7,
            )
          : w,
      );
    }

    if (race.priority !== "B") continue;
    const easeDates = [
      ...Array.from({ length: prep.taperLeadDays }, (_, i) =>
        shiftDate(race.raceDate, -(i + 1)),
      ),
      ...Array.from({ length: prep.recoveryCostDays }, (_, i) =>
        shiftDate(race.raceDate, i + 1),
      ),
    ];
    out = out.map((w) =>
      easeDates.includes(w.date)
        ? easeAroundRace(w, "light day around a B-priority race.", 0.65)
        : w,
    );
  }

  return out;
}

/**
 * Put the athlete's goal (A) race on the calendar as a real prescribed workout
 * on race day. Deterministic from the config's race params; overrides the LLM
 * and beats availability (you race even on a normally-unavailable day). Kept as
 * a fallback for an anchor not represented in the races calendar.
 */
export function injectRaceDay(
  workouts: GeneratedWorkout[],
  training: TrainingConfiguration,
): GeneratedWorkout[] {
  const raceDate = training.raceDate;
  if (!raceDate) return workouts;
  if (!workouts.some((w) => w.date === raceDate)) return workouts;
  const race = buildRaceWorkout({
    date: raceDate,
    distKm: raceDistanceKmOf(training),
    elevM: raceElevationMOf(training),
    timeMin: training.targetRaceTimeMinutes,
    surface: training.targetSurface,
    priority: "A",
  });
  return workouts.map((w) => (w.date === raceDate ? race : w));
}

/**
 * Put EVERY in-window planned race (A/B/C) from the calendar on its day as a real
 * "race" workout, built from that race's OWN parameters and framed by priority.
 * Runs after availability so a race on a normally-rest day still appears; when
 * two races share a day the higher priority wins. B/C tune-up load adjustments
 * are applied separately by applyRaceCalendarLevers.
 */
export function injectRaceFromCalendar(
  workouts: GeneratedWorkout[],
  races: Race[],
): GeneratedWorkout[] {
  if (!races.length) return workouts;
  const byDate = new Map<string, Race>();
  for (const r of races) {
    if (r.status !== "planned") continue;
    if (!workouts.some((w) => w.date === r.raceDate)) continue;
    const existing = byDate.get(r.raceDate);
    if (!existing || PRIORITY_RANK[r.priority] > PRIORITY_RANK[existing.priority]) {
      byDate.set(r.raceDate, r);
    }
  }
  if (!byDate.size) return workouts;
  return workouts.map((w) => {
    const r = byDate.get(w.date);
    if (!r) return w;
    const distKm =
      r.distance != null && r.distance > 0
        ? r.distanceUnit === "mi"
          ? r.distance * 1.609344
          : r.distance
        : null;
    const elevM =
      r.elevationGain != null && r.elevationGain > 0
        ? Math.round(r.elevationUnit === "ft" ? r.elevationGain * 0.3048 : r.elevationGain)
        : null;
    return buildRaceWorkout({
      date: w.date,
      distKm,
      elevM,
      timeMin: r.targetTimeMinutes,
      surface: r.targetSurface,
      priority: r.priority,
    });
  });
}

export async function generateWindowWorkouts(values: {
  userId: string;
  training: TrainingConfiguration;
  startDate: string;
  days: number;
  macroContext?: string | null;
  historySummary?: string | null;
  countryCode?: "SG" | "OTHER" | null;
  phaseHint?: string | null;
  phaseStrategyMode?: string | null;
  races?: Race[];
  // Phase 7: race countdown + this week's macro targets (for course simulation
  // framing + the long-run vert floor). Computed by the caller (detailWindow).
  weeksToRace?: number | null;
  macroWeek?: {
    targetElevationGainM: number | null;
    targetKm: number | null;
    longRunKm: number | null;
    targetDurationMin: number | null;
    longRunDurationMin: number | null;
    phase: string | null;
    trainingPhaseKey?: string | null;
    trainingPhaseTitle?: string | null;
    trainingPhaseGoal?: string | null;
  } | null;
  macroWeeks?: WindowMacroWeek[];
}) {
  const config = requireOpenAIConfig();
  const { training, startDate, days } = values;
  // Scope retrieval to the goal's methodology store(s) (distance × surface).
  const methodology = methodologyFromTraining(training);
  const displayMode = displayModeFor(training);
  const timeFirst = displayMode === "time_vert_first";
  const isSingaporeRunner = values.countryCode !== "OTHER";
  // Resolve terrain ONCE, in code (the single source of truth) — threaded into
  // the session prescriptions, the elevation instruction, and the post-LLM
  // sanitizer so the LLM is never asked to decide "is this goal hilly?".
  const isVert = isVertGoal(training);
  const storeIds = resolveVectorStore(config, methodology.vectorStoreKeys);
  if (!storeIds.length) {
    throw new Error("No book vector store is configured.");
  }

  // Concrete training paces derived from the race target (or reconciled Zone-2
  // pace), so quality sessions get real targets instead of guessed ones.
  const raceKm =
    training.raceDate && training.targetDistance != null
      ? training.targetDistanceUnit === "mi"
        ? training.targetDistance * 1.609344
        : training.targetDistance
      : null;
  const zones = paceZones({
    raceTimeMinutes: training.raceDate ? training.targetRaceTimeMinutes : null,
    raceDistanceKm: raceKm,
    zone2SecPerKm: training.reportedZone2PaceSPerKm,
  });
  const paceLine = zones
    ? `Target paces (min/km) — easy ${formatPaceSecPerKm(zones.easySecPerKm)}, lactate-threshold/tempo ${formatPaceSecPerKm(zones.thresholdSecPerKm)}, VO2max ${formatPaceSecPerKm(zones.vo2SecPerKm)}, marathon-pace ${formatPaceSecPerKm(zones.marathonSecPerKm)}. Prescribe the matching session types at these paces (tight ranges around them).${zones.confidence === "low" ? " These are estimated from the athlete's easy pace — treat as approximate and lean on effort/HR for the hardest reps." : ""}`
    : null;

  // The methodology-correct key sessions for this block. Code owns the weekly
  // rhythm (long-run day, hard-day spacing); the model fills watch-ready details
  // inside the deterministic macro targets.
  const phase = values.phaseHint ?? "build";
  const endDate = toDateString(
    addDays(new Date(`${startDate}T00:00:00.000Z`), days - 1),
  );
  const effectiveAvailableDays = effectiveRunDayCount(training.availableDays);
  const pickedSessions = pickWeekSessions({
    methodology,
    phase,
    trainingPhaseKey: values.macroWeek?.trainingPhaseKey ?? null,
    availableDays: effectiveAvailableDays,
    isInTaper: phase === "taper",
    allowMultipleQuality: phaseAllowsMultipleQuality({
      trainingPhaseKey: values.macroWeek?.trainingPhaseKey ?? null,
      strategyMode: values.phaseStrategyMode ?? null,
      raceAmbition: training.raceAmbition,
      availableDays: effectiveAvailableDays,
    }),
  });
  const sessionsBlock = renderWeekSessions(
    pickedSessions,
    phase,
    zones,
    isVert,
  );
  const raceDates = [
    ...(values.races ?? [])
      .filter(
        (r) =>
          r.status === "planned" &&
          r.raceDate >= startDate &&
          r.raceDate <= endDate,
      )
      .map((r) => r.raceDate),
    ...(training.raceDate &&
    training.raceDate >= startDate &&
    training.raceDate <= endDate
      ? [training.raceDate]
      : []),
  ];
  const rhythm = buildWeeklyRhythm({
    startDate,
    days,
    availableDays: training.availableDays,
    preferredLongRunDay: training.preferredLongRunDay,
    picked: pickedSessions,
    raceDates,
  });
  const rhythmBlock = renderWeeklyRhythm(rhythm);
  const openai = createOpenAIClient();

  const availabilityBlock =
    training.availableDays && training.availableDays.length > 0
      ? training.availableDays.length >= 7
        ? `Days the athlete says they can run: ${training.availableDays.join(", ")}. Ultropic still schedules one full no-running rest day in every full week; follow the deterministic weekly rhythm exactly.`
        : `Days the athlete can run: ${training.availableDays.join(", ")}. EVERY other day of the week MUST be a full rest day (type "rest", no running or supplemental sessions). The coach may still prescribe extra rest when appropriate.`
      : "No unavailable weekdays were specified. Ultropic still schedules one full no-running rest day in every full week; follow the deterministic weekly rhythm exactly.";

  const raceBlock = training.raceDate
    ? [
        "Athlete target race:",
        `- Race date: ${training.raceDate}`,
        `- Distance: ${training.targetDistance ?? "unspecified"} ${training.targetDistanceUnit ?? ""}`,
        `- Elevation gain: ${training.targetElevationGain ?? "unspecified"} ${training.targetElevationUnit ?? ""}`,
        `- Target race time: ${formatRaceTime(training.targetRaceTimeMinutes)}`,
        `- Terrain: ${training.targetSurface?.replaceAll("_", " ") ?? "unspecified"}`,
        `- Goals: ${training.goalsDescription ?? "unspecified"}`,
      ].join("\n")
    : "No specific race set yet — build sensible aerobic base training.";

  // Race day is injected deterministically (injectRaceDay); tell the model so the
  // surrounding days sharpen into it rather than stacking another hard session.
  const raceDayNote =
    training.raceDate &&
    training.raceDate >= startDate &&
    training.raceDate <= endDate
      ? `${training.raceDate} is RACE DAY and is prescribed separately as the race itself — build the days around it as a final sharpening taper into it with easy recovery after; do NOT schedule a hard workout the day before.`
      : null;

  // No-race goal: honour a macro "time trial / test" focus as an optional effort.
  const timeTrialNote = training.raceDate
    ? null
    : `If this window's weekly focus calls for an optional time trial or test of the athlete's target distance, prescribe it as a quality effort at goal race pace with a thorough warm-up and cool-down (it is optional — frame it that way).`;

  // In-window B/C races are prescribed separately on their day; tell the model so
  // it eases around them and doesn't stack another hard session that week.
  const bcRaces = (values.races ?? []).filter(
    (r) =>
      r.status === "planned" &&
      r.priority !== "A" &&
      r.raceDate >= startDate &&
      r.raceDate <= endDate,
  );
  const bcRaceNote = bcRaces.length
    ? bcRaces
        .map(
          (r) =>
            `${r.raceDate} is a ${r.priority}-priority race${r.distance != null ? ` (${r.distance}${r.distanceUnit ?? "km"})` : ""}, prescribed separately. ${r.priority === "B" ? "Ease the 1–2 days before it and keep the rest of that week's running easy — it replaces that week's hard session; no extra quality session." : "Treat it as that week's hard effort / fun run — keep the surrounding days easy; no taper needed."}`,
        )
        .join(" ")
    : null;

  // Terrain instruction resolved in code: a flat goal gets ONE hard suppression
  // line (no buried "for flat goals, null" carve-out the model must self-apply,
  // and no fabricated climbing example to anchor on); a vert goal gets the
  // climbing-distribution guidance. The sanitizer enforces this regardless.
  const windowElevationLine = isVert
    ? `If the week has an elevation-gain (climbing) target, the daily workouts MUST add up to it. The LONG RUN is the primary vehicle for vertical and carries the majority — roughly two-thirds — of the week's climbing (specific endurance on terrain); uphill/hill sessions supply the rest. Hill repeats alone do NOT substitute for climbing on the long run. Set target_elevation_gain_m on the long run and the hill/vert session(s) so the week's total is met, and state the terrain in the description (e.g. 'hilly — steady effort on the ups'). ${isSingaporeRunner ? "In flat Singapore, reach the vert with hill repeats, stairs, or treadmill incline, and put the long run on the hilliest terrain available." : "If local terrain is flat, reach the vert with hill repeats, stairs, or treadmill incline, and put the long run on the hilliest terrain available."}`
    : "This is a FLAT-ROAD goal. Set target_elevation_gain_m to null on EVERY workout. Use no hill, climbing, elevation, uphill, vertical, or 'hilly terrain' language anywhere — prescribe the long run and all sessions on flat-to-rolling, race-representative terrain.";
  const windowElevationField = isVert
    ? "target_elevation_gain_m (metres of climbing on hilly long runs / hill sessions, else null)"
    : "target_elevation_gain_m (always null — this is a flat goal)";

  // EFFORT is the primary intensity language (decision: follow the books). On
  // trail/hilly goals (Koop) effort IS the target — pace is meaningless on
  // climbs. On road goals, easy/long work is still effort-led, but the quality
  // zones (threshold/VO2/marathon-pace) ALSO get a precise pace (Pfitzinger).
  const effortAnchored = isVert || methodology.surfaceMode !== "road";
  const windowEffortLine = effortAnchored
    ? "EFFORT is the primary prescription, pace only a loose reference (paces are meaningless on climbs and technical ground). For EVERY segment fill `effort` (a plain descriptor — \"easy / conversation\", \"steady\", \"comfortably hard\", \"hard\") and `rpe` (a 0–10 band, e.g. \"2-3\" easy, \"4-5\" steady, \"6-7\" threshold, \"8-9\" hard), and state the effort + a concrete anchor in the description: easy = hold a full conversation; steady = speak in 6–7-word sentences; threshold = comfortably hard, about a 1-hour race effort; hard/VO2 = a 3–5-minute race effort. Give a pace only where the ground is runnable/flat, and only as a reference."
    : "Lead with EFFORT, with pace as the precise reference for quality work. For EVERY segment fill `effort` (\"easy / conversation\", \"steady\", \"comfortably hard\", \"hard\") and `rpe` (0–10 band: \"2-3\" easy, \"4-5\" steady, \"5-6\" marathon, \"6-7\" threshold, \"8-9\" hard), with a concrete anchor (easy = hold a full conversation; threshold = comfortably hard, ~1-hour race effort; VO2 = a 3–5-minute race effort). Easy / recovery / warm-up / cool-down / long runs are prescribed by EFFORT (the pace is just a not-faster-than cap). For the quality work — threshold, VO2max, marathon-pace — give BOTH the effort/RPE AND a precise pace target.";
  const windowVolumeLine = timeFirst
    ? "TIME-FIRST trail/ultra plan: if weekly duration targets are provided, make planned_duration_min add up to them and make the long run match the long-run duration target. planned_distance_km is an estimate for routes/watch context and must stay inside the provided km envelope; do not make the runner chase it."
    : "If this window's weekly plan targets are provided, make the daily workouts add up to each week's volume, long run, and focus.";
  const phaseStrategyLine = values.macroWeek?.trainingPhaseTitle
    ? `Current training phase: ${values.macroWeek.trainingPhaseTitle}. Purpose: ${values.macroWeek.trainingPhaseGoal ?? "support the current block"}. Keep this week's workouts inside that phase emphasis; do not add extra quality outside the deterministic rhythm.`
    : null;

  // FLEXIBLE MODE = the off-ramp (the runner downshifted because life got busy).
  // Everything stays easy, every session is optional + swappable, and the only
  // goal is to keep ticking over at the maintenance floor — zero pressure.
  const isFlexible = training.planMode === "flexible";
  const floor = training.minRunsPerWeek ?? 4;
  const windowFlexLine = isFlexible
    ? `FLEXIBLE MODE — the runner is in a low-pressure maintenance phase because life is busy. Keep EVERY session easy-to-steady (RPE 2–5); NO hard quality work, intervals, or peaks. In each running day's description make clear it is OPTIONAL and swappable to any day — e.g. "Optional — slot this in whenever suits, skip guilt-free if life gets in the way." The only goal is to keep ticking over with at least ${floor} runs across the week. Tone: warm, encouraging, zero pressure — this mode exists so training survives a hard stretch instead of stopping.`
    : null;

  // Phase 7 — course simulation: FRAME the macro's already-computed weekly vert
  // as a fraction of the race (the ramp OWNS the budget; the LLM only relates it).
  const weeksToRace = values.weeksToRace ?? null;
  const raceVertM = raceElevationMOf(training);
  const weekVertM = values.macroWeek?.targetElevationGainM ?? null;
  const courseSimLine =
    isVert &&
    weeksToRace != null &&
    weeksToRace <= 6 &&
    weekVertM != null &&
    weekVertM > 0 &&
    raceVertM != null &&
    raceVertM > 0 &&
    raceKm != null
      ? `Race-specific now — about ${weeksToRace} week${weeksToRace === 1 ? "" : "s"} out. The race climbs ~${raceVertM} m over ${Math.round(raceKm)} km (~${(raceVertM / raceKm).toFixed(0)} m/km on ${training.targetSurface?.replaceAll("_", " ") ?? "its terrain"}). This week targets ${Math.round(weekVertM)} m of climbing — about ${Math.round((weekVertM / raceVertM) * 100)}% of the race total. Frame the LONG RUN as a course rehearsal carrying roughly two-thirds of that on the hilliest terrain available, and say so concretely (e.g. "about a third of race-day climbing"). Match the race's climb-rate and surface; ${isSingaporeRunner ? "in flat Singapore reach it with repeats on one hill, stairs, or treadmill incline." : "if local terrain is flat, reach it with repeats on one hill, stairs, or treadmill incline."} Run the climbs by EFFORT, and note real local terrain will differ from the race. Do NOT change the numeric climbing targets you were given — only relate them to the race.`
      : null;

  // Phase 7 — in-run fuelling as gut training (in-run carbs/hour ONLY; the
  // dietitian boundary is enforced here + in the coach chat instructions).
  const fuelingProse = (await getRecentDailyState(values.userId, 10))
    .map((s) => (s.fueling == null ? "" : String(s.fueling)))
    .filter(Boolean);
  const gutMemory = (await getAthleteMemory(values.userId)).find(
    (m) => m.key === "gut_tolerance_carbs_per_hour",
  );
  const gutToleranceCarbs = gutMemory ? Number.parseInt(gutMemory.value, 10) : NaN;
  const fuelingTarget = isFlexible
    ? null
    : computeFuelingTarget({
        raceDistanceKm: raceKm,
        targetRaceTimeMinutes: training.targetRaceTimeMinutes,
        weeksToRace,
        methodologyIsUltra: methodology.surfaceMode !== "road",
        recentFuelingProse: fuelingProse,
        gutToleranceMemoryCarbsPerHour: Number.isFinite(gutToleranceCarbs)
          ? gutToleranceCarbs
          : null,
      });
  const fuelingActive =
    fuelingTarget != null && raceKm != null && raceKm >= 25;
  const windowFuelingLine =
    fuelingActive && fuelingTarget
      ? `In-run fuelling (gut training): on long or back-to-back runs of 90 min or more, prescribe ${fuelingTarget.carbsPerHourMin}–${fuelingTarget.carbsPerHourMax} g of carbohydrate per hour, starting ~${fuelingTarget.activateAfterMin} min in. ${fuelingTarget.note} Frame it as race-day practice using gels, sports drink, or real food generically. Do NOT specify brands, meal plans, pre-race meals, supplements, or any medical/GI nutrition — that is a dietitian's job.`
      : null;

  const response = await openai.responses.create({
    model: config.models.window,
    instructions: [
      "You are Ultropic, a direct, practical running coach.",
      "Generate the requested window of daily running workouts using the file_search tool for coaching context.",
      "Use the retrieved material as private guidance only. Do not mention sources, documents, vector stores, citations, retrieval, or file search.",
      "Sound like a coach talking to the runner, not an encyclopedia or search engine.",
      windowFlexLine,
      windowVolumeLine,
      phaseStrategyLine,
      windowElevationLine,
      "If recent training history is provided, calibrate volume, pace, and intensity to it. Respect a safe weekly progression and do not prescribe more than the athlete's recent training supports.",
      "Follow the deterministic weekly rhythm exactly: dates assigned rest stay rest, dates assigned long stay long, and quality sessions stay on their assigned dates. Do not move key sessions to different days.",
      "Create one calendar item for each date in the requested range. Calendar items must be running workouts, rest days, or races only.",
      "Keep descriptions concise but specific enough to execute. Prefer running-specific prescriptions, effort cues, terrain notes, and recovery instructions.",
      courseSimLine,
      `For every workout also fill the structured fields: type, planned_distance_km, planned_duration_min, per-segment effort + rpe, target pace (where useful), target HR zone, ${windowElevationField}, a segment breakdown, and a one-sentence coach_rationale.`,
      windowEffortLine,
      windowFuelingLine,
      "Prescribe intensity by EFFORT and duration by TIME. planned_duration_min and each segment's duration (duration_min or duration_sec) are the primary prescription; planned_distance_km is an informational estimate. Never make the runner chase a number on easy days.",
      "Break every running workout into a precise segment-by-segment structure (warm-up, work reps, recoveries, cool-down). Each segment MUST carry a duration and an effort + rpe. Where a pace target helps (runnable/flat ground, road quality work), express it as a TIGHT band with a 'no faster than' fast cap: put the FASTER bound (smaller m:ss) in target_pace_min_per_km and the slower bound in target_pace_max_per_km — e.g. min \"4:25\" max \"4:30\" — never a wide symmetric range the runner reads as 'aim for the middle' (that causes over-pacing). For easy/recovery/warm-up/cool-down segments the cap is the point: keep them genuinely easy.",
      "Durations: set duration_sec (integer seconds) whenever seconds matter — strides, short reps, and the recoveries between them (a 20-second stride is duration_sec 20, a 60-second jog is duration_sec 60); use duration_min for longer steps and set duration_sec to null there. Each segment needs at least one of the two.",
      "CRITICAL — expand every repeated set into ONE segment PER rep AND one segment per recovery; never collapse reps into a single block. For example '5x20s strides with 60s jog recovery' MUST become ten segments: Stride/20s, Easy jog/60s, repeated five times. Every repetition MUST be byte-identical: use the SAME label word for every rep ('Rep', NOT 'Rep 1'/'Rep 2'; 'Recovery', NOT 'Recovery 1'/'Recovery 2'), and the SAME duration and the SAME paces on every rep and on every recovery — so they form one clean repeat on the watch.",
      isSingaporeRunner
        ? "Hill repeat work intervals must be 8 minutes or shorter — Singapore's longest continuous climb (the paved Bukit Timah summit road, ~1.2 km) takes about that long. For more hill volume prescribe more reps, never longer ones."
        : "Hill repeat work intervals must be 8 minutes or shorter so they stay controlled repeats rather than long climbs. For more hill volume prescribe more reps, never longer ones.",
      "Express all paces as min/km strings like \"6:15\" (M:SS). For rest days use type \"rest\", planned_distance_km 0, planned_duration_min 0, null workout paces, null HR zone, null elevation, and an empty structure.",
      "target_hr_zone is 1-5. Do not include markdown citations or footnotes.",
    ]
      .filter(Boolean)
      .join("\n"),
    input: [
      {
        role: "user",
        content: [
          `Create daily workouts from ${startDate} through ${endDate} (${days} days).`,
          `Methodology: this is a ${methodology.label}. ${methodology.emphasis} Shape the key sessions accordingly.`,
          paceLine ?? "",
          sessionsBlock,
          rhythmBlock,
          "",
          availabilityBlock ?? "",
          raceDayNote ?? "",
          bcRaceNote ?? "",
          timeTrialNote ?? "",
          raceBlock,
          fuelingActive && fuelingTarget
            ? `\nFuelling target this block: ${fuelingTarget.carbsPerHourMin}–${fuelingTarget.carbsPerHourMax} g carbs/h on long runs (gut training toward race day).`
            : "",
          values.macroContext
            ? `\nThis window's weekly plan (from the overall periodization):\n${values.macroContext}`
            : "",
          values.historySummary
            ? `\nRecent training history (from Intervals.icu):\n${values.historySummary}`
            : "",
          "",
          `Return exactly ${days} workouts, one per date, in JSON matching the schema.`,
        ].join("\n"),
      },
    ],
    tools: [
      {
        type: "file_search",
        vector_store_ids: storeIds,
        max_num_results: 8,
      },
    ],
    tool_choice: { type: "file_search" },
    text: {
      format: {
        type: "json_schema",
        name: "training_window",
        strict: true,
        schema: PLAN_SCHEMA,
      },
    },
    max_output_tokens: 8000,
    store: true,
    safety_identifier: hashUserId(values.userId),
  });

  const parsed = parseTrainingPlanResponse(response.output_text, startDate, days);
  // Normalize structured reps so numbered labels / a drifting recovery duration
  // can't stop a set from folding into a clean "N×" repeat on the card + watch.
  const normalized = parsed.workouts.map((w) => ({
    ...w,
    structure: normalizeStructure(w.structure),
  }));
  const rhythmAligned = enforceWeeklyRhythm(normalized, rhythm);
  // Availability first (force rest on off-days), then no-run windows (force rest
  // on travel/illness/injury-pause days), then races on top — a race wins even
  // on a normally-unavailable / paused day.
  const available = enforceAvailability(rhythmAligned, training.availableDays);
  const withNoRun = await enforceNoRunWindows(available, values.userId, startDate);
  const calendarRaces = values.races ?? [];
  let withRaces = applyRaceCalendarLevers(
    injectRaceFromCalendar(withNoRun, calendarRaces),
    calendarRaces,
  );
  // Fallback: an anchor race not yet represented in the calendar (legacy).
  if (
    training.raceDate &&
    !calendarRaces.some((r) => r.raceDate === training.raceDate && r.status === "planned")
  ) {
    withRaces = injectRaceDay(withRaces, training);
  }
  // Terrain guardrail: a flat goal can't keep any fabricated climbing the model
  // slipped in. Runs after race injection so a genuinely hilly B/C race (exempt
  // by type) keeps its real elevation.
  const sanitized = sanitizeWindowWorkouts(withRaces, {
    isVert,
    weeksToRace,
    raceGainPerKm: raceVertM != null && raceKm ? raceVertM / raceKm : null,
    macroWeekVertM: weekVertM,
  });
  const reconciled = timeFirst
    ? reconcileTimeFirstWindowToMacro(sanitized, values.macroWeeks ?? [])
    : sanitized;
  return {
    responseId: response.id,
    vectorStoreId: storeIds[0] ?? null,
    workouts: reconciled,
  };
}
