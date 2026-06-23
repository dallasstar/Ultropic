"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import type { TodayView, WorkoutView } from "@/lib/training-plans/views";
import type { WorkoutSegment } from "@/lib/training-plans/store";
import {
  actualRunStats,
  effortSummary,
  formatEstimatedKm,
  type PlanDisplayMode,
} from "@/lib/training-plans/display";

import {
  formatSegmentDuration,
  groupSegments,
  terrainLabel,
} from "@/lib/coach/session-format";

import CoachChatIcon from "../coach-chat-icon";
import { useCoachPanel } from "../coach-panel-context";
import ActualRunPanel from "../run/actual-run-panel";
import LogRunControl from "../run/log-run-form";
import RouteOptions from "../run/route-options";
import SyncNowButton from "../sync-now-button";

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

function fmtStartDate(date: string) {
  return new Intl.DateTimeFormat(undefined, {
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

function heroSub(w: WorkoutView, mode: PlanDisplayMode) {
  const parts: string[] = [];
  if (w.durationMin) parts.push(`${w.durationMin} min`);
  if (mode === "time_vert_first") {
    const effort = effortSummary(w.structure);
    if (effort) parts.push(effort);
    const estimate = formatEstimatedKm(w.distanceKm);
    if (estimate) parts.push(estimate);
  } else if (w.distanceKm) {
    parts.push(`~${w.distanceKm} km`);
  }
  if (w.hrZone) parts.push(`Zone ${w.hrZone}`);
  return parts.join(" · ") || w.description;
}

export default function TodayClient({ view }: { view: TodayView }) {
  const router = useRouter();
  const { openCoachPanel } = useCoachPanel();
  const [retrying, setRetrying] = useState(false);
  const focus = view.today ?? view.upcoming[0] ?? null;
  const rest = view.today ? view.upcoming : view.upcoming.slice(1);
  const timeFirst = view.displayMode === "time_vert_first";
  const building =
    view.planStatus === "queued" || view.planStatus === "generating";
  // Only a real generation failure shows the "we hit a snag" retry state.
  // push_failed means the plan IS built (just not on the watch yet), so it never
  // belongs here — the workout renders normally and the device nudge handles
  // connecting the watch.
  const failed = view.planStatus === "generation_failed";
  const futureStart =
    view.todayDate != null &&
    view.structuredStartDate != null &&
    view.structuredStartDate > view.todayDate
      ? `Structured training starts ${fmtStartDate(view.structuredStartDate)}. Until then, these are free days with no weekly target.`
      : null;

  // While generating, poll so the plan appears (or flips to a failed state)
  // without the user having to refresh manually.
  useEffect(() => {
    if (!building) return;
    const id = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(id);
  }, [building, router]);

  async function retryGeneration() {
    setRetrying(true);
    try {
      await fetch("/api/dashboard/training/plan/regenerate", { method: "POST" });
      router.refresh();
    } finally {
      setRetrying(false);
    }
  }

  if (!focus) {
    return (
      <div className="today-view" data-screenshot-target="today">
        <div className="empty">
          {building ? (
            <>
              <h2>Building your plan…</h2>
              <p>
                Your plan is generating. It will appear here shortly.
              </p>
            </>
          ) : failed ? (
            <>
              <h2>We hit a snag building your plan</h2>
              <p>
                Something went wrong while generating your plan. Your training
                details are saved — you can try again.
              </p>
              <button
                className="cta"
                disabled={retrying}
                onClick={() => void retryGeneration()}
                type="button"
              >
                {retrying ? "Retrying…" : "Try again"}
              </button>
            </>
          ) : (
            <>
              <h2>Your plan will appear here</h2>
              <p>
                Tap <strong>Build my plan</strong> at the top and answer a few
                questions — Ultropic will put together your personalised plan.
              </p>
              <Link className="cta" href="/dashboard">
                Or edit your training details
              </Link>
            </>
          )}
        </div>
      </div>
    );
  }

  const completed = focus.status === "completed" && focus.completed;
  const showFeedback = focus.status === "completed" && Boolean(focus.coachFeedback);
  const insight = showFeedback ? focus.coachFeedback : focus.coachRationale;
  const todayActual = view.todayRunDetail?.actual ?? null;
  // Editing is offered unless a real device run backs the completion (then it's
  // authoritative). No linked activity = adherence-only, so editing can add one.
  const canEditLog = !focus.completedActivityId || todayActual?.isManual === true;
  const logInitial = todayActual
    ? {
        distanceKm: todayActual.distanceKm,
        durationMin: todayActual.durationMin,
        elevationGainM: todayActual.elevationGainM,
        avgHr: todayActual.avgHr,
        rpe: todayActual.rpe,
        notes: todayActual.note,
      }
    : null;
  const actualStats = completed
    ? actualRunStats(view.displayMode, {
        distanceKm: todayActual?.distanceKm ?? focus.completed?.distanceKm,
        durationMin: todayActual?.durationMin ?? focus.completed?.durationMin,
        elevationGainM: todayActual?.elevationGainM,
        avgPace: todayActual?.avgPace ?? focus.completed?.pace,
        avgHr: todayActual?.avgHr ?? focus.completed?.avgHr,
        maxHr: todayActual?.maxHr,
        load: todayActual?.load,
        decoupling: todayActual?.decoupling,
        rpe: todayActual?.rpe,
      }).slice(0, timeFirst ? 5 : 4)
    : [];

  const segRow = (seg: WorkoutSegment, key: string) => (
    <div className="seg" key={key}>
      <span className="bar" />
      <div>
        <div className="snm">{seg.label}</div>
        <div className="sds">{seg.detail}</div>
      </div>
      <div className="sdu">{formatSegmentDuration(seg)}</div>
    </div>
  );

  return (
    <div className="today-view" data-screenshot-target="today">
      <header className="top">
        <div>
          <h1>{focus.isToday ? "Today" : "Up next"}</h1>
          <p className="meta">{longDate(focus.date)}</p>
          {view.macro?.weekNumber ? (
            <p className="phase">
              Week {view.macro.weekNumber} of {view.macro.totalWeeks}
              {view.macro.phase ? ` · ${view.macro.phase}` : ""}
            </p>
          ) : null}
        </div>
        <SyncNowButton />
      </header>

      {insight ? (
        <div className="coach">
          <span className="cav">U</span>
          <div>
            {showFeedback ? <span className="clabel">Post-run feedback</span> : null}
            <p>{insight}</p>
            <button
              className="coach-ask"
              type="button"
              onClick={() =>
                openCoachPanel({
                  workoutId: focus.id,
                  label: `${focus.weekday} · ${focus.typeLabel}`,
                })
              }
            >
              <CoachChatIcon size={15} />
              Ask about this run
            </button>
          </div>
        </div>
      ) : null}

      {futureStart ? <div className="week-envelope">{futureStart}</div> : null}

      <section className="hero">
        <div className="tag">
          {focus.isToday ? "Today" : focus.weekday} · {focus.typeLabel}
        </div>
        <h2>{heroTitle(focus)}</h2>
        <div className="sub">{heroSub(focus, view.displayMode)}</div>
        <div className="badges">
          {focus.heatNote ? (
            <span
              className={focus.heatLevel === "high" ? "b heat danger" : "b heat"}
            >
              🌡 {focus.heatNote}
            </span>
          ) : null}
          {focus.hrZone ? (
            <span className="b zone">Zone {focus.hrZone}</span>
          ) : null}
          {focus.targetElevationGainM ? (
            <span className="b vert">
              ⛰ {terrainLabel(focus.targetElevationGainM, focus.distanceKm) ?? "Hilly"} · ↑
              {focus.targetElevationGainM} m
            </span>
          ) : null}
          {focus.status === "completed" ? (
            <span className="b done">✓ Completed</span>
          ) : null}
          {focus.status === "missed" ? (
            <span className="b miss">Missed</span>
          ) : null}
        </div>
        <div className="actions">
          <LogRunControl
            workoutId={focus.id}
            status={focus.status}
            canEdit={canEditLog}
            initial={logInitial}
            displayMode={view.displayMode}
          />
        </div>
      </section>

      <div className="grid2">
        <div className="panel">
          <h3>Session</h3>
          <p className="desc">{focus.description}</p>
          {focus.structure.length > 0 ? (
            <div className="segs">
              {groupSegments(focus.structure).map((g, gi) =>
                g.reps === 1 ? (
                  segRow(g.segments[0], `${gi}`)
                ) : (
                  <div className="seg-rep" key={gi}>
                    <div className="seg-rep-h">
                      <span className="rep-x">{g.reps}×</span> repeat
                    </div>
                    {g.segments.map((seg, si) => segRow(seg, `${gi}-${si}`))}
                  </div>
                ),
              )}
            </div>
          ) : null}
          {view.todayRoutes.length > 0 && view.todayWorkoutId ? (
            <div className="route">
              <div className="rn">Suggested routes</div>
              <RouteOptions
                workoutId={view.todayWorkoutId}
                initial={view.todayRoutes}
                basePostal={view.homePostal}
                displayMode={view.displayMode}
                compact
              />
            </div>
          ) : null}
        </div>

        <div className="panel">
          <h3>{completed ? "Planned vs actual" : "Targets"}</h3>
          <div className="cards">
            {timeFirst ? (
              <div className="pc">
                <div className="k">Duration</div>
                <div className="v">
                  {focus.durationMin ? `${focus.durationMin} min` : "—"}
                </div>
              </div>
            ) : null}
            {timeFirst ? (
              <div className="pc">
                <div className="k">Effort</div>
                <div className="v">{effortSummary(focus.structure) ?? "—"}</div>
              </div>
            ) : null}
            {!timeFirst ? (
              <div className="pc">
                <div className="k">Pace</div>
                <div className="v">{focus.paceRange ?? "—"}</div>
              </div>
            ) : null}
            <div className="pc">
              <div className="k">HR zone</div>
              <div className="v">{focus.hrZone ? `Z${focus.hrZone}` : "—"}</div>
            </div>
            {focus.targetElevationGainM ? (
              <div className="pc">
                <div className="k">Climb</div>
                <div className="v">↑{focus.targetElevationGainM} m</div>
              </div>
            ) : null}
            <div className="pc">
              <div className="k">
                {timeFirst ? "Estimated distance" : "Distance"}
              </div>
              <div className="v">
                {timeFirst
                  ? (formatEstimatedKm(focus.distanceKm) ?? "—")
                  : focus.distanceKm
                    ? `${focus.distanceKm} km`
                    : "—"}
              </div>
            </div>
            {!timeFirst ? (
              <div className="pc">
                <div className="k">Duration</div>
                <div className="v">
                  {focus.durationMin ? `${focus.durationMin} min` : "—"}
                </div>
              </div>
            ) : null}
          </div>
          {completed ? (
            <div className="actual">
              <div className="al">
                Actual
                {todayActual && todayActual.parts > 1
                  ? ` · ${todayActual.parts} parts`
                  : ""}
              </div>
              <div className="arow">
                {actualStats.map((stat) => (
                  <span key={stat.key}>
                    {stat.key}: {stat.value}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {todayActual && todayActual.laps.length > 0 ? (
        <section className="run-inline">
          <ActualRunPanel
            actual={todayActual}
            heading="Your run, segment by segment"
            showStats={false}
            displayMode={view.displayMode}
          />
          <Link className="run-more" href={`/workout/${focus.id}`}>
            View full run details →
          </Link>
        </section>
      ) : null}

      {rest.length > 0 ? (
        <section className="rest">
          <h3>Rest of the plan</h3>
          <div className="strip">
            {rest.map((d) => (
              <Link
                className={`chip i-${d.intensity}`}
                key={d.id}
                href={`/workout/${d.id}`}
              >
                <div className="cd">{shortDate(d.date)}</div>
                <div className="ct">{d.typeLabel}</div>
                <div className="cm">
                  {timeFirst
                    ? d.durationMin
                      ? `${d.durationMin} min`
                      : "—"
                    : d.distanceKm
                      ? `${d.distanceKm} km`
                      : "—"}
                </div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

    </div>
  );
}
