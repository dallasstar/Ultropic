import { redirect } from "next/navigation";

import { requireSession } from "@/lib/session";

export default async function OnboardingPage() {
  await requireSession();
  redirect("/today");
}
