// Phase 7 — the proactive, PROPOSE-AND-ACCEPT deload offer. When the athlete's
// own state shows chronic accumulating fatigue, the coach OFFERS a recovery week
// (cut volume, drop intensity) the runner accepts via a thread card — never auto-
// applied (a fully autonomous deloader is KILL-listed). Structural twin of
// flexible-offer.ts; unlike that text-only offer, this links a tier-1 action to
// its message so an Accept / Dismiss / Undo card renders.

import { recordCoachAction } from "@/lib/coach/agent";
import { policyForTool } from "@/lib/coach/action-policy";
import {
  classifyDeloadNeed,
  type DeloadNeed,
} from "@/lib/coach/deload-detector";
import { addCoachMessage } from "@/lib/coach/store";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { shiftDays, startOfLocalDayInUtc, todayInTimeZone } from "@/lib/time";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { weeksToRace } from "@/lib/training-plans/views";

const REOFFER_COOLDOWN_DAYS = 14;

export type DeloadOfferDecision = {
  offer: boolean;
  need: DeloadNeed | null;
  reason: string;
};

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Decide whether to offer a deload. Cheap gates first so the common case bails
 * before the heavier state read. Never offers to a flexible-mode athlete (that's
 * already the off-ramp), during a planned recovery week, in race week, when an
 * ease/pause/deload is already on the table, or when the state signal is thin.
 */
export async function shouldOfferDeload(
  userId: string,
  today: string,
): Promise<DeloadOfferDecision> {
  const no = (reason: string): DeloadOfferDecision => ({
    offer: false,
    need: null,
    reason,
  });

  const config = await getTrainingConfigurationByUserId(userId);
  // G1 — flexible mode IS the off-ramp; never deload on top of it.
  if ((config?.planMode ?? "structured") !== "structured") {
    return no("not in structured mode");
  }
  // G3 — never deload in race week; the taper owns that cut.
  const wtr = weeksToRace(config?.raceDate, today);
  if (wtr != null && wtr <= 1) return no("race week — taper owns the cut");

  // G2 — don't double-deload over a planned recovery week.
  const weeks = await getPlanWeeks(userId);
  const current = weeks.find(
    (w) => today >= w.startDate && today <= addDays(w.startDate, 6),
  );
  if ((current?.phase ?? "").toLowerCase() === "recovery") {
    return no("already in a planned recovery week");
  }

  // G4 — don't stack offers / fight an ease already on the table.
  const pending = await pool.query(
    `SELECT 1 FROM coach_actions
     WHERE user_id = $1 AND status = 'proposed'
       AND tool IN ('ease_or_pause_plan', 'offer_deload')
     LIMIT 1`,
    [userId],
  );
  if ((pending.rowCount ?? 0) > 0) return no("an ease/deload is already pending");

  // G5 — the deterministic state signal.
  const need = await classifyDeloadNeed(userId, today);
  if (!need.need || need.confidence < 0.5) {
    return no(`no confident deload signal (${need.reason})`);
  }
  return { offer: true, need, reason: need.reason };
}

function offerMessage(need: DeloadNeed): string {
  const signal = need.signals[0] ?? "fatigue building up";
  const scope =
    need.severity === "mild"
      ? "a short recovery reset"
      : need.severity === "severe"
        ? "a deep recovery week"
        : "a proper deload";
  return [
    `I've noticed ${signal} over the last week or so — that's usually the body asking for a step back, not more.`,
    "",
    `Want me to turn the next stretch into ${scope}? I'd cut the volume and drop the hard stuff so you actually recover and rebuild. You can undo it anytime if you'd rather push on.`,
  ].join("\n");
}

function deloadEndDate(today: string, need: DeloadNeed): string {
  return shiftDays(today, need.severity === "mild" ? 3 : 6);
}

/**
 * Opportunistically offer a deload (best-effort; swallows its own errors, never
 * breaks a page load). Cooldowned to 14 days. Returns true iff it posted.
 */
export async function maybeOfferDeload(userId: string): Promise<boolean> {
  try {
    const tz = await getUserTimezone(userId);
    const today = todayInTimeZone(tz);
    const dayStart = startOfLocalDayInUtc(tz);

    // Don't stack on another coach-initiated message today (post-run feedback,
    // the flexible-mode offer that runs just before this, a plan milestone) —
    // one coach message per day. A suppressed deload simply waits for the next
    // quiet day (the 14-day cooldown is unaffected since no action was recorded).
    // Bound by the athlete-local day start in UTC (not `today::date` = UTC midnight).
    const spokeToday = await pool.query(
      `SELECT 1 FROM coach_messages
       WHERE user_id = $1 AND role = 'coach' AND created_at >= $2
       LIMIT 1`,
      [userId, dayStart],
    );
    if ((spokeToday.rowCount ?? 0) > 0) return false;

    const decision = await shouldOfferDeload(userId, today);
    if (!decision.offer || !decision.need) return false;

    const recent = await pool.query(
      `SELECT 1 FROM coach_actions
       WHERE user_id = $1 AND tool = 'offer_deload'
         AND created_at >= NOW() - ($2 || ' days')::interval
       LIMIT 1`,
      [userId, REOFFER_COOLDOWN_DAYS],
    );
    if ((recent.rowCount ?? 0) > 0) return false;

    const endDate = deloadEndDate(today, decision.need);
    const actionId = await recordCoachAction(userId, {
      tool: "offer_deload",
      tier: 1,
      status: "proposed",
      reason: decision.need.reason,
      params: {
        startDate: today,
        endDate,
        severity: decision.need.severity,
        signals: decision.need.signals,
        policy: await policyForTool(userId, "offer_deload", {
          reason: `deload_${decision.need.severity ?? "moderate"}`,
          affectedDates: [today, endDate],
        }),
      },
    });
    await addCoachMessage(userId, "coach", offerMessage(decision.need), null, null, actionId);
    return true;
  } catch {
    return false;
  }
}
