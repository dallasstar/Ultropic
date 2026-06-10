import { after, NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import {
  getTrainingConfigurationByUserId,
  isTrainingConfigurationComplete,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";
import { runPlanGeneration } from "@/lib/training-plans/run";
import {
  enqueuePlan,
  getLatestTrainingPlanByUserId,
  type StoredTrainingPlanWithWorkouts,
} from "@/lib/training-plans/store";

function toPublicTrainingPlan(plan: StoredTrainingPlanWithWorkouts | null) {
  if (!plan) {
    return null;
  }

  return {
    id: plan.plan.id,
    status: plan.plan.status,
    updatedAt: plan.plan.updatedAt.toISOString(),
    requestedAt: plan.plan.requestedAt?.toISOString() ?? null,
    generationError: plan.plan.generationError,
    pushError: plan.plan.pushError,
    workouts: plan.workouts.map((workout) => ({
      date: workout.date,
      description: workout.description,
    })),
  };
}

export async function POST() {
  const session = await requireSession();

  // Full plan generation spends OpenAI tokens — entitled users only.
  const gate = await apiEntitlementGate(session.user.id);
  if (gate) return gate;

  const training = await getTrainingConfigurationByUserId(session.user.id);
  if (!training || !isTrainingConfigurationComplete(training)) {
    return NextResponse.json(
      {
        error:
          "Complete your training configuration before generating a plan.",
      },
      { status: 400 },
    );
  }

  const { planId, alreadyInFlight } = await enqueuePlan(session.user.id);
  if (!alreadyInFlight) {
    after(() => runPlanGeneration(session.user.id, planId));
  }

  const plan = await getLatestTrainingPlanByUserId(session.user.id);

  return NextResponse.json({
    alreadyInFlight,
    trainingPlan: toPublicTrainingPlan(plan),
  });
}
