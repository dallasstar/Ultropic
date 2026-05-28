export type OpenAIConfig = {
  apiKey: string;
  trainingPlanModel: string;
  bookVectorStoreId: string | null;
};

export function getOpenAIConfig(): OpenAIConfig | null {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return null;
  }

  return {
    apiKey,
    trainingPlanModel: process.env.OPENAI_TRAINING_PLAN_MODEL ?? "gpt-5.4-mini",
    bookVectorStoreId: process.env.OPENAI_BOOK_VECTOR_STORE_ID ?? null,
  };
}

export function requireOpenAIConfig() {
  const config = getOpenAIConfig();

  if (!config) {
    throw new Error("OpenAI is not configured. Set OPENAI_API_KEY.");
  }

  return config;
}
