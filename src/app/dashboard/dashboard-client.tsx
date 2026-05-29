"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { authClient } from "@/lib/auth-client";

type DashboardTab =
  | "overview"
  | "training-plan"
  | "connections"
  | "training-configuration"
  | "user-profile";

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
};

export type SyncStateView = {
  lastSyncedAt: string | null;
  lastSyncError: string | null;
};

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

export type PlanStatus =
  | "queued"
  | "generating"
  | "generated"
  | "pushed"
  | "generation_failed"
  | "push_failed";

export type TrainingPlanView = {
  id: string;
  status: PlanStatus;
  updatedAt: string;
  requestedAt: string | null;
  generationError: string | null;
  pushError: string | null;
  workouts: Array<{
    date: string;
    description: string;
  }>;
} | null;

const IN_FLIGHT_STATUSES: PlanStatus[] = ["queued", "generating"];
const STALL_THRESHOLD_MS = 5 * 60 * 1000;
const PLAN_POLL_INTERVAL_MS = 3000;

function isPlanInFlight(plan: TrainingPlanView) {
  return Boolean(plan && IN_FLIGHT_STATUSES.includes(plan.status));
}

function isPlanStalled(plan: TrainingPlanView) {
  if (!plan || !isPlanInFlight(plan) || !plan.requestedAt) {
    return false;
  }
  return Date.now() - new Date(plan.requestedAt).getTime() > STALL_THRESHOLD_MS;
}

const TAB_ORDER: DashboardTab[] = [
  "overview",
  "training-plan",
  "connections",
  "training-configuration",
  "user-profile",
];

const TAB_LABELS: Record<DashboardTab, string> = {
  overview: "Overview",
  "training-plan": "Training Plan",
  connections: "Connections",
  "training-configuration": "Training Configuration",
  "user-profile": "User Profile",
};

function toTab(value?: string): DashboardTab {
  if (value && TAB_ORDER.includes(value as DashboardTab)) {
    return value as DashboardTab;
  }
  return "overview";
}

function isProfileComplete(profile: ProfileForm) {
  return Boolean(
    profile.name.trim() && profile.email.trim() && profile.postalCode.trim(),
  );
}

function isTrainingComplete(training: TrainingForm) {
  const distance = Number.parseFloat(training.targetDistance);
  const elevation = Number.parseFloat(training.targetElevationGain);
  const raceTimeMatch = training.targetRaceTime.trim().match(/^(\d+):([0-5]\d)$/);
  const raceTimeMinutes = raceTimeMatch
    ? Number.parseInt(raceTimeMatch[1], 10) * 60 +
      Number.parseInt(raceTimeMatch[2], 10)
    : 0;

  return Boolean(
    training.goalsDescription.trim() &&
      Number.isFinite(distance) &&
      distance > 0 &&
      Number.isFinite(elevation) &&
      elevation >= 0 &&
      raceTimeMinutes > 0 &&
      training.targetSurface &&
      training.raceDate,
  );
}

function formatRelativeTime(iso: string | null) {
  if (!iso) {
    return "never";
  }
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} hr ago`;
  }
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function formatPlanDate(date: string) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(`${date}T00:00:00`));
}

function formatPlanStatus(status: NonNullable<TrainingPlanView>["status"]) {
  if (status === "pushed") {
    return "Synced to Intervals.icu";
  }
  if (status === "push_failed") {
    return "Saved, sync needs attention";
  }
  if (status === "generation_failed") {
    return "Generation needs attention";
  }
  if (status === "queued" || status === "generating") {
    return "Building your plan";
  }
  return "Saved";
}

export default function DashboardClient({
  initialTab,
  userName,
  initialConnection,
  initialConnectionMessage,
  initialProfile,
  initialTraining,
  initialTrainingPlan,
  initialSyncState,
}: {
  initialTab?: string;
  userName: string;
  initialConnection: IntervalsStatus;
  initialConnectionMessage: { type: "success" | "error"; text: string } | null;
  initialProfile: ProfileForm;
  initialTraining: TrainingForm;
  initialTrainingPlan: TrainingPlanView;
  initialSyncState: SyncStateView;
}) {
  const router = useRouter();
  const { data: session, isPending, refetch } = authClient.useSession();
  const [activeTab, setActiveTab] = useState<DashboardTab>(toTab(initialTab));
  const [connection, setConnection] = useState<IntervalsStatus>(initialConnection);
  const [connectionMessage, setConnectionMessage] = useState(
    initialConnectionMessage,
  );
  const [profile, setProfile] = useState<ProfileForm>(initialProfile);
  const [training, setTraining] = useState<TrainingForm>(initialTraining);
  const [trainingPlan, setTrainingPlan] =
    useState<TrainingPlanView>(initialTrainingPlan);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [planMessage, setPlanMessage] = useState<string>("");
  const [profileMessage, setProfileMessage] = useState<string>("");
  const [trainingMessage, setTrainingMessage] = useState<string>("");
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingTraining, setIsSavingTraining] = useState(false);
  const [isUnlinking, setIsUnlinking] = useState(false);
  const [syncState, setSyncState] = useState<SyncStateView>(initialSyncState);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");

  const completion = useMemo(
    () => ({
      connection: connection.linked,
      profile: isProfileComplete(profile),
      training: isTrainingComplete(training),
    }),
    [connection, profile, training],
  );

  async function handleSignOut() {
    setIsSigningOut(true);
    setSignOutError("");
    try {
      const result = await authClient.signOut();
      if (result.error) {
        throw new Error(result.error.message ?? "Could not sign out.");
      }
      await refetch();
      router.replace("/");
      router.refresh();
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : "Could not sign out.");
    } finally {
      setIsSigningOut(false);
    }
  }

  useEffect(() => {
    if (!isPending && !session) {
      router.replace("/");
    }
  }, [isPending, router, session]);

  // While a plan is queued/generating, poll for its status until it settles.
  const planInFlight = isPlanInFlight(trainingPlan);
  useEffect(() => {
    if (!planInFlight) {
      return;
    }

    let cancelled = false;
    const interval = setInterval(async () => {
      try {
        const response = await fetch("/api/dashboard/training");
        if (!response.ok) {
          return;
        }
        const payload = (await response.json().catch(() => null)) as
          | { trainingPlan?: TrainingPlanView }
          | null;
        if (!cancelled && payload && "trainingPlan" in payload) {
          setTrainingPlan(payload.trainingPlan ?? null);
        }
      } catch {
        // Ignore transient polling errors; the next tick retries.
      }
    }, PLAN_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [planInFlight]);

  async function regeneratePlan() {
    setIsRegenerating(true);
    setPlanMessage("");
    try {
      const response = await fetch("/api/dashboard/training/plan/regenerate", {
        method: "POST",
      });
      const payload = (await response.json().catch(() => null)) as
        | { error?: string; alreadyInFlight?: boolean; trainingPlan?: TrainingPlanView }
        | null;
      if (!response.ok) {
        throw new Error(payload?.error ?? "Could not start plan generation.");
      }
      if (payload && "trainingPlan" in payload) {
        setTrainingPlan(payload.trainingPlan ?? null);
      }
      setPlanMessage(
        payload?.alreadyInFlight
          ? "A plan is already being generated."
          : "Generating your plan…",
      );
    } catch (error) {
      setPlanMessage(
        error instanceof Error
          ? error.message
          : "Could not start plan generation.",
      );
    } finally {
      setIsRegenerating(false);
    }
  }

  async function handleUnlink() {
    setIsUnlinking(true);
    setConnectionMessage(null);
    try {
      const response = await fetch("/api/integrations/intervals", {
        method: "DELETE",
      });
      if (!response.ok) {
        throw new Error("Could not unlink your Intervals.icu account.");
      }
      setConnection({ linked: false });
      setConnectionMessage({
        type: "success",
        text: "Your Intervals.icu account has been unlinked.",
      });
    } catch (error) {
      setConnectionMessage({
        type: "error",
        text:
          error instanceof Error
            ? error.message
            : "Could not unlink your Intervals.icu account.",
      });
    } finally {
      setIsUnlinking(false);
    }
  }

  async function syncNow() {
    setIsSyncing(true);
    try {
      const response = await fetch("/api/integrations/intervals/sync", {
        method: "POST",
      });
      const payload = (await response.json().catch(() => null)) as
        | { syncState?: SyncStateView }
        | null;
      if (payload?.syncState) {
        setSyncState(payload.syncState);
      }
    } catch {
      // Leave the last known sync state in place on transient errors.
    } finally {
      setIsSyncing(false);
    }
  }

  async function saveProfile() {
    setIsSavingProfile(true);
    setProfileMessage("");
    try {
      const response = await fetch("/api/dashboard/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      });
      const payload = (await response.json().catch(() => null)) as
        | { error?: string; profile?: ProfileForm }
        | null;
      if (!response.ok) {
        throw new Error(payload?.error ?? "Failed to save profile.");
      }
      if (payload?.profile) {
        setProfile(payload.profile);
      }
      setProfileMessage("Profile saved.");
    } catch (error) {
      setProfileMessage(
        error instanceof Error ? error.message : "Failed to save profile.",
      );
    } finally {
      setIsSavingProfile(false);
    }
  }

  async function saveTraining() {
    setIsSavingTraining(true);
    setTrainingMessage("");
    try {
      const response = await fetch("/api/dashboard/training", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(training),
      });
      const payload = (await response.json().catch(() => null)) as
        | {
            error?: string;
            training?: TrainingForm;
            trainingPlan?: TrainingPlanView;
          }
        | null;
      if (!response.ok) {
        throw new Error(
          payload?.error ?? "Failed to save training configuration.",
        );
      }
      if (payload?.training) {
        setTraining(payload.training);
      }
      if (payload && "trainingPlan" in payload) {
        setTrainingPlan(payload.trainingPlan ?? null);
      }
      setPlanMessage("");
      setTrainingMessage(
        "Training configuration saved. Building your two-week plan…",
      );
      setActiveTab("training-plan");
    } catch (error) {
      setTrainingMessage(
        error instanceof Error
          ? error.message
          : "Failed to save training configuration.",
      );
    } finally {
      setIsSavingTraining(false);
    }
  }

  const pendingSteps = [
    !completion.connection ? "Link your Intervals.icu account in Connections." : "",
    !completion.profile ? "Complete your User Profile (name, email, postal code)." : "",
    !completion.training
      ? "Complete your Training Configuration to prepare your plan."
      : "",
  ].filter(Boolean);

  if (isPending) {
    return (
      <main className="shell shell-single">
        <section className="card compact-card">
          <h1>Loading dashboard...</h1>
        </section>
      </main>
    );
  }

  return (
    <main className="shell shell-single">
      <section className="card dashboard-card">
        <header className="dashboard-header">
          <div>
            <p className="eyebrow">Dashboard</p>
            <h1>
              {userName ? `${userName}'s dashboard` : "Your dashboard"}
            </h1>
            <p className="muted">
              Track setup progress, connect accounts, and configure your training
              target.
            </p>
            {signOutError ? <p className="error">{signOutError}</p> : null}
          </div>
          <div className="header-actions">
            <Link className="text-link" href="/">
              Home
            </Link>
            <button
              className="button button-secondary"
              disabled={isSigningOut}
              onClick={() => void handleSignOut()}
              type="button"
            >
              {isSigningOut ? "Signing out..." : "Sign out"}
            </button>
          </div>
        </header>

        <nav className="dashboard-tabs" role="tablist" aria-label="Dashboard tabs">
          {TAB_ORDER.map((tab) => (
            <button
              key={tab}
              className={activeTab === tab ? "tab active" : "tab"}
              onClick={() => setActiveTab(tab)}
              role="tab"
              type="button"
            >
              {TAB_LABELS[tab]}
            </button>
          ))}
        </nav>

        {activeTab === "overview" ? (
          <section className="panel">
            <h2>Overview</h2>
            <div className="overview-grid">
              <article className="overview-item">
                <h3>Connections</h3>
                <p
                  className={
                    completion.connection ? "status-pill complete" : "status-pill"
                  }
                >
                  {completion.connection ? "Completed" : "Not completed"}
                </p>
              </article>
              <article className="overview-item">
                <h3>User Profile</h3>
                <p
                  className={
                    completion.profile ? "status-pill complete" : "status-pill"
                  }
                >
                  {completion.profile ? "Completed" : "Not completed"}
                </p>
              </article>
              <article className="overview-item">
                <h3>Training Configuration</h3>
                <p
                  className={
                    completion.training ? "status-pill complete" : "status-pill"
                  }
                >
                  {completion.training ? "Completed" : "Not completed"}
                </p>
              </article>
            </div>
            {pendingSteps.length > 0 ? (
              <>
                <p className="overview-guidance">
                  You still need to complete these setup steps:
                </p>
                <ul className="overview-list">
                  {pendingSteps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="success">
                Great progress. All setup sections are complete and ready for plan
                generation.
              </p>
            )}
          </section>
        ) : null}

        {activeTab === "training-plan" ? (
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h2>Training Plan</h2>
                {trainingPlan ? (
                  <p className="status-meta">
                    {formatPlanStatus(trainingPlan.status)}. Updated{" "}
                    {new Date(trainingPlan.updatedAt).toLocaleString()}.
                  </p>
                ) : null}
              </div>
              {trainingPlan &&
              (!isPlanInFlight(trainingPlan) || isPlanStalled(trainingPlan)) ? (
                <button
                  className="button button-secondary"
                  disabled={isRegenerating}
                  onClick={() => void regeneratePlan()}
                  type="button"
                >
                  {isRegenerating ? "Starting..." : "Regenerate plan"}
                </button>
              ) : null}
            </div>

            {planMessage ? <p className="muted-note">{planMessage}</p> : null}

            {isPlanInFlight(trainingPlan) && !isPlanStalled(trainingPlan) ? (
              <div className="empty-state">
                <div className="building-row">
                  <span className="spinner" aria-hidden="true" />
                  <h3>Building your plan...</h3>
                </div>
                <p>
                  This usually takes 10-30 seconds. You can leave this tab open.
                </p>
                <ul className="overview-list">
                  <li>Reading your recent training history</li>
                  <li>Calibrating fitness and paces from your data</li>
                  <li>Building your two-week plan</li>
                  <li>Syncing workouts to your Intervals.icu calendar</li>
                </ul>
              </div>
            ) : isPlanStalled(trainingPlan) ? (
              <div className="empty-state">
                <h3>This is taking longer than expected</h3>
                <p>
                  Your plan has not finished generating. You can try again with
                  Regenerate plan above.
                </p>
              </div>
            ) : trainingPlan?.status === "generation_failed" ? (
              <div className="empty-state">
                <h3>We could not generate your plan</h3>
                <p>
                  {trainingPlan.generationError ??
                    "Something went wrong while generating your plan."}
                </p>
              </div>
            ) : trainingPlan?.workouts.length ? (
              <>
                {trainingPlan.status === "push_failed" ? (
                  <p className="error">
                    Your plan was saved but could not sync to Intervals.icu
                    {trainingPlan.pushError
                      ? `: ${trainingPlan.pushError}`
                      : "."}{" "}
                    Try Regenerate plan.
                  </p>
                ) : null}
                <ol className="plan-list">
                  {trainingPlan.workouts.map((workout) => (
                    <li
                      className="plan-item"
                      key={`${workout.date}-${workout.description}`}
                    >
                      <time className="plan-date" dateTime={workout.date}>
                        {formatPlanDate(workout.date)}
                      </time>
                      <p className="plan-description">{workout.description}</p>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <div className="empty-state">
                <h3>No training plan yet</h3>
                <p>
                  Save your Training Configuration first. Once Ultropic generates
                  your plan, your next two weeks of workouts will appear here.
                </p>
                <button
                  className="button button-secondary"
                  onClick={() => setActiveTab("training-configuration")}
                  type="button"
                >
                  Go to Training Configuration
                </button>
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "connections" ? (
          <section className="panel">
            <h2>Connections</h2>
            {connectionMessage ? (
              <p
                className={connectionMessage.type === "error" ? "error" : "success"}
              >
                {connectionMessage.text}
              </p>
            ) : null}
            <p className="status-line">
              <strong>Status:</strong>{" "}
              {connection.linked
                ? `Connected as athlete ${connection.athleteId}`
                : "Not connected"}
            </p>
            {connection.linked ? (
              <p className="status-meta">
                Last updated {new Date(connection.updatedAt).toLocaleString()}
              </p>
            ) : null}

            <div className="button-row">
              {connection.linked ? (
                <>
                  <a className="button button-secondary" href="/api/integrations/intervals/connect">
                    Relink Intervals.icu
                  </a>
                  <button
                    className="button button-danger"
                    disabled={isUnlinking}
                    onClick={() => void handleUnlink()}
                    type="button"
                  >
                    {isUnlinking ? "Disconnecting..." : "Disconnect account"}
                  </button>
                </>
              ) : (
                <a className="button" href="/api/integrations/intervals/connect">
                  Link Intervals.icu account
                </a>
              )}
            </div>

            {connection.linked ? (
              <div className="sync-block">
                <p className="status-meta">
                  {syncState.lastSyncError
                    ? `Last sync attempt ${formatRelativeTime(
                        syncState.lastSyncedAt,
                      )}.`
                    : `Training history last synced ${formatRelativeTime(
                        syncState.lastSyncedAt,
                      )}.`}
                </p>
                {syncState.lastSyncError ? (
                  <p className="error">
                    That attempt had a problem: {syncState.lastSyncError}
                  </p>
                ) : null}
                <button
                  className="button button-secondary"
                  disabled={isSyncing}
                  onClick={() => void syncNow()}
                  type="button"
                >
                  {isSyncing ? "Syncing..." : "Sync now"}
                </button>
              </div>
            ) : null}
          </section>
        ) : null}

        {activeTab === "training-configuration" ? (
          <section className="panel">
            <h2>Training Configuration</h2>
            <form
              className="form-grid"
              onSubmit={(event) => {
                event.preventDefault();
                void saveTraining();
              }}
            >
              <label>
                Description of goals
                <textarea
                  onChange={(event) =>
                    setTraining((current) => ({
                      ...current,
                      goalsDescription: event.target.value,
                    }))
                  }
                  placeholder="Describe what you want to achieve for your target race."
                  rows={5}
                  value={training.goalsDescription}
                />
              </label>

              <div className="row two-columns">
                <label>
                  Target distance
                  <input
                    min="0"
                    onChange={(event) =>
                      setTraining((current) => ({
                        ...current,
                        targetDistance: event.target.value,
                      }))
                    }
                    step="any"
                    type="number"
                    value={training.targetDistance}
                  />
                </label>
                <label>
                  Unit
                  <select
                    onChange={(event) =>
                      setTraining((current) => ({
                        ...current,
                        targetDistanceUnit: event.target.value as "km" | "mi",
                      }))
                    }
                    value={training.targetDistanceUnit}
                  >
                    <option value="km">km</option>
                    <option value="mi">mi</option>
                  </select>
                </label>
              </div>

              <div className="row two-columns">
                <label>
                  Target elevation gain
                  <input
                    min="0"
                    onChange={(event) =>
                      setTraining((current) => ({
                        ...current,
                        targetElevationGain: event.target.value,
                      }))
                    }
                    step="any"
                    type="number"
                    value={training.targetElevationGain}
                  />
                </label>
                <label>
                  Unit
                  <select
                    onChange={(event) =>
                      setTraining((current) => ({
                        ...current,
                        targetElevationUnit: event.target.value as "m" | "ft",
                      }))
                    }
                    value={training.targetElevationUnit}
                  >
                    <option value="m">m</option>
                    <option value="ft">ft</option>
                  </select>
                </label>
              </div>

              <label>
                Target race time (HH:MM)
                <input
                  onChange={(event) =>
                    setTraining((current) => ({
                      ...current,
                      targetRaceTime: event.target.value,
                    }))
                  }
                  pattern="[0-9]+:[0-5][0-9]"
                  placeholder="01:30"
                  type="text"
                  value={training.targetRaceTime}
                />
                <span className="field-hint">Use HH:MM, such as 01:30 or 10:00.</span>
              </label>

              <label>
                Target surface
                <select
                  onChange={(event) =>
                    setTraining((current) => ({
                      ...current,
                      targetSurface: event.target.value as TrainingForm["targetSurface"],
                    }))
                  }
                  value={training.targetSurface}
                >
                  <option value="">Select target surface</option>
                  <option value="technical_trail">Technical trail</option>
                  <option value="runnable_trail">Runnable trail</option>
                  <option value="pavement">Pavement</option>
                </select>
              </label>

              <label>
                Race date
                <input
                  onChange={(event) =>
                    setTraining((current) => ({
                      ...current,
                      raceDate: event.target.value,
                    }))
                  }
                  type="date"
                  value={training.raceDate}
                />
              </label>

              {trainingMessage ? <p className="muted-note">{trainingMessage}</p> : null}

              <button className="button" disabled={isSavingTraining} type="submit">
                {isSavingTraining ? "Saving..." : "Save training configuration"}
              </button>
            </form>
          </section>
        ) : null}

        {activeTab === "user-profile" ? (
          <section className="panel">
            <h2>User Profile</h2>
            <form
              className="form-grid"
              onSubmit={(event) => {
                event.preventDefault();
                void saveProfile();
              }}
            >
              <label>
                Name
                <input
                  onChange={(event) =>
                    setProfile((current) => ({ ...current, name: event.target.value }))
                  }
                  type="text"
                  value={profile.name}
                />
              </label>

              <label>
                Email address
                <input
                  onChange={(event) =>
                    setProfile((current) => ({
                      ...current,
                      email: event.target.value,
                    }))
                  }
                  type="email"
                  value={profile.email}
                />
              </label>

              <label>
                Postal code
                <input
                  onChange={(event) =>
                    setProfile((current) => ({
                      ...current,
                      postalCode: event.target.value,
                    }))
                  }
                  type="text"
                  value={profile.postalCode}
                />
              </label>

              {profileMessage ? <p className="muted-note">{profileMessage}</p> : null}

              <button className="button" disabled={isSavingProfile} type="submit">
                {isSavingProfile ? "Saving..." : "Save profile"}
              </button>
            </form>
          </section>
        ) : null}
      </section>

      <style jsx>{`
        .dashboard-card {
          padding: clamp(1.25rem, 3vw, 2rem);
          width: min(100%, 1120px);
        }

        .dashboard-header {
          align-items: flex-start;
          display: flex;
          gap: 1rem;
          justify-content: space-between;
          margin-bottom: 1rem;
        }

        .dashboard-header > div:first-child {
          min-width: 0;
        }

        .dashboard-header h1 {
          font-size: clamp(2.15rem, 3.2vw, 3.15rem);
          line-height: 1.08;
          max-width: min(100%, calc(100vw - 30rem));
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .header-actions {
          align-items: center;
          display: flex;
          gap: 0.75rem;
          justify-content: flex-end;
          min-width: 220px;
        }

        .header-actions .text-link,
        .header-actions .button {
          min-height: 42px;
          white-space: nowrap;
        }

        .header-actions .text-link {
          align-items: center;
          border: 1px solid transparent;
          border-radius: 8px;
          display: inline-flex;
          padding: 0.7rem 0.85rem;
        }

        .dashboard-tabs {
          background: var(--surface-soft);
          border: 1px solid var(--border);
          border-radius: 8px;
          display: grid;
          gap: 0.25rem;
          grid-template-columns: 1fr 1fr 1fr 1.22fr 1fr;
          margin-bottom: 1.25rem;
          padding: 0.25rem;
        }

        .tab {
          background: transparent;
          border: 1px solid transparent;
          border-radius: 6px;
          color: var(--text);
          cursor: pointer;
          font-size: 0.94rem;
          font-weight: 700;
          line-height: 1.2;
          min-height: 44px;
          padding: 0.65rem 0.55rem;
          text-align: center;
        }

        .tab.active {
          background: #fff;
          border-color: rgba(7, 87, 69, 0.18);
          box-shadow: 0 8px 18px rgba(23, 52, 46, 0.08);
          color: var(--accent);
        }

        .panel {
          background: linear-gradient(180deg, #fff, #fbfcf8);
          border: 1px solid var(--border);
          border-radius: 8px;
          padding: 1.25rem;
        }

        .panel h2 {
          margin-bottom: 1rem;
        }

        .panel-heading {
          align-items: flex-start;
          display: flex;
          justify-content: space-between;
          margin-bottom: 1rem;
        }

        .panel-heading h2 {
          margin-bottom: 0.35rem;
        }

        .overview-grid {
          display: grid;
          gap: 0.75rem;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          margin: 0.85rem 0;
        }

        .overview-item {
          background: #fff;
          border: 1px solid var(--border);
          border-radius: 8px;
          display: grid;
          gap: 0.65rem;
          min-height: 96px;
          padding: 0.9rem;
        }

        .overview-item h3 {
          color: var(--text-strong);
          font-size: 1rem;
          margin: 0;
        }

        .overview-item p {
          margin: 0;
        }

        .status-pill {
          align-items: center;
          background: var(--surface-warm);
          border: 1px solid rgba(232, 97, 28, 0.24);
          border-radius: 999px;
          color: #9d4318;
          display: inline-flex;
          font-size: 0.85rem;
          font-weight: 750;
          justify-content: center;
          justify-self: start;
          line-height: 1;
          min-height: 30px;
          padding: 0.4rem 0.7rem;
        }

        .status-pill.complete {
          background: var(--accent-soft);
          border-color: rgba(7, 87, 69, 0.2);
          color: var(--accent);
        }

        .overview-guidance {
          margin-bottom: 0.5rem;
        }

        .overview-list {
          display: grid;
          gap: 0.45rem;
          margin: 0;
          padding-left: 1.15rem;
        }

        .overview-list li {
          color: var(--muted);
          line-height: 1.55;
        }

        .plan-list {
          display: grid;
          gap: 0.75rem;
          list-style: none;
          margin: 0;
          padding: 0;
        }

        .plan-item {
          align-items: start;
          background: #fff;
          border: 1px solid var(--border);
          border-radius: 8px;
          display: grid;
          gap: 1rem;
          grid-template-columns: minmax(96px, 0.24fr) minmax(0, 1fr);
          padding: 0.9rem 1rem;
        }

        .plan-date {
          color: var(--accent);
          font-size: 0.9rem;
          font-weight: 800;
          line-height: 1.35;
        }

        .plan-description {
          color: var(--text);
          line-height: 1.55;
          margin: 0;
        }

        .empty-state {
          background: #fff;
          border: 1px solid var(--border);
          border-radius: 8px;
          display: grid;
          gap: 0.75rem;
          padding: 1rem;
        }

        .building-row {
          align-items: center;
          display: flex;
          gap: 0.65rem;
        }

        .building-row h3 {
          margin: 0;
        }

        .spinner {
          animation: spin 0.8s linear infinite;
          border: 2px solid var(--border);
          border-radius: 50%;
          border-top-color: var(--accent);
          display: inline-block;
          height: 18px;
          width: 18px;
        }

        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }

        .empty-state h3,
        .empty-state p {
          margin: 0;
        }

        .empty-state p {
          color: var(--muted);
          line-height: 1.55;
        }

        .empty-state .button {
          justify-self: start;
        }

        .form-grid {
          display: grid;
          gap: 1rem;
        }

        .row {
          display: grid;
          gap: 0.75rem;
        }

        .two-columns {
          grid-template-columns: 1fr 180px;
        }

        label {
          color: var(--muted);
          display: grid;
          font-size: 0.93rem;
          font-weight: 650;
          gap: 0.45rem;
        }

        .field-hint {
          color: var(--muted);
          font-size: 0.82rem;
          font-weight: 500;
          line-height: 1.4;
        }

        input,
        textarea,
        select {
          background: #fff;
          border: 1px solid var(--border);
          border-radius: 8px;
          color: var(--text);
          font-weight: 500;
          min-height: 42px;
          outline: none;
          padding: 0.7rem 0.85rem;
        }

        input:focus,
        textarea:focus,
        select:focus {
          border-color: var(--accent);
          box-shadow: 0 0 0 3px rgba(7, 87, 69, 0.12);
        }

        textarea {
          resize: vertical;
        }

        .muted-note {
          background: var(--surface-soft);
          border: 1px solid var(--border);
          border-radius: 8px;
          color: var(--muted);
          margin: 0;
          padding: 0.8rem 0.9rem;
        }

        .status-line,
        .status-meta {
          margin: 0.5rem 0;
        }

        .sync-block {
          border-top: 1px solid var(--border);
          display: grid;
          gap: 0.6rem;
          justify-items: start;
          margin-top: 1.25rem;
          padding-top: 1rem;
        }

        @media (max-width: 900px) {
          .dashboard-tabs {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }

          .overview-grid {
            grid-template-columns: 1fr;
          }
        }

        @media (max-width: 640px) {
          .dashboard-card {
            padding: 1rem;
          }

          .dashboard-header {
            flex-direction: column;
            gap: 0.75rem;
            margin-bottom: 0.85rem;
          }

          .dashboard-header h1 {
            font-size: clamp(1.75rem, 8vw, 2.25rem);
            line-height: 1.05;
            max-width: none;
            overflow: visible;
            text-overflow: clip;
            white-space: normal;
          }

          .dashboard-header .muted {
            font-size: 0.98rem;
            line-height: 1.55;
          }

          .header-actions {
            display: grid;
            grid-template-columns: 1fr 1fr;
            min-width: 0;
            width: 100%;
          }

          .header-actions .text-link,
          .header-actions .button {
            justify-content: center;
            width: 100%;
          }

          .dashboard-tabs {
            gap: 0.25rem;
            margin-bottom: 1rem;
          }

          .tab {
            font-size: 0.86rem;
            min-height: 42px;
            padding: 0.5rem 0.35rem;
          }

          .panel {
            padding: 1rem;
          }

          .panel h2 {
            font-size: 1.35rem;
            margin-bottom: 0.85rem;
          }

          .overview-grid {
            gap: 0.6rem;
            margin: 0.75rem 0;
          }

          .overview-item {
            min-height: auto;
            padding: 0.85rem;
          }

          .panel-heading {
            display: block;
          }

          .plan-item {
            gap: 0.35rem;
            grid-template-columns: 1fr;
            padding: 0.85rem;
          }

          .status-pill {
            font-size: 0.8rem;
            min-height: 28px;
          }

          .two-columns {
            grid-template-columns: 1fr;
          }
        }

        @media (max-width: 390px) {
          .dashboard-tabs {
            grid-template-columns: 1fr;
          }

          .tab {
            min-height: 40px;
          }
        }
      `}</style>
    </main>
  );
}
