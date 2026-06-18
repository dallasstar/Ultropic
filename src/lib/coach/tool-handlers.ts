// Phase 4 — the coach's tool handlers. Each returns a `function_call_output`
// string (fed to the model's follow-up turn) plus, where relevant, the applied
// adaptations and a StreamedAction to surface as an Accept/Dismiss/Undo card.
// Handlers swallow their own errors into an `output` so the message route's
// dispatch never throws and the reply always streams.

import {
  applyPlanAdjustments,
  delayByRewrite,
  type ProposedChange,
} from "@/lib/coach/adapt";
import { recordCoachAction } from "@/lib/coach/agent";
import { classifyMissedRunDisposition } from "@/lib/coach/missed-run";
import { switchPlanMode } from "@/lib/coach/plan-mode";
import type { CoachAdaptation } from "@/lib/coach/store";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { todayInTimeZone, shiftDays } from "@/lib/time";
import {
  setupTraining,
  type Ambition,
  type SetupTrainingInput,
  type Surface,
} from "@/lib/training-plans/setup";
import { WINDOW_DAYS } from "@/lib/training-plans/window";

function asNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

export type StreamedAction = {
  id: string;
  tool: string;
  tier: number;
  status: "proposed" | "applied";
  reason: string | null;
};

export type ToolResult = {
  output: string;
  adaptations?: CoachAdaptation[];
  action?: StreamedAction;
};

export type ToolHandler = (userId: string, args: unknown) => Promise<ToolResult>;

function asRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" ? (args as Record<string, unknown>) : {};
}

async function handleAdjustPlan(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const changes = (Array.isArray(a.changes) ? a.changes : []) as ProposedChange[];
    const reason = typeof a.reason === "string" ? a.reason : null;
    const { adaptations, beforeSnapshot } = await applyPlanAdjustments(userId, changes);
    if (adaptations.length === 0) {
      return {
        output:
          "No changes were applicable (only future, not-yet-completed days in the next two weeks can change).",
      };
    }
    const id = await recordCoachAction(userId, {
      tool: "adjust_plan",
      tier: 1,
      status: "applied",
      reason,
      params: { changes },
      beforeSnapshot,
    });
    return {
      output: `Applied: ${adaptations.map((x) => x.summary).join("; ")}. Tell the runner what changed and why, looking ahead.`,
      adaptations,
      action: { id, tool: "adjust_plan", tier: 1, status: "applied", reason },
    };
  } catch {
    return { output: "The plan edit could not be applied; advise without changing the plan." };
  }
}

async function handleMissedRun(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const missedDate = typeof a.missed_date === "string" ? a.missed_date : "";
    const proposed = typeof a.disposition === "string" ? a.disposition : "ask_runner";
    if (!missedDate) {
      return { output: "No missed date was given; ask the runner which session they missed." };
    }

    // The deterministic classifier is the guardrail: act only when it is
    // confident AND agrees with the model; otherwise ask the runner.
    const c = await classifyMissedRunDisposition(userId, missedDate);
    const final =
      c.confidence >= 0.5 &&
      c.recommendation === proposed &&
      c.recommendation !== "ask_runner"
        ? c.recommendation
        : "ask_runner";

    if (final === "delay_1_day") {
      const { adaptations, beforeSnapshot } = await delayByRewrite(userId, missedDate, c.reason);
      if (adaptations.length === 0) {
        return {
          output:
            "Nothing upcoming to shift. Reassure the runner it's fine and carry on — no guilt.",
        };
      }
      const id = await recordCoachAction(userId, {
        tool: "handle_missed_run",
        tier: 1,
        status: "applied",
        reason: c.reason,
        params: { disposition: "delay_1_day", missedDate },
        beforeSnapshot,
      });
      return {
        output:
          "Shifted the plan forward a day so the missed session is picked up next. Tell the runner warmly that they're still on track — never guilt-trip.",
        adaptations,
        action: { id, tool: "handle_missed_run", tier: 1, status: "applied", reason: c.reason },
      };
    }

    if (final === "ease_plan") {
      const tz = await getUserTimezone(userId);
      const today = todayInTimeZone(tz);
      const endDate = shiftDays(today, 6);
      const id = await recordCoachAction(userId, {
        tool: "handle_missed_run",
        tier: 2,
        status: "proposed",
        reason: c.reason,
        params: { disposition: "ease_plan", mode: "quality_to_easy", startDate: today, endDate },
      });
      return {
        output:
          "Offer to ease the coming week (quality turns into easy running) — this is a PROPOSAL the runner accepts, so tell them what you can do and let them choose. No guilt.",
        action: { id, tool: "handle_missed_run", tier: 2, status: "proposed", reason: c.reason },
      };
    }

    // ask_runner — no mutation, no card; the coach simply asks.
    return {
      output:
        "Ask the runner warmly whether they'd like to make this run up (and stay on plan) or ease off for a bit — and change nothing until they answer. Never guilt-trip.",
    };
  } catch {
    return { output: "Couldn't assess the missed run; just ask the runner how they'd like to handle it." };
  }
}

async function handleEaseOrPause(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const action = a.action === "pause" ? "pause" : "ease";
    const reason = typeof a.reason === "string" ? a.reason : null;
    const tz = await getUserTimezone(userId);
    const today = todayInTimeZone(tz);
    const windowEnd = shiftDays(today, WINDOW_DAYS - 1);
    const startRaw = typeof a.start_date === "string" ? a.start_date : today;
    const endRaw = typeof a.end_date === "string" ? a.end_date : windowEnd;
    const startDate = startRaw < today ? today : startRaw;
    const endDate = endRaw > windowEnd ? windowEnd : endRaw;

    const id = await recordCoachAction(userId, {
      tool: "ease_or_pause_plan",
      tier: 2,
      status: "proposed",
      reason,
      params: { action, startDate, endDate, reason },
    });
    return {
      output:
        "This is an OFFER the runner accepts. Acknowledge their pain calmly without alarm, say you can " +
        (action === "pause" ? "pause running" : "ease the sessions to easy/recovery only") +
        " for that stretch, and ALWAYS recommend they see a physiotherapist for a proper assessment and return-to-run plan. Do NOT diagnose, name a condition, or prescribe rehab.",
      action: { id, tool: "ease_or_pause_plan", tier: 2, status: "proposed", reason },
    };
  } catch {
    return {
      output:
        "Acknowledge the pain, suggest easing off, and recommend seeing a physiotherapist — do not diagnose.",
    };
  }
}

async function handleSwitchPlanMode(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const mode =
      a.mode === "flexible" ? "flexible" : a.mode === "structured" ? "structured" : null;
    if (!mode) {
      return { output: "Ask the runner whether they'd like flexible or structured mode." };
    }
    const result = await switchPlanMode(userId, mode);
    if (!result.ok) {
      return {
        output: `Couldn't switch modes (${result.error}). Tell the runner to finish setting up their training first.`,
      };
    }
    if (result.unchanged) {
      return { output: `The runner is already in ${mode} mode — acknowledge warmly, nothing to change.` };
    }
    // Applied immediately + plan rebuilding; no Accept/Dismiss card (it's done).
    return {
      output:
        `Switched the runner to ${mode} mode and started rebuilding their plan. ` +
        (mode === "flexible"
          ? "Reassure them sessions are now optional and easy with zero pressure — they can switch back any time."
          : "Tell them you've rebuilt the goal-paced structured plan.") +
        " Tell them it's done.",
    };
  } catch {
    return { output: "Couldn't switch the plan mode; suggest the runner use the toggle on their dashboard." };
  }
}

async function handleSetupTraining(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const raceDate =
      typeof a.race_date === "string" && a.race_date.trim() ? a.race_date.trim() : null;
    // A date implies a race goal; otherwise honour the explicit goal_type.
    const goalType: "race" | "general" =
      a.goal_type === "race" || raceDate ? "race" : "general";
    const distanceKm = asNumber(a.distance_km) ?? 0;
    const availableDays = Array.isArray(a.available_days)
      ? a.available_days.filter((d): d is string => typeof d === "string")
      : [];

    const input: SetupTrainingInput = {
      goalType,
      priorityRaceDistanceKm: distanceKm,
      ambition: a.ambition as Ambition,
      availableDays,
      weeklyVolumeKm: asNumber(a.weekly_volume_km),
      surface: (a.surface as Surface) ?? null,
      elevationGainM: asNumber(a.elevation_gain_m),
      goalsDescription:
        typeof a.goals_description === "string" ? a.goals_description : null,
      // For a race goal the target distance IS the race distance.
      raceDistanceKm: goalType === "race" ? distanceKm : null,
      raceTargetTimeMinutes: asNumber(a.race_target_time_minutes),
      raceDate,
    };

    const result = await setupTraining(userId, input);
    if (!result.ok) {
      return {
        output: `Couldn't set up training yet (${result.error}) — ask the runner for that missing detail and call set_up_training again. Do NOT claim it's done.`,
      };
    }
    return {
      output:
        "Training is set up and the plan is generating now. Warmly confirm to the runner that you've built their plan and it'll appear on their dashboard in a minute or two, and that you'll keep adapting it as they run. Briefly recap the goal you set up so they can correct anything.",
    };
  } catch {
    return {
      output:
        "Couldn't set up the training just now — apologise and suggest they try the quick setup on their dashboard.",
    };
  }
}

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  adjust_plan: handleAdjustPlan,
  handle_missed_run: handleMissedRun,
  ease_or_pause_plan: handleEaseOrPause,
  switch_plan_mode: handleSwitchPlanMode,
  set_up_training: handleSetupTraining,
};
