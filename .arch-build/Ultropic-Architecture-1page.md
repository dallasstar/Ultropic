# Ultropic — Architecture at a glance

*A production AI running coach: it ingests an athlete's real training data from Intervals.icu, builds and continuously adapts a periodized training plan, and lets the athlete reshape that plan by chatting with a tool-using LLM agent. ~37,000 lines of TypeScript, built and shipped solo.*

```
@@DIAGRAM@@
```

## The idea that matters: the LLM proposes, deterministic code decides

Ultropic is a **deterministic decision engine with a generative layer carefully bolted on top** — not a chatbot. The agentic coach can genuinely mutate the athlete's plan (10 tools over the OpenAI Responses API), but **every plan-mutating tool re-derives the safe outcome in code** and can reject or downgrade what the model asked. A missed-run "disposition" from the model is honored only if an independent deterministic classifier agrees with confidence ≥ 0.5 — the model literally cannot fabricate certainty. Plan numbers (volume, vertical, paces, taper) are computed by the engine and **overwrite** anything the LLM emits; a sanitizer makes leaks impossible to persist. This "resolve conditionals in code, hand the model facts, clamp its output, let it act only through validated tools" pattern is the heart of building reliable agents — and it runs through the whole codebase.

## Selected engineering highlights

- **Tiered autonomy + atomic undo.** Actions log a before-snapshot; Accept/Undo is one advisory-locked transaction where the status flip *is* the concurrency claim, a failed mutation reports an honest retry, and slow external I/O stays out of the lock.
- **Per-book RAG vector stores** (Koop · Pfitzinger AM · FRR) scoped per methodology; the road books **fail closed** so a 5K plan can't be grounded in ultra content — a mismatch is a deploy error.
- **Bidirectional Intervals.icu sync** with structure-aware lap parsing, an **atomic sync claim** that closes a cross-tab double-fetch race, and idempotent date-keyed write-back of structured workouts to the watch.
- **Refusing to fabricate token expiry** for refresh-less long-lived OAuth tokens — let a real 401 surface a revocation instead of guessing locally.
- **Restraint encoded in SQL:** the proactive coach self-mutes when ignored, gates to one nudge per athlete-local day, and closes the email/seen race with a single atomic UPDATE.
- **Correctness in the unglamorous layers:** per-user advisory-lock concurrency, driver-level date-drift defeat, crash-safe ledgered migrations, and a real-Postgres smoke test that catches the SQL regressions an ORM-less data layer hides from the type checker.

## Stack & scale

| | |
|---|---|
| **Stack** | Next.js 16 (App Router) · React 19 · TypeScript 6 · PostgreSQL (raw `pg`, no ORM) · OpenAI Responses API · Better Auth · Stripe · Resend · Render |
| **Scale** | ~37,100 lines / ~190 files · ~18,600 lines (≈50%) in the coaching engine · 47 migrations → 17 tables · 29 API routes · 10 agent tools · 4 LLM surfaces · 3 RAG stores |
| **AI surfaces** | Macro plan · per-window daily detailer · post-run feedback · conversational coach — each grounded in retrieval and each independently model-configurable |

*Full detail in the companion document, "Ultropic — Technical Architecture."*
