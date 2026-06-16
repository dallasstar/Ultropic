// Extract an EPUB to plain text for vector-store ingestion. No npm deps — shells
// out to `unzip`. Emits each internal XHTML doc as a "===== name =====" section,
// which scripts/upload-vector-stores.mjs splits on.
//
// Usage: node scripts/epub-to-text.mjs <book.epub> <out.txt>
// (The book files are copyrighted — keep the .epub and the .txt out of git.)

import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [, , epubPath, outPath] = process.argv;
if (!epubPath || !outPath) {
  console.error("Usage: node scripts/epub-to-text.mjs <book.epub> <out.txt>");
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), "epub-"));
execSync(`unzip -o -q ${JSON.stringify(epubPath)} -d ${JSON.stringify(dir)}`);

function walk(d) {
  const out = [];
  for (const entry of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (/\.(xhtml|html|htm)$/i.test(entry.name)) out.push(p);
  }
  return out;
}

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<(p|br|div|h[1-6]|li|tr|table)\b[^>]*>/gi, "\n")
    .replace(/<\/(td|th)>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

const files = walk(dir).sort();
const chunks = [];
for (const f of files) {
  const text = stripTags(readFileSync(f, "utf8"));
  if (text.length > 40) chunks.push(`\n\n===== ${f.split("/").pop()} =====\n\n${text}`);
}
writeFileSync(outPath, chunks.join("\n"));
console.log(`${outPath}: ${files.length} docs → ${chunks.length} sections`);
