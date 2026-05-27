import { NextResponse } from "next/server";

import {
  deleteConnection,
  getConnectionByUserId,
  toPublicConnection,
} from "@/lib/intervals/connections";
import { getSession } from "@/lib/session";

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const connection = await getConnectionByUserId(session.user.id);
    return NextResponse.json(toPublicConnection(connection));
  } catch (error) {
    console.error("[Intervals status]", error);
    return NextResponse.json(
      { error: "Failed to load Intervals connection status." },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await deleteConnection(session.user.id);
    return NextResponse.json({ linked: false });
  } catch (error) {
    console.error("[Intervals unlink]", error);
    return NextResponse.json(
      { error: "Failed to unlink Intervals account." },
      { status: 500 },
    );
  }
}
