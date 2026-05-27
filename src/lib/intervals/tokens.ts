import { requireIntervalsConfig } from "@/lib/intervals/config";

export type IntervalsTokenResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type?: string;
  scope?: string;
};

export type IntervalsAthlete = {
  id: string;
  name?: string;
  email?: string;
};

async function postToken(body: Record<string, string>) {
  const config = requireIntervalsConfig();
  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const payload = (await response.json().catch(() => null)) as
    | IntervalsTokenResponse
    | { error?: string; message?: string };

  if (!response.ok) {
    const message =
      payload && "message" in payload && payload.message
        ? payload.message
        : payload && "error" in payload && payload.error
          ? payload.error
          : `Intervals token request failed (${response.status})`;
    throw new Error(message);
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    !("access_token" in payload) ||
    !("refresh_token" in payload) ||
    !("expires_in" in payload)
  ) {
    throw new Error("Intervals token response was missing required fields.");
  }

  return payload as IntervalsTokenResponse;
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
  const response = await fetch(`${config.apiBaseUrl}/athlete/0`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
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
    throw new Error(message);
  }

  if (!payload || typeof payload !== "object" || !("id" in payload)) {
    throw new Error("Intervals athlete response was invalid.");
  }

  return payload as IntervalsAthlete;
}

export function expiresAtFromToken(expiresInSeconds: number) {
  return new Date(Date.now() + expiresInSeconds * 1000);
}
