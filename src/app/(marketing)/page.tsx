import Link from "next/link";

import { getHomeContent } from "@/lib/marketing/content";

// Render a headline with one emphasized word in the dawn accent.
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

export default function MarketingHome() {
  const c = getHomeContent();

  return (
    <div className="home">
      {/* Hero */}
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
      </section>

      {/* Features */}
      <section className="home-section">
        <h2 className="home-h2">{c.features.heading}</h2>
        <div className="home-feats">
          {c.features.items.map((f) => (
            <div className="home-feat" key={f.title}>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Testimonials teaser */}
      <section className="home-section alt">
        <h2 className="home-h2">{c.testimonials.heading}</h2>
        <div className="home-quotes">
          {c.testimonials.quotes.map((q) => (
            <figure className="home-quote" key={q.quote}>
              <blockquote>“{q.quote}”</blockquote>
              <figcaption>— {q.who}</figcaption>
            </figure>
          ))}
        </div>
        <Link className="home-link" href="/testimonials">
          Read more stories →
        </Link>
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
