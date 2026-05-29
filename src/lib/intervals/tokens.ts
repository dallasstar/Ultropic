import { requireIntervalsConfig } from "@/lib/intervals/config";

export type IntervalsAthleteSummary = {
  id: string;
  name?: string;
};

export type IntervalsTokenResponse = {
  access_token: string;
  refresh_token: string | null;
  expires_in: number;
  token_type?: string;
  scope?: string;
  athlete?: IntervalsAthleteSummary;
};

export type IntervalsAthlete = IntervalsAthleteSummary & {
  email?: string;
};

// Intervals.icu long-lived tokens omit `expires_in`. When it is absent we
// treat the token as effectively non-expiring rather than fabricating a short
// expiry that would make us reject a perfectly valid token later.
const DEFAULT_EXPIRES_IN_SECONDS = 10 * 365 * 24 * 60 * 60;

type TokenEndpoint = {
  url: string;
  body: Record<string, string>;
};

async function requestToken(endpoint: TokenEndpoint) {
  const isJson = endpoint.url.includes("/api/v1/oauth/token");
  const response = await fetch(endpoint.url, {
    method: "POST",
    headers: isJson
      ? { "Content-Type": "application/json", Accept: "application/json" }
      : {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
    body: isJson
      ? JSON.stringify(endpoint.body)
      : new URLSearchParams(endpoint.body).toString(),
  });

  const payload = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (!response.ok) {
    const message =
      (typeof payload?.message === "string" && payload.message) ||
      (typeof payload?.error === "string" && payload.error) ||
      `Intervals token request failed (${response.status})`;
    throw new Error(message);
  }

  return payload;
}

function normalizeTokenResponse(payload: Record<string, unknown> | null) {
  if (!payload || typeof payload !== "object" || !("access_token" in payload)) {
    throw new Error("Intervals token response was missing access_token.");
  }

  const accessToken = String(payload.access_token);
  const refreshToken =
    typeof payload.refresh_token === "string" && payload.refresh_token.length > 0
      ? payload.refresh_token
      : null;

  let expiresIn = DEFAULT_EXPIRES_IN_SECONDS;
  if (typeof payload.expires_in === "number") {
    expiresIn = payload.expires_in;
  } else if (typeof payload.expires_in === "string") {
    const parsed = Number.parseInt(payload.expires_in, 10);
    if (!Number.isNaN(parsed)) {
      expiresIn = parsed;
    }
  }

  let athlete: IntervalsAthleteSummary | undefined;
  if (
    payload.athlete &&
    typeof payload.athlete === "object" &&
    "id" in payload.athlete
  ) {
    const athletePayload = payload.athlete as Record<string, unknown>;
    athlete = {
      id: String(athletePayload.id),
      name:
        typeof athletePayload.name === "string"
          ? athletePayload.name
          : undefined,
    };
  }

  if (!refreshToken) {
    console.warn(
      "[Intervals OAuth] Token response missing refresh_token; keys:",
      Object.keys(payload).join(", "),
    );
  }

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: expiresIn,
    token_type:
      typeof payload.token_type === "string" ? payload.token_type : undefined,
    scope: typeof payload.scope === "string" ? payload.scope : undefined,
    athlete,
  } satisfies IntervalsTokenResponse;
}

async function postToken(body: Record<string, string>) {
  const config = requireIntervalsConfig();
  const endpoints: TokenEndpoint[] = [
    { url: "https://intervals.icu/api/v1/oauth/token", body },
    { url: config.tokenUrl, body },
  ];

  let lastError: Error | null = null;
  let bestWithoutRefresh: IntervalsTokenResponse | null = null;

  for (const endpoint of endpoints) {
    try {
      const payload = await requestToken(endpoint);
      const normalized = normalizeTokenResponse(payload);
      if (normalized.refresh_token) {
        return normalized;
      }
      if (!bestWithoutRefresh) {
        bestWithoutRefresh = normalized;
      }
    } catch (error) {
      lastError =
        error instanceof Error
          ? error
          : new Error("Intervals token request failed.");
    }
  }

  if (bestWithoutRefresh) {
    return bestWithoutRefresh;
  }

  throw lastError ?? new Error("Intervals token request failed.");
}

export function buildAuthorizeUrl(state: string) {
  const config = requireIntervalsConfig();
  const url = new URL(config.authorizeUrl);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", config.scopes);
  url.searchParams.set("state", state);
  return url.toString();
}

export async function exchangeAuthorizationCode(code: string) {
  const config = requireIntervalsConfig();
  return postToken({
    grant_type: "authorization_code",
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
  });
}

export async function refreshAccessToken(refreshToken: string) {
  if (!refreshToken) {
    throw new Error(
      "No Intervals refresh token is stored. Please relink your Intervals.icu account.",
    );
  }

  const config = requireIntervalsConfig();
  return postToken({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });
}

export async function fetchAuthenticatedAthlete(accessToken: string) {
  const config = requireIntervalsConfig();
  const candidatePaths = [
    `${config.apiBaseUrl}/athlete/0`,
    `${config.apiBaseUrl}/athlete/me`,
  ];

  let lastError: Error | null = null;

  for (const path of candidatePaths) {
    try {
      const response = await fetch(path, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      });

      const payload = (await response.json().catch(() => null)) as
        | IntervalsAthlete
        | { message?: string };

      if (!response.ok) {
        const message =
          payload && "message" in payload && payload.message
            ? payload.message
            : `Failed to load Intervals athlete (${response.status})`;
        lastError = new Error(message);
        continue;
      }

      if (!payload || typeof payload !== "object" || !("id" in payload)) {
        lastError = new Error("Intervals athlete response was invalid.");
        continue;
      }

      return payload as IntervalsAthlete;
    } catch (error) {
      lastError =
        error instanceof Error
          ? error
          : new Error("Failed to load Intervals athlete.");
    }
  }

  throw lastError ?? new Error("Failed to load Intervals athlete.");
}

export function resolveAthleteId(
  tokens: IntervalsTokenResponse,
  athlete?: IntervalsAthlete,
) {
  if (athlete?.id) {
    return String(athlete.id);
  }
  if (tokens.athlete?.id) {
    return String(tokens.athlete.id);
  }
  throw new Error("Could not determine Intervals athlete id from OAuth response.");
}

export function expiresAtFromToken(expiresInSeconds: number) {
  return new Date(Date.now() + expiresInSeconds * 1000);
}
