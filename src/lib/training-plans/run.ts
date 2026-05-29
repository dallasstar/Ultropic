import { getTrainingConfigurationByUserId } from "@/lib/dashboard/user-settings";
import {
  deleteFutureUltropicWorkoutsFromIntervals,
  pushTrainingPlanWorkoutsToIntervals,
} from "@/lib/intervals/calendar";
import { syncIntervalsData } from "@/lib/intervals/sync";
import { generateTrainingPlan } from "@/lib/training-plans/generate";
import { buildAthleteHistorySummary } from "@/lib/training-plans/history-summary";
import {
  getFutureTrainingPlanWorkoutsByUserId,
  getLatestTrainingPlanByUserId,
  markTrainingPlanGenerating,
  markTrainingPlanGenerationFailed,
  markTrainingPlanPushed,
  markTrainingPlanPushFailed,
  replaceTrainingPlan,
} from "@/lib/training-plans/store";

/**
 * Runs the full plan lifecycle for a plan that has already been enqueued:
 * generate via OpenAI, persist, then sync to the Intervals.icu calendar.
 *
 * This is intended to be scheduled with `after()` so it runs outside the
 * request/response cycle. It never throws — every failure is recorded on the
 * plan row so the UI can surface it and offer a retry.
 */
export async function runPlanGeneration(userId: string, planId: string) {
  try {
    await markTrainingPlanGenerating(planId);

    const training = await getTrainingConfigurationByUserId(userId);
    if (!training) {
      throw new Error(
        "Training configuration is missing. Complete it before generating a plan.",
      );
    }

    // Refresh Intervals.icu history so the plan is calibrated to current data.
    // syncIntervalsData never throws; generation proceeds even if it fails.
    await syncIntervalsData(userId, { force: true });

    // Capture the existing plan (for revision context) and its future calendar
    // workouts (so we can clean stale events) before we overwrite them.
    const [existingPlan, futureWorkoutsToDelete, historySummary] =
      await Promise.all([
        getLatestTrainingPlanByUserId(userId),
        getFutureTrainingPlanWorkoutsByUserId(userId),
        buildAthleteHistorySummary(userId),
      ]);

    const generatedPlan = await generateTrainingPlan({
      userId,
      training,
      existingPlan,
      historySummary,
    });

    const storedPlan = await replaceTrainingPlan({
      planId,
      userId,
      openaiResponseId: generatedPlan.responseId,
      vectorStoreId: generatedPlan.vectorStoreId,
      workouts: generatedPlan.workouts,
    });

    // Generation succeeded and the plan is saved. A failure from here on is a
    // sync problem, not a generation problem, so it gets its own status.
    try {
      await deleteFutureUltropicWorkoutsFromIntervals({
        userId,
        workouts: futureWorkoutsToDelete,
      });
      const eventIdsByExternalId = await pushTrainingPlanWorkoutsToIntervals({
        userId,
        workouts: storedPlan.workouts,
      });
      await markTrainingPlanPushed(storedPlan.plan.id, eventIdsByExternalId);
    } catch (pushError) {
      const message =
        pushError instanceof Error
          ? pushError.message
          : "Failed to push the training plan to Intervals.icu.";
      await markTrainingPlanPushFailed(planId, message);
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to generate the training plan.";
    await markTrainingPlanGenerationFailed(planId, message);
  }
}
