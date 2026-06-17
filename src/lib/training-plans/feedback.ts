import { createHash } from "node:crypto";

import {
  formatPace,
  renderActualIntervals,
  renderPlannedStructure,
} from "@/lib/coach/session-format";
import { addCoachMessage } from "@/lib/coach/store";
import { stripCitations } from "@/lib/coach/strip-citations";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { withUserLock } from "@/lib/locks";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig, resolveVectorStore } from "@/lib/openai/config";
import { getRecentDailyState, type DailyState } from "@/lib/coach/agent";
import { matchStartToRoute } from "@/lib/routes/match-activity";
import { loadSessionActual, type SessionActual } from "@/lib/runs/sessions";
import { shiftDays, todayInTimeZone } from "@/lib/time";
import {
  classifyEffortHrSignal,
  shouldCommentOnSession,
  type EffortHrSignal,
} from "@/lib/training-plans/feedback-gate";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { methodologyFromTraining } from "@/lib/training-plans/methodology";
import type { WorkoutSegment } from "@/lib/training-plans/store";

function addDaysISO(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Compact recent-state lines so the coach can MIRROR the athlete's own words
// (sleep / fatigue / fuelling / motivation), not invent a problem.
function renderRecentState(states: DailyState[]): string[] {
  const out: string[] = [];
  for (const s of states.slice(0, 4)) {
    const bits: string[] = [];
    if (s.sleepQuality) bits.push(`slept ${s.sleepQuality}`);
    if (s.soreness) bits.push(`sore: ${String(s.soreness)}`);
    if (s.fatigueLevel) bits.push(`fatigue ${s.fatigueLevel}`);
    if (s.workStress) bits.push(`work stress ${s.workStress}`);
    if (s.motivation) bits.push(`motivation ${s.motivation}`);
    if (s.fueling) bits.push(`fuelling: ${String(s.fueling)}`);
    if (bits.length) out.push(`- ${s.date}: ${bits.join("; ")}.`);
  }
  return out;
}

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

// Stamp a run as judged-for-feedback (whether we commented or stayed silent), so
// the default-silent select never re-evaluates it.
async function markConsidered(id: string, userId: string): Promise<void> {
  await pool.query(
    `UPDATE training_plan_workouts
     SET feedback_considered_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND user_id = $2 AND feedback_considered_at IS NULL`,
    [id, userId],
  );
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

function effortHrPromptLine(signal: EffortHrSignal): string | null {
  if (!signal) return null;
  return signal.kind === "effort_easy_hr_hard"
    ? "Effort vs HR note for you, the coach: the athlete logged this as easy, but the HR data sat in harder zones than an easy run usually would."
    : "Effort vs HR note for you, the coach: the athlete logged this as hard, but the HR and pace look comfortable.";
}

function buildPrompt(
  row: PendingRow,
  s: SessionActual,
  opts: { recentState?: string[]; effortHr?: EffortHrSignal } = {},
): string {
  const plannedDist = num(row.planned_distance_km);
  const actualKm = s.distanceM === null ? null : s.distanceM / 1000;
  const targetPace =
    row.target_pace_min_s_per_km && row.target_pace_max_s_per_km
      ? `${formatPace(row.target_pace_min_s_per_km)}–${formatPace(row.target_pace_max_s_per_km)}`
      : formatPace(row.target_pace_min_s_per_km ?? row.target_pace_max_s_per_km);
  const actualPace = formatPace(s.avgPaceSPerKm);

  const plannedStructure = renderPlannedStructure(row.structure);
  const actualIntervals = renderActualIntervals(s.intervals);
  const maxHr = s.maxHr;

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
    // A split session (stop/restart) is one run in several files; the figures
    // below are the combined session, so judge it whole, not as a short run.
    s.fragmentCount > 1
      ? `- (Recorded in ${s.fragmentCount} parts — a stop/restart; figures below are the combined session.)`
      : "",
    actualKm != null ? `- Distance: ${actualKm.toFixed(2)} km` : "",
    s.movingTimeS != null
      ? `- Moving time: ${Math.round(s.movingTimeS / 60)} min`
      : "",
    actualPace ? `- Average pace (whole session): ${actualPace}` : "",
    s.avgHr != null ? `- Average HR: ${s.avgHr} bpm` : "",
    // When there's a rep breakdown it already reports max HR; only add a
    // standalone line when we have no interval detail.
    maxHr != null && actualIntervals.length === 0
      ? `- Max HR: ${maxHr} bpm`
      : "",
    actualIntervals.length === 0 && s.elevationGainM != null
      ? `- Elevation gain: ↑${Math.round(s.elevationGainM)} m`
      : "",
    s.load != null ? `- Training load: ${s.load}` : "",
    s.startLatLon && matchStartToRoute(s.startLatLon)
      ? `- Where: likely ${matchStartToRoute(s.startLatLon)} (matched from the start point)`
      : "",
    ...(actualIntervals.length ? ["", ...actualIntervals] : []),
    s.note != null && s.note.trim()
      ? `\nWhat the athlete said about it: ${s.note.trim()}`
      : "",
    opts.recentState && opts.recentState.length
      ? `\nHow they've been feeling lately (mirror their own words, don't invent a problem):\n${opts.recentState.join("\n")}`
      : "",
    opts.effortHr ? `\n${effortHrPromptLine(opts.effortHr)}` : "",
    opts.effortHr
      ? "If there is an effort-vs-HR note above, raise it gently as a question, not a verdict — validate their effort first (how it felt is what matters), then offer the HR as just one input that heat, sleep, caffeine, or a flat day can throw off. Never tell them the HR is the real answer."
      : "",
    "",
    "Give the athlete short feedback on this run.",
  ];
  return lines.filter((l) => l !== "").join("\n");
}

/**
 * Generate short coach feedback for completed workouts that have a matched
 * activity but no feedback yet. Bounded per call; over repeated dashboard
 * loads it catches up. Idempotent: only fills coach_feedback where NULL.
 *
 * Runs under the per-user advisory lock (non-blocking): the NULL-feedback
 * check is racy across concurrent page loads (two tabs), and the multi-second
 * OpenAI call gave both a wide window to double-generate the same feedback —
 * duplicate thread messages and double spend. If another request is already
 * generating (or holds the lock for plan work), this pass simply skips.
 */
export async function generatePendingFeedback(
  userId: string,
  options?: { limit?: number },
): Promise<number> {
  const result = await withUserLock(userId, { blocking: false }, () =>
    generatePendingFeedbackLocked(userId, options),
  );
  return result ?? 0;
}

async function generatePendingFeedbackLocked(
  userId: string,
  options?: { limit?: number },
) {
  const config = getOpenAIConfig();
  if (!config) {
    return 0;
  }
  // Scope post-run feedback retrieval to the athlete's methodology store(s).
  const training = await getTrainingConfigurationByUserId(userId);
  const storeIds = resolveVectorStore(config, methodologyFromTraining(training).vectorStoreKeys);
  if (!storeIds.length) {
    return 0;
  }

  const limit = options?.limit ?? 5;
  // 14-day lookback anchored to the athlete's local day, not the server's UTC
  // day (which lags SGT by a day every morning).
  const tz = await getUserTimezone(userId);
  const since = shiftDays(todayInTimeZone(tz), -14);
  const pending = await pool.query<PendingRow>(
    `SELECT w.id, w.workout_date, w.description, w.workout_type,
            w.planned_distance_km, w.planned_duration_min,
            w.target_pace_min_s_per_km, w.target_pace_max_s_per_km,
            w.target_hr_zone, w.target_elevation_gain_m AS planned_elev,
            w.structure,
            w.completed_activity_id AS act_id
     FROM training_plan_workouts w
     JOIN intervals_activities a ON a.id = w.completed_activity_id
     WHERE w.user_id = $1
       AND w.status = 'completed'
       AND w.coach_feedback IS NULL
       -- Default-silent: a run is JUDGED once. feedback_considered_at is stamped
       -- whether we comment or stay silent, so a silent run is not re-evaluated
       -- (re-running loadSessionActual + the gate + spend) on every page load.
       AND w.feedback_considered_at IS NULL
       AND w.workout_date >= $3::date
     ORDER BY w.workout_date DESC
     LIMIT $2`,
    [userId, limit, since],
  );

  if (pending.rowCount === 0) {
    return 0;
  }

  // Context the gate + prompt need, fetched ONCE per pass (not per row).
  const weeksToRace = training?.raceDate
    ? Math.max(
        0,
        Math.ceil(
          (Date.parse(`${training.raceDate}T00:00:00.000Z`) -
            Date.parse(`${todayInTimeZone(tz)}T00:00:00.000Z`)) /
            604_800_000,
        ),
      )
    : null;
  const weeks = await getPlanWeeks(userId);
  const recentState = await getRecentDailyState(userId, 7);
  const recentStateText = renderRecentState(recentState);
  const frequency = training?.coachFeedbackFrequency ?? "balanced";

  const openai = createOpenAIClient();
  let generated = 0;

  for (const row of pending.rows) {
    try {
      if (!row.act_id) continue;
      // Build the actual from the whole SESSION, merging an accidental
      // stop/restart back into one run (and lazily fetching each fragment's
      // per-rep breakdown), so a structured/hard or split session isn't
      // mis-judged. Degrades to averages if detail can't be fetched.
      const session = await loadSessionActual(userId, row.act_id, {
        fetchIfMissing: true,
      });
      if (!session) continue;

      // Was a session in the 3 days BEFORE this one missed? (resumed-after-miss
      // is a process moment worth a word.) Bounded single query.
      const dateStr = ymd(row.workout_date);
      const missedBefore = await pool.query(
        `SELECT 1 FROM training_plan_workouts
         WHERE user_id = $1 AND status = 'missed'
           AND workout_date BETWEEN $2::date - 3 AND $2::date - 1
         LIMIT 1`,
        [userId, dateStr],
      );
      const phase =
        weeks.find(
          (w) => dateStr >= w.startDate && dateStr <= addDaysISO(w.startDate, 6),
        )?.phase ?? null;

      // DETERMINISTIC gate — comment only when there's something worth saying.
      const decision = shouldCommentOnSession({
        row,
        session,
        phase,
        weeksToRace,
        frequency,
        missedThenResumed: (missedBefore.rowCount ?? 0) > 0,
      });
      if (!decision.comment) {
        // Stay silent, but record that we judged this run so it's not re-evaluated.
        await markConsidered(row.id, userId);
        continue;
      }

      const response = await openai.responses.create({
        model: config.models.feedback,
        instructions: [
          "You are the athlete's personal running coach — warm and specific, like a knowledgeable friend who was there, not a report generator.",
          "Use the file_search tool for coaching context, but never mention sources, documents, retrieval, or citations.",
          "If the session is structured (warm-up / reps / recoveries) or the data shows hard work reps, a high max HR, or significant time in high HR zones, treat it as a quality session and judge each phase against its target. Never call a run easy just because its whole-session average pace looks moderate — averages hide the hard reps.",
          "Account for terrain: a slower split on a segment with elevation gain (↑) or a positive grade is expected and is NOT fading — judge effort by grade, not pace alone, and credit climbs when they explain a slow split.",
          "If aerobic decoupling is given, read it as durability: under ~5% means form held; a high value on an easy/long run hints at fatigue, under-fuelling, or heat — factor it in rather than just praising or criticising pace.",
          "If a target elevation gain was prescribed, judge whether the athlete got the climbing — for hilly/ultra goals the vert is part of the session's purpose.",
          "If a run was recorded in multiple parts (a stop then restart), the figures are the combined session — judge it whole, never as a short run.",
          "ALWAYS open with a specific affirmation of something they actually did — name it (held a steady effort on the climbs / kept it genuinely easy / showed up on a heavy week). Never generic praise like 'Great job' or 'Nice effort'.",
          "Then AT MOST ONE future-framed micro-correction, and only if something genuinely needs it — phrase it as a thought for next time, never a command. If the run was clean, give the affirmation alone and stop.",
          "Maximum 2 sentences. Casual-warm. Plain text only — no markdown, no bullets, no headings.",
          "Mirror the athlete's own words when they left a note or recent context — never invent a problem they didn't raise.",
          "No jargon — say breath / effort / pace / how it felt / legs, never 'aerobic threshold', 'VO2', 'glycogen', 'decoupling', 'zones', or 'RPE' to the athlete.",
          "Roughly one in five times, when it's true, affirm the PROCESS rather than the pace — sticking to the plan when tired, fuelling well, sleeping, holding back on an easy day, consistency, taking the recovery.",
        ].join("\n"),
        input: [
          {
            role: "user",
            content: buildPrompt(row, session, {
              recentState: recentStateText,
              effortHr: decision.effortHr,
            }),
          },
        ],
        tools: [
          {
            type: "file_search",
            vector_store_ids: storeIds,
            max_num_results: 5,
          },
        ],
        // Force the book retrieval so post-run feedback reflects the coaching
        // methodology, not just the model's priors (store is guaranteed above).
        tool_choice: { type: "file_search" },
        max_output_tokens: 300,
        store: true,
        safety_identifier: hashUserId(userId),
      });

      const text = stripCitations(response.output_text);
      if (!text) {
        // No usable output — leave both markers NULL so a later pass retries
        // (do NOT stamp considered; only a clean decision marks the run judged).
        continue;
      }

      await pool.query(
        `UPDATE training_plan_workouts
         SET coach_feedback = $1, feedback_considered_at = NOW(), updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [text, row.id, userId],
      );
      // Surface the feedback in the single coach thread too, linked to the
      // workout. Prefix a dated label so a late-synced session self-identifies
      // (e.g. "Yesterday: …") instead of a bare "this run". The workout card
      // keeps the plain text — the date is already shown next to it there.
      // Once-only: the UPDATE above stamped feedback_considered_at, which the
      // select excludes on subsequent passes (so this never double-posts).
      const dateLabel = sessionDateLabel(row.workout_date, tz);
      await addCoachMessage(userId, "coach", `${dateLabel}: ${text}`, null, row.id);
      generated += 1;
    } catch {
      // Skip this workout on error; a later pass retries it.
    }
  }

  return generated;
}
