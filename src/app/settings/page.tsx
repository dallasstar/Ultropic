import { redirect } from "next/navigation";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ success?: string; error?: string; tab?: string }>;
}) {
  const params = await searchParams;
  const dashboardParams = new URLSearchParams({
    tab: params.tab ?? "connections",
  });

  if (params.success) {
    dashboardParams.set("success", params.success);
  }
  if (params.error) {
    dashboardParams.set("error", params.error);
  }

  redirect(`/dashboard?${dashboardParams.toString()}`);
}
