import { after, NextResponse } from "next/server";

import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
  type TrainingConfiguration,
  type WeekdayAbbr,
  upsertTrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";
import { todayInTimeZone } from "@/lib/time";
import {
  resolveStructuredStart,
  type StartChoice,
} from "@/lib/training-plans/free-start";
import {
  macroStartDateForStructuredStart,
  racePlanWeeksFromStart,
} from "@/lib/training-plans/generate-macro";
import { evaluateAvailabilityFeasibility } from "@/lib/training-plans/availability-feasibility";
import { runPlanGeneration } from "@/lib/training-plans/run";
import {
  enqueuePlan,
  getLatestTrainingPlanByUserId,
  type StoredTrainingPlanWithWorkouts,
} from "@/lib/training-plans/store";

const DISTANCE_UNITS = new Set(["km", "mi"] as const);
const ELEVATION_UNITS = new Set(["m", "ft"] as const);
const SURFACES = new Set([
  "technical_trail",
  "runnable_trail",
  "pavement",
] as const);
const AMBITIONS = new Set([
  "finish",
  "finish_strong",
  "personal_best",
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

function parseStartChoice(value: unknown): StartChoice | null {
  return value === "today" || value === "tomorrow" || value === "next_monday"
    ? value
    : null;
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
  const raceAmbition =
    typeof payload?.raceAmbition === "string" &&
    AMBITIONS.has(
      payload.raceAmbition as "finish" | "finish_strong" | "personal_best",
    )
      ? (payload.raceAmbition as "finish" | "finish_strong" | "personal_best")
      : null;
  const raceDate =
    typeof payload?.raceDate === "string" && payload.raceDate
      ? payload.raceDate
      : null;
  const startChoice = parseStartChoice(payload?.start);
  const preferredLongRunDay: WeekdayAbbr | null =
    typeof payload?.preferredLongRunDay === "string" &&
    ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].includes(
      payload.preferredLongRunDay,
    )
      ? (payload.preferredLongRunDay as WeekdayAbbr)
      : null;

  if (
    !goalsDescription ||
    targetDistance === null ||
    targetDistance <= 0 ||
    !targetDistanceUnit ||
    (targetElevationGain !== null && targetElevationGain < 0) ||
    (targetElevationGain !== null && !targetElevationUnit) ||
    targetRaceTimeMinutes === null ||
    targetRaceTimeMinutes <= 0 ||
    !targetSurface ||
    !raceAmbition ||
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

  const currentTraining = await getTrainingConfigurationByUserId(session.user.id);
  const today = todayInTimeZone(await getUserTimezone(session.user.id));
  const candidateStructuredStart = startChoice
    ? resolveStructuredStart(today, startChoice)
    : today;
  const horizon = racePlanWeeksFromStart(
    macroStartDateForStructuredStart(candidateStructuredStart),
    raceDate,
  );
  if (!horizon.ok) {
    return NextResponse.json({ error: horizon.reason }, { status: 400 });
  }
  const candidateTraining = {
    ...(currentTraining ?? {}),
    goalsDescription,
    targetDistance,
    targetDistanceUnit,
    targetElevationGain,
    targetElevationUnit: targetElevationGain !== null ? targetElevationUnit : null,
    targetRaceTimeMinutes,
    targetSurface,
    raceAmbition,
    raceDate,
    preferredLongRunDay,
    priorityRaceDistanceKm: targetDistanceUnit === "mi" ? targetDistance * 1.609344 : targetDistance,
    availableDays: currentTraining?.availableDays ?? null,
    goalType: "race",
  } as TrainingConfiguration;
  const feasibility = evaluateAvailabilityFeasibility(candidateTraining, {
    currentWeeklyKm: currentTraining?.reportedWeeklyVolumeKm ?? null,
    currentWeeklyDurationMin: currentTraining?.reportedWeeklyDurationMin ?? null,
  });
  if (feasibility.status === "infeasible") {
    return NextResponse.json({ error: feasibility.userMessage }, { status: 400 });
  }

  const training = await upsertTrainingConfiguration(session.user.id, {
    goalsDescription,
    targetDistance,
    targetDistanceUnit,
    targetElevationGain,
    targetElevationUnit: targetElevationGain !== null ? targetElevationUnit : null,
    targetRaceTimeMinutes,
    targetSurface,
    raceAmbition,
    raceDate,
    preferredLongRunDay,
  });

  const trainingResponse = {
    goalsDescription: training.goalsDescription ?? "",
    targetDistance: training.targetDistance ?? "",
    targetDistanceUnit: training.targetDistanceUnit ?? "km",
    targetElevationGain: training.targetElevationGain ?? "",
    targetElevationUnit: training.targetElevationUnit ?? "m",
    targetRaceTime: formatRaceTime(training.targetRaceTimeMinutes),
    targetSurface: training.targetSurface ?? "",
    raceAmbition: training.raceAmbition ?? "",
    raceDate: training.raceDate ?? "",
    preferredLongRunDay: training.preferredLongRunDay ?? "",
  };

  // Onboarding saves the config across steps without generating yet; the
  // final step triggers generation via the regenerate endpoint.
  if (payload?.skipGenerate === true) {
    const existing = await getLatestTrainingPlanByUserId(session.user.id);
    return NextResponse.json({
      training: trainingResponse,
      trainingPlan: toPublicTrainingPlan(existing),
    });
  }

  // Queue generation and run it in the background so the request returns
  // immediately. The client polls GET for the plan status.
  const structuredStartDate = startChoice
    ? resolveStructuredStart(today, startChoice)
    : undefined;
  const { planId, alreadyInFlight } = await enqueuePlan(session.user.id, {
    structuredStartDate,
  });
  if (!alreadyInFlight) {
    after(() => runPlanGeneration(session.user.id, planId));
  }

  const queuedPlan = await getLatestTrainingPlanByUserId(session.user.id);

  return NextResponse.json({
    training: {
      goalsDescription: training.goalsDescription ?? "",
      targetDistance: training.targetDistance ?? "",
      targetDistanceUnit: training.targetDistanceUnit ?? "km",
      targetElevationGain: training.targetElevationGain ?? "",
      targetElevationUnit: training.targetElevationUnit ?? "m",
      targetRaceTime: formatRaceTime(training.targetRaceTimeMinutes),
      targetSurface: training.targetSurface ?? "",
      raceAmbition: training.raceAmbition ?? "",
      raceDate: training.raceDate ?? "",
      preferredLongRunDay: training.preferredLongRunDay ?? "",
    },
    trainingPlan: toPublicTrainingPlan(queuedPlan),
  });
}
