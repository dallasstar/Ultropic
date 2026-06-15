import { redirect } from "next/navigation";
import { after } from "next/server";

import { sendWelcomeIfNeeded } from "@/lib/billing/emails";
import { getEntitlement } from "@/lib/billing/entitlement";
import { getCoachMessages } from "@/lib/coach/store";
import { getUserProfileByUserId } from "@/lib/dashboard/user-settings";
import { getConnectionByUserId } from "@/lib/intervals/connections";
import { syncIntervalsData } from "@/lib/intervals/sync";
import { requireSession } from "@/lib/session";
import { generatePendingFeedback } from "@/lib/training-plans/feedback";
import { matchCompletedActivities } from "@/lib/training-plans/match-activities";
import { maybeAdvancePlanLifecycle } from "@/lib/training-plans/lifecycle";
import { getRaceInfo } from "@/lib/training-plans/views";
import { maybeRollForward } from "@/lib/training-plans/window";

import AppShell from "./app-shell";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireSession();

  // Onboarding is non-blocking: new users land in the app immediately and are
  // guided by the progressive nudge (rendered by AppShell when not yet done).
  const profile = await getUserProfileByUserId(session.user.id);
  const onboardingCompleted = profile?.onboardingCompleted ?? false;

  // Billing gate: also starts the trial clock on first touch. Exempt / active /
  // within-trial users pass; expired/canceled are sent to the paywall.
  const entitlement = await getEntitlement(session.user.id);
  if (!entitlement.hasAccess) {
    redirect("/subscribe");
  }

  const [raceInfo, initialMessages, intervalsConnection] = await Promise.all([
    getRaceInfo(session.user.id),
    getCoachMessages(session.user.id),
    getConnectionByUserId(session.user.id),
  ]);

  // Background refresh across the whole app: pull Intervals history (throttled),
  // reconcile completed/missed workouts, then fill any missing coach feedback.
  after(async () => {
    await sendWelcomeIfNeeded(session.user.id);
    await syncIntervalsData(session.user.id);
    await matchCompletedActivities(session.user.id);
    await generatePendingFeedback(session.user.id);
    await maybeRollForward(session.user.id);
    // After rolling: if a race has been run, switch to general + new block; if a
    // general plan is near its end, append the next block so it never runs dry.
    await maybeAdvancePlanLifecycle(session.user.id);
  });

  return (
    <AppShell
      userName={session.user.name ?? ""}
      raceInfo={raceInfo}
      weekLabel="In training"
      trialStatus={entitlement.status}
      trialDaysLeft={entitlement.daysLeftInTrial}
      onboardingCompleted={onboardingCompleted}
      intervalsConnected={Boolean(intervalsConnection)}
      initialMessages={initialMessages}
    >
      {children}
    </AppShell>
  );
}
