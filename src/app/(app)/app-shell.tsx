"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/auth-client";
import type { RaceInfo } from "@/lib/training-plans/views";

export function UltropicMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <rect width="48" height="48" rx="13" fill="#1A1A2E" />
      <path
        d="M15 13 V25 a9 9 0 0 0 18 0 V13"
        fill="none"
        stroke="#9FE1CB"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <circle cx="33" cy="13" r="3.2" fill="#9FE1CB" />
    </svg>
  );
}

type NavItem = { href: string; label: string; group: string };

const NAV: NavItem[] = [
  { href: "/today", label: "Today", group: "Training" },
  { href: "/week", label: "This week", group: "Training" },
  { href: "/plan", label: "Plan", group: "Training" },
  { href: "/routes", label: "Routes", group: "Training" },
  { href: "/coach", label: "Coach", group: "Coaching" },
  { href: "/progress", label: "Progress", group: "Coaching" },
];

export default function AppShell({
  userName,
  raceInfo,
  weekLabel,
  children,
}: {
  userName: string;
  raceInfo: RaceInfo;
  weekLabel: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [isSigningOut, setIsSigningOut] = useState(false);

  async function handleSignOut() {
    setIsSigningOut(true);
    try {
      await authClient.signOut();
      router.replace("/");
      router.refresh();
    } catch {
      setIsSigningOut(false);
    }
  }

  const groups = Array.from(new Set(NAV.map((n) => n.group)));
  const initial = (userName || "U").charAt(0).toUpperCase();

  return (
    <div className="app-root">
      <aside className="side">
        <Link className="brand" href="/today">
          <UltropicMark size={26} />
          <span className="brand-name">Ultropic</span>
        </Link>

        {groups.map((group) => (
          <div key={group}>
            <div className="navgroup">{group}</div>
            {NAV.filter((n) => n.group === group).map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={active ? "nav active" : "nav"}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        ))}

        <div className="spacer" />

        {raceInfo.label ? (
          <div className="race">
            <div className="race-1">{raceInfo.label}</div>
            <div className="race-2">
              {raceInfo.weeksToRace != null
                ? `${raceInfo.weeksToRace} weeks to go`
                : weekLabel}
            </div>
            <div className="bar">
              <i style={{ width: `${raceInfo.progressPct}%` }} />
            </div>
          </div>
        ) : null}

        <div className="me">
          <span className="av">{initial}</span>
          <span className="who">
            {userName || "Runner"}
            <small>{weekLabel}</small>
          </span>
        </div>

        <div className="navgroup">Account</div>
        <Link className="nav" href="/dashboard">
          Settings &amp; connections
        </Link>
        <button
          className="signout"
          disabled={isSigningOut}
          onClick={() => void handleSignOut()}
          type="button"
        >
          {isSigningOut ? "Signing out..." : "Sign out"}
        </button>
      </aside>

      <main className="app-main">{children}</main>
    </div>
  );
}
