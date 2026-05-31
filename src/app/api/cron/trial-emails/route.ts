import { NextResponse } from "next/server";

import { runTrialReminderSweep } from "@/lib/billing/emails";

export const runtime = "nodejs";

// Daily trial-reminder sweep. Triggered by an external scheduler (GitHub
// Actions / Render Cron) that presents the shared CRON_SECRET.
async function handle(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await runTrialReminderSweep();
  return NextResponse.json(result);
}

export const POST = handle;
export const GET = handle;
