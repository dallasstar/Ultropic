import {
  closestPointDistM,
  inSingapore,
  routesData,
  type LatLon,
} from "./data";

// "Looks like: MacRitchie" — match a recorded run to a curated route by its
// START point (we don't store full activity GPS). A start within MATCH_M of a
// route's trace is a strong hint, honest as a "likely" label, never asserted
// as fact.

const MATCH_M = 250;

/** Nearest curated route (path or hill) to a run's start point, or null. */
export function matchStartToRoute(start: LatLon): string | null {
  if (!inSingapore(start[0], start[1])) return null;
  let best: { name: string; d: number } | null = null;
  for (const p of routesData.paths) {
    const d = closestPointDistM(start, p.pts);
    if (d <= MATCH_M && (!best || d < best.d)) best = { name: p.name, d };
  }
  for (const h of routesData.hills) {
    const d = closestPointDistM(start, h.pts);
    if (d <= MATCH_M && (!best || d < best.d)) best = { name: h.name, d };
  }
  return best?.name ?? null;
}
