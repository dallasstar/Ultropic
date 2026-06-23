"use client";

import Link from "next/link";

import type { WeekView } from "@/lib/training-plans/views";
import {
  effortSummary,
  formatEstimatedKm,
  weekEnvelopeLine,
} from "@/lib/training-plans/display";

import SyncNowButton from "../sync-now-button";

function fmtStartDate(date: string) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function rhythmLine(view: WeekView) {
  const key = view.slots
    .filter((slot) =>
      ["race", "long", "tempo", "threshold", "intervals"].includes(
        slot.workout?.type ?? "",
      ),
    )
    .map((slot) => `${slot.weekday} ${slot.workout?.typeLabel}`);
  const rest = view.slots
    .filter((slot) => !slot.workout || slot.workout.type === "rest")
    .map((slot) => slot.weekday);
  const parts = [
    ...key,
    rest.length > 0 ? `rest ${rest.join("/")}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `Week rhythm: ${parts.join(" · ")}` : null;
}

export default function WeekClient({ view }: { view: WeekView }) {
  const { weekOffset } = view;
  const timeFirst = view.displayMode === "time_vert_first";
  const envelope = weekEnvelopeLine(view.displayMode, view.weekMacro);
  const futureStart =
    weekOffset === 0 &&
    view.structuredStartDate != null &&
    view.structuredStartDate > view.today
      ? `Structured training starts ${fmtStartDate(view.structuredStartDate)}. Until then, these are free days with no weekly target.`
      : null;
  const rhythm = futureStart ? null : rhythmLine(view);
  // Planned runs are reachable by tapping their calendar tile; this list only
  // surfaces self-directed runs, which have no tile.
  const otherRuns = view.runs.filter((r) => !r.matched);

  return (
    <div className="week-view" data-screenshot-target="week">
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

      {futureStart ?? envelope ? (
        <div className="week-envelope">{futureStart ?? envelope}</div>
      ) : null}
      {!futureStart && view.weekMacro?.trainingPhaseGoal ? (
        <div className="week-envelope rhythm">
          This week supports: {view.weekMacro.trainingPhaseGoal}
        </div>
      ) : null}
      {rhythm ? <div className="week-envelope rhythm">{rhythm}</div> : null}

      <div className="grid">
        {view.slots.map((slot) => {
          const w = slot.workout;
          const intensity = w?.intensity ?? "rest";
          // Any plan day (future / missed / completed) opens its session detail.
          const runHref = w ? `/workout/${w.id}` : null;

          const body = (
            <>
              <div className="dh">
                <span className="dn">
                  {slot.weekday} {slot.dayNum}
                </span>
                {slot.isToday ? <span className="tb">TODAY</span> : null}
                {slot.runCount > 1 ? (
                  <span
                    className="multi"
                    title={`${slot.runCount} runs logged this day`}
                  >
                    {slot.runCount} runs
                  </span>
                ) : null}
                {w?.status === "completed" ? <span className="tk">✓</span> : null}
              </div>

              {w ? (
                <>
                  <span className={`pill ${intensity}`}>{w.typeLabel}</span>
                  <div className="wn">{w.description.split(/[.;]/)[0]}</div>
                  {w.durationMin ? (
                    <div className="wd">{w.durationMin} min</div>
                  ) : null}
                  {timeFirst && effortSummary(w.structure) ? (
                    <div className="pc">{effortSummary(w.structure)}</div>
                  ) : null}
                  {w.paceRange || w.distanceKm ? (
                    <div className="pc">
                      {(timeFirst
                        ? [
                            formatEstimatedKm(w.distanceKm),
                            w.paceRange ? `pace ref ${w.paceRange}` : null,
                          ]
                        : [
                            w.paceRange,
                            w.distanceKm ? `~${w.distanceKm} km` : null,
                          ])
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  ) : null}
                  {w.targetElevationGainM ? (
                    <div className="vert">⛰ ↑{w.targetElevationGainM} m</div>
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
                  {timeFirst && r.durationMin != null
                    ? `${r.durationMin} min`
                    : r.distanceKm != null
                      ? `${r.distanceKm.toFixed(1)} km`
                      : ""}
                </span>
                {timeFirst ? (
                  <span className="rr-stat">
                    {r.distanceKm != null ? `${r.distanceKm.toFixed(1)} km` : ""}
                  </span>
                ) : null}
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
