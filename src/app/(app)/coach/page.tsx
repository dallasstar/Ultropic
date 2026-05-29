import { getCoachMessages } from "@/lib/coach/store";
import { requireSession } from "@/lib/session";

import CoachClient from "./coach-client";

export default async function CoachPage() {
  const session = await requireSession();
  const messages = await getCoachMessages(session.user.id);
  return <CoachClient initialMessages={messages} />;
}
