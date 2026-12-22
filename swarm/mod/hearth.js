// Life at the Hearth: finished agents drink, talk and change seats, one small event at a time (the approved
// GuildHouse board's hearthStep). Pure, no clock of its own: it moves on only by the dt passed in, so nothing runs
// while the Hall is hidden. Guests change seats by changing their placement; motion.js walks them there. Where a
// guest sits lives here only, never in the hall memo (hall.json).
import { roomData, slotOf } from "./hall.js";

export const DRINKS = ["beer", "cider", "tea"];
/** Seconds between events: EVENT_SEC to EVENT_SEC + EVENT_JITTER_SEC. */
export const EVENT_SEC = 8;
export const EVENT_JITTER_SEC = 2;
const SIP_SEC = 1.1;
const TALK_SEC = 2.6;
/** Seats close enough to talk, left one first: neighbours at the bar and the two chairs at the middle table. */
const NEXT_TO = [[1, 2], [2, 3], [4, 5], [5, 6], [6, 7], [8, 9]].map((p) => p.map((i) => `lounge-${i}`));

const spots = () => Object.keys(roomData("hearth").slots).filter((k) => /^lounge-\d+$/.test(k))
  .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));

/**
 * guests: Map name -> { slot, drink, sip, talk, speaks, face }. sip and talk are 0 or the time they end; while talk is
 * set the guest faces `face` and `speaks` says which of the two is talking. event: the latest { kind, names, at }.
 */
export const newHearth = () => ({ guests: new Map(), t: 0, next: 1.5, count: 0, event: null });

/** Guests are whoever `placements` puts in the Hearth. A newcomer keeps its placed spot unless a guest moved there. */
function seat(hearth, placements) {
  let changed = false;
  for (const name of [...hearth.guests.keys()]) {
    if (placements.get(name)?.card !== "hearth") { hearth.guests.delete(name); changed = true; }
  }
  const used = new Set([...hearth.guests.values()].map((g) => g.slot));
  for (const [name, p] of placements) {
    if (p.card !== "hearth" || hearth.guests.has(name)) continue;
    const slot = used.has(p.slot) ? spots().find((s) => !used.has(s)) : p.slot;
    if (!slot) continue; // more guests than spots: hall.js already leaves those out
    used.add(slot);
    hearth.guests.set(name, { slot, drink: DRINKS[hearth.count++ % DRINKS.length], sip: 0, talk: 0, speaks: false, face: null });
    changed = true;
  }
  return changed;
}

/** Sitting or standing on its own spot, not walking, talking to someone, or being walked to. */
function isCalm(name, g, actors) {
  const a = actors.get(name), s = slotOf("hearth", g.slot);
  if (!a || a.card !== "hearth" || a.street || a.errand || a.say || a.state === "walk" || a.col !== s.col || a.row !== s.row) return false;
  if (g.sip || g.talk) return false;
  return ![...actors.values()].some((x) => x.errand?.listener === name);
}

/**
 * One step of `dt` seconds; call it before stepActors. `actors` is motion.js's map. opts.reduced: everyone sits still
 * with a drink. opts.rnd: the random source. Returns true when something to draw changed.
 */
export function stepHearth(hearth, placements, actors, dt, { reduced = false, rnd = Math.random } = {}) {
  let changed = seat(hearth, placements);
  hearth.t += dt;
  for (const g of hearth.guests.values()) {
    if (g.sip && (reduced || hearth.t >= g.sip)) { g.sip = 0; changed = true; }
    if (g.talk && (reduced || hearth.t >= g.talk)) { g.talk = 0; g.face = null; g.speaks = false; changed = true; }
  }
  if (reduced) { hearth.event = null; return changed; }
  if (hearth.t < hearth.next) return changed;
  hearth.next = hearth.t + EVENT_SEC + rnd() * EVENT_JITTER_SEC;

  const calm = [...hearth.guests].filter(([name, g]) => isCalm(name, g, actors));
  if (!calm.length) return changed;
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const happen = (kind, names) => { hearth.event = { kind, names, at: hearth.t }; return true; };
  const pairs = NEXT_TO.map((p) => p.map((slot) => calm.find(([, g]) => g.slot === slot))).filter((p) => p[0] && p[1]);
  const dice = rnd();
  if (pairs.length && dice < 0.45) {
    // Two neighbours turn to each other: the left one talks, or both raise their drinks.
    const [[an, a], [bn, b]] = pick(pairs), cheers = rnd() < 0.4;
    a.face = "r"; b.face = "l"; a.talk = b.talk = hearth.t + TALK_SEC;
    a.speaks = !cheers;
    if (cheers) a.sip = b.sip = hearth.t + TALK_SEC - 1.2;
    return happen(cheers ? "cheers" : "chat", [an, bn]);
  }
  const walking = [...hearth.guests.keys()].some((name) => actors.get(name)?.state === "walk");
  const used = new Set([...hearth.guests.values()].map((g) => g.slot));
  const free = spots().filter((s) => !used.has(s));
  const [name, g] = pick(calm);
  if (dice >= 0.75 && !walking && free.length) {
    // One guest walks over, to a free seat beside somebody when there is one.
    const beside = free.filter((s) => NEXT_TO.some((p) => p.includes(s) && !p.includes(g.slot) && p.some((o) => used.has(o))));
    g.slot = pick(beside.length ? beside : free);
    return happen("move", [name]);
  }
  g.sip = hearth.t + SIP_SEC;
  return happen("sip", [name]);
}

/** The placements to give stepActors and to draw from: each guest on the spot it has now. A new Map; `placements` is left as it is. */
export function hearthPlacements(hearth, placements) {
  const out = new Map(placements);
  for (const [name, g] of hearth.guests) {
    const p = placements.get(name);
    if (p?.card !== "hearth") continue;
    const s = slotOf("hearth", g.slot);
    out.set(name, { ...p, slot: g.slot, col: s.col, row: s.row, nx: s.nx, ny: s.ny, dir: g.face || s.dir, mode: s.kind === "seat" ? "sit" : "stand" });
  }
  return out;
}
