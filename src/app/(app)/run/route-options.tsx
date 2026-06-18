"use client";

import { useState } from "react";

import type { RouteSuggestion } from "@/lib/routes/recommend";
import type { PlanDisplayMode } from "@/lib/training-plans/display";

import RouteSuggestions from "./route-suggestions";

// Suggestions with a visible, editable start point. The caption states the
// postal the routes are ranked from (the home base by default), and tapping it
// re-ranks from a one-off postal — "I'm staying in Changi this week". The
// override is per-view only; the stored home base is untouched.

export default function RouteOptions({
  workoutId,
  initial,
  basePostal = null,
  compact = false,
  displayMode = "distance_first",
}: {
  workoutId: string;
  initial: RouteSuggestion[];
  basePostal?: string | null;
  compact?: boolean;
  displayMode?: PlanDisplayMode;
}) {
  const [routes, setRoutes] = useState(initial);
  const [open, setOpen] = useState(false);
  const [postal, setPostal] = useState("");
  const [busy, setBusy] = useState(false);
  const [override, setOverride] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The postal the current suggestions are ranked from (override wins).
  const current = override ?? basePostal;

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
      setOverride(postalCode || null);
      setOpen(false);
      setPostal("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="rs-origin">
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
          <span className="rs-origin-tag">
            {current ? `near postal ${current}` : "no start point set"}
            {" · "}
            <button
              type="button"
              onClick={() => {
                setPostal(current ?? "");
                setOpen(true);
              }}
            >
              {current ? "change" : "set one"}
            </button>
            {override ? (
              <>
                {" · "}
                <button type="button" onClick={() => void update("")}>
                  reset to home
                </button>
              </>
            ) : null}
          </span>
        )}
        {error ? <span className="rs-origin-err">{error}</span> : null}
      </div>
      <RouteSuggestions
        routes={routes}
        compact={compact}
        displayMode={displayMode}
      />
    </div>
  );
}
