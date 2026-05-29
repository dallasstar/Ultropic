"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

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

export type ProfileForm = { name: string; email: string; postalCode: string };

export type TrainingForm = {
  goalsDescription: string;
  targetDistance: string;
  targetDistanceUnit: "km" | "mi";
  targetElevationGain: string;
  targetElevationUnit: "m" | "ft";
  targetRaceTime: string;
  targetSurface: "" | "technical_trail" | "runnable_trail" | "pavement";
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
}: {
  initialConnection: IntervalsStatus;
  initialConnectionMessage: { type: "success" | "error"; text: string } | null;
  initialProfile: ProfileForm;
  initialTraining: TrainingForm;
  initialPlan: PlanStatusView;
  initialSyncState: SyncStateView;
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
      setTrainingMsg("Saved. Building your two-week plan…");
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
    <div className="wrap">
      <header className="top">
        <h1>Settings</h1>
        <p className="meta">Connections, training target, and your profile.</p>
      </header>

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
        <h2>Training target</h2>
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
          {profileMsg ? <p className="note full">{profileMsg}</p> : null}
          <div className="full">
            <button className="btn primary" disabled={savingProfile} type="submit">
              {savingProfile ? "Saving…" : "Save profile"}
            </button>
          </div>
        </form>
      </section>

      <style jsx>{`
        .wrap {
          max-width: 880px;
          padding: 24px 28px 48px;
        }
        .top h1 {
          font-size: 24px;
          font-weight: 500;
        }
        .meta {
          color: var(--u-t3);
          font-size: 13px;
          margin-top: 2px;
        }
        .card {
          background: #fff;
          border: 1px solid var(--u-border);
          border-radius: 14px;
          margin-top: 16px;
          padding: 20px;
        }
        .card h2 {
          font-size: 16px;
          font-weight: 500;
          margin-bottom: 14px;
        }
        .line {
          font-size: 14px;
          margin: 4px 0 12px;
        }
        .muted {
          color: var(--u-t3);
          font-size: 13px;
        }
        .ok {
          color: var(--u-teal);
          font-size: 13px;
          margin-bottom: 10px;
        }
        .err {
          color: var(--u-red);
          font-size: 13px;
        }
        .note {
          background: var(--u-surface);
          border-radius: 9px;
          color: var(--u-t2);
          font-size: 13px;
          margin: 0;
          padding: 10px 12px;
        }
        .btnrow {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
        }
        .btn {
          border: 1px solid transparent;
          border-radius: 9px;
          cursor: pointer;
          font-size: 13.5px;
          font-weight: 500;
          padding: 10px 15px;
          text-decoration: none;
          display: inline-flex;
          align-items: center;
          gap: 8px;
        }
        .btn.sm {
          padding: 7px 11px;
          font-size: 12.5px;
        }
        .btn.primary {
          background: var(--u-navy);
          color: #fff;
        }
        .btn.ghost {
          background: #fff;
          border-color: var(--u-border);
          color: var(--u-t1);
        }
        .btn.danger {
          background: var(--u-red-bg);
          border-color: rgba(239, 68, 68, 0.25);
          color: var(--u-red);
        }
        .btn:disabled {
          opacity: 0.6;
        }
        .sync {
          align-items: center;
          border-top: 1px solid var(--u-border);
          display: flex;
          flex-wrap: wrap;
          gap: 12px;
          margin-top: 16px;
          padding-top: 14px;
        }
        .planbar {
          align-items: center;
          background: var(--u-teal-bg);
          border: 1px solid var(--u-teal-border);
          border-radius: 10px;
          color: #234;
          display: flex;
          flex-wrap: wrap;
          font-size: 13px;
          gap: 10px;
          justify-content: space-between;
          margin-bottom: 16px;
          padding: 11px 13px;
        }
        .planbar.generation_failed,
        .planbar.push_failed {
          background: var(--u-amber-bg);
          border-color: rgba(186, 117, 23, 0.3);
          color: var(--u-amber-text);
        }
        .planbar span:first-child {
          align-items: center;
          display: inline-flex;
          gap: 8px;
        }
        .planactions {
          display: flex;
          gap: 8px;
        }
        .spin {
          animation: spin 0.8s linear infinite;
          border: 2px solid var(--u-teal-border);
          border-radius: 50%;
          border-top-color: var(--u-teal);
          display: inline-block;
          height: 14px;
          width: 14px;
        }
        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }
        .grid {
          display: grid;
          gap: 14px;
          grid-template-columns: 1fr 1fr;
        }
        .full {
          grid-column: 1 / -1;
        }
        label {
          color: var(--u-t2);
          display: grid;
          font-size: 13px;
          gap: 6px;
        }
        input,
        select,
        textarea {
          background: #fff;
          border: 1px solid var(--u-border);
          border-radius: 9px;
          color: var(--u-t1);
          outline: none;
          padding: 10px 12px;
        }
        input:focus,
        select:focus,
        textarea:focus {
          border-color: var(--u-teal);
          box-shadow: 0 0 0 3px var(--u-teal-bg);
        }
        textarea {
          resize: vertical;
        }
        @media (max-width: 640px) {
          .grid {
            grid-template-columns: 1fr;
          }
        }
      `}</style>
    </div>
  );
}
