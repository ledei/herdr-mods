// Names and talk in the guild house: where each one goes, in whole points. Pure, and the panel draws exactly these boxes,
// so the test (labels.test.mjs) checks what is shown. A name never covers a Keep or Forge screen or another name: when
// there is no room, the later one is left out until there is.
import { roomData } from "./hall.js";
import { boxAt, cut, NEED, textWidth } from "./house.js";
export { cut, textWidth };

/** The board's name tag and speech bubble. */
export const TAG = { pt: 9.5, bg: "#0d1018dd", name: "#e4e4e7", status: "#b9c4da", picked: "#090b10", say: { bg: "#f6ead0", text: "#2a1a10", to: "#7a2434", border: "#6e4a2f" } };
const DOT = 5, GAP = 5, PAD = 4, LINE = 12, LINE_TWO = 11;
/** A room narrower than this breaks the name and what they do over two lines; it is also how wide a walker's name may be. */
const TWO_LINES = 200;
/** Shorter than this a name says nothing; then it waits for room instead. */
const MIN_NAME = 34;
const HEAD_ART = 32; // a person is 32 art px tall

/** One word for what an agent does, by the room it does it in. `ring`: it waits for the person. */
export function doing(n, card, { ring = false } = {}) {
  if (n.trouble) return n.trouble;
  if (ring) return "needs you";
  if (n.meeting && card === "council") return "talking";
  if (n.status === "done") return "done";
  if (n.resting) return "paused";
  if (card === "orchestrator" && n.isCoordinator) return "overseeing";
  if (n.status !== "working") return "waiting";
  if (card === "council") return "talking";
  if (n.isCoordinator || n.desk) return "coordinating";
  return /^lab/.test(card) ? "checking" : /^study/.test(card) ? "reading" : "working";
}

/** The monitor of a Keep or a Forge, in points; null for a room without one. */
export function screenRect(L, card) {
  const c = L.cards[card], r = roomData(card).life?.screen;
  return r ? boxAt(L.scale, c.x + r[0], c.y + c.head + r[1], r[2], r[3]) : null;
}

const hits = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
/** On the far side of the Council table, or visiting the Keep: a name under the feet would cover the one in front. */
const isAbove = (p) => (p.card === "council" && p.dir === "d") || ((p.card === "keep" || p.card === "orchestrator") && Boolean(p.visitor));

/**
 * The names to show: [{ name, key, color, focused, text, status, two, dot, left, top, width, height }]. people: { name,
 * key and color (handed on), status (one word, or "" for the name alone), card (null in a hallway), dir, visitor, settled (not walking), focused, hx, hy
 * (feet, house art px) }. Who sits or stands still may have the name on the other side when the usual one is taken;
 * a walker's would jump about, so it waits instead.
 */
export function labelRects(L, people) {
  const s = L.scale, stageW = Math.round(L.width * s), stageH = Math.ceil(L.height * s);
  const taken = Object.keys(L.cards).map((c) => screenRect(L, c)).filter(Boolean);
  const table = people.filter((p) => p.card === "council").length > 1;
  const rank = (p) => (p.focused ? 0 : NEED[p.status] ? 1 : p.settled ? 2 : 3);
  const out = [];
  for (const p of [...people].sort((a, b) => rank(a) - rank(b) || a.hy - b.hy || a.hx - b.hx)) {
    const roomW = p.card ? L.cards[p.card].w * s : TWO_LINES, tight = p.card === "council" && table;
    // The map stands beside the orchestrator's desk: under the desk the name keeps to the desk's side (board SideQuests).
    const beside = p.card === "orchestrator" && p.slot === "keep-1";
    // At the Council table a name has the space to the next one on its side, at most half the room.
    const next = tight ? Math.min(...people.filter((o) => o !== p && o.card === p.card && o.dir === p.dir && o.hx !== p.hx).map((o) => Math.abs(o.hx - p.hx) * s - 1)) : Infinity;
    let max = Math.floor(tight ? Math.min(roomW * 0.48, Math.max(MIN_NAME, next)) : beside ? roomW * 0.42 + 2 : roomW + 2);
    const dot = !(tight && max < 110), pad = dot ? PAD : 2;
    // What needs somebody is always said in full; another word gives way to the name.
    if (NEED[p.status]) max = Math.max(max, textWidth(p.status) + 2 * pad);
    const status = p.status && textWidth(p.status) + 2 * pad <= max ? p.status : "", statusW = status ? textWidth(status) : 0;
    const two = Boolean(status) && max < TWO_LINES, dotW = dot ? DOT + (two ? 3 : GAP) : 0;
    const text = cut(p.name, max - 2 * pad - dotW - (two || !statusW ? 0 : GAP + statusW));
    const width = Math.min(max, 2 * pad + (two ? Math.max(dotW + textWidth(text), statusW) : dotW + textWidth(text) + (statusW ? GAP + statusW : 0)));
    const height = (two ? 2 * LINE_TWO : LINE) + 2, left = Math.max(0, Math.min(stageW - width, Math.round(p.hx * s - width / 2)));
    const under = Math.min(Math.round(p.hy * s) + 1, stageH - height), above = Math.max(0, Math.round((p.hy - HEAD_ART) * s) + 1 - height);
    const sides = isAbove(p) ? [above, under] : [under, above];
    for (const top of p.settled ? sides : sides.slice(0, 1)) {
      const r = { name: p.name, key: p.key ?? p.name, color: p.color, focused: Boolean(p.focused), text, status, two, dot, left, top, width, height };
      if (taken.some((t) => hits(r, t))) continue;
      taken.push(r);
      out.push(r);
      break;
    }
  }
  return out;
}

/** The board's bubble: one line of 14 pt, at most 190 wide. LEAST is the shortest its words may get, HIGHER how far up it may go. */
const SAY = { pt: 10.5, height: 24, max: 190, pad: 9 }, LEAST = 30, HIGHER = 72;
/** Where it may hang, as parts of its width from the middle: the speaker's head stays under it. */
const ALONG = [0, 0.15, -0.15, 0.3, -0.3, 0.42, -0.42];

/**
 * What people say, one line each: [{ to, text, left, top, width, height }]. says: [{ p (hx, hy: the feet), to, text }],
 * names: what they must not cover (labelRects). A bubble hangs over the head. Where a name, a screen or another bubble is
 * in the way it first moves along, then says less, and only then goes higher. When too many talk at once in a small room,
 * bubbles may cover each other, never a name or a screen.
 */
export function sayRects(L, says, names) {
  const s = L.scale, stageW = Math.round(L.width * s), still = [...Object.keys(L.cards).map((c) => screenRect(L, c)).filter(Boolean), ...names], out = [];
  for (const { p, to, text } of says) {
    const who = cut(to, 90, SAY.pt), whoW = textWidth(who, SAY.pt), said = text.replace(/^(@[\w-]+[\s,:]+)+(?=\S)/, "");
    const bottom = Math.max(40, Math.round((p.hy - HEAD_ART + 2) * s)), most = SAY.max - 2 * SAY.pad - textWidth(`${who} `, SAY.pt);
    const lines = []; // from all its words to the fewest
    for (let room = most; ; room = Math.max(LEAST, room - 16)) {
      const words = cut(said, room, SAY.pt);
      if (words !== lines.at(-1)?.words) lines.push({ words, width: Math.min(stageW, whoW + textWidth(` ${words}`, SAY.pt) + 2 * SAY.pad) });
      if (room <= LEAST) break;
    }
    const free = (taken) => {
      for (let up = 0; up <= Math.min(HIGHER, bottom - SAY.height); up += 6) for (const { words, width } of lines) for (const d of ALONG) {
        const left = Math.max(0, Math.min(stageW - width, Math.round(p.hx * s + (d - 0.5) * width))), r = { to: who, text: words, left, top: bottom - SAY.height - up, width, height: SAY.height };
        if (!taken.some((t) => hits(r, t))) return r;
      }
      return null;
    };
    out.push(free([...still, ...out]) || free(still) || free([]));
  }
  return out;
}
