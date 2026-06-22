// Email delivery for the proactive sweep. NOTIFICATION-ONLY: the in-app chat is
// the source of truth; this just nudges a dormant runner that a coach message is
// waiting (preview + deep link) and never accepts a reply. Gated by local
// quiet-hours, a one-per-local-day cap (atomic claim), and the unsubscribe flag.

import { signUnsubToken } from "@/lib/coach/email-token";
import {
  claimNewestUndeliveredCoachMessage,
  markCoachMessagesDelivered,
  revertCoachMessageDelivery,
} from "@/lib/coach/store";
import { configuredAppUrl } from "@/lib/app-url";
import { pool } from "@/lib/db";
import { isEmailConfigured, sendEmail } from "@/lib/email/resend";
import { coachNotificationEmail } from "@/lib/email/templates";
import { localHourInTimeZone, startOfLocalDayInUtc } from "@/lib/time";

const APP_URL = configuredAppUrl();
const QUIET_START_HOUR = 8; // local — don't email before 08:00
const QUIET_END_HOUR = 21; // local — or after 21:00 (exclusive)

export type NotifyCandidate = {
  userId: string;
  email: string | null;
  name: string | null;
  tz: string;
  coachEmailPaused: boolean;
};

/**
 * Send ONE notification email if the runner has an unseen coach message, is
 * within local quiet-hours, hasn't unsubscribed, and hasn't already been emailed
 * this local day. The daily-cap claim is atomic, so overlapping sweeps can't
 * double-send. Returns true iff an email actually went out.
 */
export async function notifyUndeliveredByEmail(
  c: NotifyCandidate,
): Promise<boolean> {
  // Guard before the daily-cap claim, so an unconfigured env (e.g. staging with
  // no RESEND key) never consumes the day's slot for a send that would no-op.
  if (!isEmailConfigured()) return false;
  if (c.coachEmailPaused || !c.email) return false;

  const hour = localHourInTimeZone(c.tz);
  if (hour < QUIET_START_HOUR || hour >= QUIET_END_HOUR) return false;

  // CLAIM the newest unseen message atomically (stamps delivered_at). This is the
  // race guard: if a concurrent page-load markCoachMessagesSeen already claimed
  // it, this returns null and we don't email a message the runner just saw.
  const claimed = await claimNewestUndeliveredCoachMessage(c.userId);
  if (!claimed) return false;

  // Atomic daily-cap claim: stamp last_coach_email_at only if we haven't already
  // emailed this local day. 0 rows updated → already emailed today → put the
  // message back (so it's notified tomorrow) and skip.
  const dayStart = startOfLocalDayInUtc(c.tz);
  const cap = await pool.query(
    `UPDATE training_configurations SET last_coach_email_at = NOW()
     WHERE user_id = $1
       AND (last_coach_email_at IS NULL OR last_coach_email_at < $2)`,
    [c.userId, dayStart],
  );
  if ((cap.rowCount ?? 0) === 0) {
    await revertCoachMessageDelivery(claimed.id);
    return false;
  }

  const unsubscribeUrl = `${APP_URL}/api/coach/email/unsubscribe?token=${encodeURIComponent(
    signUnsubToken(c.userId),
  )}`;
  const { subject, html } = coachNotificationEmail({
    name: c.name,
    preview: claimed.content,
    appUrl: APP_URL,
    unsubscribeUrl,
  });
  const sent = await sendEmail({
    to: c.email,
    subject,
    html,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  });
  if (sent) {
    // Clear the rest of the backlog: the nudge is generic ("a message is
    // waiting") and the deep link shows the whole thread, so one email covers
    // every unseen message — at most one email per local day.
    await markCoachMessagesDelivered(c.userId);
  } else {
    // Transient send failure: un-claim the message so it's retried (the day-cap
    // stays consumed, which prevents a same-day retry storm; it waits for the
    // next local day). The message stays visible in-app throughout.
    await revertCoachMessageDelivery(claimed.id);
  }
  return sent;
}
