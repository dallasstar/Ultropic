import {
  getScreenshotEnv,
  resetPublicSchema,
  runChecked,
  toProcessEnv,
  withPool,
} from "./common";
import { getScenario } from "./scenarios";

export async function seedScenario(scenarioId: string) {
  const scenario = getScenario(scenarioId);
  const env = getScreenshotEnv();
  const processEnv = toProcessEnv(env);

  console.log(`Screenshot scenario: ${scenario.id}`);
  console.log(`Database: ${env.databaseUrl.replace(/:\/\/[^@]*@/, "://***@")}`);

  await resetPublicSchema(env.databaseUrl);
  runChecked("Better Auth migration", "npm", ["run", "auth:migrate"], {
    env: processEnv,
  });
  runChecked("App migrations", "npm", ["run", "db:migrate"], {
    env: processEnv,
  });

  Object.assign(process.env, {
    DATABASE_URL: env.databaseUrl,
    BETTER_AUTH_URL: env.baseUrl,
    BETTER_AUTH_SECRET: env.authSecret,
    NODE_ENV: "test",
    ULTROPIC_SCREENSHOT_MODE: "true",
  });

  const { auth } = await import("@/lib/auth");
  const created = await auth.api.signUpEmail({
    body: {
      name: scenario.user.name,
      email: scenario.user.email,
      password: scenario.user.password,
      rememberMe: true,
    },
    headers: new Headers({
      origin: env.baseUrl,
      host: new URL(env.baseUrl).host,
    }),
  });

  await withPool(env.databaseUrl, async (pool) => {
    await scenario.seed(pool, created.user.id);
  });

  console.log(`✓ Seeded ${scenario.id} for ${scenario.user.email}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const scenarioId = process.argv[2] ?? "months-improving-missed-days";
  seedScenario(scenarioId).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
