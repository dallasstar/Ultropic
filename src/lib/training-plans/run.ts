import { postPlanMilestone } from "@/lib/coach/plan-milestone";
import { startTrial } from "@/lib/billing/store";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { syncIntervalsData } from "@/lib/intervals/sync";
import { withUserLock } from "@/lib/locks";
import { todayInTimeZone } from "@/lib/time";
import {
  buildMacroPlan,
  resolveEffectiveStructuredStart,
} from "@/lib/training-plans/generate-macro";
import {
  getTrainingPlanById,
  markTrainingPlanGenerating,
  markTrainingPlanGenerationFailed,
  markTrainingPlanPushFailed,
} from "@/lib/training-plans/store";
import { detailWindow, publishWindow } from "@/lib/training-plans/window";

/**
 * Full plan lifecycle for an enqueued plan:
 *   sync history → (re)build the macro periodization → detail the rolling
 *   visible window from macro + actuals → publish/reconcile that window to
 *   Intervals.icu.
 *
 * Non-destructive: macro regen only replaces weeks, and window detailing
 * preserves completed days. Past calendar entries are never touched.
 * Never throws — failures are recorded on the plan row for the UI.
 */
export async function runPlanGeneration(userId: string, planId: string) {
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
      const plan = await getTrainingPlanById(planId, userId);
      if (!plan) {
        throw new Error("Training plan was not found.");
      }
      const today = todayInTimeZone(await getUserTimezone(userId));
      const structuredStartDate = resolveEffectiveStructuredStart(
        today,
        plan.structuredStartDate,
      );

      // Refresh history so both the macro plan and the window are calibrated.
      await syncIntervalsData(userId, { force: true });

      // Rebuild the weekly periodization (no-op skeleton when there is no race;
      // the window then falls back to a rolling base block).
      const macro = await buildMacroPlan(userId, structuredStartDate);
      if (!macro.ok) {
        throw new Error(macro.reason);
      }

      // Detail the visible window from the macro targets + recent actuals.
      await detailWindow(userId, planId, structuredStartDate);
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
