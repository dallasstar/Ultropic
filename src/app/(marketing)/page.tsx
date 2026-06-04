import Link from "next/link";

import { getHomeContent, type MarketingImage } from "@/lib/marketing/content";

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

// Product mockup: the in-app "Today" session card (rendered, not a screenshot).
function TodayCardMock() {
  return (
    <div className="pm-today" aria-hidden="true">
      <div className="pm-today-tag">TODAY · TEMPO</div>
      <div className="pm-today-title">5 km tempo + strides</div>
      <div className="pm-today-sub">Out before the heat — 5:10–5:20/km on the tempo block</div>
      <div className="pm-today-badges">
        <span className="pm-badge heat">🌡 31°C · run before 8am</span>
        <span className="pm-badge zone">Zone 3</span>
      </div>
      <div className="pm-today-btn">Mark complete</div>
    </div>
  );
}

// Product mockup: a structured workout with per-step pace targets that syncs
// to the watch — the differentiator made visible.
function StructuredWorkoutMock() {
  const steps = [
    { cue: "Warm-up", dur: "10 min", pace: "5:45–6:00/km" },
    { cue: "Threshold", dur: "3 min", pace: "4:15–4:20/km", hard: true },
    { cue: "Recovery", dur: "2 min", pace: "6:00–6:15/km" },
    { cue: "Threshold", dur: "3 min", pace: "4:15–4:20/km", hard: true },
    { cue: "Recovery", dur: "2 min", pace: "6:00–6:15/km" },
    { cue: "Cool-down", dur: "10 min", pace: "5:45–6:00/km" },
  ];
  return (
    <div className="pm-steps" aria-hidden="true">
      <div className="pm-steps-head">Threshold intervals</div>
      <ul className="pm-steps-list">
        {steps.map((s, i) => (
          <li className={s.hard ? "pm-step hard" : "pm-step"} key={i}>
            <span className="pm-step-cue">{s.cue}</span>
            <span className="pm-step-dur">{s.dur}</span>
            <span className="pm-step-pace">{s.pace}</span>
          </li>
        ))}
      </ul>
      <div className="pm-steps-foot">↓ Syncs to your Garmin · COROS · Wahoo</div>
    </div>
  );
}

export default function MarketingHome() {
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
              <Link className="home-btn primary" href="/login?mode=signup">
                {c.hero.primaryCta}
              </Link>
              <Link className="home-btn ghost" href="/login">
                {c.hero.secondaryCta}
              </Link>
            </div>
          </div>
          <ProductShot image={c.hero.image} fallback={<TodayCardMock />} />
        </div>
      </section>

      {/* Integrations strip (commercial reassurance moved down to pricing) */}
      <div className="home-trust">
        <span>{c.trust.integrations}</span>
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
              fallback={<StructuredWorkoutMock />}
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
          <Link className="home-btn primary" href="/login?mode=signup">
            {c.hero.primaryCta}
          </Link>
          <p className="home-price-note">{c.pricing.note}</p>
        </div>
        <p className="home-reassure">{c.trust.note}</p>
      </section>

      {/* From the founder */}
      <section className="home-section alt">
        <figure className="home-founder">
          <blockquote>“{c.founder.quote}”</blockquote>
          <figcaption>
            <span className="home-founder-name">{c.founder.name}</span>
            <Link className="home-link" href={c.founder.linkHref}>
              {c.founder.linkLabel} →
            </Link>
          </figcaption>
        </figure>
      </section>

      {/* Final CTA */}
      <section className="home-final">
        <h2>{c.finalCta.heading}</h2>
        <p>{c.finalCta.sub}</p>
        <Link className="home-btn primary" href="/login?mode=signup">
          {c.finalCta.cta}
        </Link>
      </section>
    </div>
  );
}
