import { writeDeletionTombstone } from "@/lib/billing/deletion-tombstone";
import { getBillingRow } from "@/lib/billing/store";
import { getStripe, isStripeConfigured } from "@/lib/billing/stripe";
import { isEmailConfigured, sendEmail } from "@/lib/email/resend";
import { cleanupFuturePublishedWorkouts } from "@/lib/training-plans/calendar-sync";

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
      <p>You asked to delete your Ultropic account. Click below to confirm — your
      account is closed immediately and your personal data (profile, training
      plans, synced activities, and coach history) is removed. As described in
      our privacy policy, a minimal record is kept for up to 6 months for fraud
      prevention and then permanently deleted.</p>
      <p style="margin:24px 0;">
        <a href="${url}" style="background:#1a1a2e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:9px;display:inline-block;">Confirm account deletion</a>
      </p>
      <p style="color:#6b7280;font-size:13px;">If you didn't request this, you can safely ignore this email and nothing will happen. Note: if you sign up again within 6 months, you won't be eligible for a new free trial.</p>
    </div>`;
  await sendEmail({
    to,
    subject: "Confirm deleting your Ultropic account",
    html,
  });
}

/**
 * Runs in beforeDelete (before the cascade): first removes future watch-calendar
 * workouts while the Intervals token + external ids still exist, then deletes the
 * Stripe customer (which cancels any subscription) and writes the 6-month
 * tombstone best-effort. Intervals cleanup may throw to abort deletion; otherwise
 * the local cascade would erase the only identifiers needed to retry.
 */
export async function cleanupExternalAccounts(
  userId: string,
  email: string,
): Promise<void> {
  await cleanupFuturePublishedWorkouts(userId, { strict: true });

  let billing = null;
  try {
    billing = await getBillingRow(userId);
  } catch (error) {
    console.error("[delete-account] billing lookup failed:", error);
  }

  if (isStripeConfigured() && billing?.stripeCustomerId) {
    try {
      await getStripe().customers.del(billing.stripeCustomerId);
    } catch (error) {
      console.error(
        "[delete-account] Stripe cleanup failed (continuing with deletion):",
        error,
      );
    }
  }

  try {
    await writeDeletionTombstone(email, billing?.trialEndsAt ?? null);
  } catch (error) {
    console.error(
      "[delete-account] tombstone write FAILED — re-signup trial gate will miss this user:",
      error,
    );
  }
}
