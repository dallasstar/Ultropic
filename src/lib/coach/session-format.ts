import type { ActivityIntervals } from "@/lib/intervals/activity-detail";
import type { WorkoutSegment } from "@/lib/training-plans/store";

// Shared renderers for the planned structure (what we prescribed) and the actual
// per-rep breakdown (what the watch recorded), used by both post-run feedback
// and the focused coach chat so they describe a session the same way.

const MAX_REP_LINES = 10;

export function formatPace(seconds: number | null | undefined): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}/km`;
}

function formatDuration(seconds: number | null): string | null {
  if (!seconds || seconds <= 0) {
    return null;
  }
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m === 0) {
    return `${s}s`;
  }
  return s === 0 ? `${m}min` : `${m}min ${s}s`;
}

function formatDistance(meters: number | null): string | null {
  if (!meters || meters <= 0) {
    return null;
  }
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)}km`;
  }
  return `${Math.round(meters)}m`;
}

/**
 * Render the prescribed structure (warm-up / reps / recoveries with per-step
 * pace targets). Returns [] when the workout has no stored structure.
 */
export function renderPlannedStructure(
  structure: WorkoutSegment[] | null | undefined,
): string[] {
  if (!Array.isArray(structure) || structure.length === 0) {
    return [];
  }
  const lines = ["Prescribed structure (this was a planned, structured session):"];
  const shown = structure.slice(0, 16);
  for (const seg of shown) {
    const target =
      seg.targetPaceMinSPerKm && seg.targetPaceMaxSPerKm
        ? `${formatPace(seg.targetPaceMinSPerKm)}–${formatPace(seg.targetPaceMaxSPerKm)}`
        : formatPace(seg.targetPaceMinSPerKm ?? seg.targetPaceMaxSPerKm ?? null);
    const parts = [seg.detail].filter(Boolean);
    if (seg.durationMin) parts.push(`${seg.durationMin} min`);
    if (target) parts.push(`target ${target}`);
    lines.push(`- ${seg.label}: ${parts.join(", ")}`);
  }
  if (structure.length > shown.length) {
    lines.push(`- (+${structure.length - shown.length} more steps)`);
  }
  return lines;
}

/**
 * Render the actual per-rep breakdown from the watch: detected work reps with
 * pace + HR, max HR, and time in the hardest HR zones. Returns [] when there is
 * no usable interval detail (caller then falls back to session averages).
 */
export function renderActualIntervals(
  iv: ActivityIntervals | null | undefined,
): string[] {
  if (!iv) {
    return [];
  }

  const out: string[] = [];

  // Per-rep breakdown — only when there is genuine detected structure, so we
  // never dump plain 1km auto-splits of a steady run as if they were reps.
  if (iv.repCount > 0) {
    const workLaps = iv.laps.filter((l) => l.work);
    const recoveryCount = iv.laps.length - workLaps.length;
    const range =
      iv.workPaceMinSPerKm && iv.workPaceMaxSPerKm
        ? ` at ${formatPace(iv.workPaceMinSPerKm)}–${formatPace(iv.workPaceMaxSPerKm)}`
        : "";
    out.push("Actual interval breakdown (recorded by the watch):");
    out.push(
      `- ${iv.repCount} work rep${iv.repCount === 1 ? "" : "s"}${range}` +
        (recoveryCount > 0
          ? `, ${recoveryCount} recovery/easy segment${recoveryCount === 1 ? "" : "s"}.`
          : "."),
    );

    const repsToShow = workLaps.slice(0, MAX_REP_LINES);
    repsToShow.forEach((lap, i) => {
      const bits = [
        formatDistance(lap.distanceM),
        formatDuration(lap.movingTimeS),
        formatPace(lap.paceSPerKm),
      ].filter(Boolean);
      const hr =
        lap.avgHr != null
          ? ` (HR ${lap.avgHr}${lap.maxHr != null ? `/${lap.maxHr} max` : ""})`
          : "";
      const label = lap.label || `Rep ${i + 1}`;
      out.push(`- ${label}: ${bits.join(", ") || "—"}${hr}`);
    });
    if (workLaps.length > repsToShow.length) {
      out.push(`- (+${workLaps.length - repsToShow.length} more reps)`);
    }
  }

  // Intensity signals — useful even for unstructured runs (a hard steady effort
  // still has a high max HR / time in top zones).
  const intensity: string[] = [];
  if (iv.maxHr != null) {
    intensity.push(`- Max HR for the session: ${iv.maxHr} bpm.`);
  }
  if (iv.hardZoneSecs && iv.hardZoneSecs > 0) {
    intensity.push(
      `- Time in the hardest HR zones: ${formatDuration(iv.hardZoneSecs)}.`,
    );
  }
  if (intensity.length) {
    if (out.length === 0) {
      out.push("Actual intensity (recorded by the watch):");
    }
    out.push(...intensity);
  }

  return out;
}
