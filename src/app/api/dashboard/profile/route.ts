import { NextResponse } from "next/server";

import {
  getUserProfileByUserId,
  setUserCoordinates,
  upsertUserProfile,
} from "@/lib/dashboard/user-settings";
import { geocodeSingaporePostal } from "@/lib/location/onemap";
import { requireSession } from "@/lib/session";
import { DEFAULT_TIMEZONE, isValidTimeZone } from "@/lib/time";

export async function GET() {
  const session = await requireSession();
  const profile = await getUserProfileByUserId(session.user.id);

  return NextResponse.json({
    profile: {
      name: profile?.name ?? session.user.name ?? "",
      email: profile?.email ?? session.user.email ?? "",
      postalCode: profile?.postalCode ?? "",
      timezone: profile?.timezone ?? DEFAULT_TIMEZONE,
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
  const timezoneRaw =
    typeof payload?.timezone === "string" ? payload.timezone.trim() : "";
  const timezone = isValidTimeZone(timezoneRaw) ? timezoneRaw : DEFAULT_TIMEZONE;

  if (!name || !email || !postalCode) {
    return NextResponse.json(
      { error: "Name, email, and postal code are required." },
      { status: 400 },
    );
  }

  const before = await getUserProfileByUserId(session.user.id);
  const profile = await upsertUserProfile(session.user.id, {
    name,
    email,
    postalCode,
    timezone,
  });

  // Geocode the home base (OneMap resolves SG postals building-precise) when
  // the postal changed or we have no fix yet. Best-effort and inline — it's a
  // single cached call; weather + route proximity both feed off the result.
  if (
    before?.postalCode !== postalCode ||
    before?.latitude == null ||
    before?.longitude == null
  ) {
    try {
      const coords = await geocodeSingaporePostal(postalCode);
      if (coords) {
        await setUserCoordinates(session.user.id, coords.lat, coords.lon);
      }
    } catch {
      // keep whatever fix we had; coordinates are enrichment, not a requirement
    }
  }

  return NextResponse.json({
    profile: {
      name: profile.name ?? "",
      email: profile.email ?? "",
      postalCode: profile.postalCode ?? "",
      timezone: profile.timezone,
    },
  });
}
