import type { Race, TrainingConfiguration } from "@/lib/dashboard/user-settings";
import type { BookKey } from "@/lib/openai/config";

// ---------------------------------------------------------------------------
// Methodology routing (Phase 1).
//
// Maps a goal's distance × surface to the right training book (Koop ultra/trail,
// Pfitzinger "Advanced Marathoning" road marathon, Pfitzinger/Latter "Faster
// Road Racing" road 5K–half) — so retrieval is scoped to the right store and the
// LLM is framed with the right approach. Phase 1 uses this for STORE SELECTION +
// prompt framing only; the deterministic ramps (volume/vert/taper) are NOT yet
// methodology-parameterized (that's Phase 2), so this carries no phase/taper
// numbers that could contradict the current ramp.
//
// Pure + TOTAL: every (distance, surface) including nulls returns a Methodology;
// it never throws.
// ---------------------------------------------------------------------------

type Surface = "technical_trail" | "runnable_trail" | "pavement" | null;

export type Methodology = {
  /** The primary book this goal is coached from. */
  bookKey: BookKey;
  /** Stores to query (a sub-50K trail BLEND queries the road book AND Koop). */
  vectorStoreKeys: BookKey[];
  /** Short human label, e.g. "road half marathon (Faster Road Racing)". */
  label: string;
  /** One-line session-type framing for the LLM (no phase/taper numbers). */
  emphasis: string;
  surfaceMode: "road" | "trail" | "trail-blend";
  /**
   * How much Koop trail overlay a sub-50K trail goal carries (0..~0.7). 0 for
   * road, 1 for a full Koop ultra. Surfaced for Phase 3's trail sessions; not
   * yet consumed by the ramp.
   */
  trailOverlay: number;
  /**
   * Distance-specific taper length in weeks, consumed by applyVolumeRamp (Phase
   * 2). FRR 5K–half ≈ 2, AM marathon ≈ 3, ultra ≈ 4. Only applied for race goals
   * (general/no-race plans don't taper). Falls back to TAPER_WEEKS in the ramp.
   */
  taperWeeks: number;
};

const TRAIL = new Set(["technical_trail", "runnable_trail"]);

function roadBookForDistance(distanceKm: number): {
  bookKey: BookKey;
  label: string;
  emphasis: string;
  taperWeeks: number;
} {
  if (distanceKm <= 6) {
    return {
      bookKey: "pfitzingerFRR",
      label: "5K (Faster Road Racing)",
      emphasis:
        "VO2max-primary: short VO2max intervals + speed, supported by lactate-threshold work and easy aerobic volume.",
      taperWeeks: 2,
    };
  }
  if (distanceKm <= 12) {
    return {
      bookKey: "pfitzingerFRR",
      label: "8K–10K (Faster Road Racing)",
      emphasis:
        "Balanced VO2max + lactate-threshold work, with tune-up races and easy aerobic volume.",
      taperWeeks: 2,
    };
  }
  if (distanceKm <= 18) {
    return {
      bookKey: "pfitzingerFRR",
      label: "15K–10 mile (Faster Road Racing)",
      emphasis:
        "Lactate-threshold-primary tempo work with VO2max support and progressively longer long runs.",
      taperWeeks: 2,
    };
  }
  if (distanceKm < 42) {
    return {
      bookKey: "pfitzingerFRR",
      label: "half marathon (Faster Road Racing)",
      emphasis:
        "Lactate-threshold and endurance co-primary: tempo runs, long runs toward 16+ miles, some VO2max sharpening.",
      taperWeeks: 2,
    };
  }
  if (distanceKm <= 46) {
    return {
      bookKey: "pfitzingerAM",
      label: "marathon (Advanced Marathoning)",
      emphasis:
        "Marathon-pace long runs, lactate-threshold tempo runs, and medium-long runs to build glycogen and fatigue resistance.",
      taperWeeks: 3,
    };
  }
  return {
    bookKey: "koop",
    label: "road ultra (Koop, road-adapted)",
    emphasis:
      "Ultra periodization with road pacing: general-to-specific endurance, big long runs, no vertical or technical work.",
    taperWeeks: 4,
  };
}

function trailOverlayFor(surface: Surface, gainPerKm: number | null): number {
  const base = surface === "technical_trail" ? 0.5 : 0.3; // runnable_trail
  let boost = 0;
  if (gainPerKm != null) {
    if (gainPerKm >= 30) boost = 0.4;
    else if (gainPerKm >= 12) boost = 0.2;
  }
  return Math.min(0.7, base + boost);
}

export function selectMethodology(params: {
  distanceKm: number | null;
  surface: Surface;
  isRace: boolean;
  /** Race elevation gain ÷ distance (m/km), for the trail overlay strength. */
  gainPerKm: number | null;
}): Methodology {
  const { distanceKm, surface, gainPerKm } = params;

  // Totality: no distance at all (early onboarding) → a balanced road default.
  if (distanceKm == null) {
    return {
      bookKey: "pfitzingerFRR",
      vectorStoreKeys: ["pfitzingerFRR"],
      label: "general road fitness (Faster Road Racing)",
      emphasis:
        "Balanced endurance, lactate-threshold, and VO2max work across the week (no specific race).",
      surfaceMode: "road",
      trailOverlay: 0,
      taperWeeks: 2,
    };
  }

  const isTrail = surface != null && TRAIL.has(surface);

  if (isTrail) {
    if (distanceKm >= 50) {
      return {
        bookKey: "koop",
        vectorStoreKeys: ["koop"],
        label: `${Math.round(distanceKm)}km trail ultra (Koop)`,
        emphasis:
          "Koop ultra: race-specific vertical and terrain, big back-to-back long runs, power-hiking, fuelling/gut training, effort-based climbing.",
        surfaceMode: "trail",
        trailOverlay: 1,
        taperWeeks: 4,
      };
    }
    // Sub-50K trail → road engine for the distance + a Koop vert/terrain overlay
    // scaled by surface technicality and the course's gain-per-km. Query both
    // the road book and Koop.
    const road = roadBookForDistance(distanceKm);
    const overlay = trailOverlayFor(surface, gainPerKm);
    return {
      bookKey: road.bookKey,
      vectorStoreKeys:
        road.bookKey === "koop" ? ["koop"] : [road.bookKey, "koop"],
      label: `${Math.round(distanceKm)}km trail (${road.label.split(" (")[0]} + Koop terrain)`,
      emphasis: `${road.emphasis} Overlay race-like terrain on the long runs, race-specific climbing (vertical is set for you), and ${surface === "technical_trail" ? "technical descents, footwork, and effort-based climbing" : "hilly long runs with effort on the bigger climbs"}.`,
      surfaceMode: "trail-blend",
      trailOverlay: overlay,
      taperWeeks: road.taperWeeks,
    };
  }

  // Road / pavement / unspecified surface (treated as road).
  const road = roadBookForDistance(distanceKm);
  return {
    bookKey: road.bookKey,
    vectorStoreKeys: [road.bookKey],
    label: road.label,
    emphasis: road.emphasis,
    surfaceMode: "road",
    trailOverlay: 0,
    taperWeeks: road.taperWeeks,
  };
}

/** The distance the goal is built around: race distance (→km), else priority. */
function effectiveDistanceKm(t: TrainingConfiguration): number | null {
  if (t.targetDistance != null && t.targetDistance > 0) {
    return t.targetDistanceUnit === "mi" ? t.targetDistance * 1.609344 : t.targetDistance;
  }
  return t.priorityRaceDistanceKm != null && t.priorityRaceDistanceKm > 0
    ? t.priorityRaceDistanceKm
    : null;
}

/** ≥ this many metres of climbing per km ⇒ a meaningfully hilly goal. */
export const HILLY_GAIN_PER_KM = 12;

function goalElevationMetres(t: TrainingConfiguration): number | null {
  if (t.targetElevationGain == null || t.targetElevationGain <= 0) return null;
  return t.targetElevationUnit === "ft"
    ? t.targetElevationGain * 0.3048
    : t.targetElevationGain;
}

/**
 * THE single source of truth for "does this goal train vertical?" — shared by the
 * macro vert ramp, the window detailer, the post-LLM sanitizer, and every piece
 * of prompt text that branches on terrain. Terrain is decided HERE, in code, with
 * ONE threshold, so the LLM is never asked to re-classify a goal from prose (the
 * root cause of flat-goal plans leaking hill prescriptions). A goal is a vert goal
 * when its surface is trail, OR its climb rate (gain ÷ effective distance) meets
 * the hilly threshold.
 */
export function isVertGoal(t: TrainingConfiguration | null): boolean {
  if (!t) return false;
  if (t.targetSurface === "technical_trail" || t.targetSurface === "runnable_trail") {
    return true;
  }
  const v = goalElevationMetres(t);
  const d = effectiveDistanceKm(t);
  return v != null && d != null && d > 0 && v / d >= HILLY_GAIN_PER_KM;
}

/** Adapter: derive the methodology from a stored training configuration. */
export function methodologyFromTraining(
  t: TrainingConfiguration | null,
): Methodology {
  if (!t) {
    return selectMethodology({
      distanceKm: null,
      surface: null,
      isRace: false,
      gainPerKm: null,
    });
  }
  const distanceKm = effectiveDistanceKm(t);
  const elevM =
    t.targetElevationGain == null
      ? null
      : t.targetElevationUnit === "ft"
        ? t.targetElevationGain * 0.3048
        : t.targetElevationGain;
  const gainPerKm =
    elevM != null && elevM > 0 && distanceKm != null && distanceKm > 0
      ? elevM / distanceKm
      : null;
  return selectMethodology({
    distanceKm,
    surface: t.targetSurface,
    isRace: Boolean(t.raceDate),
    gainPerKm,
  });
}

/** Adapter: derive the methodology from a single race on the calendar (its own
 * distance/surface/elevation — a B 10K-trail under a 100-mile A is routed on its
 * own terms). */
export function methodologyFromRace(race: Race): Methodology {
  const distanceKm =
    race.distance != null && race.distance > 0
      ? race.distanceUnit === "mi"
        ? race.distance * 1.609344
        : race.distance
      : null;
  const elevM =
    race.elevationGain == null
      ? null
      : race.elevationUnit === "ft"
        ? race.elevationGain * 0.3048
        : race.elevationGain;
  const gainPerKm =
    elevM != null && elevM > 0 && distanceKm != null && distanceKm > 0
      ? elevM / distanceKm
      : null;
  return selectMethodology({
    distanceKm,
    surface: race.targetSurface,
    isRace: true,
    gainPerKm,
  });
}
