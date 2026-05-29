import { after } from "next/server";

import {
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import {
  getConnectionByUserId,
  toPublicConnection,
} from "@/lib/intervals/connections";
import { getSyncState, syncIntervalsData } from "@/lib/intervals/sync";
import { requireSession } from "@/lib/session";
import { generatePendingFeedback } from "@/lib/training-plans/feedback";
import { matchCompletedActivities } from "@/lib/training-plans/match-activities";
import { getLatestTrainingPlanByUserId } from "@/lib/training-plans/store";

import DashboardClient, {
  type ProfileForm,
  type TrainingForm,
  type TrainingPlanView,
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

function getConnectionMessage(searchParams: { success?: string; error?: string }) {
  if (
    searchParams.success === "linked" ||
    searchParams.success === "linked_limited"
  ) {
    return {
      type: "success" as const,
      text:
        CONNECTION_MESSAGES[searchParams.success] ?? CONNECTION_MESSAGES.linked,
    };
  }

  if (searchParams.error) {
    return {
      type: "error" as const,
      text:
        CONNECTION_MESSAGES[searchParams.error] ??
        "Something went wrong while connecting Intervals.icu.",
    };
  }

  return null;
}

function toTrainingPlanView(
  plan: Awaited<ReturnType<typeof getLatestTrainingPlanByUserId>>,
): TrainingPlanView {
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

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ success?: string; error?: string; tab?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const [connection, userProfile, trainingConfiguration, trainingPlan, syncState] =
    await Promise.all([
      getConnectionByUserId(session.user.id),
      getUserProfileByUserId(session.user.id),
      getTrainingConfigurationByUserId(session.user.id),
      getLatestTrainingPlanByUserId(session.user.id),
      getSyncState(session.user.id),
    ]);

  // Refresh Intervals.icu history in the background (throttled to 1/hour),
  // then reconcile completed/missed workouts against what was actually run.
  if (connection) {
    after(async () => {
      await syncIntervalsData(session.user.id);
      await matchCompletedActivities(session.user.id);
      await generatePendingFeedback(session.user.id);
    });
  }

  const initialProfile: ProfileForm = {
    name: userProfile?.name ?? session.user.name ?? "",
    email: userProfile?.email ?? session.user.email ?? "",
    postalCode: userProfile?.postalCode ?? "",
  };
  const initialTraining: TrainingForm = {
    goalsDescription: trainingConfiguration?.goalsDescription ?? "",
    targetDistance: trainingConfiguration?.targetDistance?.toString() ?? "",
    targetDistanceUnit: trainingConfiguration?.targetDistanceUnit ?? "km",
    targetElevationGain:
      trainingConfiguration?.targetElevationGain?.toString() ?? "",
    targetElevationUnit: trainingConfiguration?.targetElevationUnit ?? "m",
    targetRaceTime: formatRaceTime(
      trainingConfiguration?.targetRaceTimeMinutes,
    ),
    targetSurface:
      trainingConfiguration?.targetSurface === "technical_trail" ||
      trainingConfiguration?.targetSurface === "runnable_trail" ||
      trainingConfiguration?.targetSurface === "pavement"
        ? trainingConfiguration.targetSurface
        : "",
    raceDate: trainingConfiguration?.raceDate ?? "",
  };

  return (
    <DashboardClient
      initialTab={params.tab}
      initialConnection={toPublicConnection(connection)}
      initialConnectionMessage={getConnectionMessage(params)}
      initialProfile={initialProfile}
      initialTraining={initialTraining}
      initialTrainingPlan={toTrainingPlanView(trainingPlan)}
      initialSyncState={{
        lastSyncedAt: syncState?.lastSyncedAt?.toISOString() ?? null,
        lastSyncError: syncState?.lastSyncError ?? null,
      }}
      userName={session.user.name ?? ""}
    />
  );
}
