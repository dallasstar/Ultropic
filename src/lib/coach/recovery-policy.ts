import {
  getRecentDailyState,
  type DailyState,
} from "@/lib/coach/agent";
import {
  getNoRunWindowsByUserId,
  type NoRunWindow,
} from "@/lib/dashboard/no-run-windows";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { todayInTimeZone } from "@/lib/time";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { weeksToRace } from "@/lib/training-plans/views";

export type RecoveryReadiness = "green" | "amber" | "red";
export type RecoverySeverity = "mild" | "moderate" | "severe";
export type RecoveryRecommendedAction =
  | "advise_only"
  | "reschedule"
  | "ease_quality"
  | "deload"
  | "pause"
  | "return_to_run"
  | "revise_goal";

export type NoRunReasonKind = "injury" | "illness" | "travel" | "life";

export type CoachRecoveryPolicy = {
  readiness: RecoveryReadiness;
  severity: RecoverySeverity | null;
  recommendedAction: RecoveryRecommendedAction;
  signals: string[];
  reasons: string[];
  noRunWindowId: string | null;
  noRunReasonKind: NoRunReasonKind | null;
  missedDaysLastEightWeeks: number;
  weeksToRace: number | null;
};

type WellnessRow = {
  date: string | Date;
  resting_hr: number | null;
  hrv: string | number | null;
  form: string | number | null;
};

type MissedRow = {
  missed_days_14: number;
  missed_days_56: number;
};

const NONE: CoachRecoveryPolicy = {
  readiness: "green",
  severity: null,
  recommendedAction: "advise_only",
  signals: [],
  reasons: [],
  noRunWindowId: null,
  noRunReasonKind: null,
  missedDaysLastEightWeeks: 0,
  weeksToRace: null,
};

function daysBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00.000Z`).getTime();
  const b = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function inferNoRunReasonKind(
  reason: string | null | undefined,
): NoRunReasonKind | null {
  const text = (reason ?? "").toLowerCase();
  if (/\b(injur|pain|niggle|swelling|sharp|joint|physio)\b/.test(text)) {
    return "injury";
  }
  if (/\b(ill|sick|flu|fever|covid|virus|infection)\b/.test(text)) {
    return "illness";
  }
  if (/\b(travel|trip|away|holiday|vacation)\b/.test(text)) {
    return "travel";
  }
  if (/\b(work|stress|busy|life|family|deadline)\b/.test(text)) {
    return "life";
  }
  return null;
}

function reasonKind(w: NoRunWindow): NoRunReasonKind | null {
  return w.reasonKind ?? inferNoRunReasonKind(w.reason);
}

function sorenessText(s: DailyState): string {
  return s.soreness == null ? "" : JSON.stringify(s.soreness).toLowerCase();
}

function stateHasAcuteInjury(s: DailyState) {
  if (s.injurySeverity === "severe") return true;
  const text = sorenessText(s);
  return /\b(sharp|swelling|cannot run|can't run|unable to run|giving way|limp)\b/.test(
    text,
  );
}

function severityFromScore(score: number): RecoverySeverity | null {
  if (score >= 5) return "severe";
  if (score >= 3) return "moderate";
  if (score >= 1) return "mild";
  return null;
}

function strongerSeverity(
  a: RecoverySeverity | null,
  b: RecoverySeverity | null,
): RecoverySeverity | null {
  const rank = { mild: 1, moderate: 2, severe: 3 };
  if (!a) return b;
  if (!b) return a;
  return rank[b] > rank[a] ? b : a;
}

function latestActiveOrRecentNoRun(
  windows: NoRunWindow[],
  today: string,
): NoRunWindow | null {
  return (
    windows
      .filter((w) => w.startDate <= today && addDays(w.endDate, 3) >= today)
      .sort((a, b) => b.endDate.localeCompare(a.endDate))[0] ?? null
  );
}

async function getWellnessSignals(
  userId: string,
): Promise<{ signals: string[]; amber: boolean }> {
  const r = await pool.query<WellnessRow>(
    `SELECT date, resting_hr, hrv, form
     FROM intervals_wellness
     WHERE user_id = $1
       AND (resting_hr IS NOT NULL OR hrv IS NOT NULL OR form IS NOT NULL)
     ORDER BY date DESC
     LIMIT 21`,
    [userId],
  );
  if (r.rows.length === 0) return { signals: [], amber: false };
  const latest = r.rows[0];
  const signals: string[] = [];
  let amber = false;

  const priorResting = r.rows
    .slice(1)
    .map((w) => w.resting_hr)
    .filter((v): v is number => v != null);
  if (latest.resting_hr != null && priorResting.length >= 5) {
    const avg =
      priorResting.reduce((sum, v) => sum + v, 0) / priorResting.length;
    if (latest.resting_hr >= avg + 5) {
      amber = true;
      signals.push("resting HR elevated versus recent baseline");
    }
  }

  const form =
    latest.form == null ? null : Number.parseFloat(String(latest.form));
  if (form != null && form <= -25) {
    amber = true;
    signals.push("training form is deeply negative");
  }

  const latestHrv =
    latest.hrv == null ? null : Number.parseFloat(String(latest.hrv));
  const priorHrv = r.rows
    .slice(1)
    .map((w) => (w.hrv == null ? null : Number.parseFloat(String(w.hrv))))
    .filter((v): v is number => Number.isFinite(v));
  if (latestHrv != null && priorHrv.length >= 5) {
    const avg = priorHrv.reduce((sum, v) => sum + v, 0) / priorHrv.length;
    if (latestHrv <= avg * 0.85) {
      amber = true;
      signals.push("HRV is materially below recent baseline");
    }
  }

  return { signals, amber };
}

export async function buildRecoveryReadiness(
  userId: string,
  today?: string,
): Promise<CoachRecoveryPolicy> {
  const localToday = today ?? todayInTimeZone(await getUserTimezone(userId));
  const [
    config,
    states,
    windows,
    missed,
    wellness,
    weeks,
  ] = await Promise.all([
    getTrainingConfigurationByUserId(userId).catch(() => null),
    getRecentDailyState(userId, 14).catch(() => []),
    getNoRunWindowsByUserId(userId).catch(() => []),
    pool
      .query<MissedRow>(
        `SELECT
           COUNT(*) FILTER (
             WHERE workout_date >= ($2::date - 14)
           )::int AS missed_days_14,
           COUNT(*) FILTER (
             WHERE workout_date >= ($2::date - 56)
           )::int AS missed_days_56
         FROM training_plan_workouts
         WHERE user_id = $1
           AND status = 'missed'
           AND COALESCE(workout_type, '') NOT IN ('rest', 'strength', 'mobility', 'cross')`,
        [userId, localToday],
      )
      .catch(() => ({ rows: [] as MissedRow[] })),
    getWellnessSignals(userId).catch(() => ({ signals: [], amber: false })),
    getPlanWeeks(userId).catch(() => []),
  ]);

  const signals: string[] = [];
  const reasons: string[] = [];
  let readiness: RecoveryReadiness = "green";
  let severity: RecoverySeverity | null = null;
  let recommendedAction: RecoveryRecommendedAction = "advise_only";

  const wtr = weeksToRace(config?.raceDate, localToday);
  const missedDaysLastEightWeeks = missed.rows[0]?.missed_days_56 ?? 0;
  const missedDaysLast14 = missed.rows[0]?.missed_days_14 ?? 0;
  const activeOrRecent = latestActiveOrRecentNoRun(windows, localToday);
  const kind = activeOrRecent ? reasonKind(activeOrRecent) : null;

  if (activeOrRecent && localToday <= activeOrRecent.endDate) {
    signals.push(`currently in a ${kind ?? "no-run"} window`);
    reasons.push("Do not treat planned off-days as missed training.");
    readiness = kind === "injury" || kind === "illness" ? "red" : "amber";
    severity = kind === "injury" || kind === "illness" ? "severe" : "moderate";
    recommendedAction = kind === "injury" || kind === "illness" ? "pause" : "advise_only";
  } else if (
    activeOrRecent &&
    activeOrRecent.endDate < localToday &&
    (kind === "injury" || kind === "illness")
  ) {
    signals.push(`recent ${kind} no-run window ended ${activeOrRecent.endDate}`);
    reasons.push("Return gradually before restoring quality.");
    readiness = "amber";
    severity = "moderate";
    recommendedAction = "return_to_run";
  }

  const last7 = states.filter((s) => daysBetween(s.date, localToday) <= 7);
  const acute = last7.find(stateHasAcuteInjury);
  if (acute) {
    readiness = "red";
    severity = "severe";
    recommendedAction = "pause";
    signals.push("acute injury signal");
    reasons.push("Pain that changes running mechanics or feels sharp/localised is not a training stimulus.");
  }

  const moderateInjury = last7.some((s) => s.injurySeverity === "moderate");
  if (moderateInjury && readiness !== "red") {
    readiness = "amber";
    severity = strongerSeverity(severity, "moderate");
    recommendedAction = "ease_quality";
    signals.push("moderate injury or niggle signal");
    reasons.push("Ease before a niggle becomes a layoff.");
  }

  const worseningHigh = last7.filter(
    (s) => s.fatigueLevel === "high" && s.fatigueTrajectory === "worsening",
  ).length;
  const highFatigue = last7.filter((s) => s.fatigueLevel === "high").length;
  const poorRecovery = last7.filter(
    (s) =>
      s.sleepQuality === "poor" ||
      s.workStress === "high" ||
      s.fatigueType === "illness" ||
      s.motivation === "low",
  ).length;
  const fatigueScore =
    worseningHigh * 2 + highFatigue + Math.max(0, poorRecovery - 1);
  const fatigueSeverity = severityFromScore(fatigueScore);
  if (fatigueSeverity) {
    readiness = readiness === "red" ? "red" : "amber";
    severity = strongerSeverity(severity, fatigueSeverity);
    recommendedAction =
      fatigueSeverity === "severe" ? "deload" : recommendedAction === "pause" ? "pause" : "ease_quality";
    if (worseningHigh > 0) signals.push("fatigue is high and worsening");
    if (highFatigue >= 3) signals.push("high fatigue is persisting");
    if (poorRecovery >= 2) signals.push("poor sleep, illness, stress, or low motivation");
    reasons.push("Recovery is part of the training load, not a failure to train.");
  }

  if (wellness.amber && readiness === "green") {
    readiness = "amber";
    severity = strongerSeverity(severity, "mild");
    recommendedAction = "ease_quality";
  }
  signals.push(...wellness.signals);

  if (missedDaysLast14 >= 2 && readiness === "green") {
    readiness = "amber";
    severity = strongerSeverity(severity, "mild");
    recommendedAction = "reschedule";
    signals.push("multiple missed sessions in the last two weeks");
    reasons.push("Keep the key work, but do not cram all missed work into the next few days.");
  }

  const currentWeek = weeks.find(
    (w) => localToday >= w.startDate && localToday <= addDays(w.startDate, 6),
  );
  const inTaper = /\b(taper|race)\b/i.test(currentWeek?.phase ?? "");
  if (
    missedDaysLastEightWeeks >= 10 &&
    wtr != null &&
    wtr >= 0 &&
    wtr <= 8
  ) {
    readiness = "amber";
    severity = strongerSeverity(severity, "moderate");
    recommendedAction = "revise_goal";
    signals.push("10+ missed training days inside the final eight weeks");
    reasons.push("The goal may need revising rather than compressing missed training.");
  } else if (
    activeOrRecent &&
    activeOrRecent.endDate < localToday &&
    kind &&
    (kind === "injury" || kind === "illness") &&
    wtr != null &&
    wtr > 4 &&
    daysBetween(activeOrRecent.startDate, activeOrRecent.endDate) >= 10
  ) {
    readiness = "amber";
    severity = strongerSeverity(severity, "moderate");
    recommendedAction = "revise_goal";
    signals.push("long illness/injury layoff before the goal race");
    reasons.push("A realistic goal adjustment is safer than chasing the old build.");
  }

  if (inTaper && recommendedAction === "reschedule") {
    recommendedAction = "advise_only";
    reasons.push("In taper, missed work should be skipped or reduced, not made up.");
  }

  return {
    ...NONE,
    readiness,
    severity,
    recommendedAction,
    signals: [...new Set(signals)],
    reasons: [...new Set(reasons)],
    noRunWindowId: activeOrRecent?.id ?? null,
    noRunReasonKind: kind,
    missedDaysLastEightWeeks,
    weeksToRace: wtr,
  };
}
