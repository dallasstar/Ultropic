"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import type { TodayView, WorkoutView } from "@/lib/training-plans/views";

function longDate(date: string) {
  return new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function shortDate(date: string) {
  return new Intl.DateTimeFormat("en", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function heroTitle(w: WorkoutView) {
  const running = ["easy", "recovery", "long", "tempo", "threshold", "intervals"];
  if (w.type && running.includes(w.type)) {
    return `${w.typeLabel} run`;
  }
  return w.typeLabel;
}

function heroSub(w: WorkoutView) {
  const parts: string[] = [];
  if (w.distanceKm) parts.push(`${w.distanceKm} km`);
  if (w.durationMin) parts.push(`~${w.durationMin} min`);
  if (w.hrZone) parts.push(`Zone ${w.hrZone}`);
  return parts.join(" · ") || w.description;
}

export default function TodayClient({ view }: { view: TodayView }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const focus = view.today ?? view.upcoming[0] ?? null;
  const rest = view.today ? view.upcoming : view.upcoming.slice(1);
  const building =
    view.planStatus === "queued" || view.planStatus === "generating";

  async function mark(status: "completed" | "planned") {
    if (!focus) return;
    setSaving(true);
    try {
      await fetch(`/api/dashboard/workouts/${focus.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  if (!focus) {
    return (
      <div className="wrap">
        <div className="empty">
          <h2>{building ? "Building your plan…" : "No plan yet"}</h2>
          <p>
            {building
              ? "Your two-week plan is generating. It will appear here shortly."
              : "Set up your training configuration and Ultropic will build your plan."}
          </p>
          {!building ? (
            <Link className="cta" href="/dashboard?tab=training-configuration">
              Set up training
            </Link>
          ) : null}
        </div>
        <Styles />
      </div>
    );
  }

  const completed = focus.status === "completed" && focus.completed;
  const showFeedback = focus.status === "completed" && Boolean(focus.coachFeedback);
  const insight = showFeedback ? focus.coachFeedback : focus.coachRationale;

  return (
    <div className="wrap">
      <header className="top">
        <div>
          <h1>{focus.isToday ? "Today" : "Up next"}</h1>
          <p className="meta">{longDate(focus.date)}</p>
        </div>
      </header>

      {insight ? (
        <div className="coach">
          <span className="cav">U</span>
          <div>
            {showFeedback ? <span className="clabel">Post-run feedback</span> : null}
            <p>{insight}</p>
          </div>
        </div>
      ) : null}

      <section className="hero">
        <div className="tag">
          {focus.isToday ? "Today" : focus.weekday} · {focus.typeLabel}
        </div>
        <h2>{heroTitle(focus)}</h2>
        <div className="sub">{heroSub(focus)}</div>
        <div className="badges">
          {focus.heatNote ? <span className="b heat">🌡 {focus.heatNote}</span> : null}
          {focus.hrZone ? (
            <span className="b zone">Zone {focus.hrZone}</span>
          ) : null}
          {focus.status === "completed" ? (
            <span className="b done">✓ Completed</span>
          ) : null}
          {focus.status === "missed" ? (
            <span className="b miss">Missed</span>
          ) : null}
        </div>
        <div className="actions">
          {focus.status === "completed" ? (
            <button
              className="btn ghost"
              disabled={saving}
              onClick={() => void mark("planned")}
              type="button"
            >
              Undo complete
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={saving}
              onClick={() => void mark("completed")}
              type="button"
            >
              {saving ? "Saving…" : "Mark complete"}
            </button>
          )}
        </div>
      </section>

      <div className="grid2">
        <div className="panel">
          <h3>Session</h3>
          <p className="desc">{focus.description}</p>
          {focus.structure.length > 0 ? (
            <div className="segs">
              {focus.structure.map((seg, i) => (
                <div className="seg" key={i}>
                  <span className="bar" />
                  <div>
                    <div className="snm">{seg.label}</div>
                    <div className="sds">{seg.detail}</div>
                  </div>
                  <div className="sdu">{seg.durationMin} min</div>
                </div>
              ))}
            </div>
          ) : null}
          <div className="route">
            <div>
              <div className="rn">Route suggestion</div>
              <div className="rm">Curated routes coming soon</div>
            </div>
          </div>
        </div>

        <div className="panel">
          <h3>{completed ? "Planned vs actual" : "Targets"}</h3>
          <div className="cards">
            <div className="pc">
              <div className="k">Pace</div>
              <div className="v">{focus.paceRange ?? "—"}</div>
            </div>
            <div className="pc">
              <div className="k">HR zone</div>
              <div className="v">{focus.hrZone ? `Z${focus.hrZone}` : "—"}</div>
            </div>
            <div className="pc">
              <div className="k">Distance</div>
              <div className="v">
                {focus.distanceKm ? `${focus.distanceKm} km` : "—"}
              </div>
            </div>
            <div className="pc">
              <div className="k">Duration</div>
              <div className="v">
                {focus.durationMin ? `${focus.durationMin} min` : "—"}
              </div>
            </div>
          </div>
          {completed ? (
            <div className="actual">
              <div className="al">Actual</div>
              <div className="arow">
                <span>{focus.completed?.distanceKm?.toFixed(1) ?? "—"} km</span>
                <span>{focus.completed?.pace ?? "—"}</span>
                <span>
                  {focus.completed?.avgHr ? `${focus.completed.avgHr} bpm` : "—"}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {rest.length > 0 ? (
        <section className="rest">
          <h3>Rest of the plan</h3>
          <div className="strip">
            {rest.map((d) => (
              <div className={`chip i-${d.intensity}`} key={d.id}>
                <div className="cd">{shortDate(d.date)}</div>
                <div className="ct">{d.typeLabel}</div>
                <div className="cm">{d.distanceKm ? `${d.distanceKm} km` : "—"}</div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Styles />
    </div>
  );
}

function Styles() {
  return (
    <style jsx>{`
      .wrap {
        padding: 24px 28px 48px;
        max-width: 1080px;
      }
      .top h1 {
        font-size: 24px;
        font-weight: 500;
        color: var(--u-t1);
      }
      .meta {
        color: var(--u-t3);
        font-size: 13px;
        margin-top: 2px;
      }
      .coach {
        align-items: center;
        background: var(--u-teal-bg);
        border: 1px solid var(--u-teal-border);
        border-radius: 12px;
        display: flex;
        gap: 12px;
        margin: 16px 0;
        padding: 13px 15px;
      }
      .cav {
        align-items: center;
        background: var(--u-navy);
        border-radius: 50%;
        color: #fff;
        display: inline-flex;
        font-size: 13px;
        height: 30px;
        min-width: 30px;
        justify-content: center;
      }
      .coach p {
        color: #234;
        font-size: 13.5px;
      }
      .clabel {
        color: var(--u-teal);
        display: block;
        font-size: 10.5px;
        font-weight: 500;
        letter-spacing: 0.05em;
        margin-bottom: 2px;
        text-transform: uppercase;
      }
      .hero {
        background: var(--u-navy);
        border-radius: 14px;
        color: #fff;
        padding: 22px 24px;
        margin-bottom: 16px;
      }
      .tag {
        color: var(--u-teal-hi);
        font-size: 11px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .hero h2 {
        font-size: 30px;
        font-weight: 500;
        margin: 6px 0 4px;
      }
      .sub {
        color: #c9ccd6;
        font-size: 14px;
      }
      .badges {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 16px;
      }
      .b {
        border-radius: 8px;
        font-size: 12px;
        padding: 6px 10px;
      }
      .b.heat {
        background: rgba(239, 68, 68, 0.18);
        color: #ffd5d5;
      }
      .b.zone {
        background: rgba(255, 255, 255, 0.12);
        color: #e7e9f0;
      }
      .b.done {
        background: rgba(22, 163, 74, 0.25);
        color: #c7f3d6;
      }
      .b.miss {
        background: rgba(239, 68, 68, 0.22);
        color: #ffd5d5;
      }
      .actions {
        margin-top: 20px;
      }
      .btn {
        border: 1px solid transparent;
        border-radius: 9px;
        cursor: pointer;
        font-size: 13.5px;
        font-weight: 500;
        padding: 10px 16px;
      }
      .btn.primary {
        background: var(--u-teal-hi);
        color: #07301f;
      }
      .btn.ghost {
        background: rgba(255, 255, 255, 0.08);
        border-color: rgba(255, 255, 255, 0.25);
        color: #fff;
      }
      .grid2 {
        display: grid;
        gap: 14px;
        grid-template-columns: 1.4fr 1fr;
      }
      .panel {
        background: #fff;
        border: 1px solid var(--u-border);
        border-radius: 14px;
        padding: 16px;
      }
      .panel h3 {
        color: var(--u-t3);
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.06em;
        margin-bottom: 12px;
        text-transform: uppercase;
      }
      .desc {
        color: var(--u-t2);
        font-size: 13.5px;
        line-height: 1.55;
        margin-bottom: 12px;
      }
      .seg {
        align-items: center;
        border-bottom: 1px solid var(--u-border);
        display: grid;
        gap: 12px;
        grid-template-columns: 4px 1fr auto;
        padding: 9px 0;
      }
      .seg:last-child {
        border-bottom: 0;
      }
      .seg .bar {
        background: var(--u-teal);
        border-radius: 4px;
        height: 26px;
        width: 4px;
      }
      .snm {
        font-size: 13.5px;
        font-weight: 500;
      }
      .sds {
        color: var(--u-t3);
        font-size: 12px;
      }
      .sdu {
        color: var(--u-t2);
        font-size: 13px;
      }
      .route {
        align-items: center;
        background: var(--u-teal-bg);
        border: 1px solid var(--u-teal-border);
        border-radius: 10px;
        display: flex;
        justify-content: space-between;
        margin-top: 12px;
        padding: 11px 13px;
      }
      .rn {
        color: var(--u-teal);
        font-size: 13.5px;
        font-weight: 500;
      }
      .rm {
        color: var(--u-t2);
        font-size: 12px;
      }
      .cards {
        display: grid;
        gap: 10px;
        grid-template-columns: 1fr 1fr;
      }
      .pc {
        background: var(--u-surface);
        border-radius: 10px;
        padding: 11px;
      }
      .pc .k {
        color: var(--u-t3);
        font-size: 11px;
        letter-spacing: 0.05em;
        text-transform: uppercase;
      }
      .pc .v {
        font-size: 17px;
        font-weight: 500;
        margin-top: 2px;
      }
      .actual {
        border-top: 1px solid var(--u-border);
        margin-top: 14px;
        padding-top: 12px;
      }
      .al {
        color: var(--u-green);
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.05em;
        text-transform: uppercase;
      }
      .arow {
        display: flex;
        gap: 18px;
        font-size: 15px;
        font-weight: 500;
        margin-top: 6px;
      }
      .rest {
        margin-top: 18px;
      }
      .rest h3 {
        color: var(--u-t3);
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.06em;
        margin-bottom: 10px;
        text-transform: uppercase;
      }
      .strip {
        display: grid;
        gap: 8px;
        grid-template-columns: repeat(6, 1fr);
      }
      .chip {
        background: #fff;
        border: 1px solid var(--u-border);
        border-radius: 11px;
        border-top: 3px solid var(--u-t3);
        padding: 10px;
      }
      .chip.i-easy {
        border-top-color: var(--u-teal);
      }
      .chip.i-tempo {
        border-top-color: var(--u-amber);
      }
      .chip.i-long {
        border-top-color: var(--u-navy);
      }
      .chip.i-rest {
        border-top-color: var(--u-border);
      }
      .cd {
        color: var(--u-t3);
        font-size: 11px;
      }
      .ct {
        font-size: 13px;
        font-weight: 500;
        margin-top: 3px;
      }
      .cm {
        color: var(--u-t2);
        font-size: 12px;
      }
      .empty {
        background: #fff;
        border: 1px solid var(--u-border);
        border-radius: 14px;
        margin: 24px 0;
        padding: 28px;
      }
      .empty h2 {
        font-size: 20px;
        font-weight: 500;
      }
      .empty p {
        color: var(--u-t2);
        font-size: 14px;
        margin: 8px 0 16px;
      }
      .cta {
        background: var(--u-navy);
        border-radius: 9px;
        color: #fff;
        display: inline-block;
        font-size: 13.5px;
        font-weight: 500;
        padding: 10px 16px;
        text-decoration: none;
      }
      @media (max-width: 760px) {
        .grid2 {
          grid-template-columns: 1fr;
        }
        .strip {
          grid-template-columns: repeat(3, 1fr);
        }
      }
    `}</style>
  );
}
