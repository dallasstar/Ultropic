"use client";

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
        <section className="card">
          <p className="eyebrow">Ultropic</p>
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
        <section className="card">
          <p className="eyebrow">Ultropic</p>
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
        <p className="eyebrow">Ultropic</p>
        <h1>Launch your account.</h1>
        <p>
          Sign in or create an account to get started. Authentication is powered
          by Better Auth and backed by Postgres.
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
        display: grid;
        gap: 2rem;
        grid-template-columns: minmax(0, 1fr) minmax(320px, 420px);
        min-height: 100vh;
        padding: 4rem max(1.5rem, calc((100vw - 1080px) / 2));
      }

      .footer {
        bottom: 1.25rem;
        color: var(--muted);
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
        max-width: 560px;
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
        font-size: clamp(2.75rem, 8vw, 5.75rem);
        letter-spacing: -0.06em;
      }

      h2 {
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
          linear-gradient(180deg, rgba(56, 189, 248, 0.1), transparent),
          var(--card);
        border: 1px solid var(--border);
        border-radius: 28px;
        box-shadow: 0 24px 80px rgba(0, 0, 0, 0.35);
        padding: 2rem;
      }

      .tabs {
        background: rgba(15, 23, 42, 0.8);
        border: 1px solid var(--border);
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
        color: var(--muted);
        cursor: pointer;
        padding: 0.75rem 1rem;
      }

      .tab.active {
        background: var(--accent);
        color: #001018;
        font-weight: 700;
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
        background: #0f172a;
        border: 1px solid var(--border);
        border-radius: 14px;
        color: var(--text);
        outline: none;
        padding: 0.9rem 1rem;
      }

      input:focus {
        border-color: var(--accent);
        box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.16);
      }

      .button {
        background: var(--accent);
        border: 0;
        border-radius: 14px;
        color: #001018;
        cursor: pointer;
        font-weight: 800;
        padding: 0.95rem 1rem;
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
          padding-block: 2rem;
        }

        .footer {
          position: static;
          text-align: center;
          transform: none;
        }
      }
    `}</style>
  );
}
