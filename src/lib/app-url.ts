export function configuredAppUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.BETTER_AUTH_URL ??
    "https://app.ultropic.com"
  ).replace(/\/$/, "");
}

export function appUrl(path = ""): string {
  if (!path) {
    return configuredAppUrl();
  }
  return `${configuredAppUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}
