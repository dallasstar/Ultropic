"use client";

import Image from "next/image";
import Link from "next/link";
import { FormEvent, useMemo, useState } from "react";

import { authClient } from "@/lib/auth-client";

type AuthMode = "login" | "signup";

export default function Home() {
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
          ? await authClient.signIn.email({
              email,
              password,
            })
          : await authClient.signUp.email({
              name,
              email,
              password,
            });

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

  async function handleSignOut() {
    setIsSubmitting(true);
    try {
      await authClient.signOut();
      await refetch();
    } finally {
      setIsSubmitting(false);
    }
  }

  if (isPending) {
    return (
      <main className="shell signed-in">
        <section className="card compact-card">
          <Image
            alt="Ultropic logo"
            className="card-logo"
            height={96}
            priority
            src="/ultropic_logo.png"
            width={96}
          />
          <h1>Loading...</h1>
        </section>
        <Footer />
        <PageStyles />
      </main>
    );
  }

  if (session) {
    return (
      <main className="shell signed-in">
        <section className="card compact-card">
          <Image
            alt="Ultropic logo"
            className="card-logo"
            height={96}
            priority
            src="/ultropic_logo.png"
            width={96}
          />
          <h1>You are signed in.</h1>
          <p className="muted">
            Welcome{session.user.name ? `, ${session.user.name}` : ""}. Open your
            dashboard to manage connections, profile, and training configuration.
          </p>
          <div className="button-row">
            <Link className="button" href="/dashboard">
              Open dashboard
            </Link>
            <button
              className="button button-secondary"
              disabled={isSubmitting}
              onClick={handleSignOut}
              type="button"
            >
              {isSubmitting ? "Signing out..." : "Sign out"}
            </button>
          </div>
        </section>
        <Footer />
        <PageStyles />
      </main>
    );
  }

  return (
    <main className="shell home">
      <section className="intro">
        <Image
          alt="Ultropic"
          className="wordmark"
          height={280}
          priority
          src="/ultropic_wordmark.png"
          width={500}
        />
        <p className="eyebrow">AI running coach for Southeast Asia</p>
        <h1>Train smarter in the tropics.</h1>
        <p>
          Ultropic is your AI running coach for Southeast Asia, built around your
          goals, your training history, and the routes you actually run.
        </p>
        <p className="intro-note">
          <strong>Connect your Intervals.icu account.</strong> Get a personalised
          weekly plan, route recommendations, and coaching feedback that adapts
          as you train.
        </p>
      </section>

      <section className="card">
        <div className="tabs" role="tablist" aria-label="Authentication mode">
          <button
            className={mode === "login" ? "tab active" : "tab"}
            onClick={() => setMode("login")}
            type="button"
          >
            Login
          </button>
          <button
            className={mode === "signup" ? "tab active" : "tab"}
            onClick={() => setMode("signup")}
            type="button"
          >
            Sign up
          </button>
        </div>

        <h2>{title}</h2>
        <form onSubmit={handleSubmit} className="form">
          {mode === "signup" ? (
            <label>
              Name
              <input
                autoComplete="name"
                onChange={(event) => setName(event.target.value)}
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
              onChange={(event) => setEmail(event.target.value)}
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
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </label>

          {message ? <p className="error">{message}</p> : null}

          <button className="button" disabled={isSubmitting} type="submit">
            {isSubmitting
              ? "Please wait..."
              : mode === "login"
                ? "Login"
                : "Create account"}
          </button>
        </form>
      </section>
      <Footer />
      <PageStyles />
    </main>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <a href="/privacy.html">Privacy Policy</a>
    </footer>
  );
}

function PageStyles() {
  return (
    <style jsx global>{`
      .intro {
        max-width: 640px;
        position: relative;
        z-index: 1;
      }

      .wordmark {
        height: auto;
        margin-bottom: 2rem;
        max-width: min(500px, 82vw);
        width: 100%;
      }

      .home h1 {
        font-size: clamp(3rem, 7vw, 6.5rem);
        letter-spacing: -0.075em;
        max-width: 10ch;
      }

      .tabs {
        background: rgba(0, 68, 55, 0.06);
        border: 1px solid rgba(0, 68, 55, 0.08);
        border-radius: 999px;
        display: grid;
        gap: 0.25rem;
        grid-template-columns: 1fr 1fr;
        margin-bottom: 2rem;
        padding: 0.25rem;
      }

      .tab {
        background: transparent;
        border: 0;
        border-radius: 999px;
        color: rgba(0, 59, 49, 0.72);
        cursor: pointer;
        padding: 0.75rem 1rem;
      }

      .tab.active {
        background: var(--accent);
        color: #fffaf0;
        font-weight: 700;
        box-shadow: 0 10px 24px rgba(0, 68, 55, 0.2);
      }

      .form {
        display: grid;
        gap: 1rem;
      }

      label {
        color: var(--muted);
        display: grid;
        font-size: 0.95rem;
        gap: 0.5rem;
      }

      input {
        background: rgba(255, 255, 255, 0.74);
        border: 1px solid var(--border);
        border-radius: 14px;
        color: var(--text);
        outline: none;
        padding: 0.9rem 1rem;
      }

      input:focus {
        border-color: var(--accent);
        box-shadow: 0 0 0 3px rgba(0, 68, 55, 0.12);
      }

      .signed-in .muted {
        margin: 1rem 0 1.5rem;
      }

      @media (max-width: 820px) {
        .home h1 {
          max-width: 11ch;
        }
      }
    `}</style>
  );
}
