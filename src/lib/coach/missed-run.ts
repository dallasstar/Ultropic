// Phase 4 — the missed-run nuance, resolved deterministically in code (never by
// the LLM). A missed run means different things for different runners: an
// AMBITIOUS one wants to stay on track (delay a day), a DEMOTIVATED one needs
// pressure relieved (ease the week), and when the signal is thin the coach
// should just ASK. The coach LLM proposes a read; the backend re-runs this and
// clamps to 'ask_runner' on low confidence or disagreement — so the model can
// never fabricate certainty (the llm-engine-invariants rule).

import {
  getAthleteMemory,
  getRecentDailyState,
} from "@/lib/coach/agent";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { getNoRunWindowsByUserId } from "@/lib/dashboard/no-run-windows";
import { pool } from "@/lib/db";
import { todayInTimeZone } from "@/lib/time";

export type MissedRunRecommendation = "delay_1_day" | "ease_plan" | "ask_runner";

export type MissedRunDisposition = {
  recommendation: MissedRunRecommendation;
  confidence: number; // 0..1
  ambitious: string[];
  demotivated: string[];
  reason: string;
};

function daysBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00.000Z`).getTime();
  const b = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

const ASK_REASON =
  "Are you aiming to make this run up, or would easing off for a bit feel better right now?";

/**
 * Classify the runner's disposition toward a missed run. Pure read, no LLM, no
 * side effects. confidence < threshold (default 0.5) → 'ask_runner', which is
 * also the safe default for the many current athletes whose persona fields
 * (funVsCompetition / allOrNothingRisk) aren't populated yet.
 */
export async function classifyMissedRunDisposition(
  userId: string,
  missedDate: string,
  threshold = 0.5,
): Promise<MissedRunDisposition> {
  const tz = await getUserTimezone(userId);
  const today = todayInTimeZone(tz);

  const [config, memory, recentState, windows, adherenceRow, recentInjury] =
    await Promise.all([
      getTrainingConfigurationByUserId(userId),
      getAthleteMemory(userId),
      getRecentDailyState(userId, 10),
      getNoRunWindowsByUserId(userId),
      pool.query<{ done: number; total: number }>(
        `SELECT COUNT(*) FILTER (WHERE status = 'completed')::int AS done,
                COUNT(*)::int AS total
         FROM training_plan_workouts
         WHERE user_id = $1
           AND COALESCE(workout_type, '') NOT IN ('rest', 'strength', 'mobility', 'cross')
           AND status IN ('completed', 'missed')
           AND workout_date >= ($2::date - 14)
           AND workout_date < $2::date`,
        [userId, today],
      ),
      pool.query(
        `SELECT 1 FROM athlete_memory
         WHERE user_id = $1 AND kind = 'injury'
           AND updated_at >= NOW() - INTERVAL '14 days'
         LIMIT 1`,
        [userId],
      ),
    ]);

  // Guard: a miss inside a no-run window (travel/illness/injury) is expected
  // time off — don't raise it at all.
  const inWindow = windows.some(
    (w) => missedDate >= w.startDate && missedDate <= w.endDate,
  );
  if (inWindow) {
    return {
      recommendation: "ask_runner",
      confidence: 0,
      ambitious: [],
      demotivated: [],
      reason: "missed during a no-run window — expected time off, not a real miss",
    };
  }

  const ambitious: string[] = [];
  const demotivated: string[] = [];

  // --- Persona + plan signals ------------------------------------------------
  if (config?.raceAmbition === "personal_best") ambitious.push("chasing a PB");
  if (config?.raceAmbition === "finish") demotivated.push("just aiming to finish");
  if (config?.funVsCompetition === "competitive") ambitious.push("competitive mindset");
  if (config?.funVsCompetition === "fun") demotivated.push("runs for fun");
  if (config?.allOrNothingRisk === false) ambitious.push("steady consistency");
  if (config?.allOrNothingRisk === true) demotivated.push("all-or-nothing risk");
  if (config?.planMode === "flexible") demotivated.push("already in flexible mode");

  const daysToRace =
    config?.raceDate != null ? daysBetween(today, config.raceDate) : null;
  if (daysToRace != null && daysToRace >= 0 && daysToRace <= 60) {
    ambitious.push("race is close");
  }

  // --- Adherence over the trailing 14 days -----------------------------------
  const done = adherenceRow.rows[0]?.done ?? 0;
  const total = adherenceRow.rows[0]?.total ?? 0;
  const adherence = total > 0 ? done / total : null;
  if (adherence != null && adherence >= 0.85) ambitious.push("strong recent adherence");
  if (adherence != null && adherence <= 0.6) demotivated.push("slipping adherence");

  // --- Recent subjective state -----------------------------------------------
  const firstNonNull = <K extends keyof (typeof recentState)[number]>(
    key: K,
  ): (typeof recentState)[number][K] | null => {
    for (const s of recentState) {
      const v = s[key];
      if (v != null) return v;
    }
    return null;
  };
  const traj = firstNonNull("fatigueTrajectory");
  if (traj === "steady" || traj === "improving") ambitious.push("fatigue holding steady");
  if (firstNonNull("motivation") === "high") ambitious.push("motivation high");

  const last7 = recentState.filter((s) => daysBetween(s.date, today) <= 7);
  const stressed = last7.some(
    (s) =>
      s.workStress === "high" ||
      s.sleepQuality === "poor" ||
      s.fatigueLevel === "high" ||
      s.fatigueTrajectory === "worsening" ||
      s.motivation === "low",
  );
  if (stressed) demotivated.push("recent stress / poor sleep / low energy");
  if (last7.some((s) => s.fatigueType === "mental")) demotivated.push("mental fatigue");

  void memory; // memory is reserved for future persona signals; injury below.
  if ((recentInjury.rowCount ?? 0) > 0) demotivated.push("a recent niggle");

  // --- Resolve in code -------------------------------------------------------
  const total_signals = ambitious.length + demotivated.length;
  let confidence = Math.min(1, total_signals / 6);
  // Thin subjective history → don't trust the read; the coach should ask.
  if (recentState.length < 2) confidence = Math.min(confidence, 0.4);

  const score = (ambitious.length - demotivated.length) / Math.max(1, total_signals);

  if (score > 0.3 && confidence > threshold) {
    return {
      recommendation: "delay_1_day",
      confidence,
      ambitious,
      demotivated,
      reason:
        "You're building well — let's slot this into the next day so you stay on track.",
    };
  }
  if (score < -0.3 && confidence > threshold) {
    return {
      recommendation: "ease_plan",
      confidence,
      ambitious,
      demotivated,
      reason:
        "Life's been heavy — let's dial this stretch back, quality over volume, no guilt.",
    };
  }
  return {
    recommendation: "ask_runner",
    confidence,
    ambitious,
    demotivated,
    reason: ASK_REASON,
  };
}
