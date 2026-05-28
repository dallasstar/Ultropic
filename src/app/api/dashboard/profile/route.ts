import { NextResponse } from "next/server";

import {
  getUserProfileByUserId,
  upsertUserProfile,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";

export async function GET() {
  const session = await requireSession();
  const profile = await getUserProfileByUserId(session.user.id);

  return NextResponse.json({
    profile: {
      name: profile?.name ?? session.user.name ?? "",
      email: profile?.email ?? session.user.email ?? "",
      postalCode: profile?.postalCode ?? "",
    },
  });
}

export async function PUT(request: Request) {
  const session = await requireSession();
  const payload = (await request.json().catch(() => null)) as
    | Record<string, unknown>
    | null;

  const name =
    typeof payload?.name === "string" ? payload.name.trim().slice(0, 120) : "";
  const email =
    typeof payload?.email === "string" ? payload.email.trim().slice(0, 254) : "";
  const postalCode =
    typeof payload?.postalCode === "string"
      ? payload.postalCode.trim().slice(0, 32)
      : "";

  if (!name || !email || !postalCode) {
    return NextResponse.json(
      { error: "Name, email, and postal code are required." },
      { status: 400 },
    );
  }

  const profile = await upsertUserProfile(session.user.id, {
    name,
    email,
    postalCode,
  });

  return NextResponse.json({
    profile: {
      name: profile.name ?? "",
      email: profile.email ?? "",
      postalCode: profile.postalCode ?? "",
    },
  });
}
