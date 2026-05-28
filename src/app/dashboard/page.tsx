import {
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import {
  getConnectionByUserId,
  toPublicConnection,
} from "@/lib/intervals/connections";
import { requireSession } from "@/lib/session";

import DashboardClient, {
  type ProfileForm,
  type TrainingForm,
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

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ success?: string; error?: string; tab?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const [connection, userProfile, trainingConfiguration] = await Promise.all([
    getConnectionByUserId(session.user.id),
    getUserProfileByUserId(session.user.id),
    getTrainingConfigurationByUserId(session.user.id),
  ]);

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
    targetRaceTimeHours:
      trainingConfiguration?.targetRaceTimeMinutes !== null &&
      trainingConfiguration?.targetRaceTimeMinutes !== undefined
        ? Math.floor(trainingConfiguration.targetRaceTimeMinutes / 60).toString()
        : "",
    targetRaceTimeMinutes:
      trainingConfiguration?.targetRaceTimeMinutes !== null &&
      trainingConfiguration?.targetRaceTimeMinutes !== undefined
        ? (trainingConfiguration.targetRaceTimeMinutes % 60).toString()
        : "",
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
      userName={session.user.name ?? ""}
    />
  );
}
