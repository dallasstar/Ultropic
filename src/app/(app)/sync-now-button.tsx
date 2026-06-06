"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Force a fresh Intervals.icu sync + match, then refresh the page — so the
 * athlete can pull in a run they just uploaded (including for a past day that
 * was marked "missed") without waiting for the hourly auto-sync.
 */
export default function SyncNowButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    if (busy) return;
    setBusy(true);
    try {
      await fetch("/api/integrations/intervals/sync", { method: "POST" });
    } catch {
      // ignore — refresh anyway so any partial progress shows
    } finally {
      router.refresh();
      setBusy(false);
    }
  }

  return (
    <button
      className="sync-now"
      type="button"
      onClick={() => void onClick()}
      disabled={busy}
      title="Pull your latest runs from Intervals.icu"
    >
      {busy ? "Syncing…" : "↻ Sync now"}
    </button>
  );
}
