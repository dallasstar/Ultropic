import { requireSession } from "@/lib/session";
import { getWeekView } from "@/lib/training-plans/views";

import WeekClient from "./week-client";

export default async function WeekPage({
  searchParams,
}: {
  searchParams: Promise<{ w?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const offset = Number.parseInt(params.w ?? "0", 10) || 0;
  const view = await getWeekView(session.user.id, offset);
  return <WeekClient view={view} />;
}
