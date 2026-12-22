// Guild house: which room each agent belongs in, which rooms are built (in build order, never removed), how they stand
// in rows (the approved GuildHouse board), and the hallways and the passage that join them.
// Pure (no GPUI/Herdr imports) so it is unit-tested in Node. Units are art pixels (16 per tile) unless named *Pt.
import { HALL } from "./hall-data.js";
import { MAP_KEEP, VISITOR_SLOTS, orchestratorSlot } from "./side-view.js";

/** Every room by name: the house's own, and the orchestrator's, which stands in the Keep's place when there are side quests. */
const dataOf = (room) => (room === "orchestrator" ? MAP_KEEP : HALL[room]);

export const TILE = 16;
/** Card header strip (room name, who, "needs you"), in points at every scale so its text stays readable. */
export const HEAD_PT = 20;
/** The house (GuildHouse board), art px: walls and pillars, the passage down the left side, the hallway under each row, roof, base. */
export const WALL = 8;
export const PASSAGE = 32;
export const HALLWAY = 24;
export const ROOF = 8;
export const BASE = 6;
const ROOM_H = 160;
/** Where feet walk: this far down in a hallway, and in the middle of the passage. */
const WALK_Y = 16;
const WALK_X = WALL + PASSAGE / 2;
/** The first row needs no passage beside it, so it starts after the wall and its pillar; later rows start after the passage. */
const rowStart = (row) => (row ? WALL + PASSAGE + WALL : 2 * WALL);
export const MIN_SCALE = 0.55;
export const MAX_SCALE = 2;
/** Forge room themes (ForgeCharacters): the n-th smith gets room n, cycling after six. */
export const SMITH_ROOMS = 6;

/**
 * Card ids: the shared rooms are "keep", "council" and "hearth"; a room of one agent is "<room>:<agent>", e.g.
 * "smith-3:be-api", "study-reader:reader-1", "lab:verifier-1", "cottage:fe-dev". The room part names its HALL data.
 */
export const roomOf = (card) => String(card).split(":")[0];
export const ownerOf = (card) => (String(card).includes(":") ? String(card).slice(String(card).indexOf(":") + 1) : null);
export const roomData = (card) => dataOf(roomOf(card));
/** What a card is for: keep, council, hearth, forge, archive, watch or pods. */
export function kindOf(card) {
  const room = roomOf(card);
  if (room.startsWith("smith-")) return "forge";
  if (room.startsWith("study-")) return "archive";
  if (room === "lab") return "watch";
  if (room === "cottage") return "pods";
  if (room === "orchestrator") return "keep";
  return room;
}
const key = (c, r) => `${c},${r}`;

const blockedCache = new Map();
/** Blocked tiles of a card's room (walls, furniture, chairs). */
export function blockedOf(card) {
  const room = roomOf(card);
  let s = blockedCache.get(room);
  if (!s) {
    s = new Set((dataOf(room)?.blocked ?? []).map(([c, r]) => key(c, r)));
    blockedCache.set(room, s);
  }
  return s;
}

export function isWalkable(card, col, row) {
  const d = roomData(card);
  if (!d || col < 0 || row < 0 || col >= d.cols || row >= d.rows) return false;
  return !blockedOf(card).has(key(col, row));
}

/** A named slot of a card in tile coordinates (with its draw nudge in art px), or null. */
export function slotOf(card, name) {
  const s = roomData(card)?.slots?.[name];
  return s ? { col: s[0], row: s[1], dir: s[2], kind: s[3], nx: s[4] || 0, ny: s[5] || 0 } : null;
}

/** Where tile (col, row) of a card's room has its centre, in the card's art px (the room grid starts at ox, oy). */
export function tileXY(card, col, row) {
  const d = roomData(card);
  return { x: (d?.ox || 0) + col * TILE + TILE / 2, y: (d?.oy || 0) + row * TILE + TILE / 2 };
}

/** Slot names of a room that start with `prefix-`, in number order (lounge-1, lounge-2, ...). */
function numbered(room, prefix) {
  return Object.keys(dataOf(room)?.slots ?? {})
    .filter((k) => k.startsWith(`${prefix}-`) && /^\d+$/.test(k.slice(prefix.length + 1)))
    .sort((a, b) => Number(a.slice(prefix.length + 1)) - Number(b.slice(prefix.length + 1)));
}

/**
 * BFS on a card's 4-connected grid. Returns the path without the start and with the end, or [] when already
 * there or unreachable. `own` is a tile allowed although blocked (the walker's chair, PA withOwnSeatUnblocked).
 */
export function findPath(card, sc, sr, ec, er, own = null) {
  if (sc === ec && sr === er) return [];
  const ownKey = own ? key(own.col, own.row) : null;
  const ok = (c, r) => key(c, r) === ownKey || isWalkable(card, c, r);
  if (!ok(ec, er)) return [];
  const startKey = key(sc, sr), endKey = key(ec, er);
  const parent = new Map([[startKey, null]]);
  const queue = [[sc, sr]];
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
    for (const [dc, dr] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const nc = c + dc, nr = r + dr, nk = key(nc, nr);
      if (parent.has(nk) || !ok(nc, nr)) continue;
      parent.set(nk, key(c, r));
      queue.push([nc, nr]);
    }
  }
  return [];
}

/** Which kind of room an agent works in, from its role, workspace and, without a role, its name (word starts, so "latest" is no test). A verifier wins over a reviewer. */
export function homeRoom(n) {
  if (n.isCoordinator || n.desk) return "keep";
  // Role and workspace decide; the name is read only when no role is set (a writer named "tests" is still a writer).
  const text = n.role ? n.role : n.name || "";
  if (/\b(verif|warden|qa\b|test)/i.test(text)) return "watch";
  if (n.workspace === "reviewer" || /\b(review|research|sage|scout|explor|audit|analy)/i.test(text)) return "archive";
  return "forge";
}
/** A reviewer's study has red-marked proofs (ArchiveRooms); every other read-only agent gets the reader study. */
const studyOf = (n) => (/\b(review|audit)/i.test(`${n.role || ""} ${n.name || ""}`) ? "study-reviewer" : "study-reader");

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** The Guildmaster (coordinator) always wears c2; workers never do, so nobody looks like the Guildmaster. */
const WORKER_CHARS = [0, 1, 3, 4, 5];
export const charOf = (name) => (name === "coordinator" ? 2 : WORKER_CHARS[hash(String(name)) % WORKER_CHARS.length]);

/** Hall state that survives snapshots: build order and sticky seats. Reset it when the swarm changes. */
export function newHallMemo(swarmId = null) {
  return { swarmId, built: [], seats: new Map() };
}

/** What is kept between reloads: the rooms built so far (in build order) and who sat where. */
export function memoToJson(memo) {
  return { v: 1, built: memo.built.slice(), seats: [...memo.seats].map(([name, seat]) => [name, seat]) };
}

/** A card id this build can draw (an old hall.json may hold "summons", "forge1", "archive" and the like). */
const SHARED = ["keep", "orchestrator", "council", "hearth"];
const known = (c) => typeof c === "string" && (SHARED.includes(c) || (Object.hasOwn(HALL, roomOf(c)) && !SHARED.includes(roomOf(c)) && Boolean(ownerOf(c))));

/**
 * Puts a saved hall back under a fresh memo: saved rooms first (only ones that exist), then any built since. An agent
 * has one room of each kind: the first one stays (reloads used to give a smith a second Forge). Entries of a damaged
 * file are skipped; false when it holds no hall at all.
 */
export function mergeMemo(memo, data) {
  if (!data || data.v !== 1 || !Array.isArray(data.built)) return false;
  const rooms = new Map();
  for (const c of [...data.built.filter(known), ...memo.built]) {
    const k = `${kindOf(c)}:${ownerOf(c) ?? ""}`;
    if (!rooms.has(k)) rooms.set(k, c);
  }
  memo.built = [...rooms.values()];
  for (const entry of Array.isArray(data.seats) ? data.seats : []) {
    const [name, seat] = Array.isArray(entry) ? entry : [];
    if (typeof name !== "string" || typeof seat?.slot !== "string" || !memo.built.includes(seat.card) || memo.seats.has(name)) continue;
    memo.seats.set(name, { card: seat.card, slot: seat.slot });
  }
  return true;
}

/** Mode an agent shows on a slot: typing when working at a seat, seated otherwise, asleep in a bed, standing elsewhere. */
function modeFor(status, kind) {
  if (kind === "bed") return "sleep";
  if (kind !== "seat") return "stand";
  return status === "working" ? "type" : "sit";
}

/**
 * Places every node (view-state allNodes) on a slot of a card. Status first (done to the Hearth, out of quota to
 * its own cottage), then role (see homeRoom): the coordinator at the Keep's desk, a smith in its own Forge room, a
 * reader or reviewer in its own Archive study, a verifier in its own Warden lab. Seats in the shared rooms are sticky.
 * Appends newly used cards to memo.built (Keep and Hearth first, never removed).
 * Returns { placements: Map name -> { card, slot, col, row, dir, mode, ring, char, nx, ny }, overflow: [names],
 *   freeDesk: null (every smith has its own room), needs: Set of cards with an agent waiting on the person,
 *   planReady: the Council holds a plan waiting for approval }. opts.stage (plan.json) places the coordinator and
 *   researchers by stage; opts.awaitingApproval rings the Council. Optional: opts.smallJob (true: no Council, the plan
 *   waits in the Keep) and opts.stuck (names that can't go on but don't wait for the person, stuck or crashed: they keep
 *   their own room, without a ring).
 * Side quests (side-view.js houses): opts.keep "orchestrator" puts the orchestrator's room where the Keep stands (same
 *   size, so nothing else moves) and opts.reporting sends the orchestrator to its map; a node `visiting` stands there
 *   before it, a node `resting` sits at the Hearth, a node `desk` sits at its own house's Keep. opts.side: a side quest's
 *   house, which has no Council and no Hearth.
 */
export function assignRooms(nodes, memo, opts = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const placements = new Map();
  const taken = new Set();
  const overflow = [];
  const needs = new Set();
  const stage = opts.stage || "forge";
  const planReady = Boolean(opts.awaitingApproval);
  const smallJob = Boolean(opts.smallJob);
  const stuck = new Set(opts.stuck || []);
  const side = Boolean(opts.side), keep = opts.keep === "orchestrator" ? "orchestrator" : "keep";
  const waitsForPerson = (n) => n.status === "blocked" && !stuck.has(n.name);

  // Who goes where, before seats: group name -> nodes.
  const groups = { visit: [], keep: [], archive: [], watch: [], forge: [], pods: [], hearth: [], council: [] };
  const fallback = new Map();
  for (const n of list) {
    const home = homeRoom(n), isStuck = stuck.has(n.name) && !n.isCoordinator, done = !side && !isStuck && (n.status === "done" || Boolean(n.resting));
    // The Council plans in the open: the coordinator and every read-only agent gather at its table until the plan is
    // approved, also those that have posted "done" (a report or a sign-off). One whose chat is closed does not.
    const meets = !side && stage === "council" && !smallJob && !n.gone && !n.resting && !isStuck && (n.isCoordinator || home === "archive" || n.workspace === "reviewer");
    fallback.set(n.name, done ? "hearth" : home);
    if (n.visiting) groups.visit.push(n);
    else if (n.status === "rate_limited" && !n.isCoordinator) groups.pods.push(n);
    else if (meets || (n.meeting && !side)) groups.council.push(n); // meeting: side coordinators plan together
    else if (done) groups.hearth.push(n);
    else if (waitsForPerson(n) && !n.isCoordinator && !smallJob && !side) groups.council.push(n);
    else groups[home].push(n);
  }

  // Shared rooms: candidate slots in the order they fill.
  const seatsIn = (card, prefix) => numbered(roomOf(card), prefix).map((slot) => ({ card, slot, ...slotOf(card, slot) }));
  const candidates = {
    keep: [...seatsIn(keep, "keep"), ...seatsIn(keep, "stand")],
    visit: keep === "orchestrator" ? VISITOR_SLOTS.map((slot) => ({ card: keep, slot, ...slotOf(keep, slot) })) : [],
    // The first people at the table sit apart (the board), so their names have room.
    council: [...[1, 3, 4, 6, 2, 5].map((i) => seatsIn("council", "council")[i - 1]), ...seatsIn("council", "stand")],
    hearth: seatsIn("hearth", "lounge"),
  };

  const place = (n, c) => {
    // Blocked on the person, or the coordinator with the plan waiting for approval (at the Council table; in a small job, in the Keep).
    const waits = waitsForPerson(n) || (planReady && n.isCoordinator && (smallJob || c.card === "council"));
    taken.add(`${c.card}:${c.slot}`);
    memo.seats.set(n.name, { card: c.card, slot: c.slot });
    placements.set(n.name, {
      card: c.card, slot: c.slot, col: c.col, row: c.row, dir: c.dir, nx: c.nx, ny: c.ny,
      mode: modeFor(n.status, c.kind), ring: waits, char: charOf(n.name),
    });
    if (waits) needs.add(c.card);
  };
  const fill = (group, members, onFull) => {
    const cands = candidates[group];
    const rest = [];
    // Sticky pass: keep last snapshot's slot when it is still a slot of this group and free.
    for (const n of members) {
      const prev = memo.seats.get(n.name);
      const c = prev && cands.find((x) => x.card === prev.card && x.slot === prev.slot && !taken.has(`${x.card}:${x.slot}`));
      if (c) place(n, c); else rest.push(n);
    }
    for (const n of rest) {
      const c = cands.find((x) => !taken.has(`${x.card}:${x.slot}`));
      if (c) place(n, c); else onFull(n);
    }
  };
  // A room of one's own: the card this agent already has for this kind, else a new one (a smith takes the next theme).
  const own = (n, kind) => {
    const mine = (c) => ownerOf(c) === n.name && kindOf(c) === kind;
    let card = memo.built.find(mine) || [...placements.values()].map((p) => p.card).find(mine);
    if (!card) {
      let room = kind === "archive" ? studyOf(n) : kind === "watch" ? "lab" : "cottage";
      if (kind === "forge") {
        const forge = [...new Set([...memo.built, ...[...placements.values()].map((p) => p.card)])].filter((c) => kindOf(c) === "forge");
        const used = new Set(forge.map(roomOf));
        const free = Array.from({ length: SMITH_ROOMS }, (_, i) => `smith-${i + 1}`).find((r) => !used.has(r));
        room = free ?? `smith-${(forge.length % SMITH_ROOMS) + 1}`;
      }
      card = `${room}:${n.name}`;
    }
    const slot = Object.keys(roomData(card).slots).find((s) => ["seat", "bed"].includes(roomData(card).slots[s][3]));
    place(n, { card, slot, ...slotOf(card, slot) });
  };

  const lost = (n) => overflow.push(n.name);
  // The Council has a dozen places. When they run out: the coordinator first, then who waits for the person, then the rest;
  // whoever has no place keeps their own room.
  const rank = (n) => (n.isCoordinator ? 0 : waitsForPerson(n) ? 1 : 2);
  const table = groups.council.sort((a, b) => rank(a) - rank(b));
  for (const n of table.splice(candidates.council.length)) groups[fallback.get(n.name)].push(n);
  fill("council", table, lost);
  fill("visit", groups.visit, lost);
  fill("keep", groups.keep, lost);
  fill("hearth", groups.hearth, lost);
  for (const n of groups.pods) own(n, "pods");
  for (const n of groups.archive) own(n, "archive");
  for (const n of groups.watch) own(n, "watch");
  for (const n of groups.forge) own(n, "forge");

  // The coordinator reports: the orchestrator stands at the map. Its seat in the memo stays the desk.
  const boss = opts.reporting && keep === "orchestrator" && list.find((n) => n.isCoordinator);
  if (boss && placements.get(boss.name)?.card === keep) {
    const slot = orchestratorSlot(true), { col, row, dir, nx, ny, kind } = slotOf(keep, slot);
    placements.set(boss.name, { ...placements.get(boss.name), slot, col, row, dir, nx, ny, mode: modeFor(boss.status, kind) });
  }

  // Build order: Keep and Hearth first (a saved hall without a Hearth gets it last, so no room moves), then rooms as they
  // are first used, never removed. The orchestrator's room and the Keep take each other's place.
  memo.built = memo.built.map((c) => (kindOf(c) === "keep" ? keep : c)).filter((c, i, all) => all.indexOf(c) === i);
  for (const c of [keep, ...(side ? [] : ["hearth"]), ...[...placements.values()].map((p) => p.card)]) if (!memo.built.includes(c)) memo.built.push(c);
  for (const name of [...memo.seats.keys()]) if (!placements.has(name)) memo.seats.delete(name);
  return { placements, overflow, freeDesk: null, needs, planReady: planReady && needs.has(smallJob ? keep : "council"), built: memo.built };
}

/**
 * The house in a panelW x maxH space. Rooms are placed one by one in build order: each goes into the first row with space
 * at its right end, else onto a new row; when the house gets too tall or too narrow, the scale drops (MAX_SCALE down to
 * MIN_SCALE, in 0.01 steps) and the rows get longer. So a room added later never changes the row or x of another. At
 * MIN_SCALE the house scrolls (`scroll: true`); smaller only when a room is wider than the panel. maxH may be Infinity
 * (height not known yet).
 * Returns, in art px: { scale, head, width, height, scroll, gateX, gateY (where newcomers walk in: the right end of the
 * first hallway), cards: { id: { x, y, w, h, head, row } } (h with the header) } and, for drawing the house, rects
 * { x, y, w, h }: rows: [{ x, beam, hallway, unused (after the last pillar, or null) }], passage (first to last hallway,
 * null with one row), pillars (with row), walls [left, right, base], roof, gate.
 */
export function layoutHall(built, panelW, maxH) {
  const W = Math.max(120, panelW || 0);
  const places = {}, ends = []; // ends: where the next room of each row starts
  const heightAt = (rows, pct) => ROOF + rows * ((HEAD_PT * 100) / pct + ROOM_H + HALLWAY) + BASE;
  const fits = (rows, pct) => (heightAt(rows, pct) * pct) / 100 <= maxH;
  const rowFor = (w, pct) => {
    const right = (W * 100) / pct - WALL, row = ends.findIndex((x) => x + w <= right);
    return row >= 0 ? row : rowStart(ends.length) + w <= right ? ends.length : -1;
  };
  let pct = Math.round(MAX_SCALE * 100);
  const min = Math.round(MIN_SCALE * 100);
  for (const id of built) {
    const { w } = roomData(id);
    let p = pct, row = rowFor(w, p);
    while (p > min && (row < 0 || !fits(Math.max(ends.length, row + 1), p))) row = rowFor(w, --p);
    while (row < 0 && p > 1) row = rowFor(w, --p);
    if (row < 0) row = ends.length; // no scale fits it (a broken width): a row of its own, never an endless search
    pct = p;
    if (row === ends.length) ends.push(rowStart(row));
    places[id] = { x: ends[row], w, row };
    ends[row] += w + WALL;
  }
  const scale = pct / 100, head = HEAD_PT / scale, width = W / scale, height = heightAt(ends.length, pct), right = width - WALL;
  const rowY = (row) => ROOF + row * (head + ROOM_H + HALLWAY), hallY = (row) => rowY(row) + (head + ROOM_H);
  const cards = {}, pillars = [];
  for (const [id, { x, w, row }] of Object.entries(places)) {
    cards[id] = { x, y: rowY(row), w, h: head + ROOM_H, head, row };
    for (const px of x === rowStart(row) ? [x - WALL, x + w] : [x + w]) pillars.push({ x: px, y: rowY(row) + head, w: WALL, h: ROOM_H, row });
  }
  const rows = ends.map((end, row) => ({
    x: rowStart(row),
    beam: { x: rowStart(row) - WALL, y: rowY(row), w: width - rowStart(row) + WALL, h: head },
    hallway: { x: WALL, y: hallY(row), w: right - WALL, h: HALLWAY },
    unused: right > end ? { x: end, y: rowY(row) + head, w: right - end, h: ROOM_H } : null,
  }));
  return {
    scale, head, cards, width, height, scroll: (height * pct) / 100 > maxH, gateX: right, gateY: hallY(0) + WALK_Y,
    rows, pillars,
    passage: rows.length > 1 ? { x: WALL, y: hallY(0), w: PASSAGE, h: hallY(rows.length - 1) + HALLWAY - hallY(0) } : null,
    walls: [{ x: 0, y: ROOF, w: WALL, h: height - ROOF }, { x: right, y: ROOF, w: WALL, h: height - ROOF }, { x: 0, y: height - BASE, w: width, h: BASE }],
    roof: { x: 0, y: 0, w: width, h: ROOF },
    gate: { x: right, y: hallY(0) + 2, w: WALL, h: HALLWAY - 4 },
  };
}

/** The strip above the cards (Plan, + Spawn, +N more), in points. It never scrolls, so the plan popover stays anchored. */
export const BAR_PT = 22;
/** The stage slot is capped at 42% of the panel height (never under 260 pt), 70% while the chat is folded away. */
export const stageMaxH = (panelH, share = 0.42) => (panelH ? Math.max(260, Math.round(panelH * share)) : Infinity);

/**
 * The house in the stage slot of a panelW x panelH panel. `viewH` is the visible height of the house (in points); when
 * the house is taller (layout.scroll) it scrolls inside it. Slot height is BAR_PT + viewH. Rooms are always placed for
 * the unfolded chat, so folding it (`folded`) moves nothing and only shows more.
 */
export function fitStage(built, panelW, panelH, { folded = false } = {}) {
  const maxH = stageMaxH(panelH, folded ? 0.7 : 0.42);
  const layout = layoutHall(built, panelW, stageMaxH(panelH) - BAR_PT);
  const hallH = Math.ceil(layout.height * layout.scale), viewH = Math.min(hallH, maxH - BAR_PT);
  return { maxH, layout: { ...layout, scroll: hallH > viewH }, hallH, viewH };
}

/** A tile of a card in hall art px (its centre). */
export function hallXY(layout, card, col, row) {
  const L = layout.cards[card];
  const t = tileXY(card, col, row);
  return [L.x + t.x, L.y + L.head + t.y];
}

/** Where an agent stands in a card's door tile, in hall art px. */
export function doorPoint(layout, card) {
  const d = roomData(card).slots.door;
  return hallXY(layout, card, d[0], d[1]);
}

/** Where a room's door meets the hallway below it, in hall art px. */
function hallwayDoor(layout, card) {
  const L = layout.cards[card];
  return [L.x + roomData(card).doorX, L.y + L.h + WALK_Y];
}

const routes = new WeakMap();
/**
 * The walk between two doors as a polyline in hall art px. There is only one way: from the door tile out to the hallway,
 * along it, down or up the passage when the other room is in another row, and in by the other door to its door tile.
 * `from` null enters at the front door (gateX, gateY). Null when `to` (or `from`) is not built. Cached per layout, so a
 * walker can ask every frame.
 */
export function routeBetween(layout, from, to) {
  if (!layout?.cards?.[to] || (from && !layout.cards[from])) return null;
  let m = routes.get(layout);
  if (!m) { m = new Map(); routes.set(layout, m); }
  const k = `${from}|${to}`;
  if (m.has(k)) return m.get(k);
  const inside = (card) => { const door = doorPoint(layout, card), out = hallwayDoor(layout, card); return [door, [out[0], door[1]], out]; };
  const start = from ? inside(from) : [[layout.gateX, layout.gateY]], goal = inside(to).reverse();
  const passage = (from ? layout.cards[from].row : 0) === layout.cards[to].row ? [] : [[WALK_X, start.at(-1)[1]], [WALK_X, goal[0][1]]];
  const out = [...start, ...passage, ...goal].filter((p, i, pts) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  m.set(k, out);
  return out;
}

export function routeLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.abs(pts[i][0] - pts[i - 1][0]) + Math.abs(pts[i][1] - pts[i - 1][1]);
  return len;
}

/** Position `d` art px along a polyline, with the facing of the leg; `end` once past the last point. */
export function pointAlong(pts, d) {
  let rest = Math.max(0, d), dir = "d";
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i];
    const len = Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]);
    if (len === 0) continue;
    dir = Math.abs(q[0] - p[0]) > Math.abs(q[1] - p[1]) ? (q[0] > p[0] ? "r" : "l") : q[1] > p[1] ? "d" : "u";
    if (rest < len) return { x: p[0] + (q[0] - p[0]) * (rest / len), y: p[1] + (q[1] - p[1]) * (rest / len), dir, end: false };
    rest -= len;
  }
  const last = pts[pts.length - 1];
  return { x: last[0], y: last[1], dir, end: true };
}

/** How long the Keep's summon lasts (ForgeRooms: ring 0.7 s, sparks staggered 150 ms, messenger 1.3 s, card 400 ms). */
export const SUMMON_SEC = 2.5;
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/**
 * The Keep's summon `age` seconds after a worker spawned, for drawing; null once it is over (it plays once per spawn).
 * The monitor bar fills, a glow and a gold ring open around the chair, sparks rise (staggered 150 ms), a messenger
 * spark travels to the door toward the Forge (1.3 s), the name card fades in. Reduced motion: only the end state
 * (full bar and the card), without glow, ring, sparks or travel.
 */
export function summonAt(age, { reduced = false } = {}) {
  if (!(age >= 0 && age < SUMMON_SEC)) return null;
  if (reduced) return { bar: 1, card: 1, glow: null, ring: null, sparks: [], messenger: null };
  const ring = age < 0.7 ? easeOut(age / 0.7) : null;
  const m = (age - 0.4) / 1.3;
  return {
    bar: easeOut(clamp01(age / 0.7)),
    glow: clamp01(1 - age / 1.6),
    ring: ring === null ? null : { scale: 0.3 + 1.3 * ring, opacity: 1 - ring },
    sparks: [0, 1, 2, 3].map((i) => clamp01((age - 0.15 * i) / 0.9))
      .map((k, i) => ({ i, rise: easeOut(k), opacity: k > 0 && k < 1 ? 1 - k : 0 })).filter((x) => x.opacity > 0),
    messenger: m > 0 && m < 1 ? easeInOut(m) : null,
    card: easeOut(clamp01(age / 0.4)),
  };
}

/**
 * When a sleeper wakes, as "14:20", from its rate limit: a reset time field (resetAt, resetsAt or until; ISO or epoch
 * ms) or the time in the provider's message ("try again at Jan 16th, 2027 2:38 PM", "resets 14:20"). Null when unknown.
 */
export function wakesAt(rateLimit) {
  if (!rateLimit) return null;
  const pad = (v) => String(v).padStart(2, "0");
  const at = rateLimit.resetAt ?? rateLimit.resetsAt ?? rateLimit.until;
  if (at != null) {
    const d = new Date(typeof at === "number" ? at : String(at));
    if (!Number.isNaN(d.getTime())) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const m = /\b(\d{1,2}):(\d{2})\s*(AM|PM)?\b/i.exec(String(rateLimit.message || rateLimit.text || ""));
  if (!m) return null;
  let h = Number(m[1]);
  const ap = (m[3] || "").toUpperCase();
  if (ap === "PM" && h < 12) h += 12;
  if (ap === "AM" && h === 12) h = 0;
  return `${pad(h)}:${m[2]}`;
}
