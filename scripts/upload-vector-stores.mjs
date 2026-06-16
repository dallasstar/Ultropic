// Upload the training books to per-book OpenAI vector stores for the methodology
// router: Koop (re-stored with proper per-chapter chunking — the original upload
// was a crude blob), Advanced Marathoning, and Faster Road Racing.
//
// It reads the extracted book text, splits each book into TOPIC sections,
// strips the raw weekly schedule GRIDS (so retrieval surfaces methodology prose,
// not literal mileage the engine's ramp owns), tags each with metadata, and
// uploads one file per (book, topic) to a fresh vector store per book.
//
// Usage:
//   node scripts/upload-vector-stores.mjs --dry-run        # inspect, no API calls, no key needed
//   OPENAI_API_KEY=sk-... node scripts/upload-vector-stores.mjs   # create + upload
//
// Inputs (override with env): KOOP_TXT (/tmp/KOOP.txt), AM_TXT (/tmp/AM.txt),
// FRR_TXT (/tmp/FRR.txt). Regenerate with scripts/pdf-to-text.mjs (Koop PDF) and
// scripts/epub-to-text.mjs (the two EPUBs) if /tmp was cleared.
// Use --only=koop (etc.) to (re-)store a single book.
//
// Prints the two vector-store IDs at the end — set them in Render as
// OPENAI_VS_PFITZINGER_AM and OPENAI_VS_PFITZINGER_FRR (and optionally
// OPENAI_VS_KOOP) on staging + production.

import { readFileSync } from "node:fs";

const DRY = process.argv.includes("--dry-run");
// --only=koop,faster_road_racing limits which books are processed (re-store one).
const ONLY = process.argv
  .find((a) => a.startsWith("--only="))
  ?.split("=")[1]
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const BOOKS = [
  {
    key: "koop",
    title: "Training Essentials for Ultrarunning (Koop)",
    path: process.env.KOOP_TXT ?? "/tmp/KOOP.txt",
    storeName: "Ultropic — Training Essentials for Ultrarunning",
    envVar: "OPENAI_VS_KOOP",
    topicRules: [
      [/key workouts|train smarter/i, "key_workouts"],
      [/long[- ]range plan|organizing your training/i, "periodization"],
      [/short[- ]range plan|activating your training/i, "short_range_plan"],
      [/fueling|hydrating/i, "fueling"],
      [/race strateg|personal race/i, "race_strategy"],
      [/racing wisely/i, "racing"],
      [/four disciplines/i, "disciplines"],
      [/physiology|better engine/i, "physiology"],
      [/failure points/i, "durability"],
      [/technology/i, "technology"],
      [/coaching guide|north american ultras/i, "races_reference"],
      [/high[- ]performance/i, "performance"],
      [/ultrarunning revolution/i, "intro"],
    ],
  },
  {
    key: "advanced_marathoning",
    title: "Advanced Marathoning (Pfitzinger & Douglas)",
    path: process.env.AM_TXT ?? "/tmp/AM.txt",
    storeName: "Ultropic — Advanced Marathoning",
    envVar: "OPENAI_VS_PFITZINGER_AM",
  },
  {
    key: "faster_road_racing",
    title: "Faster Road Racing (Pfitzinger & Latter)",
    path: process.env.FRR_TXT ?? "/tmp/FRR.txt",
    storeName: "Ultropic — Faster Road Racing",
    envVar: "OPENAI_VS_PFITZINGER_FRR",
  },
];

// First strong keyword wins → the section's topic (used as retrieval metadata).
const TOPIC_RULES = [
  [/\btapering\b|peak (performance|marathon)/i, "taper"],
  [/lactate[- ]threshold/i, "lactate_threshold"],
  [/\bbase training\b/i, "base_training"],
  [/multiple (marathon|race|race distance)/i, "multi_race"],
  [/\b5k\b/i, "race_5k"],
  [/\b8k\b|\b10k\b/i, "race_10k"],
  [/\b15k\b|10[- ]mile/i, "race_15k"],
  [/half[- ]marathon/i, "race_half"],
  [/marathon training on|marathon[- ]pace|race[- ]day strategy/i, "race_marathon"],
  [/elements of training|physiological/i, "elements"],
  [/recovery|balancing training/i, "recovery"],
  [/nutrition|hydration|well[- ]fed|diet/i, "nutrition"],
  [/masters|older/i, "masters"],
  [/supplementary|cross[- ]training|strength/i, "supplementary"],
];

// Front/back matter we never want indexed.
const SKIP_SECTION =
  /title|copyright|contents|^index|about the author|acknowledg|dedication|epigraph|foreword|^cover|praise for/i;

function classify(firstChunk, rules = TOPIC_RULES) {
  // The chapter HEADING (first ~200 chars) is the strongest signal; fall back to
  // the broader opening only if the heading matches nothing.
  const heading = firstChunk.slice(0, 200);
  for (const [re, topic] of rules) if (re.test(heading)) return topic;
  for (const [re, topic] of rules) if (re.test(firstChunk)) return topic;
  return "principles";
}

// Drop schedule-grid rows; keep prose. Grids are day-sequences or tab-tabular
// numeric rows from the converted weekly-schedule tables.
function stripGrids(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const l = line.trim();
    if (!l) {
      out.push("");
      continue;
    }
    const tabs = (line.match(/\t/g) || []).length;
    const days = (l.match(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/gi) || []).length;
    const nums = (l.match(/\d+(?:\.\d+)?/g) || []).length;
    if (days >= 3) continue; // a weekday row
    if (tabs >= 1 && nums >= 2) continue; // a tabular numeric row
    if (/^week\s+\d+/i.test(l) && nums >= 2) continue; // "Week 5  10mi  6mi ..."
    const tokens = l.split(/\s+/);
    const numlike = tokens.filter(
      (t) => /^\d/.test(t) || /^(mi|km|min|x|hr)$/i.test(t),
    ).length;
    if (tokens.length >= 5 && numlike / tokens.length > 0.5) continue; // mostly numbers
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function prepareBook(book) {
  const raw = readFileSync(book.path, "utf8");
  // Sections delimited by the "===== filename =====" markers the extractor emits.
  const parts = raw
    .split(/\n=====\s*(.+?)\s*=====\n/)
    .reduce((acc, chunk, i) => {
      if (i === 0) return acc; // leading text before the first marker
      if (i % 2 === 1) acc.push({ name: chunk.trim(), body: "" });
      else acc[acc.length - 1].body = chunk;
      return acc;
    }, []);

  const buckets = new Map();
  let skipped = 0;
  for (const { name, body } of parts) {
    const first = body.slice(0, 1200);
    if (SKIP_SECTION.test(name) || SKIP_SECTION.test(first.split("\n")[0] ?? "")) {
      skipped++;
      continue;
    }
    const prose = stripGrids(body);
    if (prose.length < 500) {
      skipped++; // pure-grid schedule tables collapse to ~nothing → drop
      continue;
    }
    const topic = classify(first, book.topicRules);
    buckets.set(topic, (buckets.get(topic) ?? "") + "\n\n" + prose);
  }

  return { buckets, sectionCount: parts.length, skipped };
}

async function run() {
  const results = [];
  let OpenAI, toFile, client;
  if (!DRY) {
    if (!process.env.OPENAI_API_KEY) {
      console.error("OPENAI_API_KEY is required (or pass --dry-run).");
      process.exit(1);
    }
    ({ default: OpenAI, toFile } = await import("openai"));
    client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }

  const books = ONLY ? BOOKS.filter((b) => ONLY.includes(b.key)) : BOOKS;
  for (const book of books) {
    const { buckets, sectionCount, skipped } = prepareBook(book);
    const topics = [...buckets.entries()].map(([topic, text]) => ({
      topic,
      chars: text.trim().length,
    }));
    console.log(`\n=== ${book.title} ===`);
    console.log(`  sections: ${sectionCount}, skipped (front/back/grid): ${skipped}`);
    for (const t of topics) console.log(`  • ${t.topic.padEnd(18)} ${Math.round(t.chars / 1000)}k chars`);

    if (DRY) {
      results.push({ book: book.envVar, store: "(dry-run)", files: topics.length });
      continue;
    }

    const store = await client.vectorStores.create({ name: book.storeName });
    console.log(`  created store ${store.id} — uploading ${topics.length} files…`);
    for (const [topic, text] of buckets) {
      const file = await client.files.create({
        file: await toFile(Buffer.from(text.trim(), "utf8"), `${book.key}-${topic}.txt`),
        purpose: "assistants",
      });
      await client.vectorStores.files.createAndPoll(store.id, {
        file_id: file.id,
        attributes: { book: book.key, topic },
      });
      console.log(`    ✓ ${topic}`);
    }
    results.push({ book: book.envVar, store: store.id, files: topics.length });
  }

  console.log("\n=== DONE ===");
  if (DRY) {
    console.log("Dry run only — no stores created. Re-run without --dry-run (with OPENAI_API_KEY) to upload.");
  } else {
    console.log("Set these in Render (staging + production), then redeploy:");
    for (const r of results) console.log(`  ${r.book}=${r.store}   (${r.files} files)`);
    console.log("\nVerify: after deploy, generate a 5K-road and a road-marathon plan and confirm the");
    console.log("logs show NO '[methodology] vector store for ... is not provisioned' warnings.");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
