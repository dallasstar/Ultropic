// The training books, each its own vector store so retrieval for a 5K road plan
// can't pull ultra chunks (inter-book bleed is impossible by construction).
export type BookKey = "koop" | "pfitzingerAM" | "pfitzingerFRR";

// The four LLM surfaces. Each can run a different model (e.g. a stronger model
// for the runner-facing window detailer, mini for the rest) via OPENAI_MODEL_*,
// each defaulting to the shared OPENAI_TRAINING_PLAN_MODEL.
export type ModelSurface = "macro" | "window" | "feedback" | "coach";

export type OpenAIConfig = {
  apiKey: string;
  // The shared default model (back-compat). Per-surface models live in `models`.
  trainingPlanModel: string;
  models: Record<ModelSurface, string>;
  // Legacy single store (today: Koop). Retained as the fallback every per-book
  // key resolves to until its dedicated store is provisioned — so this ships
  // DARK: behaviour is unchanged until the OPENAI_VS_* env vars are set.
  bookVectorStoreId: string | null;
  bookVectorStores: Record<BookKey, string | null>;
};

export function getOpenAIConfig(): OpenAIConfig | null {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return null;
  }

  const legacy = process.env.OPENAI_BOOK_VECTOR_STORE_ID ?? null;
  const baseModel = process.env.OPENAI_TRAINING_PLAN_MODEL ?? "gpt-5.4-mini";

  return {
    apiKey,
    trainingPlanModel: baseModel,
    models: {
      macro: process.env.OPENAI_MODEL_MACRO ?? baseModel,
      window: process.env.OPENAI_MODEL_WINDOW ?? baseModel,
      feedback: process.env.OPENAI_MODEL_FEEDBACK ?? baseModel,
      coach: process.env.OPENAI_MODEL_COACH ?? baseModel,
    },
    bookVectorStoreId: legacy,
    bookVectorStores: {
      koop: process.env.OPENAI_VS_KOOP ?? legacy,
      pfitzingerAM: process.env.OPENAI_VS_PFITZINGER_AM ?? legacy,
      pfitzingerFRR: process.env.OPENAI_VS_PFITZINGER_FRR ?? legacy,
    },
  };
}

export function requireOpenAIConfig() {
  const config = getOpenAIConfig();

  if (!config) {
    throw new Error("OpenAI is not configured. Set OPENAI_API_KEY.");
  }

  return config;
}

// Warn at most once per key per process so under-provisioning is visible in
// logs without spamming.
const auditedFallbacks = new Set<string>();

const ENV_FOR_KEY: Record<BookKey, string> = {
  koop: "OPENAI_VS_KOOP",
  pfitzingerAM: "OPENAI_VS_PFITZINGER_AM",
  pfitzingerFRR: "OPENAI_VS_PFITZINGER_FRR",
};

/**
 * Resolve a methodology's wanted book stores to concrete vector-store ids
 * (deduped, nulls dropped). Each key falls back to the legacy store, so a
 * not-yet-provisioned book silently uses Koop — but we LOG that the dedicated
 * store is missing, so staging surfaces the exact "a road plan still got Koop"
 * case before it matters in prod.
 */
export function resolveVectorStore(
  config: OpenAIConfig,
  keys: BookKey[],
): string[] {
  const ids: string[] = [];
  for (const key of keys) {
    const id = config.bookVectorStores[key];
    if (!id) continue;
    // A non-koop book that resolved to the legacy (Koop) store means its
    // dedicated store isn't provisioned yet.
    if (key !== "koop" && id === config.bookVectorStoreId) {
      if (!auditedFallbacks.has(key)) {
        auditedFallbacks.add(key);
        console.warn(
          `[methodology] vector store for "${key}" is not provisioned (${ENV_FOR_KEY[key]}); falling back to the legacy Koop store. Plans for this methodology are not yet book-grounded.`,
        );
      }
    }
    ids.push(id);
  }
  return [...new Set(ids)];
}
