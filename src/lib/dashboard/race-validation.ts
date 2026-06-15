import type { RaceInput, RacePriority } from "@/lib/dashboard/user-settings";

const PRIORITIES = new Set<RacePriority>(["A", "B", "C"]);
const SURFACES = new Set(["technical_trail", "runnable_trail", "pavement"]);
const AMBITIONS = new Set(["finish", "finish_strong", "personal_best"]);

const DISTANCE_MAX = 1000; // km or mi — a sanity ceiling, not a real limit
const ELEV_MAX = 100_000; // metres or feet — generous; just blocks absurd typos
const TIME_MAX_MIN = 3000; // ~50h covers the longest ultras

export function numOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

/**
 * Validate + normalize a race create/update payload into a RaceInput. Race date
 * and priority are required; everything else is optional and clamped to sane
 * bounds. Units default to km/m when a value is given without one.
 */
export function parseRaceInput(
  body: Record<string, unknown> | null,
):
  | { ok: true; value: RaceInput }
  | { ok: false; error: string } {
  if (!body) return { ok: false, error: "Invalid request." };

  const raceDate =
    typeof body.raceDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.raceDate)
      ? body.raceDate
      : null;
  if (!raceDate) return { ok: false, error: "A valid race date is required." };

  const priority = PRIORITIES.has(body.priority as RacePriority)
    ? (body.priority as RacePriority)
    : null;
  if (!priority) return { ok: false, error: "Pick a priority (A, B, or C)." };

  const distRaw = numOrNull(body.distance);
  const distance = distRaw != null && distRaw > 0 ? Math.min(distRaw, DISTANCE_MAX) : null;
  const distanceUnit =
    distance == null ? null : body.distanceUnit === "mi" ? "mi" : "km";

  const elevRaw = numOrNull(body.elevationGain);
  const elevationGain =
    elevRaw != null && elevRaw >= 0 ? Math.min(Math.round(elevRaw), ELEV_MAX) : null;
  const elevationUnit =
    elevationGain == null ? null : body.elevationUnit === "ft" ? "ft" : "m";

  const targetSurface = SURFACES.has(body.targetSurface as string)
    ? (body.targetSurface as RaceInput["targetSurface"])
    : null;

  const timeRaw = numOrNull(body.targetTimeMinutes);
  const targetTimeMinutes =
    timeRaw != null && timeRaw > 0 ? Math.min(Math.round(timeRaw), TIME_MAX_MIN) : null;

  const ambition = AMBITIONS.has(body.ambition as string)
    ? (body.ambition as RaceInput["ambition"])
    : null;

  const name =
    typeof body.name === "string" && body.name.trim()
      ? body.name.trim().slice(0, 120)
      : null;
  const notes =
    typeof body.notes === "string" && body.notes.trim()
      ? body.notes.trim().slice(0, 1000)
      : null;

  return {
    ok: true,
    value: {
      name,
      raceDate,
      priority,
      distance,
      distanceUnit,
      elevationGain,
      elevationUnit,
      targetSurface,
      targetTimeMinutes,
      ambition,
      notes,
    },
  };
}
