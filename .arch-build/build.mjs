import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'fs';

const svg = readFileSync('Ultropic-Architecture-Diagram.svg', 'utf8').replace(/<\?xml[\s\S]*?\?>/, '').trim();

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(s) {
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (m, c) => { codes.push('<code>' + esc(c) + '</code>'); return '@@C' + (codes.length - 1) + '@@'; });
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, t, h) => `<a href="${h}">${t}</a>`);
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'); // non-greedy: spans nested *italic*
  s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
  s = s.replace(/@@C(\d+)@@/g, (m, i) => codes[+i]);
  return s;
}

const DIAGRAM_CAP = "Figure 1 — Ultropic's deterministic engine and generative coach work over the athlete's real training data. The LLM proposes; deterministic code validates and clamps.";

function blockToHtml(block, opts = {}) {
  const trimmed = block.trim();
  if (trimmed === '@@DIAGRAM@@') {
    const cap = opts.diagramCaption === false ? '' : `<figcaption>${DIAGRAM_CAP}</figcaption>`;
    return `<figure class="diagram">${svg}${cap}</figure>`;
  }
  const lines = block.split('\n');
  if (lines.length === 1 && /^#{1,4}\s/.test(lines[0])) {
    const m = lines[0].match(/^(#{1,4})\s+(.*)$/);
    return `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`;
  }
  if (/^---+$/.test(trimmed)) return '<hr>';
  if (lines.every((l) => /^>\s?/.test(l))) {
    return `<blockquote>${inline(lines.map((l) => l.replace(/^>\s?/, '')).join(' '))}</blockquote>`;
  }
  if (lines.length >= 2 && lines[0].includes('|') && /^[\s|:-]+$/.test(lines[1].trim()) && lines[1].includes('-')) {
    const row = (l) => l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
    const head = row(lines[0]);
    const body = lines.slice(2).filter((l) => l.includes('|')).map(row);
    let h = '<table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
    h += body.map((r) => '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('');
    return h + '</tbody></table>';
  }
  if (lines.every((l) => /^- /.test(l))) return '<ul>' + lines.map((l) => `<li>${inline(l.replace(/^- /, ''))}</li>`).join('') + '</ul>';
  if (lines.every((l) => /^\d+\.\s/.test(l))) return '<ol>' + lines.map((l) => `<li>${inline(l.replace(/^\d+\.\s/, ''))}</li>`).join('') + '</ol>';
  return `<p>${inline(lines.join(' '))}</p>`;
}

function mdToHtml(md, opts = {}) {
  const withDiagram = md
    .replace(/^!\[.*$/m, '')
    .replace(/^<\/?details>.*$/gm, '')
    .replace(/^<summary>.*$/gm, '')
    .replace(/```[\s\S]*?```/, '@@DIAGRAM@@');
  return withDiagram.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean).map((b) => blockToHtml(b, opts)).join('\n');
}

const CSS = `
  :root { --ink:#0F172A; --muted:#64748B; --faint:#94A3B8; --accent:#C9692A; --accent-soft:#FBF3E8; --line:#E6E2DC; --slate-soft:#EEF2F6; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: var(--ink); font-size: 10.4pt; line-height: 1.5; margin: 0; }
  p { margin: 0 0 9px; }
  strong { font-weight: 650; }
  em { color: #334155; }
  a { color: var(--accent); text-decoration: none; border-bottom: 1px solid #E7C9AD; }
  code { font-family: 'SF Mono', ui-monospace, Menlo, Consolas, monospace; font-size: 9.1pt; background: #F4F5F7; border: 1px solid #E7E9ED; border-radius: 4px; padding: 0.5px 4px; color: #334155; }
  h1 { font-size: 25pt; line-height: 1.12; font-weight: 750; letter-spacing: -0.5px; margin: 0 0 4px; }
  h2 { font-size: 14.5pt; font-weight: 700; margin: 26px 0 10px; padding-top: 12px; border-top: 2px solid var(--accent); letter-spacing: -0.2px; break-after: avoid; break-inside: avoid; }
  h3 { font-size: 11.4pt; font-weight: 680; color: #1E293B; margin: 16px 0 7px; break-after: avoid; }
  h2 em, h3 em { color: var(--muted); font-weight: 600; font-size: 0.82em; }
  ul, ol { margin: 0 0 10px; padding-left: 20px; }
  li { margin: 0 0 4.5px; }
  li::marker { color: var(--faint); }
  ol > li::marker { color: var(--accent); font-weight: 650; }
  hr { border: none; border-top: 1px solid var(--line); margin: 20px 0; }
  blockquote { margin: 12px 0; padding: 10px 16px; background: var(--accent-soft); border-left: 3px solid var(--accent); border-radius: 0 6px 6px 0; font-size: 11pt; }
  blockquote strong { font-weight: 680; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 14px; font-size: 9.5pt; break-inside: avoid; }
  thead th { background: var(--slate-soft); text-align: left; font-weight: 680; color: #1E293B; padding: 6px 9px; border-bottom: 1.5px solid #CBD5E1; }
  td { padding: 6px 9px; border-bottom: 1px solid #EAEDF1; vertical-align: top; }
  tbody tr:nth-child(even) td { background: #FBFBFC; }
  td:first-child { font-weight: 600; color: #283548; white-space: nowrap; }
  table.wide td:first-child { white-space: normal; }
  figure.diagram { margin: 14px 0 16px; text-align: center; break-inside: avoid; }
  figure.diagram svg { width: 100%; max-width: 100%; height: auto; border: 1px solid var(--line); border-radius: 10px; background: #FBFAF8; }
  figcaption { font-size: 8.8pt; color: var(--muted); margin-top: 7px; text-align: center; }
  .lede { font-size: 11.6pt; color: #334155; font-style: italic; margin: 6px 0 14px; line-height: 1.45; }
  .meta { font-size: 9.4pt; color: var(--muted); margin: 0 0 18px; }
  .cover-rule { height: 4px; width: 64px; background: var(--accent); border-radius: 2px; margin: 14px 0 18px; }
`;

function page(title, bodyHtml, extraCss = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${CSS}${extraCss}</style></head><body>${bodyHtml}</body></html>`;
}

function widenProseTables(html) {
  return html.replace(/<table>(<thead><tr><th>(Tool|Layer)<\/th>)/g, '<table class="wide">$1');
}

const fullMd = readFileSync('Ultropic-Technical-Architecture.md', 'utf8');
let fullBody = mdToHtml(fullMd);
fullBody = widenProseTables(fullBody);
fullBody = fullBody.replace(/<p><em>(An AI running coach[\s\S]*?)<\/em><\/p>/, '<p class="lede">$1</p>');
fullBody = fullBody.replace(/<p>(Built and maintained solo:[\s\S]*?)<\/p>/, '<div class="cover-rule"></div><p class="meta">$1</p>');
writeFileSync('.arch-build/full.html', page('Ultropic — Technical Architecture', fullBody));

const headerTpl = '<div style="font-size:7.5px;color:#A6AEB9;width:100%;padding:3px 16mm 0;text-align:right;">Ultropic — Technical Architecture</div>';
const footerTpl = '<div style="font-size:7.5px;color:#A6AEB9;width:100%;padding:0 16mm 3px;text-align:center;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>';

const browser = await chromium.launch({ channel: 'chrome' });

async function render(htmlPath, pdfPath, { margin, header = true } = {}) {
  const p = await browser.newPage();
  await p.goto('file://' + process.cwd() + '/' + htmlPath, { waitUntil: 'networkidle' });
  await p.pdf({
    path: pdfPath, format: 'A4', printBackground: true,
    displayHeaderFooter: header,
    headerTemplate: header ? headerTpl : '<div></div>',
    footerTemplate: header ? footerTpl : '<div></div>',
    margin: margin || { top: '17mm', bottom: '15mm', left: '16mm', right: '16mm' },
  });
  await p.close();
}

await render('.arch-build/full.html', 'Ultropic-Technical-Architecture.pdf');

// ---- One-page summary ----
const oneMd = readFileSync('.arch-build/Ultropic-Architecture-1page.md', 'utf8');
let oneBody = mdToHtml(oneMd, { diagramCaption: false });
oneBody = widenProseTables(oneBody);
oneBody = oneBody.replace(/<p><em>(A production AI running coach[\s\S]*?)<\/em><\/p>/, '<p class="lede">$1</p>');
const oneCss = `
  body { font-size: 8.3pt; line-height: 1.36; }
  h1 { font-size: 18pt; margin: 0 0 2px; }
  .lede { font-size: 9.3pt; margin: 4px 0 8px; }
  h2 { font-size: 10.5pt; margin: 9px 0 4px; padding-top: 5px; border-top: 1.5px solid var(--accent); }
  h3 { font-size: 9pt; margin: 7px 0 3px; }
  p { margin: 0 0 4px; }
  ul, ol { margin: 0 0 4px; padding-left: 16px; }
  li { margin: 0 0 1.5px; }
  figure.diagram { margin: 4px 0 5px; }
  figure.diagram svg { width: 57%; }
  table { font-size: 8pt; margin: 5px 0 7px; }
  thead th, td { padding: 3px 6px; }
  hr { margin: 8px 0; }
`;
writeFileSync('.arch-build/one.html', page('Ultropic — Architecture (1-page)', oneBody, oneCss));
await render('.arch-build/one.html', 'Ultropic-Architecture-Summary.pdf', {
  margin: { top: '11mm', bottom: '10mm', left: '13mm', right: '13mm' }, header: false,
});

await browser.close();
console.log('done');
