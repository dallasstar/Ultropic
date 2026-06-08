import { requireSession } from "@/lib/session";
import {
  getProgressView,
  type FitnessPoint,
} from "@/lib/progress/views";

function formLabel(form: number | null) {
  if (form === null) return "—";
  if (form > 5) return "Fresh";
  if (form >= -10) return "Neutral";
  if (form >= -20) return "Building";
  return "Fatigued";
}

function delta(value: number | null, suffix = "") {
  if (value === null) return "";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value}${suffix} vs 4 wks ago`;
}

function fmtDate(date: string | undefined) {
  if (!date) return "";
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function seriesPath(
  points: FitnessPoint[],
  pick: (p: FitnessPoint) => number | null,
  min: number,
  max: number,
) {
  const n = points.length;
  if (n < 2) return "";
  const span = max - min || 1;
  let d = "";
  let started = false;
  points.forEach((p, i) => {
    const v = pick(p);
    if (v === null) return;
    const x = (i / (n - 1)) * 100;
    const y = 38 - ((v - min) / span) * 36;
    d += `${started ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)} `;
    started = true;
  });
  return d.trim();
}

export default async function ProgressPage() {
  const session = await requireSession();
  const v = await getProgressView(session.user.id);

  const fitnessValues = v.fitness.flatMap((p) =>
    [p.ctl, p.atl].filter((n): n is number => n !== null),
  );
  const min = fitnessValues.length ? Math.min(...fitnessValues) : 0;
  const max = fitnessValues.length ? Math.max(...fitnessValues) : 1;
  const ctlPath = seriesPath(v.fitness, (p) => p.ctl, min, max);
  const atlPath = seriesPath(v.fitness, (p) => p.atl, min, max);

  const maxKm = Math.max(1, ...v.weekly.map((w) => w.km));
  const firstDate = v.fitness[0]?.date;
  const lastDate = v.fitness[v.fitness.length - 1]?.date;

  return (
    <div className="progress-view">
      <header className="top">
        <h1>Progress</h1>
        <p className="meta">Your fitness, freshness, and training load over time.</p>
      </header>

      <div className="stats">
        <div className="stat">
          <div className="k">Fitness (CTL)</div>
          <div className="val">{v.currentCtl !== null ? Math.round(v.currentCtl) : "—"}</div>
          <div className="s">{delta(v.ctlChange4w)}</div>
        </div>
        <div className="stat">
          <div className="k">Form</div>
          <div className="val">
            {v.currentForm !== null ? Math.round(v.currentForm) : "—"}
          </div>
          <div className="s">{formLabel(v.currentForm)}</div>
        </div>
        <div className="stat">
          <div className="k">Resting HR</div>
          <div className="val">{v.restingHr ?? "—"}</div>
          <div className="s">{delta(v.restingHrChange4w, " bpm")}</div>
        </div>
        {v.hasDecoupling ? (
          <div className="stat">
            <div className="k">Decoupling</div>
            <div className="val">
              {v.decoupling4w !== null ? `${v.decoupling4w}%` : "—"}
            </div>
            <div className="s">
              {delta(v.decouplingChange4w, "%") || "aerobic durability"}
            </div>
          </div>
        ) : null}
        <div className="stat">
          <div className="k">Time to race</div>
          <div className="val">
            {v.weeksToRace !== null ? `${v.weeksToRace} wk` : "—"}
          </div>
          <div className="s">{v.raceLabel ?? "set a race"}</div>
        </div>
      </div>

      <section className="card">
        <div className="cardhead">
          <h2>Fitness &amp; fatigue</h2>
          <div className="legend">
            <span className="lg ctl">Fitness</span>
            <span className="lg atl">Fatigue</span>
          </div>
        </div>
        {v.hasFitness ? (
          <div className="chartblock">
            <div className="axis-label">Training load — CTL / ATL (TSS/day)</div>
            <div className="chartarea">
              <div className="yticks">
                <span>{Math.round(max)}</span>
                <span>{Math.round(min)}</span>
              </div>
              <svg
                className="chart"
                viewBox="0 0 100 40"
                preserveAspectRatio="none"
              >
                <path
                  className="cline atl"
                  d={atlPath}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  className="cline ctl"
                  d={ctlPath}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
            <div className="xaxis">
              <span>{fmtDate(firstDate)}</span>
              <span className="xtitle">Date · last 90 days</span>
              <span>{fmtDate(lastDate)}</span>
            </div>
          </div>
        ) : (
          <p className="empty">
            Sync your Intervals.icu history (Settings → Sync now) to see your
            fitness trend.
          </p>
        )}
      </section>

      <section className="card">
        <div className="cardhead">
          <h2>Weekly volume</h2>
          <span className="muted">last 11 weeks</span>
        </div>
        {v.hasVolume ? (
          <div className="chartblock">
            <div className="axis-label">Distance — km per week</div>
            <div className="chartarea">
              <div className="yticks">
                <span>{Math.round(maxKm)}</span>
                <span>0</span>
              </div>
              <div className="bars">
                {v.weekly.map((w) => (
                  <div className="barcol" key={w.weekStart} title={`${w.km} km`}>
                    <div className="barwrap">
                      <div
                        className="bar"
                        style={{ height: `${Math.round((w.km / maxKm) * 100)}%` }}
                      />
                    </div>
                    <div className="barval">{w.km > 0 ? Math.round(w.km) : ""}</div>
                    <div className="barlbl">{w.label}</div>
                  </div>
                ))}
              </div>
            </div>
            <div className="xaxis">
              <span className="xtitle">Week starting (km labels per bar)</span>
            </div>
          </div>
        ) : (
          <p className="empty">No runs synced in the last 11 weeks yet.</p>
        )}
      </section>
    </div>
  );
}
