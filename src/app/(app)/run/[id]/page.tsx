import { notFound } from "next/navigation";

import { getTrainingConfigurationByUserId } from "@/lib/dashboard/user-settings";
import { buildRunDetail } from "@/lib/runs/detail";
import { requireUserId } from "@/lib/session";
import { displayModeFor } from "@/lib/training-plans/display";
import { getLatestTrainingPlanByUserId } from "@/lib/training-plans/store";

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
  const [training, plan] = await Promise.all([
    getTrainingConfigurationByUserId(userId),
    getLatestTrainingPlanByUserId(userId),
  ]);
  return (
    <SessionDetail
      detail={detail}
      displayMode={displayModeFor(training, plan?.plan)}
    />
  );
}
