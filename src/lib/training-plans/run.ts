import { postPlanMilestone } from "@/lib/coach/plan-milestone";
import { startTrial } from "@/lib/billing/store";
import { getTrainingConfigurationByUserId } from "@/lib/dashboard/user-settings";
import { syncIntervalsData } from "@/lib/intervals/sync";
import { withUserLock } from "@/lib/locks";
import { applyFreeStartDays } from "@/lib/training-plans/free-start";
import { buildMacroPlan } from "@/lib/training-plans/generate-macro";
import {
  markTrainingPlanGenerating,
  markTrainingPlanGenerationFailed,
  markTrainingPlanPushFailed,
} from "@/lib/training-plans/store";
import { detailWindow, publishWindow } from "@/lib/training-plans/window";

/**
 * Full plan lifecycle for an enqueued plan:
 *   sync history → (re)build the macro periodization → detail the rolling
 *   2-week window from macro + actuals → publish/reconcile that window to
 *   Intervals.icu.
 *
 * Non-destructive: macro regen only replaces weeks, and window detailing
 * preserves completed days. Past calendar entries are never touched.
 * Never throws — failures are recorded on the plan row for the UI.
 */
export async function runPlanGeneration(
  userId: string,
  planId: string,
  // When structured training begins. Days before it are FREE days (the runner's
  // call). Defaults to tomorrow — so the generation day is never a must-do.
  structuredStartDate?: string,
) {
  // Serialize with opportunistic roll-forward so they can't both publish.
  await withUserLock(userId, { blocking: true }, async () => {
    try {
      await markTrainingPlanGenerating(planId);

      // Generating a plan is the aha-moment — start the 14-day trial clock here
      // (idempotent), not at signup, so browsing/onboarding doesn't burn days.
      await startTrial(userId);

      const training = await getTrainingConfigurationByUserId(userId);
      if (!training) {
        throw new Error(
          "Training configuration is missing. Complete it before generating a plan.",
        );
      }

      // Refresh history so both the macro plan and the window are calibrated.
      await syncIntervalsData(userId, { force: true });

      // Rebuild the weekly periodization (no-op skeleton when there is no race;
      // the window then falls back to a rolling base block).
      await buildMacroPlan(userId);

      // Detail the next two weeks from the macro targets + recent actuals.
      await detailWindow(userId, planId);

      // Free-start: blank the day(s) before structured training begins (default:
      // today) to free days, BEFORE the publish below reflects them on the watch.
      await applyFreeStartDays(userId, structuredStartDate);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to generate the training plan.";
      await markTrainingPlanGenerationFailed(planId, message);
      return;
    }

    // The plan content is ready — surface a milestone in the coach thread
    // (best-effort; never fail generation on a message error).
    try {
      await postPlanMilestone(userId, "generated");
    } catch {
      // ignore — a missing milestone message must not fail generation
    }

    // Publishing is a separate failure mode (e.g. Intervals not linked): the
    // plan is saved either way.
    try {
      await publishWindow(userId, planId);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to publish the plan to Intervals.icu.";
      await markTrainingPlanPushFailed(planId, message);
    }
  });
}
