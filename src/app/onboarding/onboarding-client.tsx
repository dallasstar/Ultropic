"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import DeviceConnectModal from "@/app/(app)/device-connect-modal";

const TIME_ZONES = [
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

function browserTimeZone() {
  return (
    Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Singapore"
  );
}

export type OnboardingTraining = {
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

function Mark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path d="M14 30 A10 10 0 0 1 34 30 Z" fill="#F4A15D" />
      <line
        x1="11"
        y1="30"
        x2="37"
        y2="30"
        stroke="#9FE1CB"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

const STEP_TITLES = ["Welcome", "About you", "Your race", "Connect", "Build plan"];

export default function OnboardingClient({
  initialName,
  initialEmail,
  initialCountryCode,
  initialPostalCode,
  initialTimezone,
  initialTraining,
  linked,
  justLinked,
}: {
  initialName: string;
  initialEmail: string;
  initialCountryCode: "SG" | "OTHER";
  initialPostalCode: string;
  initialTimezone: string | null;
  initialTraining: OnboardingTraining;
  linked: boolean;
  justLinked: boolean;
}) {
  const router = useRouter();

  const hasProfile = Boolean(
    initialName.trim() &&
      (initialCountryCode === "OTHER" || initialPostalCode.trim()),
  );
  const hasTraining = Boolean(
    initialTraining.raceDate &&
      initialTraining.targetDistance &&
      initialTraining.targetSurface &&
      initialTraining.targetRaceTime &&
      initialTraining.goalsDescription,
  );
  const firstStep = justLinked
    ? 4
    : hasTraining
      ? linked
        ? 4
        : 3
      : hasProfile
        ? 2
        : 0;

  const [step, setStep] = useState(firstStep);
  const [name, setName] = useState(initialName);
  const [countryCode, setCountryCode] = useState<"SG" | "OTHER">(
    initialCountryCode,
  );
  const [postalCode, setPostalCode] = useState(initialPostalCode);
  const [timezone, setTimezone] = useState(
    initialTimezone ||
      (initialCountryCode === "OTHER" ? browserTimeZone() : "Asia/Singapore"),
  );
  const [training, setTraining] = useState(initialTraining);
  const [isLinked] = useState(linked || justLinked);
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function set<K extends keyof OnboardingTraining>(
    key: K,
    value: OnboardingTraining[K],
  ) {
    setTraining((c) => ({ ...c, [key]: value }));
  }

  async function saveProfile() {
    if (!name.trim() || (countryCode === "SG" && !postalCode.trim()) || !timezone) {
      setError(
        countryCode === "SG"
          ? "Please add your name and Singapore postal code."
          : "Please add your name and time zone.",
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/dashboard/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email: initialEmail,
          countryCode,
          postalCode: countryCode === "SG" ? postalCode : "",
          timezone: countryCode === "SG" ? "Asia/Singapore" : timezone,
        }),
      });
      if (!res.ok) throw new Error("Could not save your details.");
      setStep(2);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your details.");
    } finally {
      setBusy(false);
    }
  }

  async function saveTraining() {
    const raceTimeOk = /^\d+:[0-5]\d$/.test(training.targetRaceTime.trim());
    if (
      !training.goalsDescription.trim() ||
      !(Number(training.targetDistance) > 0) ||
      (training.targetElevationGain.trim() !== "" &&
        !(Number(training.targetElevationGain) >= 0)) ||
      !raceTimeOk ||
      !training.targetSurface ||
      !training.raceAmbition ||
      !training.raceDate
    ) {
      setError("Please complete every field. Use HH:MM for target time.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/dashboard/training", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...training, skipGenerate: true }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error ?? "Could not save your race goal.");
      setStep(3);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your race goal.");
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    setError("");
    try {
      const gen = await fetch("/api/dashboard/training/plan/regenerate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start: "tomorrow" }),
      });
      if (!gen.ok) {
        const data = (await gen.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(
          data?.error ?? "Could not start building your plan. Please try again.",
        );
      }
      const res = await fetch("/api/onboarding/complete", { method: "POST" });
      if (!res.ok) throw new Error("Could not finish setup.");
      router.push("/today");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not finish setup.");
      setBusy(false);
    }
  }

  return (
    <main className="onboarding">
      <div className="ob-card">
        <div className="ob-head">
          <Mark size={30} />
          <span className="ob-wm">Ultropic</span>
          {step > 0 ? (
            <span className="ob-step">
              Step {step} of 4 · {STEP_TITLES[step]}
            </span>
          ) : null}
        </div>

        {step > 0 ? (
          <div className="ob-dots">
            {[1, 2, 3, 4].map((s) => (
              <span key={s} className={s <= step ? "dot on" : "dot"} />
            ))}
          </div>
        ) : null}

        {step === 0 ? (
          <div className="ob-body">
            <h1>Your personal endurance coach.</h1>
            <p>
              We will build a training plan around your race goal, your schedule,
              and how your training actually goes. It takes about three minutes.
            </p>
            <ul className="ob-benefits">
              <li>A plan adapted to your real training</li>
              <li>Pacing built from your own runs</li>
              <li>Coaching that adapts when life gets in the way</li>
            </ul>
            <button className="ob-primary" onClick={() => setStep(1)} type="button">
              Get started →
            </button>
            <p className="hint" style={{ textAlign: "center" }}>
              Free for 14 days, then SGD 20/month · cancel anytime
            </p>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="ob-body">
            <h1>About you</h1>
            <label>
              Name
              <input
                onChange={(e) => setName(e.target.value)}
                type="text"
                value={name}
              />
            </label>
            <label>
              Country / region
              <select
                onChange={(e) => {
                  const next = e.target.value === "OTHER" ? "OTHER" : "SG";
                  setCountryCode(next);
                  if (next === "SG") {
                    setTimezone("Asia/Singapore");
                  } else {
                    setPostalCode("");
                    setTimezone((current) =>
                      current && current !== "Asia/Singapore"
                        ? current
                        : browserTimeZone(),
                    );
                  }
                }}
                value={countryCode}
              >
                <option value="SG">Singapore</option>
                <option value="OTHER">Outside Singapore</option>
              </select>
              {countryCode === "OTHER" ? (
                <span className="hint">
                  Route suggestions are currently available in Singapore only.
                </span>
              ) : null}
            </label>
            {countryCode === "SG" ? (
              <label>
                Home base (postal code)
                <input
                  onChange={(e) => setPostalCode(e.target.value)}
                  placeholder="e.g. 545078"
                  type="text"
                  value={postalCode}
                />
                <span className="hint">Used for local weather and nearby routes.</span>
              </label>
            ) : null}
            {countryCode === "OTHER" ? (
              <label>
                Time zone
                <select
                  onChange={(e) => setTimezone(e.target.value)}
                  value={timezone}
                >
                  {(TIME_ZONES.includes(timezone)
                    ? TIME_ZONES
                    : [timezone, ...TIME_ZONES]
                  ).map((tz) => (
                    <option key={tz} value={tz}>
                      {tz.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        ) : null}

        {step === 2 ? (
          <div className="ob-body">
            <h1>What are you training for?</h1>
            <label>
              Describe your goal
              <textarea
                onChange={(e) => set("goalsDescription", e.target.value)}
                placeholder="e.g. Finish my first trail half marathon feeling strong."
                rows={3}
                value={training.goalsDescription}
              />
            </label>
            <div className="ob-row">
              <label>
                Distance
                <input
                  min="0"
                  onChange={(e) => set("targetDistance", e.target.value)}
                  step="any"
                  type="number"
                  value={training.targetDistance}
                />
              </label>
              <label>
                Unit
                <select
                  onChange={(e) =>
                    set("targetDistanceUnit", e.target.value as "km" | "mi")
                  }
                  value={training.targetDistanceUnit}
                >
                  <option value="km">km</option>
                  <option value="mi">mi</option>
                </select>
              </label>
            </div>
            <div className="ob-row">
              <label>
                Elevation gain
                <input
                  min="0"
                  onChange={(e) => set("targetElevationGain", e.target.value)}
                  step="any"
                  type="number"
                  value={training.targetElevationGain}
                />
              </label>
              <label>
                Unit
                <select
                  onChange={(e) =>
                    set("targetElevationUnit", e.target.value as "m" | "ft")
                  }
                  value={training.targetElevationUnit}
                >
                  <option value="m">m</option>
                  <option value="ft">ft</option>
                </select>
              </label>
            </div>
            <div className="ob-row">
              <label>
                Target time (HH:MM)
                <input
                  onChange={(e) => set("targetRaceTime", e.target.value)}
                  placeholder="01:45"
                  type="text"
                  value={training.targetRaceTime}
                />
              </label>
              <label>
                Race date
                <input
                  onChange={(e) => set("raceDate", e.target.value)}
                  type="date"
                  value={training.raceDate}
                />
              </label>
            </div>
            <label>
              Surface
              <select
                onChange={(e) =>
                  set(
                    "targetSurface",
                    e.target.value as OnboardingTraining["targetSurface"],
                  )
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
                  set(
                    "raceAmbition",
                    e.target.value as OnboardingTraining["raceAmbition"],
                  )
                }
                value={training.raceAmbition}
              >
                <option value="">Select ambition</option>
                <option value="finish">Just finish</option>
                <option value="finish_strong">Finish strong</option>
                <option value="personal_best">Personal best</option>
              </select>
            </label>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="ob-body">
            <h1>Connect your watch</h1>
            <p>
              Ultropic is a much smarter coach when it can see your real runs.
              Connect your watch to calibrate your plan and sync workouts straight
              to it.
            </p>
            {isLinked ? (
              <p className="ob-linked">✓ Your watch is connected</p>
            ) : (
              <button
                className="ob-primary"
                onClick={() => setDeviceModalOpen(true)}
                type="button"
              >
                Connect your watch
              </button>
            )}
            <button className="ob-skip" onClick={() => setStep(4)} type="button">
              {isLinked ? "Continue" : "Skip for now — I can connect later"}
            </button>
          </div>
        ) : null}

        {step === 4 ? (
          <div className="ob-body">
            <h1>Build my plan</h1>
            <p>
              We will create your plan from your goal
              {isLinked ? " and your recent training" : ""}. You can adjust
              anything afterwards.
            </p>
            <button
              className="ob-primary"
              disabled={busy}
              onClick={() => void finish()}
              type="button"
            >
              {busy ? "Building…" : "Build my plan →"}
            </button>
          </div>
        ) : null}

        {error ? <p className="ob-error">{error}</p> : null}

        {step > 0 && step < 4 ? (
          <div className="ob-nav">
            <button
              className="ob-back"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              type="button"
            >
              ← Back
            </button>
            {step === 1 ? (
              <button
                className="ob-primary"
                disabled={busy}
                onClick={() => void saveProfile()}
                type="button"
              >
                {busy ? "Saving…" : "Next →"}
              </button>
            ) : null}
            {step === 2 ? (
              <button
                className="ob-primary"
                disabled={busy}
                onClick={() => void saveTraining()}
                type="button"
              >
                {busy ? "Saving…" : "Next →"}
              </button>
            ) : null}
          </div>
        ) : null}

        <p className="ob-foot">
          Your data stays private. You can adjust everything later.
        </p>
      </div>

      {deviceModalOpen ? (
        <DeviceConnectModal
          open
          onClose={() => setDeviceModalOpen(false)}
          alreadyConnected={isLinked}
          returnPath="onboarding"
        />
      ) : null}
    </main>
  );
}
