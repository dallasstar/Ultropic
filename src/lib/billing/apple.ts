import {
  Environment,
  type JWSRenewalInfoDecodedPayload,
  type JWSTransactionDecodedPayload,
  SignedDataVerifier,
  VerificationException,
} from "@apple/app-store-server-library";

import { pool } from "@/lib/db";

export type AppleSubscriptionStatus =
  | "unknown"
  | "active"
  | "grace"
  | "billing_retry"
  | "expired"
  | "revoked"
  | "refunded";

export type AppleAccess = {
  originalTransactionId: string;
  status: AppleSubscriptionStatus;
  expiresAt: string | null;
  graceExpiresAt: string | null;
  hasAccess: boolean;
};

export class AppleIAPConfigError extends Error {}

export class DuplicateAppleSubscriptionError extends Error {
  constructor() {
    super("This App Store subscription is already linked to another Ultropic account.");
  }
}

type AppleIAPConfig = {
  bundleId: string;
  productMonthly: string;
  appAppleId: number | undefined;
  rootCertificates: Buffer[];
  enableOnlineChecks: boolean;
};

type VerificationResult = {
  transaction: JWSTransactionDecodedPayload;
  renewalInfo: JWSRenewalInfoDecodedPayload | null;
  signedTransactionInfo: string;
  signedRenewalInfo: string | null;
};

type NotificationRecord = {
  signedPayload?: string | null;
  notificationType?: string | null;
  notificationSubtype?: string | null;
};

function splitPemCertificates(value: string): Buffer[] {
  const matches = value.match(
    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
  );
  return (matches ?? [])
    .map((pem) =>
      pem
        .replace(/-----BEGIN CERTIFICATE-----/g, "")
        .replace(/-----END CERTIFICATE-----/g, "")
        .replace(/\s+/g, ""),
    )
    .filter(Boolean)
    .map((base64) => Buffer.from(base64, "base64"));
}

function config(): AppleIAPConfig {
  const bundleId = process.env.APPLE_BUNDLE_ID ?? "";
  const productMonthly = configuredProductMonthly();
  const rootPem = process.env.APPLE_ROOT_CERTIFICATES_PEM ?? "";
  const rootCertificates = splitPemCertificates(rootPem);
  if (!bundleId || rootCertificates.length === 0) {
    throw new AppleIAPConfigError(
      "Apple IAP is not configured. Set APPLE_BUNDLE_ID and APPLE_ROOT_CERTIFICATES_PEM.",
    );
  }

  const appAppleIdRaw = process.env.APPLE_APP_APPLE_ID;
  const appAppleId = appAppleIdRaw ? Number(appAppleIdRaw) : undefined;
  return {
    bundleId,
    productMonthly,
    appAppleId: Number.isFinite(appAppleId) ? appAppleId : undefined,
    rootCertificates,
    enableOnlineChecks: process.env.APPLE_IAP_ENABLE_ONLINE_CHECKS !== "false",
  };
}

function configuredProductMonthly() {
  const productMonthly = process.env.APPLE_IAP_PRODUCT_MONTHLY ?? "";
  if (!productMonthly) {
    throw new AppleIAPConfigError(
      "Apple IAP is not configured. Set APPLE_IAP_PRODUCT_MONTHLY.",
    );
  }
  return productMonthly;
}

function decodeJwsPayload<T>(jws: string): T {
  const payload = jws.split(".")[1];
  if (!payload) throw new Error("Invalid signed Apple payload.");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as T;
}

function localUnverifiedAllowed() {
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.APPLE_IAP_ALLOW_UNVERIFIED_LOCAL === "1"
  );
}

function verifiers(c: AppleIAPConfig): SignedDataVerifier[] {
  const out: SignedDataVerifier[] = [];
  if (c.appAppleId) {
    out.push(
      new SignedDataVerifier(
        c.rootCertificates,
        c.enableOnlineChecks,
        Environment.PRODUCTION,
        c.bundleId,
        c.appAppleId,
      ),
    );
  }
  out.push(
    new SignedDataVerifier(
      c.rootCertificates,
      c.enableOnlineChecks,
      Environment.SANDBOX,
      c.bundleId,
    ),
  );
  return out;
}

async function verifyWithFallback<T>(
  signed: string,
  fn: (verifier: SignedDataVerifier) => Promise<T>,
): Promise<T> {
  let c: AppleIAPConfig;
  try {
    c = config();
  } catch (error) {
    if (error instanceof AppleIAPConfigError && localUnverifiedAllowed()) {
      return decodeJwsPayload<T>(signed);
    }
    throw error;
  }
  let lastError: unknown = null;
  for (const verifier of verifiers(c)) {
    try {
      return await fn(verifier);
    } catch (error) {
      if (!(error instanceof VerificationException)) {
        throw error;
      }
      lastError = error;
    }
  }
  if (localUnverifiedAllowed()) {
    return decodeJwsPayload<T>(signed);
  }
  throw lastError instanceof Error ? lastError : new Error("Apple verification failed.");
}

export async function verifyAppleTransaction(
  signedTransactionInfo: string,
  signedRenewalInfo?: string | null,
): Promise<VerificationResult> {
  const transaction = await verifyWithFallback(signedTransactionInfo, (v) =>
    v.verifyAndDecodeTransaction(signedTransactionInfo),
  );
  const renewalInfo = signedRenewalInfo
    ? await verifyWithFallback(signedRenewalInfo, (v) =>
        v.verifyAndDecodeRenewalInfo(signedRenewalInfo),
      )
    : null;
  assertSupportedProduct(transaction);
  return {
    transaction,
    renewalInfo,
    signedTransactionInfo,
    signedRenewalInfo: signedRenewalInfo ?? null,
  };
}

export async function verifyAppleNotification(signedPayload: string) {
  const notification = await verifyWithFallback(signedPayload, (v) =>
    v.verifyAndDecodeNotification(signedPayload),
  );
  const signedTransactionInfo = notification.data?.signedTransactionInfo;
  if (!signedTransactionInfo) {
    return { notification, verified: null };
  }
  const verified = await verifyAppleTransaction(
    signedTransactionInfo,
    notification.data?.signedRenewalInfo ?? null,
  );
  return { notification, verified };
}

function assertSupportedProduct(transaction: JWSTransactionDecodedPayload) {
  const product = configuredProductMonthly();
  if (transaction.productId !== product) {
    throw new Error(`Unsupported Apple product id: ${transaction.productId ?? "unknown"}`);
  }
  if (!transaction.originalTransactionId || !transaction.transactionId) {
    throw new Error("Apple transaction is missing transaction identifiers.");
  }
}

function msToIso(ms: number | null | undefined): string | null {
  return typeof ms === "number" && Number.isFinite(ms)
    ? new Date(ms).toISOString()
    : null;
}

function deriveStatus(
  transaction: JWSTransactionDecodedPayload,
  renewal: JWSRenewalInfoDecodedPayload | null,
  notificationType?: string | null,
): AppleSubscriptionStatus {
  if (notificationType === "REFUND") return "refunded";
  if (transaction.revocationDate) return "revoked";

  const now = Date.now();
  const expires = transaction.expiresDate ?? null;
  if (typeof expires === "number" && expires > now) return "active";

  const grace = renewal?.gracePeriodExpiresDate ?? null;
  if (typeof grace === "number" && grace > now) return "grace";
  if (renewal?.isInBillingRetryPeriod) return "billing_retry";
  if (expires) return "expired";
  return "unknown";
}

async function userIdForAppAccountToken(token: string | null | undefined) {
  if (!token) return null;
  const res = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM user_billing WHERE apple_app_account_token = $1`,
    [token],
  );
  return res.rows[0]?.user_id ?? null;
}

export async function recordAppleSubscription(args: {
  userId?: string | null;
  verified: VerificationResult;
  notification?: NotificationRecord;
}): Promise<{ linked: boolean; userId: string | null; access: AppleAccess | null }> {
  const { transaction, renewalInfo } = args.verified;
  const original = transaction.originalTransactionId;
  const transactionId = transaction.transactionId;
  if (!original || !transactionId) {
    throw new Error("Apple transaction is missing identifiers.");
  }

  const existing = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM apple_subscriptions WHERE original_transaction_id = $1`,
    [original],
  );
  const existingUserId = existing.rows[0]?.user_id ?? null;
  if (args.userId && existingUserId && existingUserId !== args.userId) {
    throw new DuplicateAppleSubscriptionError();
  }

  const token = transaction.appAccountToken ?? renewalInfo?.appAccountToken ?? null;
  const tokenUserId = await userIdForAppAccountToken(token);
  if (existingUserId && tokenUserId && tokenUserId !== existingUserId) {
    throw new DuplicateAppleSubscriptionError();
  }
  if (args.userId && tokenUserId && tokenUserId !== args.userId) {
    throw new DuplicateAppleSubscriptionError();
  }

  const userId = args.userId ?? existingUserId ?? tokenUserId;
  if (!userId) {
    return { linked: false, userId: null, access: null };
  }

  const status = deriveStatus(
    transaction,
    renewalInfo,
    args.notification?.notificationType ?? null,
  );
  await pool.query(
    `INSERT INTO apple_subscriptions (
       original_transaction_id, user_id, app_account_token, product_id,
       environment, status, expires_at, grace_expires_at, revoked_at,
       last_transaction_id, last_notification_type, last_notification_subtype,
       last_signed_transaction, last_signed_renewal_info, last_signed_payload,
       updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now())
     ON CONFLICT (original_transaction_id) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       app_account_token = COALESCE(EXCLUDED.app_account_token, apple_subscriptions.app_account_token),
       product_id = EXCLUDED.product_id,
       environment = EXCLUDED.environment,
       status = EXCLUDED.status,
       expires_at = EXCLUDED.expires_at,
       grace_expires_at = EXCLUDED.grace_expires_at,
       revoked_at = EXCLUDED.revoked_at,
       last_transaction_id = EXCLUDED.last_transaction_id,
       last_notification_type = COALESCE(EXCLUDED.last_notification_type, apple_subscriptions.last_notification_type),
       last_notification_subtype = COALESCE(EXCLUDED.last_notification_subtype, apple_subscriptions.last_notification_subtype),
       last_signed_transaction = EXCLUDED.last_signed_transaction,
       last_signed_renewal_info = COALESCE(EXCLUDED.last_signed_renewal_info, apple_subscriptions.last_signed_renewal_info),
       last_signed_payload = COALESCE(EXCLUDED.last_signed_payload, apple_subscriptions.last_signed_payload),
       updated_at = now()`,
    [
      original,
      userId,
      token,
      transaction.productId,
      transaction.environment ?? "unknown",
      status,
      msToIso(transaction.expiresDate),
      msToIso(renewalInfo?.gracePeriodExpiresDate),
      msToIso(transaction.revocationDate),
      transactionId,
      args.notification?.notificationType ?? null,
      args.notification?.notificationSubtype ?? null,
      args.verified.signedTransactionInfo,
      args.verified.signedRenewalInfo,
      args.notification?.signedPayload ?? null,
    ],
  );

  return {
    linked: true,
    userId,
    access: await getAppleAccess(userId),
  };
}

export async function getAppleAccess(userId: string): Promise<AppleAccess | null> {
  const res = await pool.query<{
    original_transaction_id: string;
    status: AppleSubscriptionStatus;
    expires_at: Date | string | null;
    grace_expires_at: Date | string | null;
  }>(
    `SELECT original_transaction_id, status, expires_at, grace_expires_at
     FROM apple_subscriptions
     WHERE user_id = $1
       AND (
         (status = 'active' AND expires_at > now()) OR
         (status = 'grace' AND grace_expires_at > now())
       )
     ORDER BY COALESCE(grace_expires_at, expires_at) DESC
     LIMIT 1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    originalTransactionId: row.original_transaction_id,
    status: row.status,
    expiresAt: row.expires_at
      ? new Date(row.expires_at).toISOString()
      : null,
    graceExpiresAt: row.grace_expires_at
      ? new Date(row.grace_expires_at).toISOString()
      : null,
    hasAccess: true,
  };
}
