import { after, NextResponse } from "next/server";

import {
  getUserIdsByAthleteId,
  recordDeviceConnected,
} from "@/lib/intervals/connections";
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

type WebhookEvent = { athlete_id?: string | number; type?: string };
type WebhookBody = { secret?: string; events?: WebhookEvent[] };

/** Distinct athlete ids in `body` with an event of `type`. */
function athleteIdsForType(body: WebhookBody, type: string): string[] {
  const ids = new Set<string>();
  for (const e of body.events ?? []) {
    if (e?.type === type && e.athlete_id != null) {
      ids.add(String(e.athlete_id));
    }
  }
  return [...ids];
}

// A new run → refresh the runner (sync → match → judge for feedback). The
// other types are ignored (ACTIVITY_ANALYZED is just a re-analysis).
export function triggerAthleteIds(body: WebhookBody): string[] {
  return athleteIdsForType(body, "ACTIVITY_UPLOADED");
}

// Athlete linked a watch to Intervals → record it so the UI can show "connected,
// waiting for your first run" before any activity has arrived.
export function connectedServiceAthleteIds(body: WebhookBody): string[] {
  return athleteIdsForType(body, "CONNECTED_SERVICE");
}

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

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json().catch(() => null)) as WebhookBody | null;
  if (!body || !isAuthorized(req, body)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const uploads = triggerAthleteIds(body);
  const connects = connectedServiceAthleteIds(body);

  if (uploads.length > 0 || connects.length > 0) {
    // Do everything AFTER acking, so Intervals gets a fast 2xx and doesn't retry.
    after(async () => {
      // CONNECTED_SERVICE: cheap — just stamp that a watch is now linked.
      for (const athleteId of connects) {
        const userIds = await getUserIdsByAthleteId(athleteId).catch(() => []);
        for (const userId of userIds) {
          await recordDeviceConnected(userId).catch(() => {});
        }
      }
      // ACTIVITY_UPLOADED: refresh the runner. Best-effort + idempotent —
      // syncIntervalsData is forced (the webhook means there's fresh data),
      // matchCompletedActivities no-ops on already-matched runs, and
      // generatePendingFeedback judges each run once (feedback_considered_at), so
      // a duplicate delivery is harmless.
      for (const athleteId of uploads) {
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
