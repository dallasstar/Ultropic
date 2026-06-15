import { NextResponse } from "next/server";

import { resetAccount } from "@/lib/account/reset";
import { requireSession } from "@/lib/session";

// Wipe the user's training data and restart onboarding, keeping the account.
export async function POST() {
  const session = await requireSession();
  try {
    await resetAccount(session.user.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[account reset]", error);
    return NextResponse.json(
      { error: "Couldn't reset your account. Please try again." },
      { status: 500 },
    );
  }
}
