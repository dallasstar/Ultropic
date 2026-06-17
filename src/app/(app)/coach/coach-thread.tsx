"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { stripCitations } from "@/lib/coach/strip-citations";

import {
  useCoachPanel,
  useCoachThread,
  type ActionVerb,
  type CoachAction,
} from "../coach-panel-context";

// Accept / Dismiss / Undo card for a coach action surfaced on a message. Tier-0
// (silent state/memory) never renders. Optimistic status flips come from the
// thread store, so once tapped the buttons swap to the resolved label.
function ActionCard({
  action,
  onResolve,
}: {
  action: CoachAction;
  onResolve: (id: string, verb: ActionVerb) => void;
}) {
  if (action.tier === 0) return null;
  if (action.status === "rejected") {
    return <div className="action done">Dismissed</div>;
  }
  if (action.status === "undone") {
    return <div className="action done">Undone</div>;
  }
  if (action.status === "proposed") {
    return (
      <div className="action proposed">
        {action.reason ? <div className="action-reason">{action.reason}</div> : null}
        <div className="action-btns">
          <button
            className="action-btn primary"
            onClick={() => onResolve(action.id, "accept")}
            type="button"
          >
            Yes, do it
          </button>
          <button
            className="action-btn"
            onClick={() => onResolve(action.id, "dismiss")}
            type="button"
          >
            Not now
          </button>
        </div>
      </div>
    );
  }
  // applied / accepted — offer a one-tap undo.
  return (
    <div className="action applied">
      <button
        className="action-btn"
        onClick={() => onResolve(action.id, "undo")}
        type="button"
      >
        Undo
      </button>
    </div>
  );
}

// Render coach text with internal markdown links: [label](/path) → <Link>.
// Only internal paths (a single leading "/") become links; everything else
// stays plain text, so message content can never inject an external link.
const LINK_RE = /\[([^\]]+)\]\((\/(?!\/)[^)\s]*)\)/g;

function renderContent(raw: string, onNavigate?: () => void): ReactNode {
  // Strip at render so even messages stored before the fix display clean.
  const text = stripCitations(raw);
  const parts: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const index = m.index ?? 0;
    if (index > last) parts.push(text.slice(last, index));
    parts.push(
      <Link
        className="coach-link"
        href={m[2]}
        key={`l${key++}`}
        onClick={onNavigate}
      >
        {m[1]}
      </Link>,
    );
    last = index + m[0].length;
  }
  if (parts.length === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const EXAMPLES = [
  "Should I race the 10km event next weekend?",
  "I'm travelling to KL this week — can you adjust?",
  "My knee is a bit sore after today's run",
];

// Presentational thread + composer, shared by the /coach page (variant="page")
// and the omnipresent panel (variant="panel"). Reads the single thread store
// from context; keeps only its local input draft. Must NOT impose its own
// height — the parent (.coach-view or .coach-panel) sets that.
export default function CoachThread({
  showIntro = false,
  composerSlot,
  variant = "page",
  onNavigate,
}: {
  showIntro?: boolean;
  composerSlot?: ReactNode;
  variant?: "page" | "panel";
  onNavigate?: () => void;
}) {
  const { messages, sending, error, send, resolveCard } = useCoachThread();
  const { workoutId, activityId } = useCoachPanel();
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  // Only the panel attaches a focused session; the /coach page is general chat.
  const focus =
    variant === "panel" ? { workoutId, activityId } : undefined;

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
                onClick={() => void send(ex, focus)}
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
                  {m.content ? (
                    renderContent(m.content, onNavigate)
                  ) : (
                    <span className="dots">…</span>
                  )}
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
                {m.role === "coach" && m.action ? (
                  <ActionCard action={m.action} onResolve={resolveCard} />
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
          const text = input.trim();
          if (!text) return;
          setInput("");
          void send(text, focus);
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
