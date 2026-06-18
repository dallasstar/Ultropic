// Phase 3 — the single source of truth for flipping plan mode (structured ↔
// flexible). Shared by the dashboard route AND the in-chat switch_plan_mode tool
// so the flexible-offer's "just say the word here" actually works in the thread,
// with identical audit + regen semantics in both places.

import { recordCoachAction } from "@/lib/coach/agent";
import { policyForTool } from "@/lib/coach/action-policy";
import {
  getTrainingConfigurationByUserId,
  isPlannableConfiguration,
  setPlanMode,
} from "@/lib/dashboard/user-settings";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";

export type PlanMode = "structured" | "flexible";

export type SwitchPlanModeResult =
  | { ok: true; mode: PlanMode; unchanged: boolean }
  | { ok: false; error: string };

/**
 * Switch the runner's plan mode. Validates the config is plannable, no-ops if
 * already in that mode, otherwise sets the mode, logs a tier-2 coach_action with
 * a before-snapshot, and regenerates the plan in the background (flexible →
 * light maintenance hold; structured → the full goal-paced rebuild).
 */
export async function switchPlanMode(
  userId: string,
  mode: PlanMode,
): Promise<SwitchPlanModeResult> {
  const training = await getTrainingConfigurationByUserId(userId);
  if (!training || !isPlannableConfiguration(training)) {
    return { ok: false, error: "Set up your training first." };
  }
  if (training.planMode === mode) {
    return { ok: true, mode, unchanged: true };
  }

  await setPlanMode(userId, mode);
  await recordCoachAction(userId, {
    tool: "switch_plan_mode",
    tier: 2,
    status: "applied",
    reason:
      mode === "flexible"
        ? "Switched to flexible mode — lighter, optional sessions while life is busy."
        : "Switched back to structured training.",
    params: {
      mode,
      policy: await policyForTool(userId, "switch_plan_mode", {
        reason: mode === "flexible" ? "flexible_off_ramp" : "structured_regeneration",
      }),
    },
    beforeSnapshot: { planMode: training.planMode },
  });
  await regeneratePlanInBackground(userId);

  return { ok: true, mode, unchanged: false };
}
