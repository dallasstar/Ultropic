const DEFAULT_SCOPES = [
  "ACTIVITY:READ",
  "ACTIVITY:WRITE",
  "WELLNESS:READ",
  "CALENDAR:READ",
  "CALENDAR:WRITE",
  "SETTINGS:READ",
  "CHATS:READ",
  "CHATS:WRITE",
  "LIBRARY:READ",
  "LIBRARY:WRITE",
] as const;

/** Intervals.icu expects comma-separated scopes, e.g. ACTIVITY:READ,WELLNESS:READ */
export function normalizeIntervalsScopes(scopes: string) {
  return scopes
    .split(/[\s,]+/)
    .filter(Boolean)
    .join(",");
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
    tokenUrl: "https://intervals.icu/api/v1/oauth/token",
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
