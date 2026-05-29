"use client";

import Link from "next/link";

import type { WeekView } from "@/lib/training-plans/views";

export default function WeekClient({ view }: { view: WeekView }) {
  const { weekOffset } = view;

  return (
    <div className="wrap">
      <header className="top">
        <div>
          <h1>This week</h1>
          <p className="meta">{view.rangeLabel}</p>
        </div>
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
          return (
            <div
              className={`day ${slot.isToday ? "today" : ""} ${
                w ? "" : "empty"
              } ${w?.status === "missed" ? "missed" : ""}`}
              key={slot.date}
            >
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
                  {w.distanceKm ? (
                    <div className="wd">{w.distanceKm} km</div>
                  ) : null}
                  {w.paceRange ? <div className="pc">{w.paceRange}</div> : null}
                  {w.heatNote && !slot.isPast ? (
                    <div className="heat">🌡 before 8am</div>
                  ) : null}
                  <span className={`load ${intensity}`} />
                </>
              ) : (
                <div className="rest">Rest</div>
              )}
            </div>
          );
        })}
      </div>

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

      <style jsx>{`
        .wrap {
          padding: 24px 28px 48px;
          max-width: 1120px;
        }
        .top {
          align-items: flex-start;
          display: flex;
          justify-content: space-between;
        }
        .top h1 {
          font-size: 24px;
          font-weight: 500;
        }
        .meta {
          color: var(--u-t3);
          font-size: 13px;
          margin-top: 2px;
        }
        .weeknav {
          display: flex;
          gap: 6px;
        }
        .wbtn {
          background: #fff;
          border: 1px solid var(--u-border);
          border-radius: 8px;
          color: var(--u-t2);
          font-size: 13px;
          padding: 7px 11px;
          text-decoration: none;
        }
        .coach {
          align-items: center;
          border-radius: 12px;
          display: flex;
          gap: 12px;
          margin: 16px 0 18px;
          padding: 13px 15px;
        }
        .coach.teal {
          background: var(--u-teal-bg);
          border: 1px solid var(--u-teal-border);
        }
        .coach.amber {
          background: var(--u-amber-bg);
          border: 1px solid rgba(186, 117, 23, 0.3);
        }
        .cav {
          align-items: center;
          background: var(--u-navy);
          border-radius: 50%;
          color: #fff;
          display: inline-flex;
          font-size: 13px;
          height: 30px;
          justify-content: center;
          min-width: 30px;
        }
        .coach p {
          font-size: 13.5px;
        }
        .coach.amber p {
          color: #5a3c0c;
        }
        .grid {
          display: grid;
          gap: 8px;
          grid-template-columns: repeat(7, 1fr);
        }
        .day {
          background: #fff;
          border: 1px solid var(--u-border);
          border-radius: 11px;
          min-height: 124px;
          padding: 10px 9px 12px;
          position: relative;
        }
        .day.today {
          border: 1.5px solid var(--u-navy);
        }
        .day.empty {
          background: var(--u-surface);
          border-style: dashed;
        }
        .day.missed {
          background: var(--u-red-bg);
        }
        .dh {
          align-items: center;
          display: flex;
          justify-content: space-between;
        }
        .dn {
          color: var(--u-t3);
          font-size: 12px;
          font-weight: 500;
        }
        .tb {
          background: var(--u-navy);
          border-radius: 5px;
          color: #fff;
          font-size: 9.5px;
          padding: 2px 5px;
        }
        .tk {
          color: var(--u-green);
          font-size: 13px;
        }
        .pill {
          border-radius: 6px;
          display: inline-block;
          font-size: 10.5px;
          font-weight: 500;
          margin: 9px 0 7px;
          padding: 3px 7px;
        }
        .pill.easy {
          background: var(--u-teal-bg);
          color: var(--u-teal);
        }
        .pill.tempo {
          background: var(--u-amber-bg);
          color: var(--u-amber-text);
        }
        .pill.long {
          background: var(--u-navy-light);
          color: var(--u-navy);
        }
        .pill.rest,
        .pill.other {
          background: var(--u-surface);
          color: var(--u-t2);
        }
        .wn {
          font-size: 12.5px;
          font-weight: 500;
          line-height: 1.3;
        }
        .wd {
          color: var(--u-t2);
          font-size: 12px;
          margin-top: 2px;
        }
        .pc {
          color: var(--u-t3);
          font-size: 11.5px;
        }
        .heat {
          color: var(--u-red);
          font-size: 11px;
          margin-top: 6px;
        }
        .rest {
          color: var(--u-t3);
          font-size: 12.5px;
          margin-top: 10px;
        }
        .load {
          border-radius: 0 0 11px 11px;
          bottom: 0;
          height: 3px;
          left: 0;
          position: absolute;
          right: 0;
        }
        .load.easy {
          background: var(--u-teal);
        }
        .load.tempo {
          background: var(--u-amber);
        }
        .load.long {
          background: var(--u-navy);
        }
        .load.rest,
        .load.other {
          background: transparent;
        }
        .stats {
          display: grid;
          gap: 10px;
          grid-template-columns: repeat(4, 1fr);
          margin-top: 16px;
        }
        .stat {
          background: #fff;
          border: 1px solid var(--u-border);
          border-radius: 11px;
          padding: 12px;
        }
        .stat .k {
          color: var(--u-t3);
          font-size: 11px;
          letter-spacing: 0.05em;
          text-transform: uppercase;
        }
        .stat .v {
          font-size: 19px;
          font-weight: 500;
          margin: 3px 0 2px;
        }
        .stat .s {
          color: var(--u-t2);
          font-size: 11.5px;
        }
        @media (max-width: 760px) {
          .grid {
            grid-template-columns: repeat(2, 1fr);
          }
          .stats {
            grid-template-columns: repeat(2, 1fr);
          }
        }
      `}</style>
    </div>
  );
}
