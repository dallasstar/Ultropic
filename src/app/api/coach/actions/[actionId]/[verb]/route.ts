import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { getCoachAction } from "@/lib/coach/agent";
import { resolveAction, type ResolveVerb } from "@/lib/coach/action-resolve";
import { setMessageAdaptations } from "@/lib/coach/store";
import { requireSession } from "@/lib/session";

const VERBS: ResolveVerb[] = ["accept", "dismiss", "undo"];

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ actionId: string; verb: string }> },
) {
  const session = await requireSession();
  const userId = session.user.id;
  const gate = await apiEntitlementGate(userId);
  if (gate) return gate;

  const { actionId, verb } = await params;
  if (!VERBS.includes(verb as ResolveVerb)) {
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }

  const action = await getCoachAction(userId, actionId);
  if (!action) {
    return NextResponse.json({ error: "Action not found." }, { status: 404 });
  }

  const result = await resolveAction(userId, actionId, verb as ResolveVerb);
  // Persist the accept-time adaptations onto the linked message so the
  // "Plan updated" chip survives a reload (proposed actions compute them only
  // when accepted). Best-effort — never fail the resolve over the chip.
  if (verb === "accept" && result.adaptations?.length) {
    await setMessageAdaptations(userId, actionId, result.adaptations).catch(() => {});
  }
  return NextResponse.json(result);
}
