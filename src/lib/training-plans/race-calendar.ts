import {
  getRacesByUserId,
  getUserTimezone,
  type Race,
} from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
import { TAPER_WEEKS } from "@/lib/training-plans/generate-macro";
import { racePrep, type RacePrepPlan } from "@/lib/training-plans/race-prep";

// ---------------------------------------------------------------------------
// Race-calendar planning contract.
//
// The shape the FUTURE coaching rework reads to make A/B/C-aware plans —
// defined and queryable now, NOT yet wired into buildMacroPlan / injectRaceDay.
// Building it now locks the seam so the coaching sprint is read-and-apply with
// no further data-model work.
// ---------------------------------------------------------------------------

function parseUTC(d: string) {
  return new Date(`${d}T00:00:00.000Z`);
}
function dayNum(d: string) {
  return Math.floor(parseUTC(d).getTime() / 86_400_000);
}
function addDays(d: string, n: number) {
  const x = parseUTC(d);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
function mondayOf(d: string) {
  const x = parseUTC(d);
  return addDays(d, -((x.getUTCDay() + 6) % 7));
}

export type RaceInBlock = {
  race: Race;
  /** Signed day offset from the anchor; negative = before the anchor. */
  daysFromAnchor: number;
  /**
   * PROVISIONAL: within TAPER_WEEKS*7 days before the anchor. The engine's real
   * taper is clamped per-plan (min(TAPER_WEEKS, n-3)), so the coaching sprint
   * recomputes exact taper-window membership against the built macro.
   */
  isInTaper: boolean;
  /** The A/B/C levers (inject type, taper lead, recovery cost). */
  prep: RacePrepPlan;
};

export type CurrentBlock = {
  /** Week-1 Monday — pinned to mondayOf(today) to match buildMacroPlan. */
  startDate: string;
  /** The anchor race's date. */
  endDate: string;
  anchorRaceId: string;
};

export type RaceCalendarPlanning = {
  /** Nearest planned A-race from today, or null (→ general). */
  anchorRace: Race | null;
  currentBlock: CurrentBlock | null;
  /**
   * Every non-anchor race whose date lands inside the block (all statuses, so a
   * recent completed B carries its recovery cost too — the consumer filters).
   */
  racesInBlock: RaceInBlock[];
  /**
   * Any OTHER planned A-race inside the block — the multi-A-in-one-block conflict
   * surfaced as data. Usually empty (the anchor is the nearest A); non-empty only
   * for same-window A's. The MVP engine builds one taper/peak and cannot resolve
   * this — the coaching sprint does.
   */
  conflictingAnchors: Race[];
  /** All planned races from today forward, soonest first. */
  upcomingRaces: Race[];
};

/** Pure: derive the planning view from a race list + the athlete's "today". */
export function computeRaceCalendarPlanning(
  races: Race[],
  today: string,
): RaceCalendarPlanning {
  const upcomingRaces = races
    .filter((r) => r.status === "planned" && r.raceDate >= today)
    .sort((a, b) => a.raceDate.localeCompare(b.raceDate));

  const anchorRace = upcomingRaces.find((r) => r.priority === "A") ?? null;
  if (!anchorRace) {
    return {
      anchorRace: null,
      currentBlock: null,
      racesInBlock: [],
      conflictingAnchors: [],
      upcomingRaces,
    };
  }

  const startDate = mondayOf(today);
  const endDate = anchorRace.raceDate;
  const anchorDay = dayNum(endDate);
  const taperLead = TAPER_WEEKS * 7;

  const inBlock = races.filter(
    (r) =>
      r.raceId !== anchorRace.raceId &&
      r.raceDate >= startDate &&
      r.raceDate <= endDate,
  );

  const racesInBlock: RaceInBlock[] = inBlock.map((r) => {
    const daysFromAnchor = dayNum(r.raceDate) - anchorDay;
    return {
      race: r,
      daysFromAnchor,
      isInTaper: daysFromAnchor < 0 && daysFromAnchor >= -taperLead,
      prep: racePrep(r.priority),
    };
  });

  const conflictingAnchors = inBlock.filter(
    (r) => r.priority === "A" && r.status === "planned",
  );

  return {
    anchorRace,
    currentBlock: { startDate, endDate, anchorRaceId: anchorRace.raceId },
    racesInBlock,
    conflictingAnchors,
    upcomingRaces,
  };
}

/** Fetch the race calendar + the athlete's timezone and build the planning view. */
export async function getRaceCalendarForPlanning(
  userId: string,
): Promise<RaceCalendarPlanning> {
  const [races, tz] = await Promise.all([
    getRacesByUserId(userId),
    getUserTimezone(userId),
  ]);
  return computeRaceCalendarPlanning(races, todayInTimeZone(tz));
}
