"use client";

import { useState } from "react";

import { openBillingPortal, startCheckout } from "@/lib/billing/client";
import type { Entitlement } from "@/lib/billing/entitlement";

function formatDate(iso: string | null): string {
  if (!iso) {
    return "";
  }
  return new Date(iso).toLocaleDateString("en-SG", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function BillingCard({
  entitlement,
}: {
  entitlement: Entitlement;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch {
      setError("Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  const { status, trialEndsAt, daysLeftInTrial } = entitlement;

  return (
    <section className="card">
      <h2>Membership</h2>

      {status === "exempt" ? (
        <p className="bill-line">
          <span className="bill-pill ok">Complimentary</span>
          You have full access to Ultropic — no subscription needed.
        </p>
      ) : null}

      {status === "active" ? (
        <>
          <p className="bill-line">
            <span className="bill-pill ok">Active</span>
            Ultropic membership · SGD 10/month.
          </p>
          <button
            className="bill-btn"
            disabled={busy}
            onClick={() => void run(openBillingPortal)}
            type="button"
          >
            {busy ? "Opening…" : "Manage subscription"}
          </button>
        </>
      ) : null}

      {status === "past_due" ? (
        <>
          <p className="bill-line">
            <span className="bill-pill warn">Payment issue</span>
            We couldn&apos;t charge your card. Please update it to keep your
            membership.
          </p>
          <button
            className="bill-btn"
            disabled={busy}
            onClick={() => void run(openBillingPortal)}
            type="button"
          >
            {busy ? "Opening…" : "Update payment method"}
          </button>
        </>
      ) : null}

      {status === "trialing" ? (
        <>
          <p className="bill-line">
            <span className="bill-pill trial">Free trial</span>
            {daysLeftInTrial === 1
              ? "Last day"
              : `${daysLeftInTrial} days left`}
            {trialEndsAt ? ` · ends ${formatDate(trialEndsAt)}` : ""} · then SGD
            10/month.
          </p>
          <button
            className="bill-btn primary"
            disabled={busy}
            onClick={() => void run(startCheckout)}
            type="button"
          >
            {busy ? "Opening…" : "Subscribe now"}
          </button>
          <p className="bill-note">Cancel anytime.</p>
        </>
      ) : null}

      {status === "expired" || status === "canceled" ? (
        <>
          <p className="bill-line">
            <span className="bill-pill warn">Inactive</span>
            Subscribe to resume your coaching.
          </p>
          <button
            className="bill-btn primary"
            disabled={busy}
            onClick={() => void run(startCheckout)}
            type="button"
          >
            {busy ? "Opening…" : "Subscribe — SGD 10/month"}
          </button>
        </>
      ) : null}

      {error ? <p className="err">{error}</p> : null}
    </section>
  );
}
