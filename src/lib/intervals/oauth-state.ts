import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const STATE_TTL_MS = 10 * 60 * 1000;

type StatePayload = {
  userId: string;
  nonce: string;
  exp: number;
};

function getStateSecret() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required for OAuth state signing.");
  }
  return secret;
}

export function createOAuthState(userId: string) {
  const payload: StatePayload = {
    userId,
    nonce: randomBytes(16).toString("hex"),
    exp: Date.now() + STATE_TTL_MS,
  };
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", getStateSecret())
    .update(data)
    .digest("base64url");
  return `${data}.${signature}`;
}

export function verifyOAuthState(state: string, expectedUserId?: string) {
  const [data, signature] = state.split(".");
  if (!data || !signature) {
    return null;
  }

  const expectedSignature = createHmac("sha256", getStateSecret())
    .update(data)
    .digest("base64url");

  const provided = Buffer.from(signature);
  const expected = Buffer.from(expectedSignature);
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(data, "base64url").toString("utf8"),
    ) as StatePayload;

    if (!payload.userId || !payload.exp || Date.now() > payload.exp) {
      return null;
    }

    if (expectedUserId && payload.userId !== expectedUserId) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}
