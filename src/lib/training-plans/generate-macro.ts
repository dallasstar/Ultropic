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
import { buildAthleteHistorySummary } from "@/lib/training-plans/history-summary";
import {
  isVertGoal,
  methodologyFromTraining,
} from "@/lib/training-plans/methodology";
import { stripTerrainLanguage } from "@/lib/training-plans/sanitize";
import {
  getEffectiveWeeklyVolumeKm,
  getEffectiveZone2PaceSPerKm,
} from "@/lib/training-plans/reconcile";
import {
  appendPlanWeeks,
  getOrCreatePlanId,
  getPlanWeeks,
  replacePlanWeeks,
  setPlanMacro,
  type PlanWeekInput,
} from "@/lib/training-plans/macro-store";

const MAX_WEEKS = 30;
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
  if (t.targetElevationGain == null) return null;
  const m =
    t.targetElevationUnit === "ft"
      ? t.targetElevationGain * 0.3048
      : t.targetElevationGain;
  return Number.isFinite(m) && m > 0 ? m : null;
}

function raceDistanceKm(t: TrainingConfiguration): number | null {
  if (t.targetDistance == null || t.targetDistance <= 0) return null;
  return t.targetDistanceUnit === "mi" ? t.targetDistance * 1.609344 : t.targetDistance;
}

// The distance the plan is built around: the race distance for a race goal, or
// the chosen priority distance for a no-race "general improvement" goal.
function effectiveDistanceKm(t: TrainingConfiguration): number | null {
  const race = raceDistanceKm(t);
  if (race != null) return race;
  return t.priorityRaceDistanceKm != null && t.priorityRaceDistanceKm > 0
    ? t.priorityRaceDistanceKm
    : null;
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
  if (raceVertM == null || distKm == null) return weeks;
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
// The macro LLM, given only "ramp safely from current volume," anchors to the
// athlete's (often low) current mileage and never climbs to what the race
// actually demands — a 55 km ultra came back peaking at ~30 km/week. So we
// COMPUTE the weekly-volume backbone (and the long run within it), grounded in:
//   • Science of Ultra (Bearden), ep.140 — weekly-volume thresholds by race
//     class: 50K needs ~30 mi/wk (≈48 km) to finish, >50 mi/wk (≈80 km) to
//     perform well, sustained ≥3 weeks; 50M/100K ~40/>60 mi; 100M ~50/>70 mi.
//     The athlete's AMBITION selects which threshold: finish / finish-strong /
//     personal-best. "Do as much as you can tolerate and enjoy" → recovery
//     weeks; "longest day within ~3× the shortest" → cap the long run's share.
//   • Koop, "Training Essentials for Ultrarunning" — progress ~10%/week, peak
//     then taper; the long run can go "up to 75% of race distance/time" but is
//     "nice to have" ("a longest run far less than half race distance, I'll
//     take it") — so the long run is capped by BOTH a race fraction AND its
//     share of the week, never allowed to dominate a modest weekly volume.
// The LLM still authors phase/focus/coach_note; only the numbers are made
// reliable. Constants isolated for calibration.
// The nominal taper length (weeks) an A-race build ends with. Exported so the
// multi-race coaching contract (racePrep / isInTaper) can't silently diverge
// from the engine. The actual per-plan taper is clamped to Math.min(this, n-3)
// for very short plans, so contract taper-window membership is an approximation.
export const TAPER_WEEKS = 3;

const VOL = {
  // [distanceKm, finishKm/wk, performKm/wk]. The ≥50K rows are SoU ep.140
  // (mi→km); the sub-50K rows are general road-endurance norms so a 5K/10K/half
  // priority distance gets sensible volume instead of clamping to the 50K row.
  souAnchors: [
    { km: 5, finish: 25, perform: 45 }, // 5K
    { km: 10, finish: 30, perform: 52 }, // 10K
    { km: 21.1, finish: 38, perform: 62 }, // half
    { km: 42.2, finish: 48, perform: 75 }, // marathon
    { km: 50, finish: 48, perform: 80 }, // 50K: 30 / >50 mi
    { km: 80, finish: 64, perform: 97 }, // 50M: 40 / >60 mi
    { km: 100, finish: 64, perform: 97 }, // 100K: same row as 50M
    { km: 161, finish: 80, perform: 113 }, // 100M: 50 / >70 mi
  ],
  // Weeks held at/near peak by distance class, before the taper (SoU "≥N weeks").
  peakBlockAnchors: [
    { km: 10, wk: 2 },
    { km: 50, wk: 3 },
    { km: 100, wk: 5 },
    { km: 161, wk: 6 },
  ],
  pbBoost: 1.18, // personal-best peaks ~18% above the perform-well threshold
  pbPeakBlockBonus: 1, // ...and holds the peak one extra week
  maxRampRate: 0.1, // ≤10%/week build (safe progression)
  downWeekMult: 0.75, // recovery week ≈ 75% of the smooth ramp
  syntheticDownEvery: 4, // fallback down-week cadence if the LLM labelled none
  taperWeeks: TAPER_WEEKS, // 2–3 week taper ending on race week
  raceWeekMult: 0.4, // race-week volume ≈ 40% of peak
  longRunShareOfWeek: 0.4, // longest run ≤ ~40% of the week (SoU "within ~3×")
  longRunRaceFracCap: 0.75, // Koop ceiling: long run ≤ 75% of race distance (long races)
  minLongRunKm: 8,
};

type RaceAmbition = "finish" | "finish_strong" | "personal_best";

function raceAmbition(t: TrainingConfiguration): RaceAmbition {
  return t.raceAmbition ?? "finish_strong"; // unset → well-prepared default
}

function interpAnchor<T extends { km: number }>(
  anchors: T[],
  km: number,
  pick: (a: T) => number,
): number {
  const clamped = Math.max(anchors[0].km, Math.min(anchors[anchors.length - 1].km, km));
  for (let i = 1; i < anchors.length; i++) {
    if (clamped <= anchors[i].km) {
      const lo = anchors[i - 1];
      const hi = anchors[i];
      const span = hi.km - lo.km;
      const f = span === 0 ? 0 : (clamped - lo.km) / span;
      return pick(lo) + (pick(hi) - pick(lo)) * f;
    }
  }
  return pick(anchors[anchors.length - 1]);
}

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
      Math.round(hold * VOL.longRunShareOfWeek),
    );
    return weeks.map((w) => ({ ...w, phase: "base", targetKm: hold, longRunKm: long }));
  }

  const distKm = effectiveDistanceKm(t);
  if (distKm == null) return weeks;
  const hasRace = Boolean(t.raceDate);

  const ambition = raceAmbition(t);
  const finishKm = interpAnchor(VOL.souAnchors, distKm, (a) => a.finish);
  const performKm = interpAnchor(VOL.souAnchors, distKm, (a) => a.perform);
  const peakByAmbition =
    ambition === "finish"
      ? finishKm
      : ambition === "personal_best"
        ? performKm * VOL.pbBoost
        : performKm;

  // Start from the athlete's recent volume; never prescribe below it, and never
  // start a build above the demand peak.
  const start = Math.max(8, Math.min(currentWeeklyKm ?? peakByAmbition * 0.5, peakByAmbition));
  const peakTarget = Math.max(peakByAmbition, start);

  // Phase boundaries by week index (1..n).
  // Race: build → peak block → taper to race week.
  // No-race: ramp to peak at the safe rate, then sustain+cycle to the end.
  let taper: number;
  let buildEnd: number;
  if (hasRace) {
    // Distance-specific taper from the methodology (FRR ~2, AM ~3, ultra ~4),
    // clamped so a short plan still leaves room for build/peak.
    taper = Math.max(1, Math.min(taperWeeks, n - 3));
    let peakBlock = Math.round(interpAnchor(VOL.peakBlockAnchors, distKm, (a) => a.wk));
    if (ambition === "personal_best") peakBlock += VOL.pbPeakBlockBonus;
    peakBlock = Math.max(1, Math.min(peakBlock, n - taper - 1));
    buildEnd = Math.max(0, n - taper - peakBlock);
  } else {
    taper = 0;
    // Reach peak via the rate limit (not stretched over the whole plan), then
    // sustain with recovery cycles — but never spend more than ~60% ramping up.
    const natural =
      peakTarget > start
        ? Math.ceil(Math.log(peakTarget / start) / Math.log(1 + VOL.maxRampRate))
        : 1;
    buildEnd = Math.max(2, Math.min(natural, Math.floor(n * 0.6)));
  }

  // Geometric build from start → peak, capped at the safe ramp rate.
  let rate = 1;
  let peakReachable = peakTarget;
  if (buildEnd >= 1 && peakTarget > start) {
    const ceiling = start * Math.pow(1 + VOL.maxRampRate, buildEnd);
    peakReachable = Math.min(peakTarget, ceiling);
    rate = Math.pow(peakReachable / start, 1 / buildEnd);
  } else {
    peakReachable = Math.max(start, peakTarget);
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

  // Long run = a share of the week, capped (for long races only) so it never
  // exceeds ~75% of race distance (Koop). For sub-marathon distances that
  // ceiling is irrelevant — you train well beyond race distance — so the weekly
  // share governs and a 10K plan isn't handed 7 km "long" runs.
  const shareLong = VOL.longRunShareOfWeek * peakReachable;
  const peakLong =
    distKm >= 30 ? Math.min(shareLong, VOL.longRunRaceFracCap * distKm) : shareLong;

  return weeks.map((w, idx) => {
    const i = idx + 1;
    let vol: number;
    if (taper > 0 && i > n - taper) {
      // Taper: decay from peak to race-week volume.
      const k = i - (n - taper); // 1..taper
      vol = peakReachable * (1 - (1 - VOL.raceWeekMult) * (k / taper));
    } else if (i > buildEnd) {
      // Peak block (race) / sustain block (no-race, with recovery cycles).
      vol =
        !hasRace && recoveryWeek(i)
          ? peakReachable * VOL.downWeekMult
          : peakReachable;
    } else {
      const smooth = start * Math.pow(rate, i);
      // Never suppress the final build week — it must reach peak.
      vol = i < buildEnd && recoveryWeek(i) ? smooth * VOL.downWeekMult : smooth;
    }
    const longRun = Math.min(peakLong, VOL.longRunShareOfWeek * vol);
    return {
      ...w,
      targetKm: Math.round(vol),
      longRunKm: Math.max(VOL.minLongRunKm, Math.round(longRun)),
    };
  });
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

  const ratio = daySpanInclusive(structuredStartDate, firstEnd) / 7;
  return [
    {
      ...first,
      targetKm: prorateNumber(first.targetKm, ratio),
      longRunKm: prorateNumber(first.longRunKm, ratio),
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

export type MacroResult =
  | { ok: true; planId: string; totalWeeks: number; startDate: string }
  | { ok: false; reason: string };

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
    config,
  } = opts;
  const hasRace = Boolean(training.raceDate);
  const priorityKm = effectiveDistanceKm(training);
  const ambitionLabel = training.raceAmbition?.replaceAll("_", " ") ?? "finish strong";
  const openai = createOpenAIClient();

  // Distance × surface → which book frames this plan and which store(s) retrieval
  // queries. Phase 1: drives store scoping + a framing line only; the
  // deterministic ramps are unchanged (Phase 2 parameterizes them).
  const methodology = methodologyFromTraining(training);
  const storeIds = resolveVectorStore(config, methodology.vectorStoreKeys);
  const methodologyLine = `Methodology: this is a ${methodology.label}. ${methodology.emphasis} Coach the focus/coach_note in this style; do not copy any literal weekly mileage schedule from references — the weekly volume, long run, and taper are computed for you.`;
  // The taper the ramp will ACTUALLY apply (same clamp as applyVolumeRamp), so
  // the prompt can never claim a longer taper than a short plan leaves room for.
  const effectiveTaperWeeks = Math.max(1, Math.min(methodology.taperWeeks, totalWeeks - 3));

  // Terrain is resolved HERE, in code — the LLM is handed a FACT, never a
  // "if the goal is hilly ..." conditional it must self-apply (the root cause of
  // flat goals leaking hill prescriptions). applyVertRamp recomputes/forces the
  // number regardless, so these lines only govern the authored prose.
  const isVert = isVertGoal(training);
  const macroElevationLine = isVert
    ? "This is a HILLY/TRAIL goal. Set each week's target_elevation_gain_m (total ascent in metres) on a progressive build that concentrates the climbing in the long run — the exact figure is recomputed for you, so just provide a sensible ramp."
    : "This is a FLAT-ROAD goal. Set target_elevation_gain_m to null for EVERY week, and use no hill, climbing, elevation, uphill, or vertical language anywhere in the focus or coach_note.";
  const macroElevationField = isVert
    ? "target_elevation_gain_m (metres of ascent)"
    : "target_elevation_gain_m (null — this is a flat goal)";
  // No generic "account for the heat" line — the heat is a constant here, so a
  // daily heat warning is noise, not coaching. Keep only the actionable local
  // note: vertical is genuinely hard to find, so hilly goals need a how-to.
  const macroLocalNote = isVert
    ? "Vertical is hard to find locally — build the climbing with hill repeats, stairs, or treadmill incline."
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
    "The weekly volume backbone (target_km) and long run are set deterministically from the race distance and the athlete's stated ambition, ramping safely (~10%/week) from their current volume and peaking well above the race distance — author your phase labels, focus, and coach_note to match a build of that scale (do not down-scale the plan to the athlete's current low mileage). Still provide target_km/long_run_km values consistent with this build.",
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
    "The weekly volume backbone (target_km) and long run are set deterministically from the priority distance and the athlete's ambition, ramping safely (~10%/week) from their current volume to a sustainable peak, then holding with periodic recovery weeks — author your phase labels, focus, and coach_note to match that structure (do not down-scale to the athlete's current low mileage).",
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
    `- Elevation gain: ${training.targetElevationGain ?? "unspecified"} ${training.targetElevationUnit ?? ""}`,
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
    `- Typical elevation gain over that distance: ${training.targetElevationGain ?? "unspecified"} ${training.targetElevationUnit ?? ""}`,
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
    targetElevationGainM:
      typeof w.target_elevation_gain_m === "number" &&
      Number.isFinite(w.target_elevation_gain_m)
        ? Math.round(w.target_elevation_gain_m)
        : null,
    focus: typeof w.focus === "string" ? w.focus.trim() : null,
    coachNote: typeof w.coach_note === "string" ? w.coach_note.trim() : null,
  }));

  const volRamped = applyVolumeRamp(
    weeks,
    training,
    currentWeeklyKm,
    methodology.taperWeeks,
  );
  // applyVertRamp forces the climbing NUMBER to null for a flat goal; also scrub
  // any hill language the LLM authored into the focus / coach_note prose so a
  // flat plan reads flat end to end.
  const vertRamped = applyVertRamp(volRamped, training);
  if (isVert) return vertRamped;
  return vertRamped.map((w) => ({
    ...w,
    focus: stripTerrainLanguage(w.focus),
    coachNote: stripTerrainLanguage(w.coachNote),
  }));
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
    const raceMonday = mondayOf(training.raceDate as string);
    const span = Math.round(
      (parseUTC(raceMonday).getTime() - parseUTC(startDate).getTime()) /
        (7 * 86_400_000),
    );
    totalWeeks = Math.min(MAX_WEEKS, span + 1);
    if (totalWeeks < 2) {
      return { ok: false, reason: "Race is too close for a multi-week plan." };
    }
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
  const [history, effectiveVolume] = await Promise.all([
    buildAthleteHistorySummary(userId),
    getEffectiveWeeklyVolumeKm(userId, {
      value: inputs?.weeklyVolumeKm ?? null,
      source: inputs?.weeklyVolumeKmSource ?? null,
      capturedAt: inputs?.weeklyVolumeKmCapturedAt ?? null,
    }),
  ]);
  const currentWeeklyKm = effectiveVolume.value;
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
    config,
  });
  const ramped = proratePartialStartWeek(fullWeeks, structuredStart);

  const planId = await getOrCreatePlanId(userId);
  await setPlanMacro(
    planId,
    startDate,
    totalWeeks,
    methodologyFromTraining(training).bookKey,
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
  const [history, effectiveVolume] = await Promise.all([
    buildAthleteHistorySummary(userId),
    getEffectiveWeeklyVolumeKm(userId, {
      value: inputs?.weeklyVolumeKm ?? null,
      source: inputs?.weeklyVolumeKmSource ?? null,
      capturedAt: inputs?.weeklyVolumeKmCapturedAt ?? null,
    }),
  ]);

  const ramped = await generateMacroWeeks({
    userId,
    training,
    startDate: nextStart,
    totalWeeks: GENERAL_EXTEND_WEEKS,
    weekOffset,
    today,
    history,
    currentWeeklyKm: effectiveVolume.value,
    config,
  });

  const planId = await getOrCreatePlanId(userId);
  await appendPlanWeeks(planId, userId, ramped);

  return { ok: true, addedWeeks: ramped.length, fromWeek: weekOffset + 1 };
}
