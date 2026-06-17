import { formatPaceSecPerKm, type PaceZones } from "@/lib/training-plans/generate-zones";
import type { Methodology } from "@/lib/training-plans/methodology";
import type { WorkoutSegment } from "@/lib/training-plans/store";

// ---------------------------------------------------------------------------
// Key-workout library (Phase 3).
//
// Two pure pieces:
//  - pickWeekSessions(): which QUALITY sessions a week should contain, per
//    methodology × phase, capped to the athlete's available days.
//  - prescription(): a precise, watch-ready text prescription for a session,
//    with the athlete's own paces filled in and reps stated one-per-segment.
//
// These are GUIDANCE for the window detailer (the LLM still places sessions on
// days, scales reps to the athlete's volume, and writes prose) — not a
// deterministic injection. So a low-volume athlete is never over-prescribed.
// The deterministic volume/vert ramps still own the weekly km.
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
  availableDays: number;
  isInTaper: boolean;
}): { quality: KeySession[]; endurance: KeySession[] } {
  const { methodology, phase, availableDays, isInTaper } = params;
  const { bookKey, surfaceMode, trailOverlay, label } = methodology;

  // Quality menu by methodology, in priority order.
  let quality: KeySession[];
  if (bookKey === "koop") {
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

  // Cap to the athlete's room for hard days (floor of 1 so a 1–2-day athlete
  // still gets one quality session).
  const cap = Math.max(1, availableDays - 1);
  quality = quality.slice(0, cap);

  // Endurance: the week's long session. Ultra/very-hilly-trail → back-to-back
  // long days; marathon → the marathon-pace long run; everything else → an easy
  // long run. Taper shrinks volume but keeps the long session.
  let endurance: KeySession[];
  if (bookKey === "koop" || (surfaceMode === "trail-blend" && trailOverlay >= 0.6)) {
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
  return `Key sessions to include this block (place on available days, scale reps to the athlete's volume, keep hard days non-consecutive):\n${lines.join("\n")}`;
}

// ---------------------------------------------------------------------------
// Non-running session library (Phase 5). Two IMMUTABLE bodyweight-only
// prescriptions the coach prescribes weekly — the LLM only PLACES them (on the
// right day, per the relative-timing rule) and never invents routines. These
// carry effort/RPE only; clampNonRunFields guarantees null pace/HR/distance.
// ---------------------------------------------------------------------------

export type NonRunSession = {
  workoutType: "strength" | "mobility";
  name: string;
  description: string;
  // Relative-timing guidance (placement intent), stored so the runner reads the
  // "why" and the generator can be prompted with it. NOT an absolute clock.
  relativeTiming: string;
  durationMin: number;
  structureTemplate: WorkoutSegment[];
};

export const NONRUN_SESSIONS: Record<"strength" | "mobility", NonRunSession> = {
  strength: {
    workoutType: "strength",
    name: "Mountain Legs (bodyweight)",
    description:
      "Bodyweight hamstring + achilles routine, ~20–25 min at a controlled tempo (about half an elite's load). Calf raises on the flat for load; add slow eccentric drops off a stair edge for the achilles. Best in the PM, a few hours after your run — never the day before a hard session.",
    relativeTiming:
      "PM, a few hours after a run; never the day before a hard/quality session — legs stay fresh.",
    durationMin: 24,
    structureTemplate: [
      { label: "Warm-up", detail: "leg swings + ankle mobility", durationMin: 4, effort: "easy" },
      {
        label: "Hamstring",
        detail: "bodyweight curls / Nordic lowers, controlled tempo",
        durationMin: 8,
        effort: "steady",
        rpe: "5–6",
      },
      {
        label: "Achilles",
        detail: "calf raises (flat, for load) + slow eccentric stair drops",
        durationMin: 8,
        effort: "steady",
        rpe: "5–6",
      },
      { label: "Cool-down", detail: "easy walk + light stretch", durationMin: 4, effort: "easy" },
    ],
  },
  mobility: {
    workoutType: "mobility",
    name: "Body maintenance",
    description:
      "Foam-roll quads, calves, glutes and IT band, then hip + ankle mobility, ~15 min. Easy- or rest-day work — keep it gentle. Good the day after a hard session when you're sore.",
    relativeTiming:
      "easy or rest days, and the day after a hard session if sore; never competes with quality.",
    durationMin: 15,
    structureTemplate: [
      { label: "Foam roll", detail: "quads, calves, glutes, IT band", durationMin: 8, effort: "easy" },
      { label: "Mobility", detail: "hip openers + ankle dorsiflexion drills", durationMin: 7, effort: "easy" },
    ],
  },
};
