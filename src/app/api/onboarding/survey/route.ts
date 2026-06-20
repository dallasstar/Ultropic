import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { requireSession } from "@/lib/session";
import {
  setupTraining,
  type Ambition,
  type Surface,
  type SetupTrainingInput,
} from "@/lib/training-plans/setup";
import type {
  ReadinessHardEffortFrequency,
  ReadinessTrailVertExposure,
} from "@/lib/training-plans/readiness";

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

export async function POST(request: Request) {
  const session = await requireSession();
  const userId = session.user.id;

  // Plan generation spends OpenAI tokens — entitled users only.
  const gate = await apiEntitlementGate(userId);
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // Coerce the form fields; setupTraining validates + clamps (single source of
  // truth shared with the coach's set_up_training tool).
  const input: SetupTrainingInput = {
    goalType: body.goalType === "race" ? "race" : "general",
    priorityRaceDistanceKm: num(body.priorityDistanceKm) ?? 0,
    ambition: body.ambition as Ambition,
    availableDays: Array.isArray(body.availableDays)
      ? body.availableDays.filter((d): d is string => typeof d === "string")
      : [],
    preferredLongRunDay:
      typeof body.preferredLongRunDay === "string" ? body.preferredLongRunDay : null,
    weeklyVolumeKm: num(body.weeklyVolumeKm),
    useDeviceVolume: body.useDeviceVolume === true,
    confirmUnusualVolume: body.confirmUnusualVolume === true,
    weeklyDurationMin: num(body.weeklyDurationMin),
    useDeviceDuration: body.useDeviceDuration === true,
    zone2PaceSPerKm: num(body.zone2PaceSeconds),
    useDevicePace: body.useDevicePace === true,
    surface: (body.surface as Surface) ?? null,
    elevationGainM: num(body.elevationGainM),
    goalsDescription:
      typeof body.goalsDescription === "string" ? body.goalsDescription : null,
    raceDistanceKm: num(body.raceDistanceKm),
    raceTargetTimeMinutes: num(body.raceTargetTimeMinutes),
    raceDate: typeof body.raceDate === "string" ? body.raceDate : null,
    readinessHardEffortFrequency:
      typeof body.readinessHardEffortFrequency === "string"
        ? (body.readinessHardEffortFrequency as ReadinessHardEffortFrequency)
        : null,
    readinessRecentLongRunKm: num(body.readinessRecentLongRunKm),
    readinessTrailVertExposure:
      typeof body.readinessTrailVertExposure === "string"
        ? (body.readinessTrailVertExposure as ReadinessTrailVertExposure)
        : null,
    readinessHasNiggle:
      typeof body.readinessHasNiggle === "boolean" ? body.readinessHasNiggle : null,
    startChoice:
      body.start === "today" || body.start === "next_monday" ? body.start : "tomorrow",
  };

  const result = await setupTraining(userId, input);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code, volumeSanity: result.volumeSanity },
      { status: result.code === "weekly_volume_unusual" ? 409 : 400 },
    );
  }

  return NextResponse.json({ ok: true });
}
