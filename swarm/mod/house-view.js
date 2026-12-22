// Draws the guild house: the still pieces from house.js, then what changes only with who is where (lights, screens, signs).
import { div, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { roomOf, roomData, HALLWAY, HEAD_PT } from "./hall.js";
import { boxAt, housePieces } from "./house.js";

const ART = "mods/swarm/assets/house";
/** Sign and trouble colours (the board's), readable on the beam. */
export const NEED = { "needs you": "#f5b86a", stuck: "#f2dc7d", crashed: "#ff9d94" };
export const SIGN = { title: "#f0e4cc", who: "#bfae94" };
const STOPPED = { stuck: "#2b2410", crashed: "#1c0b0d" };
/** One screen of code, art px: the lines' widths and indents. */
const CODE_W = [16, 6, 20, 10, 6, 14, 22, 8, 18, 12, 6, 16], CODE_X = [3, 1, 6, 3, 9, 1, 6, 3, 1, 9, 3, 6];

export const placed = (el, b) => el.absolute().left(b.left).top(b.top).w(b.width).h(b.height);
/**
 * A baked picture in box b. Herdr rounds a box to whole screen pixels and then fits the picture inside it, centred: on a
 * long picture half a pixel of height moves its ends by 30 points. So the long side alone decides: the other gets 2 pt spare.
 */
export function art(file, { left, top, width, height }) {
  const wide = width > height;
  return placed(image(`${ART}/${file}.png`), wide ? { left, top: top - 2, width, height: height + 4 } : { left: left - 2, top, width: width + 4, height });
}

/** facts: { rooms: { card: { lit, code (colour, while its owner works), stopped ("stuck" | "crashed"), sign, dot } }, writing, reduced }. */
export function houseEls(L, facts) {
  const s = L.scale, els = [], lights = [], over = [];
  for (const p of housePieces(L)) {
    const room = p.card && facts.rooms[p.card];
    els.push(placed(div().id(p.id), p).overflow_hidden().children(p.imgs.map((i) => art(i.file, i)))
      // Nobody inside: a touch dimmer, never dark. Finished work should not look dead.
      .when(Boolean(room) && !room.lit, (e) => e.child(div().absolute().left(p.room.left).top(0).w(p.room.width).h(p.height).bg("#07060c").opacity(0.16))));
  }
  for (const [id, c] of Object.entries(L.cards)) {
    const room = facts.rooms[id], d = roomData(id), y = c.y + c.head;
    // Light from every room with somebody in it falls on the carpet outside its door.
    if (room.lit) lights.push(art("door-light", boxAt(s, c.x + d.doorX - 28, y + 160, 56, HALLWAY)));
    if (d.life?.screen) over.push(screenEl(id, d.life.screen, c, s, room, facts));
    if (d.life?.glow && room.lit) {
      const [gx, gy, gw, gh] = d.life.glow;
      over.push(placed(div(), boxAt(s, c.x + gx, y + gy, gw, gh)).rounded_full().bg("#ffb84a38"));
    }
    over.push(signEl(id, boxAt(s, c.x, c.y, c.w, c.head), room));
  }
  // The front door, where newcomers walk in: the right end of the top hallway.
  over.push(placed(div().id("hall-gate"), boxAt(s, L.gate.x, L.gate.y, L.gate.w, L.gate.h)).bg("#6b4a2e").border_1().border_color("#a87a44"));
  return [...els, ...lights, ...over];
}

/** A desk's monitor: code in the provider's colour while its owner works, your words at the Keep while you write, a mark when they can't go on, else dark. */
function screenEl(id, [x, y, w, h, bg], c, s, room, { writing, reduced }) {
  const b = boxAt(s, c.x + x, c.y + c.head + y, w, h), px = (v) => Math.round(v * s);
  const el = placed(div().id(`screen-${id}`), b).overflow_hidden().bg(room.stopped ? STOPPED[room.stopped] : bg);
  if (room.stopped) {
    const mh = b.height * 0.82, mw = (mh * 5) / 7;
    return el.child(art(`mark-${room.stopped}`, { left: (b.width - mw) / 2, top: (b.height - mh) / 2, width: mw, height: mh }));
  }
  if (id === "keep" && writing) {
    return el.child(div().absolute().left(px(3)).top(px(2)).w(px(20)).h(px(4)).rounded(px(2)).bg("#f3e6c8"))
      .child(div().id("keep-writes").absolute().left(px(26)).top(px(2)).w(px(14)).h(px(4)).rounded(px(2)).bg("#f3e6c899")
        .when(!reduced, (e) => e.loop("width", { from: px(9), to: px(14), period: 800 })));
  }
  if (!room.code) return el;
  // A column of code that a native loop scrolls (no repaints of ours); still with reduced motion.
  return el.child(div().id(`code-${id}`).absolute().left(0).top(0).w(b.width).h(px(36))
    .children(CODE_W.map((cw, j) => div().absolute().left(px(CODE_X[j])).top(px(j * 3 + 1)).w(px(cw)).h(Math.max(1, px(2)))
      .bg(j % 4 === 0 ? room.code : j % 3 === 0 ? "#8fbf6a" : "#d9c08a")))
    .when(!reduced, (e) => e.loop("top", { from: 0, to: b.height - px(36), period: 8000 + (id.length % 4) * 700, easing: "linear" })));
}

/** The room's words on the beam above it. */
function signEl(id, b, { sign, dot }) {
  const c = NEED[sign.need] || NEED["needs you"];
  return placed(h_flex().id(`sign-${id}`), b).h(HEAD_PT).px(6).gap(5).items_center().overflow_hidden().text_size(10.5)
    .when(Boolean(sign.title), (e) => e.child(div().flex_none().font_semibold().text_color(SIGN.title).child(sign.title)))
    .when(Boolean(dot), (e) => e.child(div().flex_none().w(6).h(6).rounded_full().bg(dot)))
    .when(Boolean(sign.who), (e) => e.child(div().min_w(0).truncate().text_color(SIGN.who).child(sign.who)))
    .when(Boolean(sign.need), (e) => e.child(div().flex_none().h(16).px(6).flex().items_center().rounded_full().bg(`${c}24`).border_1().border_color(`${c}8c`)
      .text_size(9.5).font_semibold().text_color(c).child(sign.need)));
}

/**
 * The Keep's summon, once per spawn (ForgeRooms): the monitor bar fills, a glow and a gold ring open around the chair,
 * sparks rise, a messenger spark leaves by the door, and a card names the new worker. `fx` is hall.js's summonAt().
 */
export function summonEls(c, s, fx, name) {
  const { life, doorX, w, h } = roomData("keep"), [cx, cy] = life.ring, [sx, sy, sw, sh] = life.screen, els = [];
  const at = (x, y, bw, bh) => boxAt(s, c.x + x, c.y + c.head + y, bw, bh);
  els.push(placed(div(), at(sx + 2, sy + sh - 3, (sw - 4) * fx.bar, 2)).bg("#ffd98a"));
  if (fx.glow) els.push(placed(div(), at(cx - 28, cy - 22, 56, 44)).rounded_full().bg("#ffd98a").opacity(0.25 * fx.glow));
  if (fx.ring) {
    const r = 30 * fx.ring.scale;
    els.push(placed(div(), at(cx - r, cy - r, 2 * r, 2 * r)).rounded_full().border_2().border_color("#ffd98a").opacity(fx.ring.opacity));
  }
  for (const k of fx.sparks) els.push(placed(div(), at(cx - 12 + k.i * 8, cy - 8 - 26 * k.rise, 2, 2)).bg("#fff1c2").opacity(k.opacity));
  if (fx.messenger !== null) els.push(placed(div(), at(cx + (doorX - cx) * fx.messenger - 2, cy + (h - 6 - cy) * fx.messenger - 2, 4, 4)).rounded_full().bg("#ffd98a"));
  const b = at(0, 4, w, 20);
  els.push(h_flex().absolute().left(b.left).top(b.top).w(b.width).justify_center().opacity(fx.card)
    .child(div().px(6).py(1).rounded(4).bg("#0d1018dd").border_1().border_color("#ffd98a99").text_size(9.5).font_semibold().text_color("#ffd98a").child(`${name} summoned`)));
  return els;
}
