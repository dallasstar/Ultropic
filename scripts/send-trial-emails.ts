// Standalone daily job: send reverse-trial reminder emails + purge expired
// deletion tombstones. Run by a Render Cron Job inside Render's private network
// (no public endpoint).
//   command: npm run send-trial-emails
// Reuses the exact same sweep the app uses — single source of truth.

import { purgeExpiredTombstones } from "@/lib/billing/deletion-tombstone";
import { runTrialReminderSweep } from "@/lib/billing/emails";

async function main() {
  const result = await runTrialReminderSweep();
  console.log(`[trial-emails] ${JSON.stringify(result)}`);

  // Hard-delete account tombstones past the 6-month retention window; after this
  // a re-signup with that email is eligible for a fresh trial again.
  const purged = await purgeExpiredTombstones();
  console.log(`[tombstone-purge] removed ${purged} expired tombstone(s)`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[trial-emails] daily job failed", err);
    process.exit(1);
  });
