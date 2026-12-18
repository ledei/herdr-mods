// Studio agent motion: a port of the Pixel Agents character engine (MIT, github.com/pablodelucca/pixel-agents):
// office/layout/tileMap.ts (walkability + 4-connected BFS) and office/engine/characters.ts
// (idle / walk / type state machine, wander with a rest in the chair).
// Pure, so it is testable without a GUI. Distances are in tiles; the view scales them to stage units.

import { STAGE_W, STAGE_H } from "./view-state.js";
import { OFFICE } from "./office-data.js";

export const COLS = 20;
export const ROWS = 12;
export const TILE = STAGE_W / COLS; // 24.5 stage units, one cell of the 960x576 room (48 px)
export const TILE_H = STAGE_H / ROWS;

// Constants from pixel-agents constants.ts. Walk speed is 48 px/s on 16 px tiles = 3 tiles/s.
export const WALK_TILES_PER_SEC = 3;
export const WALK_FRAME_DURATION_SEC = 0.15;
export const TYPE_FRAME_DURATION_SEC = 0.3;
// Wander pauses (PA: 2..20 s) and chair rests (PA: 120..240 s) are shortened so the office is watchable.
export const WANDER_PAUSE_MIN_SEC = 2;
export const WANDER_PAUSE_MAX_SEC = 8;
export const WANDER_MOVES_BEFORE_REST_MIN = 3;
export const WANDER_MOVES_BEFORE_REST_MAX = 6;
export const SEAT_REST_MIN_SEC = 6;
export const SEAT_REST_MAX_SEC = 12;
/** Frame order inside a direction row of the sheet: walk1-3, type1-2, read1-2, seated. */
export const WALK_FRAMES = [0, 1, 2, 1];
export const TYPE_FRAMES = [3, 4];
export const SEATED_FRAME = 7;
export const STAND_FRAME = 1;
/** PA draws a seated character this many sprite pixels lower (of a 16 px tile). */
export const SITTING_OFFSET_PX = 6;

// The room is Pixel Agents' own layout (scripts/export-pa-office.mts): walls, furniture footprints and chairs
// come from office-data.js. Chairs are blocked for everyone except the agent that owns them
// (PA: withOwnSeatUnblocked), which findPath's `own` argument handles.
const SEAT_DIR = { u: "u", d: "d", l: "l", r: "r" };

/** Seat per bay slot (a desk chair or table chair), with the facing PA derives from the chair. */
export const SEATS = {};
for (const s of OFFICE.seats) if (s.name) SEATS[s.name] = { col: s.col, row: s.row, dir: SEAT_DIR[s.dir] || "u" };

const key = (c, r) => `${c},${r}`;
export const BLOCKED = new Set();
for (const [c, r] of OFFICE.blocked) BLOCKED.add(key(c, r));
for (let c = 0; c < COLS; c++) for (let r = 0; r < OFFICE.wallTop; r++) BLOCKED.add(key(c, r));

export function isWalkable(col, row, blocked = BLOCKED) {
  if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return false;
  return !blocked.has(key(col, row));
}

export function walkableTiles(blocked = BLOCKED) {
  const out = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (isWalkable(c, r, blocked)) out.push({ col: c, row: r });
  return out;
}

/**
 * BFS on a 4-connected grid. Returns the path excluding the start and including the end,
 * or [] when already there or unreachable. `own` is the walker's chair: allowed even though blocked.
 */
export function findPath(sc, sr, ec, er, blocked = BLOCKED, own = null) {
  if (sc === ec && sr === er) return [];
  const ownKey = own ? key(own.col, own.row) : null;
  const ok = (c, r) => (ownKey === key(c, r) ? true : isWalkable(c, r, blocked));
  if (!ok(ec, er)) return [];
  const startKey = key(sc, sr), endKey = key(ec, er);
  const seen = new Set([startKey]);
  const parent = new Map();
  const queue = [[sc, sr]];
  const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]];
  for (let head = 0; head < queue.length; head++) {
    const [c, r] = queue[head];
    if (key(c, r) === endKey) {
      const path = [];
      for (let k = endKey; k !== startKey; k = parent.get(k)) {
        const [pc, pr] = k.split(",").map(Number);
        path.unshift({ col: pc, row: pr });
      }
      return path;
    }
    for (const [dc, dr] of dirs) {
      const nc = c + dc, nr = r + dr, nk = key(nc, nr);
      if (seen.has(nk) || !ok(nc, nr)) continue;
      seen.add(nk);
      parent.set(nk, key(c, r));
      queue.push([nc, nr]);
    }
  }
  return [];
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Small deterministic rng (so tests are repeatable); the view seeds it from the agent name. */
export function makeRng(seed) {
  let s = seed || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

export const atDesk = (status) => status === "working" || status === "blocked" || status === "rate_limited";

const range = (rand, min, max) => min + rand() * (max - min);
const int = (rand, min, max) => min + Math.floor(rand() * (max - min + 1));
export const tileCenter = (col, row) => ({ x: (col + 0.5) * TILE, y: (row + 0.5) * TILE_H });

function dirBetween(fc, fr, tc, tr) {
  if (tc > fc) return "r";
  if (tc < fc) return "l";
  return tr > fr ? "d" : "u";
}

function createActor(name, seat, rand) {
  const c = tileCenter(seat.col, seat.row);
  return {
    name, state: "type", dir: seat.dir, x: c.x, y: c.y, col: seat.col, row: seat.row,
    path: [], moveProgress: 0, frame: 0, frameTimer: 0,
    wanderTimer: 0, wanderCount: 0, wanderLimit: int(rand, WANDER_MOVES_BEFORE_REST_MIN, WANDER_MOVES_BEFORE_REST_MAX),
    seatTimer: range(rand, 1, 4), active: false, seat, rand,
  };
}

function goTo(a, path, countWander) {
  a.path = path; a.moveProgress = 0; a.state = "walk"; a.frame = 0; a.frameTimer = 0;
  if (countWander) a.wanderCount++;
}

function pathToSeat(a, blocked) {
  return findPath(a.col, a.row, a.seat.col, a.seat.row, blocked, a.seat);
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
  }
}

/** One frame of the port of PA's updateCharacter. */
export function updateActor(a, dt, tiles, blocked = BLOCKED) {
  a.frameTimer += dt;
  if (a.faceTimer > 0) a.faceTimer -= dt;
  if (a.errand) return updateErrand(a, dt, blocked);
  if (a.done) return updateDone(a, dt, blocked);
  // Got up from a lounge chair that is not this agent's own seat: stand first, then head to the desk.
  if (a.state === "type" && !(a.col === a.seat.col && a.row === a.seat.row)) { a.state = "idle"; a.frame = 0; a.wanderTimer = 0; }
  if (a.state === "type") {
    if (a.frameTimer >= TYPE_FRAME_DURATION_SEC) { a.frameTimer -= TYPE_FRAME_DURATION_SEC; a.frame = (a.frame + 1) % 2; }
    if (!a.active) {
      if (a.seatTimer > 0) { a.seatTimer -= dt; return; }
      a.seatTimer = 0; a.state = "idle"; a.frame = 0; a.frameTimer = 0;
      a.wanderTimer = range(a.rand, WANDER_PAUSE_MIN_SEC, WANDER_PAUSE_MAX_SEC);
      a.wanderCount = 0;
      a.wanderLimit = int(a.rand, WANDER_MOVES_BEFORE_REST_MIN, WANDER_MOVES_BEFORE_REST_MAX);
    }
    return;
  }
  if (a.state === "idle") {
    a.frame = 0;
    if (a.active) {
      const path = pathToSeat(a, blocked);
      if (path.length > 0) goTo(a, path, false);
      else { a.state = "type"; a.dir = a.seat.dir; a.frame = 0; a.frameTimer = 0; }
      return;
    }
    a.wanderTimer -= dt;
    if (a.wanderTimer <= 0) {
      if (a.wanderCount >= a.wanderLimit) {
        const path = pathToSeat(a, blocked);
        if (path.length > 0) { goTo(a, path, false); return; }
      }
      if (tiles.length > 0) {
        const t = tiles[Math.floor(a.rand() * tiles.length)];
        const path = findPath(a.col, a.row, t.col, t.row, blocked, a.seat);
        if (path.length > 0) goTo(a, path, true);
      }
      a.wanderTimer = range(a.rand, WANDER_PAUSE_MIN_SEC, WANDER_PAUSE_MAX_SEC);
    }
    return;
  }
  // walk
  if (a.frameTimer >= WALK_FRAME_DURATION_SEC) { a.frameTimer -= WALK_FRAME_DURATION_SEC; a.frame = (a.frame + 1) % 4; }
  if (a.path.length === 0) {
    const c = tileCenter(a.col, a.row);
    a.x = c.x; a.y = c.y;
    const atSeat = a.col === a.seat.col && a.row === a.seat.row;
    if (atSeat) {
      a.state = "type"; a.dir = a.seat.dir;
      if (!a.active) {
        a.seatTimer = range(a.rand, SEAT_REST_MIN_SEC, SEAT_REST_MAX_SEC);
        a.wanderCount = 0;
        a.wanderLimit = int(a.rand, WANDER_MOVES_BEFORE_REST_MIN, WANDER_MOVES_BEFORE_REST_MAX);
      }
    } else {
      a.state = "idle";
      a.wanderTimer = range(a.rand, WANDER_PAUSE_MIN_SEC, WANDER_PAUSE_MAX_SEC);
    }
    a.frame = 0; a.frameTimer = 0;
    return;
  }
  stepAlongPath(a, dt);
  if (a.active) {
    // Became active mid-wander: head for the chair instead.
    const last = a.path[a.path.length - 1];
    if (!last || last.col !== a.seat.col || last.row !== a.seat.row) {
      const np = pathToSeat(a, blocked);
      if (np.length > 0) { a.path = np; a.moveProgress = 0; }
    }
  }
}

// Where finished agents wait: the chairs around the war-table, facing it.
export const LOUNGE = [
  { col: 9, row: 6, dir: "u" }, { col: 10, row: 3, dir: "d" },
  { col: 7, row: 4, dir: "r" }, { col: 12, row: 4, dir: "l" },
  { col: 10, row: 6, dir: "u" }, { col: 9, row: 3, dir: "d" },
];
/** Where the coordinator stands to address everybody (@all): below the war-table, facing it. */
export const TABLE_SPOT = { col: 9, row: 7, dir: "u" };

function walkFrame(a) {
  if (a.frameTimer >= WALK_FRAME_DURATION_SEC) { a.frameTimer -= WALK_FRAME_DURATION_SEC; a.frame = (a.frame + 1) % 4; }
}

function arrive(a) {
  const c = tileCenter(a.col, a.row);
  a.x = c.x; a.y = c.y; a.state = "idle"; a.frame = 0; a.frameTimer = 0;
}

/** A finished agent leaves the desk and waits at its lounge spot. */
function updateDone(a, dt, blocked) {
  const L = a.lounge || LOUNGE[0];
  if (a.state === "walk") {
    walkFrame(a);
    if (a.path.length === 0) { arrive(a); a.state = "type"; a.dir = L.dir || "d"; return; }
    stepAlongPath(a, dt);
    return;
  }
  a.frame = 0;
  if (a.col === L.col && a.row === L.row) { a.state = "type"; a.dir = L.dir || "d"; return; }
  const path = findPath(a.col, a.row, L.col, L.row, blocked, L);
  if (path.length > 0) goTo(a, path, false);
}

/** Walk to a spot, say something for a moment, walk back to the chair. */
function updateErrand(a, dt, blocked) {
  const e = a.errand;
  if (e.phase === "go") {
    if (a.state === "walk") {
      walkFrame(a);
      if (a.path.length === 0) { arrive(a); a.dir = e.spot.dir; e.phase = "talk"; e.timer = ERRAND_TALK_SEC; return; }
      stepAlongPath(a, dt);
      return;
    }
    const path = findPath(a.col, a.row, e.spot.col, e.spot.row, blocked, a.seat);
    if (path.length > 0) goTo(a, path, false);
    else { arrive(a); a.dir = e.spot.dir; e.phase = "talk"; e.timer = ERRAND_TALK_SEC; }
    return;
  }
  if (e.phase === "talk") {
    a.state = "idle"; a.frame = 0;
    e.timer -= dt;
    if (e.timer <= 0) e.phase = "back";
    return;
  }
  // back
  if (a.state === "walk") {
    walkFrame(a);
    if (a.path.length === 0) { arrive(a); finishErrand(a); return; }
    stepAlongPath(a, dt);
    return;
  }
  const path = pathToSeat(a, blocked);
  if (path.length > 0) goTo(a, path, false);
  else finishErrand(a);
}

function finishErrand(a) {
  a.errand = null; a.state = "type"; a.dir = a.seat.dir; a.frame = 0; a.frameTimer = 0;
  a.seatTimer = range(a.rand, 1, 3);
}

export const ERRAND_TALK_SEC = 2.6;

/** The free tile next to a seat from which to talk to whoever sits there: nearest first, in front of them preferred. */
export function talkSpot(seat, blocked = BLOCKED) {
  let best = null;
  for (let r = seat.row - 3; r <= seat.row + 3; r++) {
    for (let c = seat.col - 3; c <= seat.col + 3; c++) {
      if (!isWalkable(c, r, blocked)) continue;
      const d = Math.abs(c - seat.col) + Math.abs(r - seat.row);
      if (d === 0) continue;
      const score = d * 10 + (r < seat.row ? 4 : 0) + Math.abs(c - seat.col);
      if (!best || score < best.score) best = { col: c, row: r, score };
    }
  }
  if (!best) return null;
  return { col: best.col, row: best.row, dir: dirBetween(best.col, best.row, seat.col, seat.row) };
}

/**
 * `from` posted to `to` ("all" for a broadcast): the sender walks over to say it, the listener turns to look.
 * Returns true when an errand started (the sender is free, at a desk or idle, and the target is in the office).
 */
export function startErrand(actors, from, to) {
  const a = actors.get(from);
  if (!a || a.errand || a.done) return false;
  let spot;
  let label;
  let listener = null;
  if (to === "all") {
    spot = TABLE_SPOT; label = "@all";
  } else {
    listener = actors.get(to);
    if (!listener || listener === a) return false;
    spot = talkSpot(listener.seat);
    label = `@${to}`;
    if (!spot) return false;
  }
  a.errand = { phase: "go", to, label, spot, timer: 0 };
  if (listener && !listener.errand) {
    // The listener looks toward the visitor while they are talking.
    listener.faceTarget = { dir: dirBetween(listener.col, listener.row, spot.col, spot.row), until: 0 };
  }
  return true;
}

/** Turn an agent toward the viewer (a click): it faces the camera for a moment unless it is walking. */
export function lookAtViewer(actors, name, seconds = 1.6) {
  const a = actors.get(name);
  if (!a) return false;
  a.faceDir = "d"; a.faceTimer = seconds;
  return true;
}

const sig = (a) => `${a.state}|${a.dir}|${a.frame}|${a.x.toFixed(2)}|${a.y.toFixed(2)}|${a.active}|${a.errand?.phase ?? ''}|${a.faceTimer > 0 ? 1 : 0}|${a.done ? 1 : 0}`;

/** The lounge spot for the nth finished agent (stable by name among those already waiting there). */
function loungeIndex(actors, name) {
  const taken = new Set();
  for (const [k, x] of actors) {
    if (k === name) continue;
    if (x.done && x.lounge) taken.add(LOUNGE.indexOf(x.lounge));
    else if (x.seat) { const i = LOUNGE.findIndex((l) => l.col === x.seat.col && l.row === x.seat.row); if (i >= 0) taken.add(i); }
  }
  for (let i = 0; i < LOUNGE.length; i++) if (!taken.has(i)) return i;
  return hash(name) % LOUNGE.length;
}

/**
 * actors: Map name -> actor. nodes: [{ name, status, bay: { slot } }].
 * Returns true when anything an observer can see changed (position, pose or frame).
 */
export function stepActors(actors, nodes, dt) {
  const tiles = walkableTiles();
  let changed = false;
  const seen = new Set();
  for (const n of nodes) {
    const seat = n.bay && SEATS[n.bay.slot];
    if (!seat) continue;
    seen.add(n.name);
    let a = actors.get(n.name);
    if (!a) { a = createActor(n.name, seat, makeRng(hash(n.name))); actors.set(n.name, a); changed = true; }
    const before = sig(a);
    a.active = atDesk(n.status);
    const wasDone = a.done;
    a.done = n.status === "done" && !a.errand;
    if (a.done && !wasDone) a.lounge = LOUNGE[loungeIndex(actors, n.name)];
    updateActor(a, dt, tiles);
    if (sig(a) !== before) changed = true;
  }
  for (const k of [...actors.keys()]) if (!seen.has(k)) { actors.delete(k); changed = true; }
  return changed;
}

/** Which sheet frame and direction to draw: PA's walk [0,1,2,1], type [3,4], seated 7, standing 1. */
export function poseOf(a) {
  if (a.state === "walk") return { dir: a.dir, frame: WALK_FRAMES[a.frame % 4] };
  // Not walking: a click turns the agent to the viewer; a visitor makes the listener look at them.
  const face = a.faceTimer > 0 ? a.faceDir : (a.errand ? null : (a.faceTarget && a.faceTarget.dir) || null);
  if (face && a.state === "idle") return { dir: face, frame: STAND_FRAME };
  if (face && a.state === "type" && a.faceTimer > 0) return { dir: face, frame: SEATED_FRAME };
  if (a.state === "type") return { dir: a.dir, frame: a.active ? TYPE_FRAMES[a.frame % 2] : SEATED_FRAME };
  return { dir: a.dir, frame: STAND_FRAME };
}

/** App-relative image path of a sliced frame (see scripts/slice-sprites.mjs). */
export const spritePath = (char, dir, frame) => `mods/swarm/assets/sprites/c${char}-${dir}-${frame}.png`;
