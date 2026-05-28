import OpenAI from "openai";

import { requireOpenAIConfig } from "@/lib/openai/config";

export function createOpenAIClient() {
  const config = requireOpenAIConfig();
  return new OpenAI({ apiKey: config.apiKey });
}
