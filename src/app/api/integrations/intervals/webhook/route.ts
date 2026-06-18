import { after, NextResponse } from "next/server";

import { getUserIdsByAthleteId } from "@/lib/intervals/connections";
import { syncIntervalsData } from "@/lib/intervals/sync";
import { generatePendingFeedback } from "@/lib/training-plans/feedback";
import { matchCompletedActivities } from "@/lib/training-plans/match-activities";

// Inbound Intervals.icu webhook. We subscribe to ACTIVITY_UPLOADED only: when a
// runner's watch syncs a new run, Intervals POSTs here, and we refresh THAT
// runner (sync → match → judge for feedback) — the same pipeline the page-load
// after() chain runs, but event-driven, so a DORMANT runner gets post-run
// coaching without opening the app. Any coach message it writes is left for the
// hourly proactive sweep to deliver (quiet-hours, daily cap, unsubscribe all
// still apply). The endpoint is secured by the shared secret Intervals echoes in
// the payload (+ an optional Authorization header) and is in proxy OPEN_PATHS so
// the staging gate doesn't block it.

export const dynamic = "force-dynamic";

// The events we act on. ACTIVITY_ANALYZED is "existing activity re-analyzed", so
// it would just reprocess; ACTIVITY_UPLOADED is the new-run trigger.
const TRIGGER_TYPES = new Set(["ACTIVITY_UPLOADED"]);

type WebhookEvent = { athlete_id?: string | number; type?: string };
type WebhookBody = { secret?: string; events?: WebhookEvent[] };

function isAuthorized(req: Request, body: WebhookBody): boolean {
  const secret = process.env.INTERVALS_WEBHOOK_SECRET;
  // Fail closed: with no configured secret we can't verify the sender.
  if (!secret) return false;
  if (body.secret !== secret) return false;
  // Optional second factor: a fixed Authorization header set in the portal.
  const headerSecret = process.env.INTERVALS_WEBHOOK_AUTH;
  if (headerSecret && req.headers.get("authorization") !== headerSecret) {
    return false;
  }
  return true;
}

/** The distinct athlete ids that have a triggering event in this payload. */
export function triggerAthleteIds(body: WebhookBody): string[] {
  const ids = new Set<string>();
  for (const e of body.events ?? []) {
    if (e?.type && TRIGGER_TYPES.has(e.type) && e.athlete_id != null) {
      ids.add(String(e.athlete_id));
    }
  }
  return [...ids];
}

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json().catch(() => null)) as WebhookBody | null;
  if (!body || !isAuthorized(req, body)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const athleteIds = triggerAthleteIds(body);
  if (athleteIds.length > 0) {
    // Do the slow work (Intervals fetch + LLM feedback) AFTER acking, so Intervals
    // gets a fast 2xx and doesn't retry. Best-effort + idempotent: syncIntervalsData
    // is forced (the webhook means there's fresh data), matchCompletedActivities is
    // a no-op for already-matched runs, and generatePendingFeedback judges each run
    // exactly once (feedback_considered_at), so a duplicate delivery is harmless.
    after(async () => {
      for (const athleteId of athleteIds) {
        const userIds = await getUserIdsByAthleteId(athleteId).catch(() => []);
        for (const userId of userIds) {
          try {
            await syncIntervalsData(userId, { force: true });
            await matchCompletedActivities(userId);
            await generatePendingFeedback(userId);
          } catch {
            // One runner's refresh failing must not affect the others.
          }
        }
      }
    });
  }

  // Always ack: unrecognized event types are a no-op 200.
  return NextResponse.json({ ok: true });
}
