// Phase 3 — parse runner PROSE (coach-chat messages, run feedback) into
// structured athlete_daily_state + durable athlete_memory. We never ask the
// runner to fill a form: they talk, we listen. This is a cheap, best-effort
// background extraction — it must never throw into the caller and never invents
// a signal the runner didn't actually give (every field defaults to null).

import { createHash } from "node:crypto";

import {
  setAthleteMemory,
  upsertDailyState,
  type DailyStateInput,
  type MemoryKind,
} from "@/lib/coach/agent";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig } from "@/lib/openai/config";
import { todayInTimeZone } from "@/lib/time";

function hashUserId(userId: string) {
  return createHash("sha256").update(userId).digest("hex");
}

const MEMORY_KINDS: MemoryKind[] = [
  "fact",
  "preference",
  "constraint",
  "injury",
  "gear",
  "route",
];

// Tri-state buckets we clamp the model's free text into, so the DB stays clean
// and the proactive-offer detector can match on stable values.
const LEVELS = ["low", "normal", "high"] as const;
const TRAJECTORIES = ["improving", "steady", "worsening"] as const;
const FATIGUE_TYPES = ["muscular", "systemic", "mental"] as const;
const SLEEP_QUALITIES = ["good", "ok", "poor"] as const;
const INJURY_SEVERITIES = ["mild", "moderate", "severe"] as const;

function clamp<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

const STATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    sleep_hours: { type: ["number", "null"] },
    sleep_quality: { type: ["string", "null"], description: "good | ok | poor" },
    soreness: {
      type: ["string", "null"],
      description: "Where/how sore, e.g. 'calves, mild' — null if not mentioned",
    },
    fatigue_level: { type: ["string", "null"], description: "low | normal | high" },
    fatigue_trajectory: {
      type: ["string", "null"],
      description: "improving | steady | worsening",
    },
    fatigue_type: {
      type: ["string", "null"],
      description: "muscular | systemic | mental",
    },
    work_stress: { type: ["string", "null"], description: "low | normal | high" },
    motivation: { type: ["string", "null"], description: "low | normal | high" },
    rpe: {
      type: ["string", "null"],
      description: "Self-reported 0-10 effort if the runner gives one",
    },
    fueling: {
      type: ["string", "null"],
      description: "Anything about eating/drinking/gut, e.g. 'skipped breakfast'",
    },
    injury_severity: {
      type: ["string", "null"],
      description:
        "null UNLESS the runner reports SHARP/localised pain, swelling, a joint giving way, or being unable to run (e.g. 'sharp knee pain on descents', 'swollen ankle, can't run'). mild | moderate | severe. NOT for normal diffuse muscle soreness after a hard or long run — that is 'soreness', not an injury.",
    },
    memory_facts: {
      type: "array",
      description:
        "Durable facts worth remembering across sessions (NOT today's transient state). Empty if none.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: {
            type: "string",
            description: "short stable slug, e.g. 'treadmill-access'",
          },
          value: { type: "string" },
          kind: {
            type: "string",
            description:
              "fact | preference | constraint | injury | gear | route",
          },
        },
        required: ["key", "value", "kind"],
      },
    },
  },
  required: [
    "sleep_hours",
    "sleep_quality",
    "soreness",
    "fatigue_level",
    "fatigue_trajectory",
    "fatigue_type",
    "work_stress",
    "motivation",
    "rpe",
    "fueling",
    "injury_severity",
    "memory_facts",
  ],
} as const;

type ParsedState = {
  sleep_hours: number | null;
  sleep_quality: string | null;
  soreness: string | null;
  fatigue_level: string | null;
  fatigue_trajectory: string | null;
  fatigue_type: string | null;
  work_stress: string | null;
  motivation: string | null;
  rpe: string | null;
  fueling: string | null;
  injury_severity: string | null;
  memory_facts: { key: string; value: string; kind: string }[];
};

function hasStateSignal(s: DailyStateInput): boolean {
  return (
    s.sleepHours != null ||
    s.sleepQuality != null ||
    s.soreness != null ||
    s.fatigueLevel != null ||
    s.fatigueTrajectory != null ||
    s.fatigueType != null ||
    s.workStress != null ||
    s.motivation != null ||
    s.rpe != null ||
    s.fueling != null ||
    s.injurySeverity != null
  );
}

/**
 * Extract subjective state + durable facts from one runner message and persist
 * them. Best-effort: returns silently on missing config, an empty/parse-failed
 * response, or any error — the coach conversation must never break because the
 * background parse hiccuped.
 */
export async function parseAthleteState(
  userId: string,
  text: string,
  source: string,
): Promise<void> {
  try {
    const trimmed = text?.trim();
    // Too short to carry a real signal ("ok", "thanks", "👍").
    if (!trimmed || trimmed.length < 8) return;

    const config = getOpenAIConfig();
    if (!config) return;

    const openai = createOpenAIClient();
    const response = await openai.responses.create({
      model: config.models.feedback,
      instructions: [
        "You extract a runner's subjective state and durable facts from their own words, for their running coach.",
        "Only record what the runner EXPLICITLY says or clearly implies about THEMSELVES. Never infer, never invent. If the message doesn't mention something, that field is null.",
        "Map sleep_quality/fatigue_level/work_stress/motivation to the buckets in each field's description. fatigue_trajectory is whether they're trending better or worse over recent days.",
        "INJURY vs SORENESS: acute SHARP/localised pain, swelling, or being unable to run reported in TODAY's message → injury_severity (transient daily state). Diffuse muscle soreness a day or two after a hard/long run is normal training (DOMS) → soreness, NOT injury_severity. A recurring niggle or injury history → a memory_fact with kind='injury' (durable), not injury_severity.",
        "memory_facts are DURABLE facts that stay true across sessions — equipment ('has a treadmill'), constraints ('no long runs on work trips'), preferences ('prefers morning runs'), recurring niggles ('left knee cranky on downhills'), or a route they like. Do NOT put today's transient mood, soreness, or sleep in memory_facts. Empty array if none.",
        "Use a short stable snake-case key for each fact. Be conservative — at most a few facts, only clear ones.",
        "Return JSON matching the schema. Plain values only.",
      ].join("\n"),
      input: [{ role: "user", content: trimmed.slice(0, 4000) }],
      text: {
        format: {
          type: "json_schema",
          name: "athlete_state",
          strict: true,
          schema: STATE_SCHEMA,
        },
      },
      max_output_tokens: 600,
      store: false,
      safety_identifier: hashUserId(userId),
    });

    let parsed: ParsedState;
    try {
      parsed = JSON.parse(response.output_text) as ParsedState;
    } catch {
      return;
    }

    const state: DailyStateInput = {
      sleepHours:
        typeof parsed.sleep_hours === "number" &&
        Number.isFinite(parsed.sleep_hours)
          ? parsed.sleep_hours
          : null,
      sleepQuality: clamp(parsed.sleep_quality, SLEEP_QUALITIES),
      soreness:
        typeof parsed.soreness === "string" && parsed.soreness.trim()
          ? parsed.soreness.trim()
          : null,
      fatigueLevel: clamp(parsed.fatigue_level, LEVELS),
      fatigueTrajectory: clamp(parsed.fatigue_trajectory, TRAJECTORIES),
      fatigueType: clamp(parsed.fatigue_type, FATIGUE_TYPES),
      workStress: clamp(parsed.work_stress, LEVELS),
      motivation: clamp(parsed.motivation, LEVELS),
      rpe:
        typeof parsed.rpe === "string" && parsed.rpe.trim()
          ? parsed.rpe.trim()
          : null,
      fueling:
        typeof parsed.fueling === "string" && parsed.fueling.trim()
          ? parsed.fueling.trim()
          : null,
      injurySeverity: clamp(parsed.injury_severity, INJURY_SEVERITIES),
    };

    const tz = await getUserTimezone(userId);
    const today = todayInTimeZone(tz);

    if (hasStateSignal(state)) {
      await upsertDailyState(userId, today, state, source, trimmed.slice(0, 2000));
    }

    const facts = Array.isArray(parsed.memory_facts)
      ? parsed.memory_facts.slice(0, 5)
      : [];
    for (const f of facts) {
      if (
        !f ||
        typeof f.key !== "string" ||
        typeof f.value !== "string" ||
        !f.key.trim() ||
        !f.value.trim()
      ) {
        continue;
      }
      const key = f.key.trim().slice(0, 80);
      const kind = clamp<MemoryKind>(f.kind, MEMORY_KINDS) ?? "fact";
      await setAthleteMemory(userId, key, f.value.trim().slice(0, 500), kind);
    }
  } catch {
    // Best-effort: never surface a parse failure to the conversation.
  }
}
