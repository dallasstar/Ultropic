import type { TrainingConfiguration } from "@/lib/dashboard/user-settings";
import { resolveGoalElevationGainForTraining } from "@/lib/training-plans/elevation";
import type { PlanWeek } from "@/lib/training-plans/macro-store";
import type { WorkoutSegment } from "@/lib/training-plans/store";
import { methodologyFromTraining } from "@/lib/training-plans/methodology";

export type PlanDisplayMode = "distance_first" | "time_vert_first";

export function displayModeFor(
  training: TrainingConfiguration | null,
  plan?: {
    methodologyKey?: string | null;
    methodologyBookKey?: string | null;
    bookScheduleKey?: string | null;
  } | null,
): PlanDisplayMode {
  const stored = [
    plan?.methodologyKey,
    plan?.methodologyBookKey,
    plan?.bookScheduleKey,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (stored.includes("koop") || stored.includes("terrain")) {
    return "time_vert_first";
  }
  if (!training) return "distance_first";
  const methodology = methodologyFromTraining(training);
  return methodology.surfaceMode !== "road" || methodology.bookKey === "koop"
    ? "time_vert_first"
    : "distance_first";
}

export function formatDurationShort(minutes: number | null | undefined): string | null {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return null;
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} min`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function formatEstimatedKm(km: number | null | undefined): string | null {
  if (km == null || !Number.isFinite(km) || km <= 0) return null;
  return `≈${Math.round(km)} km`;
}

function formatKm(km: number | null | undefined): string | null {
  if (km == null || !Number.isFinite(km) || km <= 0) return null;
  return `${Math.round(km)} km`;
}

function formatClimb(meters: number | null | undefined): string | null {
  if (meters == null || !Number.isFinite(meters) || meters <= 0) return null;
  return `↑${Math.round(meters).toLocaleString()} m`;
}

export function effortSummary(
  structure: Pick<WorkoutSegment, "label" | "detail" | "effort" | "rpe">[],
): string | null {
  const candidates = structure.filter(
    (s) => s.effort?.trim() || s.rpe?.trim(),
  );
  const chosen =
    candidates.find(
      (s) => !/\b(warm|cool|recover|recovery|jog)\b/i.test(`${s.label} ${s.detail}`),
    ) ?? candidates[0];
  if (!chosen) return null;
  const effort = chosen.effort?.trim();
  const rpe = chosen.rpe?.trim();
  if (effort && rpe) return effort.toLowerCase().includes("rpe") ? effort : `${effort} · RPE ${rpe}`;
  if (effort) return effort;
  return rpe ? `RPE ${rpe}` : null;
}

export type DisplayStat = {
  key: string;
  value: string;
  muted?: boolean;
};

export function plannedWorkoutStats(
  mode: PlanDisplayMode,
  values: {
    durationMin?: number | null;
    effort?: string | null;
    targetElevationGainM?: number | null;
    hrZone?: number | null;
    distanceKm?: number | null;
    pace?: string | null;
  },
): DisplayStat[] {
  const stats =
    mode === "time_vert_first"
      ? [
          { key: "Duration", value: formatDurationShort(values.durationMin) },
          { key: "Effort", value: values.effort },
          { key: "Climb", value: formatClimb(values.targetElevationGainM) },
          {
            key: "HR zone",
            value: values.hrZone != null ? `Z${values.hrZone}` : null,
          },
          {
            key: "Estimated distance",
            value: formatEstimatedKm(values.distanceKm),
            muted: true,
          },
          { key: "Pace reference", value: values.pace, muted: true },
        ]
      : [
          { key: "Distance", value: formatKm(values.distanceKm) },
          { key: "Pace", value: values.pace },
          {
            key: "HR zone",
            value: values.hrZone != null ? `Z${values.hrZone}` : null,
          },
          { key: "Duration", value: formatDurationShort(values.durationMin) },
          { key: "Climb", value: formatClimb(values.targetElevationGainM) },
        ];
  return stats.filter((s): s is DisplayStat => Boolean(s.value));
}

export function actualRunStats(
  mode: PlanDisplayMode,
  values: {
    distanceKm?: number | null;
    durationMin?: number | null;
    elevationGainM?: number | null;
    avgPace?: string | null;
    avgHr?: number | null;
    maxHr?: number | null;
    load?: number | null;
    decoupling?: number | null;
    rpe?: number | null;
    hardZoneText?: string | null;
  },
): DisplayStat[] {
  const distance =
    values.distanceKm != null && values.distanceKm > 0
      ? `${values.distanceKm.toFixed(2)} km`
      : null;
  const time = formatDurationShort(values.durationMin);
  const climb = formatClimb(values.elevationGainM);
  const rpe = values.rpe != null ? `${values.rpe}/10` : null;
  const avgHr = values.avgHr != null ? `${values.avgHr} bpm` : null;
  const maxHr = values.maxHr != null ? `${values.maxHr} bpm` : null;
  const load = values.load != null ? String(values.load) : null;
  const decoupling =
    values.decoupling != null ? `${values.decoupling.toFixed(1)}%` : null;
  const stats =
    mode === "time_vert_first"
      ? [
          { key: "Time", value: time },
          { key: "Climb", value: climb },
          { key: "Effort (RPE)", value: rpe },
          { key: "Avg HR", value: avgHr },
          { key: "Max HR", value: maxHr },
          { key: "Distance", value: distance, muted: true },
          { key: "Avg pace", value: values.avgPace, muted: true },
          { key: "Hard HR zones", value: values.hardZoneText },
          { key: "Load", value: load },
          { key: "Decoupling", value: decoupling },
        ]
      : [
          { key: "Distance", value: distance },
          { key: "Avg pace", value: values.avgPace },
          { key: "Avg HR", value: avgHr },
          { key: "Time", value: time },
          { key: "Elevation", value: climb },
          { key: "Effort (RPE)", value: rpe },
          { key: "Max HR", value: maxHr },
          { key: "Hard HR zones", value: values.hardZoneText },
          { key: "Load", value: load },
          { key: "Decoupling", value: decoupling },
        ];
  return stats.filter((s): s is DisplayStat => Boolean(s.value));
}

function distanceLabel(km: number | null | undefined): string | null {
  if (km == null || !Number.isFinite(km) || km <= 0) return null;
  if (Math.abs(km - 21.1) < 0.25) return "Half marathon";
  if (Math.abs(km - 42.2) < 0.35) return "Marathon";
  if (Math.abs(km - 5) < 0.1) return "5K";
  if (Math.abs(km - 10) < 0.1) return "10K";
  if (Number.isInteger(km)) return `${km}K`;
  return `${km.toFixed(1)}K`;
}

function surfaceLabel(surface: TrainingConfiguration["targetSurface"]): string | null {
  if (surface === "technical_trail") return "technical trail";
  if (surface === "runnable_trail") return "runnable trail";
  if (surface === "pavement") return "road";
  return null;
}

export function trainingBasisItems(
  training: TrainingConfiguration | null,
  weeks: PlanWeek[],
  mode: PlanDisplayMode,
): string[] {
  if (!training) return [];
  const goalKm =
    training.raceDate && training.targetDistance != null
      ? training.targetDistanceUnit === "mi"
        ? training.targetDistance * 1.609344
        : training.targetDistance
      : training.priorityRaceDistanceKm;
  const surface = surfaceLabel(training.targetSurface);
  const goal = [surface?.includes("trail") ? "Trail" : null, distanceLabel(goalKm)]
    .filter(Boolean)
    .join(" ");
  const rawVolume = training.weeklyVolumeRawKm;
  const planningVolume = training.reportedWeeklyVolumeKm;
  const cappedVolume =
    rawVolume != null &&
    planningVolume != null &&
    rawVolume > planningVolume + 1;
  const base = cappedVolume
    ? `entered ${formatKm(rawVolume)} · planning cap ${formatKm(planningVolume)}`
    : planningVolume != null || training.reportedWeeklyDurationMin != null
      ? [
          training.weeklyVolumeSanityStatus &&
          training.weeklyVolumeSanityStatus !== "normal"
            ? "high base"
            : "base",
          formatKm(planningVolume),
          formatDurationShort(training.reportedWeeklyDurationMin),
        ]
          .filter(Boolean)
          .join(" ")
          .replace(" km ", " km / ")
      : null;
  const peakDuration = Math.max(
    0,
    ...weeks.map((w) => w.targetDurationMin ?? 0),
  );
  const peakKm = Math.max(0, ...weeks.map((w) => w.targetKm ?? 0));
  const peakClimb = Math.max(
    0,
    ...weeks.map((w) => w.targetElevationGainM ?? 0),
  );
  const peak =
    mode === "time_vert_first" && peakDuration > 0
      ? `peak ${formatDurationShort(peakDuration)}`
      : peakKm > 0
        ? `peak ${formatKm(peakKm)}`
        : null;
  const resolvedCourseClimb = resolveGoalElevationGainForTraining(training);
  const courseClimb =
    resolvedCourseClimb.valueM > 0
      ? resolvedCourseClimb.source === "surface_default"
        ? `Estimated from terrain: ${formatClimb(resolvedCourseClimb.valueM)}`
        : formatClimb(resolvedCourseClimb.valueM)
      : null;
  return [
    goal || null,
    surface && !goal.toLowerCase().includes(surface) ? surface : null,
    mode === "time_vert_first" ? "time-first" : "distance-first",
    training.preferredLongRunDay
      ? `long run ${training.preferredLongRunDay}`
      : null,
    courseClimb,
    base,
    peak,
    peakClimb > 0 ? formatClimb(peakClimb) : null,
  ].filter((item): item is string => Boolean(item));
}

export function weekEnvelopeLine(
  mode: PlanDisplayMode,
  macro: {
    targetKm: number | null;
    longRunKm: number | null;
    targetDurationMin: number | null;
    longRunDurationMin: number | null;
    targetElevationGainM: number | null;
  } | null,
): string | null {
  if (!macro) return null;
  const climb = formatClimb(macro.targetElevationGainM);
  if (mode === "time_vert_first") {
    const parts = [
      formatDurationShort(macro.targetDurationMin),
      climb,
      formatEstimatedKm(macro.targetKm),
    ].filter(Boolean);
    return parts.length > 0 ? `Planned: ${parts.join(" · ")}` : null;
  }
  const parts = [
    formatKm(macro.targetKm),
    macro.longRunKm != null ? `long ${formatKm(macro.longRunKm)}` : null,
    climb,
  ].filter(Boolean);
  return parts.length > 0 ? `Planned: ${parts.join(" · ")}` : null;
}
