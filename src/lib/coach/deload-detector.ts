// Phase 7 — detect when an athlete NEEDS a deload (a recovery week), from their
// own parsed state. Deterministic, pure read, no LLM. This only DETECTS; the
// offer is propose-and-accept (deload-offer.ts) — a fully autonomous deloader is
// KILL-listed. Distinguishes chronic accumulating fatigue from a one-off bad day
// or expected soreness after a hard block.

import { getRecentDailyState } from "@/lib/coach/agent";
import { getActiveNoRunWindows } from "@/lib/dashboard/no-run-windows";
import { pool } from "@/lib/db";

export type DeloadSeverity = "mild" | "moderate" | "severe";

export type DeloadNeed = {
  need: boolean;
  severity: DeloadSeverity | null;
  signals: string[];
  confidence: number;
  reason: string;
};

function daysBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00.000Z`).getTime();
  const b = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

const NONE: DeloadNeed = {
  need: false,
  severity: null,
  signals: [],
  confidence: 0,
  reason: "no deload signal",
};

/**
 * Read the last ~2 weeks of subjective state and decide whether a recovery week
 * is warranted. Counts key off each ROW's own date (getRecentDailyState filters
 * on the server's CURRENT_DATE, so a server-relative day index would miscount a
 * tz-shifted athlete).
 */
export async function classifyDeloadNeed(
  userId: string,
  today: string,
): Promise<DeloadNeed> {
  const [states, windows, sessions] = await Promise.all([
    getRecentDailyState(userId, 14),
    getActiveNoRunWindows(userId, today),
    pool.query<{ workout_type: string | null }>(
      `SELECT workout_type FROM training_plan_workouts
       WHERE user_id = $1
         AND workout_date >= ($2::date - 7) AND workout_date < $2::date
         AND status IN ('completed', 'missed')`,
      [userId, today],
    ),
  ]);

  // In an intentional no-run window (travel/illness/injury pause) → not a deload.
  if (windows.some((w) => today >= w.startDate && today <= w.endDate)) {
    return { ...NONE, reason: "in a no-run window — intentional time off" };
  }

  const last7 = states.filter((s) => daysBetween(s.date, today) <= 7);
  const worseningHigh = last7.filter(
    (s) => s.fatigueTrajectory === "worsening" && s.fatigueLevel === "high",
  ).length;
  const highDays = last7.filter((s) => s.fatigueLevel === "high").length;
  const roughDays = last7.filter(
    (s) => s.sleepQuality === "poor" || s.workStress === "high",
  ).length;

  const signals: string[] = [];
  const primary = worseningHigh >= 3;
  const persistence = highDays >= 4;
  if (primary) signals.push("fatigue worsening and high for several days");
  else if (persistence) signals.push("high fatigue persisting through the week");
  if (roughDays >= 2) signals.push("poor sleep / high life stress alongside it");

  const need = primary || persistence;
  if (!need) return NONE;

  // Was the recent block quality-dominated? Then high fatigue is the expected
  // cost of hard work, not chronic over-reaching — soften the read.
  const types = sessions.rows.map((r) => (r.workout_type ?? "").toLowerCase());
  const quality = types.filter((t) =>
    /tempo|threshold|interval|repeat|fartlek|hill|race|long/.test(t),
  ).length;
  const easy = types.filter((t) => /easy|recovery/.test(t)).length;
  const qualityDominated = quality > easy && quality >= 2;

  let confidence = Math.min(1, signals.length / 3);
  if (states.filter((s) => daysBetween(s.date, today) <= 10).length < 5) {
    confidence = Math.min(confidence, 0.6);
  }
  // Worsening despite EASY running is the strongest signal; if hard sessions
  // dominated, the fatigue is more likely just post-block soreness.
  if (qualityDominated && !primary) confidence = Math.min(confidence, 0.5);

  const severity: DeloadSeverity =
    signals.length >= 3 ? "severe" : signals.length === 2 ? "moderate" : "mild";

  return {
    need: true,
    severity,
    signals,
    confidence,
    reason: signals.join("; "),
  };
}
