import { captureScenario } from "./capture";
import {
  buildScreenshotApp,
  getScreenshotEnv,
  startAppServer,
  waitForHttp,
} from "./common";
import { seedScenario } from "./scenario";

async function runAll(scenarioId: string) {
  await seedScenario(scenarioId);

  const env = getScreenshotEnv();
  buildScreenshotApp(env);
  const server = startAppServer(env);
  const stopServer = () => {
    if (!server.killed) server.kill("SIGTERM");
  };

  try {
    await waitForHttp(`${env.baseUrl.replace(/\/$/, "")}/login`, 90_000);
    await captureScenario(scenarioId);
  } finally {
    stopServer();
  }
}

const scenarioId = process.argv[2] ?? "months-improving-missed-days";
runAll(scenarioId).catch((error) => {
  console.error(error);
  process.exit(1);
});
