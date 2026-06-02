import Link from "next/link";

import { listMarketingPages } from "@/lib/marketing/content";

function Mark({ size = 28 }: { size?: number }) {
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

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pages = listMarketingPages();
  return (
    <div className="mkt">
      <header className="mkt-nav">
        <Link className="mkt-brand" href="/">
          <Mark />
          <span>Ultropic</span>
        </Link>
        <nav className="mkt-links">
          {pages.map((p) => (
            <Link key={p.slug} href={`/${p.slug}`}>
              {p.nav}
            </Link>
          ))}
          {/* Phase 1: sign-in still lives on the home. Points to /login once
              the auth screen is split out. */}
          <Link className="mkt-cta" href="/">
            Sign in
          </Link>
        </nav>
      </header>

      <main className="mkt-main">{children}</main>

      <footer className="mkt-foot">
        <span>© 2026 Ultropic</span>
        <span className="mkt-foot-links">
          {pages.map((p) => (
            <Link key={p.slug} href={`/${p.slug}`}>
              {p.nav}
            </Link>
          ))}
          <a href="/privacy.html">Privacy</a>
        </span>
      </footer>
    </div>
  );
}
