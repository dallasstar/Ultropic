import type { TrainingConfiguration } from "@/lib/dashboard/user-settings";
import {
  effectiveDistanceKm,
  raceAmbition,
  selectVolumeBackbone,
  type VolumeBackbone,
} from "@/lib/training-plans/book-backbone";

export const AVAILABILITY_RULE_VERSION = "availability-v1-book-feasibility";

export type AvailabilityStatus = "feasible" | "constrained" | "infeasible";

export type AvailabilityGoalClass =
  | "road_short"
  | "road_half"
  | "road_marathon"
  | "trail_half_30k"
  | "ultra_50k_50m"
  | "ultra_100k"
  | "ultra_100m";

export type AvailabilityFeasibility = {
  status: AvailabilityStatus;
  ruleVersion: string;
  goalClass: AvailabilityGoalClass;
  availableRunDays: number;
  minRunDays: number;
  recommendedRunDays: number;
  allowedAmbition: "finish" | "finish_strong" | "personal_best";
  maxPeakDurationMin: number;
  maxPeakKm: number | null;
  hasAdjacentRunDays: boolean;
  reasonCode: string;
  reasons: string[];
  userMessage: string;
};

type Rule = {
  minFinishDays: number;
  minStrongerDays: number;
  recommendedDays: number;
  maxAverageRunMin: number;
  minimumViablePeakDurationMin: number | null;
};

const DAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

const RULES: Record<AvailabilityGoalClass, Rule> = {
  road_short: {
    minFinishDays: 3,
    minStrongerDays: 3,
    recommendedDays: 3,
    maxAverageRunMin: 75,
    minimumViablePeakDurationMin: null,
  },
  road_half: {
    minFinishDays: 3,
    minStrongerDays: 4,
    recommendedDays: 4,
    maxAverageRunMin: 90,
    minimumViablePeakDurationMin: null,
  },
  road_marathon: {
    minFinishDays: 4,
    minStrongerDays: 5,
    recommendedDays: 5,
    maxAverageRunMin: 105,
    minimumViablePeakDurationMin: null,
  },
  trail_half_30k: {
    minFinishDays: 3,
    minStrongerDays: 4,
    recommendedDays: 4,
    maxAverageRunMin: 105,
    minimumViablePeakDurationMin: null,
  },
  ultra_50k_50m: {
    minFinishDays: 4,
    minStrongerDays: 5,
    recommendedDays: 5,
    maxAverageRunMin: 120,
    minimumViablePeakDurationMin: 360,
  },
  ultra_100k: {
    minFinishDays: 4,
    minStrongerDays: 5,
    recommendedDays: 5,
    maxAverageRunMin: 135,
    minimumViablePeakDurationMin: 540,
  },
  ultra_100m: {
    minFinishDays: 5,
    minStrongerDays: 5,
    recommendedDays: 6,
    maxAverageRunMin: 150,
    minimumViablePeakDurationMin: 540,
  },
};

function uniqueAvailableDays(days: string[] | null | undefined) {
  const ordered = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const set = new Set((days ?? []).filter((d) => d in DAY_INDEX));
  return ordered.filter((d) => set.has(d));
}

function hasAdjacentPair(days: string[]) {
  const set = new Set(days.map((d) => DAY_INDEX[d]));
  for (const i of set) {
    if (set.has((i + 1) % 7)) return true;
  }
  return false;
}

function classifyGoal(training: TrainingConfiguration): AvailabilityGoalClass {
  const distanceKm = effectiveDistanceKm(training) ?? 0;
  const isTrail =
    training.targetSurface === "technical_trail" ||
    training.targetSurface === "runnable_trail";

  if (distanceKm >= 150) return "ultra_100m";
  if (distanceKm >= 95) return "ultra_100k";
  if (distanceKm >= 45) return "ultra_50k_50m";
  if (isTrail && distanceKm >= 18 && distanceKm <= 35) return "trail_half_30k";
  if (distanceKm >= 35) return "road_marathon";
  if (distanceKm > 12) return isTrail ? "trail_half_30k" : "road_half";
  return "road_short";
}

function estimatePeakDurationMin(
  training: TrainingConfiguration,
  backbone: VolumeBackbone | null,
) {
  if (!backbone) return null;
  if (backbone.peakDurationMin != null && backbone.peakDurationMin > 0) {
    return backbone.peakDurationMin;
  }
  const isTrail =
    training.targetSurface === "technical_trail" ||
    training.targetSurface === "runnable_trail";
  const minPerKm = isTrail ? 7.5 : 6;
  return Math.round(backbone.peakKm * minPerKm);
}

function estimateMaxPeakKm(
  training: TrainingConfiguration,
  maxPeakDurationMin: number,
  backbone: VolumeBackbone | null,
) {
  if (!backbone) return null;
  const estimatedDuration = estimatePeakDurationMin(training, backbone);
  if (!estimatedDuration || estimatedDuration <= 0 || backbone.peakKm <= 0) {
    return null;
  }
  const kmPerMin = backbone.peakKm / estimatedDuration;
  return Math.max(12, Math.round(maxPeakDurationMin * kmPerMin));
}

function highBasePeakDurationFactor(training: TrainingConfiguration) {
  const ambition = raceAmbition(training);
  if (ambition === "personal_best") return 1.25;
  if (ambition === "finish_strong") return 1.1;
  return 1;
}

function adjustedMaxPeakDurationMin(args: {
  training: TrainingConfiguration;
  rule: Rule;
  availableRunDays: number;
  currentWeeklyDurationMin: number | null | undefined;
}) {
  const base = args.availableRunDays * args.rule.maxAverageRunMin;
  const current = args.currentWeeklyDurationMin;
  if (
    current == null ||
    current <= 0 ||
    args.availableRunDays < args.rule.recommendedDays ||
    current <= base * 0.9
  ) {
    return base;
  }
  return Math.max(
    base,
    Math.round(current * highBasePeakDurationFactor(args.training)),
  );
}

function labelForGoal(goalClass: AvailabilityGoalClass) {
  switch (goalClass) {
    case "ultra_100m":
      return "100-mile";
    case "ultra_100k":
      return "100K";
    case "ultra_50k_50m":
      return "50K/50-mile";
    case "trail_half_30k":
      return "trail half/30K";
    case "road_marathon":
      return "marathon";
    case "road_half":
      return "half marathon";
    default:
      return "short road race";
  }
}

function renderMessage(result: Omit<AvailabilityFeasibility, "userMessage">) {
  const goal = labelForGoal(result.goalClass);
  if (result.status === "infeasible") {
    if (result.goalClass === "ultra_100m") {
      return `I can't responsibly build a normal 100-mile plan on only ${result.availableRunDays} running days per week. Add run days toward 5-6 per week, choose a shorter goal, move the race later, or use a base-building block until availability changes.`;
    }
    return `I can't responsibly build a normal ${goal} plan on only ${result.availableRunDays} running days per week. Add training days, move the race later, lower the goal, or use a base-building block instead.`;
  }
  if (result.status === "constrained") {
    return `This can only be built as a constrained ${goal} plan on ${result.availableRunDays} running days per week. I’ll cap the training load and keep the goal ${result.allowedAmbition.replaceAll("_", " ")}-oriented unless the runner adds days, moves the race, or changes the goal.`;
  }
  return "Availability supports the requested training goal.";
}

export function evaluateAvailabilityFeasibility(
  training: TrainingConfiguration,
  opts: {
    currentWeeklyKm?: number | null;
    currentWeeklyDurationMin?: number | null;
    totalWeeks?: number | null;
    volumeBackbone?: VolumeBackbone | null;
  } = {},
): AvailabilityFeasibility {
  const goalClass = classifyGoal(training);
  const rule = RULES[goalClass];
  const days = uniqueAvailableDays(training.availableDays);
  const availableRunDays = days.length || 6;
  const adjacent = hasAdjacentPair(days.length ? days : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  const ambition = raceAmbition(training);
  const minRunDays =
    ambition === "finish" ? rule.minFinishDays : rule.minStrongerDays;
  const totalWeeks = opts.totalWeeks ?? 20;
  const backbone =
    opts.volumeBackbone ??
    selectVolumeBackbone(
      training,
      opts.currentWeeklyKm ?? null,
      totalWeeks,
      undefined,
      opts.currentWeeklyDurationMin ?? null,
    );
  const maxPeakDurationMin = adjustedMaxPeakDurationMin({
    training,
    rule,
    availableRunDays,
    currentWeeklyDurationMin: opts.currentWeeklyDurationMin,
  });
  const maxPeakKm = estimateMaxPeakKm(training, maxPeakDurationMin, backbone);
  const peakDurationMin = estimatePeakDurationMin(training, backbone);
  const reasons: string[] = [];
  let status: AvailabilityStatus = "feasible";
  let reasonCode = "ok";
  let allowedAmbition = ambition;

  if (availableRunDays < rule.minFinishDays) {
    status = "infeasible";
    reasonCode = "below_minimum_run_days";
    reasons.push(
      `${labelForGoal(goalClass)} needs at least ${rule.minFinishDays} running days per week.`,
    );
  } else if (availableRunDays < minRunDays) {
    status = "constrained";
    reasonCode = "ambition_exceeds_available_days";
    allowedAmbition = "finish";
    reasons.push(
      `${ambition.replaceAll("_", " ")} needs ${minRunDays} running days per week for this goal class.`,
    );
  }

  const belowRecommendedShouldConstrain =
    goalClass === "trail_half_30k" ||
    goalClass === "ultra_100k" ||
    goalClass === "ultra_100m";
  if (
    availableRunDays < rule.recommendedDays &&
    status !== "infeasible" &&
    belowRecommendedShouldConstrain
  ) {
    status = "constrained";
    if (reasonCode === "ok") reasonCode = "below_recommended_run_days";
    reasons.push(
      `${labelForGoal(goalClass)} plans work better with ${rule.recommendedDays} running days per week.`,
    );
  }

  if (
    rule.minimumViablePeakDurationMin != null &&
    maxPeakDurationMin < rule.minimumViablePeakDurationMin
  ) {
    status = "infeasible";
    reasonCode = "below_minimum_ultra_time";
    reasons.push(
      `Available days cap peak time at ${Math.round(maxPeakDurationMin / 60)}h/week, below the minimum viable ultra build.`,
    );
  } else if (
    goalClass !== "road_short" &&
    peakDurationMin != null &&
    peakDurationMin > maxPeakDurationMin &&
    status !== "infeasible"
  ) {
    status = "constrained";
    if (reasonCode === "ok") reasonCode = "peak_load_exceeds_day_shape";
    reasons.push(
      `The book-derived peak would require about ${Math.round(peakDurationMin / 60)}h/week, too much to distribute well across ${availableRunDays} run days.`,
    );
  }

  if (goalClass === "ultra_100m" && !adjacent) {
    status = "infeasible";
    reasonCode = "no_ultra_back_to_back_shape";
    reasons.push("A 100-mile build needs enough day shape for long-run/back-to-back stress and recovery.");
  } else if (goalClass === "ultra_100k" && !adjacent && status !== "infeasible") {
    status = "constrained";
    if (reasonCode === "ok") reasonCode = "no_ultra_back_to_back_shape";
    reasons.push("A 100K build is constrained without adjacent run days for endurance specificity.");
  }

  const withoutMessage = {
    status,
    ruleVersion: AVAILABILITY_RULE_VERSION,
    goalClass,
    availableRunDays,
    minRunDays,
    recommendedRunDays: rule.recommendedDays,
    allowedAmbition,
    maxPeakDurationMin,
    maxPeakKm,
    hasAdjacentRunDays: adjacent,
    reasonCode,
    reasons,
  };
  return {
    ...withoutMessage,
    userMessage: renderMessage(withoutMessage),
  };
}

export function capBackboneForAvailability(
  backbone: VolumeBackbone | null,
  feasibility: AvailabilityFeasibility,
): VolumeBackbone | null {
  if (!backbone || feasibility.status !== "constrained" || feasibility.maxPeakKm == null) {
    return backbone;
  }
  if (backbone.peakKm <= feasibility.maxPeakKm) {
    return backbone;
  }
  const peakKm = Math.max(16, feasibility.maxPeakKm);
  const ratio = peakKm / backbone.peakKm;
  const peakDurationMin =
    backbone.peakDurationMin != null
      ? Math.max(60, Math.round((backbone.peakDurationMin * ratio) / 5) * 5)
      : null;
  return {
    ...backbone,
    scheduleKey: `${backbone.scheduleKey}-availability-capped`,
    label: `${backbone.label} (availability-capped)`,
    startKm: Math.min(backbone.startKm, peakKm),
    peakKm,
    longRunCapKm:
      backbone.longRunCapKm == null
        ? null
        : Math.min(backbone.longRunCapKm, Math.max(8, Math.round(peakKm * backbone.longRunShare))),
    peakDurationMin,
  };
}

export function availabilityAuditJson(feasibility: AvailabilityFeasibility) {
  return {
    goalClass: feasibility.goalClass,
    availableRunDays: feasibility.availableRunDays,
    minRunDays: feasibility.minRunDays,
    recommendedRunDays: feasibility.recommendedRunDays,
    allowedAmbition: feasibility.allowedAmbition,
    maxPeakDurationMin: feasibility.maxPeakDurationMin,
    maxPeakKm: feasibility.maxPeakKm,
    hasAdjacentRunDays: feasibility.hasAdjacentRunDays,
    reasonCode: feasibility.reasonCode,
    reasons: feasibility.reasons,
    userMessage: feasibility.userMessage,
  };
}
