"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DISTANCES = [
  { label: "5K", km: 5 },
  { label: "10K", km: 10 },
  { label: "Half marathon", km: 21.1 },
  { label: "Marathon", km: 42.2 },
  // Granular ultra distances so "elevation gain over that distance" has meaning
  // (the vert ramp keys off gain-per-km = elevation ÷ distance).
  { label: "50K ultra", km: 50 },
  { label: "100K ultra", km: 100 },
  { label: "100 mile (160K)", km: 160.9 },
];
type Ambition = "finish" | "finish_strong" | "personal_best";
type Surface = "" | "technical_trail" | "runnable_trail" | "pavement";

function paceToSeconds(mmss: string): number | null {
  const m = mmss.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
function timeToMinutes(hhmm: string): number | null {
  const m = hhmm.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export type OnboardingInitial = {
  goalType: "general" | "race";
  distanceKm: number;
  ambition: Ambition;
  availableDays: string[];
  weeklyVolumeKm: string;
  zone2Pace: string;
  goalsNote: string;
  surface: Surface;
  elev: string;
  raceDistance: string;
  raceTime: string;
  raceDate: string;
};

export default function OnboardingModal({
  open,
  onClose,
  intervalsConnected,
  initial,
  title = "Build your plan",
}: {
  open: boolean;
  onClose: () => void;
  intervalsConnected: boolean;
  initial?: OnboardingInitial;
  title?: string;
}) {
  const router = useRouter();
  const [volume, setVolume] = useState(initial?.weeklyVolumeKm ?? "");
  // Pre-filled (editing) → default to whatever they typed before, not device.
  const [useDeviceVolume, setUseDeviceVolume] = useState(
    initial ? false : intervalsConnected,
  );
  const [pace, setPace] = useState(initial?.zone2Pace ?? "");
  const [useDevicePace, setUseDevicePace] = useState(
    initial ? false : intervalsConnected,
  );
  const [days, setDays] = useState<string[]>(initial?.availableDays ?? []);
  const [goalType, setGoalType] = useState<"general" | "race">(
    initial?.goalType ?? "general",
  );
  const [distanceKm, setDistanceKm] = useState(initial?.distanceKm ?? 21.1);
  const [ambition, setAmbition] = useState<Ambition>(
    initial?.ambition ?? "finish_strong",
  );
  const [goalsNote, setGoalsNote] = useState(initial?.goalsNote ?? "");
  const [surface, setSurface] = useState<Surface>(initial?.surface ?? "");
  const [elev, setElev] = useState(initial?.elev ?? "");
  const [raceDistance, setRaceDistance] = useState(initial?.raceDistance ?? "");
  const [raceTime, setRaceTime] = useState(initial?.raceTime ?? "");
  const [raceDate, setRaceDate] = useState(initial?.raceDate ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  function toggleDay(d: string) {
    setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));
  }

  async function submit() {
    setError("");
    if (!useDeviceVolume && !(volume.trim() !== "" && Number(volume) >= 0)) {
      setError("Enter your weekly distance.");
      return;
    }
    if (days.length < 1) {
      setError("Pick at least one day you can run.");
      return;
    }
    if (goalType === "race" && (!(Number(raceDistance) > 0) || !raceDate)) {
      setError("Add your race distance and date.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/onboarding/survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goalType,
          ambition,
          priorityDistanceKm: distanceKm,
          availableDays: days,
          goalsDescription: goalsNote.trim(),
          surface,
          elevationGainM: elev ? Number(elev) : null,
          useDeviceVolume,
          weeklyVolumeKm: useDeviceVolume ? null : Number(volume),
          useDevicePace,
          zone2PaceSeconds: useDevicePace ? null : paceToSeconds(pace),
          ...(goalType === "race"
            ? {
                raceDistanceKm: Number(raceDistance),
                raceTargetTimeMinutes: timeToMinutes(raceTime),
                raceDate,
              }
            : {}),
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(d?.error ?? "Couldn't build your plan. Please try again.");
        setBusy(false);
        return;
      }
      onClose();
      router.refresh();
    } catch {
      setError("Couldn't build your plan. Please try again.");
      setBusy(false);
    }
  }

  const deviceTag = <span className="ob-fromdevice">from your watch</span>;

  return (
    <div className="ob-modal-overlay" onClick={onClose}>
      <div
        className="ob-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Build your plan"
      >
        <div className="ob-modal-head">
          <span className="ob-modal-title">{title}</span>
          <button className="ob-modal-x" onClick={onClose} type="button" aria-label="Close">
            ✕
          </button>
        </div>
        <p className="ob-modal-sub">Survey · plan · connect device</p>

        <label className="ob-q">
          Average km per week (past 4 weeks)
          {intervalsConnected ? (
            <button
              type="button"
              className={`ob-chip ${useDeviceVolume ? "on" : ""}`}
              onClick={() => setUseDeviceVolume((v) => !v)}
            >
              {deviceTag}
            </button>
          ) : null}
          {!useDeviceVolume ? (
            <span className="ob-inline">
              <input
                inputMode="decimal"
                onChange={(e) => setVolume(e.target.value)}
                placeholder="e.g. 30"
                value={volume}
              />
              <span className="ob-unit">km / week</span>
            </span>
          ) : (
            <span className="ob-note">{"We'll read this from your device."}</span>
          )}
        </label>

        <label className="ob-q">
          Usual easy (Zone 2) pace
          {intervalsConnected ? (
            <button
              type="button"
              className={`ob-chip ${useDevicePace ? "on" : ""}`}
              onClick={() => setUseDevicePace((v) => !v)}
            >
              {deviceTag}
            </button>
          ) : null}
          {!useDevicePace ? (
            <span className="ob-inline">
              <input
                onChange={(e) => setPace(e.target.value)}
                placeholder="6:15"
                value={pace}
              />
              <span className="ob-unit">min / km · optional</span>
            </span>
          ) : (
            <span className="ob-note">{"We'll read this from your device."}</span>
          )}
        </label>

        <div className="ob-q">
          Days you can run
          <div className="ob-days">
            {DAYS.map((d) => (
              <button
                key={d}
                type="button"
                className={`ob-day ${days.includes(d) ? "on" : ""}`}
                onClick={() => toggleDay(d)}
              >
                {d}
              </button>
            ))}
          </div>
        </div>

        <div className="ob-q">
          Your goal
          <div className="ob-goals">
            <button
              type="button"
              className={`ob-goal ${goalType === "general" ? "on" : ""}`}
              onClick={() => setGoalType("general")}
            >
              General improvement
            </button>
            <button
              type="button"
              className={`ob-goal ${goalType === "race" ? "on" : ""}`}
              onClick={() => setGoalType("race")}
            >
              Race-specific
            </button>
          </div>
        </div>

        <label className="ob-q">
          Distance to specialise in
          <select
            onChange={(e) => setDistanceKm(Number(e.target.value))}
            value={distanceKm}
          >
            {DISTANCES.map((d) => (
              <option key={d.km} value={d.km}>
                {d.label}
              </option>
            ))}
          </select>
        </label>

        <label className="ob-q">
          Terrain you train / race on
          <select
            onChange={(e) => setSurface(e.target.value as Surface)}
            value={surface}
          >
            <option value="">Select terrain</option>
            <option value="pavement">Road / pavement</option>
            <option value="runnable_trail">Runnable trail</option>
            <option value="technical_trail">Technical trail</option>
          </select>
        </label>

        <label className="ob-q">
          Typical elevation gain over that distance (m) · optional
          <input
            inputMode="numeric"
            onChange={(e) => setElev(e.target.value)}
            placeholder="e.g. 300"
            value={elev}
          />
        </label>

        <label className="ob-q">
          How hard do you want to go at it?
          <select
            onChange={(e) => setAmbition(e.target.value as Ambition)}
            value={ambition}
          >
            <option value="finish">Just finish / build base</option>
            <option value="finish_strong">Finish strong</option>
            <option value="personal_best">Personal best</option>
          </select>
        </label>

        <label className="ob-q">
          Anything else we should know? · optional
          <textarea
            onChange={(e) => setGoalsNote(e.target.value)}
            placeholder="Injuries, time constraints, what you're training for, how you like to train…"
            rows={3}
            value={goalsNote}
          />
        </label>

        {goalType === "race" ? (
          <div className="ob-race">
            <label className="ob-q">
              Race distance (km)
              <input
                inputMode="decimal"
                onChange={(e) => setRaceDistance(e.target.value)}
                placeholder="e.g. 21.1"
                value={raceDistance}
              />
            </label>
            <label className="ob-q">
              Target finish time (H:MM) · optional
              <input
                onChange={(e) => setRaceTime(e.target.value)}
                placeholder="1:45"
                value={raceTime}
              />
            </label>
            <label className="ob-q">
              Race date
              <input
                onChange={(e) => setRaceDate(e.target.value)}
                type="date"
                value={raceDate}
              />
            </label>
          </div>
        ) : null}

        {error ? <p className="ob-modal-err">{error}</p> : null}

        <div className="ob-modal-foot">
          <button className="ob-modal-skip" onClick={onClose} type="button">
            Skip for now
          </button>
          <button className="ob-modal-go" disabled={busy} onClick={() => void submit()} type="button">
            {busy ? "Building your plan…" : "Generate my plan"}
          </button>
        </div>
      </div>
    </div>
  );
}
