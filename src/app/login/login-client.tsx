"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useMemo, useState } from "react";

import { authClient } from "@/lib/auth-client";

type AuthMode = "login" | "signup";
type SocialProvider = "google" | "apple";

function socialErrorMessage(error: string | null, provider: string | null) {
  if (!error) return "";
  const providerName =
    provider === "google" ? "Google" : provider === "apple" ? "Apple" : "social";
  if (error === "signup_disabled") {
    return `No Ultropic account exists for that ${providerName} account. Use Get started to create one.`;
  }
  return "That social sign-in didn't complete. Please try again.";
}

function GoogleIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.46 3.44 1.35l2.58-2.58C13.47.9 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 17 20" aria-hidden="true" fill="currentColor">
      <path d="M14.04 15.5c-.26.6-.57 1.16-.93 1.67-.49.7-.9 1.18-1.2 1.45-.48.44-.99.66-1.54.68-.4 0-.87-.11-1.42-.34-.55-.23-1.06-.34-1.52-.34-.49 0-1.01.11-1.57.34-.56.23-1.01.35-1.36.36-.53.02-1.05-.21-1.56-.69-.33-.29-.76-.79-1.27-1.5-.55-.76-1-1.64-1.36-2.64C.36 13.45.13 12.4.13 11.4c0-1.16.25-2.16.75-3 .39-.67.92-1.2 1.57-1.59.65-.39 1.36-.59 2.12-.6.42 0 .98.13 1.67.39.69.26 1.13.39 1.32.39.14 0 .63-.15 1.46-.46.78-.28 1.45-.4 1.99-.36 1.47.12 2.58.7 3.31 1.74-1.32.8-1.97 1.92-1.96 3.36.01 1.12.42 2.05 1.22 2.79.36.34.77.61 1.22.8-.1.29-.2.56-.31.83ZM11.6.4c0 .87-.32 1.68-.95 2.43-.76.89-1.69 1.41-2.69 1.33a2.7 2.7 0 0 1-.02-.33c0-.83.36-1.72 1.01-2.45.33-.37.74-.68 1.25-.93.5-.24.97-.38 1.42-.4.01.12.02.24.02.35Z" />
    </svg>
  );
}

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

export default function LoginClient({
  providers = { google: false, apple: false },
  iosApp = false,
}: {
  providers?: { google: boolean; apple: boolean };
  iosApp?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, isPending, refetch } = authClient.useSession();
  const [mode, setMode] = useState<AuthMode>(
    searchParams.get("mode") === "signup" ? "signup" : "login",
  );
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState(
    socialErrorMessage(searchParams.get("error"), searchParams.get("provider")),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [socialBusy, setSocialBusy] = useState<SocialProvider | null>(null);
  const hasSocial = providers.google || providers.apple;

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode);
    setMessage("");
  }

  async function signInSocial(provider: SocialProvider) {
    setSocialBusy(provider);
    setMessage("");
    try {
      await authClient.signIn.social({
        provider,
        callbackURL: "/today",
        newUserCallbackURL: "/today",
        errorCallbackURL: `/login?mode=${mode}&provider=${provider}`,
        requestSignUp: mode === "signup",
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Sign-in failed");
      setSocialBusy(null);
    }
  }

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
          : await authClient.signUp.email({
              name,
              email,
              password,
              callbackURL: "/today",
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
                onClick={() => switchMode("login")}
                type="button"
              >
                Sign in
              </button>
              <button
                className={mode === "signup" ? "tab active" : "tab"}
                onClick={() => switchMode("signup")}
                type="button"
              >
                Get started
              </button>
            </div>
            <h2>{title}</h2>
            {hasSocial ? (
              <>
                <div className="social">
                  {providers.google ? (
                    <button
                      className="social-btn"
                      disabled={socialBusy !== null}
                      onClick={() => void signInSocial("google")}
                      type="button"
                    >
                      <GoogleIcon />
                      {socialBusy === "google"
                        ? "Connecting…"
                        : "Continue with Google"}
                    </button>
                  ) : null}
                  {providers.apple ? (
                    <button
                      className="social-btn apple"
                      disabled={socialBusy !== null}
                      onClick={() => void signInSocial("apple")}
                      type="button"
                    >
                      <AppleIcon />
                      {socialBusy === "apple"
                        ? "Connecting…"
                        : "Continue with Apple"}
                    </button>
                  ) : null}
                </div>
                <div className="authdiv">
                  <span>or</span>
                </div>
              </>
            ) : null}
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
            <p className="note">
              {iosApp
                ? "Then continue with App Store · cancel anytime"
                : "Then SGD 20/month · cancel anytime"}
            </p>
            <p className="note">
              Syncs with your running watch · your data stays private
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
