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

    </main>
  );
}

