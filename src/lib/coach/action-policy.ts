import type { ProposedChange } from "@/lib/coach/adapt";
import {
  buildRecoveryReadiness,
  type CoachRecoveryPolicy,
} from "@/lib/coach/recovery-policy";
import {
  renderStressPatternFailure,
  validateAdjustStressPattern,
  type StressPatternOutcome,
} from "@/lib/coach/stress-pattern";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
import { getPlanWeeks, type PlanWeek } from "@/lib/training-plans/macro-store";
import {
  getLatestTrainingPlanByUserId,
  getWorkoutByDate,
  getWorkoutsInRange,
} from "@/lib/training-plans/store";

export const COACH_ADJUST_WORKOUT_TYPES = [
  "easy",
  "recovery",
  "long",
  "tempo",
  "threshold",
  "intervals",
  "rest",
  "race",
] as const;

export type CoachActionKind =
  | "regenerate_plan"
  | "reschedule"
  | "near_term_adaptation"
  | "recovery_pause"
  | "missed_run"
  | "race_calendar"
  | "manual_log"
  | "notification";

export type CoachPolicyAudit = {
  requestedTool: string;
  actionKind: CoachActionKind;
  accepted: boolean;
  reason: string;
  affectedDates: string[];
  weeklyLoadDeltaKm: number;
  weeklyLoadDeltaMin: number;
  methodologyKey: string | null;
  bookScheduleKey: string | null;
  volumeRuleVersion: string | null;
  phaseStrategyVersion: string | null;
  phaseStrategyMode: string | null;
  currentTrainingPhaseKey: string | null;
  currentTrainingPhaseGoal: string | null;
  currentWeekTargetKm: number | null;
  currentLongRunKm: number | null;
  currentWeekTargetDurationMin: number | null;
  currentLongRunDurationMin: number | null;
  currentTargetElevationGainM: number | null;
  recoveryReadiness: CoachRecoveryPolicy["readiness"];
  recoverySeverity: CoachRecoveryPolicy["severity"];
  recoveryRecommendedAction: CoachRecoveryPolicy["recommendedAction"];
  recoverySignals: string[];
  stressPattern: {
    ok: boolean;
    reason: string;
    violations: string[];
  } | null;
};

type LoadDelta = {
  affectedDates: string[];
  weeklyLoadDeltaKm: number;
  weeklyLoadDeltaMin: number;
  exceedsMacroTarget: boolean;
  exceedsMacroDuration: boolean;
};

type PolicyContext = {
  methodologyKey: string | null;
  bookScheduleKey: string | null;
  volumeRuleVersion: string | null;
  phaseStrategyVersion: string | null;
  phaseStrategyMode: string | null;
  currentWeek: PlanWeek | null;
};

export type AdjustPlanPolicyResult =
  | { ok: true; changes: ProposedChange[]; audit: CoachPolicyAudit }
  | { ok: false; output: string; audit: CoachPolicyAudit };

const ALLOWED_ADJUST_TYPES = new Set<string>(COACH_ADJUST_WORKOUT_TYPES);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SUPPLEMENTAL_RE =
  /\b(strength|mobility|cross[-\s]?train(?:ing)?|body\s+maintenance|core|gym|weights?|yoga|pilates)\b/i;
const RESCHEDULE_RE =
  /\b(move|reschedule|swap|shift|put)\b.*\b(mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|\d{4}-\d{2}-\d{2})\b/i;
const RECOVERY_RE =
  /\b(fatigue|tired|exhausted|sore|soreness|injur|pain|niggle|ill|sick|travel|busy|life|work|stress|recover|recovery|deload|ease|pause|rest)\b/i;
const HARDER_RE =
  /\b(harder|more|increase|longer|extra|add|bigger|push|sharpen|aggressive|ambitious|make it hard|make.*harder)\b/i;

const INTENSITY: Record<string, number> = {
  rest: 0,
  recovery: 1,
  easy: 1,
  long: 2,
  tempo: 3,
  threshold: 3,
  intervals: 3,
  race: 4,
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
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

function weekEnd(startDate: string) {
  return addDays(startDate, 6);
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

function normaliseType(type: string | null): string | null {
  return type == null ? null : type.trim().toLowerCase();
}

function isRecoveryChange(reason: string | null, changes: ProposedChange[]) {
  const text = [
    reason ?? "",
    ...changes.flatMap((c) => [c.type ?? "", c.description ?? ""]),
  ].join(" ");
  return RECOVERY_RE.test(text);
}

export function isRecoveryJustified(reason: string | null, changes: ProposedChange[] = []) {
  return isRecoveryChange(reason, changes);
}

function isExplicitHarder(reason: string | null, changes: ProposedChange[]) {
  const text = [
    reason ?? "",
    ...changes.flatMap((c) => [c.type ?? "", c.description ?? ""]),
  ].join(" ");
  return HARDER_RE.test(text);
}

function isRescheduleIntent(reason: string | null, changes: ProposedChange[]) {
  const text = [
    reason ?? "",
    ...changes.flatMap((c) => [c.description ?? "", c.type ?? ""]),
  ].join(" ");
  return RESCHEDULE_RE.test(text);
}

function hasSupplementalLanguage(changes: ProposedChange[]) {
  return changes.some((c) =>
    SUPPLEMENTAL_RE.test(`${c.type ?? ""} ${c.description ?? ""}`),
  );
}

function actionKindFor(tool: string): CoachActionKind {
  switch (tool) {
    case "adjust_plan":
      return "near_term_adaptation";
    case "handle_missed_run":
      return "missed_run";
    case "ease_or_pause_plan":
    case "offer_deload":
    case "return_to_run":
      return "recovery_pause";
    case "reschedule_workout":
      return "reschedule";
    case "manage_races":
      return "race_calendar";
    case "log_run":
      return "manual_log";
    case "set_notifications":
      return "notification";
    case "set_up_training":
    case "switch_plan_mode":
    case "update_training":
    default:
      return "regenerate_plan";
  }
}

async function policyContext(userId: string): Promise<PolicyContext> {
  const [planWithWorkouts, weeks, tz] = await Promise.all([
    getLatestTrainingPlanByUserId(userId).catch(() => null),
    getPlanWeeks(userId).catch(() => []),
    getUserTimezone(userId).catch(() => undefined),
  ]);
  const today = todayInTimeZone(tz);
  const currentWeek =
    weeks.find((w) => today >= w.startDate && today <= weekEnd(w.startDate)) ?? null;
  return {
    methodologyKey: planWithWorkouts?.plan.methodologyKey ?? null,
    bookScheduleKey: planWithWorkouts?.plan.bookScheduleKey ?? null,
    volumeRuleVersion: planWithWorkouts?.plan.volumeRuleVersion ?? null,
    phaseStrategyVersion: planWithWorkouts?.plan.phaseStrategyVersion ?? null,
    phaseStrategyMode:
      typeof planWithWorkouts?.plan.phaseStrategyAudit?.mode === "string"
        ? planWithWorkouts.plan.phaseStrategyAudit.mode
        : null,
    currentWeek,
  };
}

export async function buildPolicyAudit(
  userId: string,
  tool: string,
  values: {
    accepted: boolean;
    reason: string;
    affectedDates?: string[];
    weeklyLoadDeltaKm?: number;
    weeklyLoadDeltaMin?: number;
    recovery?: CoachRecoveryPolicy;
    stressPattern?: StressPatternOutcome | null;
  },
): Promise<CoachPolicyAudit> {
  const [ctx, recovery] = await Promise.all([
    policyContext(userId).catch(() => ({
      methodologyKey: null,
      bookScheduleKey: null,
      volumeRuleVersion: null,
      phaseStrategyVersion: null,
      phaseStrategyMode: null,
      currentWeek: null,
    })),
    values.recovery
      ? Promise.resolve(values.recovery)
      : buildRecoveryReadiness(userId).catch(
          () =>
            ({
              readiness: "green",
              severity: null,
              recommendedAction: "advise_only",
              signals: [],
              reasons: [],
              noRunWindowId: null,
              noRunReasonKind: null,
              missedDaysLastEightWeeks: 0,
              weeksToRace: null,
            }) satisfies CoachRecoveryPolicy,
        ),
  ]);
  const stress = values.stressPattern ?? null;
  return {
    requestedTool: tool,
    actionKind: actionKindFor(tool),
    accepted: values.accepted,
    reason: values.reason,
    affectedDates: values.affectedDates ?? [],
    weeklyLoadDeltaKm: round1(values.weeklyLoadDeltaKm ?? 0),
    weeklyLoadDeltaMin: Math.round(values.weeklyLoadDeltaMin ?? 0),
    methodologyKey: ctx.methodologyKey,
    bookScheduleKey: ctx.bookScheduleKey,
    volumeRuleVersion: ctx.volumeRuleVersion,
    phaseStrategyVersion: ctx.phaseStrategyVersion,
    phaseStrategyMode: ctx.phaseStrategyMode,
    currentTrainingPhaseKey: ctx.currentWeek?.trainingPhaseKey ?? null,
    currentTrainingPhaseGoal: ctx.currentWeek?.trainingPhaseGoal ?? null,
    currentWeekTargetKm: ctx.currentWeek?.targetKm ?? null,
    currentLongRunKm: ctx.currentWeek?.longRunKm ?? null,
    currentWeekTargetDurationMin: ctx.currentWeek?.targetDurationMin ?? null,
    currentLongRunDurationMin: ctx.currentWeek?.longRunDurationMin ?? null,
    currentTargetElevationGainM: ctx.currentWeek?.targetElevationGainM ?? null,
    recoveryReadiness: recovery.readiness,
    recoverySeverity: recovery.severity,
    recoveryRecommendedAction: recovery.recommendedAction,
    recoverySignals: recovery.signals,
    stressPattern: stress
      ? {
          ok: stress.ok,
          reason: stress.reason,
          violations: stress.violations,
        }
      : null,
  };
}

async function computeLoadDeltaForChanges(
  userId: string,
  changes: ProposedChange[],
): Promise<LoadDelta> {
  const affectedDates = [...new Set(changes.map((c) => c.date).filter(Boolean))].sort();
  const weeks = await getPlanWeeks(userId).catch(() => []);
  const deltasByDate = new Map<string, number>();
  const minuteDeltasByDate = new Map<string, number>();

  for (const change of changes) {
    if (!DATE_RE.test(change.date)) continue;
    const workout = await getWorkoutByDate(userId, change.date).catch(() => null);
    const oldKm = workout?.plannedDistanceKm ?? 0;
    const oldMin = workout?.plannedDurationMin ?? 0;
    const nextType = normaliseType(change.type) ?? workout?.workoutType ?? null;
    const nextKm =
      nextType === "rest"
        ? 0
        : change.planned_distance_km != null
          ? change.planned_distance_km
          : oldKm;
    const nextMin =
      nextType === "rest"
        ? 0
        : change.planned_duration_min != null
          ? change.planned_duration_min
          : oldMin;
    deltasByDate.set(change.date, round1(nextKm - oldKm));
    minuteDeltasByDate.set(change.date, Math.round(nextMin - oldMin));
  }

  let exceedsMacroTarget = false;
  let exceedsMacroDuration = false;
  const affectedWeekStarts = [
    ...new Set(affectedDates.map((date) => mondayOf(date))),
  ];
  for (const start of affectedWeekStarts) {
    const end = weekEnd(start);
    const week = weeks.find((w) => w.startDate === start);
    if (!week) continue;
    const workouts = await getWorkoutsInRange(userId, start, end).catch(() => []);
    const oldTotal = workouts.reduce((sum, w) => sum + (w.plannedDistanceKm ?? 0), 0);
    const oldTotalMin = workouts.reduce((sum, w) => sum + (w.plannedDurationMin ?? 0), 0);
    const delta = [...deltasByDate.entries()]
      .filter(([date]) => date >= start && date <= end)
      .reduce((sum, [, value]) => sum + value, 0);
    const minuteDelta = [...minuteDeltasByDate.entries()]
      .filter(([date]) => date >= start && date <= end)
      .reduce((sum, [, value]) => sum + value, 0);
    if (week.targetKm != null && oldTotal + delta > week.targetKm + 0.5) {
      exceedsMacroTarget = true;
    }
    if (
      week.targetDurationMin != null &&
      oldTotalMin + minuteDelta > week.targetDurationMin + 5
    ) {
      exceedsMacroDuration = true;
    }
  }

  return {
    affectedDates,
    weeklyLoadDeltaKm: round1(
      [...deltasByDate.values()].reduce((sum, value) => sum + value, 0),
    ),
    weeklyLoadDeltaMin: [...minuteDeltasByDate.values()].reduce(
      (sum, value) => sum + value,
      0,
    ),
    exceedsMacroTarget,
    exceedsMacroDuration,
  };
}

export async function computeWeeklyLoadDelta(
  userId: string,
  changes: ProposedChange[],
): Promise<number> {
  return (await computeLoadDeltaForChanges(userId, changes)).weeklyLoadDeltaKm;
}

export function renderPolicyFailureForCoach(reason: string): string {
  switch (reason) {
    case "supplemental_session":
      return "Do not change the plan. Explain that Ultropic only schedules running, race, and rest days here; strength, mobility, body-maintenance, or cross-training should not be added as plan sessions unless the training-book rules explicitly require it.";
    case "unknown_type":
      return "Do not change the plan. Ask the runner to choose a running session type, rest, or use a goal/preference update if they want a bigger plan rebuild.";
    case "reschedule_tool":
      return "Do not change the plan with adjust_plan. Use reschedule_workout to move or swap a session so the full workout prescription and watch calendar stay intact.";
    case "race_calendar_tool":
      return "Do not change the plan with adjust_plan. Use manage_races to add, update, remove, or complete a race so the calendar and plan anchor stay consistent.";
    case "recovery_must_reduce":
      return "Do not apply that edit. For fatigue, injury, illness, travel, or life stress, only ease intensity, pause, or reduce load; ask whether they want an easier stretch instead.";
    case "macro_target_exceeded":
      return "Do not apply that edit. It would push the week beyond the book-derived plan envelope; use update_training for a deliberate fitness/ambition change and regenerate the plan.";
    case "macro_duration_exceeded":
      return "Do not apply that edit. It would push this time-first week beyond the book-derived time envelope; use update_training for a deliberate fitness/ambition change and regenerate the plan.";
    case "unjustified_increase":
      return "Do not apply that edit. Near-term chat edits should preserve or reduce load; if the runner wants more training, update their training preferences and regenerate.";
    case "stress_pattern":
      return "Do not apply that edit. It would place hard training too close together; ask which lower-priority session they would rather skip, or offer to ease the week.";
    default:
      return "Do not apply that edit. Ask one concise follow-up and use the more specific tool if needed.";
  }
}

export async function validateAdjustPlanChange(
  userId: string,
  changes: ProposedChange[],
  reason: string | null,
): Promise<AdjustPlanPolicyResult> {
  const normalised = changes.map((change) => {
    const type = normaliseType(change.type);
    return {
      ...change,
      type,
      planned_distance_km: type === "rest" ? 0 : change.planned_distance_km,
      planned_duration_min: type === "rest" ? 0 : change.planned_duration_min,
      description:
        type === "rest" && !change.description
          ? "Rest day."
          : change.description,
    };
  });
  const fail = async (
    policyReason: string,
    load?: LoadDelta,
    stressPattern?: StressPatternOutcome | null,
  ): Promise<AdjustPlanPolicyResult> => ({
    ok: false,
    output: stressPattern
      ? renderStressPatternFailure(stressPattern.reason)
      : renderPolicyFailureForCoach(policyReason),
    audit: await buildPolicyAudit(userId, "adjust_plan", {
      accepted: false,
      reason: policyReason,
      affectedDates: load?.affectedDates ?? normalised.map((c) => c.date).filter(Boolean),
      weeklyLoadDeltaKm: load?.weeklyLoadDeltaKm ?? 0,
      weeklyLoadDeltaMin: load?.weeklyLoadDeltaMin ?? 0,
      stressPattern,
    }),
  });

  if (normalised.length === 0) return fail("empty_change");
  if (hasSupplementalLanguage(normalised)) return fail("supplemental_session");
  if (isRescheduleIntent(reason, normalised)) return fail("reschedule_tool");
  if (
    normalised.some(
      (change) => change.type != null && !ALLOWED_ADJUST_TYPES.has(change.type),
    )
  ) {
    return fail("unknown_type");
  }
  for (const change of normalised) {
    if (change.type !== "race" || !DATE_RE.test(change.date)) continue;
    const current = await getWorkoutByDate(userId, change.date).catch(() => null);
    if ((current?.workoutType ?? "").toLowerCase() !== "race") {
      return fail("race_calendar_tool");
    }
  }

  const load = await computeLoadDeltaForChanges(userId, normalised);
  if (load.exceedsMacroTarget) return fail("macro_target_exceeded", load);
  if (load.exceedsMacroDuration) return fail("macro_duration_exceeded", load);

  const recovery = isRecoveryJustified(reason, normalised);
  const explicitHarder = isExplicitHarder(reason, normalised);

  let intensityIncrease = false;
  for (const change of normalised) {
    if (!DATE_RE.test(change.date) || change.type == null) continue;
    const current = await getWorkoutByDate(userId, change.date).catch(() => null);
    const before = INTENSITY[(current?.workoutType ?? "rest").toLowerCase()] ?? 0;
    const after = INTENSITY[change.type] ?? before;
    if (after > before) intensityIncrease = true;
  }

  if (
    recovery &&
    (load.weeklyLoadDeltaKm > 0.1 || load.weeklyLoadDeltaMin > 1 || intensityIncrease)
  ) {
    return fail("recovery_must_reduce", load);
  }
  if (
    (load.weeklyLoadDeltaKm > 0.1 || load.weeklyLoadDeltaMin > 1) &&
    !explicitHarder
  ) {
    return fail("unjustified_increase", load);
  }
  if (intensityIncrease && explicitHarder && !recovery) {
    return fail("harder_changes_require_regeneration", load);
  }

  const stressPattern = await validateAdjustStressPattern(userId, normalised).catch(
    () => null,
  );
  if (stressPattern && !stressPattern.ok) {
    return fail("stress_pattern", load, stressPattern);
  }

  return {
    ok: true,
    changes: normalised,
    audit: await buildPolicyAudit(userId, "adjust_plan", {
      accepted: true,
      reason: "accepted",
      affectedDates: load.affectedDates,
      weeklyLoadDeltaKm: load.weeklyLoadDeltaKm,
      weeklyLoadDeltaMin: load.weeklyLoadDeltaMin,
      stressPattern,
    }),
  };
}

export async function policyForTool(
  userId: string,
  tool: string,
  values: {
    reason?: string;
    affectedDates?: string[];
    weeklyLoadDeltaKm?: number;
    weeklyLoadDeltaMin?: number;
    recovery?: CoachRecoveryPolicy;
    stressPattern?: StressPatternOutcome | null;
  } = {},
): Promise<CoachPolicyAudit> {
  return buildPolicyAudit(userId, tool, {
    accepted: true,
    reason: values.reason ?? "accepted",
    affectedDates: values.affectedDates,
    weeklyLoadDeltaKm: values.weeklyLoadDeltaKm,
    weeklyLoadDeltaMin: values.weeklyLoadDeltaMin,
    recovery: values.recovery,
    stressPattern: values.stressPattern,
  });
}
