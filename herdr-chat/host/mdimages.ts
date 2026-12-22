// Markdown images in a stretch of prose (no fences: blocks.ts took those out) → the prose around them
// and the images, in order. Pure text work: what a path points at is pictures.ts's to check.
// A web image is never an image here: it becomes a link in the prose, so nothing loads it.

/** One line of prose. `code`: an indented code block's; `sure`: whatever Markdown view reads it. `col`: the content column of the list item it is in, else -1. */
export type ProseLine = { text: string; code: boolean; sure: boolean; col: number };
/** `end`: where the image's syntax ends, counted from the start of the prose. `text`: a link that stands for it, for a mod that can't draw it. */
export type ProsePart = { type: "markdown"; text: string } | { type: "image"; src: string; alt: string; name: string; text: string; end: number };

/** Images drawn per reply; the rest are links. */
export const MAX_PICTURES = 20;

const WEB = /^https?:/i;
const TITLE = String.raw`(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))?\s*`;
const DEST_ANGLE = new RegExp(String.raw`^\(\s*<([^<>\n]*)>${TITLE}\)`);
const DEST_PLAIN = new RegExp(String.raw`^\(\s*([^\s<()][^\s()]*)${TITLE}\)`);
const TITLE_END = new RegExp(String.raw`\s+(?:"[^"]*"|'[^']*')$`);
// What a paragraph can't run past: a blank line, a list item, a heading or its underline, a rule, a quote, HTML, a table row.
// Too early is safe (a code span reads as text, so its web images are links), too late isn't.
const PARA_END = /\n(?=[ \t]*(?:\n|$|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|#{1,6}(?:\s|$)|=+[ \t]*(?:\n|$)|-+[ \t]*(?:\n|$)|(?:[*_-][ \t]*){3,}(?:\n|$)|[>|<]))/g;
/** The longest alt text and path read: past it, it's text. */
const MAX_ALT = 1000;
const MAX_PATH = 4096;
/** What is left of a line once its image is taken out, when that was all it held. */
const ONLY_MARKER = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]*(?:\[[ xX]\][ \t]*)?|#{1,6}[ \t]*)?$/;
const TABLE_RULE = /^[ \t>]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const unescape = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/** The file name a path or address ends in, for a label. */
export function nameOf(src: string): string {
  if (/^data:/i.test(src)) return "embedded picture";
  const bare = WEB.test(src) ? src.replace(/[?#].*$/, "").replace(/^https?:\/\/([^/]*)\/?$/i, "$1") : src;
  let name = bare.split(/[\\/]/).filter(Boolean).at(-1) ?? bare;
  try {
    name = decodeURIComponent(name);
  } catch {}
  name = name.replace(/[\s\p{C}]+/gu, " ").trim();
  return name.length > 80 ? `${name.slice(0, 40)}…${name.slice(-30)}` : name;
}

/**
 * What a Markdown view could load a picture for, other than `![alt](…)`: a reference image (`![alt][ref]`) and HTML.
 * Herdr's view loads none of them (checked on 0.1.21, Linux); escaped in the prose they stay text in any other too.
 * Code is left as written: people copy it.
 */
const HTML_MEDIA = /^<(?=(?:img|image|picture|source|video|audio|iframe|object|embed)\b)/i;

/** An image with nothing in it that a view could read as another one. */
const PLAIN_IMAGE = /^!\[[^[\]<&`\\]*\]\([^\s<&()`\\]*\)$/;
/** The start of a picture, or what may become one when more text comes. */
const MAYBE_MEDIA = /!\[|!$|<(?=[a-z]{0,6}$|(?:img|image|picture|source|video|audio|iframe|object|embed)\b)/i;

function link(alt: string, src: string): string {
  const label = (!/\]\(/.test(alt) && unescape(alt).trim() || nameOf(src)).replace(/[\\[\]|*_`!&~]/g, "\\$&").replace(/</g, "&lt;");
  if (/^data:/i.test(src)) return label;
  const to = src.replace(/[<>`|!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/\\/g, "\\\\");
  return `[${label}](${/[\s()]/.test(to) ? `<${to}>` : to})`;
}

/** `md` with `link` after it: a `!` right before a link would make it an image again. */
const join = (md: string, link: string) => (/(?:^|[^\\])(?:\\\\)*!$/.test(md) ? `${md.slice(0, -1)}\\!` : md) + link;

type Found = { src: string; alt: string; end: number };

/** `(destination "title")` at `at`; "open" when `s` ends inside it. Spaces in a bare path are kept: agents write them. */
function destination(s: string, at: number, live: boolean): { src: string; end: number } | "open" | null {
  if (/^\(\s*<?data:/i.test(s.slice(at, at + 20))) {
    const end = s.indexOf(")", at);
    return end < 0 ? (live ? "open" : null) : { src: "data:", end: end + 1 };
  }
  const nl = s.slice(at, at + MAX_PATH).indexOf("\n");
  const rest = s.slice(at, at + (nl < 0 ? MAX_PATH : nl));
  const m = DEST_ANGLE.exec(rest) ?? DEST_PLAIN.exec(rest);
  if (m) return { src: unescape(m[1]!), end: at + m[0].length };
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "\\" && /[()\\]/.test(rest[i + 1] ?? "")) i++;
    else if (rest[i] === "(") depth++;
    else if (rest[i] === ")" && --depth === 0) {
      const src = unescape(rest.slice(1, i).trim().replace(TITLE_END, "")).replace(/^<(.*)>$/, "$1");
      return src ? { src, end: at + i + 1 } : null;
    }
  }
  return live && nl < 0 && rest.length < MAX_PATH ? "open" : null;
}

/** `![alt](…)` at `at`; "open" when more text could still finish it. */
function imageAt(s: string, at: number, stop: number, live: boolean): Found | "open" | null {
  const growing = live && stop === s.length && stop - at < MAX_ALT;
  stop = Math.min(stop, at + MAX_ALT);
  let depth = 1;
  let i = at + 2;
  for (; i < stop && depth > 0; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "[") depth++;
    else if (s[i] === "]") depth--;
  }
  if (depth > 0) return growing ? "open" : null;
  if (i >= s.length) return growing ? "open" : null;
  if (s[i] !== "(") return null;
  const d = destination(s, i, live);
  if (d === null || d === "open") return d;
  return { src: d.src, alt: s.slice(at + 2, i - 1), end: d.end };
}

/** `lines` as prose and images. `live`: more text may follow, so a half-written image at the end is held back. `room`: how many images may still be drawn. */
export function splitImages(lines: ProseLine[], live: boolean, room = MAX_PICTURES): ProsePart[] {
  const s = lines.map((l) => l.text).join("\n");
  if (!s.includes("![") && !/<[a-z]/i.test(s) && !(live && s.endsWith("!"))) return [{ type: "markdown", text: s }];
  const starts: number[] = [];
  let n = 0;
  for (const l of lines) {
    starts.push(n);
    n += l.text.length + 1;
  }
  const inTable = tableLines(lines);

  const out: ProsePart[] = [];
  let md = ""; // the prose since the last image
  let last = 0; // `s` up to here is in `md` or `out`
  let after: { col: number; quote: string; close: string } | null = null; // the image the prose in `md` follows
  let below: ProsePart[] = []; // a table's images: they go under it
  let left = room;
  let tries = 2000; // a reply of nothing but `![` stays quick to read

  const flush = (beforeImage: boolean) => {
    let text = md;
    md = "";
    if (after) {
      const { col, quote, close } = after;
      if (close && text.startsWith(close)) text = text.slice(close.length);
      const [first = "", ...rest] = text.split("\n");
      const head = first.trim().replace(/^[.,;:]$/, "");
      // Text that hung under the image's list item isn't in a list any more: at its old indent it would read as code.
      let hangs = col > 0;
      text = [head && quote + head, ...rest.map((l) => {
        const indent = /^[ \t]*/.exec(l)![0].length;
        if (l.trim() && indent < col) hangs = false;
        return hangs ? l.slice(Math.min(col, indent)) : l;
      })].join("\n");
      after = null;
    }
    if (beforeImage) {
      const nl = text.lastIndexOf("\n");
      if (ONLY_MARKER.test(text.slice(nl + 1))) text = text.slice(0, Math.max(0, nl));
      text = text.trimEnd();
    }
    if (text.trim()) out.push({ type: "markdown", text });
  };

  let line = 0;
  let i = 0;
  let paraStop = -1;
  let open = false; // nothing after this is surely code: an HTML comment or the like has started, which runs past blank lines
  let codeTo = -1; // the end of code that isn't surely code: its pictures on this computer stay text, its web ones are links
  let doubt = -1; // where this paragraph last had what can change how a view pairs backticks: a link, HTML, a `\\`, a `|`, code over two lines, a web address (it may take a backtick in)
  while (i < s.length) {
    while (line + 1 < lines.length && i >= starts[line + 1]!) line++;
    const cur = lines[line]!;
    // A table is over: its images go here.
    if (below.length && !inTable[line]) {
      md += s.slice(last, starts[line]!);
      last = starts[line]!;
      flush(false);
      out.push(...below);
      below = [];
    }
    if (cur.code) {
      codeTo = starts[line]! + cur.text.length;
      if (cur.sure && !open) {
        i = codeTo + 1;
        continue;
      }
    }
    const c = s[i]!;
    const tag = c === "\\" ? i + 1 : i;
    if (s[tag] === "<" && HTML_MEDIA.test(s.slice(tag, tag + 12))) {
      md += s.slice(last, i) + "&lt;"; // (not a backslash: inside an HTML block that escapes nothing)
      last = i = tag + 1;
      continue;
    }
    if (/[\\[\]|]/.test(c) || s.startsWith("://", i) || /^www\./i.test(s.slice(i, i + 4))) doubt = i;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "<" && /[a-z!/?]/i.test(s[i + 1] ?? "")) {
      doubt = i;
      open ||= /^<(?:[!?]|(?:pre|script|style|textarea)\b)/i.test(s.slice(i, i + 10));
    }
    if (c !== "`" && c !== "!" && c !== "[") {
      i++;
      continue;
    }
    if (paraStop <= i) {
      PARA_END.lastIndex = i;
      paraStop = PARA_END.exec(s)?.index ?? s.length;
      PARA_END.lastIndex = 0;
    }
    if (c === "`") {
      const run = /^`+/.exec(s.slice(i, paraStop))![0].length;
      const close = closing(s, i + run, paraStop, run);
      // In doubt a view may pair the backticks another way: then no web image in it may stay.
      const sure = !open && !(doubt >= 0 && !/\n[ \t]*\n/.test(s.slice(doubt, i)));
      if (i < codeTo) i += run; // the end of code that isn't surely code
      else if (close >= 0 && sure && !/[\n|]/.test(s.slice(i, close))) i = close + run;
      else if (close < 0 && live && paraStop === s.length) {
        // Still being written: what follows may be code. From what could be a picture on, it waits for the rest.
        const held = s.slice(i).search(MAYBE_MEDIA);
        if (held >= 0) {
          md += s.slice(last, i + held);
          last = s.length;
        }
        i = s.length;
      } else {
        doubt = i;
        if (close >= 0) codeTo = close + run;
        i += run;
      }
      continue;
    }
    const linked = c === "[" && s.startsWith("![", i + 1);
    // The first characters of an image to come: `!`, or `[!` of a linked one.
    if (live && (c === "[" ? s[i + 1] === "!" && i === s.length - 2 : i === s.length - 1 && /^\s?$/.test(s[i - 1] ?? ""))) {
      md += s.slice(last, i);
      last = s.length;
      break;
    }
    const image = c === "!" && s[i + 1] === "[";
    // Not an image this reads: escaped, so the view doesn't read one either.
    const leave = () => {
      if (image) {
        md += s.slice(last, i + 1) + "\\";
        last = i + 1;
      }
      i++;
    };
    if ((!linked && !image) || tries-- <= 0) {
      leave();
      continue;
    }
    let img = imageAt(s, linked ? i + 1 : i, paraStop, live);
    let href = "";
    if (linked && img && img !== "open") {
      if (live && img.end >= s.length - 1 && /^\]?$/.test(s.slice(img.end))) img = "open";
      else if (s.startsWith("](", img.end)) {
        const d = destination(s, img.end + 1, live);
        if (d === "open") img = "open";
        else if (d) {
          href = d.src;
          img = { ...img, end: d.end };
        }
      }
    }
    if (img === "open") {
      md += s.slice(last, i);
      last = s.length;
      break;
    }
    if (!img || (linked && !href)) {
      leave(); // `[` alone: the image after it is read on its own
      continue;
    }
    const { src, alt, end } = img;
    if (i < codeTo && !/^(?:https?:|file:|\/\/)/i.test(src)) {
      if (PLAIN_IMAGE.test(s.slice(i, end))) i = end;
      else leave();
      continue;
    }
    md += s.slice(last, i);
    last = i = end;
    if (WEB.test(src)) {
      md = join(md, link(alt, href || src));
      continue;
    }
    if (left <= 0) {
      md = join(md, link(alt, src));
      continue;
    }
    left--;
    const part: ProsePart = { type: "image", src, alt: unescape(alt).replace(/\s+/g, " ").trim(), name: nameOf(src), text: link(alt, src), end };
    const elsewhere = href && href !== src ? link("", href) : "";
    if (inTable[line]) {
      md = join(md, elsewhere || link(alt, src));
      below.push(part);
      continue;
    }
    // `**![a](b)**`: the emphasis was around the image only.
    const mark = /(?:^|\s)(\*{1,3}|_{1,3})$/.exec(md)?.[1] ?? "";
    const close = mark && s.startsWith(mark, end) ? mark : "";
    if (close) md = md.slice(0, -close.length);
    flush(true);
    out.push(part);
    // What followed the image on its line starts a block now, and may read as a list there.
    if (!/^[ \t]*(?:\n|$)/.test(s.slice(end))) open = true;
    after = { col: cur.col, quote: /^[ \t]*(?:>[ \t]?)+/.exec(cur.text)?.[0] ?? "", close };
    if (elsewhere) md = close + elsewhere;
  }
  md += s.slice(last);
  flush(false);
  out.push(...below);
  return out;
}

/** The next run of exactly `run` backticks in [from, stop), or -1. */
function closing(s: string, from: number, stop: number, run: number): number {
  for (let i = from; i < stop; ) {
    if (s[i] !== "`") {
      i++;
      continue;
    }
    let j = i;
    while (j < stop && s[j] === "`") j++;
    if (j - i === run) return i;
    i = j;
  }
  return -1;
}

/** Which lines are a table's: the row over its `|---|` line, that line, and the rows under it. */
function tableLines(lines: ProseLine[]): boolean[] {
  const t = lines.map(() => false);
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]!.text.includes("|") || !TABLE_RULE.test(lines[i]!.text) || !lines[i - 1]!.text.includes("|")) continue;
    t[i - 1] = true;
    for (; i < lines.length && lines[i]!.text.trim(); i++) t[i] = true;
  }
  return t;
}
