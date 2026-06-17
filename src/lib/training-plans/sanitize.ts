// Deterministic post-LLM guardrails — the engine's invariants WIN over whatever
// the LLM authored. This is the durable backstop for the "goal-contradiction"
// defect class: the plan generators hand the LLM prompt fragments that branch on
// terrain, and the LLM can drop a conditional and prescribe (say) hill climbing
// for a flat-road goal. Prevention (resolving conditionals in code before they
// reach the model) makes that rare; THIS layer makes it impossible to persist.
//
// Modelled on enforceAvailability() in generate.ts ("Hard guarantee"): a small,
// pure rewrite applied after the model returns and before anything is stored or
// synced to the watch. Terrain is the first invariant wired through it; the shape
// generalises to volume/pace later.

import type {
  GeneratedWorkout,
  WorkoutSegment,
} from "@/lib/training-plans/store";
import { NON_RUN_TYPES } from "@/lib/training-plans/workout-types";

// Standalone elevation tokens that are pure noise on a flat goal and safe to drop
// (they only ever appear as climbing call-outs): "↑250 m", "250 m of climbing",
// "~600m of ascent/vert/elevation gain". Kept numeric-context-only so legitimate
// non-terrain prose ("climb the pace", "elevation of effort") is never touched.
const ELEV_TOKEN =
  /\s*(?:↑\s*\d+\s*m\b|~?\s*\d+\s*m(?:etres|eters)?\s+of\s+(?:climbing|ascent|vert(?:ical)?|elevation(?:\s+gain)?))/gi;

// Whole hill phrases → neutral equivalents (flat goals only).
const PHRASE_REPLACEMENTS: [RegExp, string][] = [
  [/\bon\s+the\s+hilliest\s+(?:available\s+)?terrain(?:\s+available)?\b/gi, "on flat-to-rolling terrain"],
  [/\bthe\s+hilliest\s+(?:available\s+)?terrain(?:\s+available)?\b/gi, "flat-to-rolling terrain"],
  [/\bhilliest\s+terrain\b/gi, "flat-to-rolling terrain"],
  [/\bhilly\b/gi, "rolling"],
];

/**
 * Neutralise leaked hill/climbing language for a FLAT goal. Conservative by
 * design — it removes unambiguous elevation call-outs and swaps a small set of
 * whole hill phrases for flat equivalents, then tidies the punctuation/whitespace
 * artefacts that removal leaves behind. It deliberately does NOT touch bare words
 * like "climb"/"hill"/"elevation" outside those patterns, to avoid mangling
 * unrelated prose. Returns the input unchanged (same reference semantics for
 * null) when there's nothing to strip.
 */
export function stripTerrainLanguage(text: string | null): string | null {
  if (!text) return text;
  let out = text.replace(ELEV_TOKEN, "");
  for (const [re, repl] of PHRASE_REPLACEMENTS) out = out.replace(re, repl);
  if (out === text) return text;
  // Tidy artefacts left by removal. Order matters: drop space-before-punctuation
  // first so a removed token's neighbours sit adjacent, THEN collapse runs of
  // adjacent separators/terminators (keeping the last), then dashes and spaces.
  // e.g. "terrain; , easy" → "terrain; easy" → wait, the collapse keeps ".": so
  // "terrain;." → ".", "route,," → ",", "hard.." → ".".
  out = out
    .replace(/\s+([,.;])/g, "$1") // "x ;" → "x;"
    .replace(/([—-])\s*([,.;])/g, "$1") // "x — ," → "x —"
    .replace(/([,.;])\s*(?=[,.;])/g, "") // "x;., y" → "x. y" (collapse adjacent)
    .replace(/\s{2,}/g, " ") // doubled spaces
    .replace(/\s+([—-])\s*(?=[.;,]|$)/g, "") // dangling dash at a clause/string end
    .trim();
  return out;
}

const RACE_TYPE = "race";

/**
 * Enforce the terrain invariant on a window of generated workouts. For a FLAT
 * goal (isVert false) every non-race workout is forced to null elevation and has
 * any leaked hill language stripped from its description, rationale, and segment
 * details — so the engine's "this goal does not train vertical" decision can't be
 * overridden by the model. Injected RACE workouts are exempt: a flat-road A-goal
 * can still carry a genuinely hilly B/C trail race, whose elevation is real.
 *
 * For a vert goal this is a no-op (the macro vert ramp owns the weekly climbing
 * and the window distributes it); the guardrail exists to stop fabricated climb,
 * not to redistribute legitimate climb.
 */
export function sanitizeWindowWorkouts(
  workouts: GeneratedWorkout[],
  opts: {
    isVert: boolean;
    // Phase 7 — late-block course simulation: clamp the long run's climbing UP
    // to a race-specific floor (gpk × km × 0.8), capped at the macro week's vert
    // budget so it never exceeds the ramp. Only the long run; race exempt.
    weeksToRace?: number | null;
    raceGainPerKm?: number | null;
    macroWeekVertM?: number | null;
  },
): GeneratedWorkout[] {
  if (opts.isVert) {
    const wtr = opts.weeksToRace;
    const gpk = opts.raceGainPerKm;
    if (wtr != null && wtr <= 4 && gpk != null && gpk > 0) {
      return workouts.map((w) => {
        if (w.workoutType !== "long" || w.plannedDistanceKm == null) return w;
        const floor = Math.round(gpk * w.plannedDistanceKm * 0.8);
        const target =
          opts.macroWeekVertM != null ? Math.min(floor, opts.macroWeekVertM) : floor;
        const current = w.targetElevationGainM ?? 0;
        return target > current ? { ...w, targetElevationGainM: target } : w;
      });
    }
    return workouts;
  }
  // Nulling a leaked elevation NUMBER is the guardrail's routine job (the window
  // LLM can still emit one). Leaked PROSE is the louder signal that prevention
  // regressed, so it's the only thing we warn on.
  let proseStripped = false;
  const cleaned = workouts.map((w) => {
    if (w.workoutType === RACE_TYPE) return w;
    const description = stripTerrainLanguage(w.description) ?? w.description;
    const coachRationale = stripTerrainLanguage(w.coachRationale);
    const structure = w.structure.map((s) => {
      const detail = stripTerrainLanguage(s.detail) ?? s.detail;
      return detail === s.detail ? s : { ...s, detail };
    });
    const proseChanged =
      description !== w.description ||
      coachRationale !== w.coachRationale ||
      structure.some((s, i) => s !== w.structure[i]);
    if (proseChanged) proseStripped = true;
    if (w.targetElevationGainM == null && !proseChanged) {
      return w;
    }
    return {
      ...w,
      description,
      coachRationale,
      structure,
      targetElevationGainM: null,
    };
  });
  if (proseStripped) {
    console.warn(
      "[sanitize] stripped leaked hill prose from a flat-goal window — prevention regressed upstream",
    );
  }
  return cleaned;
}

/**
 * Clamp the run-only fields off a NON-RUNNING session (strength / mobility /
 * cross). The LLM can slip a pace, HR zone, distance, or elevation onto a
 * strength day; this guarantees it can never persist — a strength session is
 * effort + duration only. `rest` is left alone (it already carries distance 0 /
 * empty structure from the availability + no-run-window passes). plannedDuration
 * and per-segment effort/rpe/duration are PRESERVED. Pure; runs LAST in the
 * generate pipeline so nothing fabricated survives.
 */
export function clampNonRunFields(
  workouts: GeneratedWorkout[],
): GeneratedWorkout[] {
  return workouts.map((w) => {
    const type = (w.workoutType ?? "").toLowerCase();
    if (type === "rest" || !NON_RUN_TYPES.has(type)) return w;
    const structure = w.structure.map((s) => {
      if (s.targetPaceMinSPerKm == null && s.targetPaceMaxSPerKm == null) return s;
      return { ...s, targetPaceMinSPerKm: null, targetPaceMaxSPerKm: null };
    });
    return {
      ...w,
      plannedDistanceKm: null,
      targetPaceMinSPerKm: null,
      targetPaceMaxSPerKm: null,
      targetHrZone: null,
      targetElevationGainM: null,
      structure,
    };
  });
}

// ── Structured-workout normalization ──────────────────────────────────────────
// Make a structured workout's repeated cycles BYTE-IDENTICAL so they fold into a
// clean "N× (rep; recovery)" block on the card AND on the watch (both use
// groupSegments, which keys on label + duration + pace). The window LLM is told
// to keep repeated segments identical, but doesn't always: it numbers the labels
// ("Rep 1 … Rep 5") and lets a duration drift (a 3-min recovery among 2-min
// ones), either of which independently prevents folding. This deterministic pass
// fixes both — prevention makes it rare, this makes a non-grouping set
// impossible to persist.

const REP_INDEX = /\s+\d+$/; // a trailing " 1", " 2" … on a rep/recovery label

function stripRepIndex(label: string): string {
  return label.replace(REP_INDEX, "").trim();
}

function segSeconds(s: WorkoutSegment): number {
  if (s.durationSec != null && s.durationSec > 0) return s.durationSec;
  return (s.durationMin ?? 0) * 60;
}

function durKey(s: WorkoutSegment): string {
  return `${s.durationMin ?? 0}|${s.durationSec ?? ""}`;
}

// "Same KIND of step" — ignores duration on purpose, so a 2-min and a 3-min
// recovery still count as the same cycle position and the outlier can be snapped.
// A genuine progression (reps at different paces) has different relaxed keys and
// is therefore never collapsed.
function relaxedKey(s: WorkoutSegment): string {
  return [
    stripRepIndex(s.label ?? ""),
    s.targetPaceMinSPerKm ?? "",
    s.targetPaceMaxSPerKm ?? "",
  ].join("|");
}

// Snap the segments at one cycle position to their dominant duration — but only
// outliers WITHIN tolerance, so an intentional long recovery between sets (well
// beyond the others) is left alone rather than silently shortened.
function snapCyclePosition(out: WorkoutSegment[], idxs: number[]): void {
  const counts = new Map<string, { count: number; seg: WorkoutSegment }>();
  for (const p of idxs) {
    const key = durKey(out[p]);
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { count: 1, seg: out[p] });
  }
  let mode = out[idxs[0]];
  let bestCount = 0;
  for (const { count, seg } of counts.values()) {
    if (count > bestCount) {
      bestCount = count;
      mode = seg;
    }
  }
  const modeSec = segSeconds(mode);
  const tolerance = Math.max(60, modeSec * 0.5); // within 60s or 50% of the mode
  for (const p of idxs) {
    if (durKey(out[p]) === durKey(mode)) continue;
    if (Math.abs(segSeconds(out[p]) - modeSec) > tolerance) continue; // genuine outlier
    out[p] = { ...out[p], durationMin: mode.durationMin, durationSec: mode.durationSec };
  }
}

/**
 * Strip rep-index numbers from labels and snap near-identical repeated cycles to
 * byte-identical, so groupSegments folds them into one clean repeat block. Pure;
 * returns a new array. Mirrors the greedy block detection in groupSegments
 * (block sizes 1–3, most-covered wins) but matches on the relaxed key so a
 * duration outlier doesn't hide the repeat.
 */
export function normalizeStructure(
  segments: WorkoutSegment[],
): WorkoutSegment[] {
  const out = segments.map((s) => ({ ...s, label: stripRepIndex(s.label ?? "") }));
  const n = out.length;
  if (n < 2) return out;
  const keys = out.map(relaxedKey);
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
      if (m >= 2 && m * k > best.m * best.k) best = { k, m };
    }
    if (best.m >= 2) {
      for (let j = 0; j < best.k; j++) {
        snapCyclePosition(
          out,
          Array.from({ length: best.m }, (_, r) => i + r * best.k + j),
        );
      }
      i += best.m * best.k;
    } else {
      i += 1;
    }
  }
  return out;
}
