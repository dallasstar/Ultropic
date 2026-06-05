"use client";

import { type ReactNode, useEffect, useRef } from "react";

import { type Msg, useCoachChat } from "./use-coach-chat";

const EXAMPLES = [
  "Should I race the 10km event next weekend?",
  "I'm travelling to KL this week — can you adjust?",
  "My knee is a bit sore after today's run",
];

// Presentational thread + composer, shared by the /coach page (variant="page")
// and the omnipresent panel (variant="panel"). It must NOT impose its own
// height — the parent (.coach-view or .coach-panel) sets that; this flexes to
// fill it.
export default function CoachThread({
  initialMessages,
  getWorkoutId,
  showIntro = false,
  composerSlot,
  variant = "page",
}: {
  initialMessages: Msg[];
  getWorkoutId?: () => string | null;
  showIntro?: boolean;
  composerSlot?: ReactNode;
  variant?: "page" | "panel";
}) {
  const { messages, input, setInput, sending, error, send } = useCoachChat({
    initialMessages,
    getWorkoutId,
  });
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const hasMessages = messages.length > 0;

  return (
    <div className={variant === "panel" ? "coach-thread panel" : "coach-thread"}>
      <div className="thread">
        {!hasMessages && showIntro ? (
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
              <div className="msg">
                <div className="bubble">
                  {m.content || <span className="dots">…</span>}
                </div>
                {m.role === "coach" && m.adaptations?.length ? (
                  <div className="adapt">
                    <div className="adapt-h">Plan updated</div>
                    {m.adaptations.map((a, i) => (
                      <div className="adapt-row" key={i}>
                        {a.summary}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      {error ? <p className="err">{error}</p> : null}

      {composerSlot ?? null}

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
