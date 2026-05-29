import { after } from "next/server";

import { syncIntervalsData } from "@/lib/intervals/sync";
import { requireSession } from "@/lib/session";
import { generatePendingFeedback } from "@/lib/training-plans/feedback";
import { matchCompletedActivities } from "@/lib/training-plans/match-activities";
import { getRaceInfo } from "@/lib/training-plans/views";

import AppShell from "./app-shell";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireSession();
  const raceInfo = await getRaceInfo(session.user.id);

  // Background refresh across the whole app: pull Intervals history (throttled),
  // reconcile completed/missed workouts, then fill any missing coach feedback.
  after(async () => {
    await syncIntervalsData(session.user.id);
    await matchCompletedActivities(session.user.id);
    await generatePendingFeedback(session.user.id);
  });

  return (
    <AppShell
      userName={session.user.name ?? ""}
      raceInfo={raceInfo}
      weekLabel="In training"
    >
      {children}
    </AppShell>
  );
}
