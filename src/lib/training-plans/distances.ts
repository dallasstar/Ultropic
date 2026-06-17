// Canonical "distance to specialise in" options for onboarding. Shared by the
// survey UI (the dropdown) AND the survey API (the server-side allowlist) so the
// two can never drift — a UI option the server then rejects (400) is precisely
// the bug this prevents. Pure data, no imports: safe in the client bundle too.

export const PRIORITY_DISTANCE_OPTIONS: { label: string; km: number }[] = [
  { label: "5K", km: 5 },
  { label: "10K", km: 10 },
  { label: "Half marathon", km: 21.1 },
  { label: "Marathon", km: 42.2 },
  // Granular ultra distances so "elevation gain over that distance" has meaning
  // (the vert ramp keys off gain-per-km = elevation ÷ distance).
  { label: "50K ultra", km: 50 },
  { label: "100K ultra", km: 100 },
  { label: "100 mile (160K)", km: 160.9 },
];

export const PRIORITY_DISTANCE_KM: ReadonlySet<number> = new Set(
  PRIORITY_DISTANCE_OPTIONS.map((d) => d.km),
);
