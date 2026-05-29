"use client";

import { useEffect, useRef, useState } from "react";

type Msg = { id: string; role: "user" | "coach"; content: string };

const EXAMPLES = [
  "Should I race the 10km event next weekend?",
  "I'm travelling to KL this week — can you adjust?",
  "My knee is a bit sore after today's run",
];

export default function CoachClient({
  initialMessages,
}: {
  initialMessages: Msg[];
}) {
  const [messages, setMessages] = useState<Msg[]>(initialMessages);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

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
      const res = await fetch("/api/coach/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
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
        setMessages((prev) =>
          prev.map((m) => (m.id === streamId ? { ...m, content: acc } : m)),
        );
      }
      if (!acc.trim()) {
        throw new Error("The coach did not respond. Try again.");
      }
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.id !== streamId));
      setError(e instanceof Error ? e.message : "The coach could not respond.");
    } finally {
      setSending(false);
    }
  }

  const hasMessages = messages.length > 0;

  return (
    <div className="coach-view">
      <header className="top">
        <h1>Coach</h1>
        <p className="meta">
          Ask about your plan, how you feel, or race-day strategy. Your coach
          knows your training.
        </p>
      </header>

      <div className="thread">
        {!hasMessages ? (
          <div className="intro">
            <p className="introlead">Ask anything to get started:</p>
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                className="example"
                onClick={() => void send(ex)}
                type="button"
              >
                {ex}
              </button>
            ))}
          </div>
        ) : (
          messages.map((m) => (
            <div className={`row ${m.role}`} key={m.id}>
              {m.role === "coach" ? <span className="av">U</span> : null}
              <div className="bubble">
                {m.content || <span className="dots">…</span>}
              </div>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      {error ? <p className="err">{error}</p> : null}

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <input
          className="field"
          disabled={sending}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message your coach…"
          value={input}
        />
        <button className="send" disabled={sending || !input.trim()} type="submit">
          {sending ? "…" : "Send"}
        </button>
      </form>
    </div>
  );
}
