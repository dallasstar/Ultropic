import { join } from "node:path";

import { chromium, type Browser } from "playwright";

import { ensureOutputDir, getScreenshotEnv, waitForHttp } from "./common";
import { getScenario } from "./scenarios";

const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1440, height: 1100 },
} as const;

async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ channel: "chrome" });
  } catch {
    return chromium.launch();
  }
}

export async function captureScenario(scenarioId: string) {
  const scenario = getScenario(scenarioId);
  const env = getScreenshotEnv();
  const outDir = await ensureOutputDir(
    "public",
    "marketing",
    "scenarios",
    scenario.id,
  );
  const baseUrl = env.baseUrl.replace(/\/$/, "");

  await waitForHttp(`${baseUrl}/login`);

  const browser = await launchBrowser();
  try {
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: viewportName === "mobile" ? 2 : 1,
      });
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        const isLocal =
          ["127.0.0.1", "localhost"].includes(url.hostname) ||
          url.protocol === "data:" ||
          url.protocol === "blob:";
        if (isLocal) {
          await route.continue();
        } else {
          await route.abort();
        }
      });

      const page = await context.newPage();
      await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded" });
      await page.locator('input[type="email"]').fill(scenario.user.email);
      await page.locator('input[type="password"]').fill(scenario.user.password);
      await page.locator('form button[type="submit"]').click();
      await page.waitForURL("**/today", { timeout: 20_000 });

      for (const target of scenario.captures) {
        await page.goto(`${baseUrl}${target.path}`, {
          waitUntil: "domcontentloaded",
        });
        const locator = page.locator(target.selector).first();
        await locator.waitFor({ state: "visible", timeout: 20_000 });
        const outputPath = join(outDir, `${target.name}-${viewportName}.png`);
        if (viewportName === "mobile") {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({
            path: outputPath,
            animations: "disabled",
          });
        } else {
          await locator.screenshot({
            path: outputPath,
            animations: "disabled",
          });
        }
        console.log(`✓ ${outputPath}`);
      }

      await context.close();
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const scenarioId = process.argv[2] ?? "months-improving-missed-days";
  captureScenario(scenarioId).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
