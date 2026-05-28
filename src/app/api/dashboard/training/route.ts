import { NextResponse } from "next/server";

import {
  getTrainingConfigurationByUserId,
  upsertTrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";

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

function parseMinutes(hours: unknown, minutes: unknown) {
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

export async function GET() {
  const session = await requireSession();
  const training = await getTrainingConfigurationByUserId(session.user.id);

  return NextResponse.json({
    training: {
      goalsDescription: training?.goalsDescription ?? "",
      targetDistance: training?.targetDistance ?? "",
      targetDistanceUnit: training?.targetDistanceUnit ?? "km",
      targetElevationGain: training?.targetElevationGain ?? "",
      targetElevationUnit: training?.targetElevationUnit ?? "m",
      targetRaceTimeHours:
        training?.targetRaceTimeMinutes !== null &&
        training?.targetRaceTimeMinutes !== undefined
          ? Math.floor(training.targetRaceTimeMinutes / 60)
          : "",
      targetRaceTimeMinutes:
        training?.targetRaceTimeMinutes !== null &&
        training?.targetRaceTimeMinutes !== undefined
          ? training.targetRaceTimeMinutes % 60
          : "",
      targetSurface: training?.targetSurface ?? "",
      raceDate: training?.raceDate ?? "",
    },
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
  const targetRaceTimeMinutes = parseMinutes(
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
      { error: "Please complete every training configuration field." },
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

  return NextResponse.json({
    training: {
      goalsDescription: training.goalsDescription ?? "",
      targetDistance: training.targetDistance ?? "",
      targetDistanceUnit: training.targetDistanceUnit ?? "km",
      targetElevationGain: training.targetElevationGain ?? "",
      targetElevationUnit: training.targetElevationUnit ?? "m",
      targetRaceTimeHours:
        training.targetRaceTimeMinutes !== null
          ? Math.floor(training.targetRaceTimeMinutes / 60)
          : "",
      targetRaceTimeMinutes:
        training.targetRaceTimeMinutes !== null
          ? training.targetRaceTimeMinutes % 60
          : "",
      targetSurface: training.targetSurface ?? "",
      raceDate: training.raceDate ?? "",
    },
  });
}
