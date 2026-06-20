import { getUserProfileByUserId } from "@/lib/dashboard/user-settings";
import { requireUserId } from "@/lib/session";

import ComingSoon from "../coming-soon";

export default async function RoutesPage() {
  const userId = await requireUserId();
  const profile = await getUserProfileByUserId(userId);
  const isSingapore = profile?.countryCode !== "OTHER";

  return (
    <ComingSoon
      title="Routes"
      phase="Coming soon"
      description={
        isSingapore
          ? "Curated Singapore routes with shade, surface and distance-from-you, pre-filtered to each day's session. Arrives once routes are curated."
          : "Curated routes are currently available in Singapore."
      }
    />
  );
}
