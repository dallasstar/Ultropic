import { headers } from "next/headers";

export const IOS_APP_UA_TOKEN = "UltropicIOS/1";

export async function isIOSAppRequest(): Promise<boolean> {
  const h = await headers();
  return h.get("user-agent")?.includes(IOS_APP_UA_TOKEN) ?? false;
}
