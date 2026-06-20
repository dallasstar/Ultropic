import {
  getRacesByUserId,
  getTrainingConfigurationByUserId,
  getUserTimezone,
  type Race,
  type RaceInput,
  type RacePriority,
  type TrainingConfiguration,
} from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
import {
  goalDistanceKmFromTraining,
  resolveGoalElevationGainForTraining,
} from "@/lib/training-plans/elevation";

const MS_PER_DAY = 86_400_000;

type RaceSurface = Race["targetSurface"];

type PolicyRace = {
  raceId?: string | null;
  raceDate: string;
  priority: RacePriority;
  isSoftAnchor?: boolean;
  status?: Race["status"] | null;
  distance?: number | null;
  distanceUnit?: "km" | "mi" | null;
  elevationGain?: number | null;
  elevationUnit?: "m" | "ft" | null;
  targetSurface?: RaceSurface;
  targetTimeMinutes?: number | null;
};

type BurdenClass =
  | "short"
  | "middle"
  | "road_half"
  | "road_marathon"
  | "trail_half_30k"
  | "ultra_50k"
  | "ultra_50m_100k"
  | "ultra_100m"
  | "unknown";

type BurdenProfile = {
  cls: BurdenClass;
  label: string;
  minAGapDays: number;
  score: number;
  taperDays: number;
};

export type RacePriorityPolicyStatus =
  | "accepted"
  | "needs_priority_resolution"
  | "rejected";

export type RacePriorityPolicyCode =
  | "accepted"
  | "race_priority_conflict"
  | "race_burden_mismatch";

export type RacePriorityPolicyResult = {
  status: RacePriorityPolicyStatus;
  code: RacePriorityPolicyCode;
  message: string;
  options: string[];
  audit: {
    proposedRaceId: string | null;
    proposedRaceDate: string;
    proposedPriority: RacePriority;
    comparedRaceId: string | null;
    comparedRaceDate: string | null;
    comparedPriority: RacePriority | null;
    reason: string;
    proposedBurdenClass: BurdenClass;
    comparedBurdenClass: BurdenClass | null;
    proposedBurdenScore: number;
    comparedBurdenScore: number | null;
    gapDays: number | null;
    requiredGapDays: number | null;
    currentAnchorRaceId: string | null;
    softAnchorDistanceKm: number | null;
    softAnchorSurface: RaceSurface;
    softAnchorBurdenClass: BurdenClass | null;
  };
};

function parseDay(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00.000Z`) / MS_PER_DAY);
}

function daysBetween(a: string, b: string): number {
  return Math.abs(parseDay(a) - parseDay(b));
}

function daysBefore(later: string, earlier: string): number {
  return parseDay(later) - parseDay(earlier);
}

function distanceKm(race: PolicyRace): number | null {
  const d = race.distance;
  if (d == null || !(d > 0)) return null;
  return race.distanceUnit === "mi" ? d * 1.609344 : d;
}

function elevationM(race: PolicyRace): number | null {
  const e = race.elevationGain;
  if (e == null || !(e > 0)) return null;
  return race.elevationUnit === "ft" ? e * 0.3048 : e;
}

function isTrail(surface: RaceSurface): boolean {
  return surface === "technical_trail" || surface === "runnable_trail";
}

function burdenProfile(race: PolicyRace): BurdenProfile {
  const km = distanceKm(race);
  const trail = isTrail(race.targetSurface ?? null);
  if (km == null) {
    return {
      cls: "unknown",
      label: "race",
      minAGapDays: 70,
      score: 4,
      taperDays: 21,
    };
  }
  if (km <= 12) {
    return {
      cls: "short",
      label: km <= 6.5 ? "5K" : "10K",
      minAGapDays: 42,
      score: 1,
      taperDays: 14,
    };
  }
  if (km <= 18) {
    return {
      cls: "middle",
      label: "15K/10 mile",
      minAGapDays: 56,
      score: 2,
      taperDays: 14,
    };
  }
  if (trail && km < 42) {
    return {
      cls: "trail_half_30k",
      label: "trail half/30K",
      minAGapDays: 70,
      score: 3,
      taperDays: 14,
    };
  }
  if (!trail && km < 42) {
    return {
      cls: "road_half",
      label: "half marathon",
      minAGapDays: 70,
      score: 3,
      taperDays: 14,
    };
  }
  if (!trail && km <= 46) {
    return {
      cls: "road_marathon",
      label: "marathon",
      minAGapDays: 112,
      score: 4,
      taperDays: 21,
    };
  }
  if (km >= 150) {
    return {
      cls: "ultra_100m",
      label: "100 miler",
      minAGapDays: 140,
      score: 7,
      taperDays: 28,
    };
  }
  if (km >= 75) {
    return {
      cls: "ultra_50m_100k",
      label: "50M/100K",
      minAGapDays: 112,
      score: 6,
      taperDays: 28,
    };
  }
  return {
    cls: "ultra_50k",
    label: "50K",
    minAGapDays: 84,
    score: 5,
    taperDays: 28,
  };
}

function adjustedBurdenScore(race: PolicyRace, profile = burdenProfile(race)): number {
  let score = profile.score;
  const km = distanceKm(race);
  const gain = elevationM(race);
  if (race.targetSurface === "technical_trail" && profile.score >= 3) score += 0.5;
  if (km != null && gain != null && gain / km >= 40) score += 0.5;
  return score;
}

function lowBurdenTuneUp(race: PolicyRace): boolean {
  const profile = burdenProfile(race);
  return profile.cls === "short" && !isTrail(race.targetSurface ?? null);
}

function tuneUpLeadDays(race: PolicyRace): number {
  const profile = burdenProfile(race);
  if (lowBurdenTuneUp(race)) return 14;
  return Math.ceil(profile.minAGapDays / 2);
}

function optionsForConflict(): string[] {
  return [
    "Make one race the A race and demote the other.",
    "Keep the current A race and add the other only as a safe B/C tune-up.",
    "Move one race later or remove it from the plan.",
  ];
}

function accepted(proposed: PolicyRace, reason = "accepted"): RacePriorityPolicyResult {
  const profile = burdenProfile(proposed);
  return {
    status: "accepted",
    code: "accepted",
    message: "Race priority is compatible with the current calendar.",
    options: [],
    audit: {
      proposedRaceId: proposed.raceId ?? null,
      proposedRaceDate: proposed.raceDate,
      proposedPriority: proposed.priority,
      comparedRaceId: null,
      comparedRaceDate: null,
      comparedPriority: null,
      reason,
      proposedBurdenClass: profile.cls,
      comparedBurdenClass: null,
      proposedBurdenScore: adjustedBurdenScore(proposed, profile),
      comparedBurdenScore: null,
      gapDays: null,
      requiredGapDays: null,
      currentAnchorRaceId: null,
      softAnchorDistanceKm: null,
      softAnchorSurface: null,
      softAnchorBurdenClass: null,
    },
  };
}

function conflict(params: {
  proposed: PolicyRace;
  compared: PolicyRace;
  status?: RacePriorityPolicyStatus;
  code?: RacePriorityPolicyCode;
  reason: string;
  message: string;
  gapDays: number | null;
  requiredGapDays: number | null;
  currentAnchorRaceId?: string | null;
  options?: string[];
}): RacePriorityPolicyResult {
  const proposedProfile = burdenProfile(params.proposed);
  const comparedProfile = burdenProfile(params.compared);
  const softAnchorDistanceKm = params.compared.isSoftAnchor
    ? distanceKm(params.compared)
    : null;
  return {
    status: params.status ?? "needs_priority_resolution",
    code: params.code ?? "race_priority_conflict",
    message: params.message,
    options: params.options ?? optionsForConflict(),
    audit: {
      proposedRaceId: params.proposed.raceId ?? null,
      proposedRaceDate: params.proposed.raceDate,
      proposedPriority: params.proposed.priority,
      comparedRaceId: params.compared.isSoftAnchor
        ? null
        : params.compared.raceId ?? null,
      comparedRaceDate: params.compared.isSoftAnchor
        ? null
        : params.compared.raceDate,
      comparedPriority: params.compared.isSoftAnchor
        ? null
        : params.compared.priority,
      reason: params.reason,
      proposedBurdenClass: proposedProfile.cls,
      comparedBurdenClass: comparedProfile.cls,
      proposedBurdenScore: adjustedBurdenScore(params.proposed, proposedProfile),
      comparedBurdenScore: adjustedBurdenScore(params.compared, comparedProfile),
      gapDays: params.gapDays,
      requiredGapDays: params.requiredGapDays,
      currentAnchorRaceId: params.currentAnchorRaceId ?? null,
      softAnchorDistanceKm,
      softAnchorSurface: params.compared.isSoftAnchor
        ? params.compared.targetSurface ?? null
        : null,
      softAnchorBurdenClass: params.compared.isSoftAnchor
        ? comparedProfile.cls
        : null,
    },
  };
}

function raceLabel(race: PolicyRace): string {
  return burdenProfile(race).label;
}

function plannedFutureRaces(
  races: Race[],
  today: string,
  proposedRaceId: string | null,
): Race[] {
  return races
    .filter(
      (r) =>
        r.status === "planned" &&
        r.raceDate >= today &&
        r.raceId !== proposedRaceId,
    )
    .sort((a, b) => a.raceDate.localeCompare(b.raceDate));
}

function optionsForNoRaceTargetConflict(): string[] {
  return [
    "Make the new race the A race and rebuild the plan around it.",
    "Change the current no-race training target to match this race type.",
    "Remove or move the race.",
    "Keep it only as unsupported participation; Ultropic will not prepare you to race it hard.",
  ];
}

function softAnchorFromTraining(
  training: TrainingConfiguration | null | undefined,
  raceDate: string,
): PolicyRace | null {
  if (!training || training.goalType !== "general") return null;
  const distance = goalDistanceKmFromTraining(training);
  if (distance == null || !(distance > 0)) return null;
  const elevation = resolveGoalElevationGainForTraining(training).valueM;
  return {
    raceId: null,
    raceDate,
    priority: "A",
    isSoftAnchor: true,
    status: "planned",
    distance,
    distanceUnit: "km",
    elevationGain: elevation > 0 ? elevation : null,
    elevationUnit: elevation > 0 ? "m" : null,
    targetSurface: training.targetSurface,
    targetTimeMinutes: null,
  };
}

export function assessRacePriorityPolicy(params: {
  races: Race[];
  proposed: RaceInput;
  today: string;
  training?: TrainingConfiguration | null;
  proposedRaceId?: string | null;
  currentAnchorRaceId?: string | null;
}): RacePriorityPolicyResult {
  const proposed: PolicyRace = {
    ...params.proposed,
    raceId: params.proposedRaceId ?? null,
    status: "planned",
  };
  const proposedProfile = burdenProfile(proposed);
  const proposedScore = adjustedBurdenScore(proposed, proposedProfile);
  const future = plannedFutureRaces(
    params.races,
    params.today,
    params.proposedRaceId ?? null,
  );

  if (proposed.raceDate < params.today) {
    return accepted(proposed, "past_or_completed_race_not_training_anchor");
  }

  if (proposed.priority === "A") {
    for (const existing of future.filter((r) => r.priority === "A")) {
      const existingProfile = burdenProfile(existing);
      const gap = daysBetween(proposed.raceDate, existing.raceDate);
      const required = Math.max(proposedProfile.minAGapDays, existingProfile.minAGapDays);
      if (gap < required) {
        const weeks = Math.ceil(required / 7);
        return conflict({
          proposed,
          compared: existing,
          reason: "a_race_gap_too_short",
          gapDays: gap,
          requiredGapDays: required,
          currentAnchorRaceId: params.currentAnchorRaceId ?? null,
          message:
            `These races are too close for both to be full goal races. ` +
            `A ${raceLabel(proposed)} on ${proposed.raceDate} and a ${raceLabel(existing)} on ${existing.raceDate} need about ${weeks} weeks between A races. Which one should anchor the plan?`,
        });
      }
    }
    return accepted(proposed, "a_race_spacing_clear");
  }

  const anchorAfter = future.find(
    (r) => r.priority === "A" && r.raceDate >= proposed.raceDate,
  );
  if (!anchorAfter) {
    const softAnchor = softAnchorFromTraining(params.training, proposed.raceDate);
    if (!softAnchor) {
      if (lowBurdenTuneUp(proposed)) {
        return accepted(proposed, "no_anchor_low_burden_calendar_only");
      }
      return conflict({
        proposed,
        compared: {
          raceDate: proposed.raceDate,
          priority: "A",
          isSoftAnchor: true,
          distance: null,
          distanceUnit: null,
          targetSurface: null,
        },
        reason: "tuneup_without_training_anchor",
        gapDays: null,
        requiredGapDays: null,
        message:
          `A ${raceLabel(proposed)} is too costly to add as a ${proposed.priority} race without a training target that prepares you for it. ` +
          "Choose what should anchor your training before I save it as a tune-up.",
        options: [
          "Make this race the A race and rebuild the plan around it.",
          "Set a training target that matches this race type.",
          "Remove or move the race.",
          "Keep it only as unsupported participation; Ultropic will not prepare you to race it hard.",
        ],
      });
    }
    const softAnchorProfile = burdenProfile(softAnchor);
    const softAnchorScore = adjustedBurdenScore(softAnchor, softAnchorProfile);
    if (proposedScore > softAnchorScore + 0.5) {
      return conflict({
        proposed,
        compared: softAnchor,
        code: "race_priority_conflict",
        reason: "tuneup_exceeds_no_race_training_target",
        gapDays: null,
        requiredGapDays: tuneUpLeadDays(proposed),
        message:
          `A ${raceLabel(proposed)} is too demanding to treat as a ${proposed.priority} race inside your ${raceLabel(softAnchor)} training block. ` +
          "If this race matters, make it your A race and I'll rebuild around it.",
        options: optionsForNoRaceTargetConflict(),
      });
    }
    return accepted(proposed, "no_later_a_race_to_disrupt");
  }

  const anchorProfile = burdenProfile(anchorAfter);
  const anchorScore = adjustedBurdenScore(anchorAfter, anchorProfile);
  const beforeAnchor = daysBefore(anchorAfter.raceDate, proposed.raceDate);
  const currentAnchorRaceId = params.currentAnchorRaceId ?? anchorAfter.raceId;

  if (beforeAnchor <= 0) {
    return conflict({
      proposed,
      compared: anchorAfter,
      reason: "same_day_tuneup_conflicts_with_a_race",
      gapDays: beforeAnchor,
      requiredGapDays: 1,
      currentAnchorRaceId,
      message:
        "A tune-up race cannot sit on the same date as the A race. Keep one event as the A race, or move/remove the tune-up.",
    });
  }

  if (proposedScore > anchorScore + 0.5) {
    return conflict({
      proposed,
      compared: anchorAfter,
      code: "race_burden_mismatch",
      reason: "tuneup_materially_harder_than_a_race",
      gapDays: beforeAnchor,
      requiredGapDays: tuneUpLeadDays(proposed),
      currentAnchorRaceId,
      message:
        `A ${raceLabel(proposed)} is too costly to treat as a ${proposed.priority} race before your ${raceLabel(anchorAfter)} goal. ` +
        `It would need its own taper and recovery, and would compromise the ${raceLabel(anchorAfter)} peak.`,
      options: [
        "Make the harder race the A race and rebuild around it.",
        "Keep the current A race and move/remove the harder race.",
        "Keep it only as non-raced participation, not as a planned tune-up.",
      ],
    });
  }

  const inTaperWindow = beforeAnchor <= anchorProfile.taperDays;
  if (inTaperWindow && !lowBurdenTuneUp(proposed)) {
    return conflict({
      proposed,
      compared: anchorAfter,
      status: "rejected",
      code: "race_burden_mismatch",
      reason: "tuneup_inside_a_race_taper_too_costly",
      gapDays: beforeAnchor,
      requiredGapDays: anchorProfile.taperDays + 1,
      currentAnchorRaceId,
      message:
        `That ${proposed.priority} race is too close to the A-race taper to treat as a tune-up. ` +
        `Only low-burden short tune-ups belong this close to the goal race.`,
      options: [
        "Move the tune-up earlier.",
        "Keep the A race as the anchor and remove/demote this event.",
        "Make the nearer event the A race if that is the real goal.",
      ],
    });
  }

  const requiredTuneUpLead = tuneUpLeadDays(proposed);
  if (!lowBurdenTuneUp(proposed) && beforeAnchor < requiredTuneUpLead) {
    return conflict({
      proposed,
      compared: anchorAfter,
      code: "race_burden_mismatch",
      reason: "tuneup_recovery_gap_too_short",
      gapDays: beforeAnchor,
      requiredGapDays: requiredTuneUpLead,
      currentAnchorRaceId,
      message:
        `That ${proposed.priority} race is too close to the A race for its training cost. ` +
        `A ${raceLabel(proposed)} needs more recovery space before a ${raceLabel(anchorAfter)} goal.`,
      options: [
        "Move the tune-up earlier.",
        "Keep the current A race and remove/demote the tune-up.",
        "Make the tune-up the A race if that is the real priority.",
      ],
    });
  }

  return accepted(proposed, "tuneup_burden_compatible");
}

export async function assessRacePriorityPolicyForUser(
  userId: string,
  proposed: RaceInput,
  options: {
    proposedRaceId?: string | null;
    currentAnchorRaceId?: string | null;
    training?: TrainingConfiguration | null;
  } = {},
): Promise<RacePriorityPolicyResult> {
  const [races, timezone, fetchedTraining] = await Promise.all([
    getRacesByUserId(userId),
    getUserTimezone(userId),
    options.training === undefined
      ? getTrainingConfigurationByUserId(userId)
      : Promise.resolve(options.training),
  ]);
  return assessRacePriorityPolicy({
    races,
    proposed,
    today: todayInTimeZone(timezone),
    training: fetchedTraining,
    proposedRaceId: options.proposedRaceId ?? null,
    currentAnchorRaceId: options.currentAnchorRaceId ?? null,
  });
}

export function renderRacePriorityPolicyForCoach(
  policy: RacePriorityPolicyResult,
): string {
  const choices = policy.options.length ? ` Options: ${policy.options.join(" ")}` : "";
  return `${policy.message}${choices} Do not change the calendar yet; ask the runner to choose the priority first.`;
}
