"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { authClient } from "@/lib/auth-client";
import type { Entitlement } from "@/lib/billing/entitlement";
import type { WatchStatus } from "@/lib/intervals/connections";
import type { StartChoice } from "@/lib/training-plans/free-start";
import DeviceConnectModal from "@/app/(app)/device-connect-modal";
import OnboardingModal, {
  type OnboardingInitial,
} from "@/app/(app)/onboarding-modal";

import BillingCard from "./billing-card";
import TrainingBasisSummary from "../training-basis-summary";
import PlanStrategySummary from "../plan-strategy-summary";

type PlanStatus =
  | "queued"
  | "generating"
  | "generated"
  | "pushed"
  | "generation_failed"
  | "push_failed";

type IntervalsStatus =
  | { linked: false }
  | {
      linked: true;
      athleteId: string;
      scope: string | null;
      expiresAt: string;
      updatedAt: string;
    };

export type ProfileForm = {
  name: string;
  email: string;
  countryCode: "SG" | "OTHER";
  postalCode: string;
  timezone: string;
};

// Zone options for the Settings → time-zone picker. Use the runtime's full IANA
// list when available (modern browsers), else a curated SEA-first fallback.
const FALLBACK_TIME_ZONES = [
  "Asia/Singapore",
  "Asia/Kuala_Lumpur",
  "Asia/Jakarta",
  "Asia/Bangkok",
  "Asia/Manila",
  "Asia/Ho_Chi_Minh",
  "Asia/Hong_Kong",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Australia/Perth",
  "Australia/Sydney",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "UTC",
];

const TIME_ZONES: string[] = (() => {
  const supported = (
    Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
  ).supportedValuesOf;
  try {
    const all = supported?.("timeZone");
    if (Array.isArray(all) && all.length > 0) {
      return all;
    }
  } catch {
    // Older runtime — fall back to the curated list.
  }
  return FALLBACK_TIME_ZONES;
})();

function browserTimeZone() {
  return (
    Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Singapore"
  );
}

export type PlanStatusView = {
  status: PlanStatus;
  updatedAt: string;
  requestedAt: string | null;
  generationError: string | null;
  pushError: string | null;
  workoutCount: number;
  structuredStartDate: string | null;
  phaseStrategySummary: string | null;
} | null;

export type SyncStateView = {
  lastSyncedAt: string | null;
  lastSyncError: string | null;
};

type ApiPlan = {
  status: PlanStatus;
  updatedAt: string;
  requestedAt: string | null;
  generationError: string | null;
  pushError: string | null;
  structuredStartDate?: string | null;
  phaseStrategySummary?: string | null;
  workouts?: unknown[];
} | null;

const IN_FLIGHT: PlanStatus[] = ["queued", "generating"];
const STALL_MS = 5 * 60 * 1000;

function toPlanView(plan: ApiPlan): PlanStatusView {
  if (!plan) return null;
  return {
    status: plan.status,
    updatedAt: plan.updatedAt,
    requestedAt: plan.requestedAt,
    generationError: plan.generationError,
    pushError: plan.pushError,
    workoutCount: plan.workouts?.length ?? 0,
    structuredStartDate: plan.structuredStartDate ?? null,
    phaseStrategySummary: plan.phaseStrategySummary ?? null,
  };
}

function queuedPlanView(previous: PlanStatusView): PlanStatusView {
  const now = new Date().toISOString();
  return {
    status: "queued",
    updatedAt: now,
    requestedAt: now,
    generationError: null,
    pushError: null,
    workoutCount: previous?.workoutCount ?? 0,
    structuredStartDate: previous?.structuredStartDate ?? null,
    phaseStrategySummary: previous?.phaseStrategySummary ?? null,
  };
}

function inFlight(plan: PlanStatusView) {
  return Boolean(plan && IN_FLIGHT.includes(plan.status));
}
function stalled(plan: PlanStatusView) {
  if (!plan || !inFlight(plan) || !plan.requestedAt) return false;
  return Date.now() - new Date(plan.requestedAt).getTime() > STALL_MS;
}

function relativeTime(iso: string | null) {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

// Friendly relative label for a run's calendar date (YYYY-MM-DD), computed in
// the viewer's local time. "today" / "yesterday" / "3 days ago" / "14 Jun".
function runDateLabel(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  const startOfDay = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round(
    (startOfDay(new Date()) - startOfDay(d)) / 86_400_000,
  );
  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays < 7) return `${diffDays} days ago`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function startChoiceLabel(start: StartChoice | null) {
  if (start === "today") return "today";
  if (start === "tomorrow") return "tomorrow";
  if (start === "next_monday") return "next Monday";
  return null;
}

function planStatusLine(
  plan: NonNullable<PlanStatusView>,
  startChoice: StartChoice | null,
) {
  switch (plan.status) {
    case "pushed":
      return "Plan synced to your watch";
    case "push_failed":
      return "Plan saved — connect your watch to put it on your watch";
    case "generation_failed":
      return "Plan generation needs attention";
    case "queued":
    case "generating":
      return startChoiceLabel(startChoice)
        ? `Rebuilding from ${startChoiceLabel(startChoice)}…`
        : "Building your plan…";
    default:
      return "Plan saved";
  }
}

function todayYmd() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function fmtStartDate(date: string) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function futureStartLine(plan: PlanStatusView) {
  if (!plan?.structuredStartDate || plan.structuredStartDate <= todayYmd()) {
    return null;
  }
  return `Structured training starts ${fmtStartDate(plan.structuredStartDate)}. Until then, these are free days with no weekly target.`;
}

export default function DashboardClient({
  initialConnection,
  initialConnectionMessage,
  initialProfile,
  initialPlan,
  initialSyncState,
  entitlement,
  iosApp = false,
  surveyInitial,
  intervalsConnected,
  watchStatus,
  planMode,
  coachEmailPaused,
  checkInFrequency,
  trainingBasisItems,
  initialStartChoice,
}: {
  initialConnection: IntervalsStatus;
  initialConnectionMessage: { type: "success" | "error"; text: string } | null;
  initialProfile: ProfileForm;
  initialPlan: PlanStatusView;
  initialSyncState: SyncStateView;
  entitlement: Entitlement;
  iosApp?: boolean;
  surveyInitial: OnboardingInitial;
  intervalsConnected: boolean;
  watchStatus: WatchStatus;
  planMode: "structured" | "flexible";
  coachEmailPaused: boolean;
  checkInFrequency: "weekly" | "biweekly" | "off";
  trainingBasisItems: string[];
  initialStartChoice: StartChoice;
}) {
  const router = useRouter();
  const [connection, setConnection] = useState(initialConnection);
  const [checkingRuns, setCheckingRuns] = useState(false);
  const [switchingMode, setSwitchingMode] = useState(false);
  // Coach-notification prefs (optimistic). emailsOn is the re-subscribe control.
  const [emailsOn, setEmailsOn] = useState(!coachEmailPaused);
  const [checkIn, setCheckIn] = useState(checkInFrequency);
  const [savingNotif, setSavingNotif] = useState(false);
  // Are the runner's workouts actually arriving? (server snapshot; refreshed by
  // "Check for runs"). Drives the friendly connected / waiting-for-runs states.
  const runsSeen = watchStatus.linked && watchStatus.runsSeen === true;
  // Did the CONNECTED_SERVICE webhook confirm a watch is linked to Intervals?
  // Only meaningful while waiting for the first run — it lets us reassure
  // ("connected, waiting") instead of nudging them to re-check their watch.
  const deviceConnected =
    watchStatus.linked && watchStatus.runsSeen === false
      ? watchStatus.deviceConnected
      : false;
  const [connectionMessage, setConnectionMessage] = useState(
    initialConnectionMessage,
  );
  const [profile, setProfile] = useState(initialProfile);
  const [plan, setPlan] = useState<PlanStatusView>(initialPlan);
  const [pendingStartChoice, setPendingStartChoice] =
    useState<StartChoice | null>(initialStartChoice);
  const [syncState, setSyncState] = useState(initialSyncState);
  const [profileMsg, setProfileMsg] = useState("");
  const [trainingMsg, setTrainingMsg] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteMsg, setDeleteMsg] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState("");
  const [editGoalsOpen, setEditGoalsOpen] = useState(false);
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);

  async function handleResetAccount() {
    const ok = window.confirm(
      "Reset your account? This erases your plan, training answers, synced activities, coach history, and device connection, and restarts onboarding. Your account and login stay. This can't be undone.",
    );
    if (!ok) return;
    setResetting(true);
    setResetMsg("");
    try {
      const res = await fetch("/api/dashboard/account/reset", { method: "POST" });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setResetMsg(data?.error ?? "Couldn't reset your account. Please try again.");
        setResetting(false);
        return;
      }
      // Full reload so the server layout re-fetches (onboarding nudge returns).
      window.location.href = "/today";
    } catch {
      setResetMsg("Couldn't reset your account. Please try again.");
      setResetting(false);
    }
  }

  async function handleDeleteAccount() {
    const ok = window.confirm(
      "Permanently delete your account and all your data? This can't be undone. We'll email you a link to confirm.",
    );
    if (!ok) return;
    setDeleting(true);
    setDeleteMsg("");
    try {
      const { error } = await authClient.deleteUser({
        callbackURL: "/account-deleted",
      });
      setDeleteMsg(
        error
          ? (error.message ?? "Couldn't start account deletion. Please try again.")
          : "Check your email for a link to confirm and permanently delete your account.",
      );
    } catch {
      setDeleteMsg("Couldn't start account deletion. Please try again.");
    } finally {
      setDeleting(false);
    }
  }

  const planInFlight = inFlight(plan);
  useEffect(() => {
    if (!planInFlight) return;
    let cancelled = false;
    const id = setInterval(async () => {
      try {
        const res = await fetch("/api/dashboard/training");
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as
          | { trainingPlan?: ApiPlan }
          | null;
        if (!cancelled && data && "trainingPlan" in data) {
          setPlan(toPlanView(data.trainingPlan ?? null));
        }
      } catch {
        // ignore transient errors
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [planInFlight]);

  async function saveProfile() {
    setSavingProfile(true);
    setProfileMsg("");
    try {
      const res = await fetch("/api/dashboard/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      });
      const data = (await res.json().catch(() => null)) as
        | { error?: string; profile?: ProfileForm }
        | null;
      if (!res.ok) throw new Error(data?.error ?? "Failed to save profile.");
      if (data?.profile) setProfile(data.profile);
      setProfileMsg("Profile saved.");
    } catch (e) {
      setProfileMsg(e instanceof Error ? e.message : "Failed to save profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  // The off-ramp toggle. Switching to flexible is one tap (low-friction by
  // design); switching back rebuilds the structured plan, so we confirm.
  async function switchPlanMode(mode: "structured" | "flexible") {
    if (
      mode === "structured" &&
      !window.confirm(
        "Rebuild your full structured plan? This regenerates your training with the goal-paced ramp.",
      )
    ) {
      return;
    }
    setSwitchingMode(true);
    try {
      await fetch("/api/dashboard/training/plan-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      router.refresh();
    } catch {
      // leave as-is; the runner can retry
    } finally {
      setSwitchingMode(false);
    }
  }

  // Save a coach-notification preference (optimistic; rolls back on failure).
  async function saveNotifications(patch: {
    emailNotifications?: boolean;
    checkInFrequency?: "weekly" | "biweekly" | "off";
  }) {
    const prevEmails = emailsOn;
    const prevCheckIn = checkIn;
    if (patch.emailNotifications !== undefined) setEmailsOn(patch.emailNotifications);
    if (patch.checkInFrequency !== undefined) setCheckIn(patch.checkInFrequency);
    setSavingNotif(true);
    try {
      const res = await fetch("/api/dashboard/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error();
    } catch {
      setEmailsOn(prevEmails);
      setCheckIn(prevCheckIn);
    } finally {
      setSavingNotif(false);
    }
  }

  async function regeneratePlan() {
    setRegenerating(true);
    setTrainingMsg("");
    try {
      const res = await fetch("/api/dashboard/training/plan/regenerate", {
        method: "POST",
      });
      const data = (await res.json().catch(() => null)) as
        | { error?: string; alreadyInFlight?: boolean; trainingPlan?: ApiPlan }
        | null;
      if (!res.ok) throw new Error(data?.error ?? "Could not start generation.");
      if (data && "trainingPlan" in data) setPlan(toPlanView(data.trainingPlan ?? null));
      setTrainingMsg(
        data?.alreadyInFlight ? "A plan is already being generated." : "Generating your plan…",
      );
    } catch (e) {
      setTrainingMsg(e instanceof Error ? e.message : "Could not start generation.");
    } finally {
      setRegenerating(false);
    }
  }

  // Pull a fresh batch, then re-render the server component so the "are your
  // runs coming through?" status reflects whatever just arrived.
  async function checkForRuns() {
    setCheckingRuns(true);
    try {
      await fetch("/api/integrations/intervals/sync", { method: "POST" });
      router.refresh();
    } catch {
      // leave the current state; they can try again
    } finally {
      setCheckingRuns(false);
    }
  }

  async function syncNow() {
    setSyncing(true);
    try {
      const res = await fetch("/api/integrations/intervals/sync", {
        method: "POST",
      });
      const data = (await res.json().catch(() => null)) as
        | { syncState?: SyncStateView }
        | null;
      if (data?.syncState) setSyncState(data.syncState);
    } catch {
      // keep last known state
    } finally {
      setSyncing(false);
    }
  }

  async function handleUnlink() {
    setUnlinking(true);
    setConnectionMessage(null);
    try {
      const res = await fetch("/api/integrations/intervals", { method: "DELETE" });
      if (!res.ok) throw new Error("Could not disconnect your watch.");
      setConnection({ linked: false });
      // Clear any device-nudge snooze so the "connect your watch" prompt
      // returns immediately rather than honouring an old 3-day snooze.
      window.localStorage.removeItem("ultropic-device-nudge-dismissed");
      setConnectionMessage({
        type: "success",
        text: "Your watch has been disconnected.",
      });
    } catch (e) {
      setConnectionMessage({
        type: "error",
        text: e instanceof Error ? e.message : "Could not unlink.",
      });
    } finally {
      setUnlinking(false);
    }
  }

  return (
    <div className="settings-view">
      <header className="top">
        <h1>Settings</h1>
        <p className="meta">Connections, training target, and your profile.</p>
      </header>

      <BillingCard entitlement={entitlement} iosApp={iosApp} />

      {/* Connections */}
      <section className="card">
        <h2>Connections</h2>
        {connectionMessage ? (
          <p className={connectionMessage.type === "error" ? "err" : "ok"}>
            {connectionMessage.text}
          </p>
        ) : null}
        <p className="line">
          <strong>Your watch:</strong>{" "}
          {!connection.linked
            ? "Not connected"
            : runsSeen
              ? "Connected"
              : deviceConnected
                ? "Connected — waiting for your first run"
                : "Waiting for your first run"}
        </p>

        {connection.linked && runsSeen && watchStatus.linked && watchStatus.runsSeen ? (
          <p className="conn-flow ok">
            ✓ We’re seeing your runs
            {watchStatus.deviceName ? ` from your ${watchStatus.deviceName}` : ""} —
            last one {runDateLabel(watchStatus.lastRunDate)}.
          </p>
        ) : null}

        {connection.linked && !runsSeen ? (
          <div className="conn-flow wait">
            <p>
              {deviceConnected
                ? "✓ Your watch is connected to intervals.icu. Your runs will appear here automatically after your next one — nothing else to do."
                : "We haven’t seen any runs come in yet. They’ll appear here automatically after your next run. If you’ve already run, double-check your watch is set up to send your runs."}
            </p>
            <div className="conn-flow-actions">
              <button
                className="btn ghost sm"
                disabled={checkingRuns}
                onClick={() => void checkForRuns()}
                type="button"
              >
                {checkingRuns ? "Checking…" : "Check for runs"}
              </button>
              <button
                className="btn ghost sm"
                onClick={() => setDeviceModalOpen(true)}
                type="button"
              >
                Show me how
              </button>
            </div>
          </div>
        ) : null}

        <div className="btnrow">
          {connection.linked ? (
            <button
              className="btn danger"
              disabled={unlinking}
              onClick={() => void handleUnlink()}
              type="button"
            >
              {unlinking ? "Disconnecting…" : "Disconnect"}
            </button>
          ) : (
            <button
              className="btn primary"
              onClick={() => setDeviceModalOpen(true)}
              type="button"
            >
              Connect your watch
            </button>
          )}
        </div>
        {connection.linked ? (
          <div className="sync">
            <span className="muted">
              {syncState.lastSyncError
                ? `Last sync attempt ${relativeTime(syncState.lastSyncedAt)}.`
                : `History last synced ${relativeTime(syncState.lastSyncedAt)}.`}
            </span>
            {syncState.lastSyncError ? (
              <span className="err">That attempt had a problem: {syncState.lastSyncError}</span>
            ) : null}
            <button
              className="btn ghost sm"
              disabled={syncing}
              onClick={() => void syncNow()}
              type="button"
            >
              {syncing ? "Syncing…" : "Sync now"}
            </button>
          </div>
        ) : null}
      </section>

      {/* Training */}
      <section className="card">
        <h2>Training target</h2>
        <p className="card-sub">
          Switch between general fitness and race-specific training, or update
          your weekly volume, pace, available days, and ambition. Saving rebuilds
          your plan.
        </p>
        <TrainingBasisSummary items={trainingBasisItems} />
        <PlanStrategySummary summary={plan?.phaseStrategySummary} />
        {plan && plan.status !== "push_failed" ? (
          <div className={`planbar ${plan.status}`}>
            <span>
              {inFlight(plan) && !stalled(plan) ? <i className="spin" /> : null}
              {stalled(plan)
                ? "This is taking longer than expected."
                : planStatusLine(plan, pendingStartChoice)}
              {plan.status === "generation_failed" && plan.generationError
                ? ` — ${plan.generationError}`
                : ""}
            </span>
          </div>
        ) : null}
        {futureStartLine(plan) ? (
          <p className="conn-flow wait">{futureStartLine(plan)}</p>
        ) : null}

        {planMode === "flexible" ? (
          <p className="conn-flow ok">
            ✓ Flexible mode — sessions are optional and easy; just do what you
            can fit in. Switch back to your goal plan whenever you’re ready.
          </p>
        ) : null}

        <div className="btnrow">
          <button
            className="btn ghost sm"
            onClick={() => setEditGoalsOpen(true)}
            type="button"
          >
            Edit your goals
          </button>
          {plan && plan.status === "pushed" && plan.workoutCount > 0 ? (
            <Link className="btn ghost sm" href="/week">
              View plan
            </Link>
          ) : null}
          {plan && (!inFlight(plan) || stalled(plan)) ? (
            <button
              className="btn ghost sm"
              disabled={regenerating}
              onClick={() => void regeneratePlan()}
              type="button"
            >
              {regenerating ? "Starting…" : "Regenerate"}
            </button>
          ) : null}
          <button
            className="btn ghost sm"
            disabled={switchingMode}
            onClick={() =>
              void switchPlanMode(planMode === "flexible" ? "structured" : "flexible")
            }
            type="button"
          >
            {switchingMode
              ? "Switching…"
              : planMode === "flexible"
                ? "Back to structured plan"
                : "Switch to flexible (lighter, optional)"}
          </button>
        </div>

        {/* The plan is built and saved — "push_failed" just means it couldn't be
            written to the athlete's watch, which (with long-lived Intervals
            tokens) means the watch isn't connected. Prompt the real fix, placed
            below the actions rather than as a header alarm. */}
        {plan && plan.status === "push_failed" ? (
          <div className="planbar standalone">
            <span>
              {connection.linked
                ? "Your plan is ready — we’ll finish sending it to your watch shortly."
                : "Your plan is ready. Connect your watch to put these workouts on it."}
            </span>
            {!connection.linked ? (
              <button
                className="btn primary sm"
                onClick={() => setDeviceModalOpen(true)}
                type="button"
              >
                Connect your watch
              </button>
            ) : null}
          </div>
        ) : null}

        {trainingMsg ? <p className="note">{trainingMsg}</p> : null}
      </section>

      {/* Coaching & notifications */}
      <section className="card">
        <h2>Coaching &amp; notifications</h2>
        <p className="card-sub">
          How your coach keeps in touch. Changes save automatically — your coach
          messages are always in the app; this only controls the nudges.
        </p>
        <div className="grid">
          <label>
            Email me when my coach messages
            <select
              disabled={savingNotif}
              onChange={(e) =>
                void saveNotifications({ emailNotifications: e.target.value === "on" })
              }
              value={emailsOn ? "on" : "off"}
            >
              <option value="on">On — a heads-up with a link back</option>
              <option value="off">Off</option>
            </select>
          </label>
          <label>
            Proactive check-ins
            <select
              disabled={savingNotif}
              onChange={(e) =>
                void saveNotifications({
                  checkInFrequency: e.target.value as "weekly" | "biweekly" | "off",
                })
              }
              value={checkIn}
            >
              <option value="weekly">Weekly</option>
              <option value="biweekly">Every 2 weeks</option>
              <option value="off">Never</option>
            </select>
          </label>
        </div>
      </section>

      {/* Profile */}
      <section className="card">
        <h2>Profile</h2>
        <form
          className="grid"
          onSubmit={(e) => {
            e.preventDefault();
            void saveProfile();
          }}
        >
          <label>
            Name
            <input
              onChange={(e) => setProfile((c) => ({ ...c, name: e.target.value }))}
              type="text"
              value={profile.name}
            />
          </label>
          <label>
            Email
            <input
              onChange={(e) => setProfile((c) => ({ ...c, email: e.target.value }))}
              type="email"
              value={profile.email}
            />
          </label>
          <label>
            Country / region
            <select
              onChange={(e) =>
                setProfile((c) => ({
                  ...c,
                  countryCode: e.target.value === "OTHER" ? "OTHER" : "SG",
                  postalCode: e.target.value === "OTHER" ? "" : c.postalCode,
                  timezone:
                    e.target.value === "OTHER"
                      ? c.timezone && c.timezone !== "Asia/Singapore"
                        ? c.timezone
                        : browserTimeZone()
                      : "Asia/Singapore",
                }))
              }
              value={profile.countryCode}
            >
              <option value="SG">Singapore</option>
              <option value="OTHER">Outside Singapore</option>
            </select>
          </label>
          {profile.countryCode === "SG" ? (
            <label>
              Postal code
              <input
                onChange={(e) =>
                  setProfile((c) => ({ ...c, postalCode: e.target.value }))
                }
                type="text"
                value={profile.postalCode}
              />
            </label>
          ) : (
            <p className="note full">
              Route suggestions are currently available in Singapore only.
            </p>
          )}
          <label>
            Time zone
            <select
              onChange={(e) =>
                setProfile((c) => ({ ...c, timezone: e.target.value }))
              }
              value={profile.timezone}
            >
              {(TIME_ZONES.includes(profile.timezone)
                ? TIME_ZONES
                : [profile.timezone, ...TIME_ZONES]
              ).map((tz) => (
                <option key={tz} value={tz}>
                  {tz.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
          {profileMsg ? <p className="note full">{profileMsg}</p> : null}
          <div className="full">
            <button className="btn primary" disabled={savingProfile} type="submit">
              {savingProfile ? "Saving…" : "Save profile"}
            </button>
          </div>
        </form>
      </section>

      {/* Danger zone */}
      <section className="card danger">
        <h2>Delete account</h2>
        <p className="note">
          Permanently delete your account and everything in it — your profile,
          training plans, synced activities, and coach history. This can&rsquo;t
          be undone. We&rsquo;ll email you a link to confirm.
        </p>
        {deleteMsg ? <p className="note full">{deleteMsg}</p> : null}
        <button
          className="btn danger"
          disabled={deleting}
          onClick={() => void handleDeleteAccount()}
          type="button"
        >
          {deleting ? "Starting…" : "Delete my account"}
        </button>

        <div className="danger-divider" />

        <h2>Reset account</h2>
        <p className="note">
          Start over from zero without losing your account. Erases your plan,
          training answers, synced activities, coach history, and device
          connection, then restarts onboarding. Your login and subscription stay.
        </p>
        {resetMsg ? <p className="note full">{resetMsg}</p> : null}
        <button
          className="btn danger"
          disabled={resetting}
          onClick={() => void handleResetAccount()}
          type="button"
        >
          {resetting ? "Resetting…" : "Reset my account"}
        </button>
      </section>

      {/* Mounted only while open so closing discards any unsaved edits — goal
          changes persist only when the user regenerates (the submit button). */}
      {editGoalsOpen ? (
        <OnboardingModal
          initial={surveyInitial}
          intervalsConnected={intervalsConnected}
          onClose={() => setEditGoalsOpen(false)}
          onPlanQueued={(start) => {
            setPendingStartChoice(start);
            setPlan((current) => ({
              ...queuedPlanView(current)!,
              structuredStartDate: current?.structuredStartDate ?? null,
            }));
            setTrainingMsg("Generating your plan…");
          }}
          open
          title="Edit your goals"
        />
      ) : null}

      {deviceModalOpen ? (
        <DeviceConnectModal
          open
          onClose={() => setDeviceModalOpen(false)}
          alreadyConnected={connection.linked}
          runsSeen={connection.linked ? runsSeen : undefined}
          deviceConnected={deviceConnected}
          returnPath="settings"
        />
      ) : null}
    </div>
  );
}
