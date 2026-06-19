import Link from "next/link";

import {
  getRacesByUserId,
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import {
  displayModeFor,
  formatDurationShort,
  formatEstimatedKm,
  trainingBasisItems,
} from "@/lib/training-plans/display";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { isVertGoal } from "@/lib/training-plans/methodology";
import { phaseVolumePurpose } from "@/lib/training-plans/phase-backbone";
import { getLatestTrainingPlanByUserId } from "@/lib/training-plans/store";
import { requireSession } from "@/lib/session";
import { todayInTimeZone } from "@/lib/time";

import PlanStrategySummary from "../plan-strategy-summary";
import TrainingBasisSummary from "../training-basis-summary";

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function fmt(date: string) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(parseUTC(date));
}

export default async function PlanPage() {
  const session = await requireSession();
  const [weeks, training, races, tz, plan] = await Promise.all([
    getPlanWeeks(session.user.id),
    getTrainingConfigurationByUserId(session.user.id),
    getRacesByUserId(session.user.id),
    getUserTimezone(session.user.id),
    getLatestTrainingPlanByUserId(session.user.id),
  ]);
  const today = todayInTimeZone(tz);
  const isRacePlan = Boolean(training?.raceDate);
  const showClimbingTargets = training ? isVertGoal(training) : false;
  const displayMode = displayModeFor(training);
  const timeFirst = displayMode === "time_vert_first";
  const basisItems = trainingBasisItems(training, weeks, displayMode);
  const phaseStrategyMode =
    typeof plan?.plan.phaseStrategyAudit?.mode === "string"
      ? plan.plan.phaseStrategyAudit.mode
      : null;
  const upcomingRaces = races
    .filter((r) => r.status === "planned" && r.raceDate >= today)
    .sort((a, b) => a.raceDate.localeCompare(b.raceDate));

  if (weeks.length === 0) {
    return (
      <div className="plan-view">
        <header className="top">
          <h1>Your plan</h1>
          <p className="meta">The full arc of your training to race day.</p>
        </header>
        <div className="empty">
          <h2>No periodized plan yet</h2>
          <p>
            Set your goals in Settings and build your plan — Ultropic will map
            out every week of your training here.
          </p>
        </div>
      </div>
    );
  }

  const total = weeks.length;

  return (
    <div className="plan-view">
      <header className="top">
        <h1>Your plan</h1>
        <p className="meta">
          {isRacePlan
            ? `${total} weeks to race day. `
            : "Your continuous training block. "}
          Ultropic keeps at least two full training weeks on your watch and
          adapts the rest as you go.
        </p>
        <TrainingBasisSummary items={basisItems} />
        <PlanStrategySummary summary={plan?.plan.phaseStrategySummary} />
      </header>

      {upcomingRaces.length > 0 ? (
        <div className="plan-races-wrap">
          <div className="plan-races">
            {upcomingRaces.map((r) => (
              <Link
                className={`plan-race-chip ${r.raceId === training?.anchorRaceId ? "anchor" : ""}`}
                href="/races"
                key={r.raceId}
              >
                <span className={`race-badge p-${r.priority}`}>{r.priority}</span>
                <span>{fmt(r.raceDate)}</span>
                {r.name ? <span className="prc-name">{r.name}</span> : null}
              </Link>
            ))}
          </div>
          <p className="plan-races-note">
            A-races anchor your plan; B races get light local easing and C races
            replace a quality session without changing the anchor.{" "}
            <Link href="/races">Manage races →</Link>
          </p>
        </div>
      ) : null}

      <ol className="weeks">
        {weeks.map((w) => {
          const end = addDays(w.startDate, 6);
          const isCurrent = today >= w.startDate && today <= end;
          const isPast = end < today;
          const isRace = isRacePlan && w.weekNumber === total;
          const volumePurpose = phaseVolumePurpose(w);
          const hideFoundationPhase =
            !isRacePlan &&
            phaseStrategyMode === "conservative_progression" &&
            w.trainingPhaseKey === "base_foundation";
          const phaseTitle = hideFoundationPhase ? null : w.trainingPhaseTitle;
          const publicVolumePurpose = hideFoundationPhase ? null : volumePurpose;
          return (
            <li
              className={`week ${isCurrent ? "current" : ""} ${isPast ? "past" : ""}`}
              key={w.weekNumber}
            >
              <div className="wk-left">
                <div className="wk-no">Week {w.weekNumber}</div>
                <div className="wk-dates">
                  {fmt(w.startDate)}–{fmt(end)}
                </div>
                {isCurrent ? <span className="wk-badge cur">This week</span> : null}
                {isRace ? <span className="wk-badge race">Race week</span> : null}
              </div>
              <div className="wk-body">
                <div className="wk-top">
                  {phaseTitle ? (
                    <span className={`phase-pill ${w.phase || "build"}`}>
                      {phaseTitle}
                    </span>
                  ) : w.phase ? (
                    <span className={`phase-pill ${w.phase}`}>{w.phase}</span>
                  ) : null}
                  <span className="wk-metrics">
                    {timeFirst
                      ? (formatDurationShort(w.targetDurationMin) ?? "—")
                      : w.targetKm != null
                        ? `${Math.round(w.targetKm)} km`
                        : "—"}
                    {timeFirst
                      ? w.longRunDurationMin != null
                        ? ` · long ${formatDurationShort(w.longRunDurationMin)}`
                        : ""
                      : w.longRunKm != null
                        ? ` · long ${Math.round(w.longRunKm)} km`
                        : ""}
                    {showClimbingTargets &&
                    w.targetElevationGainM != null &&
                    w.targetElevationGainM > 0
                      ? ` · ↑${w.targetElevationGainM.toLocaleString()} m`
                      : ""}
                    {timeFirst && formatEstimatedKm(w.targetKm) ? (
                      <span className="wk-estimate">
                        {" "}
                        · {formatEstimatedKm(w.targetKm)}
                      </span>
                    ) : null}
                  </span>
                </div>
                {phaseTitle && w.trainingPhaseWeek && w.trainingPhaseWeeks ? (
                  <div className="wk-phase-meta">
                    Week {w.trainingPhaseWeek} of {w.trainingPhaseWeeks} in{" "}
                    {phaseTitle.toLowerCase()}
                  </div>
                ) : null}
                {w.focus ? <div className="wk-focus">{w.focus}</div> : null}
                {publicVolumePurpose ? (
                  <div className="wk-phase-purpose">{publicVolumePurpose}</div>
                ) : null}
                {w.coachNote ? <div className="wk-note">{w.coachNote}</div> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
