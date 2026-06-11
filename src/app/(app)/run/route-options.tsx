"use client";

import { useState } from "react";

import type { RouteSuggestion } from "@/lib/routes/recommend";

import RouteSuggestions from "./route-suggestions";

// "Where to run it" with a per-run start-point override: travelling or staying
// elsewhere this week, enter a postal code and the options re-rank from there.
// The stored home base is untouched.

export default function RouteOptions({
  workoutId,
  initial,
}: {
  workoutId: string;
  initial: RouteSuggestion[];
}) {
  const [routes, setRoutes] = useState(initial);
  const [open, setOpen] = useState(false);
  const [postal, setPostal] = useState("");
  const [busy, setBusy] = useState(false);
  const [origin, setOrigin] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function update(postalCode: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/routes/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workoutId, postalCode }),
      });
      const data = (await res.json().catch(() => null)) as
        | { routes?: RouteSuggestion[]; error?: string }
        | null;
      if (!res.ok || !data?.routes) {
        setError(data?.error ?? "Couldn't update suggestions.");
        return;
      }
      setRoutes(data.routes);
      setOrigin(postalCode || null);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <RouteSuggestions routes={routes} />
      <div className="rs-origin">
        {origin ? (
          <span className="rs-origin-tag">
            From postal {origin} ·{" "}
            <button type="button" onClick={() => void update("")}>
              back to home base
            </button>
          </span>
        ) : null}
        {open ? (
          <span className="rs-origin-form">
            <input
              inputMode="numeric"
              maxLength={6}
              placeholder="Postal code"
              value={postal}
              onChange={(e) => setPostal(e.target.value)}
            />
            <button
              type="button"
              disabled={busy || postal.trim().length < 5}
              onClick={() => void update(postal.trim())}
            >
              {busy ? "Finding…" : "Update"}
            </button>
            <button type="button" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button
            className="rs-origin-toggle"
            type="button"
            onClick={() => setOpen(true)}
          >
            Running from somewhere else?
          </button>
        )}
        {error ? <span className="rs-origin-err">{error}</span> : null}
      </div>
    </div>
  );
}
