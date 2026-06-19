import type { WorkoutSegment } from "@/lib/training-plans/store";
import { NON_RUN_TYPES } from "@/lib/training-plans/workout-types";

import {
  closestPointDistM,
  gainAtDistanceM,
  haversineM,
  inSingapore,
  nearestPcn,
  routesData,
  type CuratedPath,
  type LatLon,
} from "./data";
import {
  maxReachM,
  nearestNodeWithin,
  pcnRoute,
} from "./pcn-graph";

// Route recommendations for a prescribed session. Pure: workout + user origin
// in → 1–3 ranked options out. Selection rules (owner-specified):
// - easy / aerobic / long → curated Running Paths, ranked by proximity (the
//   closest point of the trace, not the start), vert fit (which OUTRANKS
//   surface), and length fit (full laps for loops; profile-based turnarounds
//   for out-and-backs; repeating a path or combining two nearby paths is fine);
// - very hilly prescriptions with no suitable path may fall back to hill loops
//   (less preferred);
// - hill repeats → Hill Repeat Paths whose UPHILL LEG fits the rep duration,
//   capped by the longest continuous climb (BTH Paved Uphill);
// - flat intervals ≥1 min + tempo → public 400 m tracks (point venues), with
//   Rail Corridor / East Coast Park as tempo-suitable path alternates;
// - strides need no venue (they ride along on the easy-run route).

export type RouteSuggestion = {
  kind: "path" | "combo" | "hills" | "track" | "pcn";
  title: string;
  detail: string;
  distanceKm: number | null;
  gainM: number | null;
  surface: string | null;
  proximityKm: number | null;
  start: LatLon | null;
  note?: string;
  /** "Get there" line routed over the park-connector network. */
  approach?: string;
  /** Downsampled trace for the inline shape preview (curated only). */
  preview?: LatLon[];
  /** Curated route id for the GPX download (paths/hills only; PCNs have none). */
  gpxId?: string;
  /** In-app map link (curated → /routes/[id]/map; PCN → /routes/pcn/map?n=). */
  mapHref?: string;
};

export type WorkoutForRoutes = {
  type: string | null;
  description: string;
  plannedDistanceKm: number | null;
  plannedDurationMin: number | null;
  targetElevationGainM: number | null;
  structure: WorkoutSegment[];
  /** Workout date (YYYY-MM-DD) — seeds deterministic variety rotation. */
  date?: string | null;
};

export type RouteUser = {
  lat: number | null;
  lon: number | null;
  /** From training config target_surface; biases trail vs road softly. */
  prefersTrail?: boolean;
};

const EASY_TYPES = new Set(["easy", "recovery", "long"]);
const QUALITY_TYPES = new Set(["intervals", "tempo", "threshold"]);

function segSeconds(s: WorkoutSegment): number {
  if (typeof s.durationSec === "number" && s.durationSec > 0) {
    return Math.round(s.durationSec);
  }
  return Math.round((s.durationMin || 0) * 60);
}

const EASY_SEG = /warm|cool|jog|recover|easy|drill|stretch/i;

function workSegments(structure: WorkoutSegment[]): WorkoutSegment[] {
  return structure.filter((s) => !EASY_SEG.test(`${s.label} ${s.detail}`));
}

function isHillSession(w: WorkoutForRoutes): boolean {
  const text = `${w.description} ${w.structure.map((s) => `${s.label} ${s.detail}`).join(" ")}`;
  return /\bhill|uphill|stairs|incline|climb/i.test(text);
}

// Approximate running duration for the "finish in ~X" instruction.
function fmtDur(min: number): string {
  if (min < 60) return `${Math.round(min / 5) * 5 || min} min`;
  const h = Math.floor(min / 60);
  const m = Math.round((min % 60) / 5) * 5;
  if (m === 0 || m === 60) return `${m === 60 ? h + 1 : h} hr`;
  return `${h} hr ${m} min`;
}

// Prescribed pace in min/km — from the workout's own duration÷distance when
// both exist, else its easy-segment targets, else a conservative default.
// Drives "turn around after ~N min" copy (runners watch time, not distance).
function paceMinPerKm(w: WorkoutForRoutes): number {
  if (
    w.plannedDurationMin != null &&
    w.plannedDistanceKm != null &&
    w.plannedDistanceKm > 0
  ) {
    return w.plannedDurationMin / w.plannedDistanceKm;
  }
  const easy = w.structure.filter(
    (s) => EASY_SEG.test(`${s.label} ${s.detail}`) && s.targetPaceMaxSPerKm,
  );
  if (easy.length > 0) {
    return (
      easy.reduce((sum, s) => sum + (s.targetPaceMaxSPerKm ?? 390), 0) /
      easy.length /
      60
    );
  }
  return 6.5;
}

function proximityOf(user: LatLon | null, pts: LatLon[]): number | null {
  if (!user) return null;
  return closestPointDistM(user, pts) / 1000;
}

/**
 * "Get there" line: route from the user's origin to the destination over the
 * park-connector network. Null at the doorstep, off the network, when no path
 * exists (the network has islands), or when the PCN detour is absurd versus
 * the straight line — callers then keep the plain proximity label.
 */
function approachFor(user: LatLon | null, dest: LatLon): string | null {
  if (!user) return null;
  const straight = haversineM(user, dest);
  if (straight < 250) return null;
  const r = pcnRoute(user, dest);
  if (!r || r.parks.length === 0) return null;
  if (straight > 800 && r.distM > straight * 2.2) return null;
  const via = r.parks.slice(0, 2).join(" → ");
  return `Get there: ~${(r.distM / 1000).toFixed(1)} km via the ${via}`;
}

/** Warm-up-aware variant: frames the approach as the session's warm-up when
 * it fits inside the prescribed warm-up duration. */
function approachWithWarmup(
  user: LatLon | null,
  dest: LatLon,
  structure: WorkoutSegment[],
): string | null {
  const plain = approachFor(user, dest);
  if (!plain) return null;
  const warm = structure.find((s) => /warm/i.test(s.label));
  if (!warm) return plain;
  const warmMin = Math.round(segSeconds(warm) / 60);
  const km = Number.parseFloat(plain.match(/~([\d.]+) km/)?.[1] ?? "");
  // Comfortable warm-up coverage at an easy ~6:30/km.
  if (Number.isFinite(km) && warmMin > 0 && km <= (warmMin / 6.5) * 1.25) {
    return plain.replace("Get there:", `Warm up ${warmMin} min there:`);
  }
  return plain;
}

function downsample(pts: LatLon[], maxN: number): LatLon[] {
  if (pts.length <= maxN) return pts;
  const step = (pts.length - 1) / (maxN - 1);
  return Array.from({ length: maxN }, (_, i) => pts[Math.round(i * step)]);
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// ----------------------------------------------------------- easy / long

type PathOption = {
  path: CuratedPath;
  laps: number;
  totalKm: number;
  gainM: number;
  turnaroundKm: number | null; // partial out-and-back
  proximityKm: number | null;
  score: number;
};

function bestTraversal(
  path: CuratedPath,
  targetM: number,
): { laps: number; totalM: number; gainM: number; turnaroundKm: number | null } {
  // Loops must be completed in full; out-and-backs may also turn around early.
  let best = { laps: 1, totalM: path.distanceM, gainM: path.gainM, turnaroundKm: null as number | null };
  let bestErr = Math.abs(path.distanceM - targetM);
  for (let k = 1; k <= 6; k++) {
    const total = k * path.distanceM;
    const err = Math.abs(total - targetM);
    if (err < bestErr) {
      bestErr = err;
      best = { laps: k, totalM: total, gainM: k * path.gainM, turnaroundKm: null };
    }
  }
  if (path.kind === "out_and_back" && targetM < path.distanceM * 0.92) {
    const gain = gainAtDistanceM(path, targetM);
    const err = 0; // exact-distance turnaround
    if (err < bestErr) {
      best = {
        laps: 1,
        totalM: targetM,
        gainM: gain,
        turnaroundKm: targetM / 2000,
      };
    }
  }
  return best;
}

function scorePathOption(
  opt: { totalM: number; gainM: number },
  path: CuratedPath,
  targetM: number,
  targetGainM: number | null,
  proximityKm: number | null,
  prefersTrail: boolean,
  easyish: boolean,
): number {
  // Each component in [0,1], higher better.
  const lengthScore = Math.max(0, 1 - Math.abs(opt.totalM - targetM) / targetM);
  let vertScore: number;
  if (targetGainM != null && targetGainM > 0) {
    vertScore = Math.max(0, 1 - Math.abs(opt.gainM - targetGainM) / Math.max(targetGainM, 100));
  } else if (prefersTrail) {
    // Trail goals without a daily climb target should still prefer rolling,
    // trail-like terrain over flat road corridors.
    const gainPerKm = opt.gainM / (opt.totalM / 1000);
    vertScore = Math.max(0.35, Math.min(1, gainPerKm / 25));
  } else {
    // No prescribed vert: easy days mildly prefer flatter ground.
    const gainPerKm = opt.gainM / (opt.totalM / 1000);
    vertScore = easyish ? Math.max(0, 1 - Math.max(0, gainPerKm - 12) / 30) : 0.7;
  }
  const proxScore =
    proximityKm === null ? 0.5 : Math.max(0, 1 - proximityKm / 6);
  const surfaceScore = prefersTrail
    ? path.surface === "trail" ? 1 : path.surface === "mixed" ? 0.85 : 0.45
    : path.surface === "road" ? 1 : path.surface === "mixed" ? 0.95 : 0.75;

  // Vert outranks surface (owner rule); proximity and length carry the rest.
  const hasTrailFallback = prefersTrail && (targetGainM == null || targetGainM <= 0);
  const hasPrescribedGain = targetGainM != null && targetGainM > 0;
  const wV = hasPrescribedGain ? 0.35 : hasTrailFallback ? 0.28 : 0.15;
  const wP = hasPrescribedGain ? 0.3 : hasTrailFallback ? 0.32 : 0.42;
  const wL = hasPrescribedGain ? 0.25 : hasTrailFallback ? 0.25 : 0.33;
  const wS = hasTrailFallback ? 0.15 : 0.1;
  return wV * vertScore + wP * proxScore + wL * lengthScore + wS * surfaceScore;
}

function describePathOption(
  o: PathOption,
  user: LatLon | null,
  w: WorkoutForRoutes,
): RouteSuggestion {
  const p = o.path;
  // Plain-language instruction only — no distance/surface/gain math. Rep counts
  // carry "~" because they're a guide, not a target (a bad day = fewer reps,
  // and that's fine). A single full traversal needs no comment (run as-is).
  let instruction = "";
  if (o.turnaroundKm != null) {
    // Time-based turnaround: robust to pace (a slow day just covers less
    // ground in the same time). Half the running time out, then back.
    const totalMin = Math.max(2, Math.round(o.totalKm * paceMinPerKm(w)));
    const turnMin = Math.max(1, Math.round(totalMin / 2));
    instruction = `Run ~${turnMin} min, then turn around. Finish in ~${fmtDur(totalMin)}.`;
  } else if (o.laps > 1) {
    instruction =
      p.kind === "loop"
        ? `Complete the loop ~${o.laps}×.`
        : `Run out and back ~${o.laps}×.`;
  }
  // When the trace passes the athlete's doorstep but the marked start is
  // further away, the approach is optional — don't contradict "right by you".
  let approach = approachFor(user, p.start) ?? undefined;
  if (approach && o.proximityKm != null && o.proximityKm < 0.25) {
    approach = approach.replace("Get there:", "Prefer the marked start?");
  }
  return {
    kind: "path",
    title: p.name,
    detail: instruction,
    distanceKm: o.totalKm,
    gainM: o.gainM,
    surface: p.surface,
    proximityKm: o.proximityKm,
    start: p.start,
    note: p.notes,
    approach,
    preview: downsample(p.pts, 60),
    gpxId: p.id,
    mapHref: `/routes/${p.id}/map`,
  };
}

function recommendPaths(
  w: WorkoutForRoutes,
  user: LatLon | null,
  prefersTrail: boolean,
): RouteSuggestion[] {
  // Target distance: prescribed km, else duration at a conservative easy pace.
  const targetM =
    w.plannedDistanceKm != null && w.plannedDistanceKm > 0
      ? w.plannedDistanceKm * 1000
      : w.plannedDurationMin != null
        ? (w.plannedDurationMin / 6.5) * 1000
        : 8000;
  const targetGain = w.targetElevationGainM;
  const easyish = w.type === "easy" || w.type === "recovery";

  const options: PathOption[] = routesData.paths.map((path) => {
    const t = bestTraversal(path, targetM);
    const proximityKm = proximityOf(user, path.pts);
    return {
      path,
      laps: t.laps,
      totalKm: t.totalM / 1000,
      gainM: t.gainM,
      turnaroundKm: t.turnaroundKm,
      proximityKm,
      score: scorePathOption(
        { totalM: t.totalM, gainM: t.gainM },
        path,
        targetM,
        targetGain,
        proximityKm,
        prefersTrail,
        easyish,
      ),
    };
  });
  options.sort((a, b) => b.score - a.score);

  // Variety: easy days rotate the lead among near-tied options (seeded by the
  // workout date, so it's stable per day and SSR-safe). Long runs stay put —
  // familiarity is a feature on a 30 km day.
  if (easyish && w.date) {
    const band = options.filter((o) => o.score >= options[0].score - 0.05).slice(0, 3);
    if (band.length > 1) {
      const lead = band[hashStr(w.date) % band.length];
      const rest = options.filter((o) => o !== lead);
      options.splice(0, options.length, lead, ...rest);
    }
  }

  const picks = options.slice(0, 3).map((o) => describePathOption(o, user, w));

  // Combo: when even the best single option misses the distance badly, try
  // chaining two routes whose traces come within ~400 m of each other.
  const bestLenErr =
    options.length > 0
      ? Math.abs(options[0].totalKm * 1000 - targetM) / targetM
      : 1;
  if (bestLenErr > 0.25) {
    const near = [...options]
      .sort((a, b) => (a.proximityKm ?? 9) - (b.proximityKm ?? 9))
      .slice(0, 8);
    let combo: RouteSuggestion | null = null;
    let comboScore = -1;
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length; j++) {
        const a = near[i].path;
        const b = near[j].path;
        const gapM = Math.min(
          closestPointDistM(a.start, b.pts),
          closestPointDistM(b.start, a.pts),
        );
        if (gapM > 400) continue;
        const totalM = a.distanceM + b.distanceM;
        const gainM = a.gainM + b.gainM;
        const lengthScore = Math.max(0, 1 - Math.abs(totalM - targetM) / targetM);
        if (lengthScore <= bestLenErr || lengthScore < 0.7) continue;
        const proximityKm = user
          ? Math.min(near[i].proximityKm ?? 99, near[j].proximityKm ?? 99)
          : null;
        const score = lengthScore + (proximityKm != null ? Math.max(0, 1 - proximityKm / 6) : 0.5);
        if (score > comboScore) {
          comboScore = score;
          combo = {
            kind: "combo",
            title: `${a.name} + ${b.name}`,
            detail: "Run the two back to back.",
            distanceKm: totalM / 1000,
            gainM,
            surface: a.surface === b.surface ? a.surface : "mixed",
            proximityKm,
            start: a.start,
            note: a.notes ?? b.notes,
            approach: approachFor(user, a.start) ?? undefined,
            preview: downsample(a.pts.concat(b.pts), 60),
            gpxId: a.id,
            mapHref: `/routes/${a.id}/map`,
          };
        }
      }
    }
    if (combo) picks.splice(2, 1, combo);
  }

  // Very hilly prescription nothing satisfies → hill loops as a fallback.
  if (
    targetGain != null &&
    targetGain >= 300 &&
    picks.every((p) => (p.gainM ?? 0) < targetGain * 0.6) &&
    routesData.hills.length > 0
  ) {
    const hills = [...routesData.hills].sort(
      (a, b) =>
        (proximityOf(user, a.pts) ?? 99) - (proximityOf(user, b.pts) ?? 99),
    );
    const h = hills[0];
    const laps = Math.max(2, Math.ceil(targetGain / Math.max(h.gainM, 1)));
    picks.splice(2, 1, {
      kind: "hills",
      title: h.name,
      detail: `Loop this hill ~${laps}× for the climbing.`,
      distanceKm: (laps * h.distanceM) / 1000,
      gainM: laps * h.gainM,
      surface: null,
      proximityKm: proximityOf(user, h.pts),
      start: h.start,
      note: h.notes,
      approach: approachFor(user, h.start) ?? undefined,
      preview: downsample(h.pts, 60),
      gpxId: h.id,
      mapHref: `/routes/${h.id}/map`,
    });
  }

  return picks;
}

// ------------------------------------------------------------ hill repeats

// Climbing slows pace roughly 10–14 s/km per 1% grade; we use 12. Base pace
// comes from the session's own easy segments (warm-up target), else a
// conservative default. v2: derive from the runner's actual GAP history.
function estimateUphillPaceSPerKm(
  structure: WorkoutSegment[],
  gradePct: number,
): number {
  const easySegs = structure.filter(
    (s) => EASY_SEG.test(`${s.label} ${s.detail}`) && s.targetPaceMaxSPerKm,
  );
  const base =
    easySegs.length > 0
      ? easySegs.reduce((sum, s) => sum + (s.targetPaceMaxSPerKm ?? 390), 0) /
        easySegs.length
      : 390; // 6:30/km
  return base + 12 * gradePct;
}

function recommendHills(
  w: WorkoutForRoutes,
  user: LatLon | null,
): RouteSuggestion[] {
  const work = workSegments(w.structure);
  const repS = Math.max(...work.map(segSeconds), 0) || 180;
  const reps = work.length || 1;

  const scored = routesData.hills.map((h) => {
    const paceSPerKm = estimateUphillPaceSPerKm(w.structure, h.uphill.avgGradePct);
    const repLengthM = (repS / paceSPerKm) * 1000;
    const fits = h.uphill.lengthM >= repLengthM * 0.95;
    return { h, repLengthM, fits, proximityKm: proximityOf(user, h.pts) };
  });

  const fitting = scored.filter((s) => s.fits);
  const longest = scored.reduce((a, b) =>
    a.h.uphill.lengthM >= b.h.uphill.lengthM ? a : b,
  );

  if (fitting.length === 0) {
    // Rep is longer than Singapore's longest continuous climb — recommend the
    // longest (BTH Paved Uphill by construction) with an honest cap note.
    const capMin = Math.floor(
      (longest.h.uphill.lengthM / 1000) *
        estimateUphillPaceSPerKm(w.structure, longest.h.uphill.avgGradePct) /
        60,
    );
    return [
      {
        kind: "hills",
        title: longest.h.name,
        detail: "Singapore's longest continuous climb — fit as many reps as you can.",
        distanceKm: longest.h.distanceM / 1000,
        gainM: longest.h.gainM,
        surface: null,
        proximityKm: longest.proximityKm,
        start: longest.h.start,
        note: `Your ${Math.round(repS / 60)}-min reps exceed this climb (~${capMin} min at your pace) — cap reps there or split them.`,
        approach: approachWithWarmup(user, longest.h.start, w.structure) ?? undefined,
        preview: downsample(longest.h.pts, 60),
        gpxId: longest.h.id,
        mapHref: `/routes/${longest.h.id}/map`,
      },
    ];
  }

  // Proximity rules; a hill far oversized for the reps (short power reps on an
  // 8-minute climb) just pays a small distance-equivalent penalty — never
  // enough to send the runner across the island past a perfectly good hill.
  const effective = (s: (typeof fitting)[number]) => {
    const oversize = s.h.uphill.lengthM / Math.max(s.repLengthM, 1);
    return (s.proximityKm ?? 99) + (oversize > 8 ? 2 : 0);
  };
  fitting.sort((a, b) => effective(a) - effective(b));

  return fitting.slice(0, 3).map(({ h, proximityKm }, i) => ({
    kind: "hills" as const,
    title: h.name,
    detail: `Repeat the climb ~${reps}×, jogging down to recover.`,
    distanceKm: h.distanceM / 1000,
    gainM: h.gainM,
    surface: null,
    proximityKm,
    start: h.start,
    note: h.notes,
    // Routing is the costly bit — only narrate the approach for the top pick.
    approach:
      i === 0 ? (approachWithWarmup(user, h.start, w.structure) ?? undefined) : undefined,
    preview: downsample(h.pts, 60),
    gpxId: h.id,
    mapHref: `/routes/${h.id}/map`,
  }));
}

// ------------------------------------------------------- flat intervals

function recommendTracks(
  w: WorkoutForRoutes,
  user: LatLon | null,
): RouteSuggestion[] {
  const tracks = routesData.tracks
    .map((t) => ({
      t,
      proximityKm: user ? haversineM(user, [t.lat, t.lon]) / 1000 : null,
    }))
    .sort((a, b) => (a.proximityKm ?? 99) - (b.proximityKm ?? 99));

  const picks: RouteSuggestion[] = tracks.slice(0, 2).map(({ t, proximityKm }, i) => ({
    kind: "track" as const,
    title: t.name,
    detail: "400 m track — every lap is measured for exact pacing.",
    distanceKm: null,
    gainM: null,
    surface: "track",
    proximityKm,
    start: [t.lat, t.lon] as LatLon,
    approach:
      i === 0
        ? (approachWithWarmup(user, [t.lat, t.lon], w.structure) ?? undefined)
        : undefined,
  }));

  // Tempo-friendly flat paths (Rail Corridor / East Coast Park) as the third
  // option — especially right for continuous tempo efforts.
  const work = workSegments(w.structure);
  const longestRepS = Math.max(...work.map(segSeconds), 0);
  const tempoish =
    w.type === "tempo" || w.type === "threshold" || longestRepS >= 480;
  const alternates = routesData.paths
    .filter((p) => p.tempoSuitable)
    .map((p) => ({ p, proximityKm: proximityOf(user, p.pts) }))
    .sort((a, b) => (a.proximityKm ?? 99) - (b.proximityKm ?? 99));
  if (alternates.length > 0) {
    const { p, proximityKm } = alternates[0];
    const alt: RouteSuggestion = {
      kind: "path",
      title: p.name,
      detail: "Flat and uninterrupted — good for sustained efforts.",
      distanceKm: p.distanceM / 1000,
      gainM: p.gainM,
      surface: p.surface,
      proximityKm,
      start: p.start,
      preview: downsample(p.pts, 60),
      gpxId: p.id,
    };
    if (tempoish) {
      picks.splice(1, 0, alt);
      picks.length = Math.min(picks.length, 3);
    } else {
      picks.push(alt);
    }
  }
  return picks.slice(0, 3);
}

// ------------------------------------------------------------------ entry

export function recommendRoutes(
  w: WorkoutForRoutes,
  user: RouteUser,
): RouteSuggestion[] {
  const type = (w.type ?? "").toLowerCase();
  // Non-run sessions get no route suggestions (you don't pick a 10k loop for a
  // foam-roll). Shared set keeps this in lockstep with the rest of the engine.
  if (!type || NON_RUN_TYPES.has(type)) {
    return [];
  }
  // The library is Singapore-only: a user with a known location far away gets
  // nothing rather than absurd suggestions. No location → rank without
  // proximity (the curation is island-wide anyway).
  const origin: LatLon | null =
    user.lat != null && user.lon != null ? [user.lat, user.lon] : null;
  if (origin && !inSingapore(origin[0], origin[1])) {
    return [];
  }

  if (QUALITY_TYPES.has(type)) {
    if (isHillSession(w)) {
      return recommendHills(w, origin);
    }
    const work = workSegments(w.structure);
    const longestRepS = Math.max(...work.map(segSeconds), 0);
    // Strides-only quality (<60s reps) needs no venue — route it like an easy
    // run; reps of 1 min+ go to a measured venue.
    if (longestRepS >= 60) {
      return recommendTracks(w, origin);
    }
  }

  if (EASY_TYPES.has(type) || QUALITY_TYPES.has(type)) {
    const prefersTrail = user.prefersTrail ?? false;
    const picks = recommendPaths(w, origin, prefersTrail);
    // A nearby park connector is eligible for flat, road-acceptable easy/long
    // runs — but ranked BELOW curated routes (a proximity penalty), so it only
    // surfaces when no curated route is comparably close.
    if (EASY_TYPES.has(type)) {
      return mergePcn(picks, w, origin, prefersTrail);
    }
    return picks;
  }
  return [];
}

// ------------------------------------------------------- park connectors

const PCN_MAX_ACCESS_M = 1500; // must be near the network to count
const PCN_FLAT_MAX_M = 20; // "flat" prescription (gain unset or minimal)

/**
 * A park-connector out-and-back from the user's nearest access point, when the
 * run is flat and road-acceptable. PCNs are an undifferentiated paved network,
 * so: no GPX (just a map of the network around them), the name is the nearest
 * connector segment, and it's a time-based out-and-back (pick a direction at
 * forks, turn at half-time). Assumed flat — PCNs are designed level and we
 * don't DEM-sample them. Null unless eligible.
 */
function recommendPcn(
  w: WorkoutForRoutes,
  origin: LatLon | null,
): RouteSuggestion | null {
  if (!origin) return null;
  if (w.targetElevationGainM != null && w.targetElevationGainM > PCN_FLAT_MAX_M) {
    return null;
  }
  const node = nearestNodeWithin(origin, PCN_MAX_ACCESS_M);
  if (!node) return null;

  const targetM =
    w.plannedDistanceKm != null && w.plannedDistanceKm > 0
      ? w.plannedDistanceKm * 1000
      : w.plannedDurationMin != null
        ? (w.plannedDurationMin / paceMinPerKm(w)) * 1000
        : 8000;
  // Need a connected stretch long enough to run out ~half the distance.
  const reach = maxReachM(node.idx, Math.max(targetM, 3000));
  if (reach < (targetM / 2) * 0.9) return null;

  const name = nearestPcn(origin)?.park ?? "Park connector";
  const totalKm = targetM / 1000;
  const totalMin = Math.max(2, Math.round(totalKm * paceMinPerKm(w)));
  const turnMin = Math.max(1, Math.round(totalMin / 2));

  return {
    kind: "pcn",
    title: name,
    detail: `Run out ~${turnMin} min along it, then turn back. About ~${fmtDur(totalMin)} in all.`,
    distanceKm: totalKm,
    gainM: null,
    surface: "park connector",
    proximityKm: node.distM / 1000,
    start: node.coord,
    approach: approachFor(origin, node.coord) ?? undefined,
    mapHref: `/routes/pcn/map?n=${node.idx}`,
  };
}

/**
 * Fold a PCN candidate into the curated picks, ranked below curated by a
 * proximity penalty (larger for trail-goal runners). Any curated route closer
 * than the penalised PCN stays above it; the PCN only displaces clearly-
 * farther curated routes. Capped at 3.
 */
function mergePcn(
  picks: RouteSuggestion[],
  w: WorkoutForRoutes,
  origin: LatLon | null,
  prefersTrail: boolean,
): RouteSuggestion[] {
  const pcn = recommendPcn(w, origin);
  if (!pcn || pcn.proximityKm == null) return picks;
  const penalty = prefersTrail ? 3 : 1.2;
  const adjusted = pcn.proximityKm + penalty;
  const insertAt = picks.findIndex(
    (p) => (p.proximityKm ?? 99) > adjusted,
  );
  const merged = [...picks];
  merged.splice(insertAt === -1 ? merged.length : insertAt, 0, pcn);
  return merged.slice(0, 3);
}
