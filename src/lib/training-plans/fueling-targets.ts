// Phase 7 — in-run fuelling targets (carbs/hour) as GUT TRAINING. Pure: no I/O,
// no LLM, never throws. The number is computed here and injected deterministically
// so the LLM never fabricates a fuelling figure. Stays strictly on the training
// side of the dietitian boundary: carbs/hour during a run, never meal plans,
// brands, supplements, or medical/GI nutrition.

export type FuelingTarget = {
  carbsPerHourMin: number;
  carbsPerHourMax: number;
  activateAfterMin: number;
  note: string;
};

const FLOOR = 30;
const CEIL = 90;

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

const GI_CUES = /naus|gi\b|gut|cramp|sick|couldn'?t keep|threw up|vomit|bloat/i;

// Pull an explicit grams-per-hour figure from fuelling prose (the strings come
// from the athlete_daily_state.fueling field, so they're already fuelling
// context — but require a 'g' unit so "felt 60%" never reads as 60 g/h).
function toleranceFromProse(prose: string[]): number | null {
  for (const line of prose) {
    const m = line.match(/(\d{2,3})\s*g\b/i);
    if (m) {
      const v = Number.parseInt(m[1], 10);
      if (v >= 20 && v <= 120) return v;
    }
  }
  return null;
}

/**
 * Compute the in-run fuelling band for this block: a race-duration base, a
 * weeks-to-race progression (build the gut up early, dial in the race band
 * late), and a personal-tolerance clamp. Returns null when there's no race /
 * duration / ultra context to anchor it (then no target is prescribed).
 */
export function computeFuelingTarget(input: {
  raceDistanceKm: number | null;
  targetRaceTimeMinutes: number | null;
  weeksToRace: number | null;
  methodologyIsUltra: boolean;
  recentFuelingProse: string[];
  gutToleranceMemoryCarbsPerHour: number | null;
}): FuelingTarget | null {
  const {
    raceDistanceKm,
    targetRaceTimeMinutes,
    weeksToRace,
    methodologyIsUltra,
    recentFuelingProse,
    gutToleranceMemoryCarbsPerHour,
  } = input;

  // Estimate race duration (drives the band). Fall back to a rough projection
  // from distance, then to a long-ultra default only for ultra methodology.
  const durationMin =
    targetRaceTimeMinutes ??
    (raceDistanceKm != null ? Math.round(raceDistanceKm * 6.5) : null);
  if (durationMin == null && !methodologyIsUltra) return null;
  const effectiveDuration = durationMin ?? 360;

  // Race-day band by duration class.
  let bandMin: number;
  let bandMax: number;
  let note: string;
  if (effectiveDuration < 150) {
    [bandMin, bandMax] = [60, 90];
    note = "Aim toward the higher end as race day nears.";
  } else if (effectiveDuration <= 360) {
    [bandMin, bandMax] = [50, 70];
    note = "Steady intake — practise grabbing it on the move.";
  } else {
    [bandMin, bandMax] = [50, 80];
    note = "On a long day, mix gels with real food; protect the gut over hours.";
  }

  // Progression toward the race band as weeks-to-race shrinks (gut training).
  let min: number;
  let max: number;
  if (weeksToRace != null && weeksToRace <= 3) {
    [min, max] = [bandMin, bandMax]; // dial in exactly what you'll use race day
  } else if (weeksToRace != null && weeksToRace <= 10) {
    [min, max] = [Math.max(40, bandMin - 10), Math.max(50, bandMax - 15)];
  } else {
    [min, max] = [30, 45]; // >10 weeks out, or no race: introduce + build tolerance
  }

  // Personal tolerance: never push more than ~one step above what's proven.
  const tolerance =
    gutToleranceMemoryCarbsPerHour ?? toleranceFromProse(recentFuelingProse);
  if (tolerance != null) {
    max = Math.min(max, tolerance + 10);
    min = Math.min(min, max);
  }

  // Recent GI trouble → hold it low and gentle.
  if (recentFuelingProse.some((p) => GI_CUES.test(p))) {
    max = Math.min(max, 50);
    min = Math.min(min, max);
    note = "Build back gently — your gut's been unsettled lately.";
  }

  min = clamp(min, FLOOR, CEIL);
  max = clamp(max, FLOOR, CEIL);
  if (max < min) max = min;

  return {
    carbsPerHourMin: min,
    carbsPerHourMax: max,
    activateAfterMin: 45,
    note,
  };
}
