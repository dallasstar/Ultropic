// Sanity-check a vector store after (re-)provisioning: confirm every file
// processed (no silent partial ingestion) and that representative queries return
// sensible chunks. Read-only — makes no changes.
//
// Usage:
//   OPENAI_API_KEY=sk-... node scripts/check-vector-store.mjs <store_id>
//   OPENAI_API_KEY=sk-... OPENAI_VS_KOOP=vs_... node scripts/check-vector-store.mjs   # reads OPENAI_VS_KOOP
//
// Pass extra args as a custom query, e.g.:
//   node scripts/check-vector-store.mjs vs_abc "how much vertical for a 100 miler"

import OpenAI from "openai";

const storeId = process.argv[2]?.startsWith("vs_")
  ? process.argv[2]
  : process.env.OPENAI_VS_KOOP;
if (!storeId) {
  console.error("Pass a store id (vs_...) or set OPENAI_VS_KOOP.");
  process.exit(1);
}
if (!process.env.OPENAI_API_KEY) {
  console.error("OPENAI_API_KEY is required.");
  process.exit(1);
}

const customQuery = process.argv.slice(2).find((a) => !a.startsWith("vs_"));
const QUERIES = customQuery
  ? [customQuery]
  : [
      "how to structure vertical gain and climbing for a mountain ultra",
      "back-to-back long runs for ultra-specific endurance",
      "fueling and gut training to avoid GI distress in a 100 miler",
      "tapering before a 100k trail ultra",
      "power hiking and downhill running technique on technical terrain",
    ];

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

async function main() {
  const store = await client.vectorStores.retrieve(storeId);
  const fc = store.file_counts ?? {};
  console.log(`Store: ${store.name ?? "(unnamed)"}  [${store.id}]`);
  console.log(
    `Files — total ${fc.total ?? "?"}, completed ${fc.completed ?? "?"}, in_progress ${fc.in_progress ?? 0}, failed ${fc.failed ?? 0}, cancelled ${fc.cancelled ?? 0}`,
  );
  if ((fc.failed ?? 0) > 0 || (fc.in_progress ?? 0) > 0) {
    console.log("⚠️  Not all files are completed — retrieval is partial. Investigate before relying on it.");
  }

  // Per-file status (catches a single bad file).
  const files = [];
  for await (const f of client.vectorStores.files.list(storeId)) files.push(f);
  const bad = files.filter((f) => f.status !== "completed");
  console.log(`Per-file: ${files.length} listed, ${bad.length} not completed.`);
  for (const f of bad) console.log(`  ✗ ${f.id}: ${f.status}${f.last_error ? ` (${f.last_error.message})` : ""}`);

  console.log("\n=== Retrieval spot-checks (top 2 per query) ===");
  for (const q of QUERIES) {
    console.log(`\n? ${q}`);
    try {
      const res = await client.vectorStores.search(storeId, { query: q, max_num_results: 2 });
      const rows = res.data ?? [];
      if (!rows.length) {
        console.log("  (no results — retrieval may be broken or the store is empty)");
        continue;
      }
      for (const r of rows) {
        const snippet = (r.content ?? [])
          .map((c) => c.text ?? "")
          .join(" ")
          .replace(/\s+/g, " ")
          .slice(0, 180);
        const attrs = r.attributes ? JSON.stringify(r.attributes) : "";
        console.log(`  • score ${Number(r.score).toFixed(3)} ${r.filename ?? r.file_id} ${attrs}`);
        console.log(`    ${snippet}…`);
      }
    } catch (err) {
      console.log(`  search failed: ${String(err.message ?? err)}`);
    }
  }
  console.log("\nLooks healthy if: files completed == total, 0 failed, and each query returns on-topic chunks.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
