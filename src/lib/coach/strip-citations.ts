// Remove OpenAI file_search / web_search citation markers from model output.
// The tool injects citations delimited by invisible private-use unicode chars
// (around U+E200); when those delimiters get dropped by copy/paste or a
// renderer, the user is left with gibberish like "fileciteturn0file2". Our
// "never cite sources" instruction doesn't stop the tool from emitting them, so
// we strip them everywhere we surface model text (coach chat + post-run
// feedback). Defensive: removes the delimited spans, any stray delimiters, and
// the bare ASCII residue if the delimiters were already dropped.

// OpenAI's citation private-use delimiter range (U+E200–U+E20F). Built via
// RegExp from an ASCII-only string so no invisible chars live in source.
const DELIM = "[\\uE200-\\uE20F]";
const SPAN_RE = new RegExp(`${DELIM}[\\s\\S]*?${DELIM}`, "gu");
const STRAY_RE = new RegExp(DELIM, "gu");
const ASCII_CITE_RE = /(?:file)?cite(?:turn\d+\w+)+/gi;
const ASCII_TURN_RE = /turn\d+(?:file|search|news|view|image)\d+/gi;

export function stripCitations(text: string): string {
  if (!text) return "";
  return text
    .replace(SPAN_RE, "")
    .replace(STRAY_RE, "")
    .replace(ASCII_CITE_RE, "")
    .replace(ASCII_TURN_RE, "")
    .replace(/\s+([.,;!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
