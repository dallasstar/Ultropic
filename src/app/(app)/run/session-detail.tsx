import Link from "next/link";

import {
  formatSegmentDuration,
  groupSegments,
  terrainLabel,
} from "@/lib/coach/session-format";
import type { RouteSuggestion } from "@/lib/routes/recommend";
import type { WorkoutSegment } from "@/lib/training-plans/store";
import type { RunDetailView } from "@/lib/runs/detail";
import {
  effortSummary,
  plannedWorkoutStats,
  type PlanDisplayMode,
} from "@/lib/training-plans/display";

import RpeInfo from "../rpe-info";

import ActualRunPanel from "./actual-run-panel";
import AskRunButton from "./ask-run-button";
import LogRunControl from "./log-run-form";
import RouteOptions from "./route-options";

function longDate(date: string) {
  return new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

// Shared day/session detail view — rendered by both /workout/[id] (plan days)
// and /run/[id] (self-directed runs). `today` (the athlete's local date) is
// passed for plan days so a missed / past / today session can be logged.
export default function SessionDetail({
  detail,
  today,
  routes = [],
  basePostal = null,
  displayMode = "distance_first",
}: {
  detail: RunDetailView;
  today?: string;
  routes?: RouteSuggestion[];
  basePostal?: string | null;
  displayMode?: PlanDisplayMode;
}) {
  const { planned, actual, status } = detail;
  const askText = actual ? "Ask about this run" : "Ask about this session";
  // Manual logging: a plan day that's today or in the past. A real device run
  // is authoritative (not editable here); a manual or adherence-only completion
  // can be edited. Future days can't have been run, so no control.
  const canEditLog = !actual || actual.isManual;
  const canLog =
    today != null &&
    detail.date <= today &&
    (status !== "completed" || canEditLog);
  const logInitial = actual
    ? {
        distanceKm: actual.distanceKm,
        durationMin: actual.durationMin,
        elevationGainM: actual.elevationGainM,
        avgHr: actual.avgHr,
        rpe: actual.rpe,
        notes: actual.note,
      }
    : null;
  const statusLabel =
    status === "completed"
      ? "Completed"
      : status === "missed"
        ? "Missed"
        : status === "skipped"
          ? "Skipped"
          : status === "planned"
            ? "Planned"
            : null;

  // Show the RPE key whenever the card surfaces an RPE value — either on a
  // structured segment or baked into the prose description.
  const showRpeKey =
    planned != null &&
    (planned.structure.some((s) => s.rpe?.trim() || s.effort?.trim()) ||
      /\bRPE\b/i.test(planned.description ?? ""));

  const effortLabel = (s: WorkoutSegment) => {
    const e = s.effort?.trim();
    const r = s.rpe?.trim();
    if (e && r) return e.toLowerCase().includes("rpe") ? e : `${e} · RPE ${r}`;
    if (e) return e;
    if (r) return `RPE ${r}`;
    return null;
  };
  const plannedStats = planned
    ? plannedWorkoutStats(displayMode, {
        durationMin: planned.plannedDurationMin,
        effort: effortSummary(planned.structure),
        targetElevationGainM: planned.targetElevationGainM,
        hrZone: planned.hrZone,
        distanceKm: planned.plannedDistanceKm,
        pace: planned.targetPace,
      })
    : [];
  const stepRow = (s: WorkoutSegment, key: string) => {
    const eff = effortLabel(s);
    return (
      <li key={key}>
        <span className="sl">{s.label}</span>
        <span className="sd">
          {s.detail}
          {eff ? ` · ${eff}` : ""}
          {formatSegmentDuration(s) ? ` · ${formatSegmentDuration(s)}` : ""}
        </span>
      </li>
    );
  };

  return (
    <div className="run-view">
      <header className="top">
        <div>
          <Link className="run-back" href="/week">
            ← Back to week
          </Link>
          <h1>{detail.title}</h1>
          <p className="meta">
            {longDate(detail.date)}
            {statusLabel ? ` · ${statusLabel}` : ""}
            {!planned ? " · self-directed run" : ""}
          </p>
        </div>
      </header>

      <div className="run-cols">
        {planned ? (
          <div className="run-panel planned">
            <div className="run-panel-h run-panel-h-row">
              <span>Prescribed</span>
              {showRpeKey ? <RpeInfo /> : null}
            </div>
            {planned.description ? (
              <p className="run-desc">{planned.description}</p>
            ) : null}
            <div className="run-stats">
              {plannedStats.map((stat) => (
                <div
                  className={`run-stat ${stat.muted ? "muted-stat" : ""}`}
                  key={stat.key}
                >
                  <span className="rv">{stat.value}</span>
                  <span className="rk">
                    {stat.key === "Climb" && planned.targetElevationGainM != null
                      ? terrainLabel(planned.targetElevationGainM, null) ??
                        "Target climb"
                      : stat.key}
                  </span>
                </div>
              ))}
            </div>
            {planned.structure.length > 0 ? (
              <ul className="run-structure">
                {groupSegments(planned.structure).map((g, gi) =>
                  g.reps === 1 ? (
                    stepRow(g.segments[0], `${gi}`)
                  ) : (
                    <li className="rep-group" key={gi}>
                      <div className="rep-head">
                        <span className="rep-x">{g.reps}×</span> repeat
                      </div>
                      <ul className="rep-steps">
                        {g.segments.map((s, si) => stepRow(s, `${gi}-${si}`))}
                      </ul>
                    </li>
                  ),
                )}
              </ul>
            ) : null}
          </div>
        ) : null}

        {actual ? (
          <ActualRunPanel actual={actual} displayMode={displayMode} />
        ) : (
          <div className="run-panel actual">
            <div className="run-panel-h">What you actually did</div>
            <p className="run-empty">
              {status === "missed"
                ? "No run was recorded for this day."
                : "This session hasn’t happened yet."}
            </p>
          </div>
        )}
      </div>

      {routes.length > 0 && planned ? (
        <div className="run-routes">
          <div className="run-panel-h">Suggested routes</div>
          <RouteOptions
            workoutId={planned.workoutId}
            initial={routes}
            basePostal={basePostal}
            displayMode={displayMode}
          />
        </div>
      ) : null}

      {planned && canLog ? (
        <div className="run-log">
          <div className="run-log-h">
            {status === "completed"
              ? "Update this run"
              : actual
                ? "Log this run"
                : "Did you run this session?"}
          </div>
          <LogRunControl
            workoutId={planned.workoutId}
            status={status ?? "planned"}
            canEdit={canEditLog}
            initial={logInitial}
            displayMode={displayMode}
          />
        </div>
      ) : null}

      {planned?.coachFeedback ? (
        <div className="coach">
          <span className="cav">U</span>
          <div>
            <span className="clabel">Coach feedback</span>
            <p>{planned.coachFeedback}</p>
          </div>
        </div>
      ) : planned?.coachRationale ? (
        <div className="coach">
          <span className="cav">U</span>
          <div>
            <span className="clabel">Why this session</span>
            <p>{planned.coachRationale}</p>
          </div>
        </div>
      ) : null}

      {planned ? (
        <AskRunButton workoutId={planned.workoutId} label={detail.title} text={askText} />
      ) : detail.activityId ? (
        <AskRunButton activityId={detail.activityId} label={detail.title} text={askText} />
      ) : null}
    </div>
  );
}
