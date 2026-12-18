// Studio agent motion: a port of the Pixel Agents character engine (MIT, github.com/pablodelucca/pixel-agents):
// office/layout/tileMap.ts (walkability + 4-connected BFS) and office/engine/characters.ts
// (idle / walk / type state machine, wander with a rest in the chair).
// Pure, so it is testable without a GUI. Distances are in tiles; the view scales them to stage units.

import { STAGE_W, STAGE_H } from "./view-state.js";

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

// Blocked tiles of swarm-studio-dusk.png (960x576, 48 px cells => 20x12): [col0, row0, col1, row1] inclusive.
const BLOCKED_RECTS = [
  [0, 0, 19, 1],   // back wall: windows and progress board
  [0, 2, 0, 11],   // left wall strip
  [19, 2, 19, 11], // right wall strip
  [1, 2, 3, 4],    // top-left desk
  [16, 2, 18, 4],  // top-right desk
  [1, 7, 3, 9],    // bottom-left desk
  [16, 7, 18, 9],  // bottom-right desk
  [4, 2, 4, 3],    // plant
  [5, 2, 5, 3],    // floor lamp
  [14, 2, 14, 3],  // floor lamp
  [15, 2, 15, 3],  // cactus
  [4, 4, 4, 4],    // bin
  [15, 4, 15, 4],  // bin
  [4, 9, 4, 9],    // basket
  [8, 4, 11, 5],   // war-table
];

/** Every chair. Blocked for everyone except the agent that owns it (PA: withOwnSeatUnblocked). */
const CHAIRS = [
  [2, 5], [17, 5], [2, 10], [17, 10], // desk stools, in front of each desk
  [9, 3], [10, 3], [9, 6], [10, 6],   // war-table, top and bottom
  [7, 4], [12, 4],                    // war-table, left and right
];

/** Seat per bay slot (a desk stool or table chair); everyone sits facing up, toward their screen. */
export const SEATS = {
  coordinator: { col: 2, row: 5, dir: "u" },
  "bay-1": { col: 17, row: 5, dir: "u" },
  "bay-2": { col: 2, row: 10, dir: "u" },
  "bay-3": { col: 17, row: 10, dir: "u" },
  verifier: { col: 9, row: 6, dir: "u" },
  "bay-4": { col: 10, row: 6, dir: "u" },
};

const key = (c, r) => `${c},${r}`;
export const BLOCKED = new Set();
for (const [c0, r0, c1, r1] of BLOCKED_RECTS) {
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) BLOCKED.add(key(c, r));
}
for (const [c, r] of CHAIRS) BLOCKED.add(key(c, r));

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

const sig = (a) => `${a.state}|${a.dir}|${a.frame}|${a.x.toFixed(2)}|${a.y.toFixed(2)}|${a.active}`;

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
    updateActor(a, dt, tiles);
    if (sig(a) !== before) changed = true;
  }
  for (const k of [...actors.keys()]) if (!seen.has(k)) { actors.delete(k); changed = true; }
  return changed;
}

/** Which sheet frame and direction to draw: PA's walk [0,1,2,1], type [3,4], seated 7, standing 1. */
export function poseOf(a) {
  if (a.state === "walk") return { dir: a.dir, frame: WALK_FRAMES[a.frame % 4] };
  if (a.state === "type") return { dir: a.dir, frame: a.active ? TYPE_FRAMES[a.frame % 2] : SEATED_FRAME };
  return { dir: a.dir, frame: STAND_FRAME };
}

/** App-relative image path of a sliced frame (see scripts/slice-sprites.mjs). */
export const spritePath = (char, dir, frame) => `mods/swarm/assets/sprites/c${char}-${dir}-${frame}.png`;
