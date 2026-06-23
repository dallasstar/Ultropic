# Ultropic — Technical Architecture

*An AI running coach that ingests an athlete's real training data, generates and continuously adapts an individualized plan, and lets the athlete shape that plan through conversation with a tool-using LLM agent.*

Built and maintained solo: ~37,000 lines of TypeScript, deployed in production. This document explains what the system does and how it is engineered. It is written to be read top-to-bottom or skimmed by section.

---

## 1. What Ultropic is

Most "AI coach" apps wrap a chatbot around a generic prompt. Ultropic is the opposite: it is a **deterministic training-engine with a generative layer bolted carefully on top**, and an **agent** that can actually change the athlete's plan — under guardrails that keep the language model from ever making an unsafe decision on its own.

The product loop:

1. An athlete connects their **Intervals.icu** account (a hub that mirrors Garmin/Coros/Strava). Ultropic pulls their real runs and daily physiology.
2. A **deterministic engine** computes a periodized, multi-week training plan — weekly volume, vertical climbing, paces, phases, and taper — grounded in real coaching methodology retrieved from training books.
3. An **LLM coach** writes the human-readable prose, and the athlete **chats** with it. The coach can adjust the plan, reschedule sessions, handle missed runs, manage a race calendar, and more — by calling tools.
4. Plans are pushed **back** to the athlete's watch as structured workouts, and the loop closes: every completed run re-feeds the engine and the coach.

The defining engineering theme — and the reason this is interesting beyond running — is the **separation of a deterministic decision engine from a generative language model**, with a hard guarantee that the LLM proposes but **code decides**. That pattern is the heart of building reliable agents, and it shows up everywhere in this codebase.

---

## 2. System at a glance

### Stack

| Layer | Choice |
|---|---|
| **Framework** | Next.js 16 (App Router) · React 19 · TypeScript 6 (strict) |
| **Rendering** | React Server Components fetch on the server; thin client components render. Zero server actions — all mutations go through API route handlers. |
| **Data** | PostgreSQL via the raw `pg` driver — **no ORM**; ~45 modules write SQL directly against a single shared pool |
| **AI** | OpenAI **Responses API** (streaming + function calling), `file_search` over per-book vector stores, strict JSON-schema structured output |
| **Auth** | Better Auth (email/password + Google/Apple), TEXT user ids, Postgres-backed |
| **Billing** | Stripe (hosted Checkout + Customer Portal + webhooks); reverse 14-day trial |
| **Email** | Resend (transactional, RFC 8058 one-click unsubscribe) |
| **Integration** | Intervals.icu OAuth 2.0 + inbound webhooks (bidirectional) |
| **Hosting** | Render — web + cron services, managed Postgres, infrastructure-as-code (`render.yaml`) |

### Scale

| Metric | Value |
|---|---|
| Application code | ~37,100 lines across ~190 files |
| Coaching/training-plan engine | ~18,600 lines (**~50% of the codebase**) |
| SQL migrations / tables | 47 sequential migrations → 17 tables |
| API route handlers | 29 |
| Agent tools | 10 custom function tools + `file_search` retrieval |
| LLM surfaces | 4 (macro plan · window detailer · feedback · conversational coach), each independently model-configurable |
| RAG vector stores | 3 (one per training methodology) |
| Curated route dataset | 25 paths, 5 hill-repeat climbs, 14 tracks, and an 8,161-node park-connector graph |

### The data round-trip

![Ultropic system architecture: a deterministic engine and a generative coach working over the athlete's real training data, grounded by per-book RAG and syncing bidirectionally with the athlete's watch via Intervals.icu.](Ultropic-Architecture-Diagram.svg)

<details>
<summary>Text version of the diagram</summary>

```
   Athlete's watch                      ULTROPIC  (Next.js 16 · Postgres · Render)
   Garmin / Coros
        │  run            ┌──────────────────────────────────────────────────────────┐
        ▼                 │                                                            │
   Intervals.icu ───sync─▶│  Ingestion ──▶ structure-aware parse (per-lap splits,     │
   (OAuth + webhook)      │  (atomic       max HR, hard-zone time, aerobic decoupling) │
        ▲                 │   throttle)              │                                 │
        │                 │                          ▼                                 │
        │  structured     │  ┌────────────────┐   ┌──────────────────┐                 │
        │  workouts       │  │ DETERMINISTIC  │   │  AGENTIC LLM      │                 │
        └────publish──────│  │ training-plan  │◀─▶│  COACH            │◀── athlete chat │
             (idempotent  │  │ engine (math:  │   │  (Responses API,  │                 │
              calendar)   │  │ volume, vert,  │   │  10 tools +       │──▶ proposes     │
                          │  │ paces, taper)  │   │  file_search)     │    plan edits   │
                          │  └───────┬────────┘   └─────────┬────────┘                 │
                          │          │  RAG (file_search)   │ validated & clamped       │
                          │          ▼                      ▼ by deterministic policy    │
                          │  ┌──────────────────────────────────────────┐               │
                          │  │ 3 per-book OpenAI vector stores           │               │
                          │  │ (Koop ultra · Pfitzinger AM · Pfitz. FRR) │               │
                          │  └──────────────────────────────────────────┘               │
                          └──────────────────────────────────────────────────────────────┘
```

</details>

---

## 3. The agentic coach *(centerpiece)*

The coach is a single ongoing chat thread per athlete, built on the OpenAI **Responses API** with function calling. It is given a large hand-authored system prompt, a freshly-assembled "athlete context" snapshot, and a catalog of **10 tools** plus `file_search`.

### A chat turn, end to end

`POST /api/coach/message` ([src/app/api/coach/message/route.ts](src/app/api/coach/message/route.ts)):

1. **Auth + billing gate.** A lapsed subscriber with a live session is rejected at the API layer (402), not just at the page.
2. **Freshness sync.** A best-effort `syncIntervalsData(…, { maxAgeMs: 60s })` + activity match runs first, so a run uploaded moments ago is already talkable-about. It never blocks the reply if Intervals is slow.
3. **Context assembly (parallel).** `buildCoachContext` builds a token-bounded plain-text snapshot of the athlete from ~10 parallel queries; recent history, optional per-workout focus, and training config are fetched alongside.
4. **Stream pass 1.** `openai.responses.create({ stream: true, tools, tool_choice: "auto" })`. Text deltas stream straight to the client over a `ReadableStream`. A single function call is captured if the model makes one.
5. **Tool dispatch.** The handler runs (see guardrails below) and returns an `output` string.
6. **Stream pass 2.** A second streamed Responses call with `previous_response_id` + a `function_call_output` item, so the model **narrates the result in its own voice**.
7. **Persistence.** The user turn and coach reply are saved **together, only on success** — a failed request never orphans a question with no answer. In the background (`after()`), the athlete's prose is mined for subjective state and durable facts.

Two out-of-band sentinels are multiplexed into the single token stream to ship applied plan-adaptations and an Accept/Dismiss/Undo action card to the client without ever leaking into the visible chat text.

### The tool catalog

| Tool | What it does |
|---|---|
| `set_up_training` | Builds a plan from scratch — conversationally gathered, not a form |
| `update_training` | Changes goal / days / ambition / volume on an existing setup |
| `adjust_plan` | Near-term edits to future, not-yet-completed days |
| `reschedule_workout` | Swaps/moves a session between two days |
| `handle_missed_run` | Responds to a missed run (delay / ease / ask) |
| `ease_or_pause_plan` | Offers to ease or pause for injury / illness / travel / a busy stretch |
| `switch_plan_mode` | Structured ⇄ flexible ("off-ramp") mode |
| `manage_races` | Add / update / remove / complete races on the A/B/C calendar |
| `log_run` | Records a watch-less run against a planned session |
| `set_notifications` | Email + check-in cadence |

Plus `file_search` for grounding in the training books.

### The key invariant: *the LLM proposes, deterministic code decides*

This is the most important design decision in the system, and the one most relevant to building trustworthy agents.

Every plan-mutating tool **re-derives the safe outcome in code** and can reject or downgrade what the model asked for:

- **Missed runs.** The model passes its *read* of the situation (`delay_1_day | ease_plan | ask_runner`). The handler then runs a **deterministic classifier** (`classifyMissedRunDisposition`) that independently scores ambitious-vs-demotivated signals — persona, 14-day adherence, recent subjective state, race proximity — into a recommendation with a confidence score. The model's disposition is honored **only if the classifier is independently confident (≥ 0.5) *and* agrees**; otherwise it clamps to "ask the runner." The model literally cannot fabricate certainty about whether to push or ease a struggling athlete. The system prompt even hands the coach a *flat, pre-resolved instruction* ("call `handle_missed_run` with disposition `delay_1_day`") rather than the scoring rules, so the model is never asked to self-apply a conditional.
- **Plan edits.** `validateAdjustPlanChange` re-checks every change against a book-derived load envelope (rejects weeks that would exceed the computed volume/duration ceiling), a "recovery edit must actually reduce load" rule, supplemental-session and reschedule-intent routing, and a **calendar stress-pattern simulation** that rejects three-hard-days, hard-after-long, back-to-back quality, and zero-rest weeks.
- **Recovery readiness.** `buildRecoveryReadiness` computes a green/amber/red state from injury prose, fatigue scoring, resting-HR/HRV/form deltas, missed-day counts, and taper proximity — and can downgrade an edit independently of what the model wanted.

Every accepted *or rejected* action stores a structured **policy audit** (methodology, phase, load deltas, recovery signals) for traceability.

### Tiered autonomy + one-tap undo

Actions are logged to a `coach_actions` table with a **before-snapshot** and a tier:

- **Tier 1** — applies immediately, but records a before-snapshot so it can be undone in one tap.
- **Tier 2** — a **proposal**: surfaced as an Accept/Dismiss/Undo card; the real mutation only runs when the athlete accepts.

The **Accept/Undo path is a single advisory-locked transaction** ([src/lib/coach/action-resolve.ts](src/lib/coach/action-resolve.ts)) and is the hardest-won piece in the codebase:

- The status flip `proposed → applied` **is** the concurrency claim — only one Accept can win.
- The before-snapshot is captured at **accept time**, not propose time, so a plan that rolled forward between the offer and the tap still restores faithfully.
- Any throw rolls the claim + snapshot + writes back together and reports `error: 'mutation_failed'` — surfacing as a tappable retry rather than a false "done."
- The slow Intervals republish runs **only after commit/unlock**, so a pooled DB connection is never held across an external round-trip.

### Subjective-state mining and memory

In the background, a separate strict-JSON-schema Responses call ([state-parser.ts](src/lib/coach/state-parser.ts)) extracts subjective state from the athlete's own words — sleep, soreness, fatigue level/trajectory/type, work stress, motivation, RPE, injury severity — plus durable facts. It **never invents a signal** (every field defaults null) and accumulates across a day via a `COALESCE` upsert (a morning "slept badly" and an afternoon "legs sore" both stick). Durable facts land in `athlete_memory` and are rendered into the coach's context as "what I know about this athlete."

---

## 4. Deterministic engine ⟂ generative LLM *(the core design principle)*

The plan is not "asked for" from the model. The architecture draws a hard line:

> **Code owns every load-bearing number. The LLM only writes prose — and even that is clamped afterward.**

Concretely, in plan generation:

- The LLM is handed **resolved facts**, never self-applied conditionals. For a flat-road goal it receives *"This is a FLAT-ROAD goal. Set target elevation to null for EVERY week, use no hill/climbing language"* — not *"if the goal is hilly…"*. (Asking the model to re-classify terrain from prose was the documented root cause of flat plans leaking hill workouts.)
- After the model returns, `applyVolumeRamp` / `applyVertRamp` **overwrite every numeric field it produced**. The ≤10%/week safe-progression rail isn't a post-hoc clamp — it's baked into the geometry, so the plan reaches the book's peak only if a safe ramp physically can, otherwise it lands lower.
- The overwrite is **bidirectional**: a flat goal's weekly climbing is forced to null on *every* week, so a leaked elevation value can't survive to storage *or* re-feed the downstream detailer.

Then a defense-in-depth **sanitizer** ([sanitize.ts](src/lib/training-plans/sanitize.ts)), explicitly modeled on a "hard guarantee," makes leaks impossible to *persist*: it nulls leaked elevation and runs a deliberately conservative regex pass that strips unambiguous hill phrasing from prose while leaving bare words alone (so it never mangles legitimate text). A leaked *number* is silently corrected; a leaked *phrase* additionally logs a warning, because prose leaking means prevention regressed upstream — the two failure modes are treated with different severity on purpose.

This "prevention (resolve conditionals in code) + clamp (overwrite + sanitize output)" shape is the same one applied to availability, no-run windows, and race-day injection. It is, in miniature, a blueprint for making a generative model safe to put in front of users.

---

## 5. Retrieval-augmented coaching knowledge

Ultropic grounds its plans in three real, published training methodologies:

- **Jason Koop** — *Training Essentials for Ultrarunning* (ultra/trail)
- **Pete Pfitzinger** — *Advanced Marathoning* (marathon)
- **Pfitzinger / Latter** — *Faster Road Racing* (5K–half)

Each book is ingested into its **own OpenAI vector store**, so retrieval for a 5K road plan **cannot pull ultra chunks** — inter-book bleed is prevented *by construction*. The ingestion pipeline strips the books' literal weekly-mileage **schedule grids** before indexing, so retrieval surfaces methodology *prose* while the actual numbers stay owned by the deterministic ramp — a clean ownership boundary between RAG and the engine.

A pure router ([methodology.ts](src/lib/training-plans/methodology.ts)) maps a goal's **distance × surface** to the right book(s); a sub-50km trail goal routes to the road book *for the distance* plus a Koop terrain overlay and queries **both** stores. `resolveVectorStore` **fails closed** for the road books: a missing Faster-Road-Racing or Advanced-Marathoning store **throws at deploy time** rather than silently substituting another book's content. (The Koop store retains a legacy single-store fallback for backward compatibility.) A methodology mismatch becomes a deploy-time error, not a subtly wrong plan.

`file_search` is wired across the four LLM surfaces with surface-appropriate retrieval — forced (`tool_choice: file_search`) on the window detailer (8 results) and the feedback surface (5), forced on the macro surface when a store resolves (6), and **`auto`** on the conversational coach (5), where the model decides whether a given turn needs the books at all.

---

## 6. Data ingestion & the Intervals.icu integration

A genuinely bidirectional sync layer ([src/lib/intervals/](src/lib/intervals/)).

**OAuth without a state store.** CSRF protection is a *stateless* HMAC-signed token (base64url `{userId, nonce, exp}` + HMAC-SHA256, verified with `timingSafeEqual`, 10-minute TTL, bound to the session user) — no server-side state needed.

**Refusing to fabricate token expiry.** Intervals issues long-lived tokens that frequently carry **no** `refresh_token` and **no** `expires_in`. Rather than guess, the code sets a 10-year default expiry and, when there is no refresh token, returns the stored access token **as-is** — deliberately letting a real `401` surface a revocation instead of pre-emptively failing on an invented local expiry. The token endpoint logic even prefers a response that *does* return a refresh token but falls back gracefully.

**Atomic sync claim.** The "1 sync / hour" throttle is implemented as a single conditional `UPDATE … RETURNING` — whoever's update returns the row owns the sync; everyone else skips. This closes a read-check-then-fetch race where two browser tabs both passed the staleness check and double-fetched. It also stamps the timestamp on failure, so page loads can't hammer a degraded API.

**Structure-aware interpretation.** The activity *list* only gives aggregates, which average a hard interval session down to "aerobic." So Ultropic fetches each session's per-lap breakdown (`?intervals=true`) and extracts per-lap splits, HR-zone seconds, max HR, **hard-zone time** (the hardest third of however many zones the athlete configured), and aerobic decoupling. A notable judgment call: it **distrusts Intervals' own WORK/RECOVERY lap tag** (which mis-labels warm-ups and jog recoveries as "WORK") and instead hands the LLM clean splits and intensity signals to interpret. Parsed output is stored as versioned JSONB and re-fetched when the parser version bumps.

**Reconciliation.** Synced runs are matched against planned workouts in the athlete's *local* timezone: a manual log is superseded by the real device run when distances agree (choosing the *closest*-distance run, so a doubles day doesn't mis-link a 5K to a 21K), planned days with a matching run flip to *completed*, and past run-days with nothing flip to *missed* (excluding rest/strength/cross so non-run days never inflate the signal).

**Write-back to the watch.** Planned sessions are converted to Intervals' workout-builder syntax (time-primary steps with per-step pace ranges, consecutive identical reps collapsed into real `N×` repeat blocks) and bulk-upserted as **structured** calendar events keyed on a deterministic, date-derived `external_id` — so the upsert is idempotent and a regenerated plan reuses the same event. Because the id is date-derived, the coach reschedules a session by **rotating prescriptions between fixed-date rows** rather than mutating the date, which would orphan the watch event. These sync downstream to Coros/Garmin as followable structured workouts.

**Event-driven coaching.** An inbound `ACTIVITY_UPLOADED` webhook runs the full sync → match → feedback pipeline inside `after()` with a fast 200 ack — so a dormant athlete who never opens the app still gets post-run coaching. A `CONNECTED_SERVICE` webhook fills an API gap (Intervals exposes no "is a watch linked?" query) by stamping a `device_connected_at`, enabling a "watch connected, waiting for your first run" state.

---

## 7. The deterministic training-plan engine

A pure-TypeScript periodization engine — ~18,600 lines, half the codebase — that computes *what the plan should be* before the LLM ever writes *how it reads*.

- **Methodology routing** picks the book(s) from distance × surface and carries distance-specific taper lengths. `isVertGoal()` (one threshold: 12 m/km of climbing, or any trail surface) is the **single source of truth** for "does this goal train climbing," shared by the vert ramp, the detailer, the sanitizer, and every prompt branch.
- **Volume backbone** selects start/peak/taper/long-run rails — hand-coded Pfitzinger schedule tiers for road, a fully-computed *time-first* "minimum maximum" profile (reasoned in **hours**, not km) for Koop ultra. Tier selection is gated by the athlete's current fitness *before* ambition can raise the peak, and a strong athlete's high base can lift the peak but never past the 10%/week ceiling.
- **The weekly ramps** anchor to the athlete's reconciled current volume, then build geometrically to peak and decay through taper; vertical ramps as `weekly km × race gain-per-km × specificity`, with specificity rising to race-specific climbing ~3 weeks out then held through the taper.
- **Pace zones** are derived from physiology, not guessed — a Riegel projection (`t₂ = t₁·(d₂/d₁)^1.06`) yields an equivalent-pace curve from a race target, and the engine self-labels *low confidence* when it only has an easy-pace seed, telling the model to lean on effort/HR for the hardest reps.
- **Phase backbone** assigns named coaching phases (speed-economy, tempo-durability, race-specific…) with per-phase multipliers, bounded by a high-water-mark cap so phase shaping can't compound into an unsafe spike.
- **Availability feasibility** can **refuse to generate**: a 100-miler on 3 run-days, or an ultra peak below a viable minimum, returns an actionable message ("add days / move the race / lower the goal / build base") rather than silently producing a dangerous plan.
- **Volume sanity** clamps implausible self-reports (a claimed 600 km/week is rejected unless device history backs it), while preserving the raw value separately.
- **Reconciliation** decides self-report vs device truth with an anti-flapping guarantee: device data only takes over once the survey is ≥1 week old *and* ≥3 of the last 4 weeks contain real device activity — so a single sick or travel week can't collapse the plan.

Every deterministic decision is **versioned and audited into JSONB** columns (volume rule, availability rule, phase strategy), so a plan records exactly which rules, tier, and reasons produced it — calibration and regression-tracking are first-class.

The plan lives on a **rolling-window lifecycle**: only two visible weeks are ever detailed and published to the watch; lock-guarded, idempotent background jobs roll the window forward and re-anchor when a race passes, never throwing and collapsing concurrent app loads into a single regeneration.

---

## 8. Multi-race calendar & the anchor model

An athlete's season is a calendar of **A/B/C-priority races**, not a single goal. Rather than refactor an engine that everywhere reads one goal, the design makes the `races` table the source of truth and funnels **all** writes to the config's race columns through one chokepoint, `recomputeAnchor`, which promotes the nearest *planned* A-race (in the athlete's local "today") into a denormalized cache. The race table's columns deliberately mirror the config's scalars *including units*, so promotion is a column-for-column copy with zero conversion.

`recomputeAnchor` returns a precise `anchorChanged` boolean by field-diffing the candidate against the cache — and **that boolean is the cost gate for the whole system**: adding a B/C tune-up leaves every anchor field identical → returns false → no OpenAI re-periodization; only a real goal change burns tokens. B/C races are injected as real race-day workouts and applied as deterministic *levers* (a B race swaps the week's quality session and eases the surrounding days; a C race just swaps the session). A burden-scoring **priority policy** rejects calendar states that can't be coached — a tune-up materially harder than the A it precedes, or two A-races too close together — and, cleverly, synthesizes a phantom "soft anchor" from the training target so a too-costly tune-up is still caught even for a runner with no goal race.

---

## 9. Routes: a curated geospatial recommender

A Singapore route library baked at build time into one ~524 KB JSON asset (no runtime DB or map calls), plus a **pure** recommender that matches a route to each prescribed workout.

- **Dataset:** 25 curated paths, 5 hill-repeat climbs, 14 measured tracks, 659 park-connector display segments, and a connectivity graph of **8,161 nodes / 8,174 edges / 160 parks**.
- **The recommender is a pure function** (workout + origin → ranked suggestions) with no I/O — which is *why* the same logic can feed the workout page, the Today view, a "temporary origin" override endpoint, **and the LLM coach's prompt**, guaranteeing the coach references routes by the exact names and instructions the UI shows.
- **Real geospatial problem-solving in the offline build:** SRTM elevation is a *canopy* model, so flat tree-lined parks "climb" phantom metres. The fix is a ~100 m median filter plus an **adaptive hysteresis** (a sensitive 2 m gain threshold on genuinely hilly routes ≥8 m/km of relief, ramping to 7 m on engineered-flat corridors ≤4.5 m/km). Partial out-and-back gain is computed correctly by mirroring the cumulative profile (`g(x) + g(L) − g(L−x)`), so "turn around after ~N min" reports honest vertical. The connector network — which meets at mid-polyline T-junctions, not shared endpoints — is stitched into a single graph by snapping every vertex into a ~20 m grid and union-find bridging across kerb gaps, while leaving true islands (Coney, Ubin) unbridged. An A* over that graph produces "get there" copy that names the *dominant* connectors a route travels.
- **Geocoding:** Singapore's 6-digit postal codes resolve to individual buildings, which generic geocoders can't decode; Ultropic integrates the authoritative OneMap (SLA) source with bounding-box validation and soft failure.

---

## 10. Proactivity, notifications & scheduled jobs

The coach initiates contact — missed-run nudges, a recurring weekly check-in, plan milestones, injury return-to-run — by posting into the same chat thread.

The same idempotent proactivity functions run from **two paths**: a post-response `after()` chain on every page load (active users) and an **hourly Render cron** (dormant users who never open the app). Safety comes not from path-specific guards but from each function **self-locking** (non-blocking advisory lock) and **same-day gating** on the message table — so a page load and the sweep firing simultaneously provably can't double-post, and at most one coach-initiated message lands per athlete-local day.

The design is engineered to *never nag*:

- The **email/seen race** is closed with a single atomic `UPDATE … WHERE delivered_at IS NULL RETURNING` that races the in-app "mark seen" for the same row — so a runner is never emailed a message they just opened.
- `isEmailConfigured()` is checked **before** the atomic daily-cap claim, so a no-op send on staging never burns the user's one-email-per-day slot.
- The weekly check-in carries a **self-muting silence budget**: if the last two check-ins drew no reply, its cadence backs off 7 → 14 days. The coach gets quieter precisely when it's being ignored.
- All gating is athlete-**local**, computed via DST-correct local-day math, never UTC midnight.
- Unsubscribe is prefetch-safe (GET confirms, POST acts) with HMAC-signed, login-free, unforgeable tokens, and serves as the RFC 8058 one-click target.

---

## 11. Auth, billing & account lifecycle

**Auth.** Better Auth handles email/password + Google/Apple, with social providers lit up *only* when their credentials exist (the same booleans flow to the server-rendered login page, so a half-configured environment never shows a dead button). Every application table foreign-keys to the TEXT user id `ON DELETE CASCADE`, so a user deletion is a single Postgres cascade rather than bespoke per-table cleanup. Account *reset* (wipe training data, keep the account) is the deliberate inverse — one transaction that clears every per-user table except user/profile/billing.

**Billing.** A **reverse trial**: no card up front, and the 14-day clock starts at the *aha-moment* (first plan generation), not signup — so onboarding never burns trial days. "Trial" is a **derived state**, not a stored column: a single pure function (`entitlementFromRow`) computes `exempt / active / past_due / pre_trial / trialing / expired / canceled` purely from one `trial_ends_at` timestamp, and is reused at the page gate, the API gate, and the proactive sweep so the rules can't drift. Paid subscriptions delegate fully to Stripe-hosted Checkout + Customer Portal with signature-verified webhooks. The plan is SGD 20/month, config-driven via a Stripe price id.

**Privacy-preserving anti-abuse.** Account deletion writes a **tombstone** that stores *no plaintext* — only a peppered HMAC of a normalized email (with `+suffix` and gmail-dot tricks stripped, defeating alias-farming). It is deliberately *not* foreign-keyed to the user, so it survives the cascade and lets a re-signup within 6 months carry over the prior trial's remaining days instead of granting a fresh 14. Order-of-operations is correctness-critical: external cleanup (watch calendar, Stripe customer) runs *before* the cascade erases the ids needed to do it.

---

## 12. Platform, data layer & deployment

- **No ORM.** ~45 modules write raw SQL against a single shared `pg.Pool` (bounded by a `statement_timeout` so a runaway query can't pin a connection). A `Queryable = Pool | PoolClient` type lets any helper be enlisted into a caller's transaction.
- **Concurrency without a queue.** Per-user Postgres **advisory locks** (`hashtext(userId)`), in both session and transaction-scoped variants sharing one key space, serialize plan generation and roll-forward so concurrent navigations and the cron can't double-generate. Blocking acquisition is deliberately bounded by `statement_timeout` — a stuck lock becomes a retryable error, not a hang.
- **Driver-level correctness.** A one-line Postgres DATE type-parser override returns date columns as literal `'YYYY-MM-DD'` strings instead of letting the driver parse them at server-local midnight — defeating a whole class of off-by-one date bugs that only manifest on non-UTC hosts. Per-user timezone math (with two-pass DST-at-local-midnight correction) makes "today" correct everywhere.
- **Migrations.** A transactional, **ledgered** runner applies each `.sql` file plus its `schema_migrations` insert in one transaction and skips already-applied files — crash-safe, and deploy cost is `O(new migrations)`.
- **Testing the un-typeable.** Because the data layer is raw SQL strings, `tsc` can't catch an ambiguous or missing column. A **smoke harness** boots a *real disposable Postgres*, runs the exact production migrate scripts, seeds a representative data graph, and executes the app's server-render read paths in CI — turning runtime SQL regressions into a red check.
- **Branchless environments.** Staging (auto-deploys from `main`) and production (promoted by merging to a `production` branch) share one codebase and both run `NODE_ENV=production`; the only fork is an `APP_ENV` flag read by a proxy that toggles a fail-closed Basic-Auth + `noindex` gate on staging, with webhook callers explicitly whitelisted.

---

## 13. Selected engineering highlights

A condensed list of decisions that a senior engineer might find notable — each verified against the source:

1. **The LLM proposes, code decides.** Every plan-mutating tool re-derives the safe outcome deterministically; the missed-run classifier clamps the model to "ask the runner" unless code independently agrees with confidence ≥ 0.5. The model cannot fabricate certainty.
2. **Accept/Undo is one advisory-locked transaction** where the status flip *is* the concurrency claim, the snapshot is read under the mutating lock, a failed mutation reports an honest retry instead of a phantom "done," and slow external I/O is kept out of the lock.
3. **Deterministic engine ⟂ generative LLM,** enforced bidirectionally: code owns every number, the ≤10%/week rail is baked into the ramp geometry, and a conservative sanitizer makes prose leaks impossible to persist.
4. **Per-book RAG vector stores** that fail closed (for the road books) so a 5K plan can't be grounded in ultra methodology — a mismatch is a deploy error, not a subtly wrong plan.
5. **Refusing to fabricate token expiry** for Intervals' refresh-less long-lived tokens — let a real 401 surface a revocation rather than guess locally.
6. **Atomic sync/notify claims** that close read-check-then-act races across browser tabs, the in-app "mark seen", and the cron — with a single `UPDATE … RETURNING`.
7. **Structure-aware activity interpretation** that distrusts the upstream provider's unreliable lap tags and hands the model clean splits instead.
8. **The `anchorChanged` cost gate** — adding a tune-up race costs zero OpenAI tokens; only a real goal change re-periodizes.
9. **Self-report-vs-device reconciliation** with an explicit anti-flapping guarantee so one bad week can't collapse the plan.
10. **A real-Postgres SQL smoke test** that catches the regressions an ORM-less, raw-SQL data layer hides from the type checker.
11. **Driver-level date-drift defeat** and per-user DST-correct local-day math, so calendar correctness holds off-UTC.
12. **Restraint encoded in SQL** — the proactive coach gets quieter when ignored (a self-muting silence budget), gates every nudge to one-per-local-day, and never cold-initiates.

---

## 14. What this codebase demonstrates

- **Building reliable systems on top of unreliable models.** The central pattern — *resolve conditionals in code, hand the model facts, clamp its output, and let it act only through validated tools* — is exactly what production agents need. Ultropic applies it consistently across plan generation, the conversational agent, and proactive messaging.
- **Agent design with real consequences.** The coach isn't a chatbot; it mutates persistent state on the athlete's watch. That forced first-class treatment of tool authorization, tiered autonomy, atomic apply/undo, audit trails, and policy guardrails.
- **Depth in the unglamorous layers.** Concurrency control, idempotency, timezone correctness, crash-safe migrations, and testing a raw-SQL layer — the parts that decide whether a system survives contact with real users.
- **End-to-end ownership.** Domain modeling, a deterministic engine, LLM/RAG integration, a bidirectional third-party sync, geospatial data engineering, billing, transactional email, and infrastructure-as-code — built and shipped solo.

---

*Prepared as a technical overview of Ultropic. All specifics above reflect the current source.*
