// Pure-JS markdown composer helpers: list continuation, Tab indent/outdent,
// and Option #2 line-start inline token conversion (testable without GPUI).

const FENCE_RE = /^[ \t]*(```|~~~)/;
const UNORDERED_RE = /^([ \t]*)([-*]) ([ \t]*)(.*)$/;
const ORDERED_RE = /^([ \t]*)(\d+)\. ([ \t]*)(.*)$/;
const QUOTE_RE = /^([ \t]*)(>) ([ \t]*)(.*)$/;
const MARKER_RE = /^([ \t]*)([-*>]) /;

/**
 * Computes the Shift+Enter continuation prefix for the text before the cursor
 * on the current line. Returns:
 * - `"\n<indent>..."` to continue the list or blockquote
 * - `""` when the line is only an empty marker (caller exits the list)
 * - `null` when the line is not a list item or blockquote
 */
export function nextLinePrefix(lineBeforeCursor) {
  const line = String(lineBeforeCursor ?? "");
  let m = UNORDERED_RE.exec(line);
  if (m) return m[4] ? `\n${m[1]}${m[2]} ` : "";
  m = ORDERED_RE.exec(line);
  if (m) return m[4] ? `\n${m[1]}${Number(m[2]) + 1}. ` : "";
  m = QUOTE_RE.exec(line);
  if (m) return m[4] ? `\n${m[1]}> ` : "";
  return null;
}

/**
 * Applies smart Shift+Enter markdown continuation to `text` at `range`.
 * Returns `{ text, range, replaceRange, insert, exited }` or `null` for plain lines.
 */
export function applyShiftEnter(text, range) {
  const s = String(text ?? "");
  const start = Math.max(0, Math.min(s.length, range?.start ?? s.length));
  const end = Math.max(start, Math.min(s.length, range?.end ?? start));
  const lineStart = s.lastIndexOf("\n", start - 1) + 1;
  const prefix = nextLinePrefix(s.slice(lineStart, start));
  if (prefix === null) return null;
  if (prefix === "") {
    const nextText = s.slice(0, lineStart) + "\n" + s.slice(end);
    const cursor = lineStart + 1;
    return { text: nextText, range: { start: cursor, end: cursor }, replaceRange: { start: lineStart, end }, insert: "\n", exited: true };
  }
  const nextText = s.slice(0, start) + prefix + s.slice(end);
  const cursor = start + prefix.length;
  return { text: nextText, range: { start: cursor, end: cursor }, replaceRange: { start, end }, insert: prefix, exited: false };
}

/**
 * Indents (by 2 spaces) or outdents (removes up to 2 leading spaces or 1 tab)
 * all lines covered by `range`, returning `{ text, range, changed }`.
 */
export function indentLines(text, range, outdent = false) {
  const s = String(text ?? "");
  const lo = Math.max(0, Math.min(s.length, Math.min(range?.start ?? 0, range?.end ?? 0)));
  const hi = Math.max(lo, Math.min(s.length, Math.max(range?.start ?? lo, range?.end ?? lo)));
  const lineStart = s.lastIndexOf("\n", lo - 1) + 1;
  const effHi = hi > lo && s[hi - 1] === "\n" ? hi - 1 : hi;
  let blockEnd = s.indexOf("\n", effHi);
  if (blockEnd === -1) blockEnd = s.length;

  const lines = s.slice(lineStart, blockEnd).split("\n");
  let offset = lineStart;
  let deltaStart = 0;
  let deltaEnd = 0;
  const out = [];

  for (const line of lines) {
    if (!outdent) {
      out.push("  " + line);
      if (lo >= offset) deltaStart += 2;
      if (hi >= offset) deltaEnd += 2;
    } else {
      const m = /^(?: {1,2}|\t)/.exec(line);
      const removed = m ? m[0].length : 0;
      out.push(line.slice(removed));
      if (lo > offset) deltaStart -= Math.min(removed, lo - offset);
      if (hi > offset) deltaEnd -= Math.min(removed, hi - offset);
    }
    offset += line.length + 1;
  }

  const nextText = s.slice(0, lineStart) + out.join("\n") + s.slice(blockEnd);
  return {
    text: nextText,
    range: { start: Math.max(0, lo + deltaStart), end: Math.max(0, hi + deltaEnd) },
    changed: nextText !== s,
  };
}

/** Returns true if any line covered by `range` has leading spaces/tab to outdent. */
export function hasLeadingIndent(text, range) {
  return indentLines(text, range, true).changed;
}

/**
 * Finds line-start `- `, `* `, and `> ` markers outside fenced code blocks
 * for Option #2 inline token rendering (`•` and `|`).
 */
export function findLineStartMarkers(text) {
  const s = String(text ?? "");
  if (!s) return [];
  const lines = s.split("\n");
  const out = [];
  let offset = 0;
  let inFence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
    } else if (!inFence) {
      const m = MARKER_RE.exec(line);
      if (m) {
        const start = offset + m[1].length;
        const raw = `${m[2]} `;
        const isQuote = m[2] === ">";
        out.push({
          range: { start, end: start + raw.length },
          token: { id: isQuote ? "md:quote" : "md:bullet", text: raw, label: isQuote ? "|" : "•" },
        });
      }
    }
    offset += line.length + 1;
  }
  return out;
}

/**
 * Converts any `md:` inline line-start tokens in `text` back to raw `- ` / `* ` / `> ` Markdown.
 * Safe against stale/out-of-bounds token ranges.
 */
export function exportMessage(text, tokens = []) {
  const s = String(text ?? "");
  if (!Array.isArray(tokens) || !tokens.length) return s;
  const mdTokens = tokens
    .filter((t) => t?.token?.id?.startsWith("md:") && t.range && Number.isInteger(t.range.start) && Number.isInteger(t.range.end))
    .filter((t) => t.range.start >= 0 && t.range.end >= t.range.start && t.range.end <= s.length)
    .sort((a, b) => a.range.start - b.range.start);
  if (!mdTokens.length) return s;

  let out = "";
  let at = 0;
  for (const { range, token } of mdTokens) {
    if (range.start < at) continue;
    out += s.slice(at, range.start);
    out += token.text || (token.id.startsWith("md:quote") ? "> " : "- ");
    at = range.end;
  }
  return out + s.slice(at);
}

function charWidth14_5(ch) {
  if (ch === " ") return 4.0;
  if (ch === "\t") return 16.0;
  if (/[ilIjtfr!|.,:;'`]/.test(ch)) return 4.3;
  if (/[()[\]{}/\\\-"\*]/.test(ch)) return 5.2;
  if (/[mwMW@%]/.test(ch)) return 11.5;
  if (/[A-ZÅÄÖÉÜ]/.test(ch)) return 9.6;
  if ((ch.codePointAt(0) ?? 0) > 0x2e80) return 14.5;
  return 7.8;
}

function measureWidth14_5(s) {
  let w = 0;
  for (const ch of s) w += charWidth14_5(ch);
  return w;
}

function countVisualLines(line, width) {
  if (!line) return 1;
  let rows = 1;
  let curW = 0;
  for (const tok of String(line).split(/(\s+)/)) {
    if (!tok) continue;
    const w = measureWidth14_5(tok);
    if (/^\s+$/.test(tok)) {
      if (curW + w <= width) curW += w;
    } else {
      if (curW > 0 && curW + w > width) {
        rows++;
        curW = 0;
      }
      if (w > width) {
        const extra = Math.floor(w / width);
        rows += extra;
        curW = w - extra * width;
      } else {
        curW += w;
      }
    }
  }
  return Math.max(1, rows);
}

/**
 * Whether `text` surely fits in `maxRows` rows. Widths are estimated, so every line that wraps, or nearly does,
 * counts as one row more.
 */
export function fitsRows(text, contentWidth, maxRows) {
  const width = Math.max(80, Number(contentWidth) || 680);
  let rows = 0;
  for (const line of String(text ?? "").split("\n")) {
    const n = countVisualLines(line, width);
    rows += n > 1 || measureWidth14_5(line) > width * 0.85 ? n + 1 : 1;
    if (rows > maxRows) return false;
  }
  return true;
}

/**
 * Estimates visual row ranges and pixel vertical bar coordinates for contiguous
 * `> ` blockquote blocks inside the wrapping composer textarea.
 */
export function quoteBarRanges(text, contentWidth, lineHeight = 21.5, { markdownTokens = true, topPad = 2, insetY = 3 } = {}) {
  const s = String(text ?? "");
  if (!markdownTokens || !s) return [];
  const width = Math.max(80, Number(contentWidth) || 680);
  const runs = [];
  let row = 0;
  let inFence = false;
  let openRun = null;

  for (const line of s.split("\n")) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      if (openRun) { runs.push(openRun); openRun = null; }
      row += countVisualLines(line, width);
      continue;
    }
    const m = !inFence ? /^([ \t]*)> (.*)$/.exec(line) : null;
    if (m) {
      const indentCols = m[1].replace(/\t/g, "  ").length;
      const lineRows = countVisualLines(m[1] + m[2], width);
      if (openRun && openRun.indent === indentCols) {
        openRun.rows += lineRows;
      } else {
        if (openRun) runs.push(openRun);
        openRun = { startRow: row, rows: lineRows, indent: indentCols };
      }
      row += lineRows;
    } else {
      if (openRun) { runs.push(openRun); openRun = null; }
      row += countVisualLines(line, width);
    }
  }
  if (openRun) runs.push(openRun);

  return runs.map((r) => ({
    startRow: r.startRow,
    rows: r.rows,
    indent: r.indent,
    top: Math.round(topPad + r.startRow * lineHeight + insetY),
    height: Math.max(12, Math.round(r.rows * lineHeight - insetY * 2)),
  }));
}
