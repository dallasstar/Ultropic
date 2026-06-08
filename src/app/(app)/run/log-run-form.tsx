"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import type { WorkoutStatus } from "@/lib/training-plans/store";

// Mark-complete + optional manual metrics, in one control. Used on Today and on
// the run-detail page (missed / past planned days). All fields optional: the
// fast path is one tap "Mark complete"; "Add details" reveals the form. Editing
// is offered only when the completion is a manual log (a real device run is
// authoritative and isn't editable here).

export type LogRunInitial = {
  distanceKm?: number | null;
  durationMin?: number | null;
  elevationGainM?: number | null;
  avgHr?: number | null;
  rpe?: number | null;
  notes?: string | null;
};

type Form = {
  distanceKm: string;
  durationMin: string;
  elevationGainM: string;
  avgHr: string;
  rpe: string;
  notes: string;
};

function toStr(v: number | null | undefined): string {
  return v === null || v === undefined ? "" : String(v);
}

export default function LogRunControl({
  workoutId,
  status,
  canEdit,
  initial,
}: {
  workoutId: string;
  status: WorkoutStatus;
  canEdit: boolean;
  initial?: LogRunInitial | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<Form>({
    distanceKm: toStr(initial?.distanceKm),
    durationMin: toStr(initial?.durationMin),
    elevationGainM: toStr(initial?.elevationGainM),
    avgHr: toStr(initial?.avgHr),
    rpe: toStr(initial?.rpe),
    notes: initial?.notes ?? "",
  });

  const completed = status === "completed";

  function set<K extends keyof Form>(k: K, v: string) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function patch(next: "completed" | "planned", withMetrics: boolean) {
    setSaving(true);
    try {
      await fetch(`/api/dashboard/workouts/${workoutId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: next,
          metrics: withMetrics ? form : undefined,
        }),
      });
      setOpen(false);
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  if (open) {
    return (
      <div className="logrun">
        <div className="logrun-grid">
          <label>
            <span>Distance (km)</span>
            <input
              inputMode="decimal"
              value={form.distanceKm}
              onChange={(e) => set("distanceKm", e.target.value)}
              placeholder="—"
            />
          </label>
          <label>
            <span>Time (min)</span>
            <input
              inputMode="numeric"
              value={form.durationMin}
              onChange={(e) => set("durationMin", e.target.value)}
              placeholder="—"
            />
          </label>
          <label>
            <span>Elevation (m)</span>
            <input
              inputMode="numeric"
              value={form.elevationGainM}
              onChange={(e) => set("elevationGainM", e.target.value)}
              placeholder="—"
            />
          </label>
          <label>
            <span>Avg HR</span>
            <input
              inputMode="numeric"
              value={form.avgHr}
              onChange={(e) => set("avgHr", e.target.value)}
              placeholder="—"
            />
          </label>
          <label>
            <span>Effort (RPE 1–10)</span>
            <input
              inputMode="numeric"
              value={form.rpe}
              onChange={(e) => set("rpe", e.target.value)}
              placeholder="—"
            />
          </label>
        </div>
        <label className="logrun-note">
          <span>Note</span>
          <textarea
            rows={2}
            maxLength={500}
            value={form.notes}
            onChange={(e) => set("notes", e.target.value)}
            placeholder="How did it feel? Terrain, weather, how you paced it…"
          />
        </label>
        <div className="logrun-actions">
          <button
            className="btn primary"
            disabled={saving}
            type="button"
            onClick={() => void patch("completed", true)}
          >
            {saving ? "Saving…" : completed ? "Save changes" : "Save run"}
          </button>
          <button
            className="btn ghost"
            disabled={saving}
            type="button"
            onClick={() => setOpen(false)}
          >
            Cancel
          </button>
        </div>
        <p className="logrun-hint">
          All fields optional — leave blank to just mark it done.
        </p>
      </div>
    );
  }

  if (completed) {
    return (
      <div className="logrun-buttons">
        {canEdit ? (
          <button className="btn ghost" type="button" onClick={() => setOpen(true)}>
            Edit details
          </button>
        ) : null}
        <button
          className="btn ghost"
          disabled={saving}
          type="button"
          onClick={() => void patch("planned", false)}
        >
          Undo complete
        </button>
      </div>
    );
  }

  return (
    <div className="logrun-buttons">
      <button
        className="btn primary"
        disabled={saving}
        type="button"
        onClick={() => void patch("completed", false)}
      >
        {saving ? "Saving…" : "Mark complete"}
      </button>
      <button className="btn ghost" type="button" onClick={() => setOpen(true)}>
        + Add run details
      </button>
    </div>
  );
}
