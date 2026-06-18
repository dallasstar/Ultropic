// Single source of truth for "is this workout a run?" — previously three
// drifting copies (views.ts, intervals/calendar.ts, routes/recommend.ts). A run
// gets pace/HR/distance, syncs to the watch as a structured workout, and counts
// toward missed-run / off-ramp logic. Rest and legacy non-run rows
// (strength/mobility/cross) do not. Unknown strings are treated as neither
// (render as a generic session, never pushed as a run) — NOT strict
// complementarity.

// Positive run list. Includes the legacy aliases the Intervals push relied on
// (interval/repeats/fartlek/hills/hill) so run-detection for those never regresses.
export const RUNNING_TYPES = new Set([
  "easy",
  "recovery",
  "long",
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

// Rest plus deprecated non-running session types from earlier plan versions.
// These are never generated now, but old rows must remain non-runnable: skip in
// the Intervals push, don't mark as a missed run, and don't count toward the
// flexible-mode off-ramp.
export const NON_RUN_TYPES = new Set(["rest", "strength", "mobility", "cross"]);

export function isRunningType(type: string | null | undefined): boolean {
  return type != null && RUNNING_TYPES.has(type.toLowerCase());
}
