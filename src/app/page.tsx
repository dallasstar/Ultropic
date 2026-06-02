"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useMemo, useState } from "react";

import { authClient } from "@/lib/auth-client";

type AuthMode = "login" | "signup";

function Mark({ size = 32 }: { size?: number }) {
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
      </main>
    );
  }

  return (
    <main className="land">
      <section className="heroband">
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
        <nav className="hero-nav">
          <div className="brand">
            <svg width={30} height={30} viewBox="0 0 48 48" aria-hidden="true">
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
            <span className="wm">Ultropic</span>
          </div>
          <span className="hero-tag">AI running coach for Southeast Asia</span>
        </nav>
        <div className="heroband-inner">
          <div className="copy">
            <div className="eyebrow">AI running coach · built for the tropics</div>
            <h1>
              Train smarter in the <em>heat</em>.
            </h1>
            <p>
              Connect Intervals.icu and get a plan that reads your real
              training, adapts when life gets in the way, and paces every run
              for Singapore&apos;s heat and humidity.
            </p>
            <ul className="herobullets">
              <li>Local routes &amp; the Singapore race calendar</li>
              <li>Heat-aware pacing — quality work before the morning heat</li>
              <li>Adapts automatically when life gets in the way</li>
            </ul>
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
          <p className="note price">
            Free for 14 days — no credit card required
          </p>
          <p className="note">Then SGD 10/month · cancel anytime</p>
          <p className="note">Works with Intervals.icu · your data stays private</p>
        </div>
        </div>
      </section>

      <div className="landbody">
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
        <span className="footlinks">
          <a href="/faq">FAQ</a>
          <a href="/testimonials">Testimonials</a>
          <a href="/about">About</a>
          <a href="/privacy.html">Privacy</a>
        </span>
      </footer>
      </div>

    </main>
  );
}

