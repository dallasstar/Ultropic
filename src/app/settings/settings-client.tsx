"use client";

import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";

import { authClient } from "@/lib/auth-client";

type IntervalsStatus =
  | { linked: false }
  | {
      linked: true;
      athleteId: string;
      scope: string | null;
      expiresAt: string;
      updatedAt: string;
    };

export default function SettingsClient({
  initialMessage,
  initialStatus,
}: {
  initialMessage: { type: "success" | "error"; text: string } | null;
  initialStatus: IntervalsStatus;
}) {
  const { isPending } = authClient.useSession();
  const [status, setStatus] = useState<IntervalsStatus>(initialStatus);
  const [isUnlinking, setIsUnlinking] = useState(false);
  const [message, setMessage] = useState(initialMessage);

  const linkedLabel = useMemo(() => {
    if (!status?.linked) {
      return "Not connected";
    }
    return `Connected as athlete ${status.athleteId}`;
  }, [status]);

  async function handleUnlink() {
    setIsUnlinking(true);
    setMessage(null);
    try {
      const response = await fetch("/api/integrations/intervals", {
        method: "DELETE",
      });
      if (!response.ok) {
        throw new Error("Failed to unlink");
      }
      setStatus({ linked: false });
      setMessage({
        type: "success",
        text: "Your Intervals.icu account has been unlinked.",
      });
    } catch {
      setMessage({
        type: "error",
        text: "Could not unlink your Intervals.icu account.",
      });
    } finally {
      setIsUnlinking(false);
    }
  }

  if (isPending) {
    return (
      <main className="shell shell-single">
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
      </main>
    );
  }

  return (
    <main className="shell shell-single">
      <section className="card settings-card">
        <div className="settings-header">
          <div>
            <p className="eyebrow">Settings</p>
            <h1>Account connections</h1>
            <p className="muted">
              Link Intervals.icu so Ultropic can read your training history and
              build coaching around the routes you actually run.
            </p>
          </div>
          <Link className="text-link" href="/">
            Back home
          </Link>
        </div>

        {message ? (
          <p className={message.type === "error" ? "error" : "success"}>
            {message.text}
          </p>
        ) : null}

        <section className="integration-card">
          <div className="integration-copy">
            <h2>Intervals.icu</h2>
            <p className="muted">
              OAuth connects your Intervals.icu athlete account to Ultropic.
              Access tokens refresh automatically before they expire.
            </p>
            <p className="status-line">
              <strong>Status:</strong> {linkedLabel}
            </p>
            {status?.linked ? (
              <p className="status-meta">
                Last updated {new Date(status.updatedAt).toLocaleString()}
              </p>
            ) : null}
          </div>

          <div className="integration-actions">
            {status?.linked ? (
              <>
                <a className="button button-secondary" href="/api/integrations/intervals/connect">
                  Relink account
                </a>
                <button
                  className="button button-danger"
                  disabled={isUnlinking}
                  onClick={() => void handleUnlink()}
                  type="button"
                >
                  {isUnlinking ? "Unlinking..." : "Unlink account"}
                </button>
              </>
            ) : (
              <a className="button" href="/api/integrations/intervals/connect">
                Link Intervals.icu account
              </a>
            )}
          </div>
        </section>
      </section>
    </main>
  );
}
