import { NextResponse } from "next/server";

import {
  getTrainingConfigurationByUserId,
  upsertTrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import {
  deleteFutureUltropicWorkoutsFromIntervals,
  pushTrainingPlanWorkoutsToIntervals,
} from "@/lib/intervals/calendar";
import { requireSession } from "@/lib/session";
import { generateTrainingPlan } from "@/lib/training-plans/generate";
import {
  createTrainingPlan,
  getFutureTrainingPlanWorkoutsByUserId,
  getLatestTrainingPlanByUserId,
  markTrainingPlanPushed,
  markTrainingPlanPushFailed,
  replaceTrainingPlan,
  type StoredTrainingPlanWithWorkouts,
} from "@/lib/training-plans/store";

const DISTANCE_UNITS = new Set(["km", "mi"] as const);
const ELEVATION_UNITS = new Set(["m", "ft"] as const);
const SURFACES = new Set([
  "technical_trail",
  "runnable_trail",
  "pavement",
] as const);

function parseNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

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
    workouts: plan.workouts.map((workout) => ({
      date: workout.date,
      description: workout.description,
    })),
  };
}

function parseSplitMinutes(hours: unknown, minutes: unknown) {
  const hoursValue =
    typeof hours === "number" && Number.isInteger(hours) && hours >= 0
      ? hours
      : typeof hours === "string" && hours.trim() !== ""
        ? Number.parseInt(hours, 10)
        : 0;
  const minutesValue =
    typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 0
      ? minutes
      : typeof minutes === "string" && minutes.trim() !== ""
        ? Number.parseInt(minutes, 10)
        : 0;

  if (
    !Number.isFinite(hoursValue) ||
    !Number.isFinite(minutesValue) ||
    hoursValue < 0 ||
    minutesValue < 0 ||
    minutesValue > 59
  ) {
    return null;
  }

  return hoursValue * 60 + minutesValue;
}

function parseRaceTime(value: unknown) {
  if (typeof value !== "string") {
    return null;
  }

  const match = value.trim().match(/^(\d+):([0-5]\d)$/);
  if (!match) {
    return null;
  }

  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);

  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return null;
  }

  return hours * 60 + minutes;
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
      raceDate: training?.raceDate ?? "",
    },
    trainingPlan: toPublicTrainingPlan(trainingPlan),
  });
}

export async function PUT(request: Request) {
  const session = await requireSession();
  const payload = (await request.json().catch(() => null)) as
    | Record<string, unknown>
    | null;

  const goalsDescription =
    typeof payload?.goalsDescription === "string"
      ? payload.goalsDescription.trim()
      : "";
  const targetDistance = parseNumber(payload?.targetDistance);
  const targetElevationGain = parseNumber(payload?.targetElevationGain);
  const targetRaceTimeMinutes =
    payload?.targetRaceTime !== undefined
      ? parseRaceTime(payload.targetRaceTime)
      : parseSplitMinutes(
          payload?.targetRaceTimeHours,
          payload?.targetRaceTimeMinutes,
        );
  const targetDistanceUnit =
    typeof payload?.targetDistanceUnit === "string" &&
    DISTANCE_UNITS.has(payload.targetDistanceUnit as "km" | "mi")
      ? (payload.targetDistanceUnit as "km" | "mi")
      : null;
  const targetElevationUnit =
    typeof payload?.targetElevationUnit === "string" &&
    ELEVATION_UNITS.has(payload.targetElevationUnit as "m" | "ft")
      ? (payload.targetElevationUnit as "m" | "ft")
      : null;
  const targetSurface =
    typeof payload?.targetSurface === "string" &&
    SURFACES.has(
      payload.targetSurface as "technical_trail" | "runnable_trail" | "pavement",
    )
      ? (payload.targetSurface as "technical_trail" | "runnable_trail" | "pavement")
      : null;
  const raceDate =
    typeof payload?.raceDate === "string" && payload.raceDate
      ? payload.raceDate
      : null;

  if (
    !goalsDescription ||
    targetDistance === null ||
    targetDistance <= 0 ||
    !targetDistanceUnit ||
    targetElevationGain === null ||
    targetElevationGain < 0 ||
    !targetElevationUnit ||
    targetRaceTimeMinutes === null ||
    targetRaceTimeMinutes <= 0 ||
    !targetSurface ||
    !raceDate
  ) {
    return NextResponse.json(
      {
        error:
          "Please complete every training configuration field. Use HH:MM for target race time.",
      },
      { status: 400 },
    );
  }

  const training = await upsertTrainingConfiguration(session.user.id, {
    goalsDescription,
    targetDistance,
    targetDistanceUnit,
    targetElevationGain,
    targetElevationUnit,
    targetRaceTimeMinutes,
    targetSurface,
    raceDate,
  });

  let planId: string | null = null;
  let storedPlan: StoredTrainingPlanWithWorkouts | null = null;
  try {
    const [existingPlan, futureWorkoutsToDelete] = await Promise.all([
      getLatestTrainingPlanByUserId(session.user.id),
      getFutureTrainingPlanWorkoutsByUserId(session.user.id),
    ]);
    const generatedPlan = await generateTrainingPlan({
      userId: session.user.id,
      training,
      existingPlan,
    });
    storedPlan = existingPlan
      ? await replaceTrainingPlan({
          planId: existingPlan.plan.id,
          userId: session.user.id,
          openaiResponseId: generatedPlan.responseId,
          vectorStoreId: generatedPlan.vectorStoreId,
          workouts: generatedPlan.workouts,
        })
      : await createTrainingPlan({
          userId: session.user.id,
          openaiResponseId: generatedPlan.responseId,
          vectorStoreId: generatedPlan.vectorStoreId,
          workouts: generatedPlan.workouts,
        });
    planId = storedPlan.plan.id;

    await deleteFutureUltropicWorkoutsFromIntervals({
      userId: session.user.id,
      workouts: futureWorkoutsToDelete,
    });

    const eventIdsByExternalId = await pushTrainingPlanWorkoutsToIntervals({
      userId: session.user.id,
      workouts: storedPlan.workouts,
    });
    await markTrainingPlanPushed(storedPlan.plan.id, eventIdsByExternalId);
    storedPlan.plan.status = "pushed";
    storedPlan.plan.updatedAt = new Date();
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to generate and push the training plan.";
    if (planId) {
      await markTrainingPlanPushFailed(planId, message);
    }
    return NextResponse.json(
      {
        error: `Training preferences were saved, but the training plan could not be completed: ${message}`,
      },
      { status: 502 },
    );
  }

  return NextResponse.json({
    training: {
      goalsDescription: training.goalsDescription ?? "",
      targetDistance: training.targetDistance ?? "",
      targetDistanceUnit: training.targetDistanceUnit ?? "km",
      targetElevationGain: training.targetElevationGain ?? "",
      targetElevationUnit: training.targetElevationUnit ?? "m",
      targetRaceTime: formatRaceTime(training.targetRaceTimeMinutes),
      targetSurface: training.targetSurface ?? "",
      raceDate: training.raceDate ?? "",
    },
    trainingPlan: toPublicTrainingPlan(storedPlan),
  });
}
