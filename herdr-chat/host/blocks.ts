// Assistant text → render blocks (protocol.md "Block"): CommonMark fenced code
// (``` and ~~~, info strings, fences inside list items) split out of the prose, and
// the images in the prose (mdimages.ts). Pure; highlighting, mermaid rendering and
// the images' files are added by render.ts.
import { MAX_PICTURES, splitImages, type ProseLine } from "./mdimages.ts";

export type RawBlock =
  | { type: "markdown"; text: string }
  | { type: "code"; lang: string | null; code: string; open: boolean }
  | { type: "mermaid"; source: string; open: boolean }
  /** `end`: where its syntax ends in the text (line breaks counted as one). `text`: a link that stands for it. */
  | { type: "image"; src: string; alt: string; name: string; text: string; end: number };

const OPEN_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const LIST_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;

function width(ws: string): number {
  let n = 0;
  for (const c of ws) n += c === "\t" ? 4 - (n % 4) : 1;
  return n;
}

/** Every line break Markdown knows, a lone CR too, as `\n`. */
export const lineBreaks = (s: string) => s.replace(/\r\n?/g, "\n");

/** Blank as Markdown sees it: a no-break space is text. */
const blank = (line: string) => /^[ \t]*$/.test(line);

/** Removes up to `n` columns of leading whitespace. */
function dedent(line: string, n: number): string {
  let col = 0;
  let i = 0;
  while (i < line.length && col < n && (line[i] === " " || line[i] === "\t")) {
    col += line[i] === "\t" ? 4 - (col % 4) : 1;
    i++;
  }
  return line.slice(i);
}

function langOf(info: string): string | null {
  const w = info.trim().split(/\s+/)[0] ?? "";
  const lang = w.replace(/^\{\.?/, "").replace(/[{}].*$/, "");
  return lang ? lang : null;
}

/**
 * Splits markdown into prose and fenced blocks, in order. A fence that isn't
 * closed by the end of `text` is `open` while `streaming` (afterwards it
 * runs to the end, as in CommonMark).
 */
export function splitBlocks(text: string, streaming: boolean): RawBlock[] {
  const out: RawBlock[] = [];
  let md: ProseLine[] = [];
  let mdStart = 0; // where `md` starts in the text
  let at = 0; // where the current line starts
  let room = MAX_PICTURES;
  let fence: { char: string; len: number; indent: number; lang: string | null; lines: string[] } | null = null;
  // List context: the content column of the current list item, so an indented fence inside it counts.
  let listCol = -1;
  // A list or footnote came before: what is indented may be its text, so it isn't surely code.
  let nested = false;

  const flushMd = (atEnd: boolean) => {
    for (const p of splitImages(md, atEnd && streaming, room)) {
      if (p.type === "image") {
        room--;
        out.push({ ...p, end: mdStart + p.end });
        continue;
      }
      const lines = p.text.split("\n");
      while (lines.length && !lines[0]!.trim()) lines.shift();
      while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
      if (lines.length) out.push({ type: "markdown", text: lines.join("\n") });
    }
    md = [];
  };
  const emitFence = (open: boolean) => {
    const f = fence!;
    const code = f.lines.join("\n");
    if (f.lang?.toLowerCase() === "mermaid") out.push({ type: "mermaid", source: code, open });
    else out.push({ type: "code", lang: f.lang, code, open });
    fence = null;
  };

  for (const line of lineBreaks(text).split("\n")) {
    const start = at;
    at += line.length + 1;
    if (fence) {
      const f: { char: string; len: number; indent: number } = fence;
      const close = /^([ \t]*)(`+|~+)[ \t]*$/.exec(line);
      if (close && close[2]![0] === f.char && close[2]!.length >= f.len && width(close[1]!) <= f.indent + 3) {
        emitFence(false);
        continue;
      }
      fence.lines.push(dedent(line, f.indent));
      continue;
    }
    const m = OPEN_RE.exec(line);
    if (m) {
      const indent = width(m[1]!);
      const marker = m[2]!;
      const info = m[3]!;
      const valid = !(marker[0] === "`" && info.includes("`"));
      const placed = indent <= 3 || (listCol >= 0 && indent >= listCol && indent <= listCol + 3);
      if (valid && placed) {
        flushMd(false);
        fence = { char: marker[0]!, len: marker.length, indent, lang: langOf(info), lines: [] };
        continue;
      }
    }
    const li = LIST_RE.exec(line);
    // Indented code: four columns past where text would start, after a blank line or more of it.
    const prev = md.at(-1);
    const code = !blank(line) && width(/^[ \t]*/.exec(line)![0]) >= Math.max(0, listCol) + 4 && (!prev || blank(prev.text) || prev.code);
    nested ||= Boolean(li) || /^[ \t]*\[\^/.test(line);
    if (li) listCol = width(li[1]!) + li[2]!.length + Math.max(1, width(li[3]!));
    // (Not right after a line of text: that only continues the item's paragraph.)
    else if (!blank(line) && width(/^[ \t]*/.exec(line)![0]) === 0 && (!prev || blank(prev.text))) listCol = -1;
    if (!md.length) mdStart = start;
    md.push({ text: line, code, sure: !nested, col: listCol });
  }
  if (fence) emitFence(streaming);
  flushMd(true);
  return out;
}
