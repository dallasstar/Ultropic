import type { ActivityIntervals } from "@/lib/intervals/activity-detail";
import type { WorkoutSegment } from "@/lib/training-plans/store";

// Shared renderers for the planned structure (what we prescribed) and the actual
// lap-by-lap breakdown (what the watch recorded), used by both post-run feedback
// and the focused coach chat so they describe a session the same way.

const MAX_SPLIT_LINES = 16;

// Terrain word from prescribed/actual climb relative to distance (gain per km).
export function terrainLabel(
  gainM: number | null | undefined,
  distanceKm: number | null | undefined,
): string | null {
  if (gainM == null || gainM <= 0) return null;
  if (!distanceKm || distanceKm <= 0) {
    return gainM >= 600 ? "Very hilly" : gainM >= 250 ? "Hilly" : "Rolling";
  }
  const perKm = gainM / distanceKm;
  if (perKm < 10) return "Flat";
  if (perKm < 20) return "Rolling";
  if (perKm < 40) return "Hilly";
  return "Very hilly";
}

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
  // km from ~1km up (2 decimals collapses GPS noise so 999m reads 1.00km);
  // shorter laps in metres rounded to 10m so we never print "1000m".
  if (meters >= 950) {
    return `${(meters / 1000).toFixed(2)}km`;
  }
  return `${Math.round(meters / 10) * 10}m`;
}

/**
 * Effective duration of a segment in seconds (durationSec wins when positive,
 * else durationMin). The canonical, client-safe seconds helper — shared by the
 * display, the watch builder, and grouping so they all agree.
 */
export function segmentSeconds(seg: {
  durationMin: number;
  durationSec?: number | null;
}): number {
  if (
    typeof seg.durationSec === "number" &&
    Number.isFinite(seg.durationSec) &&
    seg.durationSec > 0
  ) {
    return Math.round(seg.durationSec);
  }
  return Number.isFinite(seg.durationMin) ? Math.round(seg.durationMin * 60) : 0;
}

/**
 * Human-readable duration of a segment, seconds-aware so short reps read "20s"
 * (not "0 min"). Stays client-safe (no import of the server-only store module).
 */
export function formatSegmentDuration(seg: {
  durationMin: number;
  durationSec?: number | null;
}): string {
  const sec = segmentSeconds(seg);
  if (sec <= 0) return "";
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s === 0 ? `${m} min` : `${m} min ${s}s`;
}

export type SegmentGroup = { reps: number; segments: WorkoutSegment[] };

function segKey(seg: WorkoutSegment): string {
  return [
    seg.label?.trim().replace(/\s+/g, " ") ?? "",
    segmentSeconds(seg),
    seg.targetPaceMinSPerKm ?? "",
    seg.targetPaceMaxSPerKm ?? "",
  ].join("|");
}

/**
 * Fold consecutive identical cycles of segments into repeat groups — so an
 * 8x(rep, recovery) set becomes one { reps: 8, segments: [rep, recovery] }
 * instead of 16 rows. Greedy, block sizes 1–3, prefers the most-covered (and
 * smaller block on a tie). A non-repeating step is its own { reps: 1 } group.
 * The SAME grouping the watch builder uses, so the prescribed display matches
 * what's pushed to the watch.
 */
export function groupSegments(segments: WorkoutSegment[]): SegmentGroup[] {
  const keys = segments.map(segKey);
  const groups: SegmentGroup[] = [];
  const n = segments.length;
  let i = 0;
  while (i < n) {
    let best = { k: 1, m: 1 };
    for (let k = 1; k <= 3 && i + 2 * k <= n; k++) {
      let m = 1;
      while (
        i + (m + 1) * k <= n &&
        Array.from({ length: k }).every(
          (_, j) => keys[i + m * k + j] === keys[i + j],
        )
      ) {
        m += 1;
      }
      if (m >= 2 && m * k > best.m * best.k) {
        best = { k, m };
      }
    }
    if (best.m >= 2) {
      groups.push({ reps: best.m, segments: segments.slice(i, i + best.k) });
      i += best.m * best.k;
    } else {
      groups.push({ reps: 1, segments: [segments[i]] });
      i += 1;
    }
  }
  return groups;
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
  const describe = (seg: WorkoutSegment) => {
    const target =
      seg.targetPaceMinSPerKm && seg.targetPaceMaxSPerKm
        ? `${formatPace(Math.min(seg.targetPaceMinSPerKm, seg.targetPaceMaxSPerKm))}–${formatPace(Math.max(seg.targetPaceMinSPerKm, seg.targetPaceMaxSPerKm))}`
        : formatPace(seg.targetPaceMinSPerKm ?? seg.targetPaceMaxSPerKm ?? null);
    const parts = [seg.detail].filter(Boolean);
    const dur = formatSegmentDuration(seg);
    if (dur) parts.push(dur);
    // Effort is the PRIMARY intensity language; pace is the secondary reference.
    const effort = seg.effort?.trim();
    const rpe = seg.rpe?.trim();
    if (effort) parts.push(rpe && !effort.toLowerCase().includes("rpe") ? `${effort} (RPE ${rpe})` : effort);
    else if (rpe) parts.push(`RPE ${rpe}`);
    if (target) parts.push(`pace ${target}`);
    return `${seg.label}: ${parts.join(", ")}`;
  };
  // Group repeats so the coach reads "8x (rep; recovery)" not 16 flat lines.
  const groups = groupSegments(structure).slice(0, 24);
  for (const g of groups) {
    lines.push(
      g.reps > 1
        ? `- ${g.reps}× — ${g.segments.map(describe).join("; ")}`
        : `- ${describe(g.segments[0])}`,
    );
  }
  return lines;
}

/**
 * Render the actual lap-by-lap splits from the watch plus intensity signals (max
 * HR, time in hard HR zones), so the coach can read the structure from the
 * pace+HR pattern itself rather than trusting an unreliable work/recovery tag.
 * Returns [] when there is no usable detail (caller falls back to averages).
 */
export function renderActualIntervals(
  iv: ActivityIntervals | null | undefined,
): string[] {
  if (!iv) {
    return [];
  }

  const out: string[] = [];
  const laps = Array.isArray(iv.laps) ? iv.laps : [];

  // Show splits only when there is more than one — a single lap is just a
  // steady run, where the splits add nothing over the session averages.
  if (laps.length > 1) {
    out.push(
      "Lap-by-lap splits recorded by the watch (warm-up, reps and recoveries — read the structure from the pace + HR + terrain pattern; a slower split on a climb is expected, not fading; do not judge the session by its overall average pace):",
    );
    const shown = laps.slice(0, MAX_SPLIT_LINES);
    shown.forEach((lap, i) => {
      const climb =
        lap.elevationGainM && lap.elevationGainM >= 1
          ? `↑${Math.round(lap.elevationGainM)}m`
          : null;
      const grade =
        lap.gradient != null && Math.abs(lap.gradient) >= 3
          ? `${lap.gradient > 0 ? "+" : ""}${Math.round(lap.gradient)}% grade`
          : null;
      // Grade-adjusted pace, shown only when the climb makes it differ from the
      // raw split pace — the terrain-normalised effort for that segment.
      const gap =
        lap.gapSPerKm != null &&
        lap.paceSPerKm != null &&
        Math.abs(lap.gapSPerKm - lap.paceSPerKm) >= 5
          ? `GAP ${formatPace(lap.gapSPerKm)}`
          : null;
      const bits = [
        formatDistance(lap.distanceM),
        formatDuration(lap.movingTimeS),
        formatPace(lap.paceSPerKm),
        gap,
        climb,
        grade,
      ].filter(Boolean);
      const hr =
        lap.avgHr != null
          ? ` (HR ${lap.avgHr}${lap.maxHr != null ? `/${lap.maxHr} max` : ""})`
          : "";
      out.push(`- Split ${i + 1}: ${bits.join(", ") || "—"}${hr}`);
    });
    if (laps.length > shown.length) {
      out.push(`- (+${laps.length - shown.length} more splits)`);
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
  const totalClimb = laps.reduce((sum, l) => sum + (l.elevationGainM ?? 0), 0);
  if (totalClimb >= 1) {
    intensity.push(`- Total elevation gain: ↑${Math.round(totalClimb)} m.`);
  }
  if (iv.decoupling != null) {
    intensity.push(
      `- Aerobic decoupling: ${iv.decoupling.toFixed(1)}% (Pa:HR drift — under ~5% is strong aerobic durability; high suggests fading, under-fuelling, or heat).`,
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
