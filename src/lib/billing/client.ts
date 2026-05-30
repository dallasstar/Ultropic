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

/** Start a subscription via hosted Checkout. */
export function startCheckout(): Promise<void> {
  return postAndRedirect("/api/billing/checkout");
}

/** Open the Stripe Customer Portal (manage / cancel / update card). */
export function openBillingPortal(): Promise<void> {
  return postAndRedirect("/api/billing/portal");
}
