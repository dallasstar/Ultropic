// Phase 6 — the proactive ≥weekly check-in. The human coach checked in about
// once a week; if there was nothing constructive to analyse, he just asked how
// the runner was doing. This is that move — and it's deliberately easy to mute
// itself: a silence budget backs the cadence off (7→14d) when the runner stops
// replying, so it asks at most ~fortnightly rather than nagging.
//
// Runs LAST in the layout's background after() chain, so its "no coach message
// already today" gate sees whatever post-run feedback / flexible-offer / plan
// milestone already posted this load and stays quiet. Mirrors flexible-offer.ts.

import { recordCoachAction } from "@/lib/coach/agent";
import { addCoachMessage } from "@/lib/coach/store";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { withUserLock } from "@/lib/locks";
import { startOfLocalDayInUtc, todayInTimeZone } from "@/lib/time";

const CONTACT_QUIET_DAYS = 7; // ≥7d since ANY coach-initiated message
const COOLDOWN_WEEKLY = 7;
const COOLDOWN_BIWEEKLY = 14;
const SILENCE_BACKOFF_DAYS = 14; // if the last 2 check-ins drew no reply
const SILENCE_BUDGET = 2;

const CHECKIN_MESSAGE = "How are you doing? How did the week go for you?";

function daysSince(ts: Date, now: number): number {
  return (now - ts.getTime()) / 86_400_000;
}

/**
 * Post ONE warm check-in if the athlete has gone quiet and nothing else spoke.
 * Best-effort: swallows its own errors, never breaks a page load. Returns true
 * iff it posted. Idempotent + cooldowned + non-pushy by construction.
 */
export async function maybePostWeeklyCheckIn(userId: string): Promise<boolean> {
  const result = await withUserLock(userId, { blocking: false }, async () => {
    try {
      const cfg = await getTrainingConfigurationByUserId(userId);
      const freq = cfg?.checkInFrequency ?? "weekly";
      if (freq === "off") return false;
      const cooldownDays = freq === "biweekly" ? COOLDOWN_BIWEEKLY : COOLDOWN_WEEKLY;

      const tz = await getUserTimezone(userId);
      const today = todayInTimeZone(tz);
      const dayStart = startOfLocalDayInUtc(tz);
      const now = Date.now();

      // GATE 1 — something already spoke to the athlete today → stay quiet.
      // Bound "today" by the athlete-local day start in UTC, not `today::date`
      // (which is UTC midnight and leaves an offset-sized hole at day start).
      const todayMsg = await pool.query(
        `SELECT 1 FROM coach_messages
         WHERE user_id = $1 AND role = 'coach' AND created_at >= $2
         LIMIT 1`,
        [userId, dayStart],
      );
      if ((todayMsg.rowCount ?? 0) > 0) return false;

      // GATE 2 — quiet enough? ≥7d since the last coach-initiated message.
      const last = await pool.query<{ last: Date | null }>(
        `SELECT MAX(created_at) AS last FROM coach_messages
         WHERE user_id = $1 AND role = 'coach'`,
        [userId],
      );
      const lastContact = last.rows[0]?.last ?? null;
      // Never INITIATE contact with a check-in. "How did the week go?" only makes
      // sense once the coach has actually been talking to the runner — on a fresh
      // or just-reset account (no coach messages yet) it reads as a cold non
      // sequitur. Stay quiet until real coaching (a plan milestone, post-run
      // feedback, an offer) has spoken first; THEN a quiet week re-engages.
      if (!lastContact) return false;
      if (daysSince(lastContact, now) < CONTACT_QUIET_DAYS) return false;

      // GATE 3 + 4 — per-tool cooldown, escalated by a silence budget. Pull the
      // last few check-in actions; if the most recent two drew no reply, require
      // the longer back-off gap before asking again.
      const actions = await pool.query<{ id: string; created_at: Date }>(
        `SELECT id, created_at FROM coach_actions
         WHERE user_id = $1 AND tool = 'weekly_checkin'
         ORDER BY created_at DESC LIMIT $2`,
        [userId, SILENCE_BUDGET],
      );
      let unansweredStreak = 0;
      for (const a of actions.rows) {
        const reply = await pool.query(
          `SELECT 1 FROM coach_messages
           WHERE user_id = $1 AND role = 'user' AND created_at > $2
           LIMIT 1`,
          [userId, a.created_at],
        );
        if ((reply.rowCount ?? 0) > 0) break; // a reply resets the streak
        unansweredStreak += 1;
      }
      const effectiveCooldown =
        unansweredStreak >= SILENCE_BUDGET ? SILENCE_BACKOFF_DAYS : cooldownDays;
      const lastAction = actions.rows[0]?.created_at ?? null;
      if (lastAction && daysSince(lastAction, now) < effectiveCooldown) {
        return false;
      }

      // FIRE.
      const actionId = await recordCoachAction(userId, {
        tool: "weekly_checkin",
        tier: 0,
        status: "applied",
        reason: lastContact
          ? `${daysSince(lastContact, now).toFixed(0)}d since last coach contact; silence streak ${unansweredStreak}`
          : "no prior coach contact",
        params: { silenceStreak: unansweredStreak, cooldownDays: effectiveCooldown, frequency: freq },
      });
      await addCoachMessage(userId, "coach", CHECKIN_MESSAGE, null, null, actionId);
      return true;
    } catch {
      return false; // best-effort; never break a page load
    }
  });
  return result ?? false;
}
