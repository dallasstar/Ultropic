import Link from "next/link";

import type { RunDetailView } from "@/lib/runs/detail";

import ActualRunPanel from "./actual-run-panel";
import AskRunButton from "./ask-run-button";

function longDate(date: string) {
  return new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

// Shared day/session detail view — rendered by both /workout/[id] (plan days)
// and /run/[id] (self-directed runs).
export default function SessionDetail({ detail }: { detail: RunDetailView }) {
  const { planned, actual, status } = detail;
  const askText = actual ? "Ask about this run" : "Ask about this session";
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
            <div className="run-panel-h">Prescribed</div>
            {planned.description ? (
              <p className="run-desc">{planned.description}</p>
            ) : null}
            <div className="run-stats">
              {planned.targetPace ? (
                <div className="run-stat">
                  <span className="rv">{planned.targetPace}</span>
                  <span className="rk">Target pace</span>
                </div>
              ) : null}
              {planned.hrZone != null ? (
                <div className="run-stat">
                  <span className="rv">Z{planned.hrZone}</span>
                  <span className="rk">Target HR zone</span>
                </div>
              ) : null}
            </div>
            {planned.structure.length > 0 ? (
              <ul className="run-structure">
                {planned.structure.map((s, i) => (
                  <li key={i}>
                    <span className="sl">{s.label}</span>
                    <span className="sd">
                      {s.detail}
                      {s.durationMin ? ` · ${s.durationMin} min` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {actual ? (
          <ActualRunPanel actual={actual} />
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
