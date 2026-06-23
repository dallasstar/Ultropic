"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

type Priority = "A" | "B" | "C";
type Status = "planned" | "completed" | "skipped";
type Surface = "" | "technical_trail" | "runnable_trail" | "pavement";
type Ambition = "" | "finish" | "finish_strong" | "personal_best";
type RacePriorityPolicyPayload = {
  options?: string[];
};

export type RaceView = {
  raceId: string;
  name: string | null;
  raceDate: string;
  priority: Priority;
  distance: number | null;
  distanceUnit: "km" | "mi" | null;
  elevationGain: number | null;
  elevationUnit: "m" | "ft" | null;
  targetSurface: "technical_trail" | "runnable_trail" | "pavement" | null;
  targetTimeMinutes: number | null;
  ambition: "finish" | "finish_strong" | "personal_best" | null;
  notes: string | null;
  status: Status;
  resultTimeMinutes: number | null;
  resultDistance: number | null;
};

const PRIORITY_META: Record<Priority, { color: string; sub: string }> = {
  A: { color: "#185FA5", sub: "priority — drives your plan" },
  B: { color: "#BA7517", sub: "sharpen & race" },
  C: { color: "#1D9E75", sub: "hard session / fun run" },
};
const PRIORITY_NOTE: Record<Priority, string | null> = {
  A: null,
  B: "A couple of easy days before — no full taper",
  C: "Treated as a hard session / fun run",
};

function parseUTC(d: string) {
  return new Date(`${d}T00:00:00.000Z`);
}
function diffDays(from: string, to: string) {
  return Math.round((parseUTC(to).getTime() - parseUTC(from).getTime()) / 86_400_000);
}
function fmtDate(d: string) {
  return new Intl.DateTimeFormat("en", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(parseUTC(d));
}
function monthKey(d: string) {
  return new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(parseUTC(d));
}
function countdown(today: string, d: string) {
  const n = diffDays(today, d);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n > 0) return n < 14 ? `in ${n} days` : `in ${Math.round(n / 7)} wks`;
  const a = -n;
  return a === 1 ? "yesterday" : a < 14 ? `${a} days ago` : `${Math.round(a / 7)} wks ago`;
}
function fmtTime(min: number | null) {
  if (min == null) return "";
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}
function parseTime(s: string): number | null {
  const m = s.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
function specLine(r: { distance: number | null; distanceUnit: string | null; elevationGain: number | null; elevationUnit: string | null; targetSurface: string | null; ambition: string | null; targetTimeMinutes: number | null }) {
  const parts: string[] = [];
  if (r.distance != null) parts.push(`${r.distance} ${r.distanceUnit ?? "km"}`);
  if (r.targetSurface) parts.push(r.targetSurface.replaceAll("_", " "));
  if (r.elevationGain != null && r.elevationGain > 0)
    parts.push(`↑${r.elevationGain.toLocaleString()} ${r.elevationUnit ?? "m"}`);
  if (r.targetTimeMinutes != null) parts.push(`target ${fmtTime(r.targetTimeMinutes)}`);
  if (r.ambition) parts.push(r.ambition.replaceAll("_", " "));
  return parts.join(" · ");
}

type FormState = {
  priority: Priority;
  name: string;
  raceDate: string;
  distance: string;
  distanceUnit: "km" | "mi";
  elevation: string;
  elevationUnit: "m" | "ft";
  surface: Surface;
  time: string;
  ambition: Ambition;
  notes: string;
};

const EMPTY_FORM: FormState = {
  priority: "A",
  name: "",
  raceDate: "",
  distance: "",
  distanceUnit: "km",
  elevation: "",
  elevationUnit: "m",
  surface: "",
  time: "",
  ambition: "",
  notes: "",
};

function formFromRace(r: RaceView): FormState {
  return {
    priority: r.priority,
    name: r.name ?? "",
    raceDate: r.raceDate,
    distance: r.distance != null ? String(r.distance) : "",
    distanceUnit: r.distanceUnit ?? "km",
    elevation: r.elevationGain != null ? String(r.elevationGain) : "",
    elevationUnit: r.elevationUnit ?? "m",
    surface: r.targetSurface ?? "",
    time: fmtTime(r.targetTimeMinutes),
    ambition: r.ambition ?? "",
    notes: r.notes ?? "",
  };
}

export default function RacesClient({
  races,
  anchorRaceId,
  screenshotMode = false,
  today,
}: {
  races: RaceView[];
  anchorRaceId: string | null;
  screenshotMode?: boolean;
  today: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<RaceView | "new" | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [completing, setCompleting] = useState<RaceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorOptions, setErrorOptions] = useState<string[]>([]);
  const [showRebuild, setShowRebuild] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildMsg, setRebuildMsg] = useState("");

  const { upcoming, past } = useMemo(() => {
    const up = races
      .filter((r) => r.status === "planned" && r.raceDate >= today)
      .sort((a, b) => a.raceDate.localeCompare(b.raceDate));
    const pa = races
      .filter((r) => !(r.status === "planned" && r.raceDate >= today))
      .sort((a, b) => b.raceDate.localeCompare(a.raceDate));
    return { upcoming: up, past: pa };
  }, [races, today]);

  function openAdd() {
    setForm(EMPTY_FORM);
    setEditing("new");
    setError("");
    setErrorOptions([]);
  }
  function openEdit(r: RaceView) {
    setForm(formFromRace(r));
    setEditing(r);
    setError("");
    setErrorOptions([]);
  }

  async function submit() {
    setError("");
    setErrorOptions([]);
    if (!form.raceDate) {
      setError("Pick a race date.");
      return;
    }
    const body = {
      name: form.name.trim() || null,
      raceDate: form.raceDate,
      priority: form.priority,
      distance: form.distance ? Number(form.distance) : null,
      distanceUnit: form.distanceUnit,
      elevationGain: form.elevation ? Number(form.elevation) : null,
      elevationUnit: form.elevationUnit,
      targetSurface: form.surface || null,
      targetTimeMinutes: parseTime(form.time),
      ambition: form.ambition || null,
      notes: form.notes.trim() || null,
    };
    setBusy(true);
    try {
      const isEdit = editing !== "new" && editing !== null;
      const url = isEdit ? `/api/dashboard/races/${editing.raceId}` : "/api/dashboard/races";
      const res = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as {
          error?: string;
          racePriorityPolicy?: RacePriorityPolicyPayload;
        } | null;
        setError(d?.error ?? "Couldn't save the race. Please try again.");
        setErrorOptions(d?.racePriorityPolicy?.options ?? []);
        setBusy(false);
        return;
      }
      // Editing the anchor race's date or distance invalidates the built plan.
      if (
        isEdit &&
        editing.raceId === anchorRaceId &&
        (editing.raceDate !== form.raceDate ||
          (editing.distance ?? null) !== (form.distance ? Number(form.distance) : null))
      ) {
        setShowRebuild(true);
        setRebuildMsg("");
      }
      setEditing(null);
      setBusy(false);
      router.refresh();
    } catch {
      setError("Couldn't save the race. Please try again.");
      setErrorOptions([]);
      setBusy(false);
    }
  }

  async function handleDelete(r: RaceView) {
    const ok = window.confirm(
      `Delete ${r.name || "this race"}? This can't be undone.`,
    );
    if (!ok) return;
    await fetch(`/api/dashboard/races/${r.raceId}`, { method: "DELETE" });
    router.refresh();
  }

  function openComplete(r: RaceView) {
    setError("");
    setErrorOptions([]);
    setCompleting(r);
  }

  async function submitComplete(status: "completed" | "skipped", time: string, dist: string) {
    if (!completing) return;
    setBusy(true);
    setError("");
    setErrorOptions([]);
    try {
      const res = await fetch(`/api/dashboard/races/${completing.raceId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status,
          resultTimeMinutes: parseTime(time),
          resultDistance: dist ? Number(dist) : null,
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(d?.error ?? "Couldn't save. Please try again.");
        setErrorOptions([]);
        setBusy(false);
        return;
      }
      setCompleting(null);
      setBusy(false);
      router.refresh();
    } catch {
      setError("Couldn't save. Please try again.");
      setErrorOptions([]);
      setBusy(false);
    }
  }

  async function handleRebuild() {
    setRebuilding(true);
    setRebuildMsg("");
    try {
      const res = await fetch("/api/dashboard/training/plan/regenerate", {
        method: "POST",
      });
      setRebuildMsg(res.ok ? "Rebuilding your plan…" : "Couldn't start a rebuild.");
      if (res.ok) setShowRebuild(false);
    } catch {
      setRebuildMsg("Couldn't start a rebuild.");
    } finally {
      setRebuilding(false);
    }
  }

  return (
    <div
      className={screenshotMode ? "races-view screenshot-compact" : "races-view"}
      data-screenshot-target="races"
    >
      <header className="top">
        <div className="races-head">
          <div>
            <h1>Races</h1>
            <p className="meta">Your race calendar. A-races anchor your plan.</p>
          </div>
          <button className="btn primary" onClick={openAdd} type="button">
            Add race
          </button>
        </div>
        <div className="races-legend">
          {(["A", "B", "C"] as Priority[]).map((p) => (
            <span key={p}>
              <span className="dot" style={{ background: PRIORITY_META[p].color }} />
              {p} · {PRIORITY_META[p].sub}
            </span>
          ))}
        </div>
      </header>

      {showRebuild ? (
        <div className="races-rebuild">
          <span>
            You changed your anchor race. Rebuild your plan to point at the new
            date and distance.
          </span>
          <span className="rebuild-actions">
            <button
              className="btn primary sm"
              disabled={rebuilding}
              onClick={() => void handleRebuild()}
              type="button"
            >
              {rebuilding ? "Starting…" : "Rebuild my plan now"}
            </button>
            <button
              className="btn ghost sm"
              onClick={() => setShowRebuild(false)}
              type="button"
            >
              Later
            </button>
          </span>
        </div>
      ) : null}
      {rebuildMsg ? <p className="note">{rebuildMsg}</p> : null}

      {races.length === 0 ? (
        <div className="empty">
          <h2>No races yet</h2>
          <p>
            Add a race to anchor a training plan — or stack up A, B, and C races
            across your season.
          </p>
          <button className="btn primary" onClick={openAdd} type="button">
            Add your first race
          </button>
        </div>
      ) : null}

      {upcoming.length > 0 ? (
        <div className="races-list">
          {groupByMonth(upcoming).map(([month, group]) => (
            <div key={month}>
              <div className="races-month">{month}</div>
              {group.map((r) => (
                <RaceCard
                  key={r.raceId}
                  race={r}
                  today={today}
                  isAnchor={r.raceId === anchorRaceId}
                  onEdit={() => openEdit(r)}
                  onDelete={() => void handleDelete(r)}
                  onComplete={() => openComplete(r)}
                />
              ))}
            </div>
          ))}
        </div>
      ) : null}

      {past.length > 0 ? (
        <details className="races-past">
          <summary>Past races ({past.length})</summary>
          <div className="races-list">
            {past.map((r) => (
              <RaceCard
                key={r.raceId}
                race={r}
                today={today}
                isAnchor={false}
                isPast
                onEdit={() => openEdit(r)}
                onDelete={() => void handleDelete(r)}
                onComplete={() => openComplete(r)}
              />
            ))}
          </div>
        </details>
      ) : null}

      {editing !== null ? (
        <RaceModal
          form={form}
          setForm={setForm}
          title={editing === "new" ? "Add race" : "Edit race"}
          busy={busy}
          error={error}
          errorOptions={errorOptions}
          onClose={() => setEditing(null)}
          onSubmit={() => void submit()}
        />
      ) : null}

      {completing ? (
        <CompleteModal
          race={completing}
          busy={busy}
          error={error}
          onClose={() => setCompleting(null)}
          onSubmit={submitComplete}
        />
      ) : null}
    </div>
  );
}

function groupByMonth(races: RaceView[]): [string, RaceView[]][] {
  const map = new Map<string, RaceView[]>();
  for (const r of races) {
    const k = monthKey(r.raceDate);
    const arr = map.get(k);
    if (arr) arr.push(r);
    else map.set(k, [r]);
  }
  return Array.from(map.entries());
}

function RaceCard({
  race,
  today,
  isAnchor,
  isPast,
  onEdit,
  onDelete,
  onComplete,
}: {
  race: RaceView;
  today: string;
  isAnchor: boolean;
  isPast?: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onComplete: () => void;
}) {
  const spec = specLine(race);
  const result =
    race.resultTimeMinutes != null
      ? `finished ${fmtTime(race.resultTimeMinutes)}`
      : race.status === "skipped"
        ? "did not finish"
        : race.status === "completed"
          ? "completed"
          : null;
  return (
    <div className={`race-card ${isAnchor ? "anchor" : ""} ${isPast ? "past" : ""}`}>
      <span className="race-accent" style={{ background: PRIORITY_META[race.priority].color }} />
      <div className="race-body">
        <div className="race-top">
          <span className="race-name">{race.name || `${race.distance ?? ""} ${race.distanceUnit ?? "km"} race`.trim()}</span>
          <span className={`race-badge p-${race.priority}`}>{race.priority}</span>
        </div>
        {isAnchor ? (
          <span className="race-anchor-chip">Anchor — your plan is built around this</span>
        ) : null}
        <div className="race-date">
          {fmtDate(race.raceDate)} · {countdown(today, race.raceDate)}
        </div>
        {spec ? <div className="race-spec">{spec}</div> : null}
        {isPast && result ? <div className="race-result">{result}</div> : null}
        {!isPast && PRIORITY_NOTE[race.priority] ? (
          <div className="race-note">{PRIORITY_NOTE[race.priority]}</div>
        ) : null}
        <div className="race-actions">
          <button className="btn ghost sm" onClick={onEdit} type="button">
            Edit
          </button>
          {!isPast ? (
            <button className="btn ghost sm" onClick={onComplete} type="button">
              Mark done
            </button>
          ) : null}
          <button className="btn ghost sm" onClick={onDelete} type="button">
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

function RaceModal({
  form,
  setForm,
  title,
  busy,
  error,
  errorOptions,
  onClose,
  onSubmit,
}: {
  form: FormState;
  setForm: (f: FormState) => void;
  title: string;
  busy: boolean;
  error: string;
  errorOptions: string[];
  onClose: () => void;
  onSubmit: () => void;
}) {
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) =>
    setForm({ ...form, [k]: v });
  return (
    <div className="ob-modal-overlay" onClick={onClose}>
      <div
        className="ob-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={title}
      >
        <div className="ob-modal-head">
          <span className="ob-modal-title">{title}</span>
          <button className="ob-modal-x" onClick={onClose} type="button" aria-label="Close">
            ✕
          </button>
        </div>

        <div className="ob-q">
          Priority
          <div className="ob-goals">
            {(["A", "B", "C"] as Priority[]).map((p) => (
              <button
                key={p}
                type="button"
                className={`ob-goal ${form.priority === p ? "on" : ""}`}
                onClick={() => set("priority", p)}
              >
                {p} · {PRIORITY_META[p].sub}
              </button>
            ))}
          </div>
        </div>

        <label className="ob-q">
          Race name · optional
          <input
            onChange={(e) => set("name", e.target.value)}
            placeholder="e.g. TMBT 50K"
            value={form.name}
          />
        </label>

        <label className="ob-q">
          Race date
          <input
            onChange={(e) => set("raceDate", e.target.value)}
            type="date"
            value={form.raceDate}
          />
        </label>

        <label className="ob-q">
          Distance
          <span className="ob-inline">
            <input
              inputMode="decimal"
              onChange={(e) => set("distance", e.target.value)}
              placeholder="e.g. 21.1"
              value={form.distance}
            />
            <select
              onChange={(e) => set("distanceUnit", e.target.value as "km" | "mi")}
              value={form.distanceUnit}
            >
              <option value="km">km</option>
              <option value="mi">mi</option>
            </select>
          </span>
        </label>

        <label className="ob-q">
          Terrain · optional
          <select
            onChange={(e) => set("surface", e.target.value as Surface)}
            value={form.surface}
          >
            <option value="">Select terrain</option>
            <option value="pavement">Road / pavement</option>
            <option value="runnable_trail">Runnable trail</option>
            <option value="technical_trail">Technical trail</option>
          </select>
        </label>

        <label className="ob-q">
          Elevation gain · optional
          <span className="ob-inline">
            <input
              inputMode="numeric"
              onChange={(e) => set("elevation", e.target.value)}
              placeholder="e.g. 800"
              value={form.elevation}
            />
            <select
              onChange={(e) => set("elevationUnit", e.target.value as "m" | "ft")}
              value={form.elevationUnit}
            >
              <option value="m">m</option>
              <option value="ft">ft</option>
            </select>
          </span>
        </label>

        <label className="ob-q">
          Target finish time (H:MM) · optional
          <input
            onChange={(e) => set("time", e.target.value)}
            placeholder="1:45"
            value={form.time}
          />
        </label>

        <label className="ob-q">
          Ambition · optional
          <select
            onChange={(e) => set("ambition", e.target.value as Ambition)}
            value={form.ambition}
          >
            <option value="">—</option>
            <option value="finish">Just finish</option>
            <option value="finish_strong">Finish strong</option>
            <option value="personal_best">Personal best</option>
          </select>
        </label>

        <label className="ob-q">
          Notes · optional
          <textarea
            onChange={(e) => set("notes", e.target.value)}
            placeholder="Anything about this race…"
            rows={2}
            value={form.notes}
          />
        </label>

        {error ? (
          <div className="ob-modal-err">
            <p>{error}</p>
            {errorOptions.length ? (
              <ul>
                {errorOptions.map((option) => (
                  <li key={option}>{option}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div className="ob-modal-foot">
          <button className="ob-modal-skip" onClick={onClose} type="button">
            Cancel
          </button>
          <button
            className="ob-modal-go"
            disabled={busy}
            onClick={onSubmit}
            type="button"
          >
            {busy ? "Saving…" : "Save race"}
          </button>
        </div>
      </div>
    </div>
  );
}

function CompleteModal({
  race,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  race: RaceView;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (status: "completed" | "skipped", time: string, dist: string) => void;
}) {
  const [time, setTime] = useState(fmtTime(race.targetTimeMinutes));
  const [dist, setDist] = useState(race.distance != null ? String(race.distance) : "");
  return (
    <div className="ob-modal-overlay" onClick={onClose}>
      <div
        className="ob-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Mark race done"
      >
        <div className="ob-modal-head">
          <span className="ob-modal-title">{race.name || "Race"} — how did it go?</span>
          <button className="ob-modal-x" onClick={onClose} type="button" aria-label="Close">
            ✕
          </button>
        </div>

        <label className="ob-q">
          Finish time (H:MM) · optional
          <input
            onChange={(e) => setTime(e.target.value)}
            placeholder="1:48"
            value={time}
          />
        </label>
        <label className="ob-q">
          Distance covered ({race.distanceUnit ?? "km"}) · optional
          <input
            inputMode="decimal"
            onChange={(e) => setDist(e.target.value)}
            placeholder="e.g. 21.1"
            value={dist}
          />
        </label>

        {error ? <p className="ob-modal-err">{error}</p> : null}

        <div className="ob-modal-foot">
          <button
            className="ob-modal-skip"
            disabled={busy}
            onClick={() => onSubmit("skipped", time, dist)}
            type="button"
          >
            Did not finish
          </button>
          <button
            className="ob-modal-go"
            disabled={busy}
            onClick={() => onSubmit("completed", time, dist)}
            type="button"
          >
            {busy ? "Saving…" : "Completed"}
          </button>
        </div>
      </div>
    </div>
  );
}
