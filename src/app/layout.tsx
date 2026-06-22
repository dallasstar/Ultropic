import type { Metadata } from "next";

import { configuredAppUrl } from "@/lib/app-url";

import "./globals.css";
import "./relaunch.css";

const appUrl = configuredAppUrl();

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: "Ultropic — Singapore-first adaptive running coach",
  description:
    "Ultropic learns from the runs on your watch, adapts your training plan, and sends workouts back to Garmin, COROS, Polar, or Suunto.",
  openGraph: {
    title: "Ultropic — A running coach that changes the plan",
    description:
      "Singapore-first adaptive coaching: runs in from your watch, workouts back to your watch.",
    url: appUrl,
    siteName: "Ultropic",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
