"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useMemo, useState } from "react";

import { authClient } from "@/lib/auth-client";

type AuthMode = "login" | "signup";

function Mark({ size = 32 }: { size?: number }) {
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

export default function Home() {
  const router = useRouter();
  const { data: session, isPending, refetch } = authClient.useSession();
  const [mode, setMode] = useState<AuthMode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const title = useMemo(
    () => (mode === "login" ? "Welcome back" : "Create your account"),
    [mode],
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmitting(true);
    setMessage("");
    try {
      const response =
        mode === "login"
          ? await authClient.signIn.email({ email, password })
          : await authClient.signUp.email({ name, email, password });
      if (response.error) {
        throw new Error(response.error.message ?? "Authentication failed");
      }
      await refetch();
      setPassword("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Authentication failed");
    } finally {
      setIsSubmitting(false);
    }
  }

  useEffect(() => {
    if (session) {
      router.replace("/today");
    }
  }, [router, session]);

  if (isPending || session) {
    return (
      <main className="loading">
        <Mark size={40} />
        <p>{session ? "Opening your dashboard..." : "Loading..."}</p>
        <Styles />
      </main>
    );
  }

  return (
    <main className="land">
      <nav className="topnav">
        <div className="brand">
          <Mark size={32} />
          <span className="wm">Ultropic</span>
        </div>
        <div className="navlinks">
          <span className="eyebrow-sm">AI running coach for Southeast Asia</span>
        </div>
      </nav>

      <section className="hero">
        <div className="copy">
          <div className="eyebrow">AI running coach · built for Southeast Asia</div>
          <h1>
            Train smarter in the <em>heat</em>.
          </h1>
          <p>
            Connect Intervals.icu and get a plan that reads your real training,
            adapts when life gets in the way, and paces every run for Singapore
            heat and humidity.
          </p>
          <div className="peek">
            <div className="tag">Today · Easy · Week 4</div>
            <div className="peek-h">Easy run</div>
            <div className="peek-sub">8 km · ~50 min · Zone 2</div>
            <div className="peek-badges">
              <span className="pb heat">🌡 31°C · before 8am</span>
              <span className="pb shade">🌳 shaded route</span>
            </div>
            <div className="peek-coach">
              <span className="pc-av">U</span>
              <span>
                Easy today — your fatigue spiked after Tuesday tempo, so we
                protect Saturday long run.
              </span>
            </div>
          </div>
        </div>

        <div className="authcard">
          <div className="tabs">
            <button
              className={mode === "login" ? "tab active" : "tab"}
              onClick={() => setMode("login")}
              type="button"
            >
              Sign in
            </button>
            <button
              className={mode === "signup" ? "tab active" : "tab"}
              onClick={() => setMode("signup")}
              type="button"
            >
              Get started
            </button>
          </div>
          <h2>{title}</h2>
          <form onSubmit={handleSubmit} className="form">
            {mode === "signup" ? (
              <label>
                Name
                <input
                  autoComplete="name"
                  onChange={(e) => setName(e.target.value)}
                  required
                  type="text"
                  value={name}
                />
              </label>
            ) : null}
            <label>
              Email
              <input
                autoComplete="email"
                onChange={(e) => setEmail(e.target.value)}
                required
                type="email"
                value={email}
              />
            </label>
            <label>
              Password
              <input
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                minLength={8}
                onChange={(e) => setPassword(e.target.value)}
                required
                type="password"
                value={password}
              />
            </label>
            {message ? <p className="error">{message}</p> : null}
            <button className="submit" disabled={isSubmitting} type="submit">
              {isSubmitting
                ? "Please wait..."
                : mode === "login"
                  ? "Sign in"
                  : "Create account"}
            </button>
          </form>
          <p className="note">Works with Intervals.icu · your data stays private</p>
        </div>
      </section>

      <div className="trust">
        <div className="t">Reads your last 90 days to calibrate fitness</div>
        <div className="t">Heat-aware pacing for Southeast Asia</div>
        <div className="t">Adapts automatically to missed sessions</div>
        <div className="t">Writes workouts to your Intervals calendar</div>
      </div>

      <section className="features">
        <div className="feat">
          <h3>A plan built on your data</h3>
          <p>
            Not a generic template — your history, fitness, and goal race shape
            every week.
          </p>
        </div>
        <div className="feat">
          <h3>Heat-aware coaching</h3>
          <p>
            Paces adjust for humidity, and quality sessions are scheduled before
            the heat of the day.
          </p>
        </div>
        <div className="feat">
          <h3>A coach that adapts</h3>
          <p>
            Miss a run or feel flat? Ultropic reshapes the week and tells you
            exactly why.
          </p>
        </div>
      </section>

      <footer className="foot">
        <span>© 2026 Ultropic</span>
        <a href="/privacy.html">Privacy Policy</a>
      </footer>

      <Styles />
    </main>
  );
}

function Styles() {
  return (
    <style jsx global>{`
      .loading {
        align-items: center;
        background: var(--u-page);
        display: flex;
        flex-direction: column;
        gap: 14px;
        justify-content: center;
        min-height: 100vh;
      }
      .loading p {
        color: var(--u-t2);
      }
      .land {
        background: var(--u-page);
        color: var(--u-t1);
        min-height: 100vh;
        padding: 0 max(20px, calc((100vw - 1180px) / 2));
      }
      .topnav {
        align-items: center;
        display: flex;
        justify-content: space-between;
        padding: 18px 0;
      }
      .brand {
        align-items: center;
        display: flex;
        gap: 10px;
      }
      .brand .wm {
        font-size: 19px;
        font-weight: 500;
      }
      .eyebrow-sm {
        color: var(--u-t3);
        font-size: 13px;
      }
      .hero {
        align-items: center;
        display: grid;
        gap: 36px;
        grid-template-columns: 1.05fr 0.95fr;
        padding: 28px 0 44px;
      }
      .eyebrow {
        color: var(--u-teal);
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .hero h1 {
        color: var(--u-t1);
        font-size: 48px;
        font-weight: 500;
        letter-spacing: -0.02em;
        line-height: 1.04;
        margin: 12px 0 0;
        max-width: 12ch;
      }
      .hero h1 em {
        color: var(--u-teal);
        font-style: normal;
      }
      .hero .copy > p {
        color: var(--u-t2);
        font-size: 16px;
        margin-top: 16px;
        max-width: 46ch;
      }
      .peek {
        background: var(--u-navy);
        border-radius: 14px;
        color: #fff;
        margin-top: 24px;
        max-width: 440px;
        padding: 18px;
      }
      .peek .tag {
        color: var(--u-teal-hi);
        font-size: 10px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .peek-h {
        font-size: 22px;
        font-weight: 500;
        margin: 5px 0 3px;
      }
      .peek-sub {
        color: #c9ccd6;
        font-size: 13px;
      }
      .peek-badges {
        display: flex;
        gap: 7px;
        margin-top: 12px;
      }
      .pb {
        border-radius: 7px;
        font-size: 11px;
        padding: 5px 9px;
      }
      .pb.heat {
        background: rgba(239, 68, 68, 0.18);
        color: #ffd5d5;
      }
      .pb.shade {
        background: rgba(8, 80, 65, 0.45);
        color: var(--u-teal-hi);
      }
      .peek-coach {
        align-items: flex-start;
        background: rgba(159, 225, 203, 0.08);
        border: 1px solid rgba(159, 225, 203, 0.22);
        border-radius: 11px;
        color: #dfe6e3;
        display: flex;
        font-size: 12px;
        gap: 10px;
        margin-top: 12px;
        padding: 11px;
      }
      .pc-av {
        align-items: center;
        background: var(--u-teal-hi);
        border-radius: 50%;
        color: #07301f;
        display: inline-flex;
        font-size: 11px;
        height: 24px;
        justify-content: center;
        min-width: 24px;
      }
      .authcard {
        background: #fff;
        border: 1px solid var(--u-border);
        border-radius: 16px;
        box-shadow: 0 24px 60px rgba(23, 23, 40, 0.1);
        padding: 22px;
      }
      .tabs {
        background: var(--u-surface);
        border-radius: 9px;
        display: grid;
        gap: 4px;
        grid-template-columns: 1fr 1fr;
        margin-bottom: 16px;
        padding: 4px;
      }
      .tab {
        background: transparent;
        border: 0;
        border-radius: 7px;
        color: var(--u-t2);
        cursor: pointer;
        padding: 9px;
      }
      .tab.active {
        background: var(--u-navy);
        color: #fff;
        font-weight: 500;
      }
      .authcard h2 {
        color: var(--u-t1);
        font-size: 19px;
        font-weight: 500;
        margin-bottom: 14px;
      }
      .form {
        display: grid;
        gap: 12px;
      }
      .form label {
        color: var(--u-t2);
        display: grid;
        font-size: 13px;
        gap: 6px;
      }
      .form input {
        background: #fff;
        border: 1px solid var(--u-border);
        border-radius: 9px;
        color: var(--u-t1);
        outline: none;
        padding: 11px 12px;
      }
      .form input:focus {
        border-color: var(--u-teal);
        box-shadow: 0 0 0 3px var(--u-teal-bg);
      }
      .submit {
        background: var(--u-navy);
        border: 0;
        border-radius: 9px;
        color: #fff;
        cursor: pointer;
        font-size: 14px;
        font-weight: 500;
        margin-top: 4px;
        padding: 12px;
      }
      .submit:disabled {
        opacity: 0.65;
      }
      .error {
        color: var(--u-red);
        font-size: 13px;
      }
      .note {
        color: var(--u-t3);
        font-size: 12px;
        margin-top: 14px;
        text-align: center;
      }
      .trust {
        border-top: 1px solid var(--u-border);
        display: flex;
        flex-wrap: wrap;
        gap: 26px;
        padding: 16px 0;
      }
      .trust .t {
        color: var(--u-t2);
        font-size: 12.5px;
      }
      .features {
        display: grid;
        gap: 18px;
        grid-template-columns: repeat(3, 1fr);
        padding: 28px 0 40px;
      }
      .feat {
        background: #fff;
        border: 1px solid var(--u-border);
        border-radius: 14px;
        padding: 20px;
      }
      .feat h3 {
        color: var(--u-t1);
        font-size: 17px;
        font-weight: 500;
        margin-bottom: 6px;
      }
      .feat p {
        color: var(--u-t2);
        font-size: 13.5px;
        line-height: 1.55;
      }
      .foot {
        align-items: center;
        border-top: 1px solid var(--u-border);
        color: var(--u-t3);
        display: flex;
        font-size: 12.5px;
        justify-content: space-between;
        padding: 22px 0 40px;
      }
      .foot a {
        color: var(--u-t3);
        text-decoration: none;
      }
      @media (max-width: 820px) {
        .hero {
          grid-template-columns: 1fr;
        }
        .hero h1 {
          font-size: 38px;
        }
        .features {
          grid-template-columns: 1fr;
        }
      }
    `}</style>
  );
}
