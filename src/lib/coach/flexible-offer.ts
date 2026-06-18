// Phase 3 — the PROACTIVE flexible-mode offer. A human coach notices when an
// athlete is quietly drowning — a couple of sessions slip, and they mention work
// or sleep is rough — and offers a way down before the athlete just ghosts.
// This is that move: when the plan is being missed AND the runner's own words
// show stress/poor sleep, the coach gently offers the off-ramp in the thread.
//
// Conservative + idempotent by design: only fires in structured mode, only when
// BOTH signals are present, and at most once per fortnight (so it never nags).

import { recordCoachAction } from "@/lib/coach/agent";
import { addCoachMessage } from "@/lib/coach/store";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { withUserLock } from "@/lib/locks";
import { startOfLocalDayInUtc, todayInTimeZone } from "@/lib/time";

const MISSED_THRESHOLD = 2; // missed sessions in the window
const MISSED_WINDOW_DAYS = 10;
const STRESS_WINDOW_DAYS = 7;
const REOFFER_COOLDOWN_DAYS = 14;

export type FlexibleOfferDecision = {
  offer: boolean;
  missedCount: number;
  stressSignals: string[];
  reason: string;
};

/**
 * Decide whether to offer flexible mode. Pure read — no side effects. The
 * caller passes the athlete's local `today` so the windows line up with their
 * day, not the server's UTC day. Bails early on the cheap missed-run count so
 * the common case (nothing missed) costs a single query.
 */
export async function shouldOfferFlexible(
  userId: string,
  today: string,
): Promise<FlexibleOfferDecision> {
  // Missed = a past, non-rest planned day with nothing logged (or already
  // flipped to 'missed' by the matcher), inside the window. Days inside a
  // no_run_window (travel/illness/injury) are intentional pauses, not misses —
  // exclude them so a paused week never trips the off-ramp offer.
  const missed = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n
     FROM training_plan_workouts w
     WHERE w.user_id = $1
       AND COALESCE(w.workout_type, '') NOT IN ('rest', 'strength', 'mobility', 'cross')
       AND w.workout_date >= ($2::date - ($3::int))
       AND (
         w.status = 'missed'
         OR (w.status = 'planned' AND w.workout_date < $2::date
             AND w.completed_activity_id IS NULL)
       )
       AND NOT EXISTS (
         SELECT 1 FROM no_run_windows nrw
         WHERE nrw.user_id = w.user_id
           AND w.workout_date BETWEEN nrw.start_date AND nrw.end_date
       )`,
    [userId, today, MISSED_WINDOW_DAYS],
  );
  const missedCount = missed.rows[0]?.n ?? 0;
  if (missedCount < MISSED_THRESHOLD) {
    return {
      offer: false,
      missedCount,
      stressSignals: [],
      reason: `only ${missedCount} missed in ${MISSED_WINDOW_DAYS}d`,
    };
  }

  // A stress/sleep/motivation signal from the runner's own recent words.
  const state = await pool.query<{
    work_stress: string | null;
    sleep_quality: string | null;
    fatigue_level: string | null;
    fatigue_trajectory: string | null;
    motivation: string | null;
  }>(
    `SELECT work_stress, sleep_quality, fatigue_level, fatigue_trajectory, motivation
     FROM athlete_daily_state
     WHERE user_id = $1
       AND date >= ($2::date - ($3::int))
       AND (
         work_stress = 'high' OR sleep_quality = 'poor'
         OR fatigue_level = 'high' OR fatigue_trajectory = 'worsening'
         OR motivation = 'low'
       )`,
    [userId, today, STRESS_WINDOW_DAYS],
  );

  const signals = new Set<string>();
  for (const r of state.rows) {
    if (r.work_stress === "high") signals.add("high work stress");
    if (r.sleep_quality === "poor") signals.add("poor sleep");
    if (r.fatigue_level === "high") signals.add("high fatigue");
    if (r.fatigue_trajectory === "worsening") signals.add("rising fatigue");
    if (r.motivation === "low") signals.add("low motivation");
  }

  const stressSignals = [...signals];
  if (stressSignals.length === 0) {
    return {
      offer: false,
      missedCount,
      stressSignals,
      reason: `${missedCount} missed but no stress/sleep signal`,
    };
  }
  return {
    offer: true,
    missedCount,
    stressSignals,
    reason: `${missedCount} missed in ${MISSED_WINDOW_DAYS}d + ${stressSignals.join(", ")}`,
  };
}

function offerMessage(d: FlexibleOfferDecision): string {
  const signalPhrase =
    d.stressSignals.length > 0
      ? ` and you've mentioned ${d.stressSignals.slice(0, 2).join(" and ")}`
      : "";
  return [
    `I've noticed the last week or two has been a grind — a few sessions slipped${signalPhrase}. That's completely normal when life gets heavy, and it's not something to feel behind about.`,
    "",
    "If you'd like, we can switch to flexible mode for a while: I keep your plan and dates, but every session becomes optional and easy and I pause the build — so running stays something you get to do, not another thing you're behind on. We switch back the moment you're ready to push again.",
    "",
    "No pressure either way. You can flip it on from your dashboard, or just say the word here.",
  ].join("\n");
}

/**
 * Opportunistically post the flexible-mode offer if the athlete needs it. Safe
 * to call on every app load (it lives in the layout's background `after`): the
 * common, healthy path bails after the cheap missed-run count, and the heavier
 * gates (plan mode, 14-day cooldown) only run once the two signals fire. The
 * optional `planMode` hint lets a caller that already has it skip a refetch.
 * Swallows its own errors so a page load never breaks. Returns true iff posted.
 */
export async function maybeOfferFlexibleMode(
  userId: string,
  planMode?: string | null,
): Promise<boolean> {
  // A non-blocking per-user lock so the hourly sweep and a concurrent page load
  // can't both pass the gates and double-post (mirrors weekly-checkin/deload).
  const result = await withUserLock(userId, { blocking: false }, async () => {
    try {
      // Cheap gate first: tz + a single missed-run count. Most loads stop here.
      const tz = await getUserTimezone(userId);
      const today = todayInTimeZone(tz);
      const decision = await shouldOfferFlexible(userId, today);
      if (!decision.offer) return false;

      // Already in flexible mode → nothing to offer. Resolve the mode lazily so
      // the healthy path above never pays for this fetch.
      const mode =
        planMode ??
        (await getTrainingConfigurationByUserId(userId))?.planMode ??
        "structured";
      if (mode === "flexible") return false;

      // Don't stack on another coach-initiated message today — one coach message
      // per day (bounded by the athlete-local day start, not UTC midnight).
      const dayStart = startOfLocalDayInUtc(tz);
      const spokeToday = await pool.query(
        `SELECT 1 FROM coach_messages
         WHERE user_id = $1 AND role = 'coach' AND created_at >= $2
         LIMIT 1`,
        [userId, dayStart],
      );
      if ((spokeToday.rowCount ?? 0) > 0) return false;

      // Don't re-offer within the cooldown (idempotent across page loads).
      const recent = await pool.query(
        `SELECT 1 FROM coach_actions
         WHERE user_id = $1 AND tool = 'offer_flexible'
           AND created_at >= NOW() - ($2 || ' days')::interval
         LIMIT 1`,
        [userId, REOFFER_COOLDOWN_DAYS],
      );
      if ((recent.rowCount ?? 0) > 0) return false;

      // Record the action BEFORE posting the message: the action drives the
      // cooldown, so if the message write fails the offer still won't re-fire
      // (silent miss, never a duplicate).
      await recordCoachAction(userId, {
        tool: "offer_flexible",
        tier: 0,
        status: "proposed",
        reason: decision.reason,
        params: {
          missedCount: decision.missedCount,
          stressSignals: decision.stressSignals,
        },
      });
      await addCoachMessage(userId, "coach", offerMessage(decision), null, null);
      return true;
    } catch {
      // Best-effort: never break a page load over a proactive nicety.
      return false;
    }
  });
  return result ?? false;
}
