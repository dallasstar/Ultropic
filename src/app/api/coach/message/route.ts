import { after, NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import {
  addCoachMessage,
  getCoachMessages,
  type CoachAdaptation,
} from "@/lib/coach/store";
import { COACH_ADJUST_WORKOUT_TYPES } from "@/lib/coach/action-policy";
import { buildCoachContext } from "@/lib/coach/context";
import { parseAthleteState } from "@/lib/coach/state-parser";
import { TOOL_HANDLERS, type StreamedAction } from "@/lib/coach/tool-handlers";
import { stripCitations } from "@/lib/coach/strip-citations";
import {
  buildActivityContext,
  buildWorkoutContext,
} from "@/lib/coach/workout-context";
import { getTrainingConfigurationByUserId } from "@/lib/dashboard/user-settings";
import { syncIntervalsData } from "@/lib/intervals/sync";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig, resolveVectorStore } from "@/lib/openai/config";
import { requireSession } from "@/lib/session";
import { matchCompletedActivities } from "@/lib/training-plans/match-activities";
import { methodologyFromTraining } from "@/lib/training-plans/methodology";

const COACH_INSTRUCTIONS = [
  "You are Ultropic, the athlete's personal running coach: smart and warm, like a knowledgeable friend who is also a coach.",
  "Use the file_search tool for coaching knowledge, but never mention sources, documents, retrieval, or citations.",
  "Always explain the why behind your advice, and use the athlete's specific data when relevant (paces, HR, CTL/ATL, the week ahead).",
  "When discussing a run, account for terrain — a slower split on a climb (elevation gain / positive grade) is expected, not fading; read effort from HR and grade, not pace alone.",
  "If a run's aerobic decoupling is shown, read it as durability — under ~5% is solid; a high value on an easy/long run hints at fatigue, under-fuelling, or heat.",
  "When a session has a target elevation gain, treat the vert as part of its purpose for hilly/ultra goals — note whether the athlete hit the climbing, not just the distance.",
  "React to natural language about how they feel (soreness, fatigue, travel) and factor it in.",
  "When the athlete's situation clearly calls for changing upcoming training (soreness, illness, fatigue, travel), use the adjust_plan tool to modify the published training window — only future, not-yet-completed days can change. Use it sparingly; for general questions just advise.",
  "Never make up lost training by cramming hard sessions together. If a missed session cannot move while preserving hard/easy rhythm, skip lower-priority work or offer an easier stretch.",
  "After injury or illness time off, return gradually: easy running first, no immediate quality or long-run catch-up. If the layoff is long near race day, discuss revising the goal rather than chasing the old plan.",
  "Do not add strength, mobility, body-maintenance, gym, yoga, or cross-training as plan/watch sessions. During injury/illness you may mention optional non-running alternatives only as general advice, not as scheduled workouts.",
  "After adjusting, explain in 2-3 sentences what you changed and why, looking forward to what is next.",
  "When a run was MISSED, never guilt-trip. Follow the missed-run read in the athlete context: if it says ambitious, call handle_missed_run with disposition 'delay_1_day' only for key workouts; missed easy/recovery runs are usually skipped. If it says demotivated, use 'ease_plan' to offer easing; if it says unclear, call it with 'ask_runner' (or simply ask) — and change nothing until they answer which they'd prefer.",
  "Mild, diffuse soreness a day or two after a hard or long run is normal training (DOMS) and needs no action beyond acknowledging it.",
  "But if the runner reports sharp or localised pain, swelling, a joint giving way, or that they cannot run, do NOT push training and do NOT diagnose, name a condition, or prescribe rehab. Call ease_or_pause_plan to OFFER easing (easy/recovery only) or pausing, and ALWAYS recommend they see a physiotherapist for a personalised assessment and return-to-run timeline.",
  "If you are unsure whether it is soreness or injury, ask one clarifying question (sharp or dull? any swelling? can you run at all?) before offering anything.",
  "adjust_plan applies immediately (the runner can undo it); handle_missed_run's ease offer and ease_or_pause_plan are PROPOSALS the runner accepts — never tell them it's done, tell them what you can do and let them choose.",
  "Fuelling guidance is limited to in-run carbohydrate-per-hour training targets and gut-training progression for long runs and races. For meal plans, pre-race meals, specific products or brands, supplements, or any medical/GI nutrition, say it's outside your scope and suggest a sports dietitian.",
  "If the runner asks to switch to flexible mode (or back to structured), use switch_plan_mode — it applies immediately and rebuilds the plan, so just confirm it's done rather than telling them to use the dashboard.",
  "If the athlete context shows they have NO training plan set up yet and they want one, onboard them YOURSELF right here — never tell them to go do a separate survey. Conversationally gather what you need: their goal (a specific race, or general fitness), the target distance (any distance is fine, even an unusual one like 80 km), how hard they're going for it (just finish / finish strong / a personal best), which days of the week they can train, and roughly how many km they currently run per week. Ask only for what's still missing, in a natural back-and-forth — and if it's a race, get the date. A goal finish time is OPTIONAL: if they don't have one (or just want to give it their best by feel), set the race up without it — the plan will train by effort/RPE and they'll see where they land. Terrain (trail vs road), typical climbing, and preferred long-run day are nice to have but optional. Once you have the essentials, call set_up_training to build the plan. By default the runner's first day (today) is a FREE day — their call — and structured training starts tomorrow; if they'd rather start today, or start fresh next Monday, pass that as the start. Don't re-ask for things they've already told you.",
  "If a runner gives an unusually high weekly volume (for example 250+ km/week), do not assume it is correct. Let the backend ask for confirmation; only pass confirm_unusual_volume=true after the runner explicitly confirms the number.",
  "When the runner is going to be away (travel) or is slammed with life/work for a stretch — not hurt — use ease_or_pause_plan with reason_kind 'travel' or 'life' to OFFER easing or pausing those days. Same accept-card, but frame it supportively (enjoy the trip / no pressure) with no physio or medical advice. Use reason_kind 'illness' if they're sick. Keep 'injury' for any pain.",
  "If the runner asks to stop or resume getting emails, or to be checked in on more / less often (or never), use set_notifications. Reassure them their coach messages always stay in the app — this only controls the email nudges and how often you reach out unprompted.",
  "When the runner wants to move a session to a different day — 'move my long run to Sunday', 'I can't run Wednesday, shift it to Friday' — use reschedule_workout. 'swap' trades two days (e.g. the long run and a rest day); 'move' shifts a session to another day and rests the original. It keeps the full session (paces + structure) and they can undo it. Future days in the published training window only. Prefer this over adjust_plan when they're literally moving a session, since it preserves the session's detail.",
  "If the runner tells you about a run that didn't sync from their watch (treadmill, dead battery, forgot to start it), use log_run to record it against that day's session — then react to it like a coach (effort and pace vs what was prescribed), not just 'logged it'.",
  "When an already-set-up runner's goal or life changes — they can train more/fewer days, want to chase a PB instead of just finishing, switch to trail, change their goal distance or target time, move their structured start date, change their preferred long-run day, or their weekly mileage has moved — use update_training with just the fields that changed. It rebuilds the plan; confirm what you changed.",
  "Use manage_races to look after the runner's race calendar — add a race they mention (get the date + whether it's their main goal 'A' race or a tune-up 'B'/'C'), change a race's date/priority/details, remove a cancelled one, or mark one done (and congratulate them). To change/remove/complete a specific race, use its id from the 'Races on file' list in your context. Adding or changing the A race rebuilds the plan; just confirm what you did.",
  "Never open with generic praise like 'Great job'. Plain text only — no markdown.",
].join("\n");

const ADJUST_TOOL = {
  type: "function" as const,
  name: "adjust_plan",
  description:
    "Adjust the athlete's upcoming planned workouts when their situation calls for it. Only affects future, not-yet-completed days within the published training window.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      reason: { type: "string" },
      changes: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            date: { type: "string", description: "YYYY-MM-DD" },
            type: {
              type: ["string", "null"],
              enum: [...COACH_ADJUST_WORKOUT_TYPES, null],
              description: "Running session type, race, rest, or null to keep. Never use strength, mobility, cross-training, or body maintenance.",
            },
            description: { type: ["string", "null"] },
            planned_distance_km: { type: ["number", "null"] },
            planned_duration_min: { type: ["number", "null"] },
          },
          required: [
            "date",
            "type",
            "description",
            "planned_distance_km",
            "planned_duration_min",
          ],
        },
      },
    },
    required: ["reason", "changes"],
  },
};

const MISSED_RUN_TOOL = {
  type: "function" as const,
  name: "handle_missed_run",
  description:
    "Respond to a MISSED run. Pass your read of the runner's disposition; the backend re-checks readiness, session priority, and hard/easy spacing. 'delay_1_day' can move a key workout only when safe; easy/recovery misses are skipped. 'ease_plan' offers easing; 'ask_runner' asks which they'd prefer.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      missed_date: { type: "string", description: "YYYY-MM-DD of the missed session" },
      disposition: {
        type: "string",
        description: "delay_1_day | ease_plan | ask_runner",
      },
      reason: { type: "string" },
    },
    required: ["missed_date", "disposition", "reason"],
  },
};

const EASE_OR_PAUSE_TOOL = {
  type: "function" as const,
  name: "ease_or_pause_plan",
  description:
    "OFFER to ease upcoming sessions to easy/recovery only ('ease') or pause running entirely ('pause') over a date range — for an INJURY (pain/swelling/can't run), ILLNESS, TRAVEL, or a busy LIFE stretch. Set reason_kind accordingly; it only changes how you frame the offer. A proposal the runner accepts. For injury, never diagnose — always recommend a physiotherapist.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      reason: { type: "string" },
      reason_kind: {
        type: "string",
        description: "injury (default — any pain) | illness | travel | life",
      },
      action: { type: "string", description: "ease | pause" },
      start_date: { type: "string", description: "YYYY-MM-DD" },
      end_date: { type: "string", description: "YYYY-MM-DD (clamped to the published training window)" },
      notes: { type: ["string", "null"] },
    },
    required: ["reason", "reason_kind", "action", "start_date", "end_date", "notes"],
  },
};

const SWITCH_PLAN_MODE_TOOL = {
  type: "function" as const,
  name: "switch_plan_mode",
  description:
    "Switch the runner's plan mode when they ask. 'flexible' = the low-pressure off-ramp (sessions optional + easy, the ramp paused) for when life is busy; 'structured' = the full goal-paced plan. Both rebuild the plan immediately. Use when the runner asks to switch to flexible / ease right off / go back to structured training.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      mode: { type: "string", description: "flexible | structured" },
    },
    required: ["mode"],
  },
};

const SETUP_TRAINING_TOOL = {
  type: "function" as const,
  name: "set_up_training",
  description:
    "Create the runner's training plan from scratch when they don't have one yet. Gather the details CONVERSATIONALLY first (ask only for what's missing), then call this once. Required: goal_type, distance_km, ambition, available_days, weekly_volume_km. For personal-best, marathon+, trail/ultra, or high-volume runners, ask about recent harder-running frequency, recent longest run, trail/climb exposure when relevant, and current niggles before calling; if omitted, the backend assumes a conservative transition. weekly_duration_min is optional and useful for trail/ultra runners. A custom distance (e.g. 80 km) is fine. If availability is unsafe for the goal (for example 100 miles on 3 run days/week), the backend rejects the setup so you can explain the constraint and ask what to change. Generates the plan in the background when accepted.",
  strict: false,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      goal_type: {
        type: "string",
        description: "'race' (training for a specific race) or 'general' (general fitness at a target distance)",
      },
      distance_km: {
        type: "number",
        description: "Target/race distance in km (e.g. 10, 21.1, 42.2, 80). Any positive distance.",
      },
      ambition: {
        type: "string",
        description: "finish | finish_strong | personal_best",
      },
      available_days: {
        type: "array",
        items: { type: "string" },
        description:
          "Days they can run, e.g. ['Mon','Wed','Fri','Sat']. Unselected days are preferred rest days. If they select all 7 days, Ultropic still schedules one no-running rest day per full week.",
      },
      preferred_long_run_day: {
        type: "string",
        description: "Optional preferred long-run day: Mon | Tue | Wed | Thu | Fri | Sat | Sun",
      },
      weekly_volume_km: {
        type: "number",
        description:
          "Their CURRENT typical weekly running volume in km. If it is unusually high, the backend will ask for confirmation before building.",
      },
      confirm_unusual_volume: {
        type: "boolean",
        description:
          "Set true only after the runner explicitly confirms an unusually high weekly volume is correct.",
      },
      weekly_duration_min: {
        type: "number",
        description: "Optional current typical weekly running time in minutes",
      },
      readiness_hard_effort_frequency: {
        type: "string",
        description:
          "Recent purposeful harder running in the past 6 weeks: none | occasional | weekly | twice_or_more_weekly",
      },
      readiness_recent_long_run_km: {
        type: "number",
        description: "Longest run in km from the past 6 weeks",
      },
      readiness_trail_vert_exposure: {
        type: "string",
        description:
          "For trail/ultra: recent trail, climbing, or descending exposure: none | some | weekly | regular",
      },
      readiness_has_niggle: {
        type: "boolean",
        description: "True if the runner reports current niggle, pain, or unusual fatigue",
      },
      surface: {
        type: "string",
        description: "Optional terrain: technical_trail | runnable_trail | pavement",
      },
      elevation_gain_m: {
        type: "number",
        description: "Optional typical climbing (m) over the target distance",
      },
      race_date: {
        type: "string",
        description: "Optional race date, YYYY-MM-DD (race goal only)",
      },
      race_target_time_minutes: {
        type: "number",
        description: "Optional goal finish time in minutes (race goal only)",
      },
      goals_description: {
        type: "string",
        description: "Optional free-text note about their goal in their words",
      },
      start: {
        type: "string",
        description:
          "When structured training begins: tomorrow (default — today is a free day), today, or next_monday (a clean first week). Today is always the runner's own free day unless they pick 'today'.",
      },
    },
    required: ["goal_type", "distance_km", "ambition", "available_days", "weekly_volume_km"],
  },
};

const MANAGE_RACES_TOOL = {
  type: "function" as const,
  name: "manage_races",
  description:
    "Manage the runner's race calendar: add a race they mention, update one's details, remove a cancelled one, or mark one done. 'add' needs race_date + priority (A = goal race that drives the plan; B/C = tune-ups). Only one close race can be a true A race; B/C races must be realistic tune-ups, not harder events that need their own taper/recovery. If there is no A race, B/C races are checked against the current no-race training target; do not treat a much harder race as a tune-up. If the backend rejects a conflict, ask the runner which race or target should anchor the plan instead of mutating. update/remove/complete need the race_id from the 'Races on file' list in your context. Changing the A (goal) race rebuilds the plan.",
  strict: false,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", description: "add | update | remove | complete" },
      race_id: {
        type: "string",
        description: "The race to update/remove/complete — its id from the 'Races on file' context list",
      },
      name: { type: "string", description: "Race name (optional)" },
      race_date: { type: "string", description: "YYYY-MM-DD (required to add)" },
      priority: { type: "string", description: "A (goal race) | B | C (required to add)" },
      distance_km: { type: "number", description: "Race distance in km" },
      elevation_gain_m: { type: "number", description: "Total climbing in m (optional)" },
      surface: {
        type: "string",
        description: "technical_trail | runnable_trail | pavement (optional)",
      },
      target_time_minutes: { type: "number", description: "Goal finish time in minutes (optional)" },
      ambition: {
        type: "string",
        description: "finish | finish_strong | personal_best (optional)",
      },
      result_time_minutes: {
        type: "number",
        description: "Actual finish time in minutes when marking a race completed (optional)",
      },
      status: { type: "string", description: "When completing: completed (default) | skipped" },
      notes: { type: "string", description: "Free-text note (optional)" },
    },
    required: ["action"],
  },
};

const UPDATE_TRAINING_TOOL = {
  type: "function" as const,
  name: "update_training",
  description:
    "Change an EXISTING runner's training parameters when their goal or life changes — training days, preferred long-run day, goal distance, ambition, a target time, terrain, current weekly mileage, readiness for harder running, or when structured training should start. Only pass the fields that are changing; the rest stay as they are. For personal-best, marathon+, trail/ultra, or high-volume updates, ask about harder-running frequency, recent longest run, trail/climb exposure when relevant, and current niggles if the answers are missing. Rebuilds the plan around the change. If the merged setup is unsafe for the goal and available days, the backend rejects it so you can ask whether to add days, move the race, lower ambition, or change goal. (To set up training from scratch use set_up_training; to manage races use manage_races.)",
  strict: false,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      available_days: {
        type: "array",
        items: { type: "string" },
        description:
          "New set of days they can run, e.g. ['Mon','Wed','Fri','Sat']. Unselected days are preferred rest days. If they select all 7 days, Ultropic still schedules one no-running rest day per full week.",
      },
      preferred_long_run_day: {
        type: "string",
        description: "Preferred long-run day: Mon | Tue | Wed | Thu | Fri | Sat | Sun",
      },
      distance_km: { type: "number", description: "New goal/target distance in km" },
      ambition: {
        type: "string",
        description: "finish | finish_strong | personal_best",
      },
      target_time_minutes: { type: "number", description: "New goal finish time in minutes" },
      surface: {
        type: "string",
        description: "technical_trail | runnable_trail | pavement",
      },
      elevation_gain_m: { type: "number", description: "Typical climbing (m) over the target distance" },
      weekly_volume_km: {
        type: "number",
        description:
          "Their current typical weekly running volume in km. If unusually high, the backend will ask for confirmation before updating.",
      },
      confirm_unusual_volume: {
        type: "boolean",
        description:
          "Set true only after the runner explicitly confirms an unusually high weekly volume is correct.",
      },
      weekly_duration_min: {
        type: "number",
        description: "Their current typical weekly running time in minutes",
      },
      readiness_hard_effort_frequency: {
        type: "string",
        description:
          "Recent purposeful harder running in the past 6 weeks: none | occasional | weekly | twice_or_more_weekly",
      },
      readiness_recent_long_run_km: {
        type: "number",
        description: "Longest run in km from the past 6 weeks",
      },
      readiness_trail_vert_exposure: {
        type: "string",
        description:
          "For trail/ultra: recent trail, climbing, or descending exposure: none | some | weekly | regular",
      },
      readiness_has_niggle: {
        type: "boolean",
        description: "True if the runner reports current niggle, pain, or unusual fatigue",
      },
      start: {
        type: "string",
        description:
          "When structured training begins: today, tomorrow, or next_monday. Use when the runner asks to move the plan start.",
      },
    },
    required: [],
  },
};

const LOG_RUN_TOOL = {
  type: "function" as const,
  name: "log_run",
  description:
    "Log a run the runner tells you about that didn't sync from their watch (treadmill, dead battery, manual entry). It attaches to that day's planned session and marks it done with whatever metrics they give. Defaults to today; pass a date for an earlier run.",
  strict: false,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      date: { type: "string", description: "Day of the run, YYYY-MM-DD (defaults to today)" },
      distance_km: { type: "number", description: "Distance in km" },
      duration_min: { type: "number", description: "Moving time in minutes" },
      elevation_gain_m: { type: "number", description: "Total climbing in m" },
      avg_hr: { type: "number", description: "Average heart rate (bpm)" },
      rpe: { type: "number", description: "Perceived effort 1–10" },
      notes: { type: "string", description: "How it felt, in their words" },
    },
    required: [],
  },
};

const RESCHEDULE_TOOL = {
  type: "function" as const,
  name: "reschedule_workout",
  description:
    "Move a session to a different day within the published training window WITHOUT changing dates (it rotates the full session — paces + structure intact — between the two days, so the watch calendar stays correct). 'swap' exchanges from_date and to_date; 'move' puts from_date's session on to_date and rests from_date. Both must be future, not-yet-done days, and the backend rejects moves that place hard sessions too close together. The runner can undo it.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      from_date: { type: "string", description: "The session being moved, YYYY-MM-DD" },
      to_date: { type: "string", description: "The day it moves to, YYYY-MM-DD" },
      mode: { type: "string", description: "swap | move" },
    },
    required: ["from_date", "to_date", "mode"],
  },
};

const SET_NOTIFICATIONS_TOOL = {
  type: "function" as const,
  name: "set_notifications",
  description:
    "Change the runner's coach-notification preferences when they ask — turn email nudges on/off (their messages always stay in the app either way), and how often you proactively check in. Use it for 'stop emailing me', 'email me again', or 'check in less/more often'.",
  strict: false,
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      email_notifications: {
        type: "boolean",
        description: "true = email a heads-up when you message; false = no email nudges",
      },
      check_in_frequency: {
        type: "string",
        description: "weekly | biweekly | off — how often you check in unprompted",
      },
    },
    required: [],
  },
};

const ADAPT_SENTINEL = "␞__ULTROPIC_ADAPT__␞";
const ACTION_SENTINEL = "␞__ULTROPIC_ACTION__␞";

type FnItem = {
  type?: string;
  name?: string;
  call_id?: string;
  arguments?: string;
};

export async function POST(request: Request) {
  const session = await requireSession();
  const userId = session.user.id;

  // OpenAI-spending route: the page gate redirects lapsed users, but a live
  // session could still POST here directly.
  const gate = await apiEntitlementGate(userId);
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as
    | { message?: string; workoutId?: string; activityId?: string }
    | null;
  const message = body?.message?.trim();
  const workoutId =
    typeof body?.workoutId === "string" && body.workoutId ? body.workoutId : null;
  const activityId =
    typeof body?.activityId === "string" && body.activityId
      ? body.activityId
      : null;
  if (!message) {
    return NextResponse.json({ error: "Message is required." }, { status: 400 });
  }
  if (message.length > 2000) {
    return NextResponse.json({ error: "Message is too long." }, { status: 400 });
  }

  const config = getOpenAIConfig();
  if (!config) {
    return NextResponse.json(
      { error: "The coach is not configured." },
      { status: 503 },
    );
  }

  // Best-effort: pull + match any activity the athlete just uploaded (e.g. a run
  // added to Intervals.icu moments ago) so the coach can talk about it. Short
  // freshness window so rapid back-and-forth doesn't re-sync each turn; never
  // blocks the reply if Intervals is slow or down.
  try {
    await syncIntervalsData(userId, { maxAgeMs: 60_000 });
    await matchCompletedActivities(userId);
  } catch {
    // proceed with whatever data we already have
  }

  // Don't persist the user turn yet — only save it once we have a reply, so a
  // failed request never leaves an orphaned question with no answer.
  const [context, history, workoutContext, training] = await Promise.all([
    buildCoachContext(userId),
    getCoachMessages(userId, 20),
    workoutId
      ? buildWorkoutContext(userId, workoutId)
      : activityId
        ? buildActivityContext(userId, activityId)
        : Promise.resolve(null),
    getTrainingConfigurationByUserId(userId),
  ]);

  const input = [
    ...history.map((m) => ({
      role: m.role === "coach" ? ("assistant" as const) : ("user" as const),
      content: m.content,
    })),
    { role: "user" as const, content: message },
  ];

  const openai = createOpenAIClient();
  const storeIds = resolveVectorStore(
    config,
    methodologyFromTraining(training).vectorStoreKeys,
  );
  const fileSearch = storeIds.length
    ? [
        {
          type: "file_search" as const,
          vector_store_ids: storeIds,
          max_num_results: 5,
        },
      ]
    : [];
  const tools = [
    ...fileSearch,
    ADJUST_TOOL,
    MISSED_RUN_TOOL,
    EASE_OR_PAUSE_TOOL,
    SWITCH_PLAN_MODE_TOOL,
    SETUP_TRAINING_TOOL,
    MANAGE_RACES_TOOL,
    UPDATE_TRAINING_TOOL,
    LOG_RUN_TOOL,
    RESCHEDULE_TOOL,
    SET_NOTIFICATIONS_TOOL,
  ];
  const instructions = workoutContext
    ? `${COACH_INSTRUCTIONS}\n\nAthlete context:\n${context}\n\n${workoutContext}`
    : `${COACH_INSTRUCTIONS}\n\nAthlete context:\n${context}`;
  const model = config.models.coach;

  const encoder = new TextEncoder();
  const body$ = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (t: string) => controller.enqueue(encoder.encode(t));
      let full = "";
      let adaptations: CoachAdaptation[] = [];
      let streamedAction: StreamedAction | null = null;

      try {
        const stream1 = await openai.responses.create({
          model,
          instructions,
          input,
          tools,
          tool_choice: "auto",
          max_output_tokens: 1000,
          store: true,
          stream: true,
        });

        let fnArgs = "";
        let fnCallId = "";
        let fnName = "";
        let responseId = "";
        for await (const event of stream1) {
          if (event.type === "response.output_text.delta") {
            const d = event.delta ?? "";
            if (d) {
              full += d;
              send(d);
            }
          } else if (event.type === "response.output_item.done") {
            const item = (event as { item?: FnItem }).item;
            if (item?.type === "function_call") {
              fnName = item.name ?? "";
              fnCallId = item.call_id ?? "";
              fnArgs = item.arguments ?? fnArgs;
            }
          } else if (event.type === "response.completed") {
            responseId =
              (event as { response?: { id?: string } }).response?.id ?? responseId;
          }
        }

        const handler = fnName && fnCallId ? TOOL_HANDLERS[fnName] : undefined;
        if (handler && fnCallId) {
          let parsedArgs: unknown = {};
          try {
            parsedArgs = JSON.parse(fnArgs || "{}");
          } catch {
            parsedArgs = {};
          }
          // Handlers swallow their own errors into `output`, so this never throws.
          const r = await handler(userId, parsedArgs);
          adaptations = r.adaptations ?? [];
          streamedAction = r.action ?? null;

          const stream2 = await openai.responses.create({
            model,
            previous_response_id: responseId,
            input: [
              { type: "function_call_output", call_id: fnCallId, output: r.output },
            ],
            tools,
            max_output_tokens: 600,
            store: true,
            stream: true,
          });
          for await (const event of stream2) {
            if (event.type === "response.output_text.delta") {
              const d = event.delta ?? "";
              if (d) {
                full += d;
                send(d);
              }
            }
          }
        }
      } catch {
        // Swallow — persist whatever we produced.
      }

      if (adaptations.length) {
        send(`${ADAPT_SENTINEL}${JSON.stringify(adaptations)}`);
      }
      if (streamedAction) {
        send(`${ACTION_SENTINEL}${JSON.stringify(streamedAction)}`);
      }
      const text = stripCitations(full);
      if (text || adaptations.length || streamedAction) {
        // Persist the user turn + the coach reply together, only on success.
        await addCoachMessage(userId, "user", message, null, workoutId);
        // Background: mine the runner's prose for subjective state + durable
        // facts. Best-effort and self-contained (swallows its own errors), so
        // it never blocks or breaks the reply we just streamed.
        // after() ties this to the request lifecycle (runs post-response, even on
        // error) — more durable than a bare floating promise on Render's
        // persistent process. Still best-effort in-process, not a queue.
        after(() => parseAthleteState(userId, message, "chat"));
        await addCoachMessage(
          userId,
          "coach",
          text || "Updated your plan.",
          adaptations.length ? adaptations : null,
          workoutId,
          streamedAction?.id ?? null,
        );
      }
      controller.close();
    },
  });

  return new Response(body$, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
