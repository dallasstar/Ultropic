import { redirect } from "next/navigation";

import {
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import { getConnectionByUserId } from "@/lib/intervals/connections";
import { requireSession } from "@/lib/session";

import OnboardingClient, {
  type OnboardingTraining,
} from "./onboarding-client";

function formatRaceTime(totalMinutes: number | null | undefined) {
  if (totalMinutes === null || totalMinutes === undefined) return "";
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
}

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ success?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;

  const [profile, training, connection] = await Promise.all([
    getUserProfileByUserId(session.user.id),
    getTrainingConfigurationByUserId(session.user.id),
    getConnectionByUserId(session.user.id),
  ]);

  if (profile?.onboardingCompleted) {
    redirect("/today");
  }

  const initialTraining: OnboardingTraining = {
    goalsDescription: training?.goalsDescription ?? "",
    targetDistance: training?.targetDistance?.toString() ?? "",
    targetDistanceUnit: training?.targetDistanceUnit ?? "km",
    targetElevationGain: training?.targetElevationGain?.toString() ?? "",
    targetElevationUnit: training?.targetElevationUnit ?? "m",
    targetRaceTime: formatRaceTime(training?.targetRaceTimeMinutes),
    targetSurface:
      training?.targetSurface === "technical_trail" ||
      training?.targetSurface === "runnable_trail" ||
      training?.targetSurface === "pavement"
        ? training.targetSurface
        : "",
    raceAmbition:
      training?.raceAmbition === "finish" ||
      training?.raceAmbition === "finish_strong" ||
      training?.raceAmbition === "personal_best"
        ? training.raceAmbition
        : "",
    raceDate: training?.raceDate ?? "",
  };

  return (
    <OnboardingClient
      initialName={profile?.name ?? session.user.name ?? ""}
      initialEmail={profile?.email ?? session.user.email ?? ""}
      initialCountryCode={profile?.countryCode ?? "SG"}
      initialPostalCode={profile?.postalCode ?? ""}
      initialTimezone={profile?.timezone ?? "Asia/Singapore"}
      initialTraining={initialTraining}
      linked={Boolean(connection)}
      justLinked={params.success === "linked" || params.success === "linked_limited"}
    />
  );
}
