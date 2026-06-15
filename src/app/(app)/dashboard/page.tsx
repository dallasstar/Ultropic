import { getEntitlement } from "@/lib/billing/entitlement";
import {
  getOnboardingInputsByUserId,
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import type { OnboardingInitial } from "@/app/(app)/onboarding-modal";
import {
  getConnectionByUserId,
  toPublicConnection,
} from "@/lib/intervals/connections";
import { getSyncState } from "@/lib/intervals/sync";
import { requireSession } from "@/lib/session";
import { getLatestTrainingPlanByUserId } from "@/lib/training-plans/store";

import DashboardClient, {
  type PlanStatusView,
  type ProfileForm,
} from "./dashboard-client";

const CONNECTION_MESSAGES: Record<string, string> = {
  linked: "Your Intervals.icu account is now linked.",
  linked_limited:
    "Your Intervals.icu account is linked. Automatic token refresh was not granted, so you may need to relink later.",
  access_denied: "Intervals.icu access was not granted.",
  intervals_not_configured:
    "Intervals.icu OAuth is not configured on this environment yet.",
  invalid_state: "The OAuth request expired or was invalid. Please try again.",
  missing_code: "Intervals.icu did not return an authorization code.",
  link_failed: "We could not complete the Intervals.icu link. Please try again.",
  oauth_failed: "Intervals.icu returned an OAuth error.",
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

// The survey auto-fills goals_description with a "21 km race" placeholder when no
// free-text note was given; treat that as empty so the notes box shows clean.
function isPlaceholderGoals(s: string | null | undefined) {
  return s != null && /^\d+(\.\d+)? km race$/.test(s.trim());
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
        "Something went wrong while connecting Intervals.icu.",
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
  const [connection, profile, training, plan, syncState, entitlement, inputs] =
    await Promise.all([
      getConnectionByUserId(session.user.id),
      getUserProfileByUserId(session.user.id),
      getTrainingConfigurationByUserId(session.user.id),
      getLatestTrainingPlanByUserId(session.user.id),
      getSyncState(session.user.id),
      getEntitlement(session.user.id),
      getOnboardingInputsByUserId(session.user.id),
    ]);

  const initialProfile: ProfileForm = {
    name: profile?.name ?? session.user.name ?? "",
    email: profile?.email ?? session.user.email ?? "",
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
    weeklyVolumeKm: inputs?.weeklyVolumeKm?.toString() ?? "",
    zone2Pace: formatPaceSeconds(inputs?.zone2PaceSPerKm),
    goalsNote: isPlaceholderGoals(training?.goalsDescription)
      ? ""
      : training?.goalsDescription ?? "",
    raceDistance: training?.targetDistance?.toString() ?? "",
    raceElev: training?.targetElevationGain?.toString() ?? "",
    raceSurface:
      training?.targetSurface === "technical_trail" ||
      training?.targetSurface === "runnable_trail" ||
      training?.targetSurface === "pavement"
        ? training.targetSurface
        : "",
    raceTime: formatRaceTime(training?.targetRaceTimeMinutes),
    raceDate: training?.raceDate ?? "",
  };

  const initialPlan: PlanStatusView = plan
    ? {
        status: plan.plan.status,
        updatedAt: plan.plan.updatedAt.toISOString(),
        requestedAt: plan.plan.requestedAt?.toISOString() ?? null,
        generationError: plan.plan.generationError,
        pushError: plan.plan.pushError,
        workoutCount: plan.workouts.length,
      }
    : null;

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
      surveyInitial={surveyInitial}
      intervalsConnected={Boolean(connection)}
    />
  );
}
