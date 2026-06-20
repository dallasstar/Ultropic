"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { PRIORITY_DISTANCE_OPTIONS as DISTANCES } from "@/lib/training-plans/distances";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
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
    if (Array.isArray(all) && all.length > 0) return all;
  } catch {
    // Older browser — fall back to the curated list.
  }
  return FALLBACK_TIME_ZONES;
})();

function browserTimeZone() {
  return (
    Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Singapore"
  );
}

type Ambition = "finish" | "finish_strong" | "personal_best";
type CountryCode = "SG" | "OTHER";
type Surface = "" | "technical_trail" | "runnable_trail" | "pavement";
type StartChoice = "tomorrow" | "today" | "next_monday";
type HardEffortFrequency = "" | "none" | "occasional" | "weekly" | "twice_or_more_weekly";
type TrailVertExposure = "" | "none" | "some" | "weekly" | "regular";
type VolumeWarning = {
  userMessage?: string | null;
  rawWeeklyVolumeKm?: number | null;
  planningWeeklyVolumeKm?: number | null;
};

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
  preferredLongRunDay?: string | null;
  weeklyVolumeKm: string;
  weeklyDurationHours: string;
  zone2Pace: string;
  goalsNote: string;
  surface: Surface;
  elev: string;
  raceDistance: string;
  raceTime: string;
  raceDate: string;
  readinessHardEffortFrequency?: HardEffortFrequency | null;
  readinessRecentLongRunKm?: string | null;
  readinessTrailVertExposure?: TrailVertExposure | null;
  readinessHasNiggle?: boolean | null;
  countryCode?: CountryCode | null;
  postalCode?: string | null;
  timezone?: string | null;
  start?: StartChoice;
};

// Seed the single distance control. A re-opened survey uses the race distance if
// a race exists, else the priority distance; a value that matches a preset shows
// in the dropdown, anything else (e.g. 80K) drops into the custom field.
function initialDistance(initial?: OnboardingInitial): { sel: string; custom: string } {
  const raceKm = initial?.raceDate ? Number(initial.raceDistance) : NaN;
  const km =
    Number.isFinite(raceKm) && raceKm > 0 ? raceKm : initial?.distanceKm ?? 21.1;
  return DISTANCES.some((d) => d.km === km)
    ? { sel: String(km), custom: "" }
    : { sel: "custom", custom: String(km) };
}

export default function OnboardingModal({
  open,
  onClose,
  onPlanQueued,
  intervalsConnected,
  initial,
  profileInitial,
  title = "Build your plan",
}: {
  open: boolean;
  onClose: () => void;
  onPlanQueued?: (start: StartChoice) => void;
  intervalsConnected: boolean;
  initial?: OnboardingInitial;
  profileInitial?: {
    countryCode?: CountryCode | null;
    postalCode?: string | null;
    timezone?: string | null;
  };
  title?: string;
}) {
  const router = useRouter();
  const initialCountryCode = initial?.countryCode ?? profileInitial?.countryCode ?? "SG";
  const [countryCode, setCountryCode] = useState<CountryCode>(initialCountryCode);
  const [postalCode, setPostalCode] = useState(
    initial?.postalCode ?? profileInitial?.postalCode ?? "",
  );
  const [timezone, setTimezone] = useState(
    initial?.timezone ??
      profileInitial?.timezone ??
      (initialCountryCode === "OTHER" ? browserTimeZone() : "Asia/Singapore"),
  );
  const [volume, setVolume] = useState(initial?.weeklyVolumeKm ?? "");
  // Pre-filled (editing) → default to whatever they typed before, not device.
  const [useDeviceVolume, setUseDeviceVolume] = useState(
    initial ? false : intervalsConnected,
  );
  const [durationHours, setDurationHours] = useState(
    initial?.weeklyDurationHours ?? "",
  );
  const [useDeviceDuration, setUseDeviceDuration] = useState(
    initial ? false : intervalsConnected,
  );
  const [pace, setPace] = useState(initial?.zone2Pace ?? "");
  const [useDevicePace, setUseDevicePace] = useState(
    initial ? false : intervalsConnected,
  );
  const [days, setDays] = useState<string[]>(initial?.availableDays ?? []);
  const [preferredLongRunDay, setPreferredLongRunDay] = useState(
    initial?.preferredLongRunDay ?? "",
  );
  // One distance for everything: a preset, or "custom" → a free km field (so a
  // quirky race like 80K works). The goal type is DERIVED from the race date —
  // a date makes it a race (this distance is the race distance), blank = general
  // fitness at this distance. No separate toggle, no second distance field.
  const initDist = initialDistance(initial);
  const [distanceSel, setDistanceSel] = useState(initDist.sel);
  const [customKm, setCustomKm] = useState(initDist.custom);
  const [ambition, setAmbition] = useState<Ambition>(
    initial?.ambition ?? "finish_strong",
  );
  const [goalsNote, setGoalsNote] = useState(initial?.goalsNote ?? "");
  const [surface, setSurface] = useState<Surface>(initial?.surface ?? "");
  const [elev, setElev] = useState(initial?.elev ?? "");
  const [raceTime, setRaceTime] = useState(initial?.raceTime ?? "");
  const [raceDate, setRaceDate] = useState(initial?.raceDate ?? "");
  const [hardEffortFrequency, setHardEffortFrequency] =
    useState<HardEffortFrequency>(initial?.readinessHardEffortFrequency ?? "");
  const [recentLongRunKm, setRecentLongRunKm] = useState(
    initial?.readinessRecentLongRunKm ?? "",
  );
  const [trailVertExposure, setTrailVertExposure] = useState<TrailVertExposure>(
    initial?.readinessTrailVertExposure ?? "",
  );
  const [readinessNiggle, setReadinessNiggle] = useState(
    initial?.readinessHasNiggle == null
      ? ""
      : initial.readinessHasNiggle
        ? "yes"
        : "no",
  );
  const [start, setStart] = useState<StartChoice>(initial?.start ?? "tomorrow");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [volumeWarning, setVolumeWarning] = useState<VolumeWarning | null>(null);

  if (!open) return null;

  const distanceKm =
    distanceSel === "custom" ? Number(customKm) : Number(distanceSel);
  const goalType: "general" | "race" = raceDate ? "race" : "general";
  const timeFirstCandidate =
    surface === "technical_trail" ||
    surface === "runnable_trail" ||
    distanceKm >= 50;
  const currentWeeklyKm =
    !useDeviceVolume && volume.trim() !== "" ? Number(volume) : null;
  const readinessRequired =
    ambition === "personal_best" ||
    timeFirstCandidate ||
    distanceKm >= 42 ||
    (currentWeeklyKm != null && currentWeeklyKm >= 60);

  function toggleDay(d: string) {
    setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));
  }

  async function submit(confirmUnusualVolume = false) {
    setError("");
    if (!useDeviceVolume && !(volume.trim() !== "" && Number(volume) >= 0)) {
      setError("Enter your weekly distance.");
      return;
    }
    if (countryCode === "SG" && !postalCode.trim()) {
      setError("Enter your Singapore postal code.");
      return;
    }
    if (countryCode !== "SG" && !timezone) {
      setError("Select your time zone.");
      return;
    }
    if (
      !useDeviceDuration &&
      durationHours.trim() !== "" &&
      !(Number(durationHours) >= 0)
    ) {
      setError("Enter your weekly running time, or leave it blank.");
      return;
    }
    if (days.length < 1) {
      setError("Pick at least one day you can run.");
      return;
    }
    if (!(distanceKm > 0) || distanceKm > 500) {
      setError("Enter a valid distance in km.");
      return;
    }
    if (readinessRequired) {
      if (!hardEffortFrequency) {
        setError("Tell us how often you've done purposeful harder running recently.");
        return;
      }
      if (
        recentLongRunKm.trim() === "" ||
        !(Number(recentLongRunKm) >= 0)
      ) {
        setError("Enter your longest run from the past 6 weeks.");
        return;
      }
      if (timeFirstCandidate && !trailVertExposure) {
        setError("Tell us how much trail or climbing you've done recently.");
        return;
      }
      if (!readinessNiggle) {
        setError("Tell us whether you're carrying any niggle, pain, or unusual fatigue.");
        return;
      }
    }
    setBusy(true);
    try {
      const res = await fetch("/api/onboarding/survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goalType,
          countryCode,
          postalCode: countryCode === "SG" ? postalCode.trim() : "",
          timezone: countryCode === "SG" ? "Asia/Singapore" : timezone,
          ambition,
          priorityDistanceKm: distanceKm,
          availableDays: days,
          preferredLongRunDay: days.includes(preferredLongRunDay)
            ? preferredLongRunDay
            : null,
          goalsDescription: goalsNote.trim(),
          surface,
          elevationGainM: elev ? Number(elev) : null,
          useDeviceVolume,
          weeklyVolumeKm: useDeviceVolume ? null : Number(volume),
          confirmUnusualVolume,
          useDeviceDuration,
          weeklyDurationMin:
            useDeviceDuration || durationHours.trim() === ""
              ? null
              : Math.round(Number(durationHours) * 60),
          useDevicePace,
          zone2PaceSeconds: useDevicePace ? null : paceToSeconds(pace),
          start,
          // A race date makes this a race; the SAME distance is the race
          // distance (one source — no second field to contradict it).
          ...(goalType === "race"
            ? {
                raceDistanceKm: distanceKm,
                raceTargetTimeMinutes: timeToMinutes(raceTime),
                raceDate,
              }
            : {}),
          readinessHardEffortFrequency:
            readinessRequired ? hardEffortFrequency || null : null,
          readinessRecentLongRunKm:
            readinessRequired && recentLongRunKm.trim() !== ""
              ? Number(recentLongRunKm)
              : null,
          readinessTrailVertExposure:
            readinessRequired ? trailVertExposure || null : null,
          readinessHasNiggle:
            !readinessRequired || readinessNiggle === ""
              ? null
              : readinessNiggle === "yes",
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as {
          error?: string;
          code?: string;
          volumeSanity?: VolumeWarning;
        } | null;
        if (res.status === 409 && d?.code === "weekly_volume_unusual") {
          setVolumeWarning(d.volumeSanity ?? { userMessage: d.error });
          setBusy(false);
          return;
        }
        setError(d?.error ?? "Couldn't build your plan. Please try again.");
        setBusy(false);
        return;
      }
      onPlanQueued?.(start);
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
            <span className="ob-note">
              Route suggestions are currently available in Singapore only.
            </span>
          ) : null}
        </label>

        {countryCode === "SG" ? (
          <label className="ob-q">
            Postal code
            <input
              onChange={(e) => setPostalCode(e.target.value)}
              placeholder="e.g. 545078"
              type="text"
              value={postalCode}
            />
            <span className="ob-note">
              Used for Singapore weather and nearby route suggestions.
            </span>
          </label>
        ) : null}

        {countryCode === "OTHER" ? (
          <label className="ob-q">
            Time zone
            <select onChange={(e) => setTimezone(e.target.value)} value={timezone}>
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

        <div className="ob-q">
          Recent running volume
        </div>

        {timeFirstCandidate ? (
          <label className="ob-q">
            Average hours per week (past 4 weeks) · optional
            {intervalsConnected ? (
              <button
                type="button"
                className={`ob-chip ${useDeviceDuration ? "on" : ""}`}
                onClick={() => setUseDeviceDuration((v) => !v)}
              >
                {deviceTag}
              </button>
            ) : null}
            {!useDeviceDuration ? (
              <span className="ob-inline">
                <input
                  inputMode="decimal"
                  onChange={(e) => setDurationHours(e.target.value)}
                  placeholder="e.g. 5.5"
                  value={durationHours}
                />
                <span className="ob-unit">h / week</span>
              </span>
            ) : (
              <span className="ob-note">{"We'll read this from your device."}</span>
            )}
          </label>
        ) : null}

        <label className="ob-q">
          Average km per week (past 4 weeks)
          {intervalsConnected ? (
            <button
              type="button"
              className={`ob-chip ${useDeviceVolume ? "on" : ""}`}
              onClick={() => {
                const next = !useDeviceVolume;
                setUseDeviceVolume(next);
                setUseDeviceDuration(next);
              }}
            >
              {deviceTag}
            </button>
          ) : null}
          {!useDeviceVolume ? (
            <span className="ob-inline">
              <input
                inputMode="decimal"
                onChange={(e) => {
                  setVolume(e.target.value);
                  setVolumeWarning(null);
                }}
                placeholder="e.g. 30"
                value={volume}
              />
              <span className="ob-unit">km / week</span>
            </span>
          ) : (
            <span className="ob-note">{"We'll read this from your device."}</span>
          )}
          {timeFirstCandidate ? (
            <span className="ob-note">
              Used as a book-tier safety input; trail and ultra sessions show time
              first.
            </span>
          ) : null}
          {volumeWarning ? (
            <span className="ob-warning">
              <span>
                {volumeWarning.userMessage ??
                  "That weekly distance looks unusually high. Please confirm it is correct."}
              </span>
              <span className="ob-warning-actions">
                <button
                  type="button"
                  onClick={() => setVolumeWarning(null)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => void submit(true)}
                >
                  Yes, this is correct
                </button>
              </span>
            </span>
          ) : null}
        </label>

        {!timeFirstCandidate ? (
          <label className="ob-q">
            Average hours per week (past 4 weeks) · optional
            {intervalsConnected ? (
              <button
                type="button"
                className={`ob-chip ${useDeviceDuration ? "on" : ""}`}
                onClick={() => setUseDeviceDuration((v) => !v)}
              >
                {deviceTag}
              </button>
            ) : null}
            {!useDeviceDuration ? (
              <span className="ob-inline">
                <input
                  inputMode="decimal"
                  onChange={(e) => setDurationHours(e.target.value)}
                  placeholder="e.g. 4"
                  value={durationHours}
                />
                <span className="ob-unit">h / week</span>
              </span>
            ) : (
              <span className="ob-note">{"We'll read this from your device."}</span>
            )}
          </label>
        ) : null}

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
          <span className="ob-note">
            Unselected days become rest days. If you select every day, Ultropic
            will still choose one no-running rest day each week.
          </span>
        </div>

        <label className="ob-q">
          Preferred long run day · optional
          <select
            onChange={(e) => setPreferredLongRunDay(e.target.value)}
            value={days.includes(preferredLongRunDay) ? preferredLongRunDay : ""}
          >
            <option value="">Auto-pick from my run days</option>
            {days.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <span className="ob-note">
            Used when your week calls for a long run or ultra back-to-back.
          </span>
        </label>

        <label className="ob-q">
          Distance to train for
          <select
            onChange={(e) => setDistanceSel(e.target.value)}
            value={distanceSel}
          >
            {DISTANCES.map((d) => (
              <option key={d.km} value={d.km}>
                {d.label}
              </option>
            ))}
            <option value="custom">Other distance…</option>
          </select>
        </label>

        {distanceSel === "custom" ? (
          <label className="ob-q">
            Exact distance (km)
            <input
              inputMode="decimal"
              onChange={(e) => setCustomKm(e.target.value)}
              placeholder="e.g. 80"
              value={customKm}
            />
          </label>
        ) : null}

        <label className="ob-q">
          Race date · optional — add a date to train for a specific race, or leave
          blank for general fitness at this distance
          <input
            onChange={(e) => setRaceDate(e.target.value)}
            type="date"
            value={raceDate}
          />
        </label>

        {raceDate ? (
          <label className="ob-q">
            Target finish time (H:MM) · optional
            <input
              onChange={(e) => setRaceTime(e.target.value)}
              placeholder="1:45"
              value={raceTime}
            />
          </label>
        ) : null}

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

        {readinessRequired ? (
          <>
            <label className="ob-q">
              Purposeful harder running in the past 6 weeks
              <select
                onChange={(e) =>
                  setHardEffortFrequency(e.target.value as HardEffortFrequency)
                }
                value={hardEffortFrequency}
              >
                <option value="">Select one</option>
                <option value="none">None, mostly easy running</option>
                <option value="occasional">Occasional harder efforts</option>
                <option value="weekly">About once per week</option>
                <option value="twice_or_more_weekly">Twice or more per week</option>
              </select>
            </label>

            <label className="ob-q">
              Longest run in the past 6 weeks
              <span className="ob-inline">
                <input
                  inputMode="decimal"
                  onChange={(e) => setRecentLongRunKm(e.target.value)}
                  placeholder="e.g. 24"
                  value={recentLongRunKm}
                />
                <span className="ob-unit">km</span>
              </span>
            </label>

            {timeFirstCandidate ? (
              <label className="ob-q">
                Trail, climbing, or descending in the past 6 weeks
                <select
                  onChange={(e) =>
                    setTrailVertExposure(e.target.value as TrailVertExposure)
                  }
                  value={trailVertExposure}
                >
                  <option value="">Select one</option>
                  <option value="none">None</option>
                  <option value="some">Some, but not weekly</option>
                  <option value="weekly">About weekly</option>
                  <option value="regular">Regular and race-like</option>
                </select>
              </label>
            ) : null}

            <label className="ob-q">
              Any current niggle, pain, or unusual fatigue?
              <select
                onChange={(e) => setReadinessNiggle(e.target.value)}
                value={readinessNiggle}
              >
                <option value="">Select one</option>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </select>
            </label>
          </>
        ) : null}

        <label className="ob-q">
          Anything else we should know? · optional
          <textarea
            onChange={(e) => setGoalsNote(e.target.value)}
            placeholder="Injuries, time constraints, what you're training for, how you like to train…"
            rows={3}
            value={goalsNote}
          />
        </label>

        <label className="ob-q">
          When should training start?
          <select
            onChange={(e) =>
              setStart(e.target.value as StartChoice)
            }
            value={start}
          >
            <option value="tomorrow">Tomorrow — today’s a free day to settle in</option>
            <option value="today">Today — I want to start now</option>
            <option value="next_monday">Next Monday — start with a clean week</option>
          </select>
        </label>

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
