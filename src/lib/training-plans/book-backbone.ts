import type { TrainingConfiguration } from "@/lib/dashboard/user-settings";
import { methodologyFromTraining } from "@/lib/training-plans/methodology";
import { HIGH_VOLUME_WARN_KM } from "@/lib/training-plans/volume-sanity";

const KM_PER_MI = 1.609344;
const MIN_BASE_BRIDGE_WEEKS = 8;

export const VOLUME_RULE_VERSION = "book-backbone-v3-koop-high-base";

type RaceAmbition = "finish" | "finish_strong" | "personal_best";

type BookKey = "pfitzingerFRR" | "pfitzingerAM" | "koop";

type ScheduleProfile = {
  key: string;
  bookKey: BookKey;
  family:
    | "frr-5k"
    | "frr-10k"
    | "frr-15k"
    | "frr-half"
    | "am-marathon"
    | "koop-ultra";
  label: string;
  durationWeeks: number;
  prerequisiteKm: number;
  startKm: number;
  peakKm: number;
  taperWeeks: number;
  peakHoldWeeks: number;
  raceWeekMult: number;
  downWeekMult: number;
  longRunShare: number;
  longRunCapKm: number | null;
  peakDurationMin: number | null;
};

export type VolumeBackbone = {
  methodologyKey: string;
  bookKey: BookKey;
  scheduleKey: string;
  label: string;
  volumeRuleVersion: string;
  durationWeeks: number;
  prerequisiteKm: number;
  startKm: number;
  peakKm: number;
  taperWeeks: number;
  peakHoldWeeks: number;
  raceWeekMult: number;
  downWeekMult: number;
  longRunShare: number;
  longRunCapKm: number | null;
  peakDurationMin: number | null;
  baseBuildRequired: boolean;
};

function km(mi: number) {
  return Math.round(mi * KM_PER_MI);
}

const FRR_5K: ScheduleProfile[] = [
  profile("frr-5k-30-40", "pfitzingerFRR", "frr-5k", "FRR 5K 30-40 mi/wk", 25, 30, 40, 16),
  profile("frr-5k-45-55", "pfitzingerFRR", "frr-5k", "FRR 5K 45-55 mi/wk", 40, 45, 55, 18),
  profile("frr-5k-60-70", "pfitzingerFRR", "frr-5k", "FRR 5K 60-70 mi/wk", 55, 60, 70, 20),
];

const FRR_10K: ScheduleProfile[] = [
  profile("frr-10k-30-42", "pfitzingerFRR", "frr-10k", "FRR 8K-10K 30-42 mi/wk", 25, 30, 42, 20),
  profile("frr-10k-45-57", "pfitzingerFRR", "frr-10k", "FRR 8K-10K 45-57 mi/wk", 40, 45, 57, 22),
  profile("frr-10k-60-76", "pfitzingerFRR", "frr-10k", "FRR 8K-10K 60-76 mi/wk", 55, 60, 76, 24),
];

const FRR_15K: ScheduleProfile[] = [
  profile("frr-15k-31-45", "pfitzingerFRR", "frr-15k", "FRR 15K-10 mile 31-45 mi/wk", 25, 31, 45, 23),
  profile("frr-15k-46-60", "pfitzingerFRR", "frr-15k", "FRR 15K-10 mile 46-60 mi/wk", 40, 46, 60, 25),
  profile("frr-15k-61-80", "pfitzingerFRR", "frr-15k", "FRR 15K-10 mile 61-80 mi/wk", 55, 61, 80, 27),
];

const FRR_HALF: ScheduleProfile[] = [
  profile("frr-half-31-47", "pfitzingerFRR", "frr-half", "FRR half marathon 31-47 mi/wk", 25, 31, 47, 26),
  profile("frr-half-46-63", "pfitzingerFRR", "frr-half", "FRR half marathon 46-63 mi/wk", 40, 46, 63, 27),
  profile("frr-half-61-84", "pfitzingerFRR", "frr-half", "FRR half marathon 61-84 mi/wk", 55, 61, 84, 29),
  {
    ...profile("frr-half-81-100", "pfitzingerFRR", "frr-half", "FRR half marathon 81-100 mi/wk", 75, 81, 100, 32),
    taperWeeks: 3,
    peakHoldWeeks: 2,
  },
];

const AM_MARATHON: ScheduleProfile[] = [
  profile("am-marathon-up-to-55", "pfitzingerAM", "am-marathon", "AM marathon up to 55 mi/wk", 25, 33, 55, 32, 18, 3, 2, 0.4, 0.75, 0.35),
  profile("am-marathon-55-70", "pfitzingerAM", "am-marathon", "AM marathon 55-70 mi/wk", 45, 54, 70, 34, 18, 3, 2, 0.4, 0.75, 0.35),
  profile("am-marathon-70-85", "pfitzingerAM", "am-marathon", "AM marathon 70-85 mi/wk", 55, 65, 87, 35, 18, 3, 2, 0.4, 0.75, 0.35),
  profile("am-marathon-more-than-85", "pfitzingerAM", "am-marathon", "AM marathon more than 85 mi/wk", 72, 80, 105, 38, 18, 3, 2, 0.4, 0.75, 0.35),
];

function profile(
  key: string,
  bookKey: BookKey,
  family: ScheduleProfile["family"],
  label: string,
  prerequisiteMi: number,
  startMi: number,
  peakMi: number,
  longRunCapKm: number | null,
  durationWeeks = 12,
  taperWeeks = 2,
  peakHoldWeeks = 1,
  raceWeekMult = 0.4,
  downWeekMult = 0.75,
  longRunShare = 0.38,
  peakDurationMin: number | null = null,
): ScheduleProfile {
  return {
    key,
    bookKey,
    family,
    label,
    durationWeeks,
    prerequisiteKm: km(prerequisiteMi),
    startKm: km(startMi),
    peakKm: km(peakMi),
    taperWeeks,
    peakHoldWeeks,
    raceWeekMult,
    downWeekMult,
    longRunShare,
    longRunCapKm,
    peakDurationMin,
  };
}

function raceDistanceKm(t: TrainingConfiguration): number | null {
  if (t.targetDistance == null || t.targetDistance <= 0) return null;
  return t.targetDistanceUnit === "mi" ? t.targetDistance * KM_PER_MI : t.targetDistance;
}

export function effectiveDistanceKm(t: TrainingConfiguration): number | null {
  const race = raceDistanceKm(t);
  if (race != null) return race;
  return t.priorityRaceDistanceKm != null && t.priorityRaceDistanceKm > 0
    ? t.priorityRaceDistanceKm
    : null;
}

export function raceAmbition(t: TrainingConfiguration): RaceAmbition {
  return t.raceAmbition ?? "finish_strong";
}

function frrProfilesForDistance(distanceKm: number): ScheduleProfile[] {
  if (distanceKm <= 6) return FRR_5K;
  if (distanceKm <= 12) return FRR_10K;
  if (distanceKm <= 18) return FRR_15K;
  return FRR_HALF;
}

function canBridgeTo(profile: ScheduleProfile, currentKm: number | null, totalWeeks: number) {
  if (currentKm == null) return false;
  const baseWeeks = Math.max(0, totalWeeks - profile.durationWeeks);
  if (baseWeeks < MIN_BASE_BRIDGE_WEEKS) return false;
  const requiredEntryKm = Math.max(profile.prerequisiteKm, profile.startKm);
  return currentKm * Math.pow(1.1, baseWeeks) >= requiredEntryKm;
}

function selectProfile(
  profiles: ScheduleProfile[],
  ambition: RaceAmbition,
  currentKm: number | null,
  totalWeeks: number,
  preferHighestReady = false,
): { profile: ScheduleProfile; baseBuildRequired: boolean } {
  if (currentKm == null) {
    return { profile: profiles[0], baseBuildRequired: false };
  }
  const ready = profiles.filter((p) => currentKm >= p.prerequisiteKm);
  const nextIndex = ready.length > 0 ? ready.length : 0;
  const bridge = profiles[nextIndex];
  const pool =
    bridge && canBridgeTo(bridge, currentKm, totalWeeks)
      ? [...ready, bridge]
      : ready.length > 0
        ? ready
        : [profiles[0]];
  const baseBuildRequired =
    currentKm != null && currentKm < pool[pool.length - 1].prerequisiteKm;

  if (ambition === "finish" && !preferHighestReady) {
    return { profile: pool[0], baseBuildRequired: currentKm != null && currentKm < pool[0].prerequisiteKm };
  }
  if (ambition === "personal_best") {
    return { profile: pool[pool.length - 1], baseBuildRequired };
  }
  const closest =
    pool
      .slice()
      .reverse()
      .find((p) => currentKm == null || currentKm >= p.prerequisiteKm) ?? pool[0];
  return {
    profile: closest,
    baseBuildRequired: currentKm != null && currentKm < closest.prerequisiteKm,
  };
}

const KOOP_ASSUMED_TECHNICAL_KM_PER_HOUR = 8;
const KOOP_HIGH_BASE_PEAK_FACTOR: Record<RaceAmbition, number> = {
  finish: 1,
  finish_strong: 1.1,
  personal_best: 1.25,
};

function roundTo5Min(minutes: number) {
  return Math.max(0, Math.round(minutes / 5) * 5);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function safeHighBasePeak(
  current: number,
  factor: number,
  totalWeeks: number,
  taperWeeks: number,
  peakHoldWeeks: number,
) {
  const growthSteps = Math.max(0, totalWeeks - taperWeeks - peakHoldWeeks - 1);
  const rampCeiling = current * Math.pow(1.1, growthSteps);
  return Math.min(current * factor, rampCeiling);
}

function currentKmPerHour(
  currentWeeklyKm: number | null,
  currentWeeklyDurationMin: number | null,
) {
  if (
    currentWeeklyKm == null ||
    currentWeeklyDurationMin == null ||
    currentWeeklyKm <= 0 ||
    currentWeeklyDurationMin <= 0
  ) {
    return KOOP_ASSUMED_TECHNICAL_KM_PER_HOUR;
  }
  return clamp(currentWeeklyKm / (currentWeeklyDurationMin / 60), 5, 14);
}

function koopProfile(
  distanceKm: number,
  ambition: RaceAmbition,
  totalWeeks: number,
  currentWeeklyKm: number | null,
  currentWeeklyDurationMin: number | null,
): ScheduleProfile {
  const minHours = distanceKm >= 100 ? 9 : 6;
  const baselineHours =
    ambition === "personal_best" ? minHours + 2 : ambition === "finish_strong" ? minHours + 1 : minHours;
  const baselineDurationMin = baselineHours * 60;
  const taperWeeks = 4;
  const peakHoldWeeks = distanceKm >= 100 ? 6 : 3;
  const highBaseFactor = KOOP_HIGH_BASE_PEAK_FACTOR[ambition];
  const absoluteDurationCapMin = (distanceKm >= 100 ? 20 : 15) * 60;
  const highBaseDuration =
    currentWeeklyDurationMin != null && currentWeeklyDurationMin > baselineDurationMin * 0.9
      ? safeHighBasePeak(
          currentWeeklyDurationMin,
          highBaseFactor,
          totalWeeks,
          taperWeeks,
          peakHoldWeeks,
        )
      : null;
  const baselinePeakKm = Math.round(baselineHours * KOOP_ASSUMED_TECHNICAL_KM_PER_HOUR);
  const highBaseKm =
    currentWeeklyKm != null && currentWeeklyKm > baselinePeakKm * 0.9
      ? safeHighBasePeak(
          currentWeeklyKm,
          highBaseFactor,
          totalWeeks,
          taperWeeks,
          peakHoldWeeks,
        )
      : null;
  const kmDerivedDuration =
    highBaseKm != null
      ? (highBaseKm / KOOP_ASSUMED_TECHNICAL_KM_PER_HOUR) * 60
      : null;
  const peakDurationMin = roundTo5Min(
    Math.min(
      absoluteDurationCapMin,
      Math.max(baselineDurationMin, highBaseDuration ?? 0, kmDerivedDuration ?? 0),
    ),
  );
  const kmPerHour = currentKmPerHour(currentWeeklyKm, currentWeeklyDurationMin);
  const peakKm = Math.max(
    baselinePeakKm,
    Math.round((peakDurationMin / 60) * kmPerHour),
    Math.round(highBaseKm ?? 0),
  );
  const baselineStartKm = Math.round(Math.max(32, baselinePeakKm * 0.65));
  const startKm =
    currentWeeklyKm != null && currentWeeklyKm > baselineStartKm
      ? Math.min(Math.round(currentWeeklyKm), peakKm)
      : baselineStartKm;
  const highBaseSuffix =
    peakDurationMin > baselineDurationMin ? `-${Math.round(peakDurationMin / 60)}h` : "";
  return {
    key: `koop-ultra-${distanceKm >= 100 ? "100k-plus" : "50k-50m"}-${ambition}${highBaseSuffix}`,
    bookKey: "koop",
    family: "koop-ultra",
    label:
      peakDurationMin > baselineDurationMin
        ? `Koop ultra ${Math.round(peakDurationMin / 60)}h peak target (${minHours}h minimum maximum)`
        : `Koop ultra ${baselineHours}h minimum maximum`,
    durationWeeks: distanceKm >= 100 ? 20 : 16,
    prerequisiteKm: Math.round(Math.max(baselineStartKm * 0.8, startKm * 0.8)),
    startKm,
    peakKm,
    taperWeeks,
    peakHoldWeeks,
    raceWeekMult: 0.35,
    downWeekMult: 0.7,
    longRunShare: 0.38,
    longRunCapKm: Math.round(distanceKm * 0.75),
    peakDurationMin,
  };
}

function toBackbone(
  profile: ScheduleProfile,
  methodologyKey: string,
  baseBuildRequired: boolean,
  taperWeeksOverride?: number,
): VolumeBackbone {
  return {
    methodologyKey,
    bookKey: profile.bookKey,
    scheduleKey: profile.key,
    label: profile.label,
    volumeRuleVersion: VOLUME_RULE_VERSION,
    durationWeeks: profile.durationWeeks,
    prerequisiteKm: profile.prerequisiteKm,
    startKm: profile.startKm,
    peakKm: profile.peakKm,
    taperWeeks: taperWeeksOverride ?? profile.taperWeeks,
    peakHoldWeeks: profile.peakHoldWeeks,
    raceWeekMult: profile.raceWeekMult,
    downWeekMult: profile.downWeekMult,
    longRunShare: profile.longRunShare,
    longRunCapKm: profile.longRunCapKm,
    peakDurationMin: profile.peakDurationMin,
    baseBuildRequired,
  };
}

export function selectVolumeBackbone(
  training: TrainingConfiguration,
  currentWeeklyKm: number | null,
  totalWeeks: number,
  taperWeeksOverride?: number,
  currentWeeklyDurationMin?: number | null,
): VolumeBackbone | null {
  const distanceKm = effectiveDistanceKm(training);
  if (distanceKm == null) return null;

  const methodology = methodologyFromTraining(training);
  const ambition = raceAmbition(training);
  const preferHighestReady =
    currentWeeklyKm != null &&
    currentWeeklyKm >= HIGH_VOLUME_WARN_KM &&
    ["high", "confirmed_high", "capped", "device_conflict"].includes(
      training.weeklyVolumeSanityStatus ?? "",
    );

  if (methodology.bookKey === "pfitzingerFRR") {
    const selected = selectProfile(
      frrProfilesForDistance(distanceKm),
      ambition,
      currentWeeklyKm,
      totalWeeks,
      preferHighestReady,
    );
    return toBackbone(
      selected.profile,
      methodology.surfaceMode === "trail-blend" ? "pfitzingerFRR+koop-terrain" : "pfitzingerFRR",
      selected.baseBuildRequired,
      taperWeeksOverride,
    );
  }

  if (methodology.bookKey === "pfitzingerAM") {
    const selected = selectProfile(AM_MARATHON, ambition, currentWeeklyKm, totalWeeks, preferHighestReady);
    return toBackbone(selected.profile, "pfitzingerAM", selected.baseBuildRequired, taperWeeksOverride);
  }

  return toBackbone(
    koopProfile(
      distanceKm,
      ambition,
      totalWeeks,
      currentWeeklyKm,
      currentWeeklyDurationMin ?? null,
    ),
    "koop",
    false,
    taperWeeksOverride,
  );
}
