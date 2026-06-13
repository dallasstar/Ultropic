import { Suspense } from "react";

import { socialProvidersEnabled } from "@/lib/auth";

import LoginClient from "./login-client";

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginClient providers={socialProvidersEnabled} />
    </Suspense>
  );
}
