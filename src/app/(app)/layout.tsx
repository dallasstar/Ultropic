import { redirect } from "next/navigation";
import { after } from "next/server";

import { sendWelcomeIfNeeded } from "@/lib/billing/emails";
import { getEntitlement } from "@/lib/billing/entitlement";
import { maybeOfferDeload } from "@/lib/coach/deload-offer";
import { maybeOfferFlexibleMode } from "@/lib/coach/flexible-offer";
import { maybeOfferReturnToRun } from "@/lib/coach/return-to-run-offer";
import { maybePostWeeklyCheckIn } from "@/lib/coach/weekly-checkin";
import { getCoachMessages, markCoachMessagesSeen } from "@/lib/coach/store";
import {
  getUserProfileByUserId,
  recomputeAnchor,
} from "@/lib/dashboard/user-settings";
import { getConnectionByUserId } from "@/lib/intervals/connections";
import { isIOSAppRequest } from "@/lib/mobile/platform";
import { syncIntervalsData } from "@/lib/intervals/sync";
import { isScreenshotMode } from "@/lib/screenshot-mode";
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
  const iosApp = await isIOSAppRequest();

  // Background refresh across the whole app: pull Intervals history (throttled),
  // reconcile completed/missed workouts, then fill any missing coach feedback.
  if (!isScreenshotMode()) {
    after(async () => {
      await sendWelcomeIfNeeded(session.user.id);
      await syncIntervalsData(session.user.id);
      await matchCompletedActivities(session.user.id);
      await generatePendingFeedback(session.user.id);
      // Pinned order: refresh the anchor from the race calendar FIRST so rollForward
      // and the lifecycle read a fresh anchor, not a stale config cache.
      await recomputeAnchor(session.user.id);
      await maybeRollForward(session.user.id);
      // Then: if a race has been run, re-anchor to the next A (or general) + new
      // block; if a general plan is near its end, append the next block.
      await maybeAdvancePlanLifecycle(session.user.id);
      // Finally, the human-coach move: if the plan's being missed AND the runner
      // has told us life is heavy, gently offer the flexible off-ramp (cooldowned).
      await maybeOfferFlexibleMode(session.user.id);
      // State-driven recovery: if chronic fatigue is building, OFFER a deload week
      // (propose-and-accept, never autonomous). Runs after flexible (the broader
      // misses+stress signal) and yields to it — maybeOfferDeload bails if any
      // coach message already posted today, so the two never stack.
      await maybeOfferDeload(session.user.id);
      // If an injury/illness no-run window just ended, offer an easy return before
      // weekly check-in fills the day's coach-message slot.
      await maybeOfferReturnToRun(session.user.id);
      // LAST: a ≥weekly check-in, but ONLY if nothing above already spoke today
      // (its "no coach message today" gate sees feedback / offer / milestone).
      await maybePostWeeklyCheckIn(session.user.id);
      // The runner is active in-app right now, so any coach message (incl. one
      // just posted above) is delivered here — the hourly email sweep then skips
      // them and only nudges genuinely dormant users.
      await markCoachMessagesSeen(session.user.id);
    });
  }

  return (
    <AppShell
      userName={session.user.name ?? ""}
      raceInfo={raceInfo}
      weekLabel="In training"
      trialStatus={entitlement.status}
      trialDaysLeft={entitlement.daysLeftInTrial}
      iosApp={iosApp}
      onboardingCompleted={onboardingCompleted}
      intervalsConnected={Boolean(intervalsConnection)}
      initialMessages={initialMessages}
      profileInitial={{
        countryCode: profile?.countryCode ?? "SG",
        postalCode: profile?.postalCode ?? "",
        timezone: profile?.timezone ?? null,
      }}
    >
      {children}
    </AppShell>
  );
}
