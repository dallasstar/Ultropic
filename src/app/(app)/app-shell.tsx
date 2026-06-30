"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/auth-client";
import { startApplePurchase, startCheckout } from "@/lib/billing/client";
import type { EntitlementStatus } from "@/lib/billing/entitlement";
import type { RaceInfo } from "@/lib/training-plans/views";

import CoachPanel from "./coach-panel";
import { CoachPanelProvider, type Msg } from "./coach-panel-context";
import DeviceConnectModal from "./device-connect-modal";
import DeviceNudge from "./device-nudge";
import OnboardingModal from "./onboarding-modal";
import OnboardingNudge from "./onboarding-nudge";

export function UltropicMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <rect width="48" height="48" rx="13" fill="#1A1A2E" />
      <path d="M14 30 A10 10 0 0 1 34 30 Z" fill="#F4A15D" />
      <line
        x1="11"
        y1="30"
        x2="37"
        y2="30"
        stroke="#9FE1CB"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

type NavItem = { href: string; label: string; group: string };

const NAV: NavItem[] = [
  { href: "/today", label: "Today", group: "Training" },
  { href: "/week", label: "This week", group: "Training" },
  { href: "/races", label: "Races", group: "Training" },
  { href: "/plan", label: "Plan", group: "Training" },
  { href: "/coach", label: "Coach", group: "Coaching" },
  { href: "/progress", label: "Progress", group: "Coaching" },
];

// Primary destinations for the mobile bottom tab bar.
const TABS = [
  { href: "/today", label: "Today", icon: "◎" },
  { href: "/week", label: "Week", icon: "▦" },
  { href: "/coach", label: "Coach", icon: "◍" },
  { href: "/progress", label: "Progress", icon: "↗" },
];
// Routes reachable from the "More" sheet (and where More should look active).
const MORE_ROUTES = ["/races", "/plan", "/dashboard"];

export default function AppShell({
  userName,
  raceInfo,
  weekLabel,
  trialStatus,
  trialDaysLeft,
  iosApp = false,
  onboardingCompleted = true,
  intervalsConnected = false,
  initialMessages,
  profileInitial,
  children,
}: {
  userName: string;
  raceInfo: RaceInfo;
  weekLabel: string;
  trialStatus?: EntitlementStatus;
  trialDaysLeft?: number | null;
  iosApp?: boolean;
  onboardingCompleted?: boolean;
  intervalsConnected?: boolean;
  initialMessages: Msg[];
  profileInitial?: {
    countryCode?: "SG" | "OTHER" | null;
    postalCode?: string | null;
    timezone?: string | null;
  };
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [surveyOpen, setSurveyOpen] = useState(false);
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const closeMore = () => setMoreOpen(false);

  async function handleUpgrade() {
    setUpgrading(true);
    try {
      await (iosApp ? startApplePurchase() : startCheckout());
    } catch {
      setUpgrading(false);
    }
  }

  const showTrialBanner = trialStatus === "trialing";
  const trialUrgent = showTrialBanner && (trialDaysLeft ?? 99) <= 3;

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
    <CoachPanelProvider initialMessages={initialMessages}>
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

      <header className="mtop">
        <Link className="mbrand" href="/today">
          <UltropicMark size={24} />
          <span>Ultropic</span>
        </Link>
      </header>

      <main className="app-main">
        <OnboardingNudge
          show={!onboardingCompleted}
          onStart={() => setSurveyOpen(true)}
        />
        <DeviceNudge
          show={onboardingCompleted && !intervalsConnected}
          onConnect={() => setDeviceModalOpen(true)}
        />
        {showTrialBanner ? (
          <div className={trialUrgent ? "trial-banner urgent" : "trial-banner"}>
            <span className="trial-msg">
              {trialDaysLeft === 1
                ? "Last day of your free trial"
                : `${trialDaysLeft} days left in your free trial`}
              <span className="trial-sub">
                {iosApp ? " · continue with App Store" : " · then SGD 20/month"}
              </span>
            </span>
            <button
              className="trial-cta"
              disabled={upgrading}
              onClick={() => void handleUpgrade()}
              type="button"
            >
              {upgrading
                ? "Opening…"
                : iosApp
                  ? "Subscribe with App Store"
                  : "Subscribe"}
            </button>
          </div>
        ) : null}
        {children}
      </main>

      <nav className="tabbar" aria-label="Primary">
        {TABS.map((t) => {
          const active = pathname === t.href;
          return (
            <Link
              key={t.href}
              href={t.href}
              className={active ? "tab active" : "tab"}
            >
              <span className="tab-ic" aria-hidden="true">
                {t.icon}
              </span>
              <span className="tab-lb">{t.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          className={MORE_ROUTES.includes(pathname) ? "tab active" : "tab"}
          onClick={() => setMoreOpen(true)}
        >
          <span className="tab-ic" aria-hidden="true">
            ⋯
          </span>
          <span className="tab-lb">More</span>
        </button>
      </nav>

      {moreOpen ? (
        <div className="sheet-overlay" onClick={closeMore}>
          <div
            className="sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="More"
          >
            <div className="sheet-grab" />
            <Link className="sheet-item" href="/races" onClick={closeMore}>
              Races
            </Link>
            <Link className="sheet-item" href="/plan" onClick={closeMore}>
              Plan
            </Link>
            <Link className="sheet-item" href="/dashboard" onClick={closeMore}>
              Settings &amp; connections
            </Link>
            {raceInfo.label ? (
              <div className="sheet-race">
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
            <div className="sheet-me">
              <span className="av">{initial}</span>
              <span className="who">{userName || "Runner"}</span>
            </div>
            <button
              className="sheet-signout"
              disabled={isSigningOut}
              onClick={() => void handleSignOut()}
              type="button"
            >
              {isSigningOut ? "Signing out..." : "Sign out"}
            </button>
          </div>
        </div>
      ) : null}

      {/* Mounted only while open so reopening starts fresh, not from stale,
          unsaved edits — the survey persists only on submit. */}
      {surveyOpen ? (
        <OnboardingModal
          open
          onClose={() => setSurveyOpen(false)}
          intervalsConnected={intervalsConnected}
          profileInitial={profileInitial}
        />
      ) : null}

      {deviceModalOpen ? (
        <DeviceConnectModal
          open
          onClose={() => setDeviceModalOpen(false)}
          alreadyConnected={intervalsConnected}
          returnPath="onboarding"
        />
      ) : null}

      <CoachPanel />
    </div>
    </CoachPanelProvider>
  );
}
