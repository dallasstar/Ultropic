"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useMemo, useState } from "react";

import { authClient } from "@/lib/auth-client";

type AuthMode = "login" | "signup";

function Mark({ size = 30 }: { size?: number }) {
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

export default function LoginClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, isPending, refetch } = authClient.useSession();
  const [mode, setMode] = useState<AuthMode>(
    searchParams.get("mode") === "signup" ? "signup" : "login",
  );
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
      <div className="authwrap">
        <div className="authcol">
          <Link className="authback" href="/">
            <Mark size={26} />
            <span>Ultropic</span>
          </Link>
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
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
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
            <p className="note price">Free for 14 days — no credit card required</p>
            <p className="note">Then SGD 10/month · cancel anytime</p>
            <p className="note">
              Works with Intervals.icu · your data stays private
            </p>
          </div>
          <Link className="authalt" href="/">
            ← Back to home
          </Link>
        </div>
      </div>
    </main>
  );
}
