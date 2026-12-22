// Guild hall agent motion: a port of the Pixel Agents character engine (MIT, github.com/pablodelucca/pixel-agents),
// office/engine/characters.ts (walk / type / sit with 4-connected BFS), spread over many room cards.
// Inside a card an agent walks tile by tile; between cards it walks out of its door, along the streets
// (hall.js routeBetween, recomputed every frame from the current layout) and in by the other door.
// Pure, so it is testable without a GUI. Card positions are art px on the room's own tile grid (16 per tile, drawn from
// the room's ox, oy: hall.js tileXY); street positions are hall art px.
import { TILE, findPath, isWalkable, slotOf, roomOf, roomData, routeBetween, routeLength, pointAlong } from "./hall.js";

// Constants from pixel-agents constants.ts. Walk speed is 48 px/s on 16 px tiles = 3 tiles/s.
export const WALK_TILES_PER_SEC = 3;
/** Streets are long: agents hurry along them. */
export const STREET_PX_PER_SEC = 150;
/** An errand's walk, one way, takes at most this long: a longer one is walked faster from its first step to its last. */
export const ERRAND_MAX_SEC = 11.5;
/** But never faster than this: above it a walking frame is shorter than a 50 ms tick and gets skipped. */
export const ERRAND_MAX_PACE = 3;
export const WALK_FRAME_DURATION_SEC = 0.15;
export const TYPE_FRAME_DURATION_SEC = 0.3;
/** Frame order inside a direction row of the sheet: walk1-3, type1-2, read1-2, seated. */
export const WALK_FRAMES = [0, 1, 2, 1];
export const TYPE_FRAMES = [3, 4];
export const SEATED_FRAME = 7;
export const STAND_FRAME = 1;
/** PA draws a seated character this many sprite pixels lower, and sorts it at zY = y + tile/2 + 0.5. */
export const SITTING_OFFSET_PX = 6;
export const CHAR_ZY_OFFSET = 0.5;
export const ERRAND_TALK_SEC = 3.5; // as on the approved board
/** A visitor whose receiver is still away waits this long on arrival, then says it anyway, so nobody waits for ever. */
export const ERRAND_WAIT_SEC = 20;
/** The most walking one step does, so a long tick (an idle one, before the first step) never makes a jump. */
export const MAX_WALK_STEP_SEC = 0.1;
/** Where visitors stand, per the approved board: at the Forge door, at the Keep's sides. [col, row, facing]. */
const VISIT_SPOTS = { smith: [[3, 7, "u"]], keep: [[4, 5, "r"], [10, 5, "l"], [12, 7, "l"]] };

export { TILE };
export const tileCenter = (col, row) => ({ x: col * TILE + TILE / 2, y: row * TILE + TILE / 2 });

function dirBetween(fc, fr, tc, tr) {
  if (tc > fc) return "r";
  if (tc < fc) return "l";
  return tr > fr ? "d" : "u";
}

const stateFor = (mode) => (mode === "type" ? "type" : mode === "sit" ? "sit" : mode === "sleep" ? "sleep" : "idle");
export const isSeated = (a) => a.state === "type" || a.state === "sit";

function createActor(name, p, walkIn) {
  const a = {
    name, char: p.char ?? 0, card: p.card, col: p.col, row: p.row, ...tileCenter(p.col, p.row),
    dir: p.dir || "d", state: stateFor(p.mode), path: [], moveProgress: 0, frame: 0, frameTimer: 0,
    street: null, sx: 0, sy: 0, errand: null, say: null, faceTimer: 0, faceDir: null, faceTarget: null,
  };
  // Agents that join later walk in at the gate instead of appearing at their desk.
  if (walkIn) { a.card = null; a.street = { from: null, to: p.card, d: 0 }; a.state = "walk"; }
  return a;
}

/** Where the agent is headed: its errand spot while on an errand, else its placement. */
const goalOf = (a, p) => (a.errand && a.errand.phase !== "back" ? a.errand.spot : p);

/** How many times today's speed this actor walks at: 1, or more on a long errand. */
const paceOf = (a) => a.errand?.pace || 1;

/** The steps follow the pace, so the feet do not slide. */
function walkFrame(a) {
  const sec = WALK_FRAME_DURATION_SEC / paceOf(a);
  // One frame a tick at most, and no backlog from standing still: none is skipped.
  if (a.frameTimer >= sec) { a.frameTimer = Math.min(a.frameTimer - sec, sec); a.frame = (a.frame + 1) % 4; }
}

/** The pace that gets `a` from where it stands to `g` within ERRAND_MAX_SEC. */
function errandPace(a, g, layout) {
  const tiles = (card, from, to) => findPath(card, from.col, from.row, to.col, to.row, to).length;
  let sec;
  if (a.card === g.card) sec = tiles(a.card, a, g) / WALK_TILES_PER_SEC;
  else {
    const out = slotOf(a.card, "door"), into = slotOf(g.card, "door"), way = routeBetween(layout, a.card, g.card);
    if (!out || !into || !way) return 1;
    sec = (tiles(a.card, a, out) + tiles(g.card, into, g)) / WALK_TILES_PER_SEC + routeLength(way) / STREET_PX_PER_SEC;
  }
  return Math.min(ERRAND_MAX_PACE, Math.max(1, sec / ERRAND_MAX_SEC));
}

function snap(a) { const c = tileCenter(a.col, a.row); a.x = c.x; a.y = c.y; }

/** The tile the agent is walking to in its current card: the goal, or its own door when the goal is elsewhere. */
function legEnd(a, g) {
  if (a.card === g.card) return { col: g.col, row: g.row };
  const d = slotOf(a.card, "door");
  return d ? { col: d.col, row: d.row } : { col: g.col, row: g.row };
}

/**
 * Walks `dt` seconds along the path: what is left of a tile goes into the next one in the same step, so steps are even.
 * Stops on the tile where the goal turns out to have moved (`stale`). Returns false while between the same two tiles.
 */
function stepAlongPath(a, dt, stale) {
  a.moveProgress += WALK_TILES_PER_SEC * paceOf(a) * dt;
  let reached = false;
  while (a.path.length && a.moveProgress >= 1) {
    const next = a.path.shift();
    a.dir = dirBetween(a.col, a.row, next.col, next.row);
    a.col = next.col; a.row = next.row; a.moveProgress -= 1; reached = true;
    if (a.path.length && stale()) { a.path = []; }
  }
  snap(a);
  const next = a.path[0];
  if (!next) { a.moveProgress = 0; return reached; }
  a.dir = dirBetween(a.col, a.row, next.col, next.row);
  const to = tileCenter(next.col, next.row);
  a.x += (to.x - a.x) * a.moveProgress;
  a.y += (to.y - a.y) * a.moveProgress;
  return reached;
}

/** Where an actor belongs (its latest placement, kept by stepActors) and whether it is away from there. */
const seatOf = (a) => a.goal || a;
const isAway = (a) => Boolean(a.street || a.errand || a.card !== seatOf(a).card || a.col !== seatOf(a).col || a.row !== seatOf(a).row);
const tileKey = (s) => `${s.card}:${s.col},${s.row}`;

/** A tile from which `a` can talk to `listener` at its place, not taken by another visitor or bystander. */
function visitSpot(actors, a, listener) {
  const seat = seatOf(listener);
  const taken = new Set();
  for (const x of actors.values()) {
    if (x === a) continue;
    if (x.errand) taken.add(tileKey(x.errand.spot)); else taken.add(tileKey(seatOf(x)));
  }
  return talkSpot(seat.card, seat, taken) || talkSpot(seat.card, seat);
}

/**
 * Points the errand at the next receiver that is in the hall. Those who are not go on `missed`, to be named at the
 * desk. False when there is none left. The pace is the caller's: a new walk from a standstill, or the same one.
 */
function nextStop(actors, a, errand) {
  while (errand.rest.length) {
    const name = errand.rest.shift();
    const l = actors.get(name);
    if (!l) { errand.missed.push(name); continue; }
    const spot = l !== a && seatOf(l).card && visitSpot(actors, a, l);
    if (!spot) continue;
    Object.assign(errand, { phase: "go", spot, seat: tileKey(seatOf(l)), listener: name, label: `@${name}`, timer: 0, waited: 0, arrived: false });
    return true;
  }
  return false;
}

/** From a standstill: the next walk gets its own pace. */
const newWalk = (errand) => { errand.pace = 0; errand.arrived = false; };
/** Nobody left to visit: walk home. */
const headHome = (errand) => { errand.phase = "back"; errand.listener = null; };

/** How far two hallway routes from the same door run together, in px. */
function sharedLength(p, q) {
  let len = 0;
  for (let i = 1; i < p.length && i < q.length; i++) {
    const [ax, ay] = p[i - 1], dx = p[i][0] - ax, dy = p[i][1] - ay, ex = q[i][0] - q[i - 1][0], ey = q[i][1] - q[i - 1][1];
    if (Math.sign(dx) !== Math.sign(ex) || Math.sign(dy) !== Math.sign(ey)) break;
    len += Math.min(Math.abs(dx) + Math.abs(dy), Math.abs(ex) + Math.abs(ey));
    if (p[i][0] !== q[i][0] || p[i][1] !== q[i][1]) break;
  }
  return len;
}
const OPPOSITE = { l: "r", r: "l", u: "d", d: "u" };

/** Puts an actor straight back on its placement: its errand's way there is gone. */
function goHome(a, p) {
  a.errand = null; a.street = null; a.path = []; a.card = p.card; a.col = p.col; a.row = p.row; snap(a);
  a.state = stateFor(p.mode); a.frame = 0; a.dir = p.dir || a.dir;
}

/** One frame for one actor. `p` is its placement, `layout` the hall layout (for streets). */
export function updateActor(a, p, dt, layout, actors = new Map()) {
  a.frameTimer += dt;
  if (a.faceTimer > 0) a.faceTimer -= dt;
  if (a.say && (a.say.timer -= dt) <= 0) a.say = null;
  const e = a.errand;
  const walk = Math.min(dt, MAX_WALK_STEP_SEC);
  // A room on the way went away (a quest ended it, or the saved hall replaced it): be at the placement, never freeze.
  // While the placement's own room is not laid out yet, wait.
  const gone = (card) => Boolean(card && layout?.cards && !layout.cards[card]);
  if (!gone(p.card) && (gone(a.card) || gone(a.street?.from) || gone(a.street?.to) || (e && e.phase !== "back" && gone(e.spot.card)))) { goHome(a, p); return; }
  if (e && e.listener && e.phase === "go") {
    const l = actors.get(e.listener);
    if (!l) {
      // Gone for good: on to the next one, or home. Never on to an empty room.
      e.missed.push(e.listener);
      if (e.arrived) newWalk(e);
      if (!nextStop(actors, a, e)) headHome(e);
      if (a.street) a.street.turn = goalOf(a, p).card;
    } else if (tileKey(seatOf(l)) !== e.seat) {
      // Only moved: go there instead. From a standstill that is a new walk; on the way, the pace stays.
      const spot = visitSpot(actors, a, l);
      if (spot) {
        if (e.arrived) newWalk(e);
        e.spot = spot; e.seat = tileKey(seatOf(l));
        if (a.street) a.street.turn = spot.card;
      }
    }
  }
  const g = goalOf(a, p);
  // Set once, as each walk starts: no change of pace on the way.
  if (a.errand && a.errand.phase !== "talk" && !a.errand.pace && a.card) a.errand.pace = errandPace(a, g, layout);

  if (a.street) {
    const way = a.street;
    let pts = routeBetween(layout, way.from, way.to);
    if (!pts) return; // the room is not laid out yet: wait where they are
    walkFrame(a);
    const step = STREET_PX_PER_SEC * paceOf(a) * walk;
    if (way.turn && way.turn !== way.to) {
      // Heading somewhere else now: back to where the two ways part (all the way, if home is where it came from).
      const other = way.turn !== way.from && routeBetween(layout, way.from, way.turn);
      const split = other ? sharedLength(pts, other) : 0;
      if (way.d > split) {
        way.d = Math.max(split, way.d - step);
        const pos = pointAlong(pts, way.d);
        a.sx = pos.x; a.sy = pos.y; a.dir = OPPOSITE[pos.dir];
        if (way.d > 0 || other) return;
      }
      if (other) { way.to = way.turn; pts = other; }
      else way.to = way.from; // at its door again
    }
    delete way.turn;
    way.d += step;
    const pos = pointAlong(pts, way.d);
    a.sx = pos.x; a.sy = pos.y; a.dir = pos.dir;
    if (!pos.end && way.to !== way.from) return;
    // In by the door; the next frame walks to the slot.
    const door = slotOf(a.street.to, "door");
    a.card = a.street.to; a.col = door.col; a.row = door.row; snap(a);
    a.street = null; a.state = "idle"; a.dir = "u"; a.frame = 0;
    return;
  }

  if (a.state === "walk") {
    walkFrame(a);
    if (a.path.length) {
      // On every tile: drop the path when the goal moved, the next frame plans a new one.
      let moved = false;
      const reached = stepAlongPath(a, walk, () => {
        const end = legEnd(a, goalOf(a, p)), last = a.path[a.path.length - 1];
        return (moved = last.col !== end.col || last.row !== end.row);
      });
      if (!reached || a.path.length) return;
      if (moved) { a.state = "idle"; return; }
    }
    a.state = "idle"; a.frame = 0; a.frameTimer = 0;
  }

  // Not walking: leave for another card, walk to the goal, or settle on it.
  if (a.card !== g.card) {
    const door = slotOf(a.card, "door");
    if (!door) { a.card = g.card; a.col = g.col; a.row = g.row; snap(a); return; }
    if (a.col === door.col && a.row === door.row) {
      a.street = { from: a.card, to: g.card, d: 0 };
      a.state = "walk"; a.frame = 0;
      const pos = pointAlong(routeBetween(layout, a.card, g.card) || [[0, 0]], 0);
      a.sx = pos.x; a.sy = pos.y;
      a.card = null;
      return;
    }
    const path = findPath(a.card, a.col, a.row, door.col, door.row);
    if (path.length) { a.path = path; a.state = "walk"; a.moveProgress = 0; a.frame = 0; }
    else { a.col = door.col; a.row = door.row; snap(a); }
    return;
  }
  if (a.col !== g.col || a.row !== g.row) {
    const path = findPath(a.card, a.col, a.row, g.col, g.row, g);
    if (path.length) { a.path = path; a.state = "walk"; a.moveProgress = 0; a.frame = 0; return; }
    a.col = g.col; a.row = g.row; snap(a); // unreachable: put them there rather than freeze
  }
  // On the goal tile.
  if (a.errand) {
    const l = a.errand.listener && actors.get(a.errand.listener);
    if (a.errand.phase === "go") {
      a.errand.arrived = true;
      // The receiver is still away: stand at their place and wait for them.
      if (l && isAway(l) && a.errand.waited < ERRAND_WAIT_SEC) a.errand.waited += dt;
      else { a.errand.phase = "talk"; a.errand.timer = ERRAND_TALK_SEC; }
    } else if (a.errand.phase === "talk") {
      a.errand.timer -= dt;
      if (a.errand.timer <= 0) { newWalk(a.errand); if (!nextStop(actors, a, a.errand)) headHome(a.errand); }
    } else {
      // Home. Whoever left before hearing it is named over the desk.
      const { missed, text } = a.errand;
      a.errand = null;
      if (missed.length) sayAtDesk(actors, a.name, missed, text);
    }
  }
  const st = a.errand ? "idle" : stateFor(g.mode);
  if (a.state !== st) { a.state = st; a.frame = 0; a.frameTimer = 0; }
  a.dir = g.dir || a.dir;
  if (a.state === "type" && a.frameTimer >= TYPE_FRAME_DURATION_SEC) { a.frameTimer -= TYPE_FRAME_DURATION_SEC; a.frame = (a.frame + 1) % 2; }
}

/**
 * Where to stand to talk to whoever sits at `seat`: the board's spot for this kind of room when it is free, else the
 * free tile nearest to it (to the seat in rooms the board has none for), in front preferred. Never a blocked tile, the
 * doorway, or a tile from which the sprite would cover the one at the desk.
 */
export function talkSpot(card, seat, taken = null) {
  // At the Council table the board's standing places are in the room's own slots: the nearest one first.
  const far = ([c, r]) => Math.abs(c - seat.col) + Math.abs(r - seat.row);
  const board = roomOf(card) === "council"
    ? Object.values(roomData(card).slots).filter((s) => s[3] === "stand").sort((a, b) => far(a) - far(b))
    : VISIT_SPOTS[roomOf(card).split("-")[0]] ?? [];
  const free = (c, r) => isWalkable(card, c, r) && !taken?.has(`${card}:${c},${r}`);
  const at = (col, row, dir) => ({ card, col, row, dir: dir || dirBetween(col, row, seat.col, seat.row), mode: "stand" });
  for (const [c, r, dir] of board) if (free(c, r)) return at(c, r, dir);
  const door = slotOf(card, "door");
  const near = board.length ? { col: board[0][0], row: board[0][1] } : seat;
  let best = null;
  for (let r = seat.row - 3; r <= seat.row + 3; r++) {
    for (let c = seat.col - 3; c <= seat.col + 3; c++) {
      if (!free(c, r) || (door && c === door.col && r === door.row) || (c === seat.col && r - seat.row >= -1 && r - seat.row <= 2)) continue;
      const score = (Math.abs(c - near.col) + Math.abs(r - near.row)) * 10 + (r < seat.row ? 4 : 0) + Math.abs(c - seat.col);
      if (!best || score < best.score) best = { col: c, row: r, score };
    }
  }
  return best && at(best.col, best.row);
}

/**
 * `from` posted to `to` (a name, a list of names, or "all"): the author walks over (through the hallways when the other
 * agent is in another room), says it, and walks back. Several receivers are visited in turn on one walk. The walk aims at
 * the receiver's place, also while they are away from it. A broadcast from the coordinator goes to the door of the
 * busiest other room; from anyone else, to the coordinator. Returns true when an errand started.
 */
export function startErrand(actors, from, to, text = "") {
  const a = actors.get(from);
  if (!a || a.errand || a.street || a.say) return false;
  const names = [to].flat();
  if (names.includes("all") && from === "coordinator") {
    const count = new Map();
    for (const x of actors.values()) if (x !== a && x.card && x.card !== a.card) count.set(x.card, (count.get(x.card) || 0) + 1);
    const card = [...count.entries()].sort((p, q) => q[1] - p[1])[0]?.[0];
    const enter = card && slotOf(card, "enter");
    if (!enter) return false;
    const spot = { card, col: enter.col, row: enter.row, dir: "u", mode: "stand" };
    a.errand = { phase: "go", to: "all", label: "@all", text, spot, pace: 0, timer: 0, waited: 0, listener: null, rest: [], missed: [] };
    return true;
  }
  const errand = { to, text, pace: 0, missed: [], rest: names.includes("all") ? ["coordinator"] : [...names] };
  if (!nextStop(actors, a, errand)) return false;
  if (names.includes("all")) errand.label = "@all";
  a.errand = errand;
  return true;
}

/** No walk possible (or Reduce motion): the sender's bubble shows at its own desk for the talk time, no walk, no letter. */
export function sayAtDesk(actors, from, to, text = "") {
  const a = actors.get(from);
  if (!a || a.errand || a.say) return false;
  a.say = { label: [to].flat().map((name) => `@${name}`).join(" "), text, timer: ERRAND_TALK_SEC };
  return true;
}

/**
 * Whether a message from `from` should wait: the sender is out, talking, or being talked to, or (when `to` is given)
 * every receiver in the hall is away from its place. A receiver who is not in the hall is no reason to wait.
 */
export function errandBlocked(actors, from, to = null) {
  const a = actors.get(from);
  if (!a || a.errand || a.street || a.say) return true;
  if ([...actors.values()].some((x) => x.errand?.phase === "talk" && x.errand.listener === from)) return true;
  const names = to === null ? [] : [to].flat().map((n) => (n === "all" ? "coordinator" : n));
  const present = names.filter((n) => n !== from).map((n) => actors.get(n)).filter(Boolean);
  return present.length > 0 && present.every(isAway);
}

/** Turn an agent toward the viewer (a click): it faces the camera for a moment unless it is walking. */
export function lookAtViewer(actors, name, seconds = 1.6) {
  const a = actors.get(name);
  if (!a) return false;
  a.faceDir = "d"; a.faceTimer = seconds;
  return true;
}

const sig = (a) => `${a.card}|${a.state}|${a.dir}|${a.frame}|${a.x.toFixed(1)}|${a.y.toFixed(1)}|${a.street ? a.street.d.toFixed(1) : ""}|${a.errand?.phase ?? ""}|${a.say ? 1 : 0}|${a.faceTimer > 0 ? 1 : 0}|${a.faceTarget ? 1 : 0}`;

/**
 * actors: Map name -> actor. placements: Map name -> { card, col, row, dir, mode, char } (hall.js assignRooms).
 * opts.layout: the hall layout (streets). opts.walkIn: new agents walk in from the gate (false on first sight), and
 * opts.onJoin(name) is told about each of them (the Keep plays its summon). Returns true when anything an observer can
 * see changed.
 * @param {{ layout?: any, walkIn?: boolean, onJoin?: (name: string) => void }} [opts]
 */
/** Steps every actor `dt` seconds toward its placement. opts: layout, walkIn (joiners enter at the gate), onJoin(name), instant (reduced motion: no walking, no typing hands). */
export function stepActors(actors, placements, dt, opts = {}) {
  let changed = false;
  for (const [name, p] of placements) {
    let a = actors.get(name);
    if (!a) {
      const walkIn = Boolean(opts.walkIn && opts.layout);
      a = createActor(name, p, walkIn && !opts.instant); actors.set(name, a); changed = true;
      if (walkIn) opts.onJoin?.(name);
    }
    // Reduced motion: nobody walks; an agent whose place changed is simply there.
    if (opts.instant && (a.street || a.errand || a.card !== p.card || a.col !== p.col || a.row !== p.row)) {
      a = createActor(name, p, false); actors.set(name, a); changed = true;
    }
    a.goal = p;
    const before = sig(a);
    updateActor(a, p, dt, opts.layout, actors);
    if (opts.instant && a.state === "type") a.frame = 0; // the hands rest: one still frame
    if (sig(a) !== before) changed = true;
  }
  for (const k of [...actors.keys()]) if (!placements.has(k)) { actors.delete(k); changed = true; }
  // Whoever is being walked to, or talked to, turns to their visitor; the first one wins.
  const facing = new Map();
  for (const x of actors.values()) {
    const e = x.errand, l = e?.listener && e.phase !== "back" && actors.get(e.listener);
    if (!l || facing.has(l)) continue;
    const s = seatOf(l);
    facing.set(l, { dir: dirBetween(s.col, s.row, e.spot.col, e.spot.row) });
  }
  for (const a of actors.values()) {
    const next = facing.get(a) || null;
    if (next?.dir !== a.faceTarget?.dir) changed = true;
    a.faceTarget = next;
  }
  return changed;
}

/** Which sheet frame and direction to draw: PA's walk [0,1,2,1], type [3,4], seated 7, standing 1; asleep lies in bed. */
export function poseOf(a) {
  if (a.state === "walk") return { dir: a.dir, frame: WALK_FRAMES[a.frame % 4] };
  if (a.state === "sleep") return { dir: "d", frame: 0, sleep: true };
  // Not walking: a click turns the agent to the viewer; a visitor makes the listener look at them.
  const face = a.faceTimer > 0 ? a.faceDir : (a.errand ? null : a.faceTarget?.dir || null);
  if (face && a.state === "idle") return { dir: face, frame: STAND_FRAME };
  if (face && isSeated(a) && a.faceTimer > 0) return { dir: face, frame: SEATED_FRAME };
  if (a.state === "type") return { dir: a.dir, frame: TYPE_FRAMES[a.frame % 2] };
  if (a.state === "sit") return { dir: a.dir, frame: SEATED_FRAME };
  return { dir: a.dir, frame: STAND_FRAME };
}

/**
 * The sprite box of an agent standing (or seated) on (x, y), the tile centre in card art px: 16 x 32, anchored at
 * its bottom centre, seated 6 px lower (PA). It is also the click target, so neighbours never share one.
 */
export const spriteRect = (x, y, seated) => ({ x: x - TILE / 2, y: y + (seated ? SITTING_OFFSET_PX : 0) - 2 * TILE, w: TILE, h: 2 * TILE });

/** App-relative image path of a sliced frame (see scripts/slice-sprites.mjs). */
export const spritePath = (char, dir, frame) => `mods/swarm/assets/sprites/c${char}-${dir}-${frame}.png`;
/** The sleeper: the front frame turned on its side with closed eyes, 32 x 16 (design/hall-rooms/sleep-sprites.py). */
export const sleepPath = (char) => `mods/swarm/assets/sprites/c${char}-sleep.png`;
