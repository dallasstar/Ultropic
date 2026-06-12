import { createHash } from "node:crypto";

import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
  type TrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig } from "@/lib/openai/config";
import { todayInTimeZone } from "@/lib/time";
import {
  buildAthleteHistorySummary,
  getRecentWeeklyVolumeKm,
} from "@/lib/training-plans/history-summary";
import {
  getOrCreatePlanId,
  replacePlanWeeks,
  setPlanMacro,
  type PlanWeekInput,
} from "@/lib/training-plans/macro-store";

const MAX_WEEKS = 30;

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
// Constants isolated for calibration against the book.
const VERT = {
  hillyGainPerKm: 12, // ≥12 m/km of climbing ⇒ a meaningfully hilly course
  baseSpecificity: 0.5, // earliest week sits at half the race's climb-rate
  specificWeeksOut: 3, // race-specific climb-rate reached ~3 weeks out, then held
  peakWeeklyCapMult: 2, // sanity: a week never exceeds ~2× the race's total climb
};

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

function isVertGoal(t: TrainingConfiguration): boolean {
  if (t.targetSurface === "technical_trail" || t.targetSurface === "runnable_trail") {
    return true;
  }
  const v = raceVertMetres(t);
  const d = raceDistanceKm(t);
  return v != null && d != null && d > 0 && v / d >= VERT.hillyGainPerKm;
}

/**
 * Overwrite each week's target_elevation_gain_m with the deterministic ramp for
 * hilly/trail goals (flat-road goals keep the LLM value / null). The LLM still
 * authors phase/focus/coach_note — only the climbing number is made reliable.
 */
function applyVertRamp(
  weeks: PlanWeekInput[],
  t: TrainingConfiguration,
): PlanWeekInput[] {
  if (!isVertGoal(t)) return weeks;
  const raceVertM = raceVertMetres(t);
  const distKm = raceDistanceKm(t);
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
const VOL = {
  // [raceKm, finishKm/wk, performKm/wk] from SoU ep.140 (mi→km).
  souAnchors: [
    { km: 50, finish: 48, perform: 80 }, // 50K: 30 / >50 mi
    { km: 80, finish: 64, perform: 97 }, // 50M: 40 / >60 mi
    { km: 100, finish: 64, perform: 97 }, // 100K: same row as 50M
    { km: 161, finish: 80, perform: 113 }, // 100M: 50 / >70 mi
  ],
  // Weeks held at/near peak by race class, before the taper (SoU "≥N weeks").
  peakBlockAnchors: [
    { km: 50, wk: 3 },
    { km: 100, wk: 5 },
    { km: 161, wk: 6 },
  ],
  pbBoost: 1.18, // personal-best peaks ~18% above the perform-well threshold
  pbPeakBlockBonus: 1, // ...and holds the peak one extra week
  maxRampRate: 0.1, // ≤10%/week build (safe progression)
  downWeekMult: 0.75, // recovery week ≈ 75% of the smooth ramp
  syntheticDownEvery: 4, // fallback down-week cadence if the LLM labelled none
  taperWeeks: 3, // 2–3 week taper ending on race week
  raceWeekMult: 0.4, // race-week volume ≈ 40% of peak
  longRunShareOfWeek: 0.4, // longest run ≤ ~40% of the week (SoU "within ~3×")
  longRunRaceFrac: { finish: 0.55, finish_strong: 0.62, personal_best: 0.68 },
  longRunRaceFracCap: 0.75, // Koop ceiling: up to 75% of race distance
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
 * the LLM's target_km / long_run_km. Always applied when the race distance is
 * known (the LLM is not trusted to scale volume to race demand). Must run
 * BEFORE applyVertRamp, which keys its per-week climbing off target_km.
 */
function applyVolumeRamp(
  weeks: PlanWeekInput[],
  t: TrainingConfiguration,
  currentWeeklyKm: number | null,
): PlanWeekInput[] {
  const raceKm = raceDistanceKm(t);
  const n = weeks.length;
  if (raceKm == null || n < 2) return weeks;

  const ambition = raceAmbition(t);
  const finishKm = interpAnchor(VOL.souAnchors, raceKm, (a) => a.finish);
  const performKm = interpAnchor(VOL.souAnchors, raceKm, (a) => a.perform);
  const peakByAmbition =
    ambition === "finish"
      ? finishKm
      : ambition === "personal_best"
        ? performKm * VOL.pbBoost
        : performKm;

  // Start from the athlete's recent volume; never prescribe below it, and never
  // start a build above the race-demand peak.
  const start = Math.max(8, Math.min(currentWeeklyKm ?? peakByAmbition * 0.5, peakByAmbition));
  const peakTarget = Math.max(peakByAmbition, start);

  // Phase boundaries by week index (1..n). Taper takes the tail; the peak block
  // sits just before it; everything earlier is build.
  const taper = Math.max(1, Math.min(VOL.taperWeeks, n - 3));
  let peakBlock = Math.round(interpAnchor(VOL.peakBlockAnchors, raceKm, (a) => a.wk));
  if (ambition === "personal_best") peakBlock += VOL.pbPeakBlockBonus;
  peakBlock = Math.max(1, Math.min(peakBlock, n - taper - 1));
  const buildEnd = Math.max(0, n - taper - peakBlock);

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

  // Down weeks: honour the LLM's "recovery" labels within the build; fall back
  // to a fixed cadence if it labelled none.
  const labelledRecovery = weeks.some(
    (w, i) => i + 1 <= buildEnd && w.phase === "recovery",
  );
  const isDownWeek = (i: number) =>
    i < buildEnd && // never suppress the final build week (it must reach peak)
    (labelledRecovery
      ? weeks[i - 1]?.phase === "recovery"
      : i % VOL.syntheticDownEvery === 0);

  const fracByAmbition = VOL.longRunRaceFrac[ambition];
  const peakLong = Math.min(
    Math.min(fracByAmbition, VOL.longRunRaceFracCap) * raceKm,
    VOL.longRunShareOfWeek * peakReachable,
  );

  return weeks.map((w, idx) => {
    const i = idx + 1;
    let vol: number;
    if (i > n - taper) {
      // Taper: decay from peak to race-week volume.
      const k = i - (n - taper); // 1..taper
      vol = peakReachable * (1 - (1 - VOL.raceWeekMult) * (k / taper));
    } else if (i > buildEnd) {
      vol = peakReachable; // peak block
    } else {
      const smooth = start * Math.pow(rate, i);
      vol = isDownWeek(i) ? smooth * VOL.downWeekMult : smooth;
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
 * Generate and store the full weekly periodization skeleton for the athlete's
 * goal race. Non-destructive: only writes the plan's macro fields + weeks
 * (never touches detailed workouts, completions, or feedback).
 * Returns { ok: false } when there is no race to periodize toward (the app
 * falls back to a rolling 2-week base block in that case).
 */
export async function buildMacroPlan(userId: string): Promise<MacroResult> {
  const config = getOpenAIConfig();
  if (!config) {
    return { ok: false, reason: "OpenAI is not configured." };
  }

  const training = await getTrainingConfigurationByUserId(userId);
  if (!training?.raceDate) {
    return { ok: false, reason: "No race date set." };
  }

  const today = todayInTimeZone(await getUserTimezone(userId));
  const startDate = mondayOf(today);
  const raceMonday = mondayOf(training.raceDate);
  const span = Math.round(
    (parseUTC(raceMonday).getTime() - parseUTC(startDate).getTime()) /
      (7 * 86_400_000),
  );
  const totalWeeks = Math.min(MAX_WEEKS, span + 1);
  if (totalWeeks < 2) {
    return { ok: false, reason: "Race is too close for a multi-week plan." };
  }

  const [history, currentWeeklyKm] = await Promise.all([
    buildAthleteHistorySummary(userId),
    getRecentWeeklyVolumeKm(userId),
  ]);
  const openai = createOpenAIClient();

  const response = await openai.responses.create({
    model: config.trainingPlanModel,
    instructions: [
      "You are Ultropic, an expert endurance running coach building a week-by-week periodized plan that ends on race week.",
      "Use the file_search tool for coaching context, but never mention sources, documents, retrieval, or citations.",
      `Produce EXACTLY ${totalWeeks} weeks, numbered 1..${totalWeeks}, week ${totalWeeks} being race week.`,
      "Periodization: build aerobic base first, then 3-week build + 1-week recovery cycles, peak volume about 3-4 weeks before the race, then a 2-3 week taper that ends on race week.",
      "The weekly volume backbone (target_km) and long run are set deterministically from the race distance and the athlete's stated ambition, ramping safely (~10%/week) from their current volume and peaking well above the race distance — author your phase labels, focus, and coach_note to match a build of that scale (do not down-scale the plan to the athlete's current low mileage). Still provide target_km/long_run_km values consistent with this build.",
      "If the goal is hilly or trail (an elevation-gain target is set, or the surface is trail), set each week's target_elevation_gain_m (total ascent in metres) to ramp the athlete's weekly vertical from their current level toward race-specific demands — progressive build, peak ~3-4 weeks out, then taper — concentrating the climbing in the long run. For a flat road goal, set target_elevation_gain_m to null.",
      "Account for Singapore/SEA heat and humidity in load and emphasis, and note that big vertical is hard to find locally (hill repeats, stairs, or treadmill incline may be needed).",
      "For each week give: phase, target_km (total), long_run_km, target_elevation_gain_m (metres, or null if flat), a short focus (the week's key session/emphasis), and a one-sentence coach_note.",
      "Return JSON matching the schema. No markdown.",
    ].join("\n"),
    input: [
      {
        role: "user",
        content: [
          `Plan start (week 1 Monday): ${startDate}. Today: ${today}.`,
          "Athlete goal race:",
          `- Race date: ${training.raceDate}`,
          `- Distance: ${training.targetDistance ?? "unspecified"} ${training.targetDistanceUnit ?? ""}`,
          `- Elevation gain: ${training.targetElevationGain ?? "unspecified"} ${training.targetElevationUnit ?? ""}`,
          `- Target time: ${formatRaceTime(training.targetRaceTimeMinutes)}`,
          `- Terrain: ${training.targetSurface?.replaceAll("_", " ") ?? "unspecified"}`,
          `- Ambition: ${training.raceAmbition?.replaceAll("_", " ") ?? "finish strong"}`,
          `- Goals: ${training.goalsDescription ?? "unspecified"}`,
          currentWeeklyKm != null
            ? `- Current weekly volume: ~${Math.round(currentWeeklyKm)} km/week.`
            : "- Current weekly volume: unknown (no recent running).",
          "",
          history ? `Recent training:\n${history}` : "No recent training history available.",
          "",
          `Return exactly ${totalWeeks} weeks.`,
        ].join("\n"),
      },
    ],
    tools: config.bookVectorStoreId
      ? [
          {
            type: "file_search",
            vector_store_ids: [config.bookVectorStoreId],
            max_num_results: 6,
          },
        ]
      : undefined,
    // Force the book retrieval (when configured) so the periodization is
    // grounded in the coaching methodology, not just the model's priors.
    tool_choice: config.bookVectorStoreId
      ? { type: "file_search" }
      : undefined,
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
    weekNumber: i + 1,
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

  // Make the numbers reliable rather than trusting the model: first compute the
  // weekly-volume + long-run backbone to race demand (volume must be set before
  // the vert ramp, which keys per-week climbing off target_km), then the
  // vertical ramp for hilly/trail goals.
  const volRamped = applyVolumeRamp(weeks, training, currentWeeklyKm);
  const ramped = applyVertRamp(volRamped, training);

  const planId = await getOrCreatePlanId(userId);
  await setPlanMacro(planId, startDate, totalWeeks);
  await replacePlanWeeks(planId, userId, ramped);

  return { ok: true, planId, totalWeeks, startDate };
}
