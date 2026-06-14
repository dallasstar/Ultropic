"use client";

import { useState } from "react";

import { authClient } from "@/lib/auth-client";
import { startCheckout } from "@/lib/billing/client";

export default function SubscribeClient({ expired }: { expired: boolean }) {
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

  async function signOut() {
    await authClient.signOut();
    window.location.href = "/";
  }

  return (
    <div className="pay-actions">
      <button
        className="pay-cta"
        disabled={busy}
        onClick={() => void subscribe()}
        type="button"
      >
        {busy ? "Opening checkout…" : "Subscribe — SGD 20/month"}
      </button>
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
