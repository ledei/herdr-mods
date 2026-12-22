// The still guild house (the approved GuildHouse board): which baked picture (assets/house, made by
// design/guild-house/bake.py) goes where, for a layout from hall.js. Pure, so it is tested in Node; house-view.js draws it.
// GPUI keeps a picture's proportions and cannot repeat a tile, so a long wall or carpet is a long picture that is cut off,
// never stretched. Every piece has an id of its own and nothing here animates its place: adding a room slides nothing.
import { roomData, roomOf, ownerOf, WALL, PASSAGE, HALLWAY } from "./hall.js";

const ROOM_H = 160;
const LONG = 2048; // length of the long pictures, art px
/** A room's picture also holds both pillars and their shadow: this much left and right of the room. */
const OVER_L = 12, OVER_R = 16;

/** Sign and trouble colours (the board's), readable on the beam. */
export const NEED = { "needs you": "#f5b86a", stuck: "#f2dc7d", crashed: "#ff9d94" };
export const SIGN = { title: "#f0e4cc", who: "#bfae94" };

/** Art px to whole points. Each edge is rounded on its own, so neighbours always share one. */
export function boxAt(s, x, y, w, h) {
  const left = Math.round(x * s), top = Math.round(y * s);
  return { left, top, width: Math.round((x + w) * s) - left, height: Math.round((y + h) * s) - top };
}

/** A long picture (`short` art px across, `long` along) that fills box b from its art px `from` on; `next` follows when b is longer. */
function strip(id, file, b, { short, long = LONG, from = 0, down = false, next = file }) {
  const unit = (down ? b.width : b.height) / short, size = long * unit, imgs = [];
  for (let at = -from * unit, f = file; at < (down ? b.height : b.width); at += size, f = next) {
    imgs.push(down ? { file: f, left: 0, top: at, width: b.width, height: size } : { file: f, left: at, top: 0, width: size, height: b.height });
  }
  return { id, ...b, imgs };
}

/** Unused space at the end of a row: a window or a lamp every 84 art px, only where a whole one fits, then bare wall and floor. */
function space(row, u, at) {
  const things = Math.max(0, Math.ceil((u.w - 72) / 84)), cut = things ? Math.min(u.w, 84 * things + 2) : 0, out = [];
  if (cut) out.push(strip(`space-${row}`, "gallery", at({ ...u, w: cut }), { short: ROOM_H, long: 1344 }));
  if (cut < u.w) out.push(strip(`space-end-${row}`, "gallery-plain", at({ ...u, x: u.x + cut, w: u.w - cut }), { short: ROOM_H, long: 320, from: cut % 64 }));
  return out;
}

/** The still house, back to front: [{ id, left, top, width, height, imgs: [{ file, left, top, width, height }] }] in points. */
export function housePieces(L) {
  const s = L.scale, at = (r) => boxAt(s, r.x, r.y, r.w, r.h), last = L.rows.length - 1, [left, right, base] = L.walls;
  const out = [strip("wall-left", "wall", at(left), { short: 8, down: true }), strip("wall-right", "wall", at(right), { short: 8, down: true })];
  L.rows.forEach((row, i) => {
    const seg = L.head + ROOM_H;
    // The carpet's gold marks sit every 16 px: start so that neither end cuts one.
    if (i) out.push(strip(`passage-${i}`, "passage", at({ x: WALL, y: row.beam.y, w: PASSAGE, h: seg }), { short: 32, long: 224, down: true, from: (seg > 186 ? 112 : 104) - seg / 2 }));
    out.push(strip(`way-${i}`, `way-${!last ? "one" : !i ? "top" : i === last ? "end" : "mid"}`, at(row.hallway), { short: HALLWAY, next: "way" }));
    const end = { ...row.hallway, x: row.hallway.x + row.hallway.w - 16, w: 16 }, b = at(end), unit = b.height / HALLWAY;
    out.push({ id: `way-right-${i}`, ...b, left: b.left + b.width - 16 * unit, width: 16 * unit, imgs: [{ file: "way-right", left: 0, top: 0, width: 16 * unit, height: b.height }] });
    if (row.unused) out.push(...space(i, row.unused, at));
  });
  for (const [id, c] of Object.entries(L.cards)) {
    const b = at({ x: c.x, y: c.y + c.head, w: c.w, h: ROOM_H }), unit = b.height / ROOM_H, width = (c.w + OVER_L + OVER_R) * unit;
    out.push({ id: `hall-card-${id}`, card: id, left: b.left - OVER_L * unit, top: b.top, width, height: b.height, room: { left: OVER_L * unit, width: b.width }, imgs: [{ file: `room-${roomOf(id)}`, left: 0, top: 0, width, height: b.height }] });
  }
  L.rows.forEach((row, i) => out.push(strip(`beam-${i}`, "beam", at(row.beam), { short: 16 })));
  out.push(strip("house-base", "base", at(base), { short: 6 }), strip("house-roof", "roof", at({ ...L.roof, h: 13 }), { short: 13 }));
  return out;
}

/** The furniture [file, x, y, w, h, z] of a room that stands in front of depth z and meets box b (room art px). */
export const frontOf = (room, z, b) => roomData(room).furn.filter(([, x, y, w, h, fz]) => fz > z && x < b.x + b.w && b.x < x + w && y < b.y + b.h && b.y < y + h);

/** Width of a word in points: Geist semibold's letter widths in five groups, a little generous. */
const charWidth = (c) => (/[!'(),.:;Iijl|[\]]/.test(c) ? 0.3 : /[ \-1frt"*]/.test(c) ? 0.42 : /[@MWmw%…]/.test(c) ? 0.92 : /[A-Z0]/.test(c) ? 0.72 : 0.6);
export function textWidth(text, pt = 9.5) {
  let w = 0;
  for (const c of String(text)) w += charWidth(c);
  return Math.ceil(w * pt);
}

/** The text, cut with an ellipsis to `max` points (at least one letter stays). */
export function cut(text, max, pt = 9.5) {
  if (textWidth(text, pt) <= max) return text;
  let w = 0, kept = "";
  for (const c of text) {
    w += charWidth(c);
    if (kept && Math.ceil((w + charWidth("…")) * pt) > max) break;
    kept += c;
  }
  return `${kept.trimEnd()}…`;
}

/** The space inside a sign, and inside its trouble pill, left and right: less in a narrow room. */
export const signPad = (widthPt) => (widthPt < 150 ? 4 : 6);
/** How wide a sign with a trouble pill is, in points, as house-view.js draws it (a narrow one has no dot). */
export const signWidth = ({ title, need }, widthPt) => 4 * signPad(widthPt) + 2 + (title ? textWidth(title, 10.5) + 5 : 0) + textWidth(need);

/**
 * The words on the beam over a room. A narrow room has space for one of the two: the room type while its worker sits
 * there (the name is under the chair), else whose room it is. A sleeper has no name tag, so its Cottage says the name.
 */
export function signOf(card, { widthPt, here = 0, ownerHome = false, asleep = false, done = false, wakes = null, need = null }) {
  const own = ownerOf(card), narrow = Boolean(own) && widthPt < 130, tagged = ownerHome && !asleep;
  const more = (wakes ? ` · wakes ${wakes}` : "") + (done ? " · done" : "");
  const who = own ? own + (narrow && textWidth(own + more, 10.5) > widthPt - 23 ? "" : more) : here ? String(here) : "";
  const title = !narrow || tagged ? roomData(card).title : "";
  // Who needs what comes first: in a narrow room its name gives way; "plan ready, needs you" becomes "needs you" at the least.
  const short = need?.endsWith("needs you") ? "needs you" : need;
  const fits = [{ title, need }, { title: "", need }, { title, need: short }].find((x) => !need || signWidth(x, widthPt) <= widthPt);
  return { ...(fits || { title: "", need: short }), who: (need && widthPt < 150) || (narrow && tagged) ? "" : who };
}
