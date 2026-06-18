import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { switchPlanMode } from "@/lib/coach/plan-mode";
import { requireSession } from "@/lib/session";

// Toggle the off-ramp. Switching to flexible is one tap (low-friction by design —
// it exists to keep a busy runner training instead of quitting). Both directions
// regenerate the plan: flexible suspends the ramp to a light maintenance hold;
// structured rebuilds the goal-paced plan. Shares switchPlanMode() with the
// in-chat switch_plan_mode tool — identical audit + regen semantics.
export async function POST(request: Request) {
  const session = await requireSession();
  const userId = session.user.id;

  const gate = await apiEntitlementGate(userId);
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as { mode?: string } | null;
  const mode =
    body?.mode === "flexible" ? "flexible" : body?.mode === "structured" ? "structured" : null;
  if (!mode) {
    return NextResponse.json(
      { error: "mode must be 'structured' or 'flexible'." },
      { status: 400 },
    );
  }

  const result = await switchPlanMode(userId, mode);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({
    planMode: result.mode,
    unchanged: result.unchanged,
    regenerating: !result.unchanged,
  });
}
