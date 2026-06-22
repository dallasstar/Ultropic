import { configuredAppUrl } from "@/lib/app-url";
import { pool } from "@/lib/db";
import { isEmailConfigured, sendEmail } from "@/lib/email/resend";
import {
  trialEndedEmail,
  trialEndingEmail,
  trialHalfwayEmail,
  welcomeEmail,
} from "@/lib/email/templates";

const APP_URL = configuredAppUrl();
const DAY_MS = 86_400_000;

// Fixed allowlist — these are the only column names ever interpolated below.
type EmailColumn =
  | "welcome_email_sent_at"
  | "trial_d7_email_sent_at"
  | "trial_d2_email_sent_at"
  | "trial_ended_email_sent_at";

async function markSent(userId: string, columns: EmailColumn[]): Promise<void> {
  if (columns.length === 0) {
    return;
  }
  const sets = columns
    .map((c) => `${c} = COALESCE(${c}, now())`)
    .join(", ");
  await pool.query(
    `UPDATE user_billing SET ${sets}, updated_at = now() WHERE user_id = $1`,
    [userId],
  );
}

/**
 * Send the welcome email once, on first app load. No-ops for exempt users,
 * already-subscribed users, or anyone without an email.
 */
export async function sendWelcomeIfNeeded(userId: string): Promise<void> {
  if (!isEmailConfigured()) {
    return;
  }
  const res = await pool.query<{
    billing_exempt: boolean;
    welcome_email_sent_at: Date | null;
    email: string | null;
    name: string | null;
  }>(
    `SELECT b.billing_exempt, b.welcome_email_sent_at, u.email, u.name
     FROM user_billing b JOIN "user" u ON u.id = b.user_id
     WHERE b.user_id = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row || row.billing_exempt || row.welcome_email_sent_at || !row.email) {
    return;
  }
  const { subject, html } = welcomeEmail({ name: row.name, appUrl: APP_URL });
  if (await sendEmail({ to: row.email, subject, html })) {
    await markSent(userId, ["welcome_email_sent_at"]);
  }
}

type Candidate = {
  user_id: string;
  email: string;
  name: string | null;
  trial_ends_at: Date;
  trial_d7_email_sent_at: Date | null;
  trial_d2_email_sent_at: Date | null;
  trial_ended_email_sent_at: Date | null;
};

/**
 * Daily sweep: send the single most-relevant not-yet-sent trial reminder per
 * user (ended > 2-days-left > halfway), and suppress now-stale earlier ones.
 * Idempotent via sent-flags, so a missed or late cron run never double-sends.
 */
export async function runTrialReminderSweep(): Promise<{
  configured: boolean;
  candidates: number;
  sent: number;
}> {
  if (!isEmailConfigured()) {
    return { configured: false, candidates: 0, sent: 0 };
  }

  const res = await pool.query<Candidate>(
    `SELECT b.user_id, u.email, u.name, b.trial_ends_at,
            b.trial_d7_email_sent_at, b.trial_d2_email_sent_at,
            b.trial_ended_email_sent_at
     FROM user_billing b JOIN "user" u ON u.id = b.user_id
     WHERE b.billing_exempt = FALSE
       AND b.subscription_status = 'none'
       AND b.trial_ends_at IS NOT NULL
       AND u.email IS NOT NULL`,
  );

  const now = Date.now();
  let sent = 0;

  for (const row of res.rows) {
    const daysLeft = Math.ceil(
      (new Date(row.trial_ends_at).getTime() - now) / DAY_MS,
    );

    if (daysLeft <= 0) {
      if (!row.trial_ended_email_sent_at) {
        // Only email recently-ended trials — never blast long-lapsed accounts.
        if (daysLeft >= -3) {
          const { subject, html } = trialEndedEmail({
            name: row.name,
            appUrl: APP_URL,
          });
          if (await sendEmail({ to: row.email, subject, html })) {
            sent += 1;
          }
        }
        await markSent(row.user_id, [
          "trial_ended_email_sent_at",
          "trial_d2_email_sent_at",
          "trial_d7_email_sent_at",
        ]);
      }
    } else if (daysLeft <= 2) {
      if (!row.trial_d2_email_sent_at) {
        const { subject, html } = trialEndingEmail({
          name: row.name,
          daysLeft,
          appUrl: APP_URL,
        });
        if (await sendEmail({ to: row.email, subject, html })) {
          sent += 1;
        }
        await markSent(row.user_id, [
          "trial_d2_email_sent_at",
          "trial_d7_email_sent_at",
        ]);
      }
    } else if (daysLeft <= 7) {
      if (!row.trial_d7_email_sent_at) {
        const { subject, html } = trialHalfwayEmail({
          name: row.name,
          daysLeft,
          appUrl: APP_URL,
        });
        if (await sendEmail({ to: row.email, subject, html })) {
          sent += 1;
        }
        await markSent(row.user_id, ["trial_d7_email_sent_at"]);
      }
    }
  }

  return { configured: true, candidates: res.rows.length, sent };
}
