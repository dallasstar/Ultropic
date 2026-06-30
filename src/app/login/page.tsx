import { Suspense } from "react";

import { socialProvidersEnabled } from "@/lib/auth";
import { isIOSAppRequest } from "@/lib/mobile/platform";

import LoginClient from "./login-client";

export default async function LoginPage() {
  const iosApp = await isIOSAppRequest();
  const providers = iosApp
    ? { google: false, apple: socialProvidersEnabled.apple }
    : socialProvidersEnabled;

  return (
    <Suspense fallback={null}>
      <LoginClient providers={providers} iosApp={iosApp} />
    </Suspense>
  );
}
