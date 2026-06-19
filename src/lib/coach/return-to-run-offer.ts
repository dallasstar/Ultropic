import { recordCoachAction } from "@/lib/coach/agent";
import { policyForTool } from "@/lib/coach/action-policy";
import { inferNoRunReasonKind } from "@/lib/coach/recovery-policy";
import { addCoachMessage } from "@/lib/coach/store";
import { getTrainingConfigurationByUserId, getUserTimezone } from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { shiftDays, startOfLocalDayInUtc, todayInTimeZone } from "@/lib/time";
import { weeksToRace } from "@/lib/training-plans/views";

type EndedWindowRow = {
  id: string;
  start_date: string | Date;
  end_date: string | Date;
  reason: string | null;
  reason_kind: "injury" | "illness" | "travel" | "life" | null;
};

function ymd(v: string | Date): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : v;
}

function daysBetween(from: string, to: string) {
  const a = new Date(`${from}T00:00:00.000Z`).getTime();
  const b = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

function message(kind: "injury" | "illness", longLayoff: boolean, nearRace: boolean) {
  if (longLayoff && nearRace) {
    return [
      `Your ${kind} break has ended, but this is enough time off close to race day that I don't want you chasing the old plan.`,
      "",
      "I can help you return with easy running first, and we should also revise the goal or rebuild the plan so the next block is realistic.",
    ].join("\n");
  }
  return [
    `Your ${kind} break has ended. Before you go back to quality work, let's make the first few days easy so you can check that running feels normal again.`,
    "",
    "Want me to turn the next few sessions into an easy return-to-run stretch? If symptoms are still present, keep resting and consider getting professional advice.",
  ].join("\n");
}

export async function maybeOfferReturnToRun(userId: string): Promise<boolean> {
  try {
    const tz = await getUserTimezone(userId);
    const today = todayInTimeZone(tz);
    const dayStart = startOfLocalDayInUtc(tz);

    const spokeToday = await pool.query(
      `SELECT 1 FROM coach_messages
       WHERE user_id = $1 AND role = 'coach' AND created_at >= $2
       LIMIT 1`,
      [userId, dayStart],
    );
    if ((spokeToday.rowCount ?? 0) > 0) return false;

    const row = (
      await pool.query<EndedWindowRow>(
        `SELECT id, start_date, end_date, reason, reason_kind
         FROM no_run_windows
         WHERE user_id = $1
           AND end_date < $2::date
           AND end_date >= ($2::date - 3)
         ORDER BY end_date DESC
         LIMIT 1`,
        [userId, today],
      )
    ).rows[0];
    if (!row) return false;

    const kind = row.reason_kind ?? inferNoRunReasonKind(row.reason);
    if (kind !== "injury" && kind !== "illness") return false;

    const already = await pool.query(
      `SELECT 1 FROM coach_actions
       WHERE user_id = $1
         AND tool = 'return_to_run'
         AND params->>'noRunWindowId' = $2
       LIMIT 1`,
      [userId, row.id],
    );
    if ((already.rowCount ?? 0) > 0) return false;

    const startDate = ymd(row.start_date);
    const endDate = ymd(row.end_date);
    const daysOff = daysBetween(startDate, endDate) + 1;
    if (daysOff <= 3) return false;

    const config = await getTrainingConfigurationByUserId(userId);
    const wtr = weeksToRace(config?.raceDate, today);
    const longLayoff = daysOff >= 10;
    const nearRace = wtr != null && wtr >= 0 && wtr <= 8;
    const actionEnd = shiftDays(today, longLayoff ? 6 : 3);

    const actionId = await recordCoachAction(userId, {
      tool: "return_to_run",
      tier: 2,
      status: "proposed",
      reason: longLayoff && nearRace ? "Return gradually and revise the goal" : "Easy return-to-run stretch",
      params: {
        noRunWindowId: row.id,
        reasonKind: kind,
        startDate: today,
        endDate: actionEnd,
        mode: longLayoff ? "half_volume" : "quality_to_easy",
        goalRevisionRecommended: longLayoff && nearRace,
        policy: await policyForTool(userId, "return_to_run", {
          reason: longLayoff && nearRace ? "revise_goal_after_layoff" : "return_to_run",
          affectedDates: [today, actionEnd],
        }),
      },
    });
    await addCoachMessage(
      userId,
      "coach",
      message(kind, longLayoff, nearRace),
      null,
      null,
      actionId,
    );
    return true;
  } catch {
    return false;
  }
}
