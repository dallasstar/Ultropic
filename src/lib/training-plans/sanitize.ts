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

import type { GeneratedWorkout } from "@/lib/training-plans/store";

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
  opts: { isVert: boolean },
): GeneratedWorkout[] {
  if (opts.isVert) return workouts;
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
