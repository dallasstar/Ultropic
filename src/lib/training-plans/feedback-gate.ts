// Phase 6 — the deterministic relevance gate that flips post-run feedback from
// comment-on-every-run to DEFAULT-SILENT. Pure: no I/O, no LLM, unit-testable.
// The LLM only writes prose WHEN this says to (never a self-applied conditional).
//
// The real coach commented ~6–7×/month with long silent gaps — silence is trust.
// So we comment only when a session is genuinely notable, a signal needs raising,
// or the athlete said something. The RPE↔HR cross-check is one trigger here, not
// a separate feature.

import type { SessionActual } from "@/lib/runs/sessions";
import { isRunningType } from "@/lib/training-plans/workout-types";

// The subset of the feedback row the gate reads (structurally a PendingRow).
export type GateRow = {
  workout_type: string | null;
  planned_distance_km: string | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  planned_elev: number | null;
};

export type FeedbackFrequency = "minimal" | "balanced" | "detailed";

export type EffortHrSignal = {
  kind: "effort_easy_hr_hard" | "effort_hard_hr_easy";
  rpe: number;
  detail: string;
} | null;

export type CommentReason =
  | "notable_type"
  | "over_distance"
  | "under_distance"
  | "high_decoupling"
  | "pace_off_target"
  | "effort_hr_mismatch"
  | "missed_then_resumed"
  | "athlete_note";

export type GateDecision = {
  comment: boolean;
  reasons: CommentReason[];
  effortHr: EffortHrSignal;
};

function num(v: string | number | null): number | null {
  if (v === null) return null;
  const n = typeof v === "number" ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function lc(s: string | null): string {
  return (s ?? "").toLowerCase();
}

// Sessions a slow split is judged against (and where decoupling is expected, so
// NOT a problem signal): the quality + race types, including legacy aliases.
const HARD_TYPES = new Set([
  "tempo",
  "threshold",
  "intervals",
  "interval",
  "repeats",
  "fartlek",
  "hills",
  "hill",
  "race",
]);

// "Notable" sessions worth a word even when executed cleanly.
const NOTABLE_TYPES = new Set([
  "race",
  "long",
  "tempo",
  "threshold",
  "intervals",
  "interval",
  "repeats",
  "fartlek",
  "hills",
  "hill",
]);

const EASY_TYPES = new Set(["easy", "recovery", "long"]);

/**
 * Occasional RPE↔HR / effort↔pace cross-check. RPE-TRUSTING: the athlete's
 * self-reported effort is the truth; HR is a secondary input that only earns a
 * comment when it LOUDLY disagrees. Built on the athlete's OWN configured
 * hard-zone time (hardZoneSecs/movingTimeS) — there is no stored max-HR in this
 * codebase, so a raw-bpm band is a conservative fallback only when no zone time
 * exists. Returns null (no mismatch) for most sessions.
 */
export function classifyEffortHrSignal(
  row: GateRow,
  s: SessionActual,
): EffortHrSignal {
  if (s.rpe == null) return null; // no self-report to cross-check
  const type = lc(row.workout_type);
  if (type === "race") return null; // a race is supposed to feel maximal
  if (s.hardZoneSecs == null && s.avgHr == null) return null; // no HR at all

  const hardFrac =
    s.hardZoneSecs != null && s.movingTimeS
      ? s.hardZoneSecs / s.movingTimeS
      : null;

  // A — logged easy, HR says hard.
  if (s.rpe <= 3) {
    const hot =
      (hardFrac != null && hardFrac > 0.2) ||
      (hardFrac == null && s.avgHr != null && s.avgHr >= 150);
    if (hot) {
      return {
        kind: "effort_easy_hr_hard",
        rpe: s.rpe,
        detail: "logged easy but spent a good chunk in hard HR zones",
      };
    }
  }

  // B — logged hard on a day meant to be hard, but HR/pace stayed comfortable.
  if (s.rpe >= 7 && HARD_TYPES.has(type) && type !== "race") {
    const cold =
      (hardFrac != null && hardFrac < 0.05) ||
      (hardFrac == null && s.avgHr != null && s.avgHr <= 120);
    const notAFade = s.decoupling == null || s.decoupling < 5;
    if (cold && notAFade) {
      return {
        kind: "effort_hard_hr_easy",
        rpe: s.rpe,
        detail: "felt hard but the HR and pace stayed comfortable",
      };
    }
  }

  return null;
}

/**
 * Should the coach comment on this completed session? Deterministic. Cheapest
 * rejects first; frequency + a pre-race phase bump modulate the bar.
 */
export function shouldCommentOnSession(args: {
  row: GateRow;
  session: SessionActual;
  phase: string | null;
  weeksToRace: number | null;
  frequency: FeedbackFrequency;
  missedThenResumed: boolean;
}): GateDecision {
  const { row, session: s, phase, weeksToRace, frequency, missedThenResumed } = args;

  if (!isRunningType(row.workout_type)) {
    return { comment: false, reasons: [], effortHr: null };
  }

  const type = lc(row.workout_type);
  let effortHr = classifyEffortHrSignal(row, s);
  const reasons = new Set<CommentReason>();

  if (NOTABLE_TYPES.has(type)) reasons.add("notable_type");

  const planned = num(row.planned_distance_km);
  const actualKm = s.distanceM == null ? null : s.distanceM / 1000;
  // A short split is "explained" by terrain if a real climb target was met.
  const terrainExplained =
    row.planned_elev != null &&
    row.planned_elev > 0 &&
    s.elevationGainM != null &&
    s.elevationGainM >= 0.8 * row.planned_elev;
  if (planned && actualKm != null) {
    if (actualKm > planned * 1.1) reasons.add("over_distance");
    else if (actualKm < planned * 0.9 && !terrainExplained) reasons.add("under_distance");
  }

  // Decoupling only flags on aerobic days (drift is expected on quality/race).
  if (s.decoupling != null && s.decoupling > 7 && EASY_TYPES.has(type)) {
    reasons.add("high_decoupling");
  }

  // Pace slower than target by a wide margin, where terrain/decoupling don't
  // already explain it (slow-only: a fast easy day is caught by effortHr).
  const targetSlow = row.target_pace_max_s_per_km;
  if (
    targetSlow != null &&
    s.avgPaceSPerKm != null &&
    s.avgPaceSPerKm - targetSlow > 30 &&
    !reasons.has("high_decoupling") &&
    !terrainExplained
  ) {
    reasons.add("pace_off_target");
  }

  // Don't double-flag the same fatigue as both decoupling and effort↔HR on a
  // long run — keep the decoupling read, drop the redundant mismatch.
  if (
    effortHr?.kind === "effort_easy_hr_hard" &&
    type === "long" &&
    reasons.has("high_decoupling")
  ) {
    effortHr = null;
  }
  if (effortHr) reasons.add("effort_hr_mismatch");

  if (missedThenResumed) reasons.add("missed_then_resumed");
  if (s.note != null && s.note.trim().length > 0) reasons.add("athlete_note");

  // Pre-race blocks deserve closer attention: bump one verbosity tier.
  const ph = lc(phase);
  const preRace =
    ph === "taper" ||
    ph === "peak" ||
    (weeksToRace != null && weeksToRace > 0 && weeksToRace <= 3);
  const order: FeedbackFrequency[] = ["minimal", "balanced", "detailed"];
  const effective: FeedbackFrequency = preRace
    ? order[Math.min(order.indexOf(frequency) + 1, 2)]
    : frequency;

  // The athlete spoke → never silent.
  if (reasons.has("athlete_note")) {
    return { comment: true, reasons: [...reasons], effortHr };
  }

  let comment: boolean;
  if (effective === "detailed") {
    comment = reasons.size > 0;
  } else if (effective === "balanced") {
    comment = [...reasons].some((r) => r !== "pace_off_target");
  } else {
    // minimal: only the most acute + the high-trust mismatch.
    const minimalSet = new Set<CommentReason>([
      "notable_type",
      "high_decoupling",
      "missed_then_resumed",
      "effort_hr_mismatch",
    ]);
    comment = [...reasons].some((r) => minimalSet.has(r));
  }

  return { comment, reasons: [...reasons], effortHr };
}
