import Link from "next/link";

import { appUrl } from "@/lib/app-url";
import { listMarketingPages } from "@/lib/marketing/content";

// Marketing pages are static, but advertise a short shared-cache lifetime so a
// CDN/edge cache self-heals within minutes of a deploy instead of holding a
// stale homepage. Without this, Next 16 emits s-maxage=31536000 (one year).
export const revalidate = 300;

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
          {pages
            .filter((p) => !p.footer)
            .map((p) => (
              <Link key={p.slug} href={`/${p.slug}`}>
                {p.nav}
              </Link>
            ))}
          <Link className="mkt-signin" href={appUrl("/login")}>
            Sign in
          </Link>
          <Link className="mkt-cta" href={appUrl("/login?mode=signup")}>
            Start free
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
        </span>
      </footer>
    </div>
  );
}
