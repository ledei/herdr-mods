// Guild hall agent motion: a port of the Pixel Agents character engine (MIT, github.com/pablodelucca/pixel-agents),
// office/engine/characters.ts (walk / type / sit with 4-connected BFS), spread over many room cards.
// Inside a card an agent walks tile by tile; between cards it walks out of its door, along the streets
// (hall.js routeBetween, recomputed every frame from the current layout) and in by the other door.
// Pure, so it is testable without a GUI. Card positions are art px on the room's own tile grid (16 per tile, drawn from
// the room's ox, oy: hall.js tileXY); street positions are hall art px.
import { TILE, findPath, isWalkable, slotOf, routeBetween, pointAlong } from "./hall.js";

// Constants from pixel-agents constants.ts. Walk speed is 48 px/s on 16 px tiles = 3 tiles/s.
export const WALK_TILES_PER_SEC = 3;
/** Streets are long: agents hurry along them. */
export const STREET_PX_PER_SEC = 150;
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
export const ERRAND_TALK_SEC = 2.6;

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

function walkFrame(a) {
  if (a.frameTimer >= WALK_FRAME_DURATION_SEC) { a.frameTimer -= WALK_FRAME_DURATION_SEC; a.frame = (a.frame + 1) % 4; }
}

function snap(a) { const c = tileCenter(a.col, a.row); a.x = c.x; a.y = c.y; }

/** The tile the agent is walking to in its current card: the goal, or its own door when the goal is elsewhere. */
function legEnd(a, g) {
  if (a.card === g.card) return { col: g.col, row: g.row };
  const d = slotOf(a.card, "door");
  return d ? { col: d.col, row: d.row } : { col: g.col, row: g.row };
}

function stepAlongPath(a, dt) {
  const next = a.path[0];
  a.dir = dirBetween(a.col, a.row, next.col, next.row);
  a.moveProgress += WALK_TILES_PER_SEC * dt;
  const from = tileCenter(a.col, a.row), to = tileCenter(next.col, next.row);
  const t = Math.min(a.moveProgress, 1);
  a.x = from.x + (to.x - from.x) * t;
  a.y = from.y + (to.y - from.y) * t;
  if (a.moveProgress >= 1) {
    a.col = next.col; a.row = next.row; a.x = to.x; a.y = to.y;
    a.path.shift(); a.moveProgress = 0;
    return true;
  }
  return false;
}

function finishErrand(a, actors) {
  const l = a.errand?.listener && actors.get(a.errand.listener);
  if (l) l.faceTarget = null;
  a.errand = null;
}

/** One frame for one actor. `p` is its placement, `layout` the hall layout (for streets). */
export function updateActor(a, p, dt, layout, actors = new Map()) {
  a.frameTimer += dt;
  if (a.faceTimer > 0) a.faceTimer -= dt;
  if (a.say && (a.say.timer -= dt) <= 0) a.say = null;
  const g = goalOf(a, p);

  if (a.street) {
    const pts = routeBetween(layout, a.street.from, a.street.to);
    if (!pts) return; // the room is not laid out yet: wait where they are
    walkFrame(a);
    a.street.d += STREET_PX_PER_SEC * dt;
    const pos = pointAlong(pts, a.street.d);
    a.sx = pos.x; a.sy = pos.y; a.dir = pos.dir;
    if (!pos.end) return;
    // In by the door; the next frame walks to the slot.
    const door = slotOf(a.street.to, "door");
    a.card = a.street.to; a.col = door.col; a.row = door.row; snap(a);
    a.street = null; a.state = "idle"; a.dir = "u"; a.frame = 0;
    return;
  }

  if (a.state === "walk") {
    walkFrame(a);
    if (a.path.length) {
      const reached = stepAlongPath(a, dt);
      if (!reached) return;
      // On every tile: drop the path when the goal moved, the next frame plans a new one.
      const end = legEnd(a, goalOf(a, p));
      const last = a.path[a.path.length - 1];
      if (a.path.length && (last.col !== end.col || last.row !== end.row)) { a.path = []; a.state = "idle"; return; }
      if (a.path.length) return;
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
    if (a.errand.phase === "go") { a.errand.phase = "talk"; a.errand.timer = ERRAND_TALK_SEC; }
    else if (a.errand.phase === "talk") { a.errand.timer -= dt; if (a.errand.timer <= 0) a.errand.phase = "back"; }
    else finishErrand(a, actors);
  }
  const st = a.errand ? "idle" : stateFor(g.mode);
  if (a.state !== st) { a.state = st; a.frame = 0; a.frameTimer = 0; }
  a.dir = g.dir || a.dir;
  if (a.state === "type" && a.frameTimer >= TYPE_FRAME_DURATION_SEC) { a.frameTimer -= TYPE_FRAME_DURATION_SEC; a.frame = (a.frame + 1) % 2; }
}

/** The free tile next to a seat in its card from which to talk to whoever sits there: nearest, in front preferred. */
export function talkSpot(card, seat) {
  let best = null;
  for (let r = seat.row - 3; r <= seat.row + 3; r++) {
    for (let c = seat.col - 3; c <= seat.col + 3; c++) {
      if (!isWalkable(card, c, r)) continue;
      const d = Math.abs(c - seat.col) + Math.abs(r - seat.row);
      if (d === 0) continue;
      const score = d * 10 + (r < seat.row ? 4 : 0) + Math.abs(c - seat.col);
      if (!best || score < best.score) best = { col: c, row: r, score };
    }
  }
  if (!best) return null;
  return { card, col: best.col, row: best.row, dir: dirBetween(best.col, best.row, seat.col, seat.row), mode: "stand" };
}

/**
 * `from` posted to `to` ("all" for a broadcast): the author walks over (through the streets when the other agent
 * is in another room), says it, and walks back. A broadcast from the coordinator goes to the door of the busiest
 * other room; from anyone else, to the coordinator. Returns true when an errand started.
 */
export function startErrand(actors, from, to, text = "") {
  const a = actors.get(from);
  if (!a || a.errand || a.street || a.say) return false;
  let listener = null;
  let spot = null;
  if (to === "all" && from === "coordinator") {
    const count = new Map();
    for (const x of actors.values()) if (x !== a && x.card && x.card !== a.card) count.set(x.card, (count.get(x.card) || 0) + 1);
    const card = [...count.entries()].sort((p, q) => q[1] - p[1])[0]?.[0];
    const enter = card && slotOf(card, "enter");
    if (!enter) return false;
    spot = { card, col: enter.col, row: enter.row, dir: "u", mode: "stand" };
  } else {
    listener = actors.get(to === "all" ? "coordinator" : to);
    if (!listener || listener === a || !listener.card || listener.street) return false;
    spot = talkSpot(listener.card, listener);
    if (!spot) return false;
  }
  a.errand = { phase: "go", to, label: to === "all" ? "@all" : `@${to}`, text, spot, timer: 0, listener: listener?.name ?? null };
  if (listener && !listener.errand) listener.faceTarget = { dir: dirBetween(listener.col, listener.row, spot.col, spot.row) };
  return true;
}

/** No walk possible (or Reduce motion): the sender's bubble shows at its own desk for the talk time, no walk, no letter. */
export function sayAtDesk(actors, from, to, text = "") {
  const a = actors.get(from);
  if (!a || a.errand || a.say) return false;
  a.say = { label: to === "all" ? "@all" : `@${to}`, text, timer: ERRAND_TALK_SEC };
  return true;
}

/** Whether an errand from `from` to `to` could start now: the sender is free and the receiver has a room to walk to. */
export function errandBlocked(actors, from) {
  const a = actors.get(from);
  return !a || Boolean(a.errand || a.street || a.say);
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
/** Steps every actor `dt` seconds toward its placement. opts: layout, walkIn (joiners enter at the gate), onJoin(name), instant (reduced motion: no walking). */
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
    const before = sig(a);
    updateActor(a, p, dt, opts.layout, actors);
    if (sig(a) !== before) changed = true;
  }
  for (const k of [...actors.keys()]) if (!placements.has(k)) { actors.delete(k); changed = true; }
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
