import { createHash } from "node:crypto";

import {
  freezeReportedMetrics,
  getOnboardingInputsByUserId,
  getTrainingConfigurationByUserId,
  getUserTimezone,
  isPlannableConfiguration,
  type TrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig, resolveVectorStore } from "@/lib/openai/config";
import { todayInTimeZone } from "@/lib/time";
import {
  effectiveDistanceKm,
  raceAmbition,
  selectVolumeBackbone,
  type VolumeBackbone,
} from "@/lib/training-plans/book-backbone";
import {
  availabilityAuditJson,
  capBackboneForAvailability,
  evaluateAvailabilityFeasibility,
} from "@/lib/training-plans/availability-feasibility";
import {
  buildAthleteHistorySummary,
  getRecentLongRunKm,
} from "@/lib/training-plans/history-summary";
import {
  resolveGoalElevationGainForTraining,
  type GoalElevationSource,
} from "@/lib/training-plans/elevation";
import {
  isVertGoal,
  methodologyFromTraining,
} from "@/lib/training-plans/methodology";
import { capLongRunDurationMin } from "@/lib/training-plans/load-limits";
import { applyPhaseStrategy } from "@/lib/training-plans/phase-backbone";
import { stripTerrainLanguage } from "@/lib/training-plans/sanitize";
import {
  getEffectiveWeeklyDurationMin,
  getEffectiveWeeklyVolumeKm,
  getEffectiveZone2PaceSPerKm,
} from "@/lib/training-plans/reconcile";
import { buildPlanVolumeSanityAudit } from "@/lib/training-plans/volume-sanity";
import { assessTrainingReadiness } from "@/lib/training-plans/readiness";
import {
  appendPlanWeeks,
  getOrCreatePlanId,
  getPlanWeeks,
  replacePlanWeeks,
  setPlanMacro,
  type PlanWeekInput,
} from "@/lib/training-plans/macro-store";
import { hasRoomForKeyEndurance } from "@/lib/training-plans/week-policy";

export const MAX_RACE_WEEKS = 78;
const MACRO_LLM_MAX_WEEKS = 30;
// No-race "general improvement" plans have no race to count back from, so they
// run a fixed horizon of repeating build/recovery cycles; regeneration renews it.
const GENERAL_PLAN_WEEKS = 16;
// When a general plan nears its end we append another block (a fresh cycle set)
// AFTER the current last week so the athlete never runs out of structure.
const GENERAL_EXTEND_WEEKS = 12;

const WEEK_PHASES = ["base", "build", "peak", "taper", "recovery"] as const;

const MACRO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    weeks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          week_number: { type: "integer" },
          phase: { type: "string", enum: [...WEEK_PHASES] },
          target_km: { type: "number" },
          long_run_km: { type: "number" },
          target_elevation_gain_m: { type: ["number", "null"] },
          focus: { type: "string" },
          coach_note: { type: "string" },
        },
        required: [
          "week_number",
          "phase",
          "target_km",
          "long_run_km",
          "target_elevation_gain_m",
          "focus",
          "coach_note",
        ],
      },
    },
  },
  required: ["weeks"],
};

type RawWeek = {
  phase: string;
  target_km: number;
  long_run_km: number;
  target_elevation_gain_m: number | null;
  focus: string;
  coach_note: string;
};

function hashUserId(userId: string) {
  return createHash("sha256").update(userId).digest("hex");
}

// --- Deterministic vertical ramp -------------------------------------------
// The macro LLM treats weekly climbing as optional, so a steep race could come
// back with no vertical at all. We instead COMPUTE the weekly ascent so a
// hilly/trail goal always trains its climbing, grounded on Jason Koop's
// "Training Essentials for Ultrarunning":
//   • Match the race's average elevation change per distance in a week's
//     training (Ch. 5) — a RATE (gain per km) applied to that week's volume,
//     not a flat total. So weeklyGain = weeklyKm × raceGainPerKm × specificity.
//   • Make the most specific work last (Ch. 8 / Appendix): the climb-rate is
//     general early and ramps to fully race-specific ~3 weeks out, then HOLDS
//     through the taper ("maintain specificity; reduce volume", Ch. 9) — the
//     taper's lower weekly volume then carries the weekly ascent down on its
//     own.
//   • Singapore is "vertically deprived" (Ch. 5): we still prescribe the real
//     target; the prose keeps the hill-reps/stairs/treadmill guidance for HOW.
// Constants isolated for calibration against the book. (The "is this a hilly
// goal?" threshold lives with isVertGoal in methodology.ts — the single source of
// truth shared by the ramp, the window detailer, and the sanitizer.)
const VERT = {
  baseSpecificity: 0.5, // earliest week sits at half the race's climb-rate
  specificWeeksOut: 3, // race-specific climb-rate reached ~3 weeks out, then held
  peakWeeklyCapMult: 2, // sanity: a week never exceeds ~2× the race's total climb
};

// These compute the ramp's MAGNITUDE (gain × distance). They must stay in
// lockstep with methodology.ts's goalElevationMetres/effectiveDistanceKm, which
// back isVertGoal — the predicate that gates whether this ramp even runs. Same
// unit/fallback rules in both, so classification can't diverge from execution.
function raceVertMetres(t: TrainingConfiguration): number | null {
  const resolved = resolveGoalElevationGainForTraining(t);
  return resolved.valueM > 0 ? resolved.valueM : null;
}

/**
 * Overwrite each week's target_elevation_gain_m with the deterministic ramp for
 * hilly/trail goals. BIDIRECTIONAL, like applyVolumeRamp: a flat-road goal is
 * forced to null climbing on EVERY week — the macro LLM's value is never trusted,
 * so a leaked elevation can't survive to storage (and can't re-feed the window
 * detailer via macroContext). The LLM still authors phase/focus/coach_note; only
 * the climbing number is made reliable.
 */
export function applyVertRamp(
  weeks: PlanWeekInput[],
  t: TrainingConfiguration,
): PlanWeekInput[] {
  if (!isVertGoal(t)) {
    return weeks.map((w) => ({ ...w, targetElevationGainM: null }));
  }
  const raceVertM = raceVertMetres(t);
  const distKm = effectiveDistanceKm(t);
  if (raceVertM == null || distKm == null) {
    return weeks.map((w) => ({ ...w, targetElevationGainM: null }));
  }
  const raceGainPerKm = raceVertM / distKm;
  const cap = raceVertM * VERT.peakWeeklyCapMult;
  const n = weeks.length;
  const specStart = Math.max(1, n - VERT.specificWeeksOut); // week# at full specificity

  return weeks.map((w, idx) => {
    const wk = idx + 1;
    const specificity =
      wk >= specStart
        ? 1
        : VERT.baseSpecificity +
          (1 - VERT.baseSpecificity) * ((wk - 1) / Math.max(1, specStart - 1));
    // Weekly volume basis: prefer the week's target km; fall back to ~3× the
    // long run when the LLM left target km null.
    const weeklyKm =
      w.targetKm != null && w.targetKm > 0
        ? w.targetKm
        : w.longRunKm != null && w.longRunKm > 0
          ? w.longRunKm * 3
          : null;
    if (weeklyKm == null) return w;
    const gain = Math.min(cap, weeklyKm * raceGainPerKm * specificity);
    return { ...w, targetElevationGainM: Math.round(gain) };
  });
}

// --- Deterministic weekly-volume ramp --------------------------------------
// The LLM authors phase/focus/coach_note, but the numeric backbone comes from
// the selected book envelope in book-backbone.ts. Pfitzinger schedules provide
// the weekly-volume rails for road 5K-half and marathon goals; Koop ultra goals
// use his time/terrain "minimum maximum" concept as a floor, then shape higher
// peak targets from the runner's current time/km base when that base is already
// beyond the minimum. Current fitness gates the selected tier before ambition
// can move a runner upward.
// The nominal taper length (weeks) an A-race build ends with. Exported so the
// multi-race coaching contract (racePrep / isInTaper) can't silently diverge
// from the engine. The actual per-plan taper is clamped to Math.min(this, n-3)
// for very short plans, so contract taper-window membership is an approximation.
export const TAPER_WEEKS = 3;

const VOL = {
  pbPeakBlockBonus: 1,
  maxRampRate: 0.1, // ≤10%/week build (safe progression)
  syntheticDownEvery: 4, // fallback down-week cadence if the LLM labelled none
  minLongRunKm: 8,
};

/**
 * Compute the deterministic weekly volume + long-run backbone and overwrite
 * the LLM's target_km / long_run_km. Applied whenever the target distance is
 * known — a race distance, OR the priority distance of a no-race "general
 * improvement" goal. Race goals build → peak → taper to race week; no-race goals
 * build to a sustainable peak then keep cycling (recovery weeks, no final taper)
 * since there's no race to peak for. Must run BEFORE applyVertRamp, which keys
 * its per-week climbing off target_km.
 */
export function applyVolumeRamp(
  weeks: PlanWeekInput[],
  t: TrainingConfiguration,
  currentWeeklyKm: number | null,
  taperWeeks: number = TAPER_WEEKS,
  volumeBackbone?: VolumeBackbone | null,
  currentLongRunKm: number | null = null,
): PlanWeekInput[] {
  const n = weeks.length;
  if (n < 2) return weeks;

  // FLEXIBLE MODE = the off-ramp. Suspend the ramp entirely: hold a flat,
  // sustainable maintenance volume every week (no build / peak / taper). The
  // window detailer then marks the sessions optional + easy so the runner just
  // slots in what they can (≥ the floor). Keeps fitness without the pressure
  // that drives all-or-nothing churn.
  if (t.planMode === "flexible") {
    const hold = Math.round(Math.max(VOL.minLongRunKm * 2, currentWeeklyKm ?? 24));
    const long = Math.max(
      VOL.minLongRunKm,
      Math.round(hold * 0.35),
    );
    return weeks.map((w) => ({ ...w, phase: "base", targetKm: hold, longRunKm: long }));
  }

  const knownCurrentWeeklyKm =
    currentWeeklyKm != null && Number.isFinite(currentWeeklyKm) && currentWeeklyKm > 0
      ? currentWeeklyKm
      : null;
  const knownCurrentLongRunKm =
    currentLongRunKm != null && Number.isFinite(currentLongRunKm) && currentLongRunKm > 0
      ? currentLongRunKm
      : null;

  const backbone =
    volumeBackbone ?? selectVolumeBackbone(t, knownCurrentWeeklyKm, n, taperWeeks);
  if (!backbone) return weeks;
  const hasRace = Boolean(t.raceDate);
  const ambition = raceAmbition(t);

  // Start from the athlete's recent volume when we have it. Missing history uses
  // the lowest safe entry point for the selected book envelope.
  const fallbackStart = Math.min(backbone.startKm, Math.max(24, backbone.prerequisiteKm));
  const peakTarget = backbone.peakKm;
  const start = Math.max(8, Math.min(knownCurrentWeeklyKm ?? fallbackStart, peakTarget));

  // Phase boundaries by week index (1..n).
  // Race: build → peak block → taper to race week.
  // No-race: ramp to peak at the safe rate, then sustain+cycle to the end.
  let taper: number;
  let buildEnd: number;
  if (hasRace) {
    // Distance-specific taper from the methodology (FRR ~2, AM ~3, ultra ~4),
    // clamped so a short plan still leaves room for build/peak.
    taper = Math.max(1, Math.min(backbone.taperWeeks, n - 3));
    let peakBlock = backbone.peakHoldWeeks;
    if (ambition === "personal_best") peakBlock += VOL.pbPeakBlockBonus;
    peakBlock = Math.max(1, Math.min(peakBlock, n - taper - 1));
    buildEnd = Math.max(0, n - taper - peakBlock);
  } else {
    taper = 0;
    // Reach peak via the rate limit (not stretched over the whole plan), then
    // sustain with recovery cycles — but never spend more than ~60% ramping up.
    const natural =
      peakTarget > start
        ? Math.ceil(Math.log(peakTarget / start) / Math.log(1 + VOL.maxRampRate)) + 1
        : 1;
    buildEnd = Math.max(2, Math.min(natural, Math.floor(n * 0.6)));
  }

  // Geometric build from start → peak, capped at the safe ramp rate. Week 1 is
  // the athlete's current full-week base; increases begin from week 2.
  let rate = 1;
  let peakReachable = start;
  const growthSteps = Math.max(0, buildEnd - 1);
  if (growthSteps > 0 && peakTarget > start) {
    const ceiling = start * Math.pow(1 + VOL.maxRampRate, growthSteps);
    peakReachable = Math.min(peakTarget, ceiling);
    rate = Math.pow(peakReachable / start, 1 / growthSteps);
  }

  // Recovery weeks: honour the LLM's "recovery" labels within the build, else a
  // fixed cadence. They dip the build, and (for no-race) the sustain block too —
  // that oscillation IS the repeating build/recover cycle.
  const labelledRecovery = weeks.some(
    (w, i) => i + 1 <= buildEnd && w.phase === "recovery",
  );
  const recoveryWeek = (i: number) =>
    labelledRecovery
      ? weeks[i - 1]?.phase === "recovery"
      : i % VOL.syntheticDownEvery === 0;

  const shareLong = backbone.longRunShare * peakReachable;
  const peakLong =
    backbone.longRunCapKm != null
      ? Math.min(shareLong, backbone.longRunCapKm)
      : shareLong;

  const roundWeekKm = (vol: number, i: number) => {
    const rounded = Math.round(vol);
    if (i === 1 && knownCurrentWeeklyKm != null && knownCurrentWeeklyKm >= 8) {
      return Math.min(rounded, Math.floor(knownCurrentWeeklyKm));
    }
    return rounded;
  };

  const longRunCeiling = (i: number) => {
    if (knownCurrentLongRunKm == null) return null;
    const step = i <= buildEnd ? Math.max(0, i - 1) : Math.max(0, buildEnd - 1);
    return knownCurrentLongRunKm * Math.pow(1 + VOL.maxRampRate, step + 1);
  };

  const minLongRunForReadiness = (ceiling: number | null) =>
    ceiling == null ? VOL.minLongRunKm : Math.min(VOL.minLongRunKm, Math.round(ceiling));

  return weeks.map((w, idx) => {
    const i = idx + 1;
    let vol: number;
    if (taper > 0 && i > n - taper) {
      // Taper: decay from peak to race-week volume.
      const k = i - (n - taper); // 1..taper
      vol = peakReachable * (1 - (1 - backbone.raceWeekMult) * (k / taper));
    } else if (i > buildEnd) {
      // Peak block (race) / sustain block (no-race, with recovery cycles).
      vol =
        !hasRace && recoveryWeek(i)
          ? peakReachable * backbone.downWeekMult
          : peakReachable;
    } else {
      const smooth = start * Math.pow(rate, Math.max(0, i - 1));
      // Never suppress the final build week — it must reach peak.
      vol = i < buildEnd && recoveryWeek(i) ? smooth * backbone.downWeekMult : smooth;
    }
    const ceiling = longRunCeiling(i);
    const longRun = Math.min(
      peakLong,
      ceiling ?? Number.POSITIVE_INFINITY,
      backbone.longRunShare * vol,
    );
    return {
      ...w,
      targetKm: roundWeekKm(vol, i),
      longRunKm: Math.max(minLongRunForReadiness(ceiling), Math.round(longRun)),
    };
  });
}

const TIME = {
  fallbackEasyPaceSPerKm: 390,
  runnableTrailFactor: 1.1,
  technicalTrailFactor: 1.2,
  vertPenaltyMinPer100M: 6,
  longRunVertShare: 2 / 3,
};

function roundTo5(min: number) {
  return Math.max(0, Math.round(min / 5) * 5);
}

function isTimeFirstPlan(
  training: TrainingConfiguration,
  volumeBackbone?: VolumeBackbone | null,
) {
  const methodology = methodologyFromTraining(training);
  return (
    methodology.surfaceMode !== "road" ||
    methodology.bookKey === "koop" ||
    volumeBackbone?.bookKey === "koop"
  );
}

function trailPaceMinPerKm(
  training: TrainingConfiguration,
  zone2PaceSPerKm: number | null,
) {
  const factor =
    training.targetSurface === "technical_trail"
      ? TIME.technicalTrailFactor
      : training.targetSurface === "runnable_trail"
        ? TIME.runnableTrailFactor
        : 1;
  return ((zone2PaceSPerKm ?? TIME.fallbackEasyPaceSPerKm) / 60) * factor;
}

/**
 * Add deterministic macro time targets for trail/ultra display + guardrails.
 * The book km backbone remains in place; these fields make the intended
 * time-first prescription explicit for Koop and trail-blend plans.
 */
export function applyDurationTargets(
  weeks: PlanWeekInput[],
  training: TrainingConfiguration,
  zone2PaceSPerKm: number | null,
  volumeBackbone?: VolumeBackbone | null,
): PlanWeekInput[] {
  if (!isTimeFirstPlan(training, volumeBackbone)) {
    return weeks.map((w) => ({
      ...w,
      targetDurationMin: null,
      longRunDurationMin: null,
    }));
  }

  if (
    volumeBackbone?.bookKey === "koop" &&
    volumeBackbone.peakDurationMin != null &&
    volumeBackbone.peakDurationMin > 0 &&
    volumeBackbone.peakKm > 0
  ) {
    const minPerKm = volumeBackbone.peakDurationMin / volumeBackbone.peakKm;
    return weeks.map((w) => ({
      ...w,
      targetDurationMin:
        w.targetKm != null ? roundTo5(w.targetKm * minPerKm) : null,
      longRunDurationMin:
        w.longRunKm != null
          ? capLongRunDurationMin(roundTo5(w.longRunKm * minPerKm))
          : null,
    }));
  }

  const paceMinPerKm = trailPaceMinPerKm(training, zone2PaceSPerKm);
  return weeks.map((w) => {
    const vert = w.targetElevationGainM ?? 0;
    const longVert = vert * TIME.longRunVertShare;
    return {
      ...w,
      targetDurationMin:
        w.targetKm != null
          ? roundTo5(
              w.targetKm * paceMinPerKm +
                (vert / 100) * TIME.vertPenaltyMinPer100M,
            )
          : null,
      longRunDurationMin:
        w.longRunKm != null
          ? capLongRunDurationMin(
              roundTo5(
                w.longRunKm * paceMinPerKm +
                  (longVert / 100) * TIME.vertPenaltyMinPer100M,
              ),
            )
          : null,
    };
  });
}

function capMacroLongRunDuration(weeks: PlanWeekInput[]): PlanWeekInput[] {
  return weeks.map((w) => ({
    ...w,
    longRunDurationMin: capLongRunDurationMin(w.longRunDurationMin ?? null),
  }));
}

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function mondayOf(date: string) {
  const d = parseUTC(date);
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

export function resolveEffectiveStructuredStart(
  today: string,
  structuredStartDate: string | null | undefined,
): string {
  return structuredStartDate && structuredStartDate > today
    ? structuredStartDate
    : today;
}

export function macroStartDateForStructuredStart(
  structuredStartDate: string,
): string {
  return mondayOf(structuredStartDate);
}

function daySpanInclusive(start: string, end: string) {
  return (
    Math.round(
      (parseUTC(end).getTime() - parseUTC(start).getTime()) / 86_400_000,
    ) + 1
  );
}

function prorateNumber(v: number | null, ratio: number): number | null {
  return v == null ? null : Math.round(v * ratio);
}

export function proratePartialStartWeek(
  weeks: PlanWeekInput[],
  structuredStartDate: string,
): PlanWeekInput[] {
  if (weeks.length === 0) return weeks;
  const first = weeks[0];
  const firstEnd = addDays(first.startDate, 6);
  if (
    structuredStartDate <= first.startDate ||
    structuredStartDate > firstEnd
  ) {
    return weeks;
  }

  const structuredDays = daySpanInclusive(structuredStartDate, firstEnd);
  const ratio = structuredDays / 7;
  const keepLongRunTarget = hasRoomForKeyEndurance(structuredDays);
  return [
    {
      ...first,
      targetKm: prorateNumber(first.targetKm, ratio),
      longRunKm: keepLongRunTarget ? prorateNumber(first.longRunKm, ratio) : null,
      targetDurationMin: prorateNumber(first.targetDurationMin ?? null, ratio),
      longRunDurationMin: keepLongRunTarget
        ? prorateNumber(first.longRunDurationMin ?? null, ratio)
        : null,
      targetElevationGainM: prorateNumber(first.targetElevationGainM, ratio),
    },
    ...weeks.slice(1),
  ];
}

function formatRaceTime(totalMinutes: number | null) {
  if (totalMinutes === null) return "unspecified";
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${h}:${m.toString().padStart(2, "0")}`;
}

function deterministicMacroWeeks(opts: {
  startDate: string;
  totalWeeks: number;
  weekOffset: number;
  hasRace: boolean;
  taperWeeks: number;
}): PlanWeekInput[] {
  const peakWeeks = opts.hasRace ? 4 : 0;
  return Array.from({ length: opts.totalWeeks }, (_, i) => {
    const weekNumber = opts.weekOffset + i + 1;
    const idx = i + 1;
    const inTaper = opts.hasRace && idx > opts.totalWeeks - opts.taperWeeks;
    const inPeak =
      opts.hasRace &&
      !inTaper &&
      idx > opts.totalWeeks - opts.taperWeeks - peakWeeks;
    const isRecovery = !inTaper && !inPeak && idx > 1 && idx % 4 === 0;
    const phase = inTaper
      ? "taper"
      : isRecovery
        ? "recovery"
        : inPeak
          ? "peak"
          : idx <= 4
            ? "base"
            : "build";
    return {
      weekNumber,
      startDate: addDays(opts.startDate, i * 7),
      phase,
      targetKm: null,
      longRunKm: null,
      targetDurationMin: null,
      longRunDurationMin: null,
      targetElevationGainM: null,
      focus: null,
      coachNote: null,
    };
  });
}

export function applyMacroRamps(opts: {
  weeks: PlanWeekInput[];
  training: TrainingConfiguration;
  methodologyTaperWeeks: number;
  currentWeeklyKm: number | null;
  currentLongRunKm: number | null;
  zone2PaceSPerKm: number | null;
  volumeBackbone: VolumeBackbone | null;
}): PlanWeekInput[] {
  const volRamped = applyVolumeRamp(
    opts.weeks,
    opts.training,
    opts.currentWeeklyKm,
    opts.methodologyTaperWeeks,
    opts.volumeBackbone,
    opts.currentLongRunKm,
  );
  const vertRamped = applyVertRamp(volRamped, opts.training);
  const durationRamped = applyDurationTargets(
    vertRamped,
    opts.training,
    opts.zone2PaceSPerKm,
    opts.volumeBackbone,
  );
  const capped = capMacroLongRunDuration(durationRamped);
  if (isVertGoal(opts.training)) return capped;
  return capped.map((w) => ({
    ...w,
    focus: stripTerrainLanguage(w.focus),
    coachNote: stripTerrainLanguage(w.coachNote),
  }));
}

export type MacroResult =
  | { ok: true; planId: string; totalWeeks: number; startDate: string }
  | { ok: false; reason: string };

export function racePlanWeeksFromStart(
  startDate: string,
  raceDate: string,
): { ok: true; totalWeeks: number } | { ok: false; reason: string } {
  const raceMonday = mondayOf(raceDate);
  const span = Math.round(
    (parseUTC(raceMonday).getTime() - parseUTC(startDate).getTime()) /
      (7 * 86_400_000),
  );
  const totalWeeks = span + 1;
  if (totalWeeks < 2) {
    return { ok: false, reason: "Race is too close for a multi-week plan." };
  }
  if (totalWeeks > MAX_RACE_WEEKS) {
    return {
      ok: false,
      reason:
        "Race date is too far away. Ultropic supports race plans up to 78 weeks out.",
    };
  }
  return { ok: true, totalWeeks };
}

/**
 * Ask the LLM for one block of macro weeks (race or general per training.raceDate),
 * then overwrite its numbers with the deterministic volume + vertical ramps. Pure
 * generation — does not store anything. `weekOffset` lets an appended block
 * continue the existing week numbering (0 for a fresh plan). The ramps key off
 * array index, so a continued block is rebuilt as its own build→sustain arc from
 * the athlete's current volume — which is what we want when extending.
 */
async function generateMacroWeeks(opts: {
  userId: string;
  training: TrainingConfiguration;
  startDate: string;
  totalWeeks: number;
  weekOffset: number;
  today: string;
  history: string | null;
  currentWeeklyKm: number | null;
  currentLongRunKm: number | null;
  zone2PaceSPerKm: number | null;
  volumeBackbone: VolumeBackbone | null;
  config: NonNullable<ReturnType<typeof getOpenAIConfig>>;
}): Promise<PlanWeekInput[]> {
  const {
    userId,
    training,
    startDate,
    totalWeeks,
    weekOffset,
    today,
    history,
    currentWeeklyKm,
    currentLongRunKm,
    zone2PaceSPerKm,
    volumeBackbone,
    config,
  } = opts;
  const hasRace = Boolean(training.raceDate);
  const priorityKm = effectiveDistanceKm(training);
  const ambitionLabel = training.raceAmbition?.replaceAll("_", " ") ?? "finish strong";

  // Distance × surface → which book frames this plan and which store(s) retrieval
  // queries. Phase 1: drives store scoping + a framing line only; the
  // deterministic ramps are unchanged (Phase 2 parameterizes them).
  const methodology = methodologyFromTraining(training);
  const storeIds = resolveVectorStore(config, methodology.vectorStoreKeys);
  const backboneLine = volumeBackbone
    ? `Book volume backbone: ${volumeBackbone.label}. Use this as the eventual training envelope; if base-building is required, write focus/coach_note as book-consistent preparation for that envelope. Personal-best ambition may raise the later peak, but the first structured week must respect current fitness. Do not copy a day-by-day schedule verbatim.`
    : "Book volume backbone: unavailable; keep numbers conservative and book-consistent.";
  const methodologyLine = `Methodology: this is a ${methodology.label}. ${methodology.emphasis} ${backboneLine} Coach the focus/coach_note in this style; weekly volume, long run, and taper are computed for you.`;
  // The taper the ramp will ACTUALLY apply (same clamp as applyVolumeRamp), so
  // the prompt can never claim a longer taper than a short plan leaves room for.
  const effectiveTaperWeeks = Math.max(
    1,
    Math.min(volumeBackbone?.taperWeeks ?? methodology.taperWeeks, totalWeeks - 3),
  );

  if (totalWeeks > MACRO_LLM_MAX_WEEKS) {
    return applyMacroRamps({
      weeks: deterministicMacroWeeks({
        startDate,
        totalWeeks,
        weekOffset,
        hasRace,
        taperWeeks: effectiveTaperWeeks,
      }),
      training,
      methodologyTaperWeeks: methodology.taperWeeks,
      currentWeeklyKm,
      currentLongRunKm,
      zone2PaceSPerKm,
      volumeBackbone,
    });
  }

  const openai = createOpenAIClient();

  // Terrain is resolved HERE, in code — the LLM is handed a FACT, never a
  // "if the goal is hilly ..." conditional it must self-apply (the root cause of
  // flat goals leaking hill prescriptions). applyVertRamp recomputes/forces the
  // number regardless, so these lines only govern the authored prose.
  const isVert = isVertGoal(training);
  const resolvedElevation = resolveGoalElevationGainForTraining(training);
  const hasKnownVert = resolvedElevation.valueM > 0 && priorityKm != null;
  const elevationSource: GoalElevationSource = resolvedElevation.source;
  const elevationLabel =
    hasKnownVert
      ? `${resolvedElevation.valueM} m${elevationSource === "surface_default" ? " (estimated from terrain)" : ""}`
      : "unspecified";
  const macroElevationLine = isVert
    ? hasKnownVert
      ? "This is a HILLY/TRAIL goal with a race-gain target. Set each week's target_elevation_gain_m (total ascent in metres) on a progressive build that concentrates the climbing in the long run — the exact figure is recomputed for you, so just provide a sensible ramp."
      : "This is a TRAIL goal with no known race gain. Set target_elevation_gain_m to null; coach race-like terrain by effort/RPE without inventing a weekly climbing target."
    : "This is a FLAT-ROAD goal. Set target_elevation_gain_m to null for EVERY week, and use no hill, climbing, elevation, uphill, or vertical language anywhere in the focus or coach_note.";
  const macroElevationField = isVert
    ? hasKnownVert
      ? "target_elevation_gain_m (metres of ascent)"
      : "target_elevation_gain_m (null — trail gain is unknown)"
    : "target_elevation_gain_m (null — this is a flat goal)";
  // No generic "account for the heat" line — the heat is a constant here, so a
  // daily heat warning is noise, not coaching. Keep only the actionable local
  // note: vertical is genuinely hard to find, so hilly goals need a how-to.
  const macroLocalNote = isVert
    ? hasKnownVert
      ? "Vertical is hard to find locally — build the climbing with hill repeats, stairs, or treadmill incline."
      : "Use trails, grass, stairs, and undulating routes for specificity where useful, but do not assign a weekly climbing target without race gain."
    : null;

  const currentVolumeLine =
    currentWeeklyKm != null
      ? `- Current weekly volume: ~${Math.round(currentWeeklyKm)} km/week.`
      : "- Current weekly volume: unknown (no recent running).";
  const priorityLabel = priorityKm != null ? `${Math.round(priorityKm)} km` : "their priority distance";

  const raceInstructions = [
    "You are Ultropic, an expert endurance running coach building a week-by-week periodized plan that ends on race week.",
    "Use the file_search tool for coaching context, but never mention sources, documents, retrieval, or citations.",
    methodologyLine,
    `Produce EXACTLY ${totalWeeks} weeks, numbered 1..${totalWeeks}, week ${totalWeeks} being race week.`,
    `Periodization: build aerobic base first, then progressive build blocks with periodic recovery weeks, peak a few weeks out, then a ${effectiveTaperWeeks}-week taper into race week — follow the methodology above for the emphasis of each phase. The exact weekly volume, long run, and taper length are computed for you; author phase labels, focus, and coach_note to match.`,
    "The weekly volume backbone (target_km) and long run are set deterministically from the selected book envelope, current fitness, and ambition. Current fitness anchors week 1; ambition affects the later peak/progression only. Author phase labels, focus, and coach_note to match that scale; do not invent a higher mileage tier.",
    macroElevationLine,
    ...(macroLocalNote ? [macroLocalNote] : []),
    `For each week give: phase, target_km (total), long_run_km, ${macroElevationField}, a short focus (the week's key session/emphasis), and a one-sentence coach_note.`,
    "Return JSON matching the schema. No markdown.",
  ];

  const generalInstructions = [
    "You are Ultropic, an expert endurance running coach building a continuous, week-by-week general-fitness plan. The athlete has NO goal race.",
    "Use the file_search tool for coaching context, but never mention sources, documents, retrieval, or citations.",
    methodologyLine,
    `Produce EXACTLY ${totalWeeks} weeks, numbered 1..${totalWeeks}. There is no race week and no final taper.`,
    `Periodization: repeating build + recovery cycles (about 3 weeks building, 1 recovery week), progressively improving fitness toward strong ${priorityLabel} performance. The plan keeps cycling — do NOT taper down at the end.`,
    `On the peak week of each cycle (phase "peak"), set the focus to an OPTIONAL time trial / test of the athlete's ${priorityLabel} target distance at goal effort — a self-checkpoint, not a race. Make clear in the focus/coach_note that it is optional.`,
    "The weekly volume backbone (target_km) and long run are set deterministically from the selected book envelope, current fitness, and ambition, then held with periodic recovery weeks. Current fitness anchors week 1; ambition affects the later peak/progression only. Author your phase labels, focus, and coach_note to match that structure.",
    macroElevationLine,
    ...(macroLocalNote ? [macroLocalNote] : []),
    `For each week give: phase, target_km (total), long_run_km, ${macroElevationField}, a short focus (the week's key session/emphasis), and a one-sentence coach_note.`,
    "Return JSON matching the schema. No markdown.",
  ];

  const raceInput = [
    `Plan start (week 1 Monday): ${startDate}. Today: ${today}.`,
    "Athlete goal race:",
    `- Race date: ${training.raceDate}`,
    `- Distance: ${training.targetDistance ?? "unspecified"} ${training.targetDistanceUnit ?? ""}`,
    `- Elevation gain: ${elevationLabel}`,
    `- Target time: ${formatRaceTime(training.targetRaceTimeMinutes)}`,
    `- Terrain: ${training.targetSurface?.replaceAll("_", " ") ?? "unspecified"}`,
    `- Ambition: ${ambitionLabel}`,
    `- Goals: ${training.goalsDescription ?? "unspecified"}`,
    currentVolumeLine,
    "",
    history ? `Recent training:\n${history}` : "No recent training history available.",
    "",
    `Return exactly ${totalWeeks} weeks.`,
  ];

  const generalInput = [
    `Plan start (week 1 Monday): ${startDate}. Today: ${today}.`,
    "Athlete goal: general fitness improvement (no specific race).",
    `- Specialising in: ${priorityLabel}`,
    `- Ambition for that distance: ${ambitionLabel}`,
    `- Terrain: ${training.targetSurface?.replaceAll("_", " ") ?? "road"}`,
    `- Typical elevation gain over that distance: ${elevationLabel}`,
    `- Goals: ${training.goalsDescription ?? "general improvement"}`,
    currentVolumeLine,
    "",
    history ? `Recent training:\n${history}` : "No recent training history available.",
    "",
    `Return exactly ${totalWeeks} weeks.`,
  ];

  const response = await openai.responses.create({
    model: config.models.macro,
    instructions: (hasRace ? raceInstructions : generalInstructions).join("\n"),
    input: [
      {
        role: "user",
        content: (hasRace ? raceInput : generalInput).join("\n"),
      },
    ],
    tools: storeIds.length
      ? [
          {
            type: "file_search",
            vector_store_ids: storeIds,
            max_num_results: 6,
          },
        ]
      : undefined,
    // Force the book retrieval (when configured) so the periodization is
    // grounded in the right book's methodology, not just the model's priors.
    tool_choice: storeIds.length ? { type: "file_search" } : undefined,
    text: {
      format: {
        type: "json_schema",
        name: "macro_training_plan",
        strict: true,
        schema: MACRO_SCHEMA,
      },
    },
    max_output_tokens: 6000,
    store: true,
    safety_identifier: hashUserId(userId),
  });

  const parsed = JSON.parse(response.output_text) as { weeks: RawWeek[] };
  if (!Array.isArray(parsed.weeks) || parsed.weeks.length !== totalWeeks) {
    throw new Error("OpenAI returned an invalid macro plan.");
  }

  const weeks: PlanWeekInput[] = parsed.weeks.map((w, i) => ({
    weekNumber: weekOffset + i + 1,
    startDate: addDays(startDate, i * 7),
    phase: (WEEK_PHASES as readonly string[]).includes(w.phase) ? w.phase : "base",
    targetKm: Number.isFinite(w.target_km) ? w.target_km : null,
    longRunKm: Number.isFinite(w.long_run_km) ? w.long_run_km : null,
    targetDurationMin: null,
    longRunDurationMin: null,
    targetElevationGainM:
      typeof w.target_elevation_gain_m === "number" &&
      Number.isFinite(w.target_elevation_gain_m)
        ? Math.round(w.target_elevation_gain_m)
        : null,
    focus: typeof w.focus === "string" ? w.focus.trim() : null,
    coachNote: typeof w.coach_note === "string" ? w.coach_note.trim() : null,
  }));

  // applyVertRamp forces the climbing NUMBER to null for a flat goal; also scrub
  // any hill language the LLM authored into the focus / coach_note prose so a
  // flat plan reads flat end to end.
  return applyMacroRamps({
    weeks,
    training,
    methodologyTaperWeeks: methodology.taperWeeks,
    currentWeeklyKm,
    currentLongRunKm,
    zone2PaceSPerKm,
    volumeBackbone,
  });
}

/**
 * Generate and store the full weekly periodization skeleton — for a goal race
 * (build → peak → taper to race week) or a no-race "general improvement" goal
 * (repeating build/recovery cycles toward the chosen priority distance). The
 * volume backbone is built from the reconciled effective weekly volume (survey
 * self-report until real device data is established). Non-destructive: only
 * writes the plan's macro fields + weeks (never touches detailed workouts,
 * completions, or feedback). Returns { ok: false } only when the config isn't
 * plannable (no race goal and no priority distance).
 */
export async function buildMacroPlan(
  userId: string,
  structuredStartDate?: string,
): Promise<MacroResult> {
  const config = getOpenAIConfig();
  if (!config) {
    return { ok: false, reason: "OpenAI is not configured." };
  }

  const training = await getTrainingConfigurationByUserId(userId);
  if (!training || !isPlannableConfiguration(training)) {
    return { ok: false, reason: "No race or training goal set." };
  }
  const hasRace = Boolean(training.raceDate);

  const today = todayInTimeZone(await getUserTimezone(userId));
  const structuredStart = resolveEffectiveStructuredStart(
    today,
    structuredStartDate,
  );
  const startDate = macroStartDateForStructuredStart(structuredStart);

  let totalWeeks: number;
  if (hasRace) {
    const horizon = racePlanWeeksFromStart(startDate, training.raceDate as string);
    if (!horizon.ok) return horizon;
    totalWeeks = horizon.totalWeeks;
  } else {
    totalWeeks = GENERAL_PLAN_WEEKS;
  }

  // Reconcile the volume the ramp builds from: trust the survey's self-report
  // until real device data is established (see reconcile.ts). Zone 2 pace is
  // captured + reconciled now (not yet consumed by the ramp). Both snapshots are
  // frozen after the plan is built, for audit + future reconciliation.
  const inputs = await getOnboardingInputsByUserId(userId);
  const effectivePace = getEffectiveZone2PaceSPerKm({
    value: inputs?.zone2PaceSPerKm ?? null,
    source: inputs?.zone2PaceSource ?? null,
    capturedAt: inputs?.zone2PaceCapturedAt ?? null,
  });
  const [history, effectiveVolume, effectiveDuration, recentLongRunKm] = await Promise.all([
    buildAthleteHistorySummary(userId),
    getEffectiveWeeklyVolumeKm(userId, {
      value: inputs?.weeklyVolumeKm ?? null,
      source: inputs?.weeklyVolumeKmSource ?? null,
      capturedAt: inputs?.weeklyVolumeKmCapturedAt ?? null,
    }),
    getEffectiveWeeklyDurationMin(userId, {
      value: inputs?.weeklyDurationMin ?? null,
      source: inputs?.weeklyDurationSource ?? null,
      capturedAt: inputs?.weeklyDurationCapturedAt ?? null,
    }),
    getRecentLongRunKm(userId),
  ]);
  const currentWeeklyKm = effectiveVolume.value;
  const volumeSanityAudit = buildPlanVolumeSanityAudit({
    inputAudit: inputs?.weeklyVolumeSanityAudit ?? null,
    effectiveWeeklyVolumeKm: effectiveVolume.value,
    effectiveSource: effectiveVolume.source,
  });
  const methodology = methodologyFromTraining(training);
  const selectedBackbone = selectVolumeBackbone(
    training,
    currentWeeklyKm,
    totalWeeks,
    undefined,
    effectiveDuration.value,
  );
  const availability = evaluateAvailabilityFeasibility(training, {
    currentWeeklyKm,
    currentWeeklyDurationMin: effectiveDuration.value,
    totalWeeks,
    volumeBackbone: selectedBackbone,
  });
  const availabilityAudit = availabilityAuditJson(availability);
  const planId = await getOrCreatePlanId(userId);
  if (availability.status === "infeasible") {
    await setPlanMacro(planId, startDate, totalWeeks, methodology.bookKey, {
      methodologyKey: selectedBackbone?.methodologyKey ?? methodology.bookKey,
      bookScheduleKey: selectedBackbone?.scheduleKey ?? null,
      volumeRuleVersion: selectedBackbone?.volumeRuleVersion ?? null,
      availabilityRuleVersion: availability.ruleVersion,
      availabilityStatus: availability.status,
      availabilityAudit,
      volumeSanityAudit: volumeSanityAudit ?? undefined,
    });
    return { ok: false, reason: availability.userMessage };
  }
  const volumeBackbone = capBackboneForAvailability(
    selectedBackbone,
    availability,
  );
  const readiness = assessTrainingReadiness(training);
  // Make the numbers reliable rather than trusting the model: the LLM authors
  // phases/focus/notes; applyVolumeRamp + applyVertRamp overwrite the numbers.
  const fullWeeks = await generateMacroWeeks({
    userId,
    training,
    startDate,
    totalWeeks,
    weekOffset: 0,
    today,
    history,
    currentWeeklyKm,
    currentLongRunKm: recentLongRunKm,
    zone2PaceSPerKm: effectivePace.value,
    volumeBackbone,
    config,
  });
  const phaseApplied = applyPhaseStrategy({
    weeks: fullWeeks,
    training,
    methodology,
    volumeBackbone,
    currentWeeklyKm,
    availabilityStatus: availability.status,
    readiness,
  });
  const ramped = capMacroLongRunDuration(
    proratePartialStartWeek(phaseApplied.weeks, structuredStart),
  );

  await setPlanMacro(
    planId,
    startDate,
    totalWeeks,
    methodology.bookKey,
    {
      methodologyKey: volumeBackbone?.methodologyKey ?? methodology.bookKey,
      bookScheduleKey: volumeBackbone?.scheduleKey ?? null,
      volumeRuleVersion: volumeBackbone?.volumeRuleVersion ?? null,
      availabilityRuleVersion: availability.ruleVersion,
      availabilityStatus: availability.status,
      availabilityAudit,
      volumeSanityAudit: volumeSanityAudit ?? undefined,
      phaseStrategyVersion: phaseApplied.strategy.version,
      phaseStrategySummary: phaseApplied.strategy.summary,
      phaseStrategyAudit: phaseApplied.strategy.audit,
    },
  );
  await replacePlanWeeks(planId, userId, ramped);

  // Freeze the value+source+capture-time the plan was actually built from. For a
  // self-report we keep its original capture time (so staleness is measured from
  // when the user said it); a device-derived value is captured now.
  const now = new Date();
  await freezeReportedMetrics(userId, {
    weeklyVolumeKm: effectiveVolume.value,
    weeklyVolumeKmSource: effectiveVolume.source,
    weeklyVolumeKmCapturedAt:
      effectiveVolume.source === "device"
        ? now
        : (inputs?.weeklyVolumeKmCapturedAt ?? null),
    weeklyDurationMin: effectiveDuration.value,
    weeklyDurationSource: effectiveDuration.source,
    weeklyDurationCapturedAt:
      effectiveDuration.source === "device"
        ? now
        : (inputs?.weeklyDurationCapturedAt ?? null),
    zone2PaceSPerKm: effectivePace.value,
    zone2PaceSource: effectivePace.source,
    zone2PaceCapturedAt:
      effectivePace.source === "device" ? now : (inputs?.zone2PaceCapturedAt ?? null),
  });

  return { ok: true, planId, totalWeeks, startDate };
}

export type ExtendResult =
  | { ok: true; addedWeeks: number; fromWeek: number }
  | { ok: false; reason: string };

/**
 * Append a fresh general-fitness block AFTER the current plan's final week so a
 * no-race athlete never runs out of structure. Non-destructive: existing weeks
 * and all detailed/completed workouts are untouched — the new block starts the
 * Monday after the current last week and continues its numbering. The new block
 * is calibrated to the athlete's CURRENT (reconciled) volume, so it carries the
 * fitness they've built rather than restarting from scratch. Returns ok:false
 * when not applicable (race goal, no plan yet, or not plannable).
 */
export async function extendGeneralPlan(userId: string): Promise<ExtendResult> {
  const config = getOpenAIConfig();
  if (!config) return { ok: false, reason: "OpenAI is not configured." };

  const training = await getTrainingConfigurationByUserId(userId);
  if (!training || !isPlannableConfiguration(training)) {
    return { ok: false, reason: "No training goal set." };
  }
  if (training.raceDate) return { ok: false, reason: "Race plan is not extended." };

  const weeks = await getPlanWeeks(userId);
  if (weeks.length === 0) return { ok: false, reason: "No plan to extend." };
  const last = weeks[weeks.length - 1];
  const nextStart = addDays(last.startDate, 7);
  const weekOffset = last.weekNumber;

  const today = todayInTimeZone(await getUserTimezone(userId));
  const inputs = await getOnboardingInputsByUserId(userId);
  const effectivePace = getEffectiveZone2PaceSPerKm({
    value: inputs?.zone2PaceSPerKm ?? null,
    source: inputs?.zone2PaceSource ?? null,
    capturedAt: inputs?.zone2PaceCapturedAt ?? null,
  });
  const [history, effectiveVolume, recentLongRunKm] = await Promise.all([
    buildAthleteHistorySummary(userId),
    getEffectiveWeeklyVolumeKm(userId, {
      value: inputs?.weeklyVolumeKm ?? null,
      source: inputs?.weeklyVolumeKmSource ?? null,
      capturedAt: inputs?.weeklyVolumeKmCapturedAt ?? null,
    }),
    getRecentLongRunKm(userId),
  ]);

  const generated = await generateMacroWeeks({
    userId,
    training,
    startDate: nextStart,
    totalWeeks: GENERAL_EXTEND_WEEKS,
    weekOffset,
    today,
    history,
    currentWeeklyKm: effectiveVolume.value,
    currentLongRunKm: recentLongRunKm,
    zone2PaceSPerKm: effectivePace.value,
    volumeBackbone: selectVolumeBackbone(
      training,
      effectiveVolume.value,
      GENERAL_EXTEND_WEEKS,
    ),
    config,
  });
  const methodology = methodologyFromTraining(training);
  const phaseApplied = applyPhaseStrategy({
    weeks: generated,
    training,
    methodology,
    volumeBackbone: selectVolumeBackbone(
      training,
      effectiveVolume.value,
      GENERAL_EXTEND_WEEKS,
    ),
    currentWeeklyKm: effectiveVolume.value,
    availabilityStatus: null,
    readiness: assessTrainingReadiness(training),
  });

  const planId = await getOrCreatePlanId(userId);
  await appendPlanWeeks(planId, userId, capMacroLongRunDuration(phaseApplied.weeks));

  return { ok: true, addedWeeks: phaseApplied.weeks.length, fromWeek: weekOffset + 1 };
}
