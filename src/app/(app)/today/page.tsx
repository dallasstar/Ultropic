import { requireSession } from "@/lib/session";
import { getTodayView } from "@/lib/training-plans/views";

import TodayClient from "./today-client";

export default async function TodayPage() {
  const session = await requireSession();
  const view = await getTodayView(session.user.id);
  return <TodayClient view={view} />;
}
