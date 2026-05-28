import { NextResponse } from "next/server";

import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig } from "@/lib/openai/config";
import { getSession } from "@/lib/session";

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const config = getOpenAIConfig();
  if (!config) {
    return NextResponse.json({
      configured: false,
      clientReady: false,
    });
  }

  createOpenAIClient();

  return NextResponse.json({
    configured: true,
    clientReady: true,
  });
}
