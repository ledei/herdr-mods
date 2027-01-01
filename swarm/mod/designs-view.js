// The Plan tab: its document picker (design: QuestPlanDocs.dc.html) and the parts of its text. Pure state, no drawing.
// `dir` is where the quest's designs/ folder is for image(); `selected` is a design slug or null (the plan).
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "today", "yesterday" or "Dec 10": the day a design was approved, in plain words. */
export function dayLabel(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return "today";
  if (diff === 1) return "yesterday";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** Drops the snapshot of every design whose PNG is not among `names` (file names in the quest's designs/ folder), so the placeholder shows instead of a missing image. */
export function withExistingSnapshots(list, names) {
  const have = new Set(names);
  return list.map((d) => (typeof d.snapshot === "string" && !have.has(d.snapshot.replace(/^designs\//, "")) ? { ...d, snapshot: null } : d));
}

export function pickerModel({ planName = "plan.md", planUpdated = "", designs = [], dir = "", selected = null, now = new Date() }) {
  const list = [...designs]
    .sort((a, b) => String(a.approvedAt).localeCompare(String(b.approvedAt)))
    .map((d) => ({ ...d, day: d.late ? "not approved" : dayLabel(d.approvedAt, now), thumb: d.snapshot ? `${dir}/${d.snapshot}` : null }));
  const n = list.filter((d) => !d.late).length; // a late one came after the approval
  const hit = selected && list.find((d) => d.slug === selected);
  const current = hit
    ? { kind: "design", name: hit.title, design: hit, preview: hit.thumb, badge: hit.late ? "Not approved" : `Approved ${hit.day}` }
    : { kind: "plan", name: planName };
  return {
    planName,
    planUpdated,
    summary: `${planName} \u00b7 ${n} design${n === 1 ? "" : "s"} approved`,
    designs: list,
    current,
  };
}

/**
 * A Markdown text cut at its headings, because the kit draws a view in one size: [{ at, text, level, head }]. The pieces put
 * together are the text itself. `level`: 1 to 6 for a heading, 0 for what stands under one; `head`: the ## or ### it is in.
 * shortcut: a heading underlined with --- or === stays in its piece and is drawn larger; cut there too when plans use them.
 */
export function partsOf(text) {
  const parts = [];
  let at = 0, fence = null, head = "Plan";
  for (const line of String(text ?? "").match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const [, mark, info] = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)/.exec(line.trimEnd()) ?? [];
    const h = !fence && !mark ? /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line) : null;
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && !info) fence = null;
    const level = h ? h[1].length : 0, last = parts.at(-1);
    if (level === 1) head = "Plan";
    if (level === 2 || level === 3) head = (h[2] ?? "").replace(/[*`]/g, "").trim() || "Plan";
    if (!level && last && !last.level) last.text += line;
    else parts.push({ at, text: line, level, head });
    at += line.length;
  }
  return parts;
}

/** Where a piece of `text` begins and ends without the space around it. */
function trimmed(text, from, to) {
  const piece = text.slice(from, to);
  return { from: from + piece.length - piece.trimStart().length, to: to - (piece.length - piece.trimEnd().length) };
}

/** The parts to ask about: what stands under each ## and ###, when something does. */
export function sectionsOf(text, parts) {
  const heads = parts.map((p, i) => [p, i]).filter(([p]) => p.level === 2 || p.level === 3);
  return heads.map(([p, i], n) => ({ head: p.head, ...trimmed(text, parts[i].at + p.text.length, heads[n + 1]?.[0].at ?? text.length) })).filter((s) => s.from < s.to);
}

const headAt = (parts, at) => parts.findLast((p) => p.at <= at)?.head ?? "Plan";
/** What is asked about: `text` the words as they are read, `src` as they stand in the source, `first` the part they begin in. */
export function quoteOf(text, parts, { from, to, words }) {
  const first = headAt(parts, from), last = headAt(parts, to - 1), src = text.slice(from, to);
  return { head: first === last ? first : `${first}, to ${last.split(":")[0]}`, first, text: words ?? src, src };
}

/** Where a quote stands in the text that shows now: under the same heading, else in the only place that has it, or null. */
export function findQuote(text, parts, { src, first }) {
  const places = [];
  for (let i = text.indexOf(src); src && i >= 0; i = text.indexOf(src, i + 1)) places.push(i);
  const from = places.find((i) => headAt(parts, i) === first) ?? (places.length === 1 ? places[0] : null);
  return from === null ? null : { from, to: from + src.length };
}
