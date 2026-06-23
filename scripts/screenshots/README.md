# Screenshot Lab

This folder generates real Ultropic app screenshots from local synthetic data.
It is for marketing assets only, and must never point at production or staging.

## Commands

```bash
npm run screenshots:scenario -- months-improving-missed-days
npm run screenshots:capture -- months-improving-missed-days
npm run screenshots:all -- months-improving-missed-days
```

`screenshots:all` resets the local screenshot database, builds and starts a local
Next production server in screenshot mode, signs in as the synthetic user, and
writes PNGs under:

```text
public/marketing/scenarios/<scenario-id>/
```

## Environment

Optional overrides:

```bash
SCREENSHOT_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ultropic_screenshots
SCREENSHOT_BASE_URL=http://127.0.0.1:3310
BETTER_AUTH_SECRET=ultropic-screenshot-secret-that-is-long-enough
```

The scripts refuse to reset any database whose host is not local, or whose name
looks like production/staging.

## Adding A Scenario

Add a new entry in `scenarios.ts` with:

- synthetic login details
- a deterministic `seed(pool, userId)` function
- capture targets with `path`, `selector`, and output `name`

Keep scenario copy neutral until it is explicitly approved for the public site.

Desktop captures crop to the requested app content selector. Phone captures use
a compact 375x667 mobile viewport so fixed app chrome stays in the same place a
user would see it while staying practical for marketing cards.
