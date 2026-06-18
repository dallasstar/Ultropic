import { Resend } from "resend";

let client: Resend | null = null;

function getClient(): Resend {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    throw new Error("RESEND_API_KEY is not set");
  }
  if (!client) {
    client = new Resend(key);
  }
  return client;
}

/** Sender identity — must be on a domain verified in Resend. */
export const EMAIL_FROM =
  process.env.EMAIL_FROM ?? "Ultropic <coach@ultropic.com>";

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

/** Send one email. Returns true on success; no-ops (false) if unconfigured. */
export async function sendEmail(params: {
  to: string;
  subject: string;
  html: string;
  /** Extra SMTP headers, e.g. List-Unsubscribe on notification emails. */
  headers?: Record<string, string>;
}): Promise<boolean> {
  if (!isEmailConfigured()) {
    return false;
  }
  try {
    const { error } = await getClient().emails.send({
      from: EMAIL_FROM,
      to: params.to,
      subject: params.subject,
      html: params.html,
      ...(params.headers ? { headers: params.headers } : {}),
    });
    if (error) {
      console.error("Resend send error", error);
      return false;
    }
    return true;
  } catch (err) {
    console.error("Resend send threw", err);
    return false;
  }
}
