// The Pinned card's rules, without GPUI (tests/host/pins.test.ts): when the tab
// shows, its count, and which poster lines carry the agent's mark.

// The tab: once the chat has a poster, a pin or an open question, or a key opened it. An older host has no
// pins state: never.
export function tabShown(pins, opened) {
  if (!pins) return false;
  return Boolean(opened || pins.poster?.trim() || pins.pins?.length || questionCount(pins));
}

// The agent's changes since the person last opened the card: the tab's dot.
export const unseenCount = (pins) => pins?.unseen ?? 0;

// ---- the agent's questions (pins.questions, protocol.md v3.18)

// Still the person's to answer: the agent waits, nobody waits, or the answer never arrived.
export const openQuestion = (q) => q.state === "waiting" || q.state === "open" || (q.state === "answered" && q.delivery === "undelivered");

// Questions asked together are one record and count one each.
export const partsOf = (q) => (q.kind === "questions" ? q.questions?.length || 1 : 1);

// The number: the open parts, not those of another conversation. `reopened`: the ids the person opened with Change.
export function questionCount(pins, reopened) {
  return (pins?.questions ?? []).reduce((n, q) => n + ((openQuestion(q) && !q.earlier) || reopened?.has(q.id) ? partsOf(q) : 0), 0);
}

// Does an agent wait for one of them? Then the number is red.
export const questionWaits = (pins) => (pins?.questions ?? []).some((q) => q.state === "waiting" && !q.earlier);

// The pane's groups: what an agent waits for, what has time, each oldest first; then the newest five closed.
export function questionGroups(pins, reopened) {
  const all = pins?.questions ?? [];
  const isOpen = (q) => openQuestion(q) || Boolean(reopened?.has(q.id));
  const open = all.filter(isOpen).reverse(); // the host sends the newest first
  const when = (q) => q.closedAt ?? Infinity; // one still on its way is the newest
  return {
    waits: open.filter((q) => q.state === "waiting"),
    later: open.filter((q) => q.state !== "waiting"),
    done: all.filter((q) => !isOpen(q)).sort((a, b) => when(b) - when(a) || b.at - a.at).slice(0, 5),
  };
}

// A record as the parts of a form (questions.js). Pi's select, confirm, input and editor are one part, "v".
export function formParts(q) {
  if (q.kind === "questions") return q.questions ?? [];
  const one = (o) => [{ id: "v", question: q.title, options: [], multiSelect: false, allowOther: false, ...o }];
  if (q.kind === "select") return one({ options: (q.options ?? []).map((label) => ({ label })) });
  if (q.kind === "confirm") return one({ options: [{ label: "Yes" }, { label: "No" }] });
  return one({ allowOther: true, typed: true, multiline: q.kind === "editor", prefill: q.prefill, placeholder: q.placeholder || "Your answer…" });
}

// The kept answer, a text a part; null when none is kept.
export function answerTexts(q) {
  const a = q.answer;
  if (!a) return null;
  if (a.answers) return formParts(q).map((p) => [a.answers[p.id]].flat().filter(Boolean).join(", "));
  return ["confirmed" in a ? (a.confirmed ? "Yes" : "No") : a.value];
}

// The host marks every question `send` names as answered, also one whose words the person took out of the queued
// message while editing it. So the screen names one only while the message still quotes all it asked, as the host
// wrote it (answerMessage).
export function quotedQuestions(pins, ids, text) {
  const quote = (s) => `"${String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 400)}"`;
  const asked = (q) => (q.kind === "questions" && q.questions?.length ? q.questions.map((p) => p.question) : [[q.title, q.message].filter(Boolean).join(" ")]);
  return (ids ?? []).filter((id) => {
    const q = pins?.questions?.find((x) => x.id === id);
    return q && asked(q).every((s) => text.includes(quote(s)));
  });
}

// Per poster line, whether the agent changed it since the person looked (marks taken when the card opened).
export function markedLines(poster, marks) {
  const set = new Set(marks ?? []);
  return String(poster ?? "").split("\n").map((l) => set.has(l));
}

// One poster line as the card draws it: a heading, a checkbox, a list item or text.
export function posterLine(line) {
  let m;
  if ((m = /^#{1,6}\s+(.*)$/.exec(line))) return { kind: "heading", text: m[1] };
  if ((m = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line))) return { kind: "check", done: m[1] !== " ", text: m[2] };
  if ((m = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line))) return { kind: "item", text: m[1] };
  return { kind: line.trim() ? "text" : "blank", text: line };
}

// A fence the card draws as one block: its info string a single word, and closed (CommonMark).
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*[\w+.#-]*[ \t]*$/;

// The poster as the card draws it: a row a line, a fenced block one row. `line` is the row's line in the
// source (a press on a box names it: pin_check), `last` its last one.
export function posterRows(poster) {
  const lines = String(poster ?? "").replace(/\n+$/, "").split("\n");
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]);
    const close = open && new RegExp(`^ {0,3}${open[1][0]}{${open[1].length},}[ \t]*$`);
    const end = open ? lines.findIndex((l, j) => j > i && close.test(l)) : -1;
    if (end < 0) {
      rows.push({ ...posterLine(lines[i]), line: i, last: i });
      continue;
    }
    rows.push({ kind: "code", text: lines.slice(i, end + 1).join("\n"), line: i, last: end });
    i = end;
  }
  // A box's name from one rev to the next (pins.js press): its words, which of the boxes that have them it is,
  // and how many those are.
  const alike = new Map();
  for (const r of rows) if (r.kind === "check") alike.set(r.text, [...(alike.get(r.text) ?? []), r]);
  for (const same of alike.values()) same.forEach((r, k) => { r.key = `${k}/${same.length} ${r.text}`; });
  return rows;
}

// A line's text as Markdown that stays one line of text: no block of its own (`1.` or `#` in a box's text
// stay as written), and outside code spans no raw HTML (what the person sees is what the agent reads; older
// apps have no raw_html switch) and no pictures (nothing is loaded: the chat's own rule, mdimages.ts).
// `<` and a picture's `!` are written as character references: a web address takes a backslash before them as
// its own, and then they are read again.
// In reading order: an escape, a code span, a backtick run nothing closes (taken whole), a `<`, a picture's `!`.
const INLINE = /\\[\s\S]|(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|`+|<|!(?=\[)/g;
// A link's address or a web address may take a backtick as its own too. In such a line with something to hide
// no code span is let form: its backticks are escaped, and the references are never inside code, where they show.
const NO_CODE = /\\[\s\S]|`|<|!(?=\[)/g;
const TAKES_A_BACKTICK = /\]\(|:\/\/|www\./i;
const AS_TEXT = { "<": "&lt;", "\\<": "&lt;", "!": "&#33;", "\\!": "&#33;", "`": "\\`" };
const BLOCK = /^( {0,3})(?=#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|```(?![^`]*`)|~~~|(?:[-*_] *){3,}$|=+\s*$|\[[^\]]*\]:)/;
export function lineMarkdown(text) {
  if (/^(\t| {4})/.test(text)) return text; // an indented code block: already shown as written
  const inline = TAKES_A_BACKTICK.test(text) && /<|!\[/.test(text) ? NO_CODE : INLINE;
  return text.replace(inline, (m) => (m === "`" && inline === INLINE ? m : AS_TEXT[m] ?? m))
    .replace(BLOCK, "$1\\")
    .replace(/^( {0,3}\d{1,9})(?=[.)](?:\s|$))/, "$1\\");
}

// "1 min ago" from a time, by the clock `now`.
export function ago(at, now) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}
