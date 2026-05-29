import { createHash } from "node:crypto";

import { createOpenAIClient } from "@/lib/openai/client";
import { requireOpenAIConfig } from "@/lib/openai/config";
import type { TrainingConfiguration } from "@/lib/dashboard/user-settings";
import type {
  GeneratedWorkout,
  StoredTrainingPlanWithWorkouts,
} from "@/lib/training-plans/store";

type TrainingPlanResponse = {
  workouts: GeneratedWorkout[];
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
          date: {
            type: "string",
          },
          description: {
            type: "string",
          },
        },
        required: ["date", "description"],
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

function requiredTrainingValue<T>(
  value: T | null,
  label: string,
): NonNullable<T> {
  if (value === null || value === undefined || value === "") {
    throw new Error(`Cannot generate a plan without ${label}.`);
  }
  return value as NonNullable<T>;
}

function parseTrainingPlanResponse(
  text: string,
  startDate: string,
): TrainingPlanResponse {
  const parsed = JSON.parse(text) as TrainingPlanResponse;
  if (!Array.isArray(parsed.workouts) || parsed.workouts.length !== 14) {
    throw new Error("OpenAI returned an invalid training plan.");
  }

  const firstDate = new Date(`${startDate}T00:00:00.000Z`);
  for (const [index, workout] of parsed.workouts.entries()) {
    const expectedDate = toDateString(addDays(firstDate, index));
    if (
      workout.date !== expectedDate ||
      typeof workout.description !== "string" ||
      workout.description.trim().length < 20
    ) {
      throw new Error("OpenAI returned an invalid training plan.");
    }
    workout.description = workout.description.trim();
  }

  return parsed;
}

export async function generateTrainingPlan(values: {
  userId: string;
  training: TrainingConfiguration;
  existingPlan?: StoredTrainingPlanWithWorkouts | null;
  historySummary?: string | null;
}) {
  const config = requireOpenAIConfig();
  if (!config.bookVectorStoreId) {
    throw new Error("OPENAI_BOOK_VECTOR_STORE_ID is not configured.");
  }

  const training = values.training;
  const startDate = toDateString(addDays(new Date(), 1));
  const endDate = toDateString(addDays(new Date(), 14));
  const openai = createOpenAIClient();

  const response = await openai.responses.create({
    model: config.trainingPlanModel,
    instructions: [
      "You are Ultropic, a direct, practical running coach.",
      "Generate a two-week running plan for the athlete using the file_search tool for coaching context.",
      "Use the retrieved material as private guidance only. Do not mention sources, documents, vector stores, citations, retrieval, or file search.",
      "Sound like a coach talking to the runner, not an encyclopedia or search engine.",
      "If recent training history is provided, calibrate starting volume, pace, and intensity to it. Respect a safe weekly progression and do not prescribe more than the athlete's recent training supports.",
      "Create one calendar item for each date in the requested range. Include rest days as short recovery or mobility guidance.",
      "If an existing plan is provided, revise it in light of the updated training configuration. Preserve useful continuity, but change workouts when the new target, terrain, timing, or goals call for it.",
      "Keep descriptions concise but specific enough to execute. Prefer running-specific prescriptions, effort cues, terrain notes, and recovery instructions.",
      "Do not include markdown citations or footnotes.",
    ].join("\n"),
    input: [
      {
        role: "user",
        content: [
          `Create a running plan from ${startDate} through ${endDate}.`,
          "",
          "Athlete target race:",
          `- Race date: ${requiredTrainingValue(training.raceDate, "race date")}`,
          `- Distance: ${requiredTrainingValue(
            training.targetDistance,
            "target distance",
          )} ${requiredTrainingValue(
            training.targetDistanceUnit,
            "target distance unit",
          )}`,
          `- Elevation gain: ${requiredTrainingValue(
            training.targetElevationGain,
            "target elevation gain",
          )} ${requiredTrainingValue(
            training.targetElevationUnit,
            "target elevation unit",
          )}`,
          `- Target race time: ${formatRaceTime(training.targetRaceTimeMinutes)}`,
          `- Terrain: ${requiredTrainingValue(
            training.targetSurface,
            "target surface",
          ).replaceAll("_", " ")}`,
          `- Goals: ${requiredTrainingValue(
            training.goalsDescription,
            "goals description",
          )}`,
          values.historySummary
            ? [
                "",
                "Recent training history (from Intervals.icu):",
                values.historySummary,
              ].join("\n")
            : "",
          values.existingPlan?.workouts.length
            ? [
                "",
                "Existing plan to revise:",
                ...values.existingPlan.workouts.map(
                  (workout) => `- ${workout.date}: ${workout.description}`,
                ),
              ].join("\n")
            : "",
          "",
          "Return exactly 14 workouts, one per date, in JSON matching the schema.",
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
        name: "two_week_training_plan",
        strict: true,
        schema: PLAN_SCHEMA,
      },
    },
    max_output_tokens: 5000,
    store: true,
    safety_identifier: hashUserId(values.userId),
  });

  return {
    responseId: response.id,
    vectorStoreId: config.bookVectorStoreId,
    ...parseTrainingPlanResponse(response.output_text, startDate),
  };
}
