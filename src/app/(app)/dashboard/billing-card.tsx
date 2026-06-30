"use client";

import { useState } from "react";

import {
  manageAppleSubscription,
  openBillingPortal,
  restoreApplePurchase,
  startApplePurchase,
  startCheckout,
} from "@/lib/billing/client";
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
  iosApp = false,
}: {
  entitlement: Entitlement;
  iosApp?: boolean;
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
  const provider = entitlement.billingProvider;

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
            {provider === "apple"
              ? "Ultropic membership through the App Store."
              : "Ultropic membership · SGD 20/month."}
          </p>
          {iosApp && provider === "apple" ? (
            <button
              className="bill-btn"
              disabled={busy}
              onClick={() => void run(manageAppleSubscription)}
              type="button"
            >
              {busy ? "Opening…" : "Manage in App Store"}
            </button>
          ) : provider === "stripe" && !iosApp ? (
            <button
              className="bill-btn"
              disabled={busy}
              onClick={() => void run(openBillingPortal)}
              type="button"
            >
              {busy ? "Opening…" : "Manage subscription"}
            </button>
          ) : null}
        </>
      ) : null}

      {status === "past_due" ? (
        <>
          <p className="bill-line">
            <span className="bill-pill warn">Payment issue</span>
            {provider === "apple"
              ? "There is a billing issue with your App Store subscription."
              : "We couldn't charge your card. Please update it to keep your membership."}
          </p>
          {iosApp && provider === "apple" ? (
            <button
              className="bill-btn"
              disabled={busy}
              onClick={() => void run(manageAppleSubscription)}
              type="button"
            >
              {busy ? "Opening…" : "Manage in App Store"}
            </button>
          ) : provider === "stripe" && !iosApp ? (
            <button
              className="bill-btn"
              disabled={busy}
              onClick={() => void run(openBillingPortal)}
              type="button"
            >
              {busy ? "Opening…" : "Update payment method"}
            </button>
          ) : null}
        </>
      ) : null}

      {status === "trialing" ? (
        <>
          <p className="bill-line">
            <span className="bill-pill trial">Free trial</span>
            {daysLeftInTrial === 1
              ? "Last day"
              : `${daysLeftInTrial} days left`}
            {trialEndsAt ? ` · ends ${formatDate(trialEndsAt)}` : ""}
            {iosApp ? " · continue with App Store." : " · then SGD 20/month."}
          </p>
          <button
            className="bill-btn primary"
            disabled={busy}
            onClick={() => void run(iosApp ? startApplePurchase : startCheckout)}
            type="button"
          >
            {busy
              ? "Opening…"
              : iosApp
                ? "Subscribe with App Store"
                : "Subscribe now"}
          </button>
          <p className="bill-note">
            {iosApp ? "Managed by Apple. Cancel anytime." : "Cancel anytime."}
          </p>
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
            onClick={() => void run(iosApp ? startApplePurchase : startCheckout)}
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
              className="bill-btn"
              disabled={busy}
              onClick={() => void run(restoreApplePurchase)}
              type="button"
            >
              {busy ? "Opening…" : "Restore purchases"}
            </button>
          ) : null}
        </>
      ) : null}

      {error ? <p className="err">{error}</p> : null}
    </section>
  );
}
