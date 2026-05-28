export type OpenAIConfig = {
  apiKey: string;
};

export function getOpenAIConfig(): OpenAIConfig | null {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return null;
  }

  return { apiKey };
}

export function requireOpenAIConfig() {
  const config = getOpenAIConfig();

  if (!config) {
    throw new Error("OpenAI is not configured. Set OPENAI_API_KEY.");
  }

  return config;
}
