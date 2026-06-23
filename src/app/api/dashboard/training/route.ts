import { NextResponse } from "next/server";

import { getTrainingConfigurationByUserId } from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";
import {
  getLatestTrainingPlanByUserId,
  type StoredTrainingPlanWithWorkouts,
} from "@/lib/training-plans/store";

function formatRaceTime(totalMinutes: number | null | undefined) {
  if (totalMinutes === null || totalMinutes === undefined) {
    return "";
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours.toString().padStart(2, "0")}:${minutes
    .toString()
    .padStart(2, "0")}`;
}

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

export async function GET() {
  const session = await requireSession();
  const [training, trainingPlan] = await Promise.all([
    getTrainingConfigurationByUserId(session.user.id),
    getLatestTrainingPlanByUserId(session.user.id),
  ]);

  return NextResponse.json({
    training: {
      goalsDescription: training?.goalsDescription ?? "",
      targetDistance: training?.targetDistance ?? "",
      targetDistanceUnit: training?.targetDistanceUnit ?? "km",
      targetElevationGain: training?.targetElevationGain ?? "",
      targetElevationUnit: training?.targetElevationUnit ?? "m",
      targetRaceTime: formatRaceTime(training?.targetRaceTimeMinutes),
      targetSurface: training?.targetSurface ?? "",
      raceAmbition: training?.raceAmbition ?? "",
      raceDate: training?.raceDate ?? "",
      preferredLongRunDay: training?.preferredLongRunDay ?? "",
    },
    trainingPlan: toPublicTrainingPlan(trainingPlan),
  });
}
