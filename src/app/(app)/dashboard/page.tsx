import { getEntitlement } from "@/lib/billing/entitlement";
import {
  getOnboardingInputsByUserId,
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import type { OnboardingInitial } from "@/app/(app)/onboarding-modal";
import {
  getConnectionByUserId,
  getWatchStatus,
  toPublicConnection,
} from "@/lib/intervals/connections";
import { isIOSAppRequest } from "@/lib/mobile/platform";
import { getSyncState, syncIntervalsData } from "@/lib/intervals/sync";
import { requireSession } from "@/lib/session";
import {
  resolveStructuredStart,
  type StartChoice,
} from "@/lib/training-plans/free-start";
import {
  displayModeFor,
  trainingBasisItems,
} from "@/lib/training-plans/display";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { getLatestTrainingPlanByUserId } from "@/lib/training-plans/store";
import { shiftDays, todayInTimeZone } from "@/lib/time";

import DashboardClient, {
  type PlanStatusView,
  type ProfileForm,
} from "./dashboard-client";

const CONNECTION_MESSAGES: Record<string, string> = {
  linked: "Your watch is now connected.",
  linked_limited:
    "Your watch is connected. Automatic reconnection wasn't granted, so you may need to reconnect later.",
  access_denied: "Watch connection was not granted.",
  // Admin-facing: only appears when the environment's OAuth isn't configured.
  intervals_not_configured:
    "Intervals.icu OAuth is not configured on this environment yet.",
  invalid_state: "The connection request expired or was invalid. Please try again.",
  missing_code: "The connection didn't complete. Please try again.",
  link_failed: "We couldn't finish connecting your watch. Please try again.",
  oauth_failed: "The connection returned an error. Please try again.",
};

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

function formatPaceSeconds(s: number | null | undefined) {
  if (s == null || s <= 0) return "";
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, "0")}`;
}

function formatHours(minutes: number | null | undefined) {
  if (minutes == null || minutes < 0) return "";
  return String(Math.round((minutes / 60) * 10) / 10);
}

// The survey auto-fills goals_description with a "21 km race" placeholder when no
// free-text note was given; treat that as empty so the notes box shows clean.
function isPlaceholderGoals(s: string | null | undefined) {
  return s != null && /^\d+(\.\d+)? km race$/.test(s.trim());
}

function startChoiceForPlan(
  today: string,
  structuredStartDate: string | null | undefined,
): StartChoice {
  if (!structuredStartDate || structuredStartDate <= today) return "today";
  if (structuredStartDate === shiftDays(today, 1)) return "tomorrow";
  if (structuredStartDate === resolveStructuredStart(today, "next_monday")) {
    return "next_monday";
  }
  return "tomorrow";
}

function getConnectionMessage(params: { success?: string; error?: string }) {
  if (params.success === "linked" || params.success === "linked_limited") {
    return {
      type: "success" as const,
      text: CONNECTION_MESSAGES[params.success] ?? CONNECTION_MESSAGES.linked,
    };
  }
  if (params.error) {
    return {
      type: "error" as const,
      text:
        CONNECTION_MESSAGES[params.error] ??
        "Something went wrong while connecting your watch.",
    };
  }
  return null;
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ success?: string; error?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const iosApp = await isIOSAppRequest();

  // Just landed back from connecting? Pull a fresh batch up front so the "are
  // your runs coming through?" status reflects reality immediately instead of an
  // empty table mid-sync. Best-effort — never block the page on it.
  if (params.success === "linked" || params.success === "linked_limited") {
    await syncIntervalsData(session.user.id, { force: true }).catch(() => {});
  }

  const [
    connection,
    profile,
    training,
    plan,
    syncState,
    entitlement,
    inputs,
    watchStatus,
    weeks,
  ] = await Promise.all([
    getConnectionByUserId(session.user.id),
    getUserProfileByUserId(session.user.id),
    getTrainingConfigurationByUserId(session.user.id),
    getLatestTrainingPlanByUserId(session.user.id),
    getSyncState(session.user.id),
    getEntitlement(session.user.id),
    getOnboardingInputsByUserId(session.user.id),
    getWatchStatus(session.user.id),
    getPlanWeeks(session.user.id),
  ]);

  const initialProfile: ProfileForm = {
    name: profile?.name ?? session.user.name ?? "",
    email: profile?.email ?? session.user.email ?? "",
    countryCode: profile?.countryCode ?? "SG",
    postalCode: profile?.postalCode ?? "",
    timezone: profile?.timezone ?? "Asia/Singapore",
  };

  const surveyInitial: OnboardingInitial = {
    goalType:
      training?.goalType ?? (training?.raceDate ? "race" : "general"),
    distanceKm: training?.priorityRaceDistanceKm ?? 21.1,
    ambition:
      training?.raceAmbition === "finish" ||
      training?.raceAmbition === "personal_best"
        ? training.raceAmbition
        : "finish_strong",
    availableDays: training?.availableDays ?? [],
    preferredLongRunDay: training?.preferredLongRunDay ?? null,
    weeklyVolumeKm:
      (inputs?.weeklyVolumeRawKm ?? inputs?.weeklyVolumeKm)?.toString() ?? "",
    weeklyDurationHours: formatHours(inputs?.weeklyDurationMin),
    zone2Pace: formatPaceSeconds(inputs?.zone2PaceSPerKm),
    goalsNote: isPlaceholderGoals(training?.goalsDescription)
      ? ""
      : training?.goalsDescription ?? "",
    surface:
      training?.targetSurface === "technical_trail" ||
      training?.targetSurface === "runnable_trail" ||
      training?.targetSurface === "pavement"
        ? training.targetSurface
        : "",
    elev: training?.targetElevationGain?.toString() ?? "",
    raceDistance: training?.targetDistance?.toString() ?? "",
    raceTime: formatRaceTime(training?.targetRaceTimeMinutes),
    raceDate: training?.raceDate ?? "",
    countryCode: profile?.countryCode ?? "SG",
    postalCode: profile?.postalCode ?? "",
    timezone: profile?.timezone ?? null,
    readinessHardEffortFrequency: training?.readinessHardEffortFrequency ?? "",
    readinessRecentLongRunKm:
      training?.readinessRecentLongRunKm?.toString() ?? "",
    readinessTrailVertExposure: training?.readinessTrailVertExposure ?? "",
    readinessHasNiggle: training?.readinessHasNiggle,
    start: startChoiceForPlan(
      todayInTimeZone(profile?.timezone),
      plan?.plan.structuredStartDate,
    ),
  };

  const initialPlan: PlanStatusView = plan
    ? {
        status: plan.plan.status,
        updatedAt: plan.plan.updatedAt.toISOString(),
        requestedAt: plan.plan.requestedAt?.toISOString() ?? null,
        generationError: plan.plan.generationError,
        pushError: plan.plan.pushError,
        workoutCount: plan.workouts.length,
        structuredStartDate: plan.plan.structuredStartDate,
        phaseStrategySummary: plan.plan.phaseStrategySummary,
      }
    : null;
  const displayMode = displayModeFor(training, plan?.plan);

  return (
    <DashboardClient
      initialConnection={toPublicConnection(connection)}
      initialConnectionMessage={getConnectionMessage(params)}
      initialProfile={initialProfile}
      initialPlan={initialPlan}
      initialSyncState={{
        lastSyncedAt: syncState?.lastSyncedAt?.toISOString() ?? null,
        lastSyncError: syncState?.lastSyncError ?? null,
      }}
      entitlement={entitlement}
      iosApp={iosApp}
      surveyInitial={surveyInitial}
      intervalsConnected={Boolean(connection)}
      watchStatus={watchStatus}
      planMode={training?.planMode ?? "structured"}
      coachEmailPaused={training?.coachEmailPaused ?? false}
      checkInFrequency={training?.checkInFrequency ?? "weekly"}
      trainingBasisItems={trainingBasisItems(training, weeks, displayMode)}
      initialStartChoice={surveyInitial.start ?? "tomorrow"}
    />
  );
}
