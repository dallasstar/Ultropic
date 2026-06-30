"use client";

import { useState } from "react";

import { authClient } from "@/lib/auth-client";
import {
  restoreApplePurchase,
  startApplePurchase,
  startCheckout,
} from "@/lib/billing/client";

export default function SubscribeClient({
  expired,
  iosApp = false,
}: {
  expired: boolean;
  iosApp?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function subscribe() {
    setBusy(true);
    setError(null);
    try {
      await startCheckout();
    } catch {
      setError("Could not start checkout. Please try again.");
      setBusy(false);
    }
  }

  async function subscribeWithApple() {
    setBusy(true);
    setError(null);
    try {
      await startApplePurchase();
    } catch {
      setError("Could not start App Store purchase. Please try again.");
      setBusy(false);
    }
  }

  async function restoreWithApple() {
    setBusy(true);
    setError(null);
    try {
      await restoreApplePurchase();
    } catch {
      setError("Could not restore purchases. Please try again.");
      setBusy(false);
    }
  }

  async function signOut() {
    await authClient.signOut();
    window.location.href = "/";
  }

  return (
    <div className="pay-actions">
      <button
        className="pay-cta"
        disabled={busy}
        onClick={() => void (iosApp ? subscribeWithApple() : subscribe())}
        type="button"
      >
        {busy
          ? "Opening…"
          : iosApp
            ? "Subscribe with App Store"
            : "Subscribe — SGD 20/month"}
      </button>
      {iosApp ? (
        <button
          className="pay-link"
          disabled={busy}
          onClick={() => void restoreWithApple()}
          type="button"
        >
          Restore purchases
        </button>
      ) : null}
      {error ? <p className="pay-error">{error}</p> : null}
      <button className="pay-link" onClick={() => void signOut()} type="button">
        Sign out
      </button>
      {expired ? (
        <p className="pay-note">
          Your training plan is safe — it picks up right where you left off when
          you subscribe.
        </p>
      ) : null}
    </div>
  );
}
