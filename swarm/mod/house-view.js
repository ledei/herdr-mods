// Draws the guild house. houseEls: the still pieces from house.js and what changes only with who is where (lights,
// screens, signs). peopleEls: everybody in it, in a view of their own, so a step never redraws the house.
import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings } from "herdr";
import { roomOf, roomData, HALLWAY, HEAD_PT } from "./hall.js";
import { boxAt, frontOf, housePieces, NEED, SIGN, signPad } from "./house.js";
import { sayRects, TAG } from "./labels.js";
import { spritePath, sleepPath, spriteRect } from "./motion.js";

const ART = "mods/swarm/assets/house";
const STOPPED = { stuck: "#2b2410", crashed: "#1c0b0d" };
/** One screen of code, art px: the lines' widths and indents. */
const CODE_W = [16, 6, 20, 10, 6, 14, 22, 8, 18, 12, 6, 16], CODE_X = [3, 1, 6, 3, 9, 1, 6, 3, 1, 9, 3, 6];

/**
 * A native loop over a size or place in points. Herdr draws a loop's px without the zoom, so it is counted in here; and a
 * loop only moves something from where it stands (from 0), so a mistake there can never throw it across the house.
 */
const loopPt = (el, what, { from, to, ...rest }) => { const zoom = settings()?.zoom || 1; return el.loop(what, { from: from * zoom, to: to * zoom, ...rest }); };

const placed = (el, b) => el.absolute().left(b.left).top(b.top).w(b.width).h(b.height);
/**
 * A baked picture in box b. Herdr rounds a box to whole screen pixels and then fits the picture inside it, centred: on a
 * long picture half a pixel of height moves its ends by 30 points. So the long side alone decides: the other gets 2 pt spare.
 */
function art(file, { left, top, width, height }) {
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
        .when(!reduced, (e) => loopPt(e, "width", { from: px(9), to: px(14), period: 800 })));
  }
  if (!room.code) return el;
  // A column of code that a native loop scrolls (no repaints of ours); still with reduced motion.
  return el.child(div().id(`code-${id}`).absolute().left(0).top(0).w(b.width).h(px(36))
    .children(CODE_W.map((cw, j) => div().absolute().left(px(CODE_X[j])).top(px(j * 3 + 1)).w(px(cw)).h(Math.max(1, px(2)))
      .bg(j % 4 === 0 ? room.code : j % 3 === 0 ? "#8fbf6a" : "#d9c08a")))
    .when(!reduced, (e) => loopPt(e, "top", { from: 0, to: b.height - px(36), period: 8000 + (id.length % 4) * 700, easing: "linear" })));
}

/** The room's words on the beam above it. */
function signEl(id, b, { sign, dot }) {
  const c = NEED[sign.need] || NEED["needs you"], pad = signPad(b.width);
  return placed(h_flex().id(`sign-${id}`), b).h(HEAD_PT).px(pad).gap(5).items_center().overflow_hidden().text_size(10.5)
    .when(Boolean(sign.title), (e) => e.child(div().flex_none().font_semibold().text_color(SIGN.title).child(sign.title)))
    .when(Boolean(dot) && !(sign.need && b.width < 150), (e) => e.child(div().flex_none().w(6).h(6).rounded_full().bg(dot)))
    .when(Boolean(sign.who), (e) => e.child(div().min_w(0).truncate().text_color(SIGN.who).child(sign.who)))
    .when(Boolean(sign.need), (e) => e.child(div().flex_none().h(16).px(pad).flex().items_center().rounded_full().bg(`${c}24`).border_1().border_color(`${c}8c`)
      .text_size(9.5).font_semibold().text_color(c).child(sign.need)));
}

/**
 * The Keep's summon, once per spawn (ForgeRooms): the monitor bar fills, a glow and a gold ring open around the chair,
 * sparks rise, a messenger spark leaves by the door, and a card names the new worker. `fx` is hall.js's summonAt().
 */
function summonEls(c, s, fx, name) {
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

/** Everybody in the house. The panel (owner) knows who they are; it calls cx.notify() on this view when they move. */
export class HousePeople extends View {
  init(props) { this.owner = props.owner; }
  render() { return this.owner.renderPeople(); }
}

/** A guest's drink, from the board: held at the side, or at the mouth for a sip (art px from the feet and the top of the head). */
const HELD = { l: -9, r: 4, u: 5, d: 3 }, MOUTH = { l: -8, r: 3, u: 3, d: -2 };

/** The people back to front, each with the furniture that stands in front of them; then names, talk and click areas. */
export function peopleEls(L, { who, guests, tags, says, summon, clicks, reduced }) {
  const s = L.scale, px = (v) => Math.round(v * s), at = (x, y, w, h) => boxAt(s, x, y, w, h), els = [], top = [];
  for (const w of [...who].sort((a, b) => a.z - b.z)) {
    const { n, pl, pose, card } = w, c = card && L.cards[card], oy = c && c.y + c.head;
    const r = pose.sleep ? { x: w.hx - 16, y: w.hy - 16, w: 32, h: 16 } : spriteRect(w.hx, w.hy, w.seated), b = at(r.x, r.y, r.w, r.h);
    const guest = card === "hearth" && w.a?.card === "hearth" && guests.get(n.name), sip = Boolean(guest?.sip);
    const drink = guest ? [art(`drink-${guest.drink}`, at(w.hx + (sip ? MOUTH : HELD)[pose.dir], r.y + (sip ? 13 : 19), 6, 7))] : [];
    const behind = sip && pose.dir === "u"; // facing the bar, the drink is behind the head
    if (behind) els.push(...drink);
    els.push(placed(div().id(`spr-${n.name}`), b).when(n.trouble === "crashed", (e) => e.opacity(0.45))
      .child(pose.sleep
        ? placed(div().id(`breath-${n.name}`), { ...b, left: 0, top: 0 }).when(!reduced, (e) => loopPt(e, "top", { from: 0, to: -Math.max(1, px(1)), period: 3000 })) // breathing, 1 px
          .child(image(sleepPath(pl.char)).w(b.width).h(b.height))
        : image(spritePath(pl.char, pose.dir, pose.frame)).w(b.width).h(b.height)));
    if (!behind) els.push(...drink);
    if (guest?.talk && guest.speaks) top.push(art("talk", at(w.hx - 6, r.y - 5, 13, 10)));
    if (!c) continue;
    const room = roomOf(card);
    for (const [file, x, y, fw, fh] of frontOf(room, w.z - oy, { x: r.x - c.x, y: r.y - oy, w: r.w, h: r.h })) {
      const f = at(c.x + x, oy + y, fw, fh);
      els.push(placed(div(), b).overflow_hidden().child(placed(image(`mods/swarm/assets/hall/${room}/${file}`), { ...f, left: f.left - b.left, top: f.top - b.top })));
    }
    const zz = pose.sleep && roomData(card).life.zz;
    if (zz) {
      // Z's drift up and fade over the sleeper (native loops, one per element); with reduced motion they stay put.
      top.push(div().absolute().left(px(c.x + zz[0])).top(px(oy + zz[1] - 12)).w(40).h(14).child(div().id(`zz-${card}`).absolute().left(0).top(0)
        .when(!reduced, (e) => loopPt(e, "top", { from: 0, to: -px(6), period: 2400 }))
        .child(div().id(`zz-fade-${card}`).opacity(0.85).when(!reduced, (e) => e.loop("opacity", { from: 0.9, to: 0.15, period: 2400 }))
          .text_size(Math.max(7, px(8))).font_bold().text_color("#cfd8ff").child("z z"))));
    }
  }
  // Names that walk past do not push a bubble about; those of everybody in a room do.
  const still = new Set(who.filter((w) => w.card && w.a?.state !== "walk").map((w) => w.n.name));
  if (summon?.fx) top.push(...summonEls(L.cards.keep, s, summon.fx, summon.name));
  return [
    ...els, ...top, ...tags.map(tagEl),
    ...sayRects(L, says.map(({ w, talk }) => ({ p: { hx: w.hx, hy: w.hy + (w.seated ? 6 : 0) }, to: talk.label.replace(/^→ /, ""), text: talk.text })), tags.filter((t) => still.has(t.key)))
      .map((r, i) => sayEl(r, says[i], reduced)),
    ...clicks.map(({ name, r, press }) => placed(div().id(`bay-${name}`), at(r.x, r.y, r.w, r.h)).cursor_pointer().on_click((_e, cx) => press(cx))),
  ];
}

/** A name and what they are doing; the one you picked is filled with their colour. */
function tagEl(t) {
  const fg = t.focused ? TAG.picked : TAG.name, line = (h) => h_flex().h(h).justify_center().items_center().overflow_hidden();
  const name = [
    ...(t.dot ? [div().flex_none().w(5).h(5).rounded_full().bg(t.focused ? TAG.picked : t.color)] : []),
    div().min_w(0).truncate().font_semibold().text_color(fg).child(t.text),
  ];
  const status = () => div().flex_none().font_medium().text_color(t.focused ? TAG.picked : NEED[t.status] || TAG.status).child(t.status);
  const el = placed(v_flex().id(`tag-${t.key}`), t).justify_center().overflow_hidden().rounded(4).bg(t.focused ? t.color : TAG.bg).text_size(TAG.pt);
  if (t.two) return el.child(line(11).gap(3).children(name)).child(line(11).child(status()));
  return el.child(line(12).gap(5).children(t.status ? [...name, status()] : name));
}

/** What somebody says, on one line above their head for a few seconds: to whom, then the start of it. `fresh`: not drawn before, so it can fade in. */
function sayEl(r, { w, fresh }, reduced) {
  return placed(h_flex().id(`say-${w.n.name}`), r).justify_center().items_center().overflow_hidden().rounded(8).bg(TAG.say.bg).border_1().border_color(TAG.say.border).shadow_md().text_size(10.5).line_height("14px").gap(4)
    .opacity(fresh ? 0 : 1).when(!reduced, (e) => e.transition("opacity", { duration: 180, easing: "ease-out" }))
    .child(div().flex_none().font_semibold().text_color(TAG.say.to).child(r.to))
    .child(div().min_w(0).truncate().text_color(TAG.say.text).child(r.text));
}
