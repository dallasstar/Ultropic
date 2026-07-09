# Ultropic

Ultropic is a Singapore-first adaptive running coach for serious runners. It
connects to a runner's watch through Intervals.icu, builds and maintains
training plans from the runner's goals and recent history, sends structured
workouts back to the device ecosystem, and uses an in-app coach to handle the
messy middle: missed runs, fatigue, travel, added races, no-run windows, and
plan rebuilds.

The app is a Next.js web service with Better Auth email/password authentication,
optional Google/Apple social login, PostgreSQL persistence, OpenAI-assisted
planning and coaching, Stripe web subscriptions, Apple App Store subscriptions
for the iOS shell, and Render-hosted staging/production deployments.

## What Is In This Repo

- `src/app` - Next.js App Router pages and API routes.
- `src/lib` - domain logic for auth, billing, Intervals.icu sync, coaching,
  training plans, routes, email, mobile entitlement, and dashboard state.
- `migrations` - idempotent SQL migrations applied by `npm run db:migrate`.
- `scripts` - migration runner, DB smoke tests, OpenAI vector-store tooling,
  screenshot generation, cron entry points, and route-data builders.
- `content/marketing` - MDX/frontmatter-backed marketing pages and copy.
- `public/marketing` - product and scenario screenshots used by the marketing
  site.
- `data/routes-src` - curated Singapore route inputs: GPX, GeoJSON, and the
  curation spreadsheet.
- `src/data/routes.json` - generated route asset consumed by the app.
- `ios/Ultropic` - thin SwiftUI/WKWebView iOS shell and StoreKit setup notes.
- `render.yaml` - documented Render desired state for staging and production.

## Core Product Areas

- Auth and accounts: Better Auth email/password, optional Google and Apple
  social sign-in, account linking, and account deletion cleanup.
- Onboarding and dashboard: runner profile, country/timezone, training goals,
  race calendar, readiness inputs, plan mode, and billing status.
- Watch sync: Intervals.icu OAuth, token refresh, activity/wellness/calendar
  reads, structured workout/calendar writes, and inbound activity webhooks.
- Training plans: macro plans, week windows, lifecycle advancement, race
  priorities, missed-run matching, feedback generation, and methodology-backed
  plan generation.
- Coach: chat, action links, rescheduling/adaptation tools, weekly check-ins,
  deload/flexible/return-to-run offers, proactive sweeps, and email nudges.
- Billing: 14-day trial, Stripe Checkout/Portal/webhooks for web, App Store IAP
  verification and entitlement syncing for iOS.
- Routes and runs: manual run logging, run/session detail, route matching, and
  curated Singapore route data.
- Marketing: editable MDX copy, generated real-app screenshots, privacy/terms,
  FAQ, and public landing pages.

## Tech Stack

- Next.js 16, React 19, TypeScript
- PostgreSQL via `pg`
- Better Auth
- OpenAI SDK and vector stores
- Intervals.icu OAuth/API/webhooks
- Stripe and Apple App Store Server Library
- Resend email
- Playwright screenshot automation
- Render web services, cron jobs, Postgres, and env groups

## Prerequisites

- Node.js 20 or newer and npm
- PostgreSQL for local development and DB smoke tests
- Optional provider accounts depending on the workflow you are testing:
  Intervals.icu, OpenAI, Stripe, Apple Developer/App Store Connect, Resend,
  Google OAuth, and Apple Sign in.

## Local Setup

Install dependencies:

```bash
npm install
```

Create a local environment file from the checked-in example:

```bash
cp .env.example .env
```

At minimum, set:

```bash
DATABASE_URL="postgresql://user:password@localhost:5432/ultropic"
BETTER_AUTH_SECRET="replace-with-a-long-random-secret"
BETTER_AUTH_URL="http://localhost:3000"
```

Next.js reads `.env` automatically when running the app. CLI scripts only see
variables exported in the shell or provided by the host environment, so export
the core values before running migrations:

```bash
export DATABASE_URL="postgresql://user:password@localhost:5432/ultropic"
export BETTER_AUTH_SECRET="replace-with-a-long-random-secret"
export BETTER_AUTH_URL="http://localhost:3000"
```

Create the Better Auth tables and Ultropic app tables:

```bash
npm run auth:migrate
npm run db:migrate
```

If you want to review Better Auth SQL before applying it:

```bash
npm run auth:generate
```

Start the app:

```bash
npm run dev
```

Open `http://localhost:3000`. The app root redirects signed-in users into the
app and anonymous users to login on app hosts; locally, the marketing home is
available at `/` and the app flows start at `/login`.

## Environment Variables

Required for a basic local app:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. |
| `BETTER_AUTH_SECRET` | Long random secret for Better Auth/session signing. |
| `BETTER_AUTH_URL` | Canonical app URL, such as `http://localhost:3000`. |

Useful app URL override:

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | Public base URL used for links; falls back to `BETTER_AUTH_URL`, then `https://app.ultropic.com`. |

Optional social sign-in:

| Variable | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Enables the Google button when both are present. Register `${BETTER_AUTH_URL}/api/auth/callback/google`. |
| `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET` | Enables the Apple button when both are present. Register `${BETTER_AUTH_URL}/api/auth/callback/apple`. |

Intervals.icu:

| Variable | Purpose |
| --- | --- |
| `INTERVALS_CLIENT_ID`, `INTERVALS_CLIENT_SECRET` | OAuth client credentials. |
| `INTERVALS_REDIRECT_URI` | Optional override; defaults to `${BETTER_AUTH_URL}/api/integrations/intervals/callback`. |
| `INTERVALS_SCOPES` | Optional comma-separated scopes. Defaults to `ACTIVITY:WRITE,WELLNESS:READ,CALENDAR:WRITE,SETTINGS:READ,CHATS:WRITE,LIBRARY:WRITE`. |
| `INTERVALS_WEBHOOK_SECRET` | Shared secret checked on inbound Intervals webhook payloads. |
| `INTERVALS_WEBHOOK_AUTH` | Optional fixed Authorization header for inbound Intervals webhooks. |

OpenAI planning and coaching:

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Enables training-plan and coach generation. |
| `OPENAI_TRAINING_PLAN_MODEL` | Shared default model; code default is `gpt-5.4-mini`. |
| `OPENAI_MODEL_MACRO`, `OPENAI_MODEL_WINDOW`, `OPENAI_MODEL_FEEDBACK`, `OPENAI_MODEL_COACH` | Optional per-surface model overrides. |
| `OPENAI_BOOK_VECTOR_STORE_ID` | Legacy single vector-store fallback, currently used as Koop fallback. |
| `OPENAI_VS_KOOP` | Koop ultrarunning vector store. |
| `OPENAI_VS_PFITZINGER_AM` | Advanced Marathoning vector store. |
| `OPENAI_VS_PFITZINGER_FRR` | Faster Road Racing vector store. |

Stripe web billing:

| Variable | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY` | Stripe API key. |
| `STRIPE_PRICE_MONTHLY` | Monthly recurring price id. |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret for `/api/billing/webhook`. |

Apple App Store subscriptions:

| Variable | Purpose |
| --- | --- |
| `APPLE_BUNDLE_ID` | iOS bundle id, currently `com.ultropic.app`. |
| `APPLE_IAP_PRODUCT_MONTHLY` | Monthly product id, currently `com.ultropic.membership.monthly`. |
| `APPLE_APP_STORE_ISSUER_ID`, `APPLE_APP_STORE_KEY_ID`, `APPLE_APP_STORE_PRIVATE_KEY` | App Store Server API key material. |
| `APPLE_APP_APPLE_ID` | App Store app id, required for production signed-data verification. |
| `APPLE_ROOT_CERTIFICATES_PEM` | Apple root certificates in PEM form. |
| `APPLE_IAP_ENABLE_ONLINE_CHECKS` | Set to `false` only if intentionally disabling online revocation checks. |
| `APPLE_IAP_ALLOW_UNVERIFIED_LOCAL` | Local-only StoreKit escape hatch; never set in production. |

Email and proactive coaching:

| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Enables email sending. Without it, email sends no-op. |
| `EMAIL_FROM` | Sender identity, defaulting to `Ultropic <coach@ultropic.com>`. |
| `PROACTIVE_SWEEP_DISABLED` | Set to `1` to disable the proactive sweep cron body. |

Render/staging:

| Variable | Purpose |
| --- | --- |
| `APP_ENV` | `staging` enables the staging proxy gate; production/local leave it inert. |
| `STAGING_USER`, `STAGING_PASSWORD` | Required Basic Auth credentials when `APP_ENV=staging`. |

Account deletion:

| Variable | Purpose |
| --- | --- |
| `ACCOUNT_HASH_PEPPER` | Optional pepper for deletion tombstones; falls back to `BETTER_AUTH_SECRET`. |

Screenshot and test tooling:

| Variable | Purpose |
| --- | --- |
| `TEST_DATABASE_URL` | Disposable DB for `npm run test:db`; the runner drops and recreates `public`. |
| `SCREENSHOT_DATABASE_URL` | Disposable local DB for screenshot scripts. |
| `SCREENSHOT_BASE_URL` | Local URL for screenshot capture, default `http://127.0.0.1:3310`. |
| `ULTROPIC_SCREENSHOT_MODE` | Internal flag used by screenshot scripts to suppress background work. |

## NPM Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the Next.js development server. |
| `npm run build` | Builds the production Next.js app. |
| `npm start` | Starts the built app with `next start`. |
| `npm run lint` | Runs ESLint over the repo. |
| `npm run typecheck` | Runs TypeScript with `--noEmit`. |
| `npm run auth:generate` | Generates Better Auth SQL for review. |
| `npm run auth:migrate` | Applies Better Auth schema migrations. |
| `npm run db:migrate` | Applies app SQL migrations from `migrations/` using `schema_migrations`. |
| `npm run test:db` | Runs the destructive DB smoke suite against a disposable database. |
| `npm run screenshots:scenario` | Seeds a synthetic screenshot scenario. |
| `npm run screenshots:capture` | Captures screenshots for a scenario from a running local app. |
| `npm run screenshots:all` | Resets the screenshot DB, builds/starts local production, seeds, and captures. |
| `npm run send-trial-emails` | Runs the trial-email cron job body once. |
| `npm run proactive-sweep` | Runs the proactive coach sweep once. |

## Database And Migrations

Run both migration layers before expecting signup, login, billing, training
plans, or Intervals linking to work:

```bash
npm run auth:migrate
npm run db:migrate
```

`scripts/run-migrations.mjs` applies SQL files in lexical order and records each
applied filename in `schema_migrations`. Migration files are intended to be
idempotent, but new work should still be added as a new numbered file rather
than editing an already-applied migration.

The DB smoke suite is intentionally destructive:

```bash
TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:5432/ultropic_test" npm run test:db
```

It drops and recreates the `public` schema, runs the same auth/app migrations
used in deploys, seeds representative data, and runs Node's test runner over
`scripts/test-db/smoke.test.ts`. Never point it at staging or production.

## Intervals.icu OAuth And Webhooks

Signed-in users can link Intervals.icu from the dashboard/settings flow.

The OAuth flow is:

1. Ultropic redirects to `https://intervals.icu/oauth/authorize`.
2. Intervals.icu redirects back to `/api/integrations/intervals/callback`.
3. Ultropic exchanges the code at `https://intervals.icu/api/oauth/token`.
4. Access/refresh tokens are stored in PostgreSQL and refreshed before expiry.

Default scopes are comma-separated. `WRITE` implies `READ`, so do not request
both for the same scope. If scopes change after users have linked, those users
must relink to grant the new permissions.

Inbound activity webhooks land at `/api/integrations/intervals/webhook`. The
route checks `INTERVALS_WEBHOOK_SECRET` from the payload and optionally
`INTERVALS_WEBHOOK_AUTH` from the Authorization header.

Register redirect URIs per environment, for example:

```text
https://app.ultropic.com/api/integrations/intervals/callback
https://app-staging.ultropic.com/api/integrations/intervals/callback
http://localhost:3000/api/integrations/intervals/callback
```

## OpenAI Vector Stores

Training methodology retrieval is split by book so a road plan cannot silently
pull ultra-specific material. The current book keys are:

- `OPENAI_VS_KOOP`
- `OPENAI_VS_PFITZINGER_AM`
- `OPENAI_VS_PFITZINGER_FRR`

Utility scripts:

```bash
node scripts/upload-vector-stores.mjs --dry-run
OPENAI_API_KEY="sk-..." node scripts/upload-vector-stores.mjs
OPENAI_API_KEY="sk-..." node scripts/check-vector-store.mjs <store_id>
```

The upload script reads extracted text from `/tmp/KOOP.txt`, `/tmp/AM.txt`, and
`/tmp/FRR.txt` unless `KOOP_TXT`, `AM_TXT`, or `FRR_TXT` override those paths.
Regenerate extracted text with `scripts/pdf-to-text.mjs` and
`scripts/epub-to-text.mjs` when needed.

## Billing

Web subscriptions use Stripe:

- Checkout starts at `/api/billing/checkout`.
- Portal sessions start at `/api/billing/portal`.
- Stripe webhooks land at `/api/billing/webhook`.
- If Stripe keys or the monthly price are missing, billing routes fail closed
  instead of showing unusable payment controls.

iOS subscriptions use the SwiftUI shell and App Store Server APIs:

- The iOS app sends StoreKit transactions to `/api/mobile/apple/transactions`.
- App Store Server Notifications land at `/api/mobile/apple/notifications`.
- The mobile shell refreshes access through `/api/mobile/entitlement`.
- The native app sets a `UltropicIOS/1` user-agent token so the web app can show
  App Store purchase controls instead of Stripe controls.

See `ios/Ultropic/README.md` for App Store Connect setup, sandbox testing, and
backend contract details.

## Email And Proactive Jobs

Email is sent through Resend when `RESEND_API_KEY` is present. Without it,
`sendEmail` returns `false` and callers continue without sending.

Render runs two cron jobs per environment:

- `ultropic-trial-emails` / `ultropic-staging-trial-emails` daily at `00:30`
  UTC, which is 08:30 Singapore time.
- `ultropic-proactive-sweep` / `ultropic-staging-proactive-sweep` hourly.

The proactive sweep posts eligible coach offers/check-ins and sends at most one
local-day email nudge per user. Set `PROACTIVE_SWEEP_DISABLED=1` as a kill
switch for the job body.

## Routes Data

Curated route inputs live under `data/routes-src`. Rebuild the generated route
asset when GPX, GeoJSON, or spreadsheet curation changes:

```bash
node scripts/build-routes.mjs
```

The builder writes:

- `src/data/routes.json`
- `data/routes-summary.md`

Elevation lookup uses Open Topo Data and caches responses in
`data/routes-src/.elevation-cache.json`. The cache keeps reruns fast and avoids
re-querying unchanged points.

## Marketing And Screenshots

Marketing copy is edited in `content/marketing/*.mdx`. The home page frontmatter
in `content/marketing/home.mdx` controls hero copy, trust text, comparison rows,
pricing copy, and optional product screenshots.

Static marketing images live in `public/marketing`. See
`public/marketing/README.md` for image conventions.

The screenshot lab generates real app screenshots from local synthetic data. See
`scripts/screenshots/README.md` for the full workflow. Common commands:

```bash
npm run screenshots:scenario -- months-improving-missed-days
npm run screenshots:capture -- months-improving-missed-days
npm run screenshots:all -- months-improving-missed-days
```

The screenshot scripts refuse to reset databases whose host is not local or
whose name looks like production/staging.

## Render Deployment

`render.yaml` documents the desired infrastructure for both environments:

- Production web service: `ultropic`
- Production Postgres: `ultropic-db`
- Production cron jobs: `ultropic-trial-emails`,
  `ultropic-proactive-sweep`
- Staging web service: `ultropic-staging`
- Staging Postgres: `ultropic-staging-db`
- Staging cron jobs: `ultropic-staging-trial-emails`,
  `ultropic-staging-proactive-sweep`

Important deployment details:

- Production services already exist and were created by hand. Treat
  `render.yaml` as desired-state documentation unless/until production is
  deliberately adopted under the Blueprint.
- `main` auto-deploys to staging.
- `production` deploys to production; promote by merging `main` into
  `production`.
- Web services build with `npm ci && npm run build`.
- Web services run pre-deploy migrations with
  `npm run auth:migrate && npm run db:migrate`.
- Web services start with `npm start`.
- Staging uses `APP_ENV=staging`, Basic Auth via `STAGING_USER` /
  `STAGING_PASSWORD`, and `X-Robots-Tag: noindex, nofollow`.
- Stripe, Apple, Intervals webhook, and coach unsubscribe endpoints bypass the
  staging Basic Auth gate because they are secured by webhook signatures,
  shared secrets, or HMAC tokens.
- All secrets in `render.yaml` are `sync: false`; set real values in Render env
  groups, never in source control.

Current app domains:

```text
https://app.ultropic.com
https://app-staging.ultropic.com
```

## iOS App

The iOS project at `ios/Ultropic` is a thin SwiftUI shell around the web app.
Open `ios/Ultropic/Ultropic.xcodeproj` in Xcode, set the development team, and
use `Ultropic/Config/Local.storekit` for local StoreKit testing.

Read `ios/Ultropic/README.md` before App Store testing. It covers bundle id,
App Store Connect setup, subscription product ids, server notification URLs,
required Render secrets, and reviewer-account preparation.

## Safe Defaults And Gotchas

- Never commit real `.env` files or provider secrets.
- Do not run `npm run test:db` against any real database; it drops `public`.
- Use test Stripe keys on staging and live Stripe keys only on production.
- `APP_ENV=staging` blocks all non-open paths unless staging Basic Auth is
  configured. Missing staging credentials fail closed with `503`.
- OpenAI vector-store ids are intentionally separated per methodology. Missing
  road-book stores fail closed rather than falling back to an unrelated book.
- `RESEND_API_KEY` omitted means emails no-op, which is intentional for staging
  unless email testing is deliberate.
- Local StoreKit unverified transaction decoding is only for development; never
  set `APPLE_IAP_ALLOW_UNVERIFIED_LOCAL=1` in production.
