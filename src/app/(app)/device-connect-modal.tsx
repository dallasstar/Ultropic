"use client";

// "Connect your watch" modal — the single device-linking surface. Users think in
// terms of their watch, not intervals.icu, so every CTA across the app opens THIS
// instead of jumping straight to OAuth. It walks them through the real chain that
// makes data flow — create an intervals.icu account → connect the watch to it →
// authorise Ultropic — so a user without an account (or with an account but no
// watch linked) can't end up confused on a bare OAuth screen.
//
// Already-connected users (re-opening from Settings) skip the sign-up step and
// see a "connected" banner, but still get the watch step (for a new watch) and a
// Reconnect action. Mirrors the survey modal's .ob-modal-* pattern; mounted only
// while open so it always opens fresh.

const OAUTH_HREFS = {
  onboarding: "/api/integrations/intervals/connect?return=onboarding",
  settings: "/api/integrations/intervals/connect",
} as const;

export default function DeviceConnectModal({
  open,
  onClose,
  alreadyConnected,
  returnPath,
}: {
  open: boolean;
  onClose: () => void;
  alreadyConnected: boolean;
  returnPath: "onboarding" | "settings";
}) {
  if (!open) return null;

  const oauthHref = OAUTH_HREFS[returnPath];

  // The numbered steps, built in order. A connected athlete skips sign-up and
  // the remaining steps renumber themselves (1, 2 instead of 2, 3).
  const steps: { title: string; help: string; action: React.ReactNode }[] = [];

  if (!alreadyConnected) {
    steps.push({
      title: "Create a free intervals.icu account",
      help: "intervals.icu is the bridge that carries your runs into Ultropic. Already have one? Skip to the next step.",
      action: (
        <a
          className="dc-steplink"
          href="https://intervals.icu/signup"
          target="_blank"
          rel="noopener noreferrer"
        >
          Create account ↗
        </a>
      ),
    });
  }

  steps.push({
    title: "Connect your watch to intervals.icu",
    help: "Link COROS, Garmin, Apple Watch, or your phone app so your runs flow in automatically. Got a new watch? Add it here too.",
    action: (
      <a
        className="dc-steplink"
        href="https://intervals.icu/settings/connections"
        target="_blank"
        rel="noopener noreferrer"
      >
        Open watch connections ↗
      </a>
    ),
  });

  steps.push({
    title: alreadyConnected ? "Reconnect to Ultropic" : "Link it to Ultropic",
    help: "Authorise Ultropic to read your runs. Last step — your workouts and history sync automatically after this.",
    action: (
      <a className="ob-modal-go dc-stepgo" href={oauthHref}>
        {alreadyConnected ? "Reconnect" : "Connect"}
      </a>
    ),
  });

  return (
    <div className="ob-modal-overlay" onClick={onClose}>
      <div
        className="ob-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Connect your watch"
      >
        <div className="ob-modal-head">
          <span className="ob-modal-title">Connect your watch</span>
          <button
            className="ob-modal-x"
            onClick={onClose}
            type="button"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <p className="ob-modal-sub">
          {alreadyConnected
            ? "Your watch is linked — here's how to manage it."
            : "Three quick steps to sync your runs to Ultropic."}
        </p>

        {alreadyConnected ? (
          <p className="dc-banner">✓ Your watch is connected</p>
        ) : null}

        <ol className="dc-steps">
          {steps.map((s, i) => (
            <li className="dc-step" key={s.title}>
              <span className="dc-stepnum" aria-hidden="true">
                {i + 1}
              </span>
              <div className="dc-stepbody">
                <div className="dc-steptitle">{s.title}</div>
                <p className="dc-stephelp">{s.help}</p>
                {s.action}
              </div>
            </li>
          ))}
        </ol>

        <div className="ob-modal-foot">
          <button className="ob-modal-skip" onClick={onClose} type="button">
            {returnPath === "onboarding" ? "Maybe later" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
