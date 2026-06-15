"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { authClient } from "@/lib/auth-client";
import type { Entitlement } from "@/lib/billing/entitlement";
import OnboardingModal, {
  type OnboardingInitial,
} from "@/app/(app)/onboarding-modal";

import BillingCard from "./billing-card";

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

export type TrainingForm = {
  goalsDescription: string;
  targetDistance: string;
  targetDistanceUnit: "km" | "mi";
  targetElevationGain: string;
  targetElevationUnit: "m" | "ft";
  targetRaceTime: string;
  targetSurface: "" | "technical_trail" | "runnable_trail" | "pavement";
  raceAmbition: "" | "finish" | "finish_strong" | "personal_best";
  raceDate: string;
};

export type PlanStatusView = {
  status: PlanStatus;
  updatedAt: string;
  requestedAt: string | null;
  generationError: string | null;
  pushError: string | null;
  workoutCount: number;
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

function planStatusLine(plan: NonNullable<PlanStatusView>) {
  switch (plan.status) {
    case "pushed":
      return "Plan synced to Intervals.icu";
    case "push_failed":
      return "Plan saved, sync needs attention";
    case "generation_failed":
      return "Plan generation needs attention";
    case "queued":
    case "generating":
      return "Building your plan…";
    default:
      return "Plan saved";
  }
}

export default function DashboardClient({
  initialConnection,
  initialConnectionMessage,
  initialProfile,
  initialTraining,
  initialPlan,
  initialSyncState,
  entitlement,
  surveyInitial,
  intervalsConnected,
}: {
  initialConnection: IntervalsStatus;
  initialConnectionMessage: { type: "success" | "error"; text: string } | null;
  initialProfile: ProfileForm;
  initialTraining: TrainingForm;
  initialPlan: PlanStatusView;
  initialSyncState: SyncStateView;
  entitlement: Entitlement;
  surveyInitial: OnboardingInitial;
  intervalsConnected: boolean;
}) {
  const [connection, setConnection] = useState(initialConnection);
  const [connectionMessage, setConnectionMessage] = useState(
    initialConnectionMessage,
  );
  const [profile, setProfile] = useState(initialProfile);
  const [training, setTraining] = useState(initialTraining);
  const [plan, setPlan] = useState<PlanStatusView>(initialPlan);
  const [syncState, setSyncState] = useState(initialSyncState);
  const [profileMsg, setProfileMsg] = useState("");
  const [trainingMsg, setTrainingMsg] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingTraining, setSavingTraining] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteMsg, setDeleteMsg] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState("");
  const [editGoalsOpen, setEditGoalsOpen] = useState(false);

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
      const { error } = await authClient.deleteUser({ callbackURL: "/" });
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

  async function saveTraining() {
    setSavingTraining(true);
    setTrainingMsg("");
    try {
      const res = await fetch("/api/dashboard/training", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(training),
      });
      const data = (await res.json().catch(() => null)) as
        | { error?: string; training?: TrainingForm; trainingPlan?: ApiPlan }
        | null;
      if (!res.ok)
        throw new Error(data?.error ?? "Failed to save training configuration.");
      if (data?.training) setTraining(data.training);
      if (data && "trainingPlan" in data) setPlan(toPlanView(data.trainingPlan ?? null));
      setTrainingMsg("Saved. Rebuilding your plan…");
    } catch (e) {
      setTrainingMsg(
        e instanceof Error ? e.message : "Failed to save training configuration.",
      );
    } finally {
      setSavingTraining(false);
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
      if (!res.ok) throw new Error("Could not unlink your Intervals.icu account.");
      setConnection({ linked: false });
      // Clear any device-nudge snooze so the "connect your device" prompt
      // returns immediately rather than honouring an old 3-day snooze.
      window.localStorage.removeItem("ultropic-device-nudge-dismissed");
      setConnectionMessage({
        type: "success",
        text: "Your Intervals.icu account has been unlinked.",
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

      <BillingCard entitlement={entitlement} />

      {/* Connections */}
      <section className="card">
        <h2>Connections</h2>
        {connectionMessage ? (
          <p className={connectionMessage.type === "error" ? "err" : "ok"}>
            {connectionMessage.text}
          </p>
        ) : null}
        <p className="line">
          <strong>Intervals.icu:</strong>{" "}
          {connection.linked
            ? `Connected as athlete ${connection.athleteId}`
            : "Not connected"}
        </p>
        <div className="btnrow">
          {connection.linked ? (
            <>
              <a className="btn ghost" href="/api/integrations/intervals/connect">
                Relink
              </a>
              <button
                className="btn danger"
                disabled={unlinking}
                onClick={() => void handleUnlink()}
                type="button"
              >
                {unlinking ? "Disconnecting…" : "Disconnect"}
              </button>
            </>
          ) : (
            <a className="btn primary" href="/api/integrations/intervals/connect">
              Link Intervals.icu account
            </a>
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
        <div className="card-head">
          <h2>Training target</h2>
          <button
            className="btn ghost sm"
            onClick={() => setEditGoalsOpen(true)}
            type="button"
          >
            Edit your goals
          </button>
        </div>
        <p className="card-sub">
          Switch between general fitness and race-specific training, or update
          your weekly volume, pace, available days, and ambition. Saving rebuilds
          your plan.
        </p>
        {plan ? (
          <div className={`planbar ${plan.status}`}>
            <span>
              {inFlight(plan) && !stalled(plan) ? <i className="spin" /> : null}
              {stalled(plan)
                ? "This is taking longer than expected."
                : planStatusLine(plan)}
              {plan.status === "generation_failed" && plan.generationError
                ? ` — ${plan.generationError}`
                : ""}
            </span>
            <span className="planactions">
              {plan.status === "pushed" && plan.workoutCount > 0 ? (
                <Link className="btn ghost sm" href="/week">
                  View plan
                </Link>
              ) : null}
              {!inFlight(plan) || stalled(plan) ? (
                <button
                  className="btn ghost sm"
                  disabled={regenerating}
                  onClick={() => void regeneratePlan()}
                  type="button"
                >
                  {regenerating ? "Starting…" : "Regenerate"}
                </button>
              ) : null}
            </span>
          </div>
        ) : null}

        <form
          className="grid"
          onSubmit={(e) => {
            e.preventDefault();
            void saveTraining();
          }}
        >
          <label className="full">
            Description of goals
            <textarea
              onChange={(e) =>
                setTraining((c) => ({ ...c, goalsDescription: e.target.value }))
              }
              placeholder="What you want to achieve for your target race."
              rows={4}
              value={training.goalsDescription}
            />
          </label>
          <label>
            Target distance
            <input
              min="0"
              onChange={(e) =>
                setTraining((c) => ({ ...c, targetDistance: e.target.value }))
              }
              step="any"
              type="number"
              value={training.targetDistance}
            />
          </label>
          <label>
            Distance unit
            <select
              onChange={(e) =>
                setTraining((c) => ({
                  ...c,
                  targetDistanceUnit: e.target.value as "km" | "mi",
                }))
              }
              value={training.targetDistanceUnit}
            >
              <option value="km">km</option>
              <option value="mi">mi</option>
            </select>
          </label>
          <label>
            Target elevation gain
            <input
              min="0"
              onChange={(e) =>
                setTraining((c) => ({ ...c, targetElevationGain: e.target.value }))
              }
              step="any"
              type="number"
              value={training.targetElevationGain}
            />
          </label>
          <label>
            Elevation unit
            <select
              onChange={(e) =>
                setTraining((c) => ({
                  ...c,
                  targetElevationUnit: e.target.value as "m" | "ft",
                }))
              }
              value={training.targetElevationUnit}
            >
              <option value="m">m</option>
              <option value="ft">ft</option>
            </select>
          </label>
          <label>
            Target race time (HH:MM)
            <input
              onChange={(e) =>
                setTraining((c) => ({ ...c, targetRaceTime: e.target.value }))
              }
              pattern="[0-9]+:[0-5][0-9]"
              placeholder="01:30"
              type="text"
              value={training.targetRaceTime}
            />
          </label>
          <label>
            Target surface
            <select
              onChange={(e) =>
                setTraining((c) => ({
                  ...c,
                  targetSurface: e.target.value as TrainingForm["targetSurface"],
                }))
              }
              value={training.targetSurface}
            >
              <option value="">Select surface</option>
              <option value="technical_trail">Technical trail</option>
              <option value="runnable_trail">Runnable trail</option>
              <option value="pavement">Pavement</option>
            </select>
          </label>
          <label>
            Race ambition
            <select
              onChange={(e) =>
                setTraining((c) => ({
                  ...c,
                  raceAmbition: e.target.value as TrainingForm["raceAmbition"],
                }))
              }
              value={training.raceAmbition}
            >
              <option value="">Select ambition</option>
              <option value="finish">Just finish</option>
              <option value="finish_strong">Finish strong</option>
              <option value="personal_best">Personal best</option>
            </select>
          </label>
          <label>
            Race date
            <input
              onChange={(e) =>
                setTraining((c) => ({ ...c, raceDate: e.target.value }))
              }
              type="date"
              value={training.raceDate}
            />
          </label>
          {trainingMsg ? <p className="note full">{trainingMsg}</p> : null}
          <div className="full">
            <button className="btn primary" disabled={savingTraining} type="submit">
              {savingTraining ? "Saving…" : "Save & build plan"}
            </button>
          </div>
        </form>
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
            Postal code
            <input
              onChange={(e) =>
                setProfile((c) => ({ ...c, postalCode: e.target.value }))
              }
              type="text"
              value={profile.postalCode}
            />
          </label>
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

      <OnboardingModal
        initial={surveyInitial}
        intervalsConnected={intervalsConnected}
        onClose={() => setEditGoalsOpen(false)}
        open={editGoalsOpen}
        title="Edit your goals"
      />
    </div>
  );
}
