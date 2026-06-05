"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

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
        }
      } catch {
        // keep the current seed on failure
      }
    })();
    return () => {
      active = false;
    };
  }, [open]);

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
            />
          </aside>
        </>
      ) : null}
    </>
  );
}
