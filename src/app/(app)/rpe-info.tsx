"use client";

import { useEffect, useId, useRef, useState } from "react";

// Plain-language anchors for the 0–10 RPE band. The bold descriptor on each row
// mirrors the effort grammar used in the prescription (easy / steady /
// comfortably hard / hard) so the scale reads as a key for the workout card.
const SCALE: { band: string; tier: string; word: string; anchor: string }[] = [
  { band: "0–1", tier: "rest", word: "Rest", anchor: "barely moving" },
  { band: "2–3", tier: "easy", word: "Easy", anchor: "hold a full conversation" },
  { band: "4–5", tier: "steady", word: "Steady", anchor: "speak in short sentences" },
  {
    band: "6–7",
    tier: "threshold",
    word: "Comfortably hard",
    anchor: "about a 1-hour race effort",
  },
  { band: "8–9", tier: "hard", word: "Hard", anchor: "a 3–5-minute race effort" },
  { band: "10", tier: "max", word: "Max", anchor: "all-out sprint" },
];

// A discreet "RPE ?" trigger that opens a popover explaining the 0–10 perceived-
// effort scale. Rendered once per prescribed card so the per-segment "RPE 2-3"
// values are self-explanatory without cluttering each row.
export default function RpeInfo() {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const popId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span className="rpe-info" ref={wrapRef}>
      <button
        type="button"
        className="rpe-info-btn"
        aria-label="What does RPE mean? Show the effort scale."
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? popId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        RPE<span className="rpe-q" aria-hidden="true">?</span>
      </button>
      {open ? (
        <div className="rpe-pop" id={popId} role="dialog" aria-label="RPE effort scale">
          <div className="rpe-pop-h">Effort scale · RPE 0–10</div>
          <p className="rpe-pop-sub">
            RPE is how hard a segment should feel — your rate of perceived effort,
            from 0 (rest) to 10 (all-out).
          </p>
          <ul className="rpe-scale">
            {SCALE.map((s) => (
              <li key={s.band} data-tier={s.tier}>
                <span className="rpe-band">{s.band}</span>
                <span className="rpe-line">
                  <b>{s.word}</b> — {s.anchor}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </span>
  );
}
