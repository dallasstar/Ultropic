"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import CoachThread from "./coach/coach-thread";
import { useCoachPanel } from "./coach-panel-context";

// Omnipresent coach chat: a launcher on every app page + a floating widget
// (desktop) / bottom-sheet (mobile). "Ask about this run" buttons open it
// focused on a workout. Reads the single thread store via <CoachThread>.
export default function CoachPanel() {
  const { open, workoutId, label, openCoachPanel, closeCoachPanel, clearFocus } =
    useCoachPanel();
  const pathname = usePathname();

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
              variant="panel"
              showIntro
              composerSlot={chip}
              onNavigate={closeCoachPanel}
            />
          </aside>
        </>
      ) : null}
    </>
  );
}
