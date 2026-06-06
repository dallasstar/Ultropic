"use client";

import Link from "next/link";

import type { WeekView } from "@/lib/training-plans/views";

import CoachChatIcon from "../coach-chat-icon";
import { useCoachPanel } from "../coach-panel-context";
import SyncNowButton from "../sync-now-button";

export default function WeekClient({ view }: { view: WeekView }) {
  const { weekOffset } = view;
  const { openCoachPanel } = useCoachPanel();
  // Planned runs are reachable by tapping their calendar tile; this list only
  // surfaces self-directed runs, which have no tile.
  const otherRuns = view.runs.filter((r) => !r.matched);

  return (
    <div className="week-view">
      <header className="top">
        <div>
          <h1>This week</h1>
          <p className="meta">{view.rangeLabel}</p>
          {view.macro?.weekNumber ? (
            <p className="phase">
              Week {view.macro.weekNumber} of {view.macro.totalWeeks}
              {view.macro.phase ? ` · ${view.macro.phase}` : ""}
            </p>
          ) : null}
        </div>
        <div className="week-actions">
          <SyncNowButton />
          <nav className="weeknav">
            <Link className="wbtn" href={`/week?w=${weekOffset - 1}`}>
              ←
            </Link>
            <Link className="wbtn" href="/week">
              Current week
            </Link>
            <Link className="wbtn" href={`/week?w=${weekOffset + 1}`}>
              →
            </Link>
          </nav>
        </div>
      </header>

      {view.coachInsight ? (
        <div className={`coach ${view.coachInsight.tone}`}>
          <span className="cav">U</span>
          <p>{view.coachInsight.text}</p>
        </div>
      ) : null}

      <div className="grid">
        {view.slots.map((slot) => {
          const w = slot.workout;
          const intensity = w?.intensity ?? "rest";
          const runHref =
            w?.status === "completed" && w.completedActivityId
              ? `/run/${w.completedActivityId}`
              : null;

          const body = (
            <>
              <div className="dh">
                <span className="dn">
                  {slot.weekday} {slot.dayNum}
                </span>
                {slot.isToday ? <span className="tb">TODAY</span> : null}
                {w?.status === "completed" ? <span className="tk">✓</span> : null}
              </div>

              {w ? (
                <>
                  <span className={`pill ${intensity}`}>{w.typeLabel}</span>
                  <div className="wn">{w.description.split(/[.;]/)[0]}</div>
                  {w.durationMin ? (
                    <div className="wd">{w.durationMin} min</div>
                  ) : null}
                  {w.paceRange || w.distanceKm ? (
                    <div className="pc">
                      {[
                        w.paceRange,
                        w.distanceKm ? `~${w.distanceKm} km` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  ) : null}
                  {w.heatShort && !slot.isPast ? (
                    <div
                      className={w.heatLevel === "high" ? "heat danger" : "heat"}
                    >
                      🌡 {w.heatShort}
                    </div>
                  ) : null}
                  <span className={`load ${intensity}`} />
                </>
              ) : (
                <div className="rest">Rest</div>
              )}
            </>
          );

          return (
            <div
              className={`day ${slot.isToday ? "today" : ""} ${
                w ? "" : "empty"
              } ${w?.status === "missed" ? "missed" : ""} ${
                runHref ? "clickable" : ""
              }`}
              key={slot.date}
            >
              {runHref ? (
                <Link className="day-link" href={runHref}>
                  {body}
                </Link>
              ) : (
                body
              )}
              {w && (w.status === "completed" || w.status === "missed") ? (
                <button
                  className="day-ask"
                  type="button"
                  title={
                    w.status === "missed"
                      ? "Ask the coach about this missed day"
                      : "Ask the coach about this run"
                  }
                  aria-label={
                    w.status === "missed"
                      ? "Ask the coach about this missed day"
                      : "Ask the coach about this run"
                  }
                  onClick={() =>
                    openCoachPanel({
                      workoutId: w.id,
                      label: `${slot.weekday} · ${w.typeLabel}`,
                    })
                  }
                >
                  <CoachChatIcon size={13} />
                  Ask
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {otherRuns.length > 0 ? (
        <section className="runs-list">
          <h3>Other runs this week</h3>
          <p className="runs-sub">Runs you did outside your plan.</p>
          <div className="runs">
            {otherRuns.map((r) => (
              <Link
                className="run-row"
                key={r.activityId}
                href={`/run/${r.activityId}`}
              >
                <span className="rr-day">{r.weekday}</span>
                <span className="rr-label">{r.label}</span>
                <span className="rr-stat">
                  {r.distanceKm != null ? `${r.distanceKm.toFixed(1)} km` : ""}
                </span>
                <span className="rr-stat">{r.pace ?? ""}</span>
                <span className="rr-go" aria-hidden="true">
                  →
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {view.stats.length > 0 ? (
        <div className="stats">
          {view.stats.map((s) => (
            <div className="stat" key={s.key}>
              <div className="k">{s.key}</div>
              <div className="v">{s.value}</div>
              <div className="s">{s.sub}</div>
            </div>
          ))}
        </div>
      ) : null}

    </div>
  );
}
