"use client";

import { useSyncExternalStore } from "react";

const DISMISS_KEY = "ultropic-device-nudge-dismissed";
const DISMISS_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const SNOOZE_EVENT = "ultropic-device-nudge-snooze";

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

// Secondary prompt: after onboarding, invite the runner to connect Intervals.icu
// so the plan syncs to their watch/calendar and recalibrates from real data.
// Shown only when onboarding is done but no device is linked.
export default function DeviceNudge({ show }: { show: boolean }) {
  const snoozed = useSyncExternalStore(subscribe, isSnoozed, () => false);
  if (!show || snoozed) return null;

  function snooze() {
    window.localStorage.setItem(DISMISS_KEY, String(Date.now()));
    window.dispatchEvent(new Event(SNOOZE_EVENT));
  }
  function connect() {
    window.location.href = "/api/integrations/intervals/connect?return=onboarding";
  }

  return (
    <div className="ob-nudge device">
      <span className="dev-nudge-ico" aria-hidden="true">
        ⌚
      </span>
      <div className="ob-nudge-body">
        <div className="ob-nudge-title">Connect your device to get the most out of Ultropic</div>
        <div className="ob-nudge-sub">
          Sync workouts to your watch and let your plan adapt to your real runs
        </div>
      </div>
      <button className="ob-nudge-cta" onClick={connect} type="button">
        Connect Intervals.icu →
      </button>
      <button className="ob-nudge-x" onClick={snooze} type="button" aria-label="Remind me later">
        ✕
      </button>
    </div>
  );
}
