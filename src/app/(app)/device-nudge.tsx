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

// Secondary prompt: after onboarding, invite the runner to connect their watch
// so the plan syncs to it and recalibrates from real data. Shown only when
// onboarding is done but no device is linked. The CTA opens the shared
// DeviceConnectModal (hoisted into AppShell) rather than jumping to OAuth.
export default function DeviceNudge({
  show,
  onConnect,
}: {
  show: boolean;
  onConnect: () => void;
}) {
  const snoozed = useSyncExternalStore(subscribe, isSnoozed, () => false);
  if (!show || snoozed) return null;

  function snooze() {
    window.localStorage.setItem(DISMISS_KEY, String(Date.now()));
    window.dispatchEvent(new Event(SNOOZE_EVENT));
  }

  return (
    <div className="ob-nudge device">
      <span className="dev-nudge-ico" aria-hidden="true">
        ⌚
      </span>
      <div className="ob-nudge-body">
        <div className="ob-nudge-title">Connect your watch to get the most out of Ultropic</div>
        <div className="ob-nudge-sub">
          Sync workouts to your watch and let your plan adapt to your real runs
        </div>
      </div>
      <button className="ob-nudge-cta" onClick={onConnect} type="button">
        Connect your watch →
      </button>
      <button className="ob-nudge-x" onClick={snooze} type="button" aria-label="Remind me later">
        ✕
      </button>
    </div>
  );
}
