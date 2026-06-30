# Ultropic

Ultropic is a Next.js web service with Better Auth email/password
authentication.

## Local Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create `.env` from `.env.example` and set:

   ```bash
   DATABASE_URL="postgresql://user:password@host:5432/database"
   BETTER_AUTH_SECRET="a-long-random-secret"
   BETTER_AUTH_URL="http://localhost:3000"
   ```

3. Create the Better Auth tables and Ultropic app tables:

   ```bash
   npm run auth:migrate
   npm run db:migrate
   ```

   If you prefer reviewing SQL before applying it, run:

   ```bash
   npm run auth:generate
   ```

4. Start the app:

   ```bash
   npm run dev
   ```

## Render Notes

- Set `DATABASE_URL` to a persistent Postgres database. Do not use a local file
  database on Render because the filesystem is ephemeral.
- Set `BETTER_AUTH_SECRET` to a strong random value.
- Set `BETTER_AUTH_URL` to your deployed service URL, for example
  `https://ultropic.com`.
- Set `INTERVALS_CLIENT_ID` and `INTERVALS_CLIENT_SECRET` from your Intervals.icu
  app registration.
- Set `OPENAI_API_KEY` to an OpenAI API key. The app reads this server-side only
  and does not expose it to the browser.
- Set `OPENAI_BOOK_VECTOR_STORE_ID` to the OpenAI vector store that contains the
  coaching reference material used when generating training plans.
- Optionally set `OPENAI_TRAINING_PLAN_MODEL` to override the model used for
  training plan generation.
- For iOS App Store subscriptions, set `APPLE_BUNDLE_ID`,
  `APPLE_IAP_PRODUCT_MONTHLY`, `APPLE_APP_STORE_ISSUER_ID`,
  `APPLE_APP_STORE_KEY_ID`, `APPLE_APP_STORE_PRIVATE_KEY`,
  `APPLE_APP_APPLE_ID`, and `APPLE_ROOT_CERTIFICATES_PEM`. See
  `ios/Ultropic/README.md` for the App Store Connect setup sequence.
- Register this redirect URI with Intervals.icu:
  `https://ultropic.com/api/integrations/intervals/callback`
- Run `npm run auth:migrate` and `npm run db:migrate` against the production
  database before expecting signup/login and account linking to work.
- Add `npm run db:migrate` to your Render pre-deploy command alongside
  `npm run auth:migrate`.

## Intervals.icu OAuth

Signed-in users can link their Intervals.icu account from `/settings`.

The OAuth flow follows the Intervals.icu authorization code flow:

1. Ultropic redirects the signed-in user to `https://intervals.icu/oauth/authorize`
2. Intervals.icu redirects back to `/api/integrations/intervals/callback` with a code
3. Ultropic exchanges the code at `https://intervals.icu/api/v1/oauth/token`
4. Tokens are stored in Postgres and refreshed automatically before expiry

Users can unlink and relink a different Intervals.icu account from Settings at any time.

Default OAuth scopes request write access where needed (activities, calendar,
chats, library) and read-only access elsewhere. Intervals.icu rejects duplicate
READ+WRITE pairs for the same scope because WRITE already implies READ. Scopes are
comma-separated. If you change scopes in production, users must relink to grant the
new permissions.
