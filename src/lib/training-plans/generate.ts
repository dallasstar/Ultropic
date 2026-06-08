import { createHash } from "node:crypto";

import { createOpenAIClient } from "@/lib/openai/client";
import { requireOpenAIConfig } from "@/lib/openai/config";
import type { TrainingConfiguration } from "@/lib/dashboard/user-settings";
import type { GeneratedWorkout } from "@/lib/training-plans/store";

const WORKOUT_TYPES = [
  "easy",
  "recovery",
  "long",
  "tempo",
  "threshold",
  "intervals",
  "rest",
  "strength",
  "mobility",
  "cross",
] as const;

type RawSegment = {
  label: string;
  detail: string;
  duration_min: number;
  target_pace_min_per_km: string | null;
  target_pace_max_per_km: string | null;
};

type RawWorkout = {
  date: string;
  type: string;
  description: string;
  planned_distance_km: number;
  planned_duration_min: number;
  target_pace_min_per_km: string | null;
  target_pace_max_per_km: string | null;
  target_hr_zone: number | null;
  target_elevation_gain_m: number | null;
  structure: RawSegment[];
  coach_rationale: string;
};

type RawPlanResponse = {
  workouts: RawWorkout[];
};

const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    workouts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          date: { type: "string" },
          type: { type: "string", enum: [...WORKOUT_TYPES] },
          description: { type: "string" },
          planned_distance_km: { type: "number" },
          planned_duration_min: { type: "number" },
          target_pace_min_per_km: { type: ["string", "null"] },
          target_pace_max_per_km: { type: ["string", "null"] },
          target_hr_zone: { type: ["integer", "null"] },
          target_elevation_gain_m: { type: ["integer", "null"] },
          structure: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                label: { type: "string" },
                detail: { type: "string" },
                duration_min: { type: "number" },
                target_pace_min_per_km: { type: ["string", "null"] },
                target_pace_max_per_km: { type: ["string", "null"] },
              },
              required: [
                "label",
                "detail",
                "duration_min",
                "target_pace_min_per_km",
                "target_pace_max_per_km",
              ],
            },
          },
          coach_rationale: { type: "string" },
        },
        required: [
          "date",
          "type",
          "description",
          "planned_distance_km",
          "planned_duration_min",
          "target_pace_min_per_km",
          "target_pace_max_per_km",
          "target_hr_zone",
          "target_elevation_gain_m",
          "structure",
          "coach_rationale",
        ],
      },
    },
  },
  required: ["workouts"],
};

function addDays(date: Date, days: number) {
  const copy = new Date(date);
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function toDateString(date: Date) {
  return date.toISOString().slice(0, 10);
}

function hashUserId(userId: string) {
  return createHash("sha256").update(userId).digest("hex");
}

function formatRaceTime(totalMinutes: number | null) {
  if (totalMinutes === null) {
    return "unspecified";
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}:${minutes.toString().padStart(2, "0")}`;
}

function paceToSeconds(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const match = value.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  if (!match) {
    return null;
  }
  return Number.parseInt(match[1], 10) * 60 + Number.parseInt(match[2], 10);
}

function parseTrainingPlanResponse(
  text: string,
  startDate: string,
  days: number,
): { workouts: GeneratedWorkout[] } {
  const parsed = JSON.parse(text) as RawPlanResponse;
  if (!Array.isArray(parsed.workouts) || parsed.workouts.length !== days) {
    throw new Error("OpenAI returned an invalid training plan.");
  }

  const firstDate = new Date(`${startDate}T00:00:00.000Z`);
  const workouts: GeneratedWorkout[] = [];

  for (const [index, raw] of parsed.workouts.entries()) {
    const expectedDate = toDateString(addDays(firstDate, index));
    if (
      raw.date !== expectedDate ||
      typeof raw.description !== "string" ||
      raw.description.trim().length < 10
    ) {
      throw new Error("OpenAI returned an invalid training plan.");
    }

    workouts.push({
      date: expectedDate,
      description: raw.description.trim(),
      workoutType: raw.type,
      plannedDistanceKm:
        typeof raw.planned_distance_km === "number" &&
        Number.isFinite(raw.planned_distance_km)
          ? raw.planned_distance_km
          : null,
      plannedDurationMin:
        typeof raw.planned_duration_min === "number" &&
        Number.isFinite(raw.planned_duration_min)
          ? Math.round(raw.planned_duration_min)
          : null,
      targetPaceMinSPerKm: paceToSeconds(raw.target_pace_min_per_km),
      targetPaceMaxSPerKm: paceToSeconds(raw.target_pace_max_per_km),
      targetHrZone:
        typeof raw.target_hr_zone === "number" ? raw.target_hr_zone : null,
      targetElevationGainM:
        typeof raw.target_elevation_gain_m === "number" &&
        Number.isFinite(raw.target_elevation_gain_m)
          ? Math.round(raw.target_elevation_gain_m)
          : null,
      structure: Array.isArray(raw.structure)
        ? raw.structure.map((segment) => ({
            label: String(segment.label),
            detail: String(segment.detail),
            durationMin: Number.isFinite(segment.duration_min)
              ? segment.duration_min
              : 0,
            targetPaceMinSPerKm: paceToSeconds(segment.target_pace_min_per_km),
            targetPaceMaxSPerKm: paceToSeconds(segment.target_pace_max_per_km),
          }))
        : [],
      coachRationale:
        typeof raw.coach_rationale === "string"
          ? raw.coach_rationale.trim()
          : null,
    });
  }

  return { workouts };
}

export async function generateWindowWorkouts(values: {
  userId: string;
  training: TrainingConfiguration;
  startDate: string;
  days: number;
  macroContext?: string | null;
  historySummary?: string | null;
}) {
  const config = requireOpenAIConfig();
  if (!config.bookVectorStoreId) {
    throw new Error("OPENAI_BOOK_VECTOR_STORE_ID is not configured.");
  }

  const { training, startDate, days } = values;
  const endDate = toDateString(
    addDays(new Date(`${startDate}T00:00:00.000Z`), days - 1),
  );
  const openai = createOpenAIClient();

  const raceBlock = training.raceDate
    ? [
        "Athlete target race:",
        `- Race date: ${training.raceDate}`,
        `- Distance: ${training.targetDistance ?? "unspecified"} ${training.targetDistanceUnit ?? ""}`,
        `- Elevation gain: ${training.targetElevationGain ?? "unspecified"} ${training.targetElevationUnit ?? ""}`,
        `- Target race time: ${formatRaceTime(training.targetRaceTimeMinutes)}`,
        `- Terrain: ${training.targetSurface?.replaceAll("_", " ") ?? "unspecified"}`,
        `- Goals: ${training.goalsDescription ?? "unspecified"}`,
      ].join("\n")
    : "No specific race set yet — build sensible aerobic base training.";

  const response = await openai.responses.create({
    model: config.trainingPlanModel,
    instructions: [
      "You are Ultropic, a direct, practical running coach.",
      "Generate the requested window of daily running workouts using the file_search tool for coaching context.",
      "Use the retrieved material as private guidance only. Do not mention sources, documents, vector stores, citations, retrieval, or file search.",
      "Sound like a coach talking to the runner, not an encyclopedia or search engine.",
      "If this window's weekly plan targets are provided, make the daily workouts add up to each week's volume, long run, and focus.",
      "If the week has an elevation-gain target, set target_elevation_gain_m on the long run and any hill/vert session so the week's climbing adds up to it, and state the terrain in the description (e.g. 'hilly — ~600m of climbing, keep effort steady on the ups'). For flat/easy days and flat-road goals, leave target_elevation_gain_m null. In flat areas, prescribe hill repeats, stairs, or treadmill incline to reach the vert.",
      "If recent training history is provided, calibrate volume, pace, and intensity to it. Respect a safe weekly progression and do not prescribe more than the athlete's recent training supports.",
      "Create one calendar item for each date in the requested range. Include rest days as short recovery or mobility guidance.",
      "Keep descriptions concise but specific enough to execute. Prefer running-specific prescriptions, effort cues, terrain notes, and recovery instructions.",
      "For every workout also fill the structured fields: type, planned_distance_km, planned_duration_min, target pace range, target HR zone, target_elevation_gain_m (metres of climbing on hilly long runs / hill sessions, else null), a segment breakdown, and a one-sentence coach_rationale.",
      "Prescribe by TIME, not distance. planned_duration_min and each segment's duration_min are the primary prescription; planned_distance_km is an informational estimate derived from duration and pace.",
      "Break every running workout into a precise segment-by-segment structure (e.g. warm-up, work reps, recoveries, cool-down). Each segment MUST have a duration_min and, for running segments, a target_pace_min_per_km and target_pace_max_per_km (a tight range, e.g. min \"4:30\" max \"4:40\"). These per-segment paces drive a structured workout that downloads to the runner's watch, so make them specific and followable. Use easy/recovery paces for warm-up, recovery, and cool-down segments.",
      "Express all paces as min/km strings like \"6:15\" (M:SS). For non-running segments (e.g. mobility, rest) set the segment paces to null. For rest days use type \"rest\", planned_distance_km 0, null workout paces, null HR zone, and an empty or minimal structure.",
      "target_hr_zone is 1-5. Account for Singapore/SEA heat and humidity. Do not include markdown citations or footnotes.",
    ].join("\n"),
    input: [
      {
        role: "user",
        content: [
          `Create daily workouts from ${startDate} through ${endDate} (${days} days).`,
          "",
          raceBlock,
          values.macroContext
            ? `\nThis window's weekly plan (from the overall periodization):\n${values.macroContext}`
            : "",
          values.historySummary
            ? `\nRecent training history (from Intervals.icu):\n${values.historySummary}`
            : "",
          "",
          `Return exactly ${days} workouts, one per date, in JSON matching the schema.`,
        ].join("\n"),
      },
    ],
    tools: [
      {
        type: "file_search",
        vector_store_ids: [config.bookVectorStoreId],
        max_num_results: 8,
      },
    ],
    tool_choice: { type: "file_search" },
    text: {
      format: {
        type: "json_schema",
        name: "training_window",
        strict: true,
        schema: PLAN_SCHEMA,
      },
    },
    max_output_tokens: 8000,
    store: true,
    safety_identifier: hashUserId(values.userId),
  });

  return {
    responseId: response.id,
    vectorStoreId: config.bookVectorStoreId,
    ...parseTrainingPlanResponse(response.output_text, startDate, days),
  };
}
