import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { appUrl } from "@/lib/app-url";
import { getHomeContent, type MarketingImage } from "@/lib/marketing/content";
import { getSession } from "@/lib/session";

const APP_HOSTS = new Set(["app.ultropic.com", "app-staging.ultropic.com"]);

async function redirectAppRoot() {
  const headerList = await headers();
  const host = (
    headerList.get("x-forwarded-host") ??
    headerList.get("host") ??
    ""
  )
    .split(":")[0]
    .toLowerCase();

  if (!APP_HOSTS.has(host)) {
    return;
  }

  const session = await getSession();
  redirect(session ? "/today" : "/login");
}

// Render an editable product shot when an image is set in home.mdx, else the
// fallback mockup. Supports a phone frame, a crop ratio (to hide browser
// chrome), and small callout chips — all from the MDX frontmatter.
function ProductShot({
  image,
  fallback,
}: {
  image: MarketingImage | undefined;
  fallback: React.ReactNode;
}) {
  if (!image?.src) {
    return <>{fallback}</>;
  }
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={image.src} alt={image.alt ?? ""} loading="lazy" />
  );
  const framed = image.frame ? (
    <div className="pm-frame">
      <div
        className="pm-screen"
        style={
          image.frameAspect ? { aspectRatio: image.frameAspect } : undefined
        }
      >
        {img}
      </div>
    </div>
  ) : (
    img
  );
  return (
    <div
      className="pm-shot"
      style={image.width ? { maxWidth: image.width } : undefined}
    >
      {framed}
      {(image.callouts ?? []).map((c, i) => (
        <span className={`pm-callout c${i}`} key={c}>
          {c}
        </span>
      ))}
    </div>
  );
}

function Headline({ text, emphasis }: { text: string; emphasis?: string }) {
  if (!emphasis || !text.includes(emphasis)) {
    return <>{text}</>;
  }
  const [before, after] = text.split(emphasis);
  return (
    <>
      {before}
      <em>{emphasis}</em>
      {after}
    </>
  );
}

// Product mockup: the benefit loop, rendered instead of a stale screenshot.
function WatchLoopMock() {
  return (
    <div className="pm-loop" aria-hidden="true">
      <div className="pm-loop-card inbound">
        <div className="pm-loop-kicker">From your watch</div>
        <div className="pm-loop-title">Easy run completed</div>
        <div className="pm-loop-sub">52 min · 8.4 km · avg HR 142</div>
        <div className="pm-loop-brands">
          <span>Garmin</span>
          <span>COROS</span>
          <span>Polar</span>
          <span>Suunto</span>
        </div>
      </div>
      <div className="pm-loop-card coach">
        <div className="pm-loop-kicker">Ultropic coach</div>
        <div className="pm-loop-title">Plan adjusted</div>
        <div className="pm-loop-sub">
          Long run stays Saturday. Friday becomes recovery after fatigue signals.
        </div>
      </div>
      <div className="pm-loop-card outbound">
        <div className="pm-loop-kicker">Back to your watch</div>
        <div className="pm-loop-title">[Ultropic] Long run</div>
        <div className="pm-loop-sub">1h 45m · easy effort · route-ready</div>
      </div>
    </div>
  );
}

// Product mockup: an agentic coaching action plus time-first trail/ultra proof.
function CoachActionMock() {
  return (
    <div className="pm-coach" aria-hidden="true">
      <div className="pm-chat runner">
        Move my long run to Saturday. Friday is impossible.
      </div>
      <div className="pm-chat coach">
        Done. I kept the long run intact, moved Friday to recovery, and preserved
        the week&apos;s training load.
      </div>
      <div className="pm-action">
        <span>Applied</span>
        <strong>Long run moved to Saturday</strong>
        <small>Undoable · watch calendar updated</small>
      </div>
      <div className="pm-trail">
        <div>
          <span>Trail week</span>
          <strong>6h 20m · ↑900 m</strong>
        </div>
        <small>≈52 km · effort/RPE first</small>
      </div>
    </div>
  );
}

export default async function MarketingHome() {
  await redirectAppRoot();

  const c = getHomeContent();

  return (
    <div className="home">
      {/* Hero — copy + live product card */}
      <section className="home-hero">
        <span className="hero-glow" aria-hidden="true" />
        <svg
          className="hero-skyline"
          viewBox="0 0 800 90"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            fill="#15131f"
            d="M0,90 V64 h40 V50 h28 V66 h22 V44 h18 V66 h34 V56 h26 V32 h14 V22 h10 V32 h14 V56 h30 V62 h40 V46 h24 V64 h30 V38 h16 V64 h40 V52 h30 V66 h60 V56 h26 V68 h60 V60 h40 V70 h80 V90 Z"
          />
        </svg>
        <div className="home-hero-inner">
          <div className="home-hero-copy">
            <div className="eyebrow">{c.hero.eyebrow}</div>
            <h1>
              <Headline text={c.hero.headline} emphasis={c.hero.emphasis} />
            </h1>
            <p className="home-sub">{c.hero.sub}</p>
            <ul className="herobullets">
              {c.hero.bullets.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            <div className="home-cta">
              <Link
                className="home-btn primary"
                href={appUrl("/login?mode=signup")}
              >
                {c.hero.primaryCta}
              </Link>
              <Link className="home-btn ghost" href={appUrl("/login")}>
                {c.hero.secondaryCta}
              </Link>
            </div>
          </div>
          <ProductShot image={c.hero.image} fallback={<WatchLoopMock />} />
        </div>
      </section>

      {/* Watch integration reassurance: brands first, sync layer second. */}
      <div className="home-trust">
        <span>{c.trust.integrations}</span>
        <span className="home-trust-dot" aria-hidden="true">
          ·
        </span>
        <span>{c.trust.note}</span>
      </div>

      {/* Built here, not imported — regional proof (founder story) */}
      <section className="home-built">
        <div className="home-built-inner">
          {c.builtHere.eyebrow ? (
            <div className="home-built-eyebrow">{c.builtHere.eyebrow}</div>
          ) : null}
          <h2 className="home-built-h">{c.builtHere.heading}</h2>
          <p className="home-built-body">{c.builtHere.body}</p>
          {c.builtHere.attribution ? (
            <div className="home-built-attr">— {c.builtHere.attribution}</div>
          ) : null}
        </div>
      </section>

      {/* How it works */}
      <section className="home-section">
        <h2 className="home-h2">{c.howItWorks.heading}</h2>
        <div className="home-how">
          {c.howItWorks.steps.map((s, i) => (
            <div className="home-step" key={s.title}>
              <span className="home-step-n">{i + 1}</span>
              <div className="home-step-body">
                <h3>{s.title}</h3>
                <p>{s.body}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* See it in action — product proof (replaces testimonials) */}
      <section className="home-section alt">
        <div
          className={
            c.showcase.side === "left"
              ? "home-showcase reverse"
              : "home-showcase"
          }
        >
          <div className="home-showcase-copy">
            <h2 className="home-h2 left">{c.showcase.heading}</h2>
            <p className="home-showcase-sub">{c.showcase.sub}</p>
          </div>
          <div className="home-showcase-visual">
            <ProductShot
              image={c.showcase.image}
              fallback={<CoachActionMock />}
            />
          </div>
        </div>
      </section>

      {/* Ultropic vs a typical online coach */}
      <section className="home-section">
        <h2 className="home-h2">{c.comparison.heading}</h2>
        <div className="home-compare">
          <div className="home-compare-row head">
            <span />
            <span className="home-compare-them">{c.comparison.themLabel}</span>
            <span className="home-compare-us">{c.comparison.usLabel}</span>
          </div>
          {c.comparison.rows.map((r) => (
            <div className="home-compare-row" key={r.label}>
              <span className="home-compare-label">{r.label}</span>
              <span className="home-compare-them">{r.them}</span>
              <span className="home-compare-us">
                <span className="home-compare-tick" aria-hidden="true">
                  ✓
                </span>{" "}
                {r.us}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Pricing */}
      <section className="home-section">
        <h2 className="home-h2">{c.pricing.heading}</h2>
        <div className="home-price-card">
          <div className="home-price">
            <span className="home-amount">{c.pricing.price}</span>
            <span className="home-per">{c.pricing.period}</span>
          </div>
          <ul className="home-price-list">
            {c.pricing.bullets.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          <Link
            className="home-btn primary"
            href={appUrl("/login?mode=signup")}
          >
            {c.hero.primaryCta}
          </Link>
          <p className="home-price-note">
            <strong className="home-price-note-lead">{c.pricing.note}</strong>
          </p>
        </div>
      </section>
    </div>
  );
}
