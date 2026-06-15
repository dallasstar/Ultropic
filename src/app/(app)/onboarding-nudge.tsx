"use client";

import { useSyncExternalStore } from "react";

const DISMISS_KEY = "ultropic-onboarding-nudge-dismissed";
const DISMISS_TTL_MS = 24 * 60 * 60 * 1000;
const SNOOZE_EVENT = "ultropic-nudge-snooze";

// Read the "snoozed until" flag from localStorage as an external store — this is
// hydration-safe (server renders the nudge; the client hides it after mount if
// snoozed) without a flash or a setState-in-effect.
function subscribe(cb: () => void) {
  window.addEventListener(SNOOZE_EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(SNOOZE_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}
function isSnoozed() {
  const ts = Number(window.localStorage.getItem(DISMISS_KEY) ?? 0);
  return ts > 0 && Date.now() - ts < DISMISS_TTL_MS;
}

// Large, warm, always-on invitation shown at the top of every app page until the
// athlete has set up their plan. Server-gated on onboardingCompleted (a finished
// user never sees it); "Later" snoozes it for a day on this device.
export default function OnboardingNudge({
  show,
  onStart,
}: {
  show: boolean;
  onStart: () => void;
}) {
  const snoozed = useSyncExternalStore(subscribe, isSnoozed, () => false);
  if (!show || snoozed) return null;

  function snooze() {
    window.localStorage.setItem(DISMISS_KEY, String(Date.now()));
    window.dispatchEvent(new Event(SNOOZE_EVENT));
  }

  return (
    <div className="ob-nudge">
      <svg className="ob-nudge-mark" width="36" height="36" viewBox="0 0 48 48" aria-hidden="true">
        <rect width="48" height="48" rx="13" fill="#1A1A2E" />
        <path d="M14 30 A10 10 0 0 1 34 30 Z" fill="#F4A15D" />
        <line x1="11" y1="30" x2="37" y2="30" stroke="#9FE1CB" strokeWidth="2.8" strokeLinecap="round" />
      </svg>
      <div className="ob-nudge-body">
        <div className="ob-nudge-title">
          Answer a few questions to get your personalised running plan
        </div>
        <div className="ob-nudge-sub">About 3 minutes · no device needed yet</div>
      </div>
      <button className="ob-nudge-cta" onClick={onStart} type="button">
        Build my plan →
      </button>
      <button className="ob-nudge-x" onClick={snooze} type="button" aria-label="Remind me later">
        ✕
      </button>
    </div>
  );
}
