import type { TrainingConfiguration } from "@/lib/dashboard/user-settings";
import { effectiveDistanceKm, raceAmbition, type VolumeBackbone } from "@/lib/training-plans/book-backbone";
import type { Methodology } from "@/lib/training-plans/methodology";
import { capLongRunDurationMin } from "@/lib/training-plans/load-limits";
import type { PlanWeekInput } from "@/lib/training-plans/macro-store";
import { effectiveRunDayCount } from "@/lib/training-plans/rest-day-policy";
import type { TrainingReadinessAssessment } from "@/lib/training-plans/readiness";

export const PHASE_STRATEGY_VERSION = "phase-backbone-v3-readiness";

export type TrainingPhaseKey =
  | "base_foundation"
  | "performance_base"
  | "stress_transition"
  | "speed_economy"
  | "tempo_durability"
  | "steady_endurance"
  | "race_specific"
  | "terrain_specific"
  | "sharpening"
  | "marathon_specific"
  | "recovery"
  | "taper";

export type PhaseStrategyMode =
  | "conservative_progression"
  | "rolling_performance"
  | "performance_periodized"
  | "long_horizon_performance";

export type PhaseStrategyAudit = {
  version: string;
  mode: PhaseStrategyMode;
  reason: string;
  ambition: string;
  availableDays: number;
  totalWeeks: number;
  currentWeeklyKm: number | null;
  methodologyKey: string;
  bookScheduleKey: string | null;
  phaseKeys: TrainingPhaseKey[];
  raceBuildWeeks?: number | null;
  rollingPrepWeeks?: number | null;
  handoffWeek?: number | null;
  taperWeeks?: number | null;
  raceBuildSource?: string | null;
  rollingPhaseKeys?: TrainingPhaseKey[];
  racePhaseKeys?: TrainingPhaseKey[];
  readiness?: TrainingReadinessAssessment | null;
};

export type PhaseStrategy = {
  version: string;
  mode: PhaseStrategyMode;
  summary: string;
  audit: PhaseStrategyAudit;
};

type PhaseTemplate = {
  key: TrainingPhaseKey;
  title: string;
  goal: string;
  volumeStance: string;
  volumeMultiplier: number;
  longRunMultiplier: number;
  elevationMultiplier: number;
};

type AppliedPhase = PhaseTemplate & {
  trainingPhaseWeek: number;
  trainingPhaseWeeks: number;
};

const PHASES: Record<TrainingPhaseKey, PhaseTemplate> = {
  base_foundation: {
    key: "base_foundation",
    title: "Foundation",
    goal: "Build consistent aerobic running before adding sharper race-specific stress.",
    volumeStance: "steady base volume",
    volumeMultiplier: 1,
    longRunMultiplier: 1,
    elevationMultiplier: 0.9,
  },
  performance_base: {
    key: "performance_base",
    title: "Performance base",
    goal: "Build the aerobic base and controlled speed needed before harder PB-focused blocks.",
    volumeStance: "performance base without aggressive loading",
    volumeMultiplier: 1,
    longRunMultiplier: 1,
    elevationMultiplier: 0.9,
  },
  stress_transition: {
    key: "stress_transition",
    title: "Structured stress transition",
    goal: "Prepare the legs for purposeful harder running before full quality sessions begin.",
    volumeStance: "easy running while harder work ramps in carefully",
    volumeMultiplier: 0.98,
    longRunMultiplier: 0.9,
    elevationMultiplier: 0.75,
  },
  speed_economy: {
    key: "speed_economy",
    title: "Speed and economy",
    goal: "Improve leg speed, running economy, and high-end control without chasing extra volume.",
    volumeStance: "sharper work while volume holds steadier",
    volumeMultiplier: 0.94,
    longRunMultiplier: 0.92,
    elevationMultiplier: 0.8,
  },
  tempo_durability: {
    key: "tempo_durability",
    title: "Tempo durability",
    goal: "Extend controlled threshold effort while keeping the weekly build measured.",
    volumeStance: "moderate volume with controlled progression",
    volumeMultiplier: 0.98,
    longRunMultiplier: 0.96,
    elevationMultiplier: 0.9,
  },
  steady_endurance: {
    key: "steady_endurance",
    title: "Endurance",
    goal: "Grow aerobic durability and long-run resilience mostly through easy time-on-feet.",
    volumeStance: "endurance volume builds inside the safe envelope",
    volumeMultiplier: 1,
    longRunMultiplier: 1,
    elevationMultiplier: 1,
  },
  race_specific: {
    key: "race_specific",
    title: "Race-specific",
    goal: "Rehearse the terrain, effort, vertical, fueling, and duration demands of race day.",
    volumeStance: "peak time-on-feet and specificity",
    volumeMultiplier: 1,
    longRunMultiplier: 1,
    elevationMultiplier: 1,
  },
  terrain_specific: {
    key: "terrain_specific",
    title: "Terrain specificity",
    goal: "Build confidence on goal-like terrain, climbing, descending, and sustained trail effort.",
    volumeStance: "terrain-specific endurance inside the safe envelope",
    volumeMultiplier: 1,
    longRunMultiplier: 1,
    elevationMultiplier: 1,
  },
  sharpening: {
    key: "sharpening",
    title: "Sharpening",
    goal: "Keep speed and threshold sharp without tapering for a specific race date.",
    volumeStance: "sharper sessions while weekly load stays controlled",
    volumeMultiplier: 0.96,
    longRunMultiplier: 0.94,
    elevationMultiplier: 0.9,
  },
  marathon_specific: {
    key: "marathon_specific",
    title: "Marathon-specific",
    goal: "Blend endurance with controlled marathon-effort work before tapering.",
    volumeStance: "peak endurance with specific quality",
    volumeMultiplier: 1,
    longRunMultiplier: 1,
    elevationMultiplier: 1,
  },
  recovery: {
    key: "recovery",
    title: "Recovery",
    goal: "Absorb the previous training before the next build.",
    volumeStance: "unload week",
    volumeMultiplier: 0.75,
    longRunMultiplier: 0.75,
    elevationMultiplier: 0.75,
  },
  taper: {
    key: "taper",
    title: "Taper",
    goal: "Reduce fatigue while keeping enough rhythm and sharpness for race day.",
    volumeStance: "volume drops while rhythm stays",
    volumeMultiplier: 1,
    longRunMultiplier: 1,
    elevationMultiplier: 1,
  },
};

function roundNullable(value: number | null | undefined, multiplier: number): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.round(value * multiplier));
}

function isRecoveryWeek(w: PlanWeekInput) {
  return w.phase === "recovery";
}

function isTaperWeek(w: PlanWeekInput) {
  return w.phase === "taper";
}

function phaseLabels(keys: TrainingPhaseKey[]) {
  return keys.map((key) => PHASES[key].title.toLowerCase());
}

function conciseSummary(
  mode: PhaseStrategyMode,
  keys: TrainingPhaseKey[],
  handoff?: {
    raceBuildWeeks: number | null;
    rollingPrepWeeks: number | null;
  },
) {
  const ordered = [...new Set(keys.filter((k) => k !== "recovery"))];
  if (mode === "long_horizon_performance") {
    const raceBuildWeeks = handoff?.raceBuildWeeks ?? null;
    const rollingPrepWeeks = handoff?.rollingPrepWeeks ?? null;
    const handoffText =
      raceBuildWeeks != null
        ? ` The final ${raceBuildWeeks} weeks follow the race build, including taper.`
        : "";
    const prepText =
      rollingPrepWeeks != null
        ? ` The first ${rollingPrepWeeks} weeks build fitness with rolling performance blocks.`
        : " Early weeks build fitness with rolling performance blocks.";
    const transitionText = ordered.includes("stress_transition")
      ? " The opening weeks prepare your legs for structured stress before full quality begins."
      : "";
    return `Long-horizon performance build.${transitionText}${prepText}${handoffText}`;
  }
  if (ordered.includes("stress_transition")) {
    const later = ordered.filter((k) => k !== "stress_transition");
    const laterText = later.length > 0 ? `, then ${phaseLabels(later).join(" -> ")}` : "";
    return `Transition build: prepare for structured stress${laterText}. Easy running comes first; full quality starts after the transition.`;
  }
  if (mode === "performance_periodized") {
    return `Performance build: ${phaseLabels(ordered).join(" -> ")}. Early weeks include faster workouts without piling on extra volume; later endurance weeks add more time-on-feet and race-specific practice.`;
  }
  if (mode === "rolling_performance") {
    return `Rolling performance build: ${phaseLabels(ordered).join(" -> ")}. This builds distance-specific fitness without a final taper; add a race or time-trial date when you want a specific peak.`;
  }
  if (ordered.length === 1 && ordered[0] === "base_foundation") {
    return "General training block. Build consistency, aerobic fitness, and controlled workouts without forcing a race peak.";
  }
  return `Progressive build: ${phaseLabels(ordered).join(" -> ")}. Weekly load builds gradually, with endurance weeks adding more time-on-feet and race-specific practice.`;
}

function availableDayCount(training: TrainingConfiguration) {
  return effectiveRunDayCount(training.availableDays);
}

function canUsePerformanceMode(params: {
  training: TrainingConfiguration;
  methodology: Methodology;
  volumeBackbone: VolumeBackbone | null | undefined;
  currentWeeklyKm: number | null;
  totalWeeks: number;
  availabilityStatus: "feasible" | "constrained" | "infeasible" | null | undefined;
}) {
  const { training, methodology, volumeBackbone, currentWeeklyKm, totalWeeks, availabilityStatus } = params;
  if (!training.raceDate) return { ok: false, reason: "no race anchor" };
  if (raceAmbition(training) !== "personal_best") return { ok: false, reason: "not a personal-best goal" };
  if (training.planMode === "flexible") return { ok: false, reason: "flexible mode" };
  if (availabilityStatus && availabilityStatus !== "feasible") {
    return { ok: false, reason: `availability ${availabilityStatus}` };
  }
  if (volumeBackbone?.baseBuildRequired) {
    return { ok: false, reason: "base-building required before aggressive periodization" };
  }
  if (currentWeeklyKm == null || currentWeeklyKm <= 0) {
    return { ok: false, reason: "current base unknown" };
  }
  const days = availableDayCount(training);
  if (methodology.bookKey === "koop") {
    if (totalWeeks < 14) return { ok: false, reason: "ultra runway too short" };
    if (days < 5) return { ok: false, reason: "ultra PB needs at least 5 run days" };
    return { ok: true, reason: "ultra PB has enough runway, base, and availability" };
  }
  if (methodology.surfaceMode === "trail-blend") {
    if (totalWeeks < 12) return { ok: false, reason: "trail runway too short" };
    if (days < 4) return { ok: false, reason: "trail PB needs at least 4 run days" };
    return { ok: true, reason: "trail PB has enough runway, base, and availability" };
  }
  const distanceKm = effectiveDistanceKm(training) ?? 0;
  const minDays = distanceKm >= 42 ? 5 : 4;
  if (totalWeeks < 10) return { ok: false, reason: "road runway too short" };
  if (days < minDays) return { ok: false, reason: `road PB needs at least ${minDays} run days` };
  return { ok: true, reason: "road PB has enough runway, base, and availability" };
}

function canUseRollingPerformanceMode(params: {
  training: TrainingConfiguration;
  methodology: Methodology;
  volumeBackbone: VolumeBackbone | null | undefined;
  currentWeeklyKm: number | null;
  totalWeeks: number;
  availabilityStatus: "feasible" | "constrained" | "infeasible" | null | undefined;
}) {
  const { training, methodology, volumeBackbone, currentWeeklyKm, totalWeeks, availabilityStatus } = params;
  if (training.raceDate) return { ok: false, reason: "race anchor uses race periodization" };
  if (raceAmbition(training) !== "personal_best") return { ok: false, reason: "not a personal-best goal" };
  if (training.planMode === "flexible") return { ok: false, reason: "flexible mode" };
  if (availabilityStatus && availabilityStatus !== "feasible") {
    return { ok: false, reason: `availability ${availabilityStatus}` };
  }
  if (volumeBackbone?.baseBuildRequired) {
    return { ok: false, reason: "base-building required before rolling performance" };
  }
  if (currentWeeklyKm == null || currentWeeklyKm <= 0) {
    return { ok: false, reason: "current base unknown" };
  }
  if (totalWeeks < 10) return { ok: false, reason: "rolling performance runway too short" };

  const days = availableDayCount(training);
  if (methodology.bookKey === "koop") {
    return days >= 5
      ? { ok: true, reason: "ultra PB rolling build has enough base and availability" }
      : { ok: false, reason: "ultra rolling PB needs at least 5 run days" };
  }
  if (methodology.surfaceMode === "trail-blend") {
    return days >= 4
      ? { ok: true, reason: "trail PB rolling build has enough base and availability" }
      : { ok: false, reason: "trail rolling PB needs at least 4 run days" };
  }

  const distanceKm = effectiveDistanceKm(training) ?? 0;
  const minDays = distanceKm >= 42 ? 5 : 4;
  return days >= minDays
    ? { ok: true, reason: "road PB rolling build has enough base and availability" }
    : { ok: false, reason: `road rolling PB needs at least ${minDays} run days` };
}

function performanceBlocks(training: TrainingConfiguration, methodology: Methodology, slots: number): TrainingPhaseKey[] {
  const distanceKm = effectiveDistanceKm(training) ?? 0;
  const trailOrUltra = methodology.bookKey === "koop" || methodology.surfaceMode !== "road";

  if (trailOrUltra) {
    if (slots >= 16) {
      const steady = Math.max(3, Math.floor((slots - 7) * 0.45));
      const race = Math.max(3, slots - 3 - 4 - steady);
      return [
        ...Array(3).fill("speed_economy"),
        ...Array(4).fill("tempo_durability"),
        ...Array(steady).fill("steady_endurance"),
        ...Array(race).fill("race_specific"),
      ] as TrainingPhaseKey[];
    }
    if (slots >= 12) {
      return [
        ...Array(2).fill("speed_economy"),
        ...Array(3).fill("tempo_durability"),
        ...Array(3).fill("steady_endurance"),
        ...Array(Math.max(1, slots - 8)).fill("race_specific"),
      ] as TrainingPhaseKey[];
    }
    return [
      ...Array(2).fill("speed_economy"),
      ...Array(3).fill("tempo_durability"),
      ...Array(Math.max(1, slots - 5)).fill("race_specific"),
    ] as TrainingPhaseKey[];
  }

  if (distanceKm >= 42) {
    const steady = Math.max(3, Math.floor(slots * 0.4));
    const tempo = Math.max(2, Math.floor(slots * 0.25));
    return [
      ...Array(steady).fill("steady_endurance"),
      ...Array(tempo).fill("tempo_durability"),
      ...Array(Math.max(1, slots - steady - tempo)).fill("marathon_specific"),
    ] as TrainingPhaseKey[];
  }

  if (distanceKm <= 12) {
    const speed = Math.max(3, Math.floor(slots * 0.4));
    const tempo = Math.max(2, Math.floor(slots * 0.3));
    return [
      ...Array(speed).fill("speed_economy"),
      ...Array(tempo).fill("tempo_durability"),
      ...Array(Math.max(1, slots - speed - tempo)).fill("race_specific"),
    ] as TrainingPhaseKey[];
  }

  const tempo = Math.max(3, Math.floor(slots * 0.45));
  const endurance = Math.max(2, Math.floor(slots * 0.25));
  return [
    ...Array(tempo).fill("tempo_durability"),
    ...Array(endurance).fill("steady_endurance"),
    ...Array(Math.max(1, slots - tempo - endurance)).fill("race_specific"),
  ] as TrainingPhaseKey[];
}

function rollingPerformanceBlocks(training: TrainingConfiguration, methodology: Methodology, slots: number): TrainingPhaseKey[] {
  const distanceKm = effectiveDistanceKm(training) ?? 0;
  const trailOrUltra = methodology.bookKey === "koop" || methodology.surfaceMode !== "road";

  if (trailOrUltra) {
    const speed = methodology.bookKey === "koop" ? 0 : Math.max(1, Math.floor(slots * 0.15));
    const tempo = Math.max(2, Math.floor(slots * 0.25));
    const terrain = Math.max(2, Math.floor(slots * 0.3));
    return [
      ...Array(speed).fill("speed_economy"),
      ...Array(tempo).fill("tempo_durability"),
      ...Array(Math.max(2, slots - speed - tempo - terrain)).fill("steady_endurance"),
      ...Array(terrain).fill("terrain_specific"),
    ] as TrainingPhaseKey[];
  }

  if (distanceKm <= 12) {
    const speed = Math.max(3, Math.floor(slots * 0.35));
    const tempo = Math.max(2, Math.floor(slots * 0.25));
    const endurance = Math.max(2, Math.floor(slots * 0.2));
    return [
      ...Array(speed).fill("speed_economy"),
      ...Array(tempo).fill("tempo_durability"),
      ...Array(endurance).fill("steady_endurance"),
      ...Array(Math.max(1, slots - speed - tempo - endurance)).fill("sharpening"),
    ] as TrainingPhaseKey[];
  }

  const tempo = Math.max(3, Math.floor(slots * 0.35));
  const endurance = Math.max(3, Math.floor(slots * 0.35));
  return [
    ...Array(tempo).fill("tempo_durability"),
    ...Array(endurance).fill("steady_endurance"),
    ...Array(Math.max(1, slots - tempo - endurance)).fill("sharpening"),
  ] as TrainingPhaseKey[];
}

function longHorizonRollingBlocks(
  training: TrainingConfiguration,
  methodology: Methodology,
  slots: number,
): TrainingPhaseKey[] {
  const distanceKm = effectiveDistanceKm(training) ?? 0;
  const trailOrUltra = methodology.bookKey === "koop" || methodology.surfaceMode !== "road";

  if (trailOrUltra) {
    const speed = slots >= 10 ? Math.max(1, Math.floor(slots * 0.1)) : 0;
    const tempo = Math.max(1, Math.floor(slots * 0.25));
    const endurance = Math.max(2, Math.floor(slots * 0.4));
    return [
      ...Array(Math.max(0, endurance)).fill("steady_endurance"),
      ...Array(Math.max(0, speed)).fill("speed_economy"),
      ...Array(Math.max(0, tempo)).fill("tempo_durability"),
      ...Array(Math.max(1, slots - endurance - speed - tempo)).fill("terrain_specific"),
    ] as TrainingPhaseKey[];
  }

  if (distanceKm <= 12) {
    const speed = Math.max(2, Math.floor(slots * 0.3));
    const tempo = Math.max(2, Math.floor(slots * 0.25));
    const endurance = Math.max(1, Math.floor(slots * 0.2));
    return [
      ...Array(speed).fill("speed_economy"),
      ...Array(tempo).fill("tempo_durability"),
      ...Array(endurance).fill("steady_endurance"),
      ...Array(Math.max(1, slots - speed - tempo - endurance)).fill("sharpening"),
    ] as TrainingPhaseKey[];
  }

  return rollingPerformanceBlocks(training, methodology, slots);
}

function applyReadinessTransition(
  keys: TrainingPhaseKey[],
  readiness?: TrainingReadinessAssessment | null,
): TrainingPhaseKey[] {
  const transitionWeeks = readiness?.transitionWeeks ?? 0;
  if (transitionWeeks <= 0) return keys;

  let remaining = transitionWeeks;
  return keys.map((key) => {
    if (remaining <= 0) return key;
    if (key === "recovery" || key === "taper") return key;
    remaining -= 1;
    return "stress_transition";
  });
}

function conservativeKey(training: TrainingConfiguration, methodology: Methodology, week: PlanWeekInput, idx: number, total: number): TrainingPhaseKey {
  if (isTaperWeek(week)) return "taper";
  if (isRecoveryWeek(week)) return "recovery";
  if (training.planMode === "flexible") return "base_foundation";
  if (!training.raceDate && raceAmbition(training) === "personal_best") {
    return "performance_base";
  }
  const late = idx >= Math.max(0, total - 6);
  if (training.raceDate && late) {
    if (methodology.bookKey === "pfitzingerAM") return "marathon_specific";
    if (methodology.surfaceMode !== "road" || methodology.bookKey === "koop") return "race_specific";
  }
  return methodology.bookKey === "koop" || methodology.surfaceMode !== "road"
    ? "steady_endurance"
    : "base_foundation";
}

function assignPhases(params: {
  weeks: PlanWeekInput[];
  training: TrainingConfiguration;
  methodology: Methodology;
  mode: PhaseStrategyMode;
  raceBuildWeeks?: number | null;
  readiness?: TrainingReadinessAssessment | null;
}): AppliedPhase[] {
  const { weeks, training, methodology, mode, raceBuildWeeks, readiness } = params;
  let keys: TrainingPhaseKey[] = [];
  if (mode === "long_horizon_performance" && raceBuildWeeks != null && raceBuildWeeks > 0) {
    const raceStartIndex = Math.max(0, weeks.length - raceBuildWeeks);
    const rollingWeeks = weeks.slice(0, raceStartIndex);
    const raceWeeks = weeks.slice(raceStartIndex);
    const rollingTrainable = rollingWeeks.filter((w) => !isRecoveryWeek(w) && !isTaperWeek(w)).length;
    const raceTrainable = raceWeeks.filter((w) => !isRecoveryWeek(w) && !isTaperWeek(w)).length;
    const rollingSeq = longHorizonRollingBlocks(training, methodology, rollingTrainable);
    const raceSeq = performanceBlocks(training, methodology, raceTrainable);
    let rollingCursor = 0;
    let raceCursor = 0;

    for (let i = 0; i < weeks.length; i += 1) {
      const week = weeks[i];
      if (isTaperWeek(week)) keys.push("taper");
      else if (isRecoveryWeek(week)) keys.push("recovery");
      else if (i < raceStartIndex) {
        keys.push(rollingSeq[Math.min(rollingCursor, rollingSeq.length - 1)] ?? "steady_endurance");
        rollingCursor += 1;
      } else {
        keys.push(raceSeq[Math.min(raceCursor, raceSeq.length - 1)] ?? "race_specific");
        raceCursor += 1;
      }
    }
  } else if (mode === "performance_periodized" || mode === "rolling_performance") {
    const trainable = weeks.filter((w) => !isRecoveryWeek(w) && !isTaperWeek(w)).length;
    const seq =
      mode === "rolling_performance"
        ? rollingPerformanceBlocks(training, methodology, trainable)
        : performanceBlocks(training, methodology, trainable);
    let cursor = 0;
    for (let i = 0; i < weeks.length; i += 1) {
      const week = weeks[i];
      if (isTaperWeek(week) && mode === "performance_periodized") keys.push("taper");
      else if (isRecoveryWeek(week)) keys.push("recovery");
      else {
        keys.push(seq[Math.min(cursor, seq.length - 1)] ?? "steady_endurance");
        cursor += 1;
      }
    }
  } else {
    for (let i = 0; i < weeks.length; i += 1) {
      keys.push(conservativeKey(training, methodology, weeks[i], i, weeks.length));
    }
  }

  keys = applyReadinessTransition(keys, readiness);

  const counts = new Map<TrainingPhaseKey, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const seen = new Map<TrainingPhaseKey, number>();
  return keys.map((key) => {
    const next = (seen.get(key) ?? 0) + 1;
    seen.set(key, next);
    return {
      ...PHASES[key],
      trainingPhaseWeek: next,
      trainingPhaseWeeks: counts.get(key) ?? 1,
    };
  });
}

function shapeWeeks(
  weeks: PlanWeekInput[],
  phases: AppliedPhase[],
  currentWeeklyKm: number | null,
): PlanWeekInput[] {
  let highWaterKm =
    currentWeeklyKm != null && currentWeeklyKm > 0 ? currentWeeklyKm : null;

  return weeks.map((w, idx) => {
    const p = phases[idx];
    const originalKm = w.targetKm;
    let targetKm =
      p.volumeMultiplier < 1 ? roundNullable(originalKm, p.volumeMultiplier) : originalKm;

    if (
      targetKm != null &&
      highWaterKm != null &&
      p.key !== "recovery" &&
      p.key !== "taper"
    ) {
      targetKm = Math.min(targetKm, Math.round(highWaterKm * 1.1));
    }
    if (idx === 0 && currentWeeklyKm != null && targetKm != null) {
      targetKm = Math.min(targetKm, Math.floor(currentWeeklyKm));
    }

    const ratio =
      originalKm != null && originalKm > 0 && targetKm != null
        ? Math.min(1, targetKm / originalKm)
        : p.volumeMultiplier;
    const longRatio = Math.min(ratio, p.longRunMultiplier);
    const elevationRatio = Math.min(ratio, p.elevationMultiplier);

    if (
      targetKm != null &&
      p.key !== "recovery" &&
      p.key !== "taper"
    ) {
      highWaterKm = Math.max(highWaterKm ?? targetKm, targetKm);
    }

    return {
      ...w,
      targetKm,
      longRunKm:
        p.key === "taper"
          ? w.longRunKm
          : roundNullable(w.longRunKm, longRatio),
      targetDurationMin:
        p.key === "taper"
          ? w.targetDurationMin
          : roundNullable(w.targetDurationMin ?? null, ratio),
      longRunDurationMin:
        p.key === "taper"
          ? capLongRunDurationMin(w.longRunDurationMin ?? null)
          : capLongRunDurationMin(roundNullable(w.longRunDurationMin ?? null, longRatio)),
      targetElevationGainM:
        p.key === "taper"
          ? w.targetElevationGainM
          : roundNullable(w.targetElevationGainM, elevationRatio),
      trainingPhaseKey: p.key,
      trainingPhaseTitle: p.title,
      trainingPhaseGoal: p.goal,
      trainingPhaseWeek: p.trainingPhaseWeek,
      trainingPhaseWeeks: p.trainingPhaseWeeks,
      focus: w.focus ?? p.title,
      coachNote: w.coachNote ?? p.goal,
    };
  });
}

export function applyPhaseStrategy(params: {
  weeks: PlanWeekInput[];
  training: TrainingConfiguration;
  methodology: Methodology;
  volumeBackbone?: VolumeBackbone | null;
  currentWeeklyKm: number | null;
  availabilityStatus?: "feasible" | "constrained" | "infeasible" | null;
  readiness?: TrainingReadinessAssessment | null;
}): { weeks: PlanWeekInput[]; strategy: PhaseStrategy } {
  const { weeks, training, methodology, volumeBackbone, currentWeeklyKm, availabilityStatus, readiness } = params;
  const raceDecision = canUsePerformanceMode({
    training,
    methodology,
    volumeBackbone,
    currentWeeklyKm,
    totalWeeks: weeks.length,
    availabilityStatus,
  });
  const rollingDecision = raceDecision.ok
    ? raceDecision
    : canUseRollingPerformanceMode({
        training,
        methodology,
        volumeBackbone,
        currentWeeklyKm,
        totalWeeks: weeks.length,
        availabilityStatus,
      });
  const raceBuildWeeks =
    raceDecision.ok && volumeBackbone?.durationWeeks != null && volumeBackbone.durationWeeks > 0
      ? Math.min(weeks.length, volumeBackbone.durationWeeks)
      : null;
  const rollingPrepWeeks =
    raceBuildWeeks != null && weeks.length > raceBuildWeeks
      ? weeks.length - raceBuildWeeks
      : null;
  const mode: PhaseStrategyMode = raceDecision.ok
    ? rollingPrepWeeks != null && rollingPrepWeeks > 0
      ? "long_horizon_performance"
      : "performance_periodized"
    : rollingDecision.ok
      ? "rolling_performance"
    : "conservative_progression";
  const reason =
    mode === "long_horizon_performance"
      ? `${raceDecision.reason}; race build starts after rolling prep`
      : raceDecision.ok
        ? raceDecision.reason
        : rollingDecision.reason;
  const phases = assignPhases({
    weeks,
    training,
    methodology,
    mode,
    raceBuildWeeks,
    readiness,
  });
  const shaped = shapeWeeks(weeks, phases, currentWeeklyKm);
  const phaseKeys = phases.map((p) => p.key);
  const raceStartIndex =
    mode === "long_horizon_performance" && raceBuildWeeks != null
      ? Math.max(0, weeks.length - raceBuildWeeks)
      : null;
  const rollingPhaseKeys =
    raceStartIndex != null
      ? [...new Set(phases.slice(0, raceStartIndex).map((p) => p.key))]
      : undefined;
  const racePhaseKeys =
    raceStartIndex != null
      ? [...new Set(phases.slice(raceStartIndex).map((p) => p.key))]
      : undefined;
  const strategy: PhaseStrategy = {
    version: PHASE_STRATEGY_VERSION,
    mode,
    summary: conciseSummary(mode, phaseKeys, {
      raceBuildWeeks,
      rollingPrepWeeks,
    }),
    audit: {
      version: PHASE_STRATEGY_VERSION,
      mode,
      reason,
      ambition: raceAmbition(training),
      availableDays: availableDayCount(training),
      totalWeeks: weeks.length,
      currentWeeklyKm,
      methodologyKey: volumeBackbone?.methodologyKey ?? methodology.bookKey,
      bookScheduleKey: volumeBackbone?.scheduleKey ?? null,
      phaseKeys: [...new Set(phaseKeys)],
      raceBuildWeeks,
      rollingPrepWeeks,
      handoffWeek:
        mode === "long_horizon_performance" && rollingPrepWeeks != null
          ? rollingPrepWeeks + 1
          : null,
      taperWeeks: volumeBackbone?.taperWeeks ?? methodology.taperWeeks ?? null,
      raceBuildSource:
        mode === "long_horizon_performance"
          ? volumeBackbone?.scheduleKey ?? methodology.bookKey
          : null,
      rollingPhaseKeys,
      racePhaseKeys,
      readiness: readiness ?? null,
    },
  };
  return { weeks: shaped, strategy };
}

export function phaseVolumePurpose(week: {
  trainingPhaseTitle?: string | null;
  trainingPhaseGoal?: string | null;
  trainingPhaseKey?: string | null;
}) {
  if (!week.trainingPhaseKey || !(week.trainingPhaseKey in PHASES)) {
    return null;
  }
  return PHASES[week.trainingPhaseKey as TrainingPhaseKey].volumeStance;
}

export function phaseAllowsMultipleQuality(params: {
  trainingPhaseKey?: string | null;
  strategyMode?: string | null;
  raceAmbition?: string | null;
  availableDays: number;
}) {
  if (
    params.strategyMode !== "performance_periodized" &&
    params.strategyMode !== "rolling_performance" &&
    params.strategyMode !== "long_horizon_performance"
  ) return false;
  if (params.raceAmbition !== "personal_best") return false;
  if (params.availableDays < 5) return false;
  return ["speed_economy", "tempo_durability", "race_specific", "terrain_specific", "sharpening", "marathon_specific"].includes(
    params.trainingPhaseKey ?? "",
  );
}
