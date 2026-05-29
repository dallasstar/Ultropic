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

      <style jsx>{`
        .app-root {
          background: var(--u-page);
          color: var(--u-t1);
          display: grid;
          grid-template-columns: 220px 1fr;
          min-height: 100vh;
          font-weight: 400;
        }
        .side {
          background: #fff;
          border-right: 1px solid var(--u-border);
          display: flex;
          flex-direction: column;
          gap: 2px;
          padding: 18px 14px;
        }
        .brand {
          align-items: center;
          color: var(--u-navy);
          display: flex;
          gap: 9px;
          margin-bottom: 14px;
          padding: 0 6px;
          text-decoration: none;
        }
        .brand-name {
          font-size: 16px;
          font-weight: 500;
        }
        .navgroup {
          color: var(--u-t3);
          font-size: 11px;
          letter-spacing: 0.07em;
          margin: 12px 6px 4px;
          text-transform: uppercase;
        }
        .nav {
          border-radius: 9px;
          color: var(--u-t2);
          display: block;
          font-size: 13.5px;
          padding: 9px 11px;
          text-decoration: none;
        }
        .nav:hover {
          background: var(--u-navy-light);
        }
        .nav.active {
          background: var(--u-navy-light);
          color: var(--u-navy);
          font-weight: 500;
        }
        .spacer {
          flex: 1;
          min-height: 12px;
        }
        .race {
          border: 1px solid var(--u-border);
          border-radius: 11px;
          margin: 0 2px 10px;
          padding: 11px;
        }
        .race-1 {
          font-size: 12.5px;
          font-weight: 500;
        }
        .race-2 {
          color: var(--u-t3);
          font-size: 11.5px;
          margin-bottom: 8px;
        }
        .bar {
          background: var(--u-surface);
          border-radius: 999px;
          height: 6px;
          overflow: hidden;
        }
        .bar > i {
          background: var(--u-teal);
          display: block;
          height: 100%;
        }
        .me {
          align-items: center;
          display: flex;
          gap: 9px;
          padding: 4px 6px 6px;
        }
        .av {
          align-items: center;
          background: var(--u-teal);
          border-radius: 50%;
          color: #fff;
          display: inline-flex;
          font-size: 12px;
          height: 28px;
          justify-content: center;
          width: 28px;
        }
        .who {
          font-size: 12.5px;
        }
        .who small {
          color: var(--u-t3);
          display: block;
          font-size: 11px;
        }
        .signout {
          background: transparent;
          border: 0;
          border-radius: 9px;
          color: var(--u-t2);
          cursor: pointer;
          font-size: 13.5px;
          padding: 9px 11px;
          text-align: left;
        }
        .signout:hover {
          background: var(--u-navy-light);
        }
        .app-main {
          overflow: auto;
        }
        @media (max-width: 760px) {
          .app-root {
            grid-template-columns: 1fr;
          }
          .side {
            flex-direction: row;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
          }
          .spacer,
          .race,
          .me,
          .navgroup {
            display: none;
          }
        }
      `}</style>
    </div>
  );
}
