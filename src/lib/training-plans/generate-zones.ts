// ---------------------------------------------------------------------------
// Pace model (Phase 2).
//
// Derives the athlete's training paces (easy / lactate-threshold / VO2max /
// marathon) from a single seed, so the window detailer prescribes real target
// paces instead of the LLM guessing. Pure + unit-tested. The deterministic
// volume/vert ramps are unchanged; this only adds pace targets to the prompt.
//
// Two seeds, in priority order:
//  1. A race target (time + distance) → Riegel-project an equivalent-pace curve
//     (high confidence). Riegel: t2 = t1·(d2/d1)^1.06, so pace2 = pace1·(d2/d1)^0.06.
//  2. Else the reconciled Zone-2 (easy) pace → bounded offsets (low confidence):
//     you can't reliably recover 5K pace from easy pace alone, so flag it.
// ---------------------------------------------------------------------------

const RIEGEL_EXP = 1.06;

// Physiological anchor distances (km) for each zone, mapped onto the projected
// race-pace curve. LT ≈ ~60-min race effort (15K–half); VO2max ≈ ~3K race pace.
const ZONE_ANCHOR_KM = { threshold: 15, vo2: 3 } as const;
const EASY_OVER_THRESHOLD_S = 75; // easy aerobic ≈ LT pace + ~75 s/km

// Bounded offsets (s/km) from an easy (Zone-2) seed when no race target exists.
const Z2_OFFSETS = { threshold: -45, vo2: -80, marathon: -20 } as const;

export type PaceZones = {
  easySecPerKm: number;
  thresholdSecPerKm: number;
  vo2SecPerKm: number;
  marathonSecPerKm: number;
  confidence: "high" | "low";
};

export function paceZones(input: {
  raceTimeMinutes: number | null;
  raceDistanceKm: number | null;
  zone2SecPerKm: number | null;
}): PaceZones | null {
  const { raceTimeMinutes, raceDistanceKm, zone2SecPerKm } = input;

  if (
    raceTimeMinutes != null &&
    raceTimeMinutes > 0 &&
    raceDistanceKm != null &&
    raceDistanceKm > 0
  ) {
    const racePace = (raceTimeMinutes * 60) / raceDistanceKm; // s/km at the race
    const at = (d: number) =>
      racePace * Math.pow(d / raceDistanceKm, RIEGEL_EXP - 1);
    const threshold = at(ZONE_ANCHOR_KM.threshold);
    return {
      easySecPerKm: Math.round(threshold + EASY_OVER_THRESHOLD_S),
      thresholdSecPerKm: Math.round(threshold),
      vo2SecPerKm: Math.round(at(ZONE_ANCHOR_KM.vo2)),
      marathonSecPerKm: Math.round(at(42.195)),
      confidence: "high",
    };
  }

  if (zone2SecPerKm != null && zone2SecPerKm > 0) {
    return {
      easySecPerKm: Math.round(zone2SecPerKm),
      thresholdSecPerKm: Math.round(zone2SecPerKm + Z2_OFFSETS.threshold),
      vo2SecPerKm: Math.round(zone2SecPerKm + Z2_OFFSETS.vo2),
      marathonSecPerKm: Math.round(zone2SecPerKm + Z2_OFFSETS.marathon),
      confidence: "low",
    };
  }

  return null; // no seed → effort-based prescriptions only
}

export function formatPaceSecPerKm(secPerKm: number): string {
  const m = Math.floor(secPerKm / 60);
  const s = Math.round(secPerKm % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}
