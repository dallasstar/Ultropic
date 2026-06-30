import { redirect } from "next/navigation";

import { getEntitlement } from "@/lib/billing/entitlement";
import { isIOSAppRequest } from "@/lib/mobile/platform";
import { requireSession } from "@/lib/session";

import SubscribeClient from "./subscribe-client";

export default async function SubscribePage() {
  const session = await requireSession();
  const entitlement = await getEntitlement(session.user.id);
  const iosApp = await isIOSAppRequest();

  // Anyone who still has access (exempt / active / within trial) belongs in the
  // app, not on the paywall.
  if (entitlement.hasAccess) {
    redirect("/today");
  }

  const expired = entitlement.status === "expired";

  return (
    <main className="pay">
      <div className="pay-card">
        <div className="pay-brand">
          <svg width={34} height={34} viewBox="0 0 48 48" aria-hidden="true">
            <rect width="48" height="48" rx="13" fill="#1A1A2E" />
            <path d="M14 30 A10 10 0 0 1 34 30 Z" fill="#F4A15D" />
            <line
              x1="11"
              y1="30"
              x2="37"
              y2="30"
              stroke="#9FE1CB"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
          </svg>
          <span>Ultropic</span>
        </div>

        <h1>
          {expired
            ? "Your free trial has ended"
            : "Subscribe to keep training"}
        </h1>
        <p className="pay-sub">
          Keep your adaptive coaching going — your plan, weekly re-planning,
          post-run feedback, and coach chat.
        </p>

        {iosApp ? (
          <p className="pay-sub">Subscribe securely with your App Store account.</p>
        ) : (
          <div className="pay-price">
            <span className="pay-amount">SGD 20</span>
            <span className="pay-per">/ month</span>
          </div>
        )}
        <ul className="pay-list">
          <li>A plan built on your real training</li>
          <li>Pacing built from your own runs</li>
          <li>Coaching that adapts when life gets in the way</li>
          <li>Cancel anytime</li>
        </ul>

        <SubscribeClient expired={expired} iosApp={iosApp} />
      </div>
    </main>
  );
}
