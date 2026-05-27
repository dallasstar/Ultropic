import {
  getConnectionByUserId,
  toPublicConnection,
} from "@/lib/intervals/connections";
import { requireSession } from "@/lib/session";

import SettingsClient from "./settings-client";

const ERROR_MESSAGES: Record<string, string> = {
  linked: "Your Intervals.icu account is now linked.",
  linked_limited:
    "Your Intervals.icu account is linked. Automatic token refresh was not granted, so you may need to relink after about 8 hours.",
  access_denied: "Intervals.icu access was not granted.",
  intervals_not_configured:
    "Intervals.icu OAuth is not configured on this environment yet.",
  invalid_state: "The OAuth request expired or was invalid. Please try again.",
  missing_code: "Intervals.icu did not return an authorization code.",
  link_failed: "We could not complete the Intervals.icu link. Please try again.",
  oauth_failed: "Intervals.icu returned an OAuth error.",
};

function getInitialMessage(searchParams: {
  success?: string;
  error?: string;
}) {
  if (searchParams.success === "linked" || searchParams.success === "linked_limited") {
    return {
      type: "success" as const,
      text: ERROR_MESSAGES[searchParams.success] ?? ERROR_MESSAGES.linked,
    };
  }

  if (searchParams.error) {
    return {
      type: "error" as const,
      text:
        ERROR_MESSAGES[searchParams.error] ??
        "Something went wrong while connecting Intervals.icu.",
    };
  }

  return null;
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ success?: string; error?: string }>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const initialMessage = getInitialMessage(params);
  const connection = await getConnectionByUserId(session.user.id);
  const initialStatus = toPublicConnection(connection);

  return (
    <SettingsClient
      initialMessage={initialMessage}
      initialStatus={initialStatus}
    />
  );
}
