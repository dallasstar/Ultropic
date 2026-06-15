import { after, NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import {
  markOnboardingCompleted,
  setTrainingConfigSurveyFields,
  upsertOnboardingInputs,
  upsertTrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";
import { runPlanGeneration } from "@/lib/training-plans/run";
import { enqueuePlan } from "@/lib/training-plans/store";

type Ambition = "finish" | "finish_strong" | "personal_best";
type Surface = "technical_trail" | "runnable_trail" | "pavement";

const AMBITIONS = new Set<Ambition>(["finish", "finish_strong", "personal_best"]);
const SURFACES = new Set<Surface>(["technical_trail", "runnable_trail", "pavement"]);
const DAYS = new Set(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
const PRIORITY_DISTANCES = new Set([5, 10, 21.1, 42.2, 50]);

// Sane bounds so a fat-fingered entry can't drive an absurd ramp before device
// data can correct it (reconcile.ts trusts the number at plan-creation time).
const VOLUME_MAX_KM = 250;
const PACE_MIN_S = 180; // 3:00 / km
const PACE_MAX_S = 900; // 15:00 / km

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

  const goalType = body.goalType === "race" ? "race" : body.goalType === "general" ? "general" : null;
  const ambition = AMBITIONS.has(body.ambition as Ambition) ? (body.ambition as Ambition) : null;
  const priorityRaceDistanceKm = num(body.priorityDistanceKm);
  const availableDays = Array.isArray(body.availableDays)
    ? body.availableDays.filter((d): d is string => typeof d === "string" && DAYS.has(d))
    : [];
  // Free-text goal notes (optional). Empty → null so we preserve any prior note
  // rather than wiping it; capped so a pasted essay can't bloat the prompt.
  const goalsDescription =
    typeof body.goalsDescription === "string" && body.goalsDescription.trim()
      ? body.goalsDescription.trim().slice(0, 1000)
      : null;

  if (
    !goalType ||
    !ambition ||
    priorityRaceDistanceKm == null ||
    !PRIORITY_DISTANCES.has(priorityRaceDistanceKm) ||
    availableDays.length < 1
  ) {
    return NextResponse.json(
      { error: "Please answer all the questions." },
      { status: 400 },
    );
  }

  // Volume + pace: device-read (stored as a null self-report so the engine reads
  // the device) or a self-reported value, clamped to a sane range.
  const useDeviceVolume = body.useDeviceVolume === true;
  let weeklyVolumeKm: number | null = null;
  if (!useDeviceVolume) {
    const v = num(body.weeklyVolumeKm);
    if (v == null || v < 0) {
      return NextResponse.json({ error: "Enter your weekly distance." }, { status: 400 });
    }
    weeklyVolumeKm = Math.min(v, VOLUME_MAX_KM);
  }

  const useDevicePace = body.useDevicePace === true;
  let zone2PaceSPerKm: number | null = null;
  if (!useDevicePace && body.zone2PaceSeconds != null) {
    const p = num(body.zone2PaceSeconds);
    if (p != null) zone2PaceSPerKm = Math.max(PACE_MIN_S, Math.min(Math.round(p), PACE_MAX_S));
  }

  // Optional concrete race (race goal only).
  const raceDistanceKm = num(body.raceDistanceKm);
  const raceElevationGainM = num(body.raceElevationGainM);
  const raceSurface = SURFACES.has(body.raceSurface as Surface) ? (body.raceSurface as Surface) : null;
  const raceTargetTimeMinutes = num(body.raceTargetTimeMinutes);
  const raceDate =
    typeof body.raceDate === "string" && body.raceDate ? body.raceDate : null;
  const hasRace = goalType === "race" && raceDistanceKm != null && raceDistanceKm > 0 && raceDate != null;

  await upsertOnboardingInputs(userId, {
    goalType,
    priorityRaceDistanceKm,
    ambition,
    availableDays,
    weeklyVolumeKm,
    weeklyVolumeKmSource: useDeviceVolume ? "device" : "self_reported",
    zone2PaceSPerKm,
    zone2PaceSource: useDevicePace ? "device" : zone2PaceSPerKm != null ? "self_reported" : null,
    upcomingRaceDistanceKm: hasRace ? raceDistanceKm : null,
    upcomingRaceElevationGainM: hasRace ? raceElevationGainM : null,
    upcomingRaceSurface: hasRace ? raceSurface : null,
    upcomingRaceTargetTimeMinutes: hasRace ? raceTargetTimeMinutes : null,
    upcomingRaceDate: hasRace ? raceDate : null,
  });

  // Mirror the plan-relevant fields into training_configurations.
  await setTrainingConfigSurveyFields(userId, {
    goalType,
    priorityRaceDistanceKm,
    availableDays,
    raceAmbition: ambition,
    goalsDescription,
  });
  if (hasRace) {
    await upsertTrainingConfiguration(userId, {
      goalsDescription: goalsDescription ?? `${Math.round(raceDistanceKm)} km race`,
      targetDistance: raceDistanceKm,
      targetDistanceUnit: "km",
      targetElevationGain: raceElevationGainM ?? 0,
      targetElevationUnit: "m",
      targetRaceTimeMinutes: raceTargetTimeMinutes,
      targetSurface: raceSurface,
      raceAmbition: ambition,
      raceDate,
    });
  }

  // Decouple onboarding-done from plan-gen success: mark complete on submit so
  // the nudge dismisses; plan status surfaces via the page empty-states.
  await markOnboardingCompleted(userId);

  const { planId, alreadyInFlight } = await enqueuePlan(userId);
  if (!alreadyInFlight) {
    after(() => runPlanGeneration(userId, planId));
  }

  return NextResponse.json({ ok: true });
}
