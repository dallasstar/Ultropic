import { requireSession } from "@/lib/session";
import { getRaceInfo } from "@/lib/training-plans/views";

import AppShell from "./app-shell";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireSession();
  const raceInfo = await getRaceInfo(session.user.id);

  return (
    <AppShell
      userName={session.user.name ?? ""}
      raceInfo={raceInfo}
      weekLabel="In training"
    >
      {children}
    </AppShell>
  );
}
