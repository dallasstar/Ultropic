import { NextResponse } from "next/server";

import { configuredAppUrl } from "@/lib/app-url";
import { verifyUnsubToken } from "@/lib/coach/email-token";
import { setCoachEmailPaused } from "@/lib/dashboard/user-settings";

// Public, token-authenticated unsubscribe for coach notification emails. GET
// shows a confirmation page (so an email client's link-prefetch can't silently
// unsubscribe the user); POST performs it — which is also the RFC 8058 one-click
// target named by the email's List-Unsubscribe-Post header.

export const dynamic = "force-dynamic";

const APP_URL = configuredAppUrl();

function html(body: string, status: number): NextResponse {
  return new NextResponse(
    `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
     <title>Ultropic email settings</title></head>
     <body style="margin:0;background:#f5f4f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2b2b33;">
     <div style="max-width:480px;margin:48px auto;padding:0 16px;text-align:center;">
       <div style="background:#fff;border:1px solid rgba(0,0,0,0.08);border-radius:16px;padding:32px;">${body}</div>
     </div></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

export async function GET(request: Request): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const userId = verifyUnsubToken(token);
  if (!userId) {
    return html(
      `<h1 style="font-size:20px;margin:0 0 10px;">That link isn't valid</h1>
       <p style="color:#7a7a85;font-size:14px;">It may have expired. You can manage email settings inside the app.</p>`,
      400,
    );
  }
  // Confirm via POST so a prefetch/scan of the GET link can't unsubscribe.
  return html(
    `<h1 style="font-size:20px;margin:0 0 10px;">Turn off coach notification emails?</h1>
     <p style="color:#7a7a85;font-size:14px;margin:0 0 20px;">Your coach will keep messaging you in the app — this only stops the email nudges.</p>
     <form method="POST" action="/api/coach/email/unsubscribe?token=${encodeURIComponent(token)}">
       <button type="submit" style="display:inline-block;background:#1a1a2e;color:#fff;border:0;font-size:15px;font-weight:500;padding:12px 24px;border-radius:10px;cursor:pointer;">Turn off these emails</button>
     </form>`,
    200,
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const userId = verifyUnsubToken(token);
  if (!userId) {
    return html(`<h1 style="font-size:20px;margin:0;">That link isn't valid.</h1>`, 400);
  }
  try {
    await setCoachEmailPaused(userId, true);
  } catch {
    return html(
      `<h1 style="font-size:20px;margin:0 0 10px;">Something went wrong</h1>
       <p style="color:#7a7a85;font-size:14px;">Please try again, or turn emails off from inside the app.</p>`,
      500,
    );
  }
  return html(
    `<h1 style="font-size:20px;margin:0 0 10px;">You're unsubscribed</h1>
     <p style="color:#7a7a85;font-size:14px;margin:0 0 20px;">You won't get coach notification emails anymore. Your messages are still waiting in the app.</p>
     <a href="${APP_URL}/coach" style="color:#085041;font-size:14px;">Open Ultropic</a>`,
    200,
  );
}
