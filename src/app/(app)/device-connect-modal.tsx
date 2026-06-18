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
  runsSeen,
  deviceConnected,
  returnPath,
}: {
  open: boolean;
  onClose: () => void;
  alreadyConnected: boolean;
  // Whether the runner's workouts are actually arriving. undefined = unknown
  // (we don't show a runs verdict). Only meaningful when alreadyConnected.
  runsSeen?: boolean;
  // Whether the CONNECTED_SERVICE webhook confirmed a watch is linked to
  // Intervals (even before any run). Lets us reassure rather than nag.
  deviceConnected?: boolean;
  returnPath: "onboarding" | "settings";
}) {
  if (!open) return null;

  // Connected to Ultropic but nothing has synced yet. If the webhook confirmed a
  // watch is linked, reassure; otherwise nudge gently toward the watch step.
  const waitingForRuns = alreadyConnected && runsSeen === false;
  const watchLinked = waitingForRuns && deviceConnected === true;

  const oauthHref = OAUTH_HREFS[returnPath];

  // The numbered steps. A NOT-yet-connected runner sees the full chain (account
  // → watch → authorise Ultropic). An ALREADY-connected runner has authorised
  // Ultropic for good, so we never re-offer that — they only ever need the watch
  // step (to start data flowing, or to add a new watch). There is no "reconnect".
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
    help: "Link your Garmin, COROS, Polar, or Suunto so your runs flow in automatically. Got a new watch? Add it here too.",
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

  if (!alreadyConnected) {
    steps.push({
      title: "Link it to Ultropic",
      help: "Authorise Ultropic to read your runs. Last step — your workouts and history sync automatically after this.",
      action: (
        <a className="ob-modal-go dc-stepgo" href={oauthHref}>
          Connect
        </a>
      ),
    });
  }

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
          {watchLinked
            ? "Your watch is connected — your first run will come through automatically."
            : waitingForRuns
              ? "You're connected — let's get your runs coming through."
              : alreadyConnected
                ? "You're all set. Switched watches? Here's how to add a new one."
                : "Three quick steps to sync your runs to Ultropic."}
        </p>

        {watchLinked ? (
          <p className="dc-banner">
            ✓ Your watch is linked to intervals.icu — just go for a run.
          </p>
        ) : waitingForRuns ? (
          <p className="dc-banner wait">
            Connected, but no runs yet — make sure your watch is linked below.
          </p>
        ) : alreadyConnected ? (
          <p className="dc-banner">
            {runsSeen
              ? "✓ Your watch is connected and your runs are coming through"
              : "✓ Your watch is connected"}
          </p>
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
