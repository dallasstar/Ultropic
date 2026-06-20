import { formatPaceSecPerKm, type PaceZones } from "@/lib/training-plans/generate-zones";
import type { Methodology } from "@/lib/training-plans/methodology";
import type { TrainingPhaseKey } from "@/lib/training-plans/phase-backbone";

// ---------------------------------------------------------------------------
// Key-workout library (Phase 3).
//
// Two pure pieces:
//  - pickWeekSessions(): which QUALITY sessions a week should contain, per
//    methodology × phase, capped to the athlete's available days.
//  - prescription(): a precise, watch-ready text prescription for a session,
//    with the athlete's own paces filled in and reps stated one-per-segment.
//
// These are the book-aware key-session choices. The weekly-rhythm helper places
// them on dates; the window detailer scales reps to the athlete's volume and
// writes prose. The deterministic volume/vert ramps still own the weekly load.
// ---------------------------------------------------------------------------

export type KeySession =
  | "vo2max"
  | "ltTempo"
  | "ltIntervals"
  | "mpLongRun"
  | "longRun"
  | "hillReps"
  | "downhillReps"
  | "effortClimb"
  | "strides"
  | "backToBack";

const HILL_REP_CAP_MIN = 8; // Singapore's longest continuous climb (~Bukit Timah)

function range(center: number | undefined, band = 5): string {
  if (center == null) return "by effort/HR";
  return `${formatPaceSecPerKm(center - band)}–${formatPaceSecPerKm(center + band)}/km`;
}

// Effort/RPE anchors — the PRIMARY intensity language (decision: follow the
// books — Koop effort-first, Pfitzinger pace for road quality). Pace is a
// secondary reference appended via paceRef() only when a seed exists.
const EFFORT = {
  easy: "easy / conversation pace (RPE 2–3)",
  steady: "steady (RPE 4–5)",
  marathon: "marathon effort (RPE 5–6)",
  threshold: "comfortably hard, ~1hr-race effort (RPE 6–7)",
  hard: "hard, ~3–5min-race effort (RPE 8–9)",
  climb: "steady-hard by effort (RPE 6–7)",
} as const;

function paceRef(center: number | undefined): string {
  return center == null ? "" : `, ≈${range(center)}`;
}

/**
 * A watch-ready prescription line for one session, paces resolved from the
 * athlete's zones (or "by effort/HR" when no pace seed exists). Interval
 * sessions explicitly say to expand each rep + recovery as its own segment
 * (the watch-sync rule) and cap hill reps at 8 minutes.
 */
export function prescription(
  session: KeySession,
  z: PaceZones | null,
  opts: { reps?: number; minutes?: number; isVert?: boolean } = {},
): string {
  switch (session) {
    case "vo2max": {
      const reps = opts.reps ?? 5;
      return `VO2max intervals — 15min easy warm-up; ${reps} × (3min ${EFFORT.hard}${paceRef(z?.vo2SecPerKm)} with 2min easy jog recovery); 10min cool-down. Expand each rep AND each recovery jog as its own segment, every rep and every recovery identical.`;
    }
    case "ltTempo":
      return `Lactate-threshold tempo — 15min easy warm-up; ${opts.minutes ?? 20}min continuous ${EFFORT.threshold}${paceRef(z?.thresholdSecPerKm)}; 10min cool-down.`;
    case "ltIntervals": {
      const reps = opts.reps ?? 4;
      return `Cruise (threshold) intervals — 15min easy warm-up; ${reps} × (${opts.minutes ?? 6}min ${EFFORT.threshold}${paceRef(z?.thresholdSecPerKm)} with 90s easy jog); 10min cool-down. One segment per rep and per recovery.`;
    }
    case "mpLongRun":
      return `Marathon-pace long run — ${opts.minutes ?? 100}min total: ${EFFORT.easy}${paceRef(z?.easySecPerKm)}, with the middle ${Math.round((opts.minutes ?? 100) * 0.5)}min at ${EFFORT.marathon}${paceRef(z?.marathonSecPerKm)}.`;
    case "longRun": {
      // Terrain is resolved in CODE (opts.isVert), never via a "when the goal is
      // hilly" conditional the LLM has to self-apply — a flat goal must NOT be
      // handed the phrase "hilliest available terrain".
      const terrain = opts.isVert
        ? " on the hilliest terrain you can find, steady effort on the climbs"
        : "";
      return `Long run — ${opts.minutes ?? 90}min ${EFFORT.steady}${paceRef(z?.easySecPerKm)}${terrain}. Pace is a not-faster-than cap; run by feel.`;
    }
    case "hillReps": {
      const reps = opts.reps ?? 6;
      const min = Math.min(opts.minutes ?? 2, HILL_REP_CAP_MIN);
      return `Hill repeats — 15min easy warm-up; ${reps} × (${min}min ${EFFORT.hard} uphill BY EFFORT (pace is meaningless on the climb), jog/walk down to recover); 10min cool-down. Each rep ≤ ${HILL_REP_CAP_MIN}min; one segment per rep and per recovery. For more volume add reps, never longer reps.`;
    }
    case "downhillReps": {
      const reps = opts.reps ?? 5;
      return `Downhill (eccentric) reps — on a moderate runnable descent, ${reps} × (90s controlled-but-quick downhill (${EFFORT.steady}, fast feet not reckless), easy jog/walk back up). Builds quad durability for technical descents; start conservatively to avoid soreness. One segment per rep and per recovery.`;
    }
    case "effortClimb":
      return `Sustained climb by effort — ${opts.minutes ?? 30}min of climbing-heavy terrain at ${EFFORT.climb} (HR/RPE, not pace — paces are meaningless on the ups); power-hike any grade too steep to run efficiently.`;
    case "strides":
      return `Strides — after an easy run, 6 × 20s relaxed fast strides at ~mile effort (RPE 7–8, quick and relaxed, NOT a sprint) with full walk-back recovery. One segment per stride and per walk-back.`;
    case "backToBack":
      return `Back-to-back long runs — a long run on day 1 (${opts.minutes ?? 120}min ${EFFORT.easy}) followed by a medium-long run the next day (${Math.round((opts.minutes ?? 120) * 0.6)}min ${EFFORT.easy}) to train on tired legs (ultra-specific endurance).`;
  }
}

// Modest, phase-scaled rep/duration parameters — the LLM scales further to the
// athlete's actual volume.
function paramsFor(session: KeySession, phase: string): { reps?: number; minutes?: number } {
  const peak = phase === "peak";
  // A taper KEEPS intensity (paces) but REDUCES volume — fewer reps / shorter
  // tempo than peak, not the same as peak.
  const taper = phase === "taper";
  switch (session) {
    case "vo2max":
      return { reps: taper ? 4 : peak ? 6 : 5 };
    case "ltTempo":
      return { minutes: phase === "base" ? 15 : taper ? 18 : peak ? 30 : 20 };
    case "ltIntervals":
      return { reps: taper ? 3 : peak ? 5 : 4, minutes: 6 };
    case "hillReps":
      return { reps: taper ? 4 : peak ? 8 : 6, minutes: 2 };
    case "downhillReps":
      return { reps: 5 };
    default:
      return {};
  }
}

/**
 * The QUALITY (hard) sessions a week should contain, per methodology × phase,
 * capped to max(1, availableDays − 1) on the assumption one day is the long run
 * and hard days shouldn't be back-to-back. The long run / back-to-back is
 * endurance and is added separately (not counted against the quality cap).
 * Returns ordered by priority so the cap keeps the most important sessions.
 */
export function pickWeekSessions(params: {
  methodology: Methodology;
  phase: string;
  trainingPhaseKey?: string | null;
  availableDays: number;
  isInTaper: boolean;
  allowMultipleQuality?: boolean;
}): { quality: KeySession[]; endurance: KeySession[] } {
  const { methodology, phase, availableDays, isInTaper } = params;
  const { bookKey, surfaceMode, trailOverlay, label } = methodology;
  const trainingPhaseKey = params.trainingPhaseKey as TrainingPhaseKey | null | undefined;

  // Quality menu by methodology, in priority order.
  let quality: KeySession[];
  if (trainingPhaseKey === "speed_economy") {
    quality =
      surfaceMode === "road"
        ? ["vo2max", "strides"]
        : ["hillReps", "vo2max", "strides"];
  } else if (trainingPhaseKey === "stress_transition") {
    quality = ["strides"];
  } else if (trainingPhaseKey === "tempo_durability") {
    quality =
      surfaceMode === "road"
        ? ["ltTempo", "ltIntervals"]
        : ["effortClimb", "ltTempo"];
  } else if (trainingPhaseKey === "steady_endurance") {
    quality = surfaceMode === "road" ? ["ltTempo"] : ["effortClimb"];
  } else if (trainingPhaseKey === "race_specific") {
    quality =
      surfaceMode === "road"
        ? ["ltTempo"]
        : trailOverlay >= 0.65
          ? ["effortClimb", "downhillReps"]
          : ["effortClimb", "hillReps"];
  } else if (trainingPhaseKey === "terrain_specific") {
    quality =
      trailOverlay >= 0.65
        ? ["effortClimb", "downhillReps"]
        : ["effortClimb", "hillReps"];
  } else if (trainingPhaseKey === "sharpening") {
    quality =
      surfaceMode === "road"
        ? ["vo2max", "strides"]
        : ["hillReps", "strides"];
  } else if (trainingPhaseKey === "performance_base") {
    quality =
      surfaceMode === "road"
        ? ["ltTempo", "strides"]
        : ["effortClimb", "strides"];
  } else if (trainingPhaseKey === "marathon_specific") {
    quality = ["ltTempo"];
  } else if (bookKey === "koop") {
    // Ultra: low intensity; the work is endurance + (trail) climbing.
    quality = surfaceMode === "road" ? ["ltTempo"] : ["effortClimb", "hillReps"];
  } else if (bookKey === "pfitzingerAM") {
    // The marathon long run IS the MP long run (endurance, below); the hard days
    // are LT + medium-long quality.
    quality = ["ltTempo", "vo2max"];
  } else {
    // Faster Road Racing — emphasis by distance (label carries it).
    if (label.startsWith("5K")) quality = ["vo2max", "ltTempo", "strides"];
    else if (label.startsWith("8K") || label.startsWith("10K")) quality = ["vo2max", "ltTempo"];
    else quality = ["ltTempo", "vo2max"]; // 15K–half: LT-primary
  }

  // Sub-50K trail overlay: fold in climbing / descending work by technicality.
  if (surfaceMode === "trail-blend") {
    quality = [...quality];
    if (trailOverlay >= 0.5 && !quality.includes("hillReps")) quality.push("hillReps");
    if (trailOverlay >= 0.65 && !quality.includes("downhillReps")) quality.push("downhillReps");
  }

  // Taper: sharpen, not load — keep a single quality session for feel.
  if (isInTaper) quality = quality.slice(0, 1);

  // Conservative default: one quality session plus the endurance session.
  // Performance PB phases may use two quality touches only when availability
  // leaves enough room for hard/easy spacing.
  const cap = params.allowMultipleQuality
    ? Math.max(1, Math.min(2, availableDays - 2))
    : 1;
  quality = quality.slice(0, cap);

  // Endurance: the week's long session. Koop ultra plans may use back-to-back
  // long days; sub-50K trail blends keep a single long run and use the trail
  // overlay for climbing/descending quality instead. Marathon → the
  // marathon-pace long run; everything else → an easy long run.
  let endurance: KeySession[];
  if (bookKey === "koop") {
    endurance = ["backToBack"];
  } else if (bookKey === "pfitzingerAM") {
    endurance = ["mpLongRun"];
  } else {
    endurance = ["longRun"];
  }

  return { quality, endurance };
}

/** Render the week's prescribed sessions into a prompt block. */
export function renderWeekSessions(
  picked: { quality: KeySession[]; endurance: KeySession[] },
  phase: string,
  z: PaceZones | null,
  isVert = false,
): string {
  const lines = [...picked.quality, ...picked.endurance].map(
    (s) => `- ${prescription(s, z, { ...paramsFor(s, phase), isVert })}`,
  );
  return `Key sessions to include on their assigned rhythm dates (scale reps to the athlete's volume; keep the assigned hard-day spacing):\n${lines.join("\n")}`;
}
