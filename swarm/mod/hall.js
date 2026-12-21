// Guild hall bento: which room each agent belongs in, which room cards are built (in build order, never removed),
// how the cards pack into the panel (dense bento, the approved HallSim), and the streets in the gaps between them.
// Pure (no GPUI/Herdr imports) so it is unit-tested in Node. Units are art pixels (16 per tile) unless named *Pt.
import { HALL } from "./hall-data.js";

export const TILE = 16;
/** Card header strip (room name, who, "needs you"), in points at every scale so its text stays readable. */
export const HEAD_PT = 20;
/** Every card keeps one gap free on each side: the gaps join up into the streets. Art px. */
export const GAP = 16;
/** The street grid: 8 art px cells, blocked inside cards. */
export const CELL = 8;
/** A turn costs this many cells, so routes take the fewest turns among the shortest ways. */
export const TURN_COST = 2.5;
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
export const roomData = (card) => HALL[roomOf(card)];
/** What a card is for: keep, council, hearth, forge, archive, watch or pods. */
export function kindOf(card) {
  const room = roomOf(card);
  if (room.startsWith("smith-")) return "forge";
  if (room.startsWith("study-")) return "archive";
  if (room === "lab") return "watch";
  if (room === "cottage") return "pods";
  return room;
}
/** Card header: [title, who]. */
export function cardTitle(card) {
  const d = roomData(card);
  return [d?.title ?? roomOf(card), ownerOf(card) ?? ""];
}
const key = (c, r) => `${c},${r}`;

const blockedCache = new Map();
/** Blocked tiles of a card's room (walls, furniture, chairs). */
export function blockedOf(card) {
  const room = roomOf(card);
  let s = blockedCache.get(room);
  if (!s) {
    s = new Set((HALL[room]?.blocked ?? []).map(([c, r]) => key(c, r)));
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
  return Object.keys(HALL[room]?.slots ?? {})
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

/** Which kind of room an agent works in, from its role, name and workspace (word starts, so "latest" is no test). A verifier wins over a reviewer. */
export function homeRoom(n) {
  if (n.isCoordinator) return "keep";
  const text = `${n.role || ""} ${n.name || ""}`;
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
const known = (c) => typeof c === "string" && Boolean(HALL[roomOf(c)]) && (c.includes(":") ? Boolean(ownerOf(c)) : ["keep", "council", "hearth"].includes(c));

/** Puts a saved hall back under a fresh memo: saved rooms first (only ones that exist), then any built since. */
export function mergeMemo(memo, data) {
  if (!data || data.v !== 1 || !Array.isArray(data.built)) return false;
  const built = data.built.filter(known);
  for (const c of memo.built) if (!built.includes(c)) built.push(c);
  memo.built = built;
  for (const [name, seat] of Array.isArray(data.seats) ? data.seats : []) {
    if (typeof name === "string" && seat && known(seat.card) && !memo.seats.has(name)) memo.seats.set(name, { card: seat.card, slot: String(seat.slot) });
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
 * Appends newly used cards to memo.built (Keep first, never removed).
 * Returns { placements: Map name -> { card, slot, col, row, dir, mode, ring, char, nx, ny }, overflow: [names],
 *   freeDesk: null (every smith has its own room), needs: Set of cards with an agent waiting on the person,
 *   planReady: the Council holds a plan waiting for approval }. opts.stage (plan.json) places the coordinator and
 *   researchers by stage; opts.awaitingApproval rings the Council.
 */
export function assignRooms(nodes, memo, opts = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const placements = new Map();
  const taken = new Set();
  const overflow = [];
  const needs = new Set();
  const stage = opts.stage || "forge";
  const planReady = Boolean(opts.awaitingApproval);

  // Who goes where, before seats: group name -> nodes.
  const groups = { keep: [], archive: [], watch: [], forge: [], pods: [], hearth: [], council: [] };
  const fallback = new Map();
  for (const n of list) {
    let home = homeRoom(n);
    // The Council plans in the open: the coordinator and every researcher gather at its table until the plan is approved.
    if (stage === "council" && (n.isCoordinator || home === "archive")) { fallback.set(n.name, home); home = "council"; }
    if (n.status === "done") groups.hearth.push(n);
    else if (n.status === "rate_limited" && !n.isCoordinator) { groups.pods.push(n); fallback.set(n.name, home); }
    else if (n.status === "blocked" && !n.isCoordinator) { groups.council.push(n); fallback.set(n.name, home); }
    else groups[home].push(n);
  }

  // Shared rooms: candidate slots in the order they fill.
  const seatsIn = (card, prefix) => numbered(roomOf(card), prefix).map((slot) => ({ card, slot, ...slotOf(card, slot) }));
  const candidates = {
    keep: [...seatsIn("keep", "keep"), ...seatsIn("keep", "stand")],
    council: seatsIn("council", "council"),
    hearth: seatsIn("hearth", "lounge"),
  };

  const place = (n, c) => {
    // Blocked on the person, or the coordinator at the Council table with the plan waiting for approval.
    const waits = n.status === "blocked" || (planReady && n.isCoordinator && c.card === "council");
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
  fill("keep", groups.keep, lost);
  fill("hearth", groups.hearth, lost);
  // Blocked on the person's decision, or gathered to plan: the Council holds six; the rest keep their own room.
  const councilless = [];
  fill("council", groups.council, (n) => councilless.push(n));
  for (const n of councilless) groups[fallback.get(n.name) || "forge"].push(n);
  for (const n of groups.pods) own(n, "pods");
  for (const n of groups.archive) own(n, "archive");
  for (const n of groups.watch) own(n, "watch");
  for (const n of groups.forge) own(n, "forge");

  // Build order: Keep first, then rooms as they are first used, never removed.
  for (const c of ["keep", ...[...placements.values()].map((p) => p.card)]) if (!memo.built.includes(c)) memo.built.push(c);
  for (const name of [...memo.seats.keys()]) if (!placements.has(name)) memo.seats.delete(name);
  return { placements, overflow, freeDesk: null, needs, planReady: planReady && needs.has("council"), built: memo.built };
}

/** Card size in art px (header included, at `head` art px high). Every room is 160 art px tall. */
export function cardSize(card, head) {
  const d = roomData(card);
  return { w: d.w, h: head + d.h };
}

/**
 * Dense bento (HallSim packAt): a skyline packer in build order. Each card, padded by one GAP, goes to the lowest free
 * y, then the lowest x; every card keeps GAP free on each side, so the gaps form one street network. `worldW` is the
 * hall width in art px. Returns { cards: { id: { x, y, w, h } }, height } or null when a card is wider than the hall.
 */
export function packCards(items, worldW) {
  const area = worldW - GAP;
  let sky = [{ x: 0, w: area, y: 0 }];
  const cards = {};
  let bottom = 0;
  for (const it of items) {
    const iw = it.w + GAP, ih = it.h + GAP;
    if (iw > area + 0.01) return null;
    let best = null;
    for (const seg of sky) {
      const x = seg.x;
      if (x + iw > area + 0.01) continue;
      let y = 0;
      for (const o of sky) if (o.x < x + iw - 0.01 && o.x + o.w > x + 0.01) y = Math.max(y, o.y);
      if (!best || y < best.y - 0.01 || (Math.abs(y - best.y) < 0.01 && x < best.x)) best = { x, y };
    }
    if (!best) return null;
    const { x, y } = best, x1 = x + iw, next = [];
    for (const o of sky) {
      if (o.x + o.w <= x + 0.01 || o.x >= x1 - 0.01) { next.push(o); continue; }
      if (o.x < x) next.push({ x: o.x, w: x - o.x, y: o.y });
      if (o.x + o.w > x1) next.push({ x: x1, w: o.x + o.w - x1, y: o.y });
    }
    next.push({ x, w: iw, y: y + ih });
    next.sort((p, q) => p.x - q.x);
    sky = next;
    cards[it.id] = { x: GAP + x, y: GAP + y, w: it.w, h: it.h };
    bottom = Math.max(bottom, y + ih);
  }
  return { cards, height: GAP + bottom };
}

function packAt(built, scale, panelW) {
  const head = HEAD_PT / scale, worldW = panelW / scale;
  const pk = packCards(built.map((id) => ({ id, ...cardSize(id, head) })), worldW);
  if (!pk) return null;
  const cards = {};
  for (const [id, c] of Object.entries(pk.cards)) cards[id] = { ...c, head };
  // The gate, where newcomers walk in: top right, in the right-hand gap.
  return { scale, head, cards, width: worldW, height: pk.height, gateX: worldW - GAP / 2 };
}

/**
 * The largest scale (MAX_SCALE down to MIN_SCALE, in 0.01 steps) at which the packed hall fits panelW x maxH. When
 * none fits, MIN_SCALE with `scroll: true` (the stage scrolls inside its slot); smaller only when one card is wider
 * than the panel. maxH may be Infinity (height not known yet).
 * Returns { scale, head, cards: { id: { x, y, w, h, head } }, width, height, gateX, scroll } in art px.
 */
export function layoutHall(built, panelW, maxH) {
  const W = Math.max(120, panelW || 0);
  for (let i = Math.round(MAX_SCALE * 100); i >= Math.round(MIN_SCALE * 100); i--) {
    const L = packAt(built, i / 100, W);
    if (L && L.height * L.scale <= maxH) return { ...L, scroll: false };
  }
  let L = packAt(built, MIN_SCALE, W);
  for (let i = Math.round(MIN_SCALE * 100) - 1; !L && i >= 10; i--) L = packAt(built, i / 100, W);
  return { ...L, scroll: L.height * L.scale > maxH };
}

/** The strip above the cards (Plan, + Spawn, +N more), in points. It never scrolls, so the plan popover stays anchored. */
export const BAR_PT = 22;
/** The stage slot is capped at 42% of the panel height (never under 260 pt), as the old office was. */
export const stageMaxH = (panelH) => (panelH ? Math.max(260, Math.round(panelH * 0.42)) : Infinity);

/**
 * The hall in the stage slot of a panelW x panelH panel. `viewH` is the visible height of the cards (in points);
 * when the packed hall is taller (layout.scroll) the cards scroll inside it. Slot height is BAR_PT + viewH.
 */
export function fitStage(built, panelW, panelH) {
  const maxH = stageMaxH(panelH);
  const layout = layoutHall(built, panelW, maxH - BAR_PT);
  const hallH = Math.ceil(layout.height * layout.scale);
  return { maxH, layout, hallH, viewH: Math.min(hallH, maxH - BAR_PT) };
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

/** Where a card's door meets the street: on the street, half a gap under the card's bottom edge, in hall art px. */
export function streetDoor(layout, card) {
  const L = layout.cards[card];
  return [L.x + roomData(card).doorX, L.y + L.h + GAP / 2];
}

const grids = new WeakMap();
/** The street grid of a layout: 8 art px cells, blocked where a card is. Cached per layout. */
export function gridOf(L) {
  let g = grids.get(L);
  if (g) return g;
  const cols = Math.ceil(L.width / CELL), rows = Math.ceil(L.height / CELL), free = new Uint8Array(cols * rows);
  const rects = Object.values(L.cards);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const cx = i * CELL + CELL / 2, cy = j * CELL + CELL / 2;
    free[j * cols + i] = rects.some((c) => cx > c.x - 1 && cx < c.x + c.w + 1 && cy > c.y - 1 && cy < c.y + c.h + 1) ? 0 : 1;
  }
  g = { cols, rows, free };
  grids.set(L, g);
  return g;
}

/**
 * The shortest way with the fewest turns between two street points (Dijkstra over cell x heading, a turn costs
 * TURN_COST), straight runs merged into elbows; the first and last legs snap to the exact points. Null when there is
 * no way through.
 */
export function streetPath(L, a, b) {
  const { cols, rows, free } = gridOf(L);
  const cell = (p) => {
    const i = Math.max(0, Math.min(cols - 1, Math.floor(p[0] / CELL))), j = Math.max(0, Math.min(rows - 1, Math.floor(p[1] / CELL)));
    return j * cols + i;
  };
  const s0 = cell(a), t0 = cell(b);
  const N = cols * rows * 4, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const D = [[1, 0], [-1, 0], [0, 1], [0, -1]], heap = [];
  const push = (d, st) => {
    heap.push([d, st]);
    for (let k = heap.length - 1; k > 0;) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let k = 0; ;) {
        const l = 2 * k + 1, r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]]; k = m;
      }
    }
    return top;
  };
  for (let d = 0; d < 4; d++) { dist[s0 * 4 + d] = 0; push(0, s0 * 4 + d); }
  let end = -1;
  while (heap.length) {
    const [d, st] = pop();
    if (d > dist[st]) continue;
    const c = st >> 2, h = st & 3;
    if (c === t0) { end = st; break; }
    const ci = c % cols, cj = (c / cols) | 0;
    for (let nh = 0; nh < 4; nh++) {
      const ni = ci + D[nh][0], nj = cj + D[nh][1];
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
      const nc = nj * cols + ni;
      if (!free[nc] && nc !== t0) continue;
      const nd = d + 1 + (nh === h ? 0 : TURN_COST), ns = nc * 4 + nh;
      if (nd < dist[ns]) { dist[ns] = nd; prev[ns] = st; push(nd, ns); }
    }
  }
  if (end < 0) return null;
  const cells = [];
  for (let st = end; st >= 0; st = prev[st]) cells.unshift(st >> 2);
  const ctr = (c) => [(c % cols) * CELL + CELL / 2, ((c / cols) | 0) * CELL + CELL / 2];
  const pts = [a.slice()];
  for (let k = 1; k < cells.length - 1; k++) {
    const p = ctr(cells[k - 1]), q = ctr(cells[k]), r = ctr(cells[k + 1]);
    if ((q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]) !== 0) pts.push(q);
  }
  const out = [];
  const add = (p) => {
    const l = out[out.length - 1];
    if (l && Math.abs(l[0] - p[0]) > 0.01 && Math.abs(l[1] - p[1]) > 0.01) out.push([p[0], l[1]]);
    out.push(p);
  };
  for (const p of pts) add(p);
  add(b.slice());
  return out;
}

const routes = new WeakMap();
/**
 * The street walk between two doors as a polyline in hall art px: from the door tile out to the street, along the
 * gaps (streetPath), in by the other door to its door tile. `from` null enters at the gate (top right). Null when
 * `to` (or `from`) is not built or there is no way through. Cached per layout, so a walker can ask every frame.
 */
export function routeBetween(layout, from, to) {
  if (!layout?.cards?.[to] || (from && !layout.cards[from])) return null;
  let m = routes.get(layout);
  if (!m) { m = new Map(); routes.set(layout, m); }
  const k = `${from}|${to}`;
  if (m.has(k)) return m.get(k);
  const pts = [];
  let start;
  if (from) {
    const f = doorPoint(layout, from), s = streetDoor(layout, from);
    pts.push(f, [s[0], f[1]]);
    start = s;
  } else {
    start = [layout.gateX, 2];
  }
  const goal = streetDoor(layout, to), t = doorPoint(layout, to);
  const mid = streetPath(layout, start, goal);
  let out = null;
  if (mid) {
    pts.push(...mid, [goal[0], t[1]], t);
    // Drop zero-length legs and merge straight runs.
    out = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  }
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

/** Every door must reach the gate and every other door through the gaps (HallSim's route check). */
export function checkRoutes(layout) {
  const ids = Object.keys(layout.cards);
  let pairs = 0, bad = 0;
  for (const a of ids) {
    pairs++;
    if (!streetPath(layout, [layout.gateX, 2], streetDoor(layout, a))) bad++;
    for (const b of ids) {
      if (a === b) continue;
      pairs++;
      if (!streetPath(layout, streetDoor(layout, a), streetDoor(layout, b))) bad++;
    }
  }
  return { pairs, bad };
}

/** How long the Keep's summon lasts (ForgeRooms: ring 0.7 s, sparks staggered 150 ms, messenger 1.3 s, card 400 ms). */
export const SUMMON_SEC = 2.5;
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/**
 * Room life at hall clock `t` seconds, for drawing. `scroll`: the monitor's code scroll in art px, a line every 0.33 s
 * (HallSim). `summon` (`summonAge` seconds since a worker spawned, null once it is over): the monitor bar fills, a glow
 * and a gold ring open around the chair, sparks rise (staggered 150 ms), a messenger spark travels to the door toward the
 * Forge (1.3 s), the name card shows. It plays once per spawn. Reduced motion: no scroll, and the summon shows only
 * its end state (full bar and the card), without glow, ring, sparks or travel.
 */
export function lifeAt(t, { summonAge = Infinity, reduced = false, seed = 0 } = {}) {
  const on = summonAge >= 0 && summonAge < SUMMON_SEC;
  if (reduced) return { scroll: 0, summon: on ? { bar: 1, card: 1, glow: null, ring: null, sparks: [], messenger: null } : null };
  if (!on) return { scroll: 3 * (Math.floor(t / 0.33 + seed) % 12), summon: null };
  const ring = summonAge < 0.7 ? easeOut(summonAge / 0.7) : null;
  const sparks = [0, 1, 2, 3].map((i) => clamp01((summonAge - 0.15 * i) / 0.9)).map((k, i) => ({ i, rise: easeOut(k), opacity: k > 0 && k < 1 ? 1 - k : 0 }));
  const m = (summonAge - 0.4) / 1.3;
  return {
    scroll: 3 * (Math.floor(t / 0.33 + seed) % 12),
    summon: {
      bar: easeOut(clamp01(summonAge / 0.7)),
      glow: clamp01(1 - summonAge / 1.6),
      ring: ring === null ? null : { scale: 0.3 + 1.3 * ring, opacity: 1 - ring },
      sparks: sparks.filter((x) => x.opacity > 0),
      messenger: m > 0 && m < 1 ? easeInOut(m) : null,
      card: easeOut(clamp01(summonAge / 0.4)),
    },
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
