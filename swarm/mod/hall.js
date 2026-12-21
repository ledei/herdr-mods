// Guild hall bento: which room each agent belongs in, which rooms are built (in build order, never removed),
// how the room cards pack into the panel, and the streets between their doors.
// Pure (no GPUI/Herdr imports) so it is unit-tested in Node. Units are art pixels (16 per tile) unless named *Pt.
import { HALL } from "./hall-data.js";

export const TILE = 16;
/** Card header strip (room name, count, "needs you"), in points at every scale so its text stays readable. */
export const HEAD_PT = 20;
/** Street between shelves of cards and between cards on a shelf, in art px. */
export const GAP = 12;
/** The right-hand lane that joins the streets of different shelves, in art px. */
export const LANE = 12;
export const MIN_SCALE = 0.55;
export const MAX_SCALE = 2;
export const FORGE_ROWS = 3;

/** Every card the hall can build, in the order rooms are appended when several appear at once. */
export const CARD_ORDER = ["keep", "summons", "archive", "council", "forge1", "forge2", "forge3", "watch", "pods", "hearth"];
export const CARD_TITLES = {
  keep: ["Keep", "Guildmaster's office"],
  summons: ["Summons", "the quest comes in"],
  archive: ["Archive", "readers and reviewers"],
  council: ["Council", "needs you"],
  forge1: ["Forge", "row 1"],
  forge2: ["Forge", "row 2"],
  forge3: ["Forge", "row 3"],
  watch: ["Warden's Watch", "checks"],
  pods: ["Quota pods", "asleep until reset"],
  hearth: ["Hearth", "done"],
};

export const roomOf = (card) => (String(card).startsWith("forge") ? "forge-row" : card);
export const roomData = (card) => HALL[roomOf(card)];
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

/** A named slot of a card in tile coordinates, or null. */
export function slotOf(card, name) {
  const s = roomData(card)?.slots?.[name];
  return s ? { col: s[0], row: s[1], dir: s[2], kind: s[3] } : null;
}

/** Slot names of a room that start with `prefix-`, in number order (archive-1, archive-2, ...). */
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

const standCache = new Map();
/** Free floor tiles nearest the enter tile (no slot on them): where extra agents stand when the seats are full. */
export function standSpots(room, count = 3) {
  const ck = `${room}|${count}`;
  if (standCache.has(ck)) return standCache.get(ck);
  const d = HALL[room];
  const out = [];
  if (d?.slots?.enter) {
    const used = new Set(Object.values(d.slots).map((s) => key(s[0], s[1])));
    const [ec, er] = d.slots.enter;
    const seen = new Set([key(ec, er)]);
    const queue = [[ec, er]];
    for (let i = 0; i < queue.length && out.length < count; i++) {
      const [c, r] = queue[i];
      if (!used.has(key(c, r))) out.push({ col: c, row: r, dir: "d", kind: "stand" });
      for (const [dc, dr] of [[0, -1], [-1, 0], [1, 0], [0, 1]]) {
        const nk = key(c + dc, r + dr);
        if (!seen.has(nk) && isWalkable(room, c + dc, r + dr) && r + dr < d.slots.door[1]) { seen.add(nk); queue.push([c + dc, r + dr]); }
      }
    }
  }
  standCache.set(ck, out);
  return out;
}

/** Which kind of room an agent works in, from its role, name and workspace (word starts, so "latest" is no test). A verifier wins over a reviewer. */
export function homeRoom(n) {
  if (n.isCoordinator) return "keep";
  const text = `${n.role || ""} ${n.name || ""}`;
  if (/\b(verif|warden|qa\b|test)/i.test(text)) return "watch";
  if (n.workspace === "reviewer" || /\b(review|research|sage|scout|explor|audit|analy)/i.test(text)) return "archive";
  return "forge";
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** Sprite sheet (c0..c5) per agent: stable by name, the coordinator always wears c2. */
export const charOf = (name) => (name === "coordinator" ? 2 : hash(String(name)) % 6);

/** Hall state that survives snapshots: build order and sticky seats. Reset it when the swarm changes. */
export function newHallMemo(swarmId = null) {
  return { swarmId, built: [], seats: new Map() };
}

/** What is kept between reloads: the rooms built so far (in build order) and who sat where. */
export function memoToJson(memo) {
  return { v: 1, built: memo.built.slice(), seats: [...memo.seats].map(([name, seat]) => [name, seat]) };
}

/** Puts a saved hall back under a fresh memo: saved rooms first (only ones that exist), then any built since. */
export function mergeMemo(memo, data) {
  if (!data || data.v !== 1 || !Array.isArray(data.built)) return false;
  const known = (c) => CARD_ORDER.includes(c);
  const built = data.built.filter(known);
  for (const c of memo.built) if (!built.includes(c)) built.push(c);
  memo.built = built;
  for (const [name, seat] of Array.isArray(data.seats) ? data.seats : []) {
    if (typeof name === "string" && seat && known(seat.card) && !memo.seats.has(name)) memo.seats.set(name, { card: seat.card, slot: String(seat.slot) });
  }
  return true;
}

/** Mode an agent shows on a slot: typing when working at a seat, seated otherwise, standing on a standing spot. */
function modeFor(status, kind) {
  if (kind !== "seat") return "stand";
  return status === "working" ? "type" : "sit";
}

/**
 * Places every node (view-state allNodes) on a slot of a card. Status first (done to the Hearth, out of quota to
 * the pods), then role (see homeRoom). Seats are sticky: an agent keeps its slot while it stays in that room.
 * Appends newly used cards to memo.built (Keep first, never removed). The coordinator waits in the Summons until there
 * are workers and the board has a post (opts.boardEmpty).
 * Returns { placements: Map name -> { card, slot, col, row, dir, mode, ring, char }, overflow: [names],
 *   freeDesk: { card, col, row } | null, needs: Set of cards with an agent waiting on the person, planReady: the Council holds a plan
 *   waiting for approval }. opts.stage (plan.json) places the coordinator and researchers by stage; opts.awaitingApproval rings the Council.
 */
export function assignRooms(nodes, memo, opts = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const workers = list.filter((n) => !n.isCoordinator);
  const placements = new Map();
  const taken = new Set();
  const overflow = [];
  const needs = new Set();
  const stage = opts.stage || "forge";
  const gated = Boolean(opts.stage); // a quest with a stage: the coordinator never waits in the Summons
  const planReady = Boolean(opts.awaitingApproval);
  const builtForge = memo.built.filter((c) => c.startsWith("forge")).length;

  // Who goes where, before seats: group name -> nodes.
  const groups = { keep: [], summons: [], archive: [], watch: [], forge: [], pods: [], hearth: [], council: [] };
  const fallback = new Map();
  for (const n of list) {
    let home = n.isCoordinator ? (gated || (workers.length && !opts.boardEmpty) ? "keep" : "summons") : homeRoom(n);
    // The Council plans in the open: the coordinator and every researcher gather at its table until the plan is approved.
    if (stage === "council" && (n.isCoordinator || home === "archive")) { fallback.set(n.name, home); home = "council"; }
    if (n.status === "done") groups.hearth.push(n);
    else if (n.status === "rate_limited" && !n.isCoordinator) { groups.pods.push(n); fallback.set(n.name, home); }
    else if (n.status === "blocked" && !n.isCoordinator) { groups.council.push(n); fallback.set(n.name, home); }
    else groups[home].push(n);
  }

  // Candidate slots per group, in the order they fill.
  const seatsIn = (card, prefix) => numbered(roomOf(card), prefix).map((slot) => ({ card, slot, ...slotOf(card, slot) }));
  const standIn = (card) => standSpots(roomOf(card)).map((s, i) => ({ card, slot: `stand-x${i + 1}`, ...s }));
  const forgeCount = groups.forge.length + groups.pods.filter((n) => fallback.get(n.name) === "forge").length;
  const forgeRows = Math.min(FORGE_ROWS, Math.max(builtForge, Math.ceil(Math.min(forgeCount, FORGE_ROWS * 4) / 4)));
  const forgeCards = Array.from({ length: forgeRows }, (_, i) => `forge${i + 1}`);
  const candidates = {
    keep: [...seatsIn("keep", "keep"), ...seatsIn("keep", "stand")],
    summons: [...seatsIn("summons", "summons"), ...seatsIn("summons", "stand")],
    archive: [...seatsIn("archive", "archive"), ...standIn("archive")],
    watch: [...seatsIn("watch", "watch"), ...standIn("watch")],
    forge: [...forgeCards.flatMap((c) => seatsIn(c, "desk")), ...forgeCards.flatMap((c) => seatsIn(c, "chip"))],
    council: seatsIn("council", "council"),
    pods: seatsIn("pods", "pod"),
    hearth: seatsIn("hearth", "lounge"),
  };

  const place = (n, c) => {
    // Blocked on the person, or the coordinator at the Council table with the plan waiting for approval.
    const waits = n.status === "blocked" || (planReady && n.isCoordinator && c.card === "council");
    taken.add(`${c.card}:${c.slot}`);
    memo.seats.set(n.name, { card: c.card, slot: c.slot });
    placements.set(n.name, {
      card: c.card, slot: c.slot, col: c.col, row: c.row, dir: c.dir,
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
  const lost = (n) => overflow.push(n.name);
  fill("keep", groups.keep, lost);
  fill("summons", groups.summons, lost);
  fill("hearth", groups.hearth, lost);
  // Blocked on the user's decision: the Council holds six; the rest keep their own desk with the ring.
  const councilless = [];
  fill("council", groups.council, (n) => councilless.push(n));
  for (const n of councilless) groups[fallback.get(n.name) || "forge"].push(n);
  // Out of quota with every pod taken: stays in its own room.
  const podless = [];
  fill("pods", groups.pods, (n) => podless.push(n));
  for (const n of podless) groups[fallback.get(n.name) || "forge"].push(n);
  fill("archive", groups.archive, lost);
  fill("watch", groups.watch, lost);
  fill("forge", groups.forge, lost);

  // Build order: Keep first, then rooms as they are first used, never removed.
  const used = new Set(["keep", ...[...placements.values()].map((p) => p.card)]);
  for (const c of CARD_ORDER) if (used.has(c) && !memo.built.includes(c)) memo.built.push(c);
  for (const name of [...memo.seats.keys()]) if (!placements.has(name)) memo.seats.delete(name);

  let freeDesk = null;
  for (const c of candidates.forge) {
    if (c.kind === "seat" && memo.built.includes(c.card) && !taken.has(`${c.card}:${c.slot}`)) { freeDesk = { card: c.card, col: c.col, row: c.row }; break; }
  }
  return { placements, overflow, freeDesk, needs, planReady: planReady && needs.has("council"), built: memo.built };
}

/** Card size in art px (header included, at `head` art px high). */
export function cardSize(card, head) {
  const d = roomData(card);
  return { w: d.cols * TILE, h: head + d.rows * TILE };
}

/**
 * Shelf first-fit packing: cards in build order go on the first shelf they fit, a new shelf starts below.
 * Returns { pos: { id: [x, y] }, shelfBottom: { id: y }, width, height } in art px (no lane, no last gutter).
 */
export function packCards(items, packW) {
  const rest = items.slice();
  const pos = {}, shelfBottom = {};
  let y = 0, width = 0;
  while (rest.length) {
    let x = 0, rowH = 0;
    const ids = [];
    for (let i = 0; i < rest.length;) {
      const c = rest[i];
      if (x === 0 || x + c.w <= packW) {
        pos[c.id] = [x, y]; ids.push(c.id);
        width = Math.max(width, x + c.w);
        x += c.w + GAP; rowH = Math.max(rowH, c.h);
        rest.splice(i, 1);
      } else i++;
    }
    for (const id of ids) shelfBottom[id] = y + rowH;
    y += rowH + GAP;
  }
  return { pos, shelfBottom, width, height: Math.max(0, y - GAP) };
}

function layoutAt(built, scale, packW) {
  const head = HEAD_PT / scale;
  const items = built.map((id) => ({ id, ...cardSize(id, head) }));
  const pk = packCards(items, packW);
  const cards = {};
  for (const it of items) {
    const [x, y] = pk.pos[it.id];
    cards[it.id] = { x, y, w: it.w, h: it.h, head, gut: pk.shelfBottom[it.id] + GAP / 2 };
  }
  const laneX = pk.width + 2 + LANE / 2;
  return { scale, head, cards, laneX, width: pk.width + 2 + LANE, height: pk.height + GAP };
}

/**
 * The largest scale (MAX_SCALE down to MIN_SCALE) at which the packed hall fits panelW x maxH. When none fits,
 * MIN_SCALE with `scroll: true` (the stage scrolls inside its slot). maxH may be Infinity (height not known yet).
 * Returns { scale, head, cards: { id: { x, y, w, h, head, gut } }, laneX, width, height, scroll } in art px.
 */
export function layoutHall(built, panelW, maxH) {
  const W = Math.max(120, panelW || 0);
  const widest = Math.max(TILE, ...built.map((id) => roomData(id).cols * TILE));
  for (let i = Math.round(MAX_SCALE * 100); i >= Math.round(MIN_SCALE * 100); i--) {
    const s = i / 100;
    const packW = W / s - 2 - LANE;
    if (packW < widest) continue;
    const L = layoutAt(built, s, packW);
    if (L.width * s <= W && L.height * s <= maxH) return { ...L, scroll: false };
  }
  // Nothing fits: the readable minimum, or smaller only when even one card is wider than the panel.
  const s = Math.min(MIN_SCALE, W / (widest + 2 + LANE));
  const L = layoutAt(built, s, W / s - 2 - LANE);
  return { ...L, scroll: L.height * s > maxH };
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

/** Where an agent stands in a card's door (the left tile of the gap), in hall art px. */
export function doorPoint(layout, card) {
  const L = layout.cards[card];
  const d = roomData(card).slots.door;
  return [L.x + d[0] * TILE + TILE / 2, L.y + L.head + d[1] * TILE + TILE / 2];
}

/**
 * The street walk between two doors as a polyline in hall art px: out of the door, down to the street under its
 * shelf, along it (and along the right-hand lane when the shelves differ), up to the other door.
 * `from` null enters the hall from the top of the lane. Null when `to` is not built.
 */
export function routeBetween(layout, from, to) {
  const Lt = layout?.cards?.[to];
  if (!Lt) return null;
  const Lf = from ? layout.cards[from] : null;
  const t = doorPoint(layout, to);
  const pts = [];
  if (Lf) {
    const f = doorPoint(layout, from);
    pts.push(f, [f[0], Lf.gut]);
    if (Lf.gut !== Lt.gut) pts.push([layout.laneX, Lf.gut], [layout.laneX, Lt.gut]);
  } else {
    pts.push([layout.laneX, 0], [layout.laneX, Lt.gut]);
  }
  pts.push([t[0], Lt.gut], t);
  // Drop zero-length legs.
  return pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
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
    dir = q[0] > p[0] ? "r" : q[0] < p[0] ? "l" : q[1] > p[1] ? "d" : "u";
    if (rest < len) return { x: p[0] + (q[0] - p[0]) * (rest / len), y: p[1] + (q[1] - p[1]) * (rest / len), dir, end: false };
    rest -= len;
  }
  const last = pts[pts.length - 1];
  return { x: last[0], y: last[1], dir, end: true };
}

/** The street bands to draw (gutters, the lane, and the stub from each door down to its gutter), in hall art px. */
export function streetBands(layout) {
  const bands = [];
  const guts = new Set();
  for (const [id, L] of Object.entries(layout.cards)) {
    guts.add(L.gut);
    const dx = doorPoint(layout, id)[0];
    bands.push({ id: `door-${id}`, x: dx - TILE / 2, y: L.y + L.h - 2, w: TILE * 2, h: L.gut - (L.y + L.h) + GAP / 2 + 2 });
  }
  for (const g of [...guts].sort((a, b) => a - b)) bands.push({ id: `gut-${g}`, x: 0, y: g - GAP / 2, w: layout.width, h: GAP });
  // The lane runs from the top of the hall (where newcomers walk in) down to the last street.
  if (guts.size) bands.push({ id: "lane", x: layout.laneX - LANE / 2, y: 0, w: LANE, h: Math.max(...guts) + GAP / 2 });
  return bands;
}
