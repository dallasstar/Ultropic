"use client";

import Image from "next/image";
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
      <main className="shell">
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
      <main className="shell">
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
            Welcome{session.user.name ? `, ${session.user.name}` : ""}. This is
            the starting point for the authenticated app experience.
          </p>
          <button className="button" disabled={isSubmitting} onClick={handleSignOut}>
            {isSubmitting ? "Signing out..." : "Sign out"}
          </button>
        </section>
        <Footer />
        <PageStyles />
      </main>
    );
  }

  return (
    <main className="shell">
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
      .shell {
        align-items: center;
        background:
          radial-gradient(circle at 18% 16%, rgba(255, 125, 36, 0.22), transparent 28rem),
          radial-gradient(circle at 86% 78%, rgba(0, 80, 65, 0.18), transparent 32rem),
          linear-gradient(135deg, #fffaf0 0%, #f8efe2 48%, #eef4ec 100%);
        display: grid;
        gap: clamp(2rem, 6vw, 5rem);
        grid-template-columns: minmax(0, 1.05fr) minmax(320px, 420px);
        min-height: 100vh;
        overflow: hidden;
        padding: 4rem max(1.5rem, calc((100vw - 1120px) / 2));
        position: relative;
      }

      .shell::before {
        background:
          linear-gradient(120deg, rgba(0, 68, 55, 0.12), transparent 34%),
          linear-gradient(300deg, rgba(255, 119, 28, 0.12), transparent 34%);
        border: 1px solid rgba(0, 68, 55, 0.08);
        border-radius: 999px;
        content: "";
        height: 34rem;
        position: absolute;
        right: -18rem;
        top: -12rem;
        width: 34rem;
      }

      .footer {
        bottom: 1.25rem;
        color: rgba(0, 59, 49, 0.62);
        font-size: 0.85rem;
        left: 50%;
        position: fixed;
        transform: translateX(-50%);
      }

      .footer a {
        color: inherit;
        text-decoration: none;
      }

      .footer a:hover {
        color: var(--accent);
      }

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

      .eyebrow {
        color: var(--accent);
        font-size: 0.8rem;
        font-weight: 700;
        letter-spacing: 0.16em;
        margin: 0 0 1rem;
        text-transform: uppercase;
      }

      h1,
      h2 {
        line-height: 1.05;
        margin: 0;
      }

      h1 {
        color: var(--text);
        font-size: clamp(3rem, 7vw, 6.5rem);
        letter-spacing: -0.075em;
        max-width: 10ch;
      }

      h2 {
        color: var(--text);
        font-size: 1.75rem;
        margin-bottom: 1.25rem;
      }

      p {
        color: var(--muted);
        font-size: 1.1rem;
        line-height: 1.7;
      }

      .card {
        background:
          linear-gradient(160deg, rgba(255, 255, 255, 0.94), rgba(255, 250, 240, 0.82)),
          var(--card);
        border: 1px solid rgba(0, 68, 55, 0.1);
        border-radius: 32px;
        box-shadow: 0 28px 90px rgba(13, 67, 52, 0.14);
        padding: 2rem;
        position: relative;
        z-index: 1;
      }

      .compact-card {
        text-align: center;
      }

      .card-logo {
        border-radius: 24px;
        box-shadow: 0 16px 42px rgba(0, 68, 55, 0.12);
        height: 96px;
        margin-bottom: 1.25rem;
        object-fit: cover;
        width: 96px;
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

      .button {
        background: linear-gradient(135deg, var(--accent), #00765f);
        border: 0;
        border-radius: 14px;
        color: #fffaf0;
        cursor: pointer;
        font-weight: 800;
        padding: 0.95rem 1rem;
        box-shadow: 0 16px 32px rgba(0, 68, 55, 0.2);
      }

      .button:disabled {
        cursor: not-allowed;
        opacity: 0.65;
      }

      .error {
        color: var(--danger);
        font-size: 0.95rem;
        margin: 0;
      }

      .muted {
        margin: 1rem 0 1.5rem;
      }

      @media (max-width: 820px) {
        .shell {
          grid-template-columns: 1fr;
          overflow: visible;
          padding-block: 2rem;
        }

        .footer {
          position: static;
          text-align: center;
          transform: none;
        }

        h1 {
          max-width: 11ch;
        }
      }
    `}</style>
  );
}
