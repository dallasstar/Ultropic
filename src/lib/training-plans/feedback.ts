import { createHash } from "node:crypto";

import { addCoachMessage } from "@/lib/coach/store";
import { pool } from "@/lib/db";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig } from "@/lib/openai/config";

type PendingRow = {
  id: string;
  workout_date: string | Date;
  description: string;
  workout_type: string | null;
  planned_distance_km: string | null;
  planned_duration_min: number | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  act_distance_m: string | null;
  act_moving_time_s: number | null;
  act_avg_hr: number | null;
  act_pace_s_per_km: string | null;
  act_load: number | null;
};

function hashUserId(userId: string) {
  return createHash("sha256").update(userId).digest("hex");
}

function num(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function pace(seconds: number | null): string | null {
  if (!seconds) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}/km`;
}

function buildPrompt(row: PendingRow): string {
  const plannedDist = num(row.planned_distance_km);
  const actualDist = num(row.act_distance_m);
  const actualKm = actualDist === null ? null : actualDist / 1000;
  const targetPace =
    row.target_pace_min_s_per_km && row.target_pace_max_s_per_km
      ? `${pace(row.target_pace_min_s_per_km)}–${pace(row.target_pace_max_s_per_km)}`
      : pace(row.target_pace_min_s_per_km ?? row.target_pace_max_s_per_km);
  const actualPace = pace(num(row.act_pace_s_per_km));

  const lines = [
    "Planned session:",
    `- Type: ${row.workout_type ?? "run"}`,
    `- Description: ${row.description}`,
    plannedDist != null ? `- Planned distance: ${plannedDist} km` : "",
    row.planned_duration_min != null
      ? `- Planned duration: ${row.planned_duration_min} min`
      : "",
    targetPace ? `- Target pace: ${targetPace}` : "",
    row.target_hr_zone != null ? `- Target HR zone: ${row.target_hr_zone}` : "",
    "",
    "What the athlete actually did:",
    actualKm != null ? `- Distance: ${actualKm.toFixed(2)} km` : "",
    row.act_moving_time_s != null
      ? `- Moving time: ${Math.round(row.act_moving_time_s / 60)} min`
      : "",
    actualPace ? `- Average pace: ${actualPace}` : "",
    row.act_avg_hr != null ? `- Average HR: ${row.act_avg_hr} bpm` : "",
    row.act_load != null ? `- Training load: ${row.act_load}` : "",
    "",
    "Give the athlete short feedback on this run.",
  ];
  return lines.filter((l) => l !== "").join("\n");
}

/**
 * Generate short coach feedback for completed workouts that have a matched
 * activity but no feedback yet. Bounded per call; over repeated dashboard
 * loads it catches up. Idempotent: only fills coach_feedback where NULL.
 */
export async function generatePendingFeedback(
  userId: string,
  options?: { limit?: number },
) {
  const config = getOpenAIConfig();
  if (!config?.bookVectorStoreId) {
    return 0;
  }

  const limit = options?.limit ?? 5;
  const pending = await pool.query<PendingRow>(
    `SELECT w.id, w.workout_date, w.description, w.workout_type,
            w.planned_distance_km, w.planned_duration_min,
            w.target_pace_min_s_per_km, w.target_pace_max_s_per_km,
            w.target_hr_zone,
            a.distance_m AS act_distance_m,
            a.moving_time_s AS act_moving_time_s,
            a.average_heartrate AS act_avg_hr,
            a.average_pace_s_per_km AS act_pace_s_per_km,
            a.icu_training_load AS act_load
     FROM training_plan_workouts w
     JOIN intervals_activities a ON a.id = w.completed_activity_id
     WHERE w.user_id = $1
       AND w.status = 'completed'
       AND w.coach_feedback IS NULL
       AND w.workout_date >= CURRENT_DATE - 14
     ORDER BY w.workout_date DESC
     LIMIT $2`,
    [userId, limit],
  );

  if (pending.rowCount === 0) {
    return 0;
  }

  const openai = createOpenAIClient();
  let generated = 0;

  for (const row of pending.rows) {
    try {
      const response = await openai.responses.create({
        model: config.trainingPlanModel,
        instructions: [
          "You are Ultropic, a direct, warm running coach giving feedback after a run.",
          "Use the file_search tool for coaching context, but never mention sources, documents, retrieval, or citations.",
          "Compare what the athlete planned with what they actually did, using specific numbers.",
          "Never open with generic praise like 'Great job'. Be specific and honest.",
          "Maximum 3 sentences. End with what it means for what's coming next.",
          "Plain text only, no markdown, no bullet points, no headings.",
        ].join("\n"),
        input: [{ role: "user", content: buildPrompt(row) }],
        tools: [
          {
            type: "file_search",
            vector_store_ids: [config.bookVectorStoreId],
            max_num_results: 5,
          },
        ],
        max_output_tokens: 500,
        store: true,
        safety_identifier: hashUserId(userId),
      });

      const text = response.output_text.trim();
      if (!text) {
        continue;
      }

      await pool.query(
        `UPDATE training_plan_workouts
         SET coach_feedback = $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [text, row.id, userId],
      );
      // Surface the feedback in the single coach thread too, linked to the
      // workout. Once-only: this loop only selects rows with NULL feedback,
      // and the UPDATE above clears that condition for subsequent passes.
      await addCoachMessage(userId, "coach", text, null, row.id);
      generated += 1;
    } catch {
      // Skip this workout on error; a later pass retries it.
    }
  }

  return generated;
}
