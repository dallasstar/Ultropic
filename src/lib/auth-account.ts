import { getBillingRow } from "@/lib/billing/store";
import { getStripe, isStripeConfigured } from "@/lib/billing/stripe";
import { isEmailConfigured, sendEmail } from "@/lib/email/resend";

// Helpers for Better Auth's deleteUser flow (see src/lib/auth.ts). Kept out of
// auth.ts to avoid pulling Stripe/Resend into every auth import site.

/**
 * Email the account-deletion confirmation link. Works for every auth method
 * (email or social) because it never requires a password — the user proves
 * ownership by clicking the link sent to their address.
 */
export async function sendAccountDeletionEmail(
  to: string,
  name: string | null,
  url: string,
): Promise<void> {
  if (!isEmailConfigured()) {
    console.warn(
      "[delete-account] email is not configured; cannot send the confirmation link",
    );
    return;
  }
  const greeting = name ? `Hi ${name},` : "Hi,";
  const html = `
    <div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;color:#1a1a2e;">
      <p>${greeting}</p>
      <p>You asked to delete your Ultropic account. Click below to confirm — this
      permanently deletes your account and all of your data, including your
      profile, training plans, synced activities, and coach history. This cannot
      be undone.</p>
      <p style="margin:24px 0;">
        <a href="${url}" style="background:#1a1a2e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:9px;display:inline-block;">Confirm account deletion</a>
      </p>
      <p style="color:#6b7280;font-size:13px;">If you didn't request this, you can safely ignore this email and nothing will happen.</p>
    </div>`;
  await sendEmail({
    to,
    subject: "Confirm deleting your Ultropic account",
    html,
  });
}

/**
 * Best-effort cleanup of data the Postgres ON DELETE CASCADE can't reach.
 * Deleting the Stripe customer also cancels any active subscription. Never
 * throws — account deletion must proceed even if Stripe is unreachable.
 * (Intervals.icu tokens are removed by the cascade; OpenAI and Resend keep
 * their own request logs under their respective retention policies.)
 */
export async function cleanupExternalAccounts(userId: string): Promise<void> {
  if (!isStripeConfigured()) return;
  try {
    const billing = await getBillingRow(userId);
    if (billing?.stripeCustomerId) {
      await getStripe().customers.del(billing.stripeCustomerId);
    }
  } catch (error) {
    console.error(
      "[delete-account] Stripe cleanup failed (continuing with deletion):",
      error,
    );
  }
}
