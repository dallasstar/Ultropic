// Standalone daily job: send reverse-trial reminder emails.
// Run by a Render Cron Job inside Render's private network (no public endpoint).
//   command: npm run send-trial-emails
// Reuses the exact same sweep the app uses — single source of truth.

import { runTrialReminderSweep } from "@/lib/billing/emails";

async function main() {
  const result = await runTrialReminderSweep();
  console.log(`[trial-emails] ${JSON.stringify(result)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[trial-emails] sweep failed", err);
    process.exit(1);
  });
