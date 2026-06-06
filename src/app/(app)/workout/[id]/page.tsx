import { notFound } from "next/navigation";

import { buildWorkoutDetail } from "@/lib/runs/detail";
import { requireUserId } from "@/lib/session";

import SessionDetail from "../../run/session-detail";

// Plan day (keyed by workout id) — future, missed or completed.
export default async function WorkoutDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const userId = await requireUserId();
  const detail = await buildWorkoutDetail(userId, id, { fetchIfMissing: true });
  if (!detail) {
    notFound();
  }
  return <SessionDetail detail={detail} />;
}
