"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import type { PlanDisplayMode } from "@/lib/training-plans/display";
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
  displayMode = "distance_first",
}: {
  workoutId: string;
  status: WorkoutStatus;
  canEdit: boolean;
  initial?: LogRunInitial | null;
  displayMode?: PlanDisplayMode;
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
    const fields = [
      {
        key: "distanceKm" as const,
        label: "Distance (km)",
        inputMode: "decimal" as const,
      },
      {
        key: "durationMin" as const,
        label: "Time (min)",
        inputMode: "numeric" as const,
      },
      {
        key: "elevationGainM" as const,
        label: "Elevation (m)",
        inputMode: "numeric" as const,
      },
      { key: "avgHr" as const, label: "Avg HR", inputMode: "numeric" as const },
      {
        key: "rpe" as const,
        label: "Effort (RPE 1–10)",
        inputMode: "numeric" as const,
      },
    ];
    const ordered =
      displayMode === "time_vert_first"
        ? [
            fields[1],
            fields[2],
            fields[4],
            fields[3],
            fields[0],
          ]
        : fields;
    return (
      <div className="logrun">
        <div className="logrun-grid">
          {ordered.map((field) => (
            <label key={field.key}>
              <span>{field.label}</span>
              <input
                inputMode={field.inputMode}
                value={form[field.key]}
                onChange={(e) => set(field.key, e.target.value)}
                placeholder="—"
              />
            </label>
          ))}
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
