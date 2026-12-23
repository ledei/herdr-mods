// An agent sets the side panel's width (`herdr-panel size`), and the person's own width is never lost. panel-header is the
// only one that uses this. Herdr has no "the person dragged the edge" event, so a drag is told from what the layout says: a
// width nobody here wrote is the person's. Pure and without imports: tested in node. install.sh copies it into each panel mod.
//
// A layout gives one of the two sides a width in points ("panel", or "chat" while Atelier is shown) and the other the rest.
// The px of the side that has none now lives in the shared record "panel.sizes" {panel, chat} (sizes.js).
//
// w = { owed: { [layout]: { [side]: entry } },  where a layout has a width that is an agent's
//       rec: { [side]: {agent, own} },          the same for the shared record
//       seen: { [layout]: { [side]: px|null } }, the person's width there when last seen (null: the side had none)
//       by, barred: [{terminal, chat?}],        who changed it since the person last chose; who has to ask first, after a drag
//       done: [ref], on: the layout last seen, dragAt, n: goes up with each change, lost?: the record could not be read }
// entry = { own, agent, at, ... }: own is the person's px, agent the agent's.
//   want "agent": from (px before; there until the change shows), ref and who of the request.
//   want "own": to be put back (put: the px last sent for that). Kept a while when a command may still be on its way.
//   ours: other widths of ours that may still land. They are never the person's.

export const CHAT_MIN = 360, PANEL_MIN = 280, PHONE = 390;
/** A change shows within this time (ms), or a layout option or limit stopped it. */
export const LAND_MS = 4000;
const SETTLE_MS = 4000, LATE_MS = 60000, AGAIN_MS = 1000, TRIES = 5;
const SIDES = ["chat", "panel"], NODE = { chat: "main", panel: "panel" };

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const num = (v) => typeof v === "number" && Number.isFinite(v);
const copy = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const mine = (e, v) => v === e.agent || Boolean(e.ours?.includes(v));

export const emptyWidth = () => ({ v: 1, n: 0, owed: {}, rec: {}, seen: {}, by: [], barred: [], done: [], on: null, dragAt: 0 });
const entryOk = (e) => isObj(e) && num(e.own) && num(e.agent);
export const validWidth = (w) => isObj(w) && w.v === 1 && num(w.n) && isObj(w.owed) && Object.values(w.owed).every((l) => isObj(l) && Object.values(l).every(entryOk))
  && isObj(w.rec) && Object.values(w.rec).every(entryOk) && isObj(w.seen) && ["by", "barred", "done"].every((k) => Array.isArray(w[k]));
/** What has to be on disk. The rest may be lost: at rest, and while no agent changes anything, nothing is written. */
export const mustKeep = (w) => JSON.stringify([w.owed, w.rec, w.by, w.barred, w.lost ?? false]);

/** {chat, panel}: each side's px in the layout, null for a side that gets the rest. */
export function pxOf(tree) {
  const px = (id) => { const v = find(tree, id)?.size?.px; return num(v) ? v : null; };
  return { chat: px("main"), panel: px("panel") };
}

/** One look at the shown layout: what changed since the last one, and who did it. look: {layout, px (pxOf), sizes (the shared
 *  record), now, hold (put nothing back now)}. Returns {w, put: [[node, px]] to resize}. The same look again changes nothing. */
export function step(w0, { layout, px, sizes = {}, now, hold = false }) {
  const w = copy(w0), here = w.on === layout, owed = { ...own(w.owed, layout) }, seen = { ...own(w.seen, layout) }, put = [];
  let dragged = false;
  for (const side of SIDES) {
    const v = px[side], r = w.rec[side];
    let e = owed[side];
    if (v === null) { // its px lives in the shared record only
      if (e?.want === "agent" && sizes[side] === e.agent) w.rec[side] = { agent: e.agent, own: e.own };
      else if (r && sizes[side] !== r.agent) delete w.rec[side];
      if (!(e && now - e.at < (e.want === "own" ? SETTLE_MS : e.from !== undefined ? LATE_MS : 0))) delete owed[side]; // a command on its way can still give it a px
      seen[side] = null;
      continue;
    }
    // The record's width came with a panel or layout switch. A layout that had this very number before keeps it.
    if (!e && r && v === r.agent && seen[side] !== v) e = owed[side] = { want: "agent", agent: v, own: num(seen[side]) ? seen[side] : r.own, at: now };
    delete w.rec[side];
    if (!e) {
      if (num(seen[side]) ? v !== seen[side] : here && r) dragged = true;
      seen[side] = v;
    } else if (e.want === "own") {
      const landed = e.put === e.own; // commands land in order: when ours shows, the agent's can't still come, and its number is one like any other
      if (v === e.own) {
        if (now - e.at >= SETTLE_MS || (landed && e.tries === 1)) { delete owed[side]; seen[side] = v; }
        else if (landed && e.agent !== e.own) owed[side] = { ...e, agent: e.own, ours: [] }; // sent more than once: only ours may still come
      }
      else if (mine(e, v)) {
        const tries = here ? e.tries ?? 0 : 0;
        if (!hold && tries < TRIES && !(now - e.sent < AGAIN_MS)) {
          put.push([NODE[side], e.own]);
          owed[side] = { ...e, at: now, sent: now, put: e.own, tries: tries + 1, ours: [...new Set([...(e.ours ?? []), e.own])] };
        }
      } else { // a drag; it doesn't make the wait longer, or a slow drag could never reach the agent's number
        if (now - e.at >= SETTLE_MS) { delete owed[side]; seen[side] = v; } else owed[side] = { ...e, own: v, tries: 0 };
        dragged = true;
      }
    } else if (v === e.agent) { // it shows
      if (e.who) { w.by = [...w.by.filter((x) => !isWho(x, e.who)), e.who]; w.barred = w.barred.filter((x) => !isWho(x, e.who)); }
      const { from, who, ours, ...rest } = e;
      owed[side] = rest;
      w.rec[side] = { agent: e.agent, own: e.own };
    } else if (e.from !== undefined && (v === e.from || mine(e, v))) { // on its way, or it never came
      if (v !== e.own) w.rec[side] = { agent: v, own: e.own };
      if (now - e.at <= LATE_MS) continue;
      if (v === e.own) { delete owed[side]; seen[side] = v; } else owed[side] = { want: "agent", agent: v, own: e.own, at: now };
    } else {
      if (v !== e.own || here) dragged = true;
      if (e.from !== undefined) owed[side] = { want: "own", own: v, agent: e.agent, ...(e.ours ? { ours: e.ours } : {}), at: now }; // ours may still land on top of it
      else { delete owed[side]; seen[side] = v; }
    }
  }
  if (dragged) { w.dragAt = now; w.barred = [...w.barred.filter((x) => !w.by.some((y) => isWho(x, y))), ...w.by].slice(-50); w.by = []; delete w.lost; }
  if (Object.keys(owed).length) w.owed[layout] = owed; else delete w.owed[layout];
  w.seen[layout] = seen;
  w.on = layout;
  if (same(w, w0)) return { w: w0, put };
  return { w: { ...w, n: w.n + 1 }, put };
}

/** What sizes.js may remember as the shared record: an agent's px that is being put back is not a width to remember. */
export function remember(w, layout, px, sizes) {
  const out = { ...sizes };
  for (const side of SIDES) { const e = own(w.owed, layout)?.[side]; if (e?.want === "own" && px[side] !== null && mine(e, px[side])) out[side] = e.own; }
  return out;
}

const isWho = (a, b) => a.terminal === b.terminal || Boolean(a.chat && a.chat === b.chat);
export const isBarred = (w, who) => w.barred.some((x) => isWho(x, who));
/** A change that is on its way (or a width being put back) on this layout: another one has to wait. ref: not this request's own. */
export const busy = (w, layout, now, ref) => Object.values(own(w.owed, layout) ?? {}).some((e) => e.want === "own" || (e.from !== undefined && e.ref !== ref && now - e.at < LAND_MS));

/** An agent's width, noted before it is set. v: the side's px now, which is the person's unless an entry says otherwise. */
export function claim(w, { layout, side, v, px, ref, who, now }) {
  const was = own(w.owed, layout)?.[side];
  const ours = was ? [...new Set([...(was.ours ?? []), was.agent])].filter((x) => x !== px) : [];
  const e = { want: "agent", agent: px, own: was?.own ?? v, from: v, at: now, ref, who, ...(ours.length ? { ours } : {}) };
  return { ...w, n: w.n + 1, owed: { ...w.owed, [layout]: { ...own(w.owed, layout), [side]: e } }, done: [...w.done, ref].slice(-50) };
}
/** The request was not carried out: `was` is what the entry said before. A drag since then has already replaced it. */
export function unclaim(w, { layout, side, ref }, was) {
  const next = { ...own(w.owed, layout) };
  if (next[side]?.ref === ref) { if (was) next[side] = was; else delete next[side]; }
  const owed = { ...w.owed, [layout]: next };
  if (!Object.keys(next).length) delete owed[layout];
  return { ...w, n: w.n + 1, owed, done: w.done.filter((x) => x !== ref) };
}

/** `back`: every width that is an agent's goes back to the person's: the shared record now, the shown layout with the next step(),
 *  another layout when it is next shown. Returns {w, sizes, count: how many}. */
export function putBack(w, sizes, shown, now) {
  const owed = {}, next = { ...sizes };
  let count = 0;
  for (const [layout, sides] of Object.entries(w.owed)) {
    owed[layout] = {};
    for (const [side, e] of Object.entries(sides)) {
      if (e.want === "agent") count++;
      const ours = [...new Set([...(e.ours ?? []), ...(num(e.from) && e.from !== e.own ? [e.from] : [])])];
      owed[layout][side] = e.want === "own" ? { ...e, tries: 0 } : { want: "own", own: e.own, agent: e.agent, ...(ours.length ? { ours } : {}), at: layout === shown ? now : 0 };
    }
  }
  for (const [side, r] of Object.entries(w.rec)) {
    count++;
    next[side] = r.own;
    // a panel switch that was read from the record before this may still land on the shown layout with the agent's px
    if (!owed[shown]?.[side]) owed[shown] = { ...owed[shown], [side]: { want: "own", own: r.own, agent: r.agent, at: now } };
  }
  return { w: { ...w, n: w.n + 1, owed, rec: {}, by: [] }, sizes: next, count };
}

// ---- how wide ----

const across = (p) => (typeof p === "number" ? 2 * p : !Array.isArray(p) ? 0 : p.length === 4 ? p[1] + p[3] : 2 * (p[1] ?? 0));
const edges = (n) => across(n.padding) + 2 * (n.border?.width ?? 0);

/** The points the chat and the panel share in a window `width` points wide, or null when that cannot be told. */
export function room(tree, width) {
  let node = tree;
  for (;;) {
    if (!node || node.id === "main" || node.id === "panel") return null;
    width -= edges(node);
    const kids = (node.children ?? []).filter((c) => !c.hidden || c.id === "panel"), chat = kids.find((c) => find(c, "main")), panel = kids.find((c) => find(c, "panel"));
    if (!chat || !panel) return null;
    if (node.type === "row") {
      for (const c of kids) if (c !== chat && c !== panel) width -= num(c.size?.px) ? Math.min(Math.max(c.size.px, c.min ?? 0), c.max ?? Infinity) : NaN;
      width -= (kids.length - 1) * ((node.gap ?? 0) + (node.divider?.width ?? 0));
      if (!Number.isFinite(width)) return null;
    }
    if (chat === panel) { node = chat; continue; }
    return node.type === "row" && chat.id === "main" && panel.id === "panel" ? width : null;
  }
}

/** The layout as Herdr draws it: layout() leaves out what the chosen layout options set. */
function withOptions(tree, options) {
  const t = copy(tree);
  for (const [key, o] of Object.entries(isObj(t.options) ? t.options : {})) {
    const v = options?.[key] ?? o?.default;
    for (const [id, fields] of Object.entries(o?.set?.[v === true ? "on" : v === false ? "off" : v] ?? {})) {
      const n = find(t, id);
      if (n && isObj(fields)) Object.assign(n, fields, "size" in fields ? { pinned: true } : {});
    }
  }
  return t;
}

/** The panel's width as the layout has it, in points, or null when that cannot be told. The screen can differ from it. */
export function saidWidth(tree, options, width) {
  const t = withOptions(tree, options), px = pxOf(t), all = px.panel === null ? room(t, width) : null;
  return px.panel !== null ? Math.round(px.panel) : all === null || px.chat === null ? null : Math.round(all - px.chat);
}

/** What `ask` (a number of points, "phone" or "half") means now: {side, v: its px now, px: the new one, want: the panel's
 *  width, note?}, {no: why not}, or null while the layout is in the middle of a switch. width: the window's, in points. */
export function plan(tree, options, width, ask) {
  const px = pxOf(tree), side = px.chat === null ? "panel" : "chat";
  if ((px.chat === null) === (px.panel === null)) return null;
  const t = withOptions(tree, options), main = find(t, "main"), panel = find(t, "panel");
  if (main.pinned || panel.pinned) return { no: "A layout option in Settings > Look sets this width, so it cannot be changed from here." };
  const all = room(t, width);
  if (all === null) return { no: "In this layout it cannot be told how much room the chat and the side panel have, so the width was left alone." };
  const chatMin = Math.max(CHAT_MIN, main.min ?? 0), least = Math.max(PANEL_MIN, panel.min ?? 0), most = Math.min(panel.max ?? Infinity, Math.floor(all) - chatMin);
  if (most < least) return { no: `There is no room: the chat and the side panel have ${Math.floor(all)} px together, and they need ${chatMin} and ${least}.` };
  const wish = ask === "phone" ? PHONE : ask === "half" ? Math.round(all / 2) : ask, want = Math.min(Math.max(wish, least), most);
  const note = want === wish ? {} : { note: want > wish ? `${wish} px is too narrow: the side panel keeps at least ${least} px.` : `${wish} px is too wide: the side panel can be ${most} px at most here (the chat keeps at least ${chatMin} px).` };
  return { side, v: px[side], px: side === "chat" ? Math.round(all - want) : want, want, ...note };
}

/** The panel's drawn width in points, from its header's (inside the panel's own padding and border). */
export function drawnWidth(tree, header, zoom) {
  if (!(header > 0)) return null;
  let node = find(tree, "panel"), w = header / zoom;
  while (node) { w += edges(node); if (node.id === "panel-body") break; node = (node.children ?? []).find((c) => find(c, "panel-body")); }
  return Math.round(w);
}
