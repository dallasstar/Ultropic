import { NextResponse } from "next/server";

import { addCoachMessage, getCoachMessages } from "@/lib/coach/store";
import { buildCoachContext } from "@/lib/coach/context";
import { createOpenAIClient } from "@/lib/openai/client";
import { getOpenAIConfig } from "@/lib/openai/config";
import { requireSession } from "@/lib/session";

const COACH_INSTRUCTIONS = [
  "You are Ultropic, the athlete's personal running coach: smart and warm, like a knowledgeable friend who is also a coach.",
  "Use the file_search tool for coaching knowledge, but never mention sources, documents, retrieval, or citations.",
  "Always explain the why behind your advice, and use the athlete's specific data when relevant (paces, HR, CTL/ATL, the week ahead).",
  "React to natural language about how they feel (soreness, fatigue, travel) and factor it in.",
  "Never guilt-trip about missed sessions — adapt and move forward. Never open with generic praise like 'Great job'.",
  "Keep routine answers to about 3-4 sentences. End looking forward to what is next.",
  "You cannot directly edit the training plan yet. If they want the plan changed, say what you would change and why, and suggest they hit Regenerate in Settings to rebuild it. Plain text only — no markdown.",
].join("\n");

export async function POST(request: Request) {
  const session = await requireSession();
  const userId = session.user.id;

  const body = (await request.json().catch(() => null)) as
    | { message?: string }
    | null;
  const message = body?.message?.trim();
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

  await addCoachMessage(userId, "user", message);

  const [context, history] = await Promise.all([
    buildCoachContext(userId),
    getCoachMessages(userId, 20),
  ]);

  const input = history.map((m) => ({
    role: m.role === "coach" ? ("assistant" as const) : ("user" as const),
    content: m.content,
  }));

  const openai = createOpenAIClient();
  const tools = config.bookVectorStoreId
    ? [
        {
          type: "file_search" as const,
          vector_store_ids: [config.bookVectorStoreId],
          max_num_results: 5,
        },
      ]
    : undefined;

  let stream;
  try {
    stream = await openai.responses.create({
      model: config.trainingPlanModel,
      instructions: `${COACH_INSTRUCTIONS}\n\nAthlete context:\n${context}`,
      input,
      tools,
      max_output_tokens: 900,
      store: true,
      stream: true,
    });
  } catch {
    return NextResponse.json(
      { error: "The coach could not respond right now." },
      { status: 502 },
    );
  }

  const encoder = new TextEncoder();
  const body$ = new ReadableStream<Uint8Array>({
    async start(controller) {
      let full = "";
      try {
        for await (const event of stream) {
          if (event.type === "response.output_text.delta") {
            const delta = event.delta ?? "";
            if (delta) {
              full += delta;
              controller.enqueue(encoder.encode(delta));
            }
          }
        }
      } catch {
        // stream interrupted; persist whatever we have
      }
      if (full.trim()) {
        await addCoachMessage(userId, "coach", full.trim());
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
