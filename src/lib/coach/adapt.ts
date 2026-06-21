import type { CoachAdaptation } from "@/lib/coach/store";
import {
  validateDelayStressPattern,
  validateRescheduleStressPattern,
} from "@/lib/coach/stress-pattern";
import type { Queryable } from "@/lib/db";
import {
  createNoRunWindow,
  deleteNoRunWindow,
  type NoRunWindow,
} from "@/lib/dashboard/no-run-windows";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { withUserLockAndTransaction } from "@/lib/locks";
import { todayInTimeZone } from "@/lib/time";
import {
  publishCurrentWindow,
  type CalendarSyncResult,
} from "@/lib/training-plans/calendar-sync";
import { getPlanRollState } from "@/lib/training-plans/macro-store";
import {
  getWorkoutByDate,
  getWorkoutsInRange,
  overwriteWorkoutPrescription,
  type StoredTrainingPlanWorkout,
  type WorkoutPrescriptionFields,
} from "@/lib/training-plans/store";
import { rollingWindowEnd } from "@/lib/training-plans/window-range";

export type ProposedChange = {
  date: string;
  type: string | null;
  description: string | null;
  planned_distance_km: number | null;
  planned_duration_min: number | null;
};

// A full-prescription before-image, captured before a mutation so the edit can
// be restored exactly on Undo. Stored in coach_actions.before_snapshot.
export type WorkoutSnapshot = { id: string; date: string } & WorkoutPrescriptionFields;

export type AdaptResult = {
  adaptations: CoachAdaptation[];
  beforeSnapshot: { workouts: WorkoutSnapshot[] };
  sync?: CalendarSyncResult;
};

const EMPTY: AdaptResult = { adaptations: [], beforeSnapshot: { workouts: [] } };

function weekday(date: string) {
  return new Intl.DateTimeFormat("en", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function label(type: string | null, km: number | null) {
  const t = type ?? "session";
  return km != null ? `${t} ${km}km` : t;
}

function presc(w: StoredTrainingPlanWorkout): WorkoutPrescriptionFields {
  return {
    workoutType: w.workoutType,
    description: w.description,
    plannedDistanceKm: w.plannedDistanceKm,
    plannedDurationMin: w.plannedDurationMin,
    targetPaceMinSPerKm: w.targetPaceMinSPerKm,
    targetPaceMaxSPerKm: w.targetPaceMaxSPerKm,
    targetHrZone: w.targetHrZone,
    targetElevationGainM: w.targetElevationGainM,
    structure: w.structure ?? [],
    coachRationale: w.coachRationale,
  };
}

function snapshot(w: StoredTrainingPlanWorkout): WorkoutSnapshot {
  return { id: w.id, date: w.date, ...presc(w) };
}

/**
 * Clamp a requested [start, end] to the actionable range: no earlier than today,
 * no later than the visible rolling window end (athlete-local).
 */
function clampToWindow(
  today: string,
  start: string,
  end: string,
  windowEnd = rollingWindowEnd(today),
) {
  const from = start < today ? today : start;
  const to = end > windowEnd ? windowEnd : end;
  return { from, to, windowEnd };
}

async function actionableWindowEnd(userId: string, today: string) {
  const state = await getPlanRollState(userId).catch(() => null);
  return rollingWindowEnd(today, state?.structuredStartDate);
}

/**
 * Snapshot the before-image for a future date range against a specific executor —
 * the caller's transaction client (so the before-image is read under the same lock
 * that does the mutation) or the pool. Captures every not-yet-completed day in
 * [start, end] (clamped to today..window), so Undo always has a faithful snapshot
 * even if the mutation is still in flight or fails (a superset of the touched rows
 * is fine — restoring an unchanged row is a no-op). `today` is passed in so it's
 * consistent with the caller's clamps.
 */
export async function snapshotRangeTx(
  db: Queryable,
  userId: string,
  start: string,
  end: string,
  today: string,
): Promise<WorkoutSnapshot[]> {
  const { from, to } = clampToWindow(today, start, end);
  if (to < from) return [];
  const days = (await getWorkoutsInRange(userId, from, to, db)).filter(
    (w) => w.status !== "completed",
  );
  return days.map(snapshot);
}

function isRest(type: string | null) {
  return (type ?? "").toLowerCase() === "rest";
}

const QUALITY_HINTS = [
  "tempo",
  "threshold",
  "interval",
  "vo2",
  "fartlek",
  "hill",
  "race",
  "long",
  "speed",
  "progression",
  "workout",
  "quality",
];

function isQualityType(type: string | null) {
  const t = (type ?? "").toLowerCase();
  if (!t || t.includes("easy") || t.includes("recovery") || isRest(type)) {
    return false;
  }
  return QUALITY_HINTS.some((h) => t.includes(h));
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

/** Republish the rolling window to Intervals; best-effort (edits are saved regardless). */
export async function republishUserWindow(userId: string): Promise<CalendarSyncResult> {
  return republish(userId);
}

async function republish(userId: string): Promise<CalendarSyncResult> {
  return publishCurrentWindow(userId);
}

function adjustedPrescription(
  workout: StoredTrainingPlanWorkout,
  change: ProposedChange,
): WorkoutPrescriptionFields {
  const nextType = change.type ?? workout.workoutType;
  const isRest = (nextType ?? "").toLowerCase() === "rest";
  const nextDistance = isRest
    ? null
    : change.planned_distance_km != null
      ? change.planned_distance_km
      : workout.plannedDistanceKm;
  const nextDuration = isRest
    ? null
    : change.planned_duration_min != null
      ? change.planned_duration_min
      : workout.plannedDurationMin;
  const typeChanged =
    change.type != null &&
    change.type.toLowerCase() !== (workout.workoutType ?? "").toLowerCase();
  const distanceChanged =
    change.planned_distance_km != null &&
    change.planned_distance_km !== workout.plannedDistanceKm;
  const durationChanged =
    change.planned_duration_min != null &&
    change.planned_duration_min !== workout.plannedDurationMin;
  const materialChange = isRest || typeChanged || distanceChanged || durationChanged;

  return {
    workoutType: nextType,
    description:
      change.description ??
      (isRest ? "Rest day." : workout.description),
    plannedDistanceKm: nextDistance,
    plannedDurationMin: nextDuration,
    targetPaceMinSPerKm: materialChange ? null : workout.targetPaceMinSPerKm,
    targetPaceMaxSPerKm: materialChange ? null : workout.targetPaceMaxSPerKm,
    targetHrZone: materialChange ? null : workout.targetHrZone,
    targetElevationGainM: materialChange ? null : workout.targetElevationGainM,
    structure: materialChange ? [] : workout.structure ?? [],
    coachRationale: materialChange ? "Adjusted by coach." : workout.coachRationale,
  };
}

/**
 * Apply coach-proposed workout changes. Guardrails: only future,
 * not-yet-completed days inside the visible rolling window; capped; only the
 * fields the coach set. Re-publishes the window so Intervals stays in sync.
 * Returns human-readable old→new summaries for the "Plan updated" card, plus a
 * before-snapshot so the edit can be undone in one tap.
 */
export async function applyPlanAdjustments(
  userId: string,
  changes: ProposedChange[],
): Promise<AdaptResult> {
  const today = todayInTimeZone(await getUserTimezone(userId));
  const windowEnd = await actionableWindowEnd(userId, today);
  const result = await withUserLockAndTransaction(
    userId,
    { blocking: true },
    async (client) => {
      const applied: CoachAdaptation[] = [];
      const before: WorkoutSnapshot[] = [];

      for (const change of changes.slice(0, 10)) {
        if (!change?.date || change.date < today || change.date > windowEnd) {
          continue;
        }
        const workout = await getWorkoutByDate(userId, change.date, client);
        if (!workout || workout.status === "completed") {
          continue;
        }

        before.push(snapshot(workout));

        const beforeLabel = label(workout.workoutType, workout.plannedDistanceKm);
        const afterLabel = label(
          change.type ?? workout.workoutType,
          change.planned_distance_km ?? workout.plannedDistanceKm,
        );

        await overwriteWorkoutPrescription(
          workout.id,
          adjustedPrescription(workout, change),
          client,
        );

        applied.push({
          date: change.date,
          summary:
            beforeLabel === afterLabel
              ? `${weekday(change.date)}: ${afterLabel}`
              : `${weekday(change.date)}: ${beforeLabel} → ${afterLabel}`,
        });
      }

      return { adaptations: applied, beforeSnapshot: { workouts: before } };
    },
  );

  const final = result ?? EMPTY;
  // Republish AFTER the transaction commits and the lock is released — the
  // Intervals round-trip must never run while holding the pooled connection.
  const sync = final.adaptations.length > 0 ? await republish(userId) : undefined;
  return { ...final, sync };
}

/**
 * "Delay by a day" for the ambitious runner who missed a session: slide the
 * whole upcoming sequence forward one training slot and re-insert the missed
 * session's prescription at the front. Implemented by ROTATING full
 * prescriptions between rows (NOT by mutating workout_date) — workout dates and
 * their date-derived Intervals external_ids stay put, so the calendar never
 * orphans an event. The tail session beyond the window rolls off (it would be
 * re-detailed by the roll-forward anyway).
 */
const REST_PRESCRIPTION: WorkoutPrescriptionFields = {
  workoutType: "rest",
  description: "Rest day.",
  plannedDistanceKm: null,
  plannedDurationMin: null,
  targetPaceMinSPerKm: null,
  targetPaceMaxSPerKm: null,
  targetHrZone: null,
  targetElevationGainM: null,
  structure: [],
  coachRationale: "Session moved to another day.",
};

/**
 * Reschedule a session WITHIN the rolling window by ROTATING full prescriptions
 * between two fixed-date rows — never touching workout_date. That is the whole
 * safety point: workout_date (and the date-derived Intervals external_id) stay
 * put, so the calendar republish updates events in place and never orphans the
 * old date. publishWindow's stale-cleanup deletes the event for a day that turns
 * into rest and pushes the new run on the other day. Carries the EXACT
 * prescription (paces + structure), so the moved session keeps its detail.
 *
 *  - "swap": exchange the two days' prescriptions (e.g. drop the long run onto a
 *    rest day and vice-versa).
 *  - "move": put `fromDate`'s session on `toDate` and rest `fromDate`.
 *
 * Future, not-yet-completed days only; snapshots both for one-tap Undo.
 */
export async function reschedulePrescription(
  userId: string,
  fromDate: string,
  toDate: string,
  mode: "swap" | "move",
): Promise<AdaptResult> {
  if (fromDate === toDate) return EMPTY;
  const today = todayInTimeZone(await getUserTimezone(userId));
  const windowEnd = await actionableWindowEnd(userId, today);
  for (const d of [fromDate, toDate]) {
    if (d < today || d > windowEnd) return EMPTY;
  }

  const result = await withUserLockAndTransaction(
    userId,
    { blocking: true },
    async (client) => {
      const from = await getWorkoutByDate(userId, fromDate, client);
      const to = await getWorkoutByDate(userId, toDate, client);
      if (!from || !to) return EMPTY;
      if (from.status === "completed" || to.status === "completed") return EMPTY;
      const stress = await validateRescheduleStressPattern(
        userId,
        fromDate,
        toDate,
        mode,
        client,
      );
      if (!stress.ok) return EMPTY;

      const before: WorkoutSnapshot[] = [snapshot(from), snapshot(to)];
      const fromPresc = presc(from);
      const toPresc = presc(to);

      // toDate always receives fromDate's session; fromDate gets toDate's old
      // content (swap) or rest (move).
      await overwriteWorkoutPrescription(to.id, fromPresc, client);
      await overwriteWorkoutPrescription(
        from.id,
        mode === "swap" ? toPresc : REST_PRESCRIPTION,
        client,
      );

      const adaptations: CoachAdaptation[] = [
        {
          date: toDate,
          summary: `${weekday(toDate)}: now ${label(fromPresc.workoutType, fromPresc.plannedDistanceKm)}`,
        },
        {
          date: fromDate,
          summary:
            mode === "swap"
              ? `${weekday(fromDate)}: now ${label(toPresc.workoutType, toPresc.plannedDistanceKm)}`
              : `${weekday(fromDate)}: rest`,
        },
      ];
      return { adaptations, beforeSnapshot: { workouts: before } };
    },
  );
  const final = result ?? EMPTY;
  const sync = final.adaptations.length > 0 ? await republish(userId) : undefined;
  return { ...final, sync };
}

export async function delayByRewrite(
  userId: string,
  missedDate: string,
  reason: string,
): Promise<AdaptResult> {
  const today = todayInTimeZone(await getUserTimezone(userId));
  const windowEnd = await actionableWindowEnd(userId, today);
  const result = await withUserLockAndTransaction(
    userId,
    { blocking: true },
    async (client) => {
      const missed = await getWorkoutByDate(userId, missedDate, client);
      if (!missed || isRest(missed.workoutType)) return EMPTY;
      const stress = await validateDelayStressPattern(userId, missedDate, client);
      if (!stress.ok) return EMPTY;

      const slots = (await getWorkoutsInRange(userId, today, windowEnd, client)).filter(
        (w) =>
          w.status !== "completed" &&
          !isRest(w.workoutType) &&
          // Exclude the missed day itself (if it's today/future) so its prescription
          // isn't both the inserted content AND a slot — which would duplicate it.
          w.date !== missedDate,
      );
      if (slots.length === 0) return EMPTY;

      const before = slots.map(snapshot);
      // Contents to write, front-loaded with the missed session: each slot takes
      // the previous slot's old prescription; the last slot's old content drops.
      const incoming: WorkoutPrescriptionFields[] = [
        presc(missed),
        ...slots.slice(0, -1).map(presc),
      ];
      for (let i = 0; i < slots.length; i += 1) {
        await overwriteWorkoutPrescription(slots[i].id, incoming[i], client);
      }

      const front = slots[0];
      return {
        adaptations: [
          {
            date: front.date,
            summary: `Plan shifted forward a day — ${label(
              missed.workoutType,
              missed.plannedDistanceKm,
            )} picked up ${weekday(front.date)}.`,
          },
        ],
        beforeSnapshot: { workouts: before },
      } satisfies AdaptResult;
    },
  );
  const final = result ?? EMPTY;
  const sync = final.adaptations.length > 0 ? await republish(userId) : undefined;
  return { ...final, sync };
}

export type EaseMode =
  | "quality_to_easy"
  | "half_volume"
  | "deload"
  | "deload_mild"
  | "deload_severe";

function easedPrescription(
  w: StoredTrainingPlanWorkout,
  mode: EaseMode,
): WorkoutPrescriptionFields | null {
  if (mode === "deload_mild") {
    if (!isQualityType(w.workoutType)) return null;
    const km = w.plannedDistanceKm != null ? round1(w.plannedDistanceKm * 0.75) : null;
    const dur =
      w.plannedDurationMin != null ? Math.round(w.plannedDurationMin * 0.65) : null;
    return {
      workoutType: "easy",
      description: km
        ? `Easy ${km}km — a short recovery reset, no hard running today.`
        : "Easy run — a short recovery reset, no hard running today.",
      plannedDistanceKm: km,
      plannedDurationMin: dur,
      targetPaceMinSPerKm: null,
      targetPaceMaxSPerKm: null,
      targetHrZone: 2,
      targetElevationGainM: null,
      structure: [],
      coachRationale: "Mild deload: quality changed to easy for recovery.",
    };
  }
  if (mode === "deload" || mode === "deload_severe") {
    // A recovery week: strip ALL intensity (every running day → easy, no vert
    // even on a hilly goal), cut volume hard. Deeper than half_volume, which
    // keeps the type + pace + climbing.
    if (isRest(w.workoutType)) return null;
    const isLong = (w.workoutType ?? "").toLowerCase() === "long";
    const kmFactor =
      mode === "deload_severe" ? (isLong ? 0.5 : 0.4) : isLong ? 0.6 : 0.5;
    const durationFactor = mode === "deload_severe" ? 0.45 : 0.55;
    const km =
      w.plannedDistanceKm != null
        ? round1(w.plannedDistanceKm * kmFactor)
        : null;
    const rawDur =
      w.plannedDurationMin != null
        ? Math.round(w.plannedDurationMin * durationFactor)
        : null;
    const dur =
      mode === "deload_severe" && rawDur != null ? Math.min(rawDur, 60) : rawDur;
    return {
      workoutType: "easy",
      description: km
        ? `Easy recovery ${km}km — ${mode === "deload_severe" ? "deep " : ""}deload, keep it genuinely relaxed and let the body absorb the work.`
        : `Easy recovery run — ${mode === "deload_severe" ? "deep " : ""}deload, keep it genuinely relaxed.`,
      plannedDistanceKm: km,
      plannedDurationMin: dur,
      targetPaceMinSPerKm: null,
      targetPaceMaxSPerKm: null,
      targetHrZone: 2,
      targetElevationGainM: null,
      structure: [],
      coachRationale:
        mode === "deload_severe"
          ? "Severe deload: deep volume cut and all intensity removed."
          : "Deload: volume + intensity cut for recovery.",
    };
  }
  if (mode === "quality_to_easy") {
    if (!isQualityType(w.workoutType)) return null; // leave easy/recovery days be
    const km = w.plannedDistanceKm != null ? round1(w.plannedDistanceKm * 0.8) : null;
    const dur =
      w.plannedDurationMin != null ? Math.round(w.plannedDurationMin * 0.7) : null;
    return {
      workoutType: "easy",
      description: km
        ? `Easy ${km}km at a conversational pace — easing back this stretch, so keep it relaxed and skip the numbers.`
        : "Easy run at a conversational pace — easing back this stretch, keep it relaxed.",
      plannedDistanceKm: km,
      plannedDurationMin: dur,
      targetPaceMinSPerKm: null,
      targetPaceMaxSPerKm: null,
      targetHrZone: 2,
      targetElevationGainM: null,
      structure: [],
      coachRationale: "Eased from a quality session to relieve pressure.",
    };
  }
  // half_volume: keep the intent, halve the load, drop the now-stale breakdown.
  if (isRest(w.workoutType)) return null;
  const km = w.plannedDistanceKm != null ? round1(w.plannedDistanceKm * 0.5) : null;
  const dur =
    w.plannedDurationMin != null ? Math.round(w.plannedDurationMin * 0.6) : null;
  return {
    workoutType: w.workoutType,
    description: km
      ? `About ${km}km today — half the usual volume while you recover. Keep the effort honest but short.`
      : `Half the usual volume today while you recover.`,
    plannedDistanceKm: km,
    plannedDurationMin: dur,
    targetPaceMinSPerKm: w.targetPaceMinSPerKm,
    targetPaceMaxSPerKm: w.targetPaceMaxSPerKm,
    targetHrZone: w.targetHrZone,
    targetElevationGainM: null,
    structure: [],
    coachRationale: "Volume trimmed to ease the load.",
  };
}

/**
 * Ease-the-plan CORE: runs every read + write through the caller's transaction
 * client (NO lock, NO republish of its own). The accept path calls this inside
 * the SAME locked transaction that claims the action, so the claim, the
 * before-image, and the edits all commit or roll back together. Future,
 * not-yet-completed, non-rest days only; snapshots each touched day for Undo.
 */
export async function easePlanInRangeTx(
  client: Queryable,
  userId: string,
  start: string,
  end: string,
  mode: EaseMode,
  _reason: string,
  today: string,
): Promise<AdaptResult> {
  const { from, to } = clampToWindow(today, start, end);
  if (to < from) return EMPTY;

  const days = (await getWorkoutsInRange(userId, from, to, client)).filter(
    (w) => w.status !== "completed",
  );
  const before: WorkoutSnapshot[] = [];
  const applied: CoachAdaptation[] = [];

  for (const w of days) {
    const next = easedPrescription(w, mode);
    if (!next) continue;
    before.push(snapshot(w));
    await overwriteWorkoutPrescription(w.id, next, client);
    applied.push({
      date: w.date,
      summary: `${weekday(w.date)}: ${label(
        w.workoutType,
        w.plannedDistanceKm,
      )} → ${label(next.workoutType, next.plannedDistanceKm)}`,
    });
  }

  return { adaptations: applied, beforeSnapshot: { workouts: before } };
}

/**
 * Pause running over a date range — set the days to rest AND record the no-run
 * window, both in ONE transaction so a paused stretch and its exclusion window
 * commit together (or not at all). The rest-conversions are clamped to the
 * visible rolling window; the no-run window spans the full requested [start, end]
 * (an injury pause can legitimately run longer than the published window).
 * Pass `noRunWindowId` (pre-minted by the caller so it lives in the Undo
 * snapshot before the row exists) to create the window.
 */
export async function pausePlanInRangeTx(
  client: Queryable,
  userId: string,
  start: string,
  end: string,
  reason: string,
  noRunWindowId: string | undefined,
  today: string,
  reasonKind?: NoRunWindow["reasonKind"],
): Promise<AdaptResult> {
  const { from, to } = clampToWindow(today, start, end);
  const before: WorkoutSnapshot[] = [];
  const applied: CoachAdaptation[] = [];

  if (to >= from) {
    const days = (await getWorkoutsInRange(userId, from, to, client)).filter(
      (w) => w.status !== "completed" && !isRest(w.workoutType),
    );
    for (const w of days) {
      before.push(snapshot(w));
      await overwriteWorkoutPrescription(
        w.id,
        {
          workoutType: "rest",
          description: reason
            ? `Rest — recovering. ${reason}`.slice(0, 240)
            : "Rest — recovering.",
          plannedDistanceKm: null,
          plannedDurationMin: null,
          targetPaceMinSPerKm: null,
          targetPaceMaxSPerKm: null,
          targetHrZone: null,
          targetElevationGainM: null,
          structure: [],
          coachRationale: "Paused for recovery.",
        },
        client,
      );
      applied.push({ date: w.date, summary: `${weekday(w.date)}: rest` });
    }
  }

  // The no-run window joins the SAME transaction (ON CONFLICT DO NOTHING, so
  // a racing Undo that deleted it first can't be resurrected here).
  if (noRunWindowId) {
    await createNoRunWindow(
      userId,
      { id: noRunWindowId, startDate: start, endDate: end, reason, reasonKind },
      client,
    );
  }

  return { adaptations: applied, beforeSnapshot: { workouts: before } };
}

/**
 * Restore a before-snapshot exactly (one-tap Undo) — all the workout rows AND
 * (for a paused stretch) the no-run window deletion in ONE transaction, so Undo
 * is all-or-nothing. Returns the number of workouts restored.
 */
export async function restoreWorkoutSnapshotsTx(
  client: Queryable,
  userId: string,
  snapshots: WorkoutSnapshot[],
  noRunWindowId?: string,
): Promise<number> {
  const valid = Array.isArray(snapshots) ? snapshots.filter((s) => s?.id) : [];
  let n = 0;
  for (const s of valid) {
    await overwriteWorkoutPrescription(
      s.id,
      {
        workoutType: s.workoutType,
        description: s.description,
        plannedDistanceKm: s.plannedDistanceKm,
        plannedDurationMin: s.plannedDurationMin,
        targetPaceMinSPerKm: s.targetPaceMinSPerKm,
        targetPaceMaxSPerKm: s.targetPaceMaxSPerKm,
        targetHrZone: s.targetHrZone,
        targetElevationGainM: s.targetElevationGainM,
        structure: s.structure ?? [],
        coachRationale: s.coachRationale,
      },
      client,
    );
    n += 1;
  }
  if (noRunWindowId) await deleteNoRunWindow(userId, noRunWindowId, client);
  return n;
}
