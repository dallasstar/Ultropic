import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";

import {
  cleanupExternalAccounts,
  sendAccountDeletionEmail,
} from "@/lib/auth-account";
import { pool } from "@/lib/db";

// Social providers light up only when their credentials are present, so a
// half-configured environment never renders a dead button or 500s on callback.
// Redirect URIs to register: ${BETTER_AUTH_URL}/api/auth/callback/{google,apple}
const googleConfigured = Boolean(
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET,
);
const appleConfigured = Boolean(
  process.env.APPLE_CLIENT_ID && process.env.APPLE_CLIENT_SECRET,
);

// Read by the login page (server) to render only the buttons that will work.
export const socialProvidersEnabled = {
  google: googleConfigured,
  apple: appleConfigured,
};

// Google and Apple both return verified emails, so it's safe to auto-link a
// social login to an existing email/password account with the same address.
// Local password accounts are not email-verified today, so let the trusted
// provider's verified email claim the matching account.
const trustedProviders: ("google" | "apple")[] = [];
if (googleConfigured) trustedProviders.push("google");
if (appleConfigured) trustedProviders.push("apple");

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: pool,
  emailAndPassword: {
    enabled: true,
  },
  socialProviders: {
    ...(googleConfigured
      ? {
          google: {
            clientId: process.env.GOOGLE_CLIENT_ID as string,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
            disableImplicitSignUp: true,
          },
        }
      : {}),
    ...(appleConfigured
      ? {
          apple: {
            clientId: process.env.APPLE_CLIENT_ID as string,
            clientSecret: process.env.APPLE_CLIENT_SECRET as string,
            disableImplicitSignUp: true,
          },
        }
      : {}),
  },
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders,
      requireLocalEmailVerified: false,
    },
  },
  user: {
    deleteUser: {
      enabled: true,
      // Confirm by emailed link — works for email and social accounts alike,
      // and proves ownership without a password.
      sendDeleteAccountVerification: async ({ user, url }) => {
        await sendAccountDeletionEmail(user.email, user.name, url);
      },
      // Best-effort external cleanup (Stripe) + write the 6-month tombstone
      // before the row is removed; every app table then cascades via its
      // ON DELETE CASCADE foreign key to user.
      beforeDelete: async (user) => {
        await cleanupExternalAccounts(user.id, user.email);
      },
    },
  },
  plugins: [nextCookies()],
});
