import { after, NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
  isPlannableConfiguration,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";
import { todayInTimeZone } from "@/lib/time";
import {
  resolveStructuredStart,
  type StartChoice,
} from "@/lib/training-plans/free-start";
import { evaluateAvailabilityFeasibility } from "@/lib/training-plans/availability-feasibility";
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
    structuredStartDate: plan.plan.structuredStartDate,
    phaseStrategySummary: plan.plan.phaseStrategySummary,
    availabilityStatus: plan.plan.availabilityStatus,
    availabilityMessage:
      typeof plan.plan.availabilityAudit?.userMessage === "string"
        ? plan.plan.availabilityAudit.userMessage
        : null,
    workouts: plan.workouts.map((workout) => ({
      date: workout.date,
      description: workout.description,
    })),
  };
}

function parseStartChoice(value: unknown): StartChoice | null {
  return value === "today" || value === "tomorrow" || value === "next_monday"
    ? value
    : null;
}

export async function POST(request: Request) {
  const session = await requireSession();

  // Full plan generation spends OpenAI tokens — entitled users only.
  const gate = await apiEntitlementGate(session.user.id);
  if (gate) return gate;

  const training = await getTrainingConfigurationByUserId(session.user.id);
  if (!training || !isPlannableConfiguration(training)) {
    return NextResponse.json(
      {
        error:
          "Complete your training configuration before generating a plan.",
      },
      { status: 400 },
    );
  }
  const feasibility = evaluateAvailabilityFeasibility(training, {
    currentWeeklyKm: training.reportedWeeklyVolumeKm,
    currentWeeklyDurationMin: training.reportedWeeklyDurationMin,
  });
  if (feasibility.status === "infeasible") {
    return NextResponse.json({ error: feasibility.userMessage }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as
    | Record<string, unknown>
    | null;
  const startChoice = parseStartChoice(body?.start);
  const structuredStartDate = startChoice
    ? resolveStructuredStart(
        todayInTimeZone(await getUserTimezone(session.user.id)),
        startChoice,
      )
    : undefined;

  const { planId, alreadyInFlight } = await enqueuePlan(session.user.id, {
    structuredStartDate,
  });
  if (!alreadyInFlight) {
    after(() => runPlanGeneration(session.user.id, planId));
  }

  const plan = await getLatestTrainingPlanByUserId(session.user.id);

  return NextResponse.json({
    alreadyInFlight,
    trainingPlan: toPublicTrainingPlan(plan),
  });
}
