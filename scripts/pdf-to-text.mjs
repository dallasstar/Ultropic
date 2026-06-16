// Extract a PDF to plain text for vector-store ingestion. Shells out to
// `pdftotext` (poppler: `brew install poppler`). If the text has "CHAPTER N"
// headings it splits into "===== Chapter N =====" sections (which
// scripts/upload-vector-stores.mjs splits on); otherwise it emits one section.
//
// Usage: node scripts/pdf-to-text.mjs <book.pdf> <out.txt>
// (The book files are copyrighted — keep the .pdf and the .txt out of git.)

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [, , pdfPath, outPath] = process.argv;
if (!pdfPath || !outPath) {
  console.error("Usage: node scripts/pdf-to-text.mjs <book.pdf> <out.txt>");
  process.exit(1);
}

let text;
try {
  text = execFileSync("pdftotext", ["-enc", "UTF-8", pdfPath, "-"], {
    maxBuffer: 256 * 1024 * 1024,
  }).toString("utf8");
} catch (err) {
  console.error("pdftotext failed — install poppler (`brew install poppler`).");
  console.error(String(err.message ?? err));
  process.exit(1);
}

// Normalize: strip page-break form-feeds, collapse whitespace.
text = text
  .replace(/\f/g, "\n")
  .replace(/[ \t]+/g, " ")
  .replace(/\n\s*\n\s*\n+/g, "\n\n");

// Split on chapter headings ("CHAPTER 1" on its own line). The text before the
// first heading (front matter / table of contents) is dropped.
const matches = [...text.matchAll(/\n\s*CHAPTER\s+(\d+)\s*\n/gi)];
const out = [];
if (matches.length >= 3) {
  for (let i = 0; i < matches.length; i++) {
    const num = matches[i][1];
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const body = text.slice(start, end).trim();
    if (body.length > 200) out.push(`\n\n===== Chapter ${num} =====\n\n${body}`);
  }
} else {
  out.push(`\n\n===== document =====\n\n${text.trim()}`);
}

writeFileSync(outPath, out.join("\n"));
console.log(`${outPath}: ${matches.length} chapter headings → ${out.length} sections`);
