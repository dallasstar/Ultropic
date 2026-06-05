"use client";

import { useState } from "react";

export type Adaptation = { date: string; summary: string };
export type Msg = {
  id: string;
  role: "user" | "coach";
  content: string;
  adaptations?: Adaptation[] | null;
};

const ADAPT_SENTINEL = "␞__ULTROPIC_ADAPT__␞";

// Shared streaming chat state machine for the coach. Used by both the /coach
// page and the omnipresent panel. `getWorkoutId` (optional) lets the panel
// focus the exchange on a specific run; the page passes nothing (general chat).
export function useCoachChat({
  initialMessages,
  getWorkoutId,
}: {
  initialMessages: Msg[];
  getWorkoutId?: () => string | null;
}) {
  const [messages, setMessages] = useState<Msg[]>(initialMessages);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function send(text: string) {
    const message = text.trim();
    if (!message || sending) return;
    setError("");
    setInput("");
    setSending(true);

    const userMsg: Msg = { id: `u-${Date.now()}`, role: "user", content: message };
    const streamId = `c-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: streamId, role: "coach", content: "" },
    ]);

    try {
      const workoutId = getWorkoutId?.() ?? undefined;
      const res = await fetch("/api/coach/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(workoutId ? { message, workoutId } : { message }),
      });
      if (!res.ok || !res.body) {
        const payload = (await res.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(payload?.error ?? "The coach could not respond.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        const visible = acc.split(ADAPT_SENTINEL)[0];
        setMessages((prev) =>
          prev.map((m) => (m.id === streamId ? { ...m, content: visible } : m)),
        );
      }
      const [textPart, jsonPart] = acc.split(ADAPT_SENTINEL);
      let adaptations: Adaptation[] | null = null;
      if (jsonPart) {
        try {
          adaptations = JSON.parse(jsonPart) as Adaptation[];
        } catch {
          adaptations = null;
        }
      }
      if (!textPart.trim() && !adaptations?.length) {
        throw new Error("The coach did not respond. Try again.");
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamId
            ? { ...m, content: textPart.trim(), adaptations }
            : m,
        ),
      );
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.id !== streamId));
      setError(e instanceof Error ? e.message : "The coach could not respond.");
    } finally {
      setSending(false);
    }
  }

  return { messages, setMessages, input, setInput, sending, error, send };
}
