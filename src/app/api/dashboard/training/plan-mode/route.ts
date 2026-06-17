import { after, NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { recordCoachAction } from "@/lib/coach/agent";
import {
  getTrainingConfigurationByUserId,
  isPlannableConfiguration,
  setPlanMode,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";
import { runPlanGeneration } from "@/lib/training-plans/run";
import { enqueuePlan } from "@/lib/training-plans/store";

// Toggle the off-ramp. Switching to flexible is one tap (low-friction by design —
// it exists to keep a busy runner training instead of quitting). Both directions
// regenerate the plan: flexible suspends the ramp to a light maintenance hold;
// structured rebuilds the goal-paced plan. The switch is logged to coach_actions.
export async function POST(request: Request) {
  const session = await requireSession();
  const userId = session.user.id;

  const gate = await apiEntitlementGate(userId);
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as { mode?: string } | null;
  const mode =
    body?.mode === "flexible" ? "flexible" : body?.mode === "structured" ? "structured" : null;
  if (!mode) {
    return NextResponse.json(
      { error: "mode must be 'structured' or 'flexible'." },
      { status: 400 },
    );
  }

  const training = await getTrainingConfigurationByUserId(userId);
  if (!training || !isPlannableConfiguration(training)) {
    return NextResponse.json(
      { error: "Set up your training first." },
      { status: 400 },
    );
  }
  if (training.planMode === mode) {
    return NextResponse.json({ planMode: mode, unchanged: true });
  }

  await setPlanMode(userId, mode);
  // Audit (tier 2 — it regenerates the plan). Applied immediately: switching to
  // flexible is one-tap; the client confirms before switching back to structured.
  await recordCoachAction(userId, {
    tool: "switch_plan_mode",
    tier: 2,
    status: "applied",
    reason:
      mode === "flexible"
        ? "Switched to flexible mode — lighter, optional sessions while life is busy."
        : "Switched back to structured training.",
    params: { mode },
    beforeSnapshot: { planMode: training.planMode },
  });

  const { planId, alreadyInFlight } = await enqueuePlan(userId);
  if (!alreadyInFlight) {
    after(() => runPlanGeneration(userId, planId));
  }

  return NextResponse.json({ planMode: mode, regenerating: !alreadyInFlight });
}
