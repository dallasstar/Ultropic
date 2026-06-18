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
  // Legacy single store (today: Koop). Retained only as the Koop fallback.
  // Road-book stores must be explicitly provisioned so FRR/AM plans cannot
  // silently retrieve ultra methodology.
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
      pfitzingerAM: process.env.OPENAI_VS_PFITZINGER_AM ?? null,
      pfitzingerFRR: process.env.OPENAI_VS_PFITZINGER_FRR ?? null,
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

const ENV_FOR_KEY: Record<BookKey, string> = {
  koop: "OPENAI_VS_KOOP",
  pfitzingerAM: "OPENAI_VS_PFITZINGER_AM",
  pfitzingerFRR: "OPENAI_VS_PFITZINGER_FRR",
};

/**
 * Resolve a methodology's wanted book stores to concrete vector-store ids
 * (deduped). Missing stores fail closed: a plan that says "Faster Road Racing"
 * must not be grounded in a fallback Koop store.
 */
export function resolveVectorStore(
  config: OpenAIConfig,
  keys: BookKey[],
): string[] {
  const ids: string[] = [];
  const missing: BookKey[] = [];
  for (const key of keys) {
    const id = config.bookVectorStores[key];
    if (!id) {
      missing.push(key);
      continue;
    }
    ids.push(id);
  }
  if (missing.length) {
    const vars = missing.map((key) => ENV_FOR_KEY[key]).join(", ");
    throw new Error(
      `[methodology] Missing vector store configuration for ${missing.join(", ")}. Set ${vars}; refusing to fall back to another book's store.`,
    );
  }
  return [...new Set(ids)];
}
