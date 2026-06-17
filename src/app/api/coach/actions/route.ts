import { NextResponse } from "next/server";

import { listCoachActions, type CoachActionView } from "@/lib/coach/agent";
import { requireSession } from "@/lib/session";

// Surfaceable actions for the panel to reconcile card status (e.g. an Accept /
// Undo done on another device). Tier-0 (silent state/memory) never surfaces.
export async function GET() {
  const session = await requireSession();
  const actions = await listCoachActions(session.user.id, 40);
  const views: CoachActionView[] = actions
    .filter((a) => a.tier > 0)
    .map((a) => ({
      id: a.id,
      tool: a.tool,
      tier: a.tier,
      status: a.status,
      reason: a.reason,
    }));
  return NextResponse.json({ actions: views });
}
