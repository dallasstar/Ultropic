import { pool } from "@/lib/db";
import {
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { stripCitations } from "@/lib/coach/strip-citations";
import { buildRunDetail, type RunDetailView } from "@/lib/runs/detail";
import { groupFragments, toStartMs } from "@/lib/runs/sessions";
import { routesForWorkout } from "@/lib/routes/for-workout";
import type { RouteSuggestion } from "@/lib/routes/recommend";
import { todayInTimeZone } from "@/lib/time";
import {
  displayModeFor,
  formatDurationShort,
  type PlanDisplayMode,
} from "@/lib/training-plans/display";
import { getPlanWeeks, type PlanWeek } from "@/lib/training-plans/macro-store";
import { isVertGoal } from "@/lib/training-plans/methodology";
import {
  getLatestTrainingPlanByUserId,
  type StoredTrainingPlanWorkout,
  type TrainingPlanStatus,
  type WorkoutStatus,
} from "@/lib/training-plans/store";
import { RUNNING_TYPES } from "@/lib/training-plans/workout-types";
import {
  assessHeat,
  getDailyHeat,
  resolveLocation,
  type DayHeat,
  type HeatInfo,
} from "@/lib/weather/open-meteo";

export type Intensity =
  | "easy"
  | "tempo"
  | "long"
  | "rest"
  | "race"
  | "strength"
  | "body_maintenance"
  | "other";

export type CompletedStats = {
  distanceKm: number | null;
  durationMin: number | null;
  avgHr: number | null;
  pace: string | null;
};

export type WorkoutView = {
  id: string;
  date: string;
  weekday: string;
  dayNum: number;
  isToday: boolean;
  isPast: boolean;
  type: string | null;
  typeLabel: string;
  intensity: Intensity;
  description: string;
  distanceKm: number | null;
  durationMin: number | null;
  paceRange: string | null;
  hrZone: number | null;
  targetElevationGainM: number | null;
  structure: {
    label: string;
    detail: string;
    durationMin: number;
    durationSec?: number | null;
  }[];
  coachRationale: string | null;
  status: WorkoutStatus;
  heatNote: string | null;
  heatLevel: "moderate" | "high" | null;
  heatShort: string | null;
  heatPaceAdjustSecPerKm: number | null;
  coachFeedback: string | null;
  completed: CompletedStats | null;
  completedActivityId: string | null;
};

export type RaceInfo = {
  label: string | null;
  raceDate: string | null;
  weeksToRace: number | null;
  progressPct: number;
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
  const d = parseUTC(date);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = Mon
  return addDays(date, -dow);
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function weekdayLabel(date: string) {
  const dow = (parseUTC(date).getUTCDay() + 6) % 7;
  return WEEKDAYS[dow];
}

function formatPaceValue(secondsPerKm: number) {
  const m = Math.floor(secondsPerKm / 60);
  const s = Math.round(secondsPerKm % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function paceRange(min: number | null, max: number | null) {
  if (min && max && min !== max) {
    // Always display faster→slower (smaller s/km first), regardless of which
    // field holds which bound — a pace range reads "6:10–6:20/km", never reversed.
    return `${formatPaceValue(Math.min(min, max))}–${formatPaceValue(Math.max(min, max))}/km`;
  }
  const single = min ?? max;
  return single ? `${formatPaceValue(single)}/km` : null;
}

function intensityOf(type: string | null): Intensity {
  if (!type) return "other";
  if (type === "rest") return "rest";
  if (type === "race") return "race";
  if (type === "long") return "long";
  if (type === "tempo" || type === "threshold" || type === "intervals") {
    return "tempo";
  }
  if (type === "easy" || type === "recovery") return "easy";
  if (type === "strength") return "strength";
  if (type === "mobility") return "body_maintenance";
  return "other";
}

const TYPE_LABELS: Record<string, string> = {
  mobility: "Body maintenance",
  cross: "Cross-train",
  strength: "Strength",
};

function typeLabel(type: string | null) {
  if (!type) return "Session";
  return TYPE_LABELS[type] ?? type.charAt(0).toUpperCase() + type.slice(1);
}

async function fetchActivityStats(ids: string[]) {
  const map = new Map<string, CompletedStats>();
  if (ids.length === 0) {
    return map;
  }
  const result = await pool.query<{
    id: string;
    distance_m: string | null;
    moving_time_s: number | null;
    average_heartrate: number | null;
    average_pace_s_per_km: string | null;
  }>(
    `SELECT id, distance_m, moving_time_s, average_heartrate, average_pace_s_per_km
     FROM intervals_activities WHERE id = ANY($1)`,
    [ids],
  );
  for (const row of result.rows) {
    const distanceKm =
      row.distance_m === null ? null : Number(row.distance_m) / 1000;
    const pace =
      row.average_pace_s_per_km === null
        ? null
        : `${formatPaceValue(Number(row.average_pace_s_per_km))}/km`;
    map.set(row.id, {
      distanceKm,
      durationMin:
        row.moving_time_s === null ? null : Math.round(row.moving_time_s / 60),
      avgHr: row.average_heartrate,
      pace,
    });
  }
  return map;
}

async function loadUserHeat(userId: string): Promise<Map<string, DayHeat>> {
  const profile = await getUserProfileByUserId(userId);
  if (profile?.countryCode !== "SG") {
    return new Map();
  }
  // Prefer the OneMap-geocoded home base (building-precise; Open-Meteo's
  // geocoder can't resolve SG postal codes and used to fall back to the
  // island centre). resolveLocation remains the fallback for older profiles.
  const loc =
    profile?.latitude != null && profile?.longitude != null
      ? { lat: profile.latitude, lon: profile.longitude, label: "your area" }
      : await resolveLocation(profile?.postalCode ?? null);
  return getDailyHeat(loc);
}

function heatFor(
  heatMap: Map<string, DayHeat>,
  date: string,
  type: string | null,
): HeatInfo | null {
  return assessHeat(heatMap.get(date), type ? RUNNING_TYPES.has(type) : false);
}

function buildWorkoutView(
  workout: StoredTrainingPlanWorkout,
  today: string,
  completed: Map<string, CompletedStats>,
  heat: HeatInfo | null,
): WorkoutView {
  return {
    id: workout.id,
    date: workout.date,
    weekday: weekdayLabel(workout.date),
    dayNum: parseUTC(workout.date).getUTCDate(),
    isToday: workout.date === today,
    isPast: workout.date < today,
    type: workout.workoutType,
    typeLabel: typeLabel(workout.workoutType),
    intensity: intensityOf(workout.workoutType),
    description: workout.description,
    distanceKm: workout.plannedDistanceKm,
    durationMin: workout.plannedDurationMin,
    paceRange: paceRange(workout.targetPaceMinSPerKm, workout.targetPaceMaxSPerKm),
    hrZone: workout.targetHrZone,
    targetElevationGainM: workout.targetElevationGainM,
    structure: workout.structure,
    coachRationale: workout.coachRationale
      ? stripCitations(workout.coachRationale)
      : null,
    status: workout.status,
    // Live forecast only — a factual temperature when it's genuinely warm, no
    // canned "run before the heat" note.
    heatNote: heat?.note ?? null,
    heatLevel: heat && heat.level !== "none" ? heat.level : null,
    heatShort: heat?.short ?? null,
    heatPaceAdjustSecPerKm: heat?.paceAdjustSecPerKm ?? null,
    coachFeedback: workout.coachFeedback
      ? stripCitations(workout.coachFeedback)
      : null,
    completed: workout.completedActivityId
      ? (completed.get(workout.completedActivityId) ?? null)
      : null,
    completedActivityId: workout.completedActivityId ?? null,
  };
}

/**
 * Whole weeks from `today` to the race (0 on/after race day, null if no race).
 * The single source of this computation — imported by the plan generator + the
 * deload offer so their race-countdown gating never drifts from this UI value.
 */
export function weeksToRace(
  raceDate: string | null | undefined,
  today: string,
): number | null {
  if (!raceDate) return null;
  const days = Math.round(
    (parseUTC(raceDate).getTime() - parseUTC(today).getTime()) / 86_400_000,
  );
  return Math.max(0, Math.ceil(days / 7));
}

async function buildRaceInfo(userId: string, today: string): Promise<RaceInfo> {
  const config = await getTrainingConfigurationByUserId(userId);
  if (!config?.raceDate) {
    return { label: null, raceDate: null, weeksToRace: null, progressPct: 0 };
  }
  const weeks = weeksToRace(config.raceDate, today) ?? 0;
  const label =
    config.targetDistance != null
      ? `${config.targetDistance} ${config.targetDistanceUnit ?? "km"} race`
      : "Goal race";
  // Visual progress assuming a nominal 16-week block; label carries the truth.
  const progressPct = Math.min(
    100,
    Math.max(6, Math.round((1 - Math.min(weeks, 16) / 16) * 100)),
  );
  return { label, raceDate: config.raceDate, weeksToRace: weeks, progressPct };
}

export async function getRaceInfo(userId: string) {
  const today = todayInTimeZone(await getUserTimezone(userId));
  return buildRaceInfo(userId, today);
}

export type MacroSummary = {
  weekNumber: number | null;
  totalWeeks: number;
  phase: string | null;
  targetKm: number | null;
  longRunKm: number | null;
  targetDurationMin: number | null;
  longRunDurationMin: number | null;
  targetElevationGainM: number | null;
  trainingPhaseKey: string | null;
  trainingPhaseTitle: string | null;
  trainingPhaseGoal: string | null;
  trainingPhaseWeek: number | null;
  trainingPhaseWeeks: number | null;
};

function buildMacroSummary(weeks: PlanWeek[], today: string): MacroSummary | null {
  if (weeks.length === 0) {
    return null;
  }
  const current = weeks.find(
    (w) => today >= w.startDate && today <= addDays(w.startDate, 6),
  );
  const phase = current?.phase || null;
  return {
    weekNumber: current?.weekNumber ?? null,
    totalWeeks: weeks.length,
    phase: phase ? phase.charAt(0).toUpperCase() + phase.slice(1) : null,
    targetKm: current?.targetKm ?? null,
    longRunKm: current?.longRunKm ?? null,
    targetDurationMin: current?.targetDurationMin ?? null,
    longRunDurationMin: current?.longRunDurationMin ?? null,
    targetElevationGainM: current?.targetElevationGainM ?? null,
    trainingPhaseKey: current?.trainingPhaseKey ?? null,
    trainingPhaseTitle: current?.trainingPhaseTitle ?? null,
    trainingPhaseGoal: current?.trainingPhaseGoal ?? null,
    trainingPhaseWeek: current?.trainingPhaseWeek ?? null,
    trainingPhaseWeeks: current?.trainingPhaseWeeks ?? null,
  };
}

export type TodayView = {
  planStatus: TrainingPlanStatus | null;
  todayDate: string | null;
  today: WorkoutView | null;
  upcoming: WorkoutView[];
  displayMode: PlanDisplayMode;
  macro: MacroSummary | null;
  structuredStartDate: string | null;
  todayRunDetail: RunDetailView | null;
  todayRoutes: RouteSuggestion[];
  todayWorkoutId: string | null;
  homePostal: string | null;
};

export async function getTodayView(userId: string): Promise<TodayView> {
  const plan = await getLatestTrainingPlanByUserId(userId);
  if (!plan) {
    return {
      planStatus: null,
      todayDate: null,
      today: null,
      upcoming: [],
      displayMode: "distance_first",
      macro: null,
      structuredStartDate: null,
      todayRunDetail: null,
      todayRoutes: [],
      todayWorkoutId: null,
      homePostal: null,
    };
  }
  const ids = plan.workouts
    .map((w) => w.completedActivityId)
    .filter((id): id is string => Boolean(id));
  const [completed, heatMap, weeks, tz, profile, training] = await Promise.all([
    fetchActivityStats(ids),
    loadUserHeat(userId),
    getPlanWeeks(userId),
    getUserTimezone(userId),
    getUserProfileByUserId(userId),
    getTrainingConfigurationByUserId(userId),
  ]);
  const today = todayInTimeZone(tz);
  const views = plan.workouts.map((w) =>
    buildWorkoutView(w, today, completed, heatFor(heatMap, w.date, w.workoutType)),
  );

  const todayView = views.find((v) => v.isToday) ?? null;
  const todayRunDetail =
    todayView?.status === "completed" && todayView.completedActivityId
      ? await buildRunDetail(userId, todayView.completedActivityId, {
          fetchIfMissing: true,
        })
      : null;

  // Where to run it — only while the session is still ahead of the athlete.
  const todayWorkout =
    todayView && todayView.status !== "completed"
      ? plan.workouts.find((w) => w.id === todayView.id)
      : null;
  const todayRoutes = todayWorkout
    ? await routesForWorkout(userId, todayWorkout)
    : [];

  return {
    planStatus: plan.plan.status,
    todayDate: today,
    today: todayView,
    upcoming: views.filter((v) => v.date > today).slice(0, 6),
    displayMode: displayModeFor(training, plan.plan),
    macro: buildMacroSummary(weeks, today),
    structuredStartDate: plan.plan.structuredStartDate,
    todayRunDetail,
    todayRoutes,
    todayWorkoutId: todayWorkout?.id ?? null,
    homePostal: profile?.countryCode === "SG" ? profile.postalCode : null,
  };
}

export type WeekStat = { key: string; value: string; sub: string };

export type WeekSlot = {
  date: string;
  weekday: string;
  dayNum: number;
  isToday: boolean;
  isPast: boolean;
  workout: WorkoutView | null;
  runCount: number;
};

export type RunListItem = {
  activityId: string;
  date: string;
  weekday: string;
  label: string;
  distanceKm: number | null;
  durationMin: number | null;
  pace: string | null;
  matched: boolean;
  /** Fragments in this session (>1 = an accidental stop/restart, merged). */
  parts: number;
};

export type WeekView = {
  planStatus: TrainingPlanStatus | null;
  today: string;
  weekOffset: number;
  rangeLabel: string;
  slots: WeekSlot[];
  hasMissed: boolean;
  coachInsight: { tone: "teal" | "amber"; text: string } | null;
  stats: WeekStat[];
  displayMode: PlanDisplayMode;
  macro: MacroSummary | null;
  weekMacro: MacroSummary | null;
  structuredStartDate: string | null;
  runs: RunListItem[];
};

type WeekRunRow = {
  id: string;
  start_date: string | Date;
  start_time: Date | string | null;
  elapsed_time_s: number | null;
  moving_time_s: number | null;
  type: string | null;
  name: string | null;
  distance_m: string | null;
};

// One list item per SESSION, not per activity: an accidental stop/restart is
// folded into a single merged run (summed distance, recomputed pace), so a split
// doesn't masquerade as a self-directed extra. A genuine double stays two items.
async function fetchWeekRuns(
  userId: string,
  weekStart: string,
  weekEnd: string,
  matchedIds: Set<string>,
): Promise<RunListItem[]> {
  const result = await pool.query<WeekRunRow>(
    `SELECT id, start_date, start_time, elapsed_time_s, moving_time_s,
            type, name, distance_m
     FROM intervals_activities
     WHERE user_id = $1
       AND start_date >= $2 AND start_date <= $3
       AND (type IS NULL OR type ILIKE '%run%')`,
    [userId, weekStart, weekEnd],
  );

  const ymd = (v: string | Date) =>
    v instanceof Date ? v.toISOString().slice(0, 10) : v;
  const byDate = new Map<string, WeekRunRow[]>();
  for (const r of result.rows) {
    const date = ymd(r.start_date);
    const list = byDate.get(date);
    if (list) list.push(r);
    else byDate.set(date, [r]);
  }

  const items: RunListItem[] = [];
  for (const [date, rows] of byDate) {
    const sessions = groupFragments(
      rows,
      (r) => toStartMs(r.start_time),
      (r) => r.elapsed_time_s ?? r.moving_time_s,
    );
    for (const session of sessions) {
      const primary = [...session].sort(
        (a, b) =>
          (Number(b.distance_m) || 0) - (Number(a.distance_m) || 0) ||
          (b.moving_time_s ?? 0) - (a.moving_time_s ?? 0),
      )[0];
      let distM = 0;
      let movingS = 0;
      let hasDist = false;
      let hasMoving = false;
      for (const r of session) {
        const d = r.distance_m === null ? null : Number(r.distance_m);
        if (d !== null && Number.isFinite(d)) {
          distM += d;
          hasDist = true;
        }
        if (r.moving_time_s !== null) {
          movingS += r.moving_time_s;
          hasMoving = true;
        }
      }
      const paceSecPerKm =
        hasDist && distM > 0 && hasMoving ? movingS / (distM / 1000) : null;
      items.push({
        activityId: primary.id,
        date,
        weekday: weekdayLabel(date),
        label: primary.name?.trim() || typeLabel(primary.type) || "Run",
        distanceKm: hasDist ? distM / 1000 : null,
        durationMin: hasMoving ? Math.round(movingS / 60) : null,
        pace: paceSecPerKm === null ? null : `${formatPaceValue(paceSecPerKm)}/km`,
        matched: session.some((r) => matchedIds.has(r.id)),
        parts: session.length,
      });
    }
  }

  items.sort(
    (a, b) =>
      (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) ||
      (b.distanceKm ?? 0) - (a.distanceKm ?? 0),
  );
  return items;
}

function formatRange(start: string, end: string) {
  const fmt = (d: string) =>
    new Intl.DateTimeFormat("en", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(parseUTC(d));
  return `${fmt(start)} – ${fmt(end)}`;
}

export async function getWeekView(
  userId: string,
  weekOffset = 0,
): Promise<WeekView> {
  const [plan, tz] = await Promise.all([
    getLatestTrainingPlanByUserId(userId),
    getUserTimezone(userId),
  ]);
  const today = todayInTimeZone(tz);
  const weekStart = addDays(mondayOf(today), weekOffset * 7);
  const weekEnd = addDays(weekStart, 6);

  const countRunsByDate = (rs: RunListItem[]) => {
    const m = new Map<string, number>();
    for (const r of rs) m.set(r.date, (m.get(r.date) ?? 0) + 1);
    return m;
  };

  const buildSlots = (
    completed: Map<string, CompletedStats>,
    byDate: Map<string, StoredTrainingPlanWorkout>,
    heatMap: Map<string, DayHeat>,
    runCountByDate: Map<string, number>,
  ): WeekSlot[] =>
    Array.from({ length: 7 }, (_, i) => {
      const date = addDays(weekStart, i);
      const workout = byDate.get(date);
      return {
        date,
        weekday: weekdayLabel(date),
        dayNum: parseUTC(date).getUTCDate(),
        isToday: date === today,
        isPast: date < today,
        runCount: runCountByDate.get(date) ?? 0,
        workout: workout
          ? buildWorkoutView(
              workout,
              today,
              completed,
              heatFor(heatMap, date, workout.workoutType),
            )
          : null,
      };
    });

  if (!plan) {
    const runs = await fetchWeekRuns(userId, weekStart, weekEnd, new Set());
    return {
      planStatus: null,
      today,
      weekOffset,
      rangeLabel: formatRange(weekStart, weekEnd),
      slots: buildSlots(new Map(), new Map(), new Map(), countRunsByDate(runs)),
      hasMissed: false,
      coachInsight: null,
      stats: [],
      displayMode: "distance_first",
      macro: null,
      weekMacro: null,
      structuredStartDate: null,
      runs,
    };
  }

  const ids = plan.workouts
    .map((w) => w.completedActivityId)
    .filter((id): id is string => Boolean(id));
  const [completed, heatMap, weeks, training] = await Promise.all([
    fetchActivityStats(ids),
    loadUserHeat(userId),
    getPlanWeeks(userId),
    getTrainingConfigurationByUserId(userId),
  ]);
  const byDate = new Map(plan.workouts.map((w) => [w.date, w]));

  const matchedIds = new Set(
    plan.workouts
      .map((w) => w.completedActivityId)
      .filter((id): id is string => Boolean(id)),
  );
  const runs = await fetchWeekRuns(userId, weekStart, weekEnd, matchedIds);
  const slots = buildSlots(completed, byDate, heatMap, countRunsByDate(runs));
  const displayMode = displayModeFor(training, plan.plan);
  const weekMacro = buildMacroSummary(weeks, weekStart);

  const plannedKm = slots.reduce(
    (sum, s) => sum + (s.workout?.distanceKm ?? 0),
    0,
  );
  const plannedMin = slots.reduce(
    (sum, s) => sum + (s.workout?.durationMin ?? 0),
    0,
  );
  // Completed volume counts every run that week — including the second leg of a
  // double and self-directed runs — not just the one matched to each plan day.
  const completedKm = runs.reduce((sum, r) => sum + (r.distanceKm ?? 0), 0);
  const completedMin = runs.reduce((sum, r) => sum + (r.durationMin ?? 0), 0);
  const hasMissed = slots.some((s) => s.workout?.status === "missed");

  // Average HR across the last 7 days of real activities (user-local days).
  const hrResult = await pool.query<{ avg: string | null }>(
    `SELECT AVG(average_heartrate)::numeric(10,1) AS avg
     FROM intervals_activities
     WHERE user_id = $1 AND average_heartrate IS NOT NULL
       AND start_date >= $2::date`,
    [userId, addDays(today, -7)],
  );
  const avgHr = hrResult.rows[0]?.avg ? Math.round(Number(hrResult.rows[0].avg)) : null;

  // Weekly climbing: the macro target for the VIEWED week (vert/trail goals
  // only) + the ascent actually logged this week, so the runner can track it.
  // Read-path guard on the SINGLE terrain truth: a flat goal never renders a
  // climbing target even if a pre-fix plan left a stale value in storage.
  const vertWeek = weeks.find(
    (w) => weekStart >= w.startDate && weekStart <= addDays(w.startDate, 6),
  );
  const weeklyVertTarget = isVertGoal(training)
    ? (vertWeek?.targetElevationGainM ?? null)
    : null;
  let weeklyVertActual = 0;
  if (weeklyVertTarget != null && weeklyVertTarget > 0) {
    const gainRes = await pool.query<{ sum: string | null }>(
      `SELECT SUM(total_elevation_gain_m)::numeric AS sum
       FROM intervals_activities
       WHERE user_id = $1 AND start_date >= $2::date AND start_date <= $3::date`,
      [userId, weekStart, weekEnd],
    );
    weeklyVertActual =
      gainRes.rows[0]?.sum != null ? Math.round(Number(gainRes.rows[0].sum)) : 0;
  }

  const nextKey = plan.workouts.find(
    (w) =>
      w.date >= today &&
      ["long", "tempo", "threshold", "intervals"].includes(
        w.workoutType ?? "",
      ),
  );
  const race = await buildRaceInfo(userId, today);

  const todayWorkout = slots.find((s) => s.isToday)?.workout ?? null;
  const coachInsight = hasMissed
    ? {
        tone: "amber" as const,
        text: "You missed a session this week — no problem. Stay consistent with the runs ahead and your build stays on track.",
      }
    : todayWorkout?.coachRationale
      ? { tone: "teal" as const, text: todayWorkout.coachRationale }
      : null;

  const stats: WeekStat[] = [
    displayMode === "time_vert_first"
      ? {
          key: "Week time",
          value:
            formatDurationShort(weekMacro?.targetDurationMin ?? plannedMin) ??
            "0 min",
          sub: `${formatDurationShort(completedMin) ?? "0 min"} completed · ≈${(weekMacro?.targetKm ?? plannedKm).toFixed(0)} km`,
        }
      : {
          key: "Week load",
          value: `${(weekMacro?.targetKm ?? plannedKm).toFixed(0)} km`,
          sub: `${completedKm.toFixed(0)} km completed`,
        },
    ...(weeklyVertTarget != null && weeklyVertTarget > 0
      ? [
          {
            key: "Week climbing",
            value: `↑${weeklyVertTarget.toLocaleString()} m`,
            sub: `↑${weeklyVertActual.toLocaleString()} m so far`,
          },
        ]
      : []),
    {
      key: "Avg HR · 7d",
      value: avgHr ? `${avgHr}` : "—",
      sub: avgHr ? "from your runs" : "no recent data",
    },
    {
      key: "Time to race",
      value: race.weeksToRace != null ? `${race.weeksToRace} wks` : "—",
      sub: race.label ?? "set a race",
    },
    {
      key: "Next key session",
      value: nextKey ? weekdayLabel(nextKey.date) : "—",
      sub: nextKey
        ? `${typeLabel(nextKey.workoutType)} ${
            displayMode === "time_vert_first"
              ? nextKey.plannedDurationMin
                ? `${nextKey.plannedDurationMin} min`
                : ""
              : nextKey.plannedDistanceKm
                ? `${nextKey.plannedDistanceKm} km`
                : ""
          }`.trim()
        : "easy week",
    },
  ];

  return {
    planStatus: plan.plan.status,
    today,
    weekOffset,
    rangeLabel: formatRange(weekStart, weekEnd),
    slots,
    hasMissed,
    coachInsight,
    stats,
    displayMode,
    macro: buildMacroSummary(weeks, today),
    weekMacro,
    structuredStartDate: plan.plan.structuredStartDate,
    runs,
  };
}
