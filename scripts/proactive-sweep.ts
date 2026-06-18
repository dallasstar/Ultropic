// Standalone hourly job: the proactive coach sweep (offers + weekly check-in for
// every eligible user, then email-notify any unseen coach message). Run by a
// Render Cron Job inside Render's private network (no public endpoint).
//   command: npm run proactive-sweep
// Reuses the exact same sweep the app would — single source of truth.
//
// Safe to run hourly: each proactivity fn is idempotent + cooldowned + same-day
// gated, and email is capped to one-per-local-day per user. Set
// PROACTIVE_SWEEP_DISABLED=1 to kill-switch the job; without RESEND configured
// it runs the offers but sends no email.

import { runProactiveSweep } from "@/lib/coach/proactive-sweep";

async function main() {
  if (process.env.PROACTIVE_SWEEP_DISABLED === "1") {
    console.log("[proactive-sweep] disabled via PROACTIVE_SWEEP_DISABLED");
    return;
  }
  const result = await runProactiveSweep();
  console.log(`[proactive-sweep] ${JSON.stringify(result)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[proactive-sweep] hourly job failed", err);
    process.exit(1);
  });
