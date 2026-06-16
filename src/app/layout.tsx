import type { Metadata } from "next";

import "./globals.css";
import "./relaunch.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://ultropic.com"),
  title: "Ultropic — AI running coach for Southeast Asia",
  description:
    "Connect your running watch and get a heat-aware training plan that reads your real training and adapts as you go. Built for runners in Singapore and Southeast Asia.",
  openGraph: {
    title: "Ultropic — Train smarter in the heat",
    description:
      "AI running coach for Southeast Asia. A plan built on your real training, with heat-aware pacing.",
    url: "https://ultropic.com",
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
