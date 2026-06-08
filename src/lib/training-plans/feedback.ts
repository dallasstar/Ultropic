import { createHash } from "node:crypto";

import {
  formatPace,
  renderActualIntervals,
  renderPlannedStructure,
} from "@/lib/coach/session-format";
import { addCoachMessage } from "@/lib/coach/store";
import { stripCitations } from "@/lib/coach/strip-citations";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import {
  fetchAndStoreActivityIntervals,
  intervalsNeedFetch,
  type ActivityIntervals,
} from "@/lib/intervals/activity-detail";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig } from "@/lib/openai/config";
import { todayInTimeZone } from "@/lib/time";
import type { WorkoutSegment } from "@/lib/training-plans/store";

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
  planned_elev: number | null;
  structure: WorkoutSegment[] | null;
  act_id: string | null;
  act_distance_m: string | null;
  act_moving_time_s: number | null;
  act_avg_hr: number | null;
  act_max_hr: number | null;
  act_pace_s_per_km: string | null;
  act_load: number | null;
  act_elev: string | null;
  act_intervals: ActivityIntervals | null;
};

function hashUserId(userId: string) {
  return createHash("sha256").update(userId).digest("hex");
}

function num(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function ymd(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

/**
 * Human label for the run a feedback message is about, so a session that synced
 * late (e.g. yesterday's run appearing today) self-identifies in the thread
 * instead of saying a bare "this run". Computed in the athlete's timezone.
 */
function sessionDateLabel(
  workoutDate: string | Date,
  tz: string | undefined,
): string {
  const date = ymd(workoutDate);
  const today = todayInTimeZone(tz);
  if (date === today) return "Today";
  const prev = new Date(`${today}T00:00:00.000Z`);
  prev.setUTCDate(prev.getUTCDate() - 1);
  if (date === prev.toISOString().slice(0, 10)) return "Yesterday";
  const d = new Date(`${date}T00:00:00.000Z`);
  const wd = d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const mon = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return `${wd} ${d.getUTCDate()} ${mon}`;
}

function buildPrompt(row: PendingRow, iv: ActivityIntervals | null): string {
  const plannedDist = num(row.planned_distance_km);
  const actualDist = num(row.act_distance_m);
  const actualKm = actualDist === null ? null : actualDist / 1000;
  const targetPace =
    row.target_pace_min_s_per_km && row.target_pace_max_s_per_km
      ? `${formatPace(row.target_pace_min_s_per_km)}–${formatPace(row.target_pace_max_s_per_km)}`
      : formatPace(row.target_pace_min_s_per_km ?? row.target_pace_max_s_per_km);
  const actualPace = formatPace(num(row.act_pace_s_per_km));

  const plannedStructure = renderPlannedStructure(row.structure);
  const actualIntervals = renderActualIntervals(iv);
  const maxHr = iv?.maxHr ?? row.act_max_hr;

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
    row.planned_elev != null
      ? `- Target elevation gain: ~${row.planned_elev} m`
      : "",
    ...(plannedStructure.length ? ["", ...plannedStructure] : []),
    "",
    "What the athlete actually did:",
    actualKm != null ? `- Distance: ${actualKm.toFixed(2)} km` : "",
    row.act_moving_time_s != null
      ? `- Moving time: ${Math.round(row.act_moving_time_s / 60)} min`
      : "",
    actualPace ? `- Average pace (whole session): ${actualPace}` : "",
    row.act_avg_hr != null ? `- Average HR: ${row.act_avg_hr} bpm` : "",
    // When there's a rep breakdown it already reports max HR; only add a
    // standalone line when we have no interval detail.
    maxHr != null && actualIntervals.length === 0
      ? `- Max HR: ${maxHr} bpm`
      : "",
    actualIntervals.length === 0 && num(row.act_elev) != null
      ? `- Elevation gain: ↑${Math.round(num(row.act_elev) ?? 0)} m`
      : "",
    row.act_load != null ? `- Training load: ${row.act_load}` : "",
    ...(actualIntervals.length ? ["", ...actualIntervals] : []),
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
            w.target_hr_zone, w.target_elevation_gain_m AS planned_elev,
            w.structure,
            w.completed_activity_id AS act_id,
            a.distance_m AS act_distance_m,
            a.moving_time_s AS act_moving_time_s,
            a.average_heartrate AS act_avg_hr,
            a.max_heartrate AS act_max_hr,
            a.average_pace_s_per_km AS act_pace_s_per_km,
            a.icu_training_load AS act_load,
            a.total_elevation_gain_m AS act_elev,
            a.intervals AS act_intervals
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
  const tz = await getUserTimezone(userId);
  let generated = 0;

  for (const row of pending.rows) {
    try {
      // Fetch the real per-rep / HR-zone breakdown once per activity (when not
      // yet stored or from an older parser), so a structured/hard session isn't
      // averaged down to "aerobic". Degrades to averages if the fetch fails.
      let iv = row.act_intervals;
      if (row.act_id && intervalsNeedFetch(iv)) {
        iv = await fetchAndStoreActivityIntervals(userId, row.act_id);
      }

      const response = await openai.responses.create({
        model: config.trainingPlanModel,
        instructions: [
          "You are Ultropic, a direct, warm running coach giving feedback after a run.",
          "Use the file_search tool for coaching context, but never mention sources, documents, retrieval, or citations.",
          "Compare what the athlete planned with what they actually did, using specific numbers.",
          "If the session is structured (warm-up / reps / recoveries) or the data shows hard work reps, a high max HR, or significant time in high HR zones, treat it as a quality session (intervals/tempo/threshold) and judge each phase against its target. Never call a run easy or aerobic just because its whole-session average pace looks moderate — averages hide the hard reps.",
          "Account for terrain: a slower split on a segment with elevation gain (↑) or a positive grade is expected and is NOT fading — judge effort by HR and grade, not pace alone, and credit climbs when they explain a slow split.",
          "If aerobic decoupling is given, use it as a durability signal: under ~5% means form held well; a high value (especially on an easy/long run) suggests fatigue, under-fuelling, or heat — factor it in rather than just praising or criticising pace.",
          "If a target elevation gain was prescribed, judge whether the athlete got the climbing (planned vs actual gain) — for hilly/ultra goals the vert is part of the session's purpose, so well short of it matters even if the distance was met.",
          "Never open with generic praise like 'Great job'. Be specific and honest.",
          "Maximum 3 sentences. End with what it means for what's coming next.",
          "Plain text only, no markdown, no bullet points, no headings.",
        ].join("\n"),
        input: [{ role: "user", content: buildPrompt(row, iv) }],
        tools: [
          {
            type: "file_search",
            vector_store_ids: [config.bookVectorStoreId],
            max_num_results: 5,
          },
        ],
        // Force the book retrieval so post-run feedback reflects the coaching
        // methodology, not just the model's priors (store is guaranteed above).
        tool_choice: { type: "file_search" },
        max_output_tokens: 500,
        store: true,
        safety_identifier: hashUserId(userId),
      });

      const text = stripCitations(response.output_text);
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
      // workout. Prefix a dated label so a late-synced session self-identifies
      // (e.g. "Yesterday: …") instead of a bare "this run". The workout card
      // keeps the plain text — the date is already shown next to it there.
      // Once-only: this loop only selects rows with NULL feedback, and the
      // UPDATE above clears that condition for subsequent passes.
      const dateLabel = sessionDateLabel(row.workout_date, tz);
      await addCoachMessage(userId, "coach", `${dateLabel}: ${text}`, null, row.id);
      generated += 1;
    } catch {
      // Skip this workout on error; a later pass retries it.
    }
  }

  return generated;
}
