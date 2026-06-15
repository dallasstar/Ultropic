import { postPlanMilestone } from "@/lib/coach/plan-milestone";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
  markPassedRacesCompleted,
  recomputeAnchor,
} from "@/lib/dashboard/user-settings";
import { withUserLock } from "@/lib/locks";
import { todayInTimeZone } from "@/lib/time";
import { extendGeneralPlan } from "@/lib/training-plans/generate-macro";
import {
  getPlanRollState,
  getPlanWeeks,
  type PlanWeek,
} from "@/lib/training-plans/macro-store";
import { runPlanGeneration } from "@/lib/training-plans/run";
import { enqueuePlan } from "@/lib/training-plans/store";

// How close to the plan's end we let it get before appending the next block.
export const EXTEND_LEAD_DAYS = 14;

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}
function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Race day is done once today is strictly past the race date. */
export function racePassed(raceDate: string, today: string): boolean {
  return today > raceDate;
}

/**
 * True when a general plan is within EXTEND_LEAD_DAYS of its final week's end —
 * the cue to append the next block. After an extension the new end is ~12 weeks
 * out, so this stays false until the athlete approaches it again (no re-trigger).
 */
export function shouldExtendGeneralPlan(weeks: PlanWeek[], today: string): boolean {
  if (weeks.length === 0) return false;
  const last = weeks[weeks.length - 1];
  const planEnd = addDays(last.startDate, 6); // last day of the final week
  return today >= addDays(planEnd, -EXTEND_LEAD_DAYS);
}

/**
 * Opportunistic plan-lifecycle maintenance, run on app load alongside
 * maybeRollForward. Two transitions, both heavily guarded and idempotent:
 *
 *   1. A goal race that has been run → switch the goal to general fitness and
 *      build a fresh block, so the athlete always has a next training block.
 *   2. A general plan nearing its end → append another block AFTER the current
 *      final week (never truncating the last two weeks).
 *
 * Plan (re)generation spends OpenAI tokens, so the heavy work only fires at the
 * boundary, under a non-blocking user lock, re-checked after acquiring it.
 * Never throws — failures retry on the next load.
 */
export async function maybeAdvancePlanLifecycle(userId: string): Promise<void> {
  try {
    const state = await getPlanRollState(userId);
    if (!state) return;
    if (state.status === "queued" || state.status === "generating") return;

    const training = await getTrainingConfigurationByUserId(userId);
    if (!training) return;
    const today = todayInTimeZone(await getUserTimezone(userId));

    // Auto-complete any race whose date has passed (A/B/C) so it moves to "Past
    // races" and a passed A stops being an eligible anchor. Cheap, idempotent.
    await markPassedRacesCompleted(userId, today);

    // 1) The anchor A-race has been run → re-anchor to the NEXT planned A if one
    // exists, else fall to general — recomputeAnchor does the promotion/flip —
    // then regenerate. No outer lock: runPlanGeneration takes the (blocking) user
    // lock itself, and wrapping it would deadlock (separate connections);
    // enqueuePlan's in-flight guard serializes concurrent loads to one regen.
    if (training.raceDate && racePassed(training.raceDate, today)) {
      await recomputeAnchor(userId);
      const after = await getTrainingConfigurationByUserId(userId);
      const { planId, alreadyInFlight } = await enqueuePlan(userId);
      if (!alreadyInFlight) {
        await runPlanGeneration(userId, planId);
        await postPlanMilestone(
          userId,
          after?.raceDate ? "re_anchored" : "race_to_general",
        );
      }
      return;
    }

    // 2) General plan nearing its end → append the next block.
    if (!training.raceDate) {
      const weeks = await getPlanWeeks(userId);
      if (!shouldExtendGeneralPlan(weeks, today)) return;
      await withUserLock(userId, { blocking: false }, async () => {
        const fresh = await getPlanWeeks(userId);
        if (!shouldExtendGeneralPlan(fresh, today)) return; // someone else extended
        const res = await extendGeneralPlan(userId);
        if (res.ok) await postPlanMilestone(userId, "extended");
      });
    }
  } catch {
    // Opportunistic background maintenance — ignore failures; retry next load.
  }
}
