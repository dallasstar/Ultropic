// Tamper-proof unsubscribe tokens for notification emails. A token is
// "<base64url(userId)>.<hmac>", signed with BETTER_AUTH_SECRET — so the
// one-click unsubscribe link can identify the user WITHOUT exposing their id or
// needing a login, and can't be forged to unsubscribe someone else.

import { createHmac, timingSafeEqual } from "node:crypto";

function secret(): string {
  // Sign with the app secret. Fall back to a fixed dev pepper (never an empty
  // key, which would be a trivially-forgeable MAC) so local/test runs work; prod
  // always sets BETTER_AUTH_SECRET (better-auth itself requires it).
  return process.env.BETTER_AUTH_SECRET || "ultropic-dev-unsub-pepper";
}

function sign(userId: string): string {
  return createHmac("sha256", secret()).update(userId).digest("base64url");
}

export function signUnsubToken(userId: string): string {
  const encId = Buffer.from(userId).toString("base64url");
  return `${encId}.${sign(userId)}`;
}

/** Returns the userId iff the token is valid, else null. */
export function verifyUnsubToken(token: string): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const encId = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  let userId: string;
  try {
    userId = Buffer.from(encId, "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (!userId) return null;
  const expected = sign(userId);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  return timingSafeEqual(a, b) ? userId : null;
}
