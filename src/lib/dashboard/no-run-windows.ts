// First reader/writer of the no_run_windows table (migration 030). A no-run
// window is an explicit stretch of days the runner is off — travel, illness, or
// an injury pause. Phase 4 only wires create/delete (the injury "pause" tool +
// its Undo); the classifier + flexible-offer already exclude these dates so a
// paused stretch never reads as missed runs. The plan publisher becoming fully
// no-run-aware is Phase 5.

import { randomUUID } from "node:crypto";

import { pool, type Queryable } from "@/lib/db";

export type NoRunWindow = {
  id: string;
  startDate: string;
  endDate: string;
  reason: string | null;
  reasonKind: "injury" | "illness" | "travel" | "life" | null;
};

type Row = {
  id: string;
  start_date: string | Date;
  end_date: string | Date;
  reason: string | null;
  reason_kind: "injury" | "illness" | "travel" | "life" | null;
};

function ymd(v: string | Date): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : v;
}

function mapRow(r: Row): NoRunWindow {
  return {
    id: r.id,
    startDate: ymd(r.start_date),
    endDate: ymd(r.end_date),
    reason: r.reason,
    reasonKind: r.reason_kind,
  };
}

export async function getNoRunWindowsByUserId(
  userId: string,
): Promise<NoRunWindow[]> {
  const r = await pool.query<Row>(
    `SELECT id, start_date, end_date, reason, reason_kind
     FROM no_run_windows WHERE user_id = $1 ORDER BY start_date`,
    [userId],
  );
  return r.rows.map(mapRow);
}

/** Windows that haven't fully ended yet (end_date >= today, athlete-local). */
export async function getActiveNoRunWindows(
  userId: string,
  today: string,
): Promise<NoRunWindow[]> {
  const r = await pool.query<Row>(
    `SELECT id, start_date, end_date, reason, reason_kind
     FROM no_run_windows
     WHERE user_id = $1 AND end_date >= $2::date
     ORDER BY start_date`,
    [userId, today],
  );
  return r.rows.map(mapRow);
}

export async function createNoRunWindow(
  userId: string,
  w: {
    startDate: string;
    endDate: string;
    reason?: string | null;
    reasonKind?: "injury" | "illness" | "travel" | "life" | null;
    id?: string;
  },
  db: Queryable = pool,
): Promise<string> {
  const id = w.id ?? randomUUID();
  await db.query(
    `INSERT INTO no_run_windows (id, user_id, start_date, end_date, reason, reason_kind)
     VALUES ($1, $2, $3::date, $4::date, $5, $6)
     ON CONFLICT (id) DO NOTHING`,
    [id, userId, w.startDate, w.endDate, w.reason ?? null, w.reasonKind ?? null],
  );
  return id;
}

export async function deleteNoRunWindow(
  userId: string,
  windowId: string,
  db: Queryable = pool,
): Promise<void> {
  await db.query(
    `DELETE FROM no_run_windows WHERE id = $1 AND user_id = $2`,
    [windowId, userId],
  );
}
