import { createHash } from "node:crypto";

import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
  type TrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig } from "@/lib/openai/config";
import { todayInTimeZone } from "@/lib/time";
import { buildAthleteHistorySummary } from "@/lib/training-plans/history-summary";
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

  const history = await buildAthleteHistorySummary(userId);
  const openai = createOpenAIClient();

  const response = await openai.responses.create({
    model: config.trainingPlanModel,
    instructions: [
      "You are Ultropic, an expert endurance running coach building a week-by-week periodized plan that ends on race week.",
      "Use the file_search tool for coaching context, but never mention sources, documents, retrieval, or citations.",
      `Produce EXACTLY ${totalWeeks} weeks, numbered 1..${totalWeeks}, week ${totalWeeks} being race week.`,
      "Periodization: build aerobic base first, then 3-week build + 1-week recovery cycles, peak volume about 3-4 weeks before the race, then a 2-3 week taper that ends on race week.",
      "Ramp weekly volume safely from the athlete's current weekly distance (about 10% per week max), and place the long run within each week's target.",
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
          `- Goals: ${training.goalsDescription ?? "unspecified"}`,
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

  // Make the climbing reliable: compute the weekly vertical ramp ourselves for
  // hilly/trail goals rather than trusting the model to have set it.
  const ramped = applyVertRamp(weeks, training);

  const planId = await getOrCreatePlanId(userId);
  await setPlanMacro(planId, startDate, totalWeeks);
  await replacePlanWeeks(planId, userId, ramped);

  return { ok: true, planId, totalWeeks, startDate };
}
