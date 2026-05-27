/** WRITE implies READ; do not request both for the same scope. */
const DEFAULT_SCOPES = [
  "ACTIVITY:WRITE",
  "WELLNESS:READ",
  "CALENDAR:WRITE",
  "SETTINGS:READ",
  "CHATS:WRITE",
  "LIBRARY:WRITE",
] as const;

/** Intervals.icu expects comma-separated scopes, e.g. ACTIVITY:WRITE,WELLNESS:READ */
export function normalizeIntervalsScopes(scopes: string) {
  const parts = scopes
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const writePrefixes = new Set(
    parts
      .map((part) => {
        const match = part.match(/^([^:]+):WRITE$/);
        return match?.[1];
      })
      .filter((prefix): prefix is string => Boolean(prefix)),
  );

  const normalized: string[] = [];
  for (const part of parts) {
    const readMatch = part.match(/^([^:]+):READ$/);
    if (readMatch && writePrefixes.has(readMatch[1])) {
      continue;
    }
    if (!normalized.includes(part)) {
      normalized.push(part);
    }
  }

  return normalized.join(",");
}

export function getIntervalsConfig() {
  const clientId = process.env.INTERVALS_CLIENT_ID;
  const clientSecret = process.env.INTERVALS_CLIENT_SECRET;
  const baseUrl = process.env.BETTER_AUTH_URL?.replace(/\/$/, "");
  const redirectUri =
    process.env.INTERVALS_REDIRECT_URI ??
    (baseUrl ? `${baseUrl}/api/integrations/intervals/callback` : undefined);

  if (!clientId || !clientSecret || !redirectUri) {
    return null;
  }

  return {
    clientId,
    clientSecret,
    redirectUri,
    authorizeUrl: "https://intervals.icu/oauth/authorize",
    // Intervals.icu documents form POST to /api/oauth/token (not /api/v1/oauth/token).
    tokenUrl: "https://intervals.icu/api/oauth/token",
    apiBaseUrl: "https://intervals.icu/api/v1",
    scopes: normalizeIntervalsScopes(
      process.env.INTERVALS_SCOPES ?? DEFAULT_SCOPES.join(","),
    ),
  };
}

export function requireIntervalsConfig() {
  const config = getIntervalsConfig();
  if (!config) {
    throw new Error(
      "Intervals.icu OAuth is not configured. Set INTERVALS_CLIENT_ID, INTERVALS_CLIENT_SECRET, and BETTER_AUTH_URL (or INTERVALS_REDIRECT_URI).",
    );
  }
  return config;
}
