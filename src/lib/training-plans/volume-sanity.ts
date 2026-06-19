import type { MetricSource } from "@/lib/dashboard/user-settings";
import {
  countDeviceActivityWeeks,
} from "@/lib/training-plans/reconcile";
import { getRecentWeeklyVolumeKm } from "@/lib/training-plans/history-summary";

export const VOLUME_SANITY_RULE_VERSION = "volume-sanity-v1";
export const HIGH_VOLUME_WARN_KM = 160;
export const EXTREME_VOLUME_CONFIRM_KM = 250;
export const IMPOSSIBLE_VOLUME_KM = 500;
export const SELF_REPORTED_VOLUME_PLANNING_CAP_KM = 250;

export type VolumeSanityStatus =
  | "normal"
  | "high"
  | "needs_confirmation"
  | "confirmed_high"
  | "capped"
  | "device_conflict"
  | "rejected";

export type VolumeSanityAudit = {
  ruleVersion: string;
  status: VolumeSanityStatus;
  rawWeeklyVolumeKm: number | null;
  planningWeeklyVolumeKm: number | null;
  source: MetricSource | null;
  deviceWeeklyVolumeKm: number | null;
  deviceWeeks: number;
  confirmationRequired: boolean;
  confirmed: boolean;
  reasons: string[];
  userMessage: string | null;
};

export type VolumeSanityResult =
  | {
      ok: true;
      status: VolumeSanityStatus;
      rawWeeklyVolumeKm: number | null;
      planningWeeklyVolumeKm: number | null;
      audit: VolumeSanityAudit;
    }
  | {
      ok: false;
      code: "weekly_volume_unusual" | "weekly_volume_rejected";
      status: VolumeSanityStatus;
      rawWeeklyVolumeKm: number | null;
      planningWeeklyVolumeKm: number | null;
      audit: VolumeSanityAudit;
      userMessage: string;
    };

function roundKm(value: number | null) {
  return value == null ? null : Math.round(value * 10) / 10;
}

function highVolumeMessage(raw: number, planning: number) {
  if (raw > planning) {
    return `That is an unusually high weekly base (${Math.round(raw)} km/week). I can use it as a confirmed high-base signal, but I will cap the planning input at ${Math.round(planning)} km/week and keep the race-specific work inside the book-based envelope.`;
  }
  return `That is a very high weekly base (${Math.round(raw)} km/week). Please confirm it is correct so I do not treat a typo as your current training load.`;
}

function rejectedMessage(raw: number) {
  return `That weekly base (${Math.round(raw)} km/week) is beyond the self-report range I can responsibly accept without strong device history. Please edit it or connect your watch so I can verify it.`;
}

export function evaluateWeeklyVolumeSanity(args: {
  weeklyVolumeKm: number | null;
  source: MetricSource | null;
  confirmUnusualVolume?: boolean;
  deviceWeeklyVolumeKm?: number | null;
  deviceWeeks?: number;
}): VolumeSanityResult {
  const raw =
    args.weeklyVolumeKm != null && Number.isFinite(args.weeklyVolumeKm)
      ? roundKm(args.weeklyVolumeKm)
      : null;
  const source = args.source;
  const device = roundKm(args.deviceWeeklyVolumeKm ?? null);
  const deviceWeeks = args.deviceWeeks ?? 0;
  const confirmed = args.confirmUnusualVolume === true;
  const reasons: string[] = [];

  if (raw == null) {
    const audit: VolumeSanityAudit = {
      ruleVersion: VOLUME_SANITY_RULE_VERSION,
      status: "normal",
      rawWeeklyVolumeKm: null,
      planningWeeklyVolumeKm: null,
      source,
      deviceWeeklyVolumeKm: device,
      deviceWeeks,
      confirmationRequired: false,
      confirmed,
      reasons,
      userMessage: null,
    };
    return {
      ok: true,
      status: "normal",
      rawWeeklyVolumeKm: null,
      planningWeeklyVolumeKm: null,
      audit,
    };
  }

  if (raw < 0) {
    reasons.push("Weekly volume cannot be negative.");
    const audit: VolumeSanityAudit = {
      ruleVersion: VOLUME_SANITY_RULE_VERSION,
      status: "rejected",
      rawWeeklyVolumeKm: raw,
      planningWeeklyVolumeKm: null,
      source,
      deviceWeeklyVolumeKm: device,
      deviceWeeks,
      confirmationRequired: false,
      confirmed,
      reasons,
      userMessage: "Weekly running volume must be zero or higher.",
    };
    return {
      ok: false,
      code: "weekly_volume_rejected",
      status: "rejected",
      rawWeeklyVolumeKm: raw,
      planningWeeklyVolumeKm: null,
      audit,
      userMessage: audit.userMessage as string,
    };
  }

  const robustDevice = device != null && deviceWeeks >= 3;
  const deviceSupportsImpossible =
    robustDevice && device != null && device >= raw * 0.8;
  if (raw > IMPOSSIBLE_VOLUME_KM && !deviceSupportsImpossible) {
    reasons.push("Self-report exceeds the maximum accepted without robust device history.");
    const audit: VolumeSanityAudit = {
      ruleVersion: VOLUME_SANITY_RULE_VERSION,
      status: "rejected",
      rawWeeklyVolumeKm: raw,
      planningWeeklyVolumeKm: null,
      source,
      deviceWeeklyVolumeKm: device,
      deviceWeeks,
      confirmationRequired: false,
      confirmed,
      reasons,
      userMessage: rejectedMessage(raw),
    };
    return {
      ok: false,
      code: "weekly_volume_rejected",
      status: "rejected",
      rawWeeklyVolumeKm: raw,
      planningWeeklyVolumeKm: null,
      audit,
      userMessage: audit.userMessage as string,
    };
  }

  const hasLargeDeviceConflict =
    robustDevice && device != null && raw >= HIGH_VOLUME_WARN_KM && raw >= device * 2.5;
  const requiresConfirmation =
    raw > EXTREME_VOLUME_CONFIRM_KM || hasLargeDeviceConflict;
  const planning =
    source === "self_reported" && raw > SELF_REPORTED_VOLUME_PLANNING_CAP_KM
      ? SELF_REPORTED_VOLUME_PLANNING_CAP_KM
      : raw;

  if (hasLargeDeviceConflict) {
    reasons.push(
      `Self-report is much higher than recent device history (${Math.round(device as number)} km/week).`,
    );
  }
  if (raw > EXTREME_VOLUME_CONFIRM_KM) {
    reasons.push("Self-report is above the extreme-volume confirmation threshold.");
  } else if (raw > HIGH_VOLUME_WARN_KM) {
    reasons.push("Self-report is unusually high.");
  }
  if (planning < raw) {
    reasons.push(`Planning input capped at ${Math.round(planning)} km/week.`);
  }

  if (requiresConfirmation && !confirmed) {
    const audit: VolumeSanityAudit = {
      ruleVersion: VOLUME_SANITY_RULE_VERSION,
      status: "needs_confirmation",
      rawWeeklyVolumeKm: raw,
      planningWeeklyVolumeKm: planning,
      source,
      deviceWeeklyVolumeKm: device,
      deviceWeeks,
      confirmationRequired: true,
      confirmed: false,
      reasons,
      userMessage: highVolumeMessage(raw, planning),
    };
    return {
      ok: false,
      code: "weekly_volume_unusual",
      status: "needs_confirmation",
      rawWeeklyVolumeKm: raw,
      planningWeeklyVolumeKm: planning,
      audit,
      userMessage: audit.userMessage as string,
    };
  }

  const status: VolumeSanityStatus =
    hasLargeDeviceConflict
      ? "device_conflict"
      : planning < raw
        ? "capped"
        : raw > HIGH_VOLUME_WARN_KM
          ? confirmed
            ? "confirmed_high"
            : "high"
          : "normal";
  const audit: VolumeSanityAudit = {
    ruleVersion: VOLUME_SANITY_RULE_VERSION,
    status,
    rawWeeklyVolumeKm: raw,
    planningWeeklyVolumeKm: planning,
    source,
    deviceWeeklyVolumeKm: device,
    deviceWeeks,
    confirmationRequired: requiresConfirmation,
    confirmed,
    reasons,
    userMessage:
      status === "normal" ? null : highVolumeMessage(raw, planning),
  };
  return {
    ok: true,
    status,
    rawWeeklyVolumeKm: raw,
    planningWeeklyVolumeKm: planning,
    audit,
  };
}

export async function evaluateWeeklyVolumeSanityForUser(args: {
  userId: string;
  weeklyVolumeKm: number | null;
  source: MetricSource | null;
  confirmUnusualVolume?: boolean;
}): Promise<VolumeSanityResult> {
  const [deviceWeeklyVolumeKm, deviceWeeks] = await Promise.all([
    getRecentWeeklyVolumeKm(args.userId),
    countDeviceActivityWeeks(args.userId),
  ]);
  return evaluateWeeklyVolumeSanity({
    weeklyVolumeKm: args.weeklyVolumeKm,
    source: args.source,
    confirmUnusualVolume: args.confirmUnusualVolume,
    deviceWeeklyVolumeKm,
    deviceWeeks,
  });
}

export function buildPlanVolumeSanityAudit(args: {
  inputAudit: VolumeSanityAudit | null;
  effectiveWeeklyVolumeKm: number | null;
  effectiveSource: MetricSource | null;
}) {
  if (!args.inputAudit && args.effectiveWeeklyVolumeKm == null) return null;
  return {
    ...(args.inputAudit ?? {
      ruleVersion: VOLUME_SANITY_RULE_VERSION,
      status: "normal",
      rawWeeklyVolumeKm: null,
      planningWeeklyVolumeKm: null,
      source: null,
      deviceWeeklyVolumeKm: null,
      deviceWeeks: 0,
      confirmationRequired: false,
      confirmed: false,
      reasons: [],
      userMessage: null,
    }),
    effectiveWeeklyVolumeKm: roundKm(args.effectiveWeeklyVolumeKm),
    effectiveSource: args.effectiveSource,
  };
}

export function isConfirmedHighBase(args: {
  rawWeeklyVolumeKm: number | null | undefined;
  planningWeeklyVolumeKm: number | null | undefined;
  status: string | null | undefined;
}) {
  const raw = args.rawWeeklyVolumeKm ?? null;
  const planning = args.planningWeeklyVolumeKm ?? null;
  return Boolean(
    raw != null &&
      planning != null &&
      raw > planning + 1 &&
      ["capped", "confirmed_high", "device_conflict"].includes(args.status ?? ""),
  );
}
