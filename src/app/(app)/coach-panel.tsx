"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import CoachThread from "./coach/coach-thread";
import type { Msg } from "./coach/use-coach-chat";
import { useCoachPanel } from "./coach-panel-context";

// Omnipresent coach chat: a launcher on every app page + a slide-over (desktop)
// / bottom-sheet (mobile) panel. "Ask about this run" buttons open it focused
// on a workout. Shares the chat implementation with the /coach page via
// <CoachThread>.
export default function CoachPanel({
  initialMessages,
}: {
  initialMessages: Msg[];
}) {
  const { open, workoutId, label, openCoachPanel, closeCoachPanel, clearFocus } =
    useCoachPanel();
  const pathname = usePathname();
  const [seed, setSeed] = useState<Msg[]>(initialMessages);
  const [seedKey, setSeedKey] = useState(0);
  // Watermark of how many coach messages we've already surfaced, so we can
  // detect and pop on new coach-initiated messages (milestones, feedback, …).
  const seenCoachCountRef = useRef(
    initialMessages.filter((m) => m.role === "coach").length,
  );
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // Refresh the thread from the server each time the panel opens, so coach
  // feedback generated in the background — and messages sent on /coach — appear.
  useEffect(() => {
    if (!open) return;
    let active = true;
    void (async () => {
      try {
        const res = await fetch("/api/coach/messages");
        if (!res.ok) return;
        const data = (await res.json()) as { messages?: Msg[] };
        if (active && Array.isArray(data.messages)) {
          setSeed(data.messages);
          setSeedKey((k) => k + 1);
          seenCoachCountRef.current = data.messages.filter(
            (m) => m.role === "coach",
          ).length;
        }
      } catch {
        // keep the current seed on failure
      }
    })();
    return () => {
      active = false;
    };
  }, [open]);

  // Poll for coach-initiated messages (plan milestones, post-run feedback) and
  // pop the panel open when a new one arrives while it's closed. Visible-tab
  // only; a count watermark prevents re-popping for already-seen messages or
  // the user's own chat replies.
  useEffect(() => {
    const tick = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch("/api/coach/messages");
        if (!res.ok) return;
        const data = (await res.json()) as { messages?: Msg[] };
        const msgs = Array.isArray(data.messages) ? data.messages : [];
        const coachCount = msgs.filter((m) => m.role === "coach").length;
        if (!openRef.current && coachCount > seenCoachCountRef.current) {
          setSeed(msgs);
          setSeedKey((k) => k + 1);
          seenCoachCountRef.current = coachCount;
          openCoachPanel();
        } else if (openRef.current) {
          // Already open — mark as seen so we don't re-pop once it closes.
          seenCoachCountRef.current = coachCount;
        }
      } catch {
        // ignore transient poll failures
      }
    };
    const id = setInterval(tick, 15000);
    return () => clearInterval(id);
  }, [openCoachPanel]);

  // Escape closes the panel.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeCoachPanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeCoachPanel]);

  const chip = workoutId ? (
    <div className="coach-focus">
      <span className="coach-focus-label">Re: {label ?? "this run"}</span>
      <button
        className="coach-focus-x"
        type="button"
        onClick={clearFocus}
        aria-label="Clear run focus"
      >
        ×
      </button>
    </div>
  ) : null;

  return (
    <>
      {!open && pathname !== "/coach" ? (
        <button
          className="coach-launch"
          type="button"
          onClick={() => openCoachPanel()}
          aria-label="Open coach chat"
        >
          <span className="coach-launch-ic" aria-hidden="true">
            ◍
          </span>
          <span className="coach-launch-lb">Coach</span>
        </button>
      ) : null}

      {open ? (
        <>
          <div
            className="coach-panel-overlay"
            onClick={closeCoachPanel}
            aria-hidden="true"
          />
          <aside className="coach-panel" role="dialog" aria-label="Coach chat">
            <header className="coach-panel-top">
              <span className="coach-panel-title">Coach</span>
              <button
                className="coach-panel-x"
                type="button"
                onClick={closeCoachPanel}
                aria-label="Close coach chat"
              >
                ×
              </button>
            </header>
            <CoachThread
              key={seedKey}
              initialMessages={seed}
              getWorkoutId={() => workoutId}
              showIntro
              variant="panel"
              composerSlot={chip}
              onNavigate={closeCoachPanel}
            />
          </aside>
        </>
      ) : null}
    </>
  );
}
