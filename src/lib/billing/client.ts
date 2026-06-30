// Client-side helpers to kick off Stripe Checkout / Customer Portal. Each posts
// to the billing API and redirects to the returned hosted Stripe URL.

async function postAndRedirect(path: string): Promise<void> {
  const res = await fetch(path, { method: "POST" });
  if (!res.ok) {
    throw new Error(`Billing request failed (${res.status})`);
  }
  const data = (await res.json()) as { url?: string };
  if (data.url) {
    window.location.href = data.url;
  } else {
    throw new Error("No redirect URL returned");
  }
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        ultropicIAP?: {
          postMessage: (message: {
            type: "purchase" | "restore" | "manage";
          }) => void;
        };
      };
    };
  }
}

function postIAPMessage(type: "purchase" | "restore" | "manage"): Promise<void> {
  const handler = window.webkit?.messageHandlers?.ultropicIAP;
  if (!handler) {
    return Promise.reject(new Error("App Store purchases are available in the iOS app."));
  }

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      window.removeEventListener("ultropic:iap-complete", onComplete);
      reject(new Error("App Store purchase request timed out."));
    }, 120_000);

    function onComplete(event: Event) {
      const detail = (event as CustomEvent<{ type?: string; ok?: boolean; error?: string }>)
        .detail;
      if (detail?.type !== type) return;
      window.clearTimeout(timeout);
      window.removeEventListener("ultropic:iap-complete", onComplete);
      if (detail.ok) {
        resolve();
      } else {
        reject(new Error(detail?.error ?? "App Store request failed."));
      }
    }

    window.addEventListener("ultropic:iap-complete", onComplete);
    handler.postMessage({ type });
  });
}

/** Start a subscription via hosted Checkout. */
export function startCheckout(): Promise<void> {
  return postAndRedirect("/api/billing/checkout");
}

/** Open the Stripe Customer Portal (manage / cancel / update card). */
export function openBillingPortal(): Promise<void> {
  return postAndRedirect("/api/billing/portal");
}

/** Start an App Store subscription from the native iOS shell. */
export async function startApplePurchase(): Promise<void> {
  await postIAPMessage("purchase");
  window.location.reload();
}

/** Restore an App Store subscription from the native iOS shell. */
export async function restoreApplePurchase(): Promise<void> {
  await postIAPMessage("restore");
  window.location.reload();
}

/** Open Apple's native subscription-management screen. */
export function manageAppleSubscription(): Promise<void> {
  return postIAPMessage("manage");
}
