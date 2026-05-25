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

3. Create the Better Auth tables:

   ```bash
   npm run auth:migrate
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
  `https://ultropic.onrender.com`.
- Run `npm run auth:migrate` against the production database before expecting
  signup/login to work.
