import { getTrainingConfigurationByUserId } from "@/lib/dashboard/user-settings";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { requireSession } from "@/lib/session";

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
  const [weeks, training] = await Promise.all([
    getPlanWeeks(session.user.id),
    getTrainingConfigurationByUserId(session.user.id),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const isRacePlan = Boolean(training?.raceDate);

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
          Ultropic publishes the next two weeks to Intervals.icu and adapts the
          rest as you go.
        </p>
      </header>

      <ol className="weeks">
        {weeks.map((w) => {
          const end = addDays(w.startDate, 6);
          const isCurrent = today >= w.startDate && today <= end;
          const isPast = end < today;
          const isRace = isRacePlan && w.weekNumber === total;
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
                  {w.phase ? <span className={`phase-pill ${w.phase}`}>{w.phase}</span> : null}
                  <span className="wk-metrics">
                    {w.targetKm != null ? `${Math.round(w.targetKm)} km` : "—"}
                    {w.longRunKm != null
                      ? ` · long ${Math.round(w.longRunKm)} km`
                      : ""}
                    {w.targetElevationGainM != null && w.targetElevationGainM > 0
                      ? ` · ↑${w.targetElevationGainM.toLocaleString()} m`
                      : ""}
                  </span>
                </div>
                {w.focus ? <div className="wk-focus">{w.focus}</div> : null}
                {w.coachNote ? <div className="wk-note">{w.coachNote}</div> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
