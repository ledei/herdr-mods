// Team chat logic, pure so it is testable without a GUI: hide/show per quest, @ chips, and the Hall's speech bubble text.

/** The newest post seq in a list. */
export const topSeq = (posts) => (Array.isArray(posts) ? posts : []).reduce((m, x) => Math.max(m, x?.seq || 0), 0);

/**
 * Per-quest chat fold. `boxes` is a plain object swarmId -> { hidden, since, scroll } (JSON-safe, so it can be remembered).
 * Hiding records the newest seq ("since") and where the list was; showing hands that position back.
 */
export function hideChat(boxes, swarmId, posts, scroll) {
  return { ...boxes, [swarmId]: { hidden: true, since: topSeq(posts), scroll: scroll || { atEnd: true, index: 0 } } };
}
export function showChat(boxes, swarmId) {
  const box = boxes[swarmId];
  if (!box?.hidden) return { boxes, restore: null };
  return { boxes: { ...boxes, [swarmId]: { ...box, hidden: false } }, restore: box.scroll };
}
export const isHidden = (boxes, swarmId) => Boolean(boxes?.[swarmId]?.hidden);

/**
 * The part above the chat (Studio, Plan or Tabs), kept beside the chats under a key that no quest has: one height for all
 * three and for every quest, and the quests where it is hidden. Only one side is away at a time: a hidden chat wins.
 */
const STAGE = "#stage", STAGE_PT = 380, STAGE_MIN = 150, CHAT_MIN = 120;
export const stageHeight = (boxes) => (Number.isFinite(boxes?.[STAGE]?.height) ? Math.max(STAGE_MIN, boxes[STAGE].height) : STAGE_PT);
export const stageHidden = (boxes, swarmId) => Boolean(boxes?.[STAGE]?.hidden?.[swarmId]) && !isHidden(boxes, swarmId);
export const setStageHeight = (boxes, height) => ({ ...boxes, [STAGE]: { ...boxes[STAGE], height } });
export const hideStage = (boxes, swarmId, hidden) => ({ ...boxes, [STAGE]: { ...boxes[STAGE], hidden: { ...boxes[STAGE]?.hidden, [swarmId]: hidden } } });
/** The height the line may have: the part above keeps 150, the chat 120 of the `chat` points it has while that part is `stage` high. */
export const stageFit = (height, stage, chat) => Math.round(Math.max(STAGE_MIN, Math.min(stage + chat - CHAT_MIN, height)));

/** Posts that arrived while the chat was hidden (not from the person). */
export function unreadCount(boxes, swarmId, posts) {
  const box = boxes?.[swarmId];
  if (!box?.hidden) return 0;
  return (Array.isArray(posts) ? posts : []).filter((p) => (p.seq || 0) > box.since && p.from !== "user" && !p.as_person && (p.kind || "message") !== "brief").length;
}
/** Where the list was when it folded: at its end, or about this post index (a ScrollHandle can only reveal an item). */
export function scrollMark(offsetY, contentH, viewportH, count) {
  const atEnd = offsetY + viewportH >= contentH - 1;
  const index = contentH > 0 && count > 0 ? Math.max(0, Math.min(count - 1, Math.floor((offsetY / contentH) * count))) : 0;
  return { atEnd, index };
}
/** Which post to reveal after Show chat: the newest when it was at its end, else where it was. */
export const restoreIndex = (mark, count) => (!mark || mark.atEnd ? Math.max(0, count - 1) : Math.min(mark.index, Math.max(0, count - 1)));
/** The one-line preview above the box while the chat is hidden: sender, receiver, start of the text. */
export function previewOf(post, max = 90) {
  if (!post) return null;
  const to = post.to?.length ? ` → ${post.to.slice(0, 2).map((t) => `@${t}`).join(" ")}` : "";
  const text = String(post.text || "").replace(/\s+/g, " ").trim();
  return { head: `@${post.from}${to}`, text: text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text, age: post.age || "" };
}

/** `@` typed at the end of the box text: the query after it, or null when no mention is being typed. */
export function mentionQuery(text) {
  const m = /(^|\s)@([a-z0-9_-]*)$/i.exec(String(text || ""));
  return m ? m[2].toLowerCase() : null;
}
/** Agents to offer for `@query` (as the design lists them: agents, then @all) whose name starts with or contains the query. */
export function mentionOptions(query, nodes) {
  if (query == null) return [];
  const q = query.toLowerCase();
  const rows = nodes.map((n) => ({ name: n.name, provider: n.providerMeta?.label || n.provider || "", label: `@${n.name}`, sub: n.providerMeta?.label || n.provider || "" }));
  rows.push({ name: "all", provider: "", label: "@all", sub: "wakes everyone" });
  return rows.filter((r) => !q || r.name.startsWith(q) || r.name.includes(q));
}
/** The box text with the unfinished `@query` removed (a picked chip replaces it). */
export const withoutMention = (text) => String(text || "").replace(/(^|\s)@[a-z0-9_-]*$/i, "$1").trimStart();

/** The chip: null = no chip (wakes everyone, no filter), "all" = @all chip (wakes everyone), else one agent. */
export const wakeTarget = (chip) => (chip && chip !== "all" ? chip : "all");
/** The list filter a chip sets: only a real agent filters; @all and no chip show everyone. */
export const chipFilter = (chip) => (chip && chip !== "all" ? chip : "all");
/** The names of `names` (plus "all") that `text` really @mentions, read as the board reads it (store.mjs parseMentions):
 * code, double quotes, an email or a longer name do not count. */
export function mentionsIn(text, names) {
  const src = String(text || "").replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ").replace(/"[^"\n]*"/g, " ");
  const known = new Set([...names, "all", "coordinator"].map((n) => String(n).toLowerCase()));
  const re = /(?:^|[\s(\[{,"'])@([a-z0-9][a-z0-9_-]{0,23})(?=$|[\s.,!?;:\])}"'])/gi;
  return [...src.matchAll(re)].map((m) => m[1].toLowerCase()).filter((n) => known.has(n));
}
/** The post text sent: an @ prefix for the chip's agent (or @all), unless the text already names it (or, with no chip, any agent). */
export function postText(raw, chip, names = []) {
  const text = String(raw || "").trim();
  if (text.startsWith("@coordinator switch @")) return text; // a switch counts only as the whole message
  const t = wakeTarget(chip);
  const named = mentionsIn(text, names);
  if (t === "all") return named.length ? text : `@all ${text}`;
  return named.includes(t) ? text : `@${t} ${text}`;
}

export const EXPLAIN = "Explain this"; // what is asked when no words are typed
const MOST_QUOTED = 1500; // the coordinator has the plan: a long part is named and begun
/**
 * The post that asks about parts of the plan: [{ head, text }], and what the person typed. Words of the plan are never
 * their answer to a question or a switch: each line begins with ">", and "#12 no" is parted, for a no counts anywhere.
 */
export function quoteText(quotes, typed) {
  const told = ({ head, text }) => {
    const lines = (text.length > MOST_QUOTED ? `${text.slice(0, MOST_QUOTED)} [...]` : text).split(/\r\n|[\r\n\u2028\u2029]/);
    return [`About "${head}" in the plan:`, ...lines.map((l) => `> ${l}`.trimEnd())].join("\n").replace(/#(?=\d+(?:[\s:,.*]{1,5}(?:yes|no|ja|nej)(?![\p{L}\p{N}])|[\s:,.*]*$))/giu, "# ");
  };
  return [...quotes.map(told), typed || EXPLAIN].join("\n\n");
}
/** A post that only asks to have a part explained. */
export const onlyExplain = (text) => /^About "[^]*" in the plan:\n> /.test(text) && text.endsWith(`\n\n${EXPLAIN}`);

/** The speech bubble over an agent right now, or null: an errand in its talk phase, or a desk bubble (no walk possible). */
export function bubbleOf(a) {
  if (a?.errand?.phase === "talk") return { label: `→ ${a.errand.label}`, text: clip(a.errand.text), pop: true };
  if (a?.say && a.say.timer > 0) return { label: `→ ${a.say.label}`, text: clip(a.say.text), pop: false };
  return null;
}
function clip(text, max = 60) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}
