import { notFound } from "next/navigation";

import { buildRunDetail } from "@/lib/runs/detail";
import { requireUserId } from "@/lib/session";

import SessionDetail from "../session-detail";

// Self-directed run (keyed by Intervals.icu activity id).
export default async function RunDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const userId = await requireUserId();
  const detail = await buildRunDetail(userId, id, { fetchIfMissing: true });
  if (!detail) {
    notFound();
  }
  return <SessionDetail detail={detail} />;
}
