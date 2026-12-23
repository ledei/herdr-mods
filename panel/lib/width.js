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
//       late: [{side, px, own, at}],            numbers that were an agent's (or, with px = own, the record's) until `at`: a
//                                               command or a click may still bring one
//       book: { [side]: px },                   the shared record's own number when last seen
//       by, barred: [{terminal, chat?}],        who changed it since the person last chose; who has to ask first, after a drag
//       done: [ref], on: the layout last seen, dragAt, dragOn (its layout and side), n: goes up with each change, lost?: the record could not be read }
// entry = { own, agent, at, ... }: own is the person's px, agent the agent's.
//   want "agent": from (px before; there until the change shows), ref and who of the request.
//   want "own": to be put back (put: the px last sent for that). Kept a while when a command may still be on its way.
//   ours: other widths of ours that may still land. They are never the person's.
// The rule: a width that somebody here wrote for an agent, in any layout, in the shared record or in a request that never
// landed, is never saved as the person's. A drag passes over such a number too, and stays a drag. When it cannot be told,
// the person's saved width wins and no agent is stopped.

export const CHAT_MIN = 360, PANEL_MIN = 280, PHONE = 390;
/** A change shows within this time (ms), or a layout option or limit stopped it. */
export const LAND_MS = 4000;
/** A drag is over this long after its last value: Herdr does not say that the button is down, and gives a value only about twice a second. */
export const DRAG_MS = 3000;
const SETTLE_MS = 4000, LATE_MS = 60000, AGAIN_MS = 1000, TRIES = 5, KEEP = 50;
const FLOOR = { chat: CHAT_MIN, panel: PANEL_MIN };
const SIDES = ["chat", "panel"], NODE = { chat: "main", panel: "panel" };

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const num = (v) => typeof v === "number" && Number.isFinite(v);
const copy = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const mine = (e, v) => v === e.agent || Boolean(e.ours?.includes(v));
const add = (list, ...more) => [...new Set([...(list ?? []), ...more])].slice(-KEEP);
/** Tried often enough: a layout option or a limit holds it. A new `back`, a layout switch or a drag tries again. */
const givenUp = (e, now) => e.want === "own" && e.tries >= TRIES && now - e.sent >= AGAIN_MS;

/** Every number that is an agent's now: [{side, px, own}]. */
const agents = (w) => [...Object.values(w.owed).flatMap((sides) => Object.entries(sides).flatMap(([side, e]) => [e.agent, ...(e.ours ?? [])].map((px) => ({ side, px, own: e.own })))),
  ...Object.entries(w.rec).map(([side, r]) => ({ side, px: r.agent, own: r.own }))].filter((x) => num(x.px) && x.px !== x.own);
/** What stops being an agent's with this change is remembered as late. */
function retire(w0, w, now) {
  const left = agents(w), gone = agents(w0).filter((x) => !left.some((y) => y.side === x.side && y.px === x.px));
  for (const x of gone) note(w, x, now);
  return w;
}
function note(w, x, now) { w.late = [...(w.late ?? []).filter((y) => y.side !== x.side || y.px !== x.px || y.own !== x.own), { ...x, at: now }].slice(-KEEP); }
/** Whether `v` was written by us, and not by the person: {agent: true} while it is an agent's, {agent: false} when it has to go,
 *  null when nobody here wrote it. theirs: it is the shared record's own, which a click of the person's brings, as it does without
 *  agents. away: it changed while another layout was shown, so it can be from long ago. */
function written(w, side, v, now, away) {
  const live = agents(w).find((x) => x.side === side && x.px === v);
  if (live) return { agent: true, own: live.own };
  const late = (w.late ?? []).findLast((x) => x.side === side && x.px === v && ((away && x.own !== v) || now - x.at < SETTLE_MS));
  if (late && late.own !== v) return { agent: false, own: late.own };
  const back = Object.values(w.owed).map((sides) => sides[side]).find((e) => e?.want === "own" && e.put === v && now - e.sent < LATE_MS);
  if (back) return { agent: false, own: v }; // the person's width of another layout, on its way there
  return late || v === w.book?.[side] ? { agent: false, own: v, theirs: true } : null;
}

export const emptyWidth = () => ({ v: 1, n: 0, owed: {}, rec: {}, seen: {}, late: [], by: [], barred: [], done: [], on: null, dragAt: 0 });
export const validWidth = (w) => isObj(w) && w.v === 1 && num(w.n) && isObj(w.owed) && isObj(w.rec) && isObj(w.seen) && ["by", "barred", "done"].every((k) => Array.isArray(w[k]));

const MOST = 20000; // px: no side is wider
const width = (v) => num(v) && v > 0 && v <= MOST;
const whoOk = (x) => isObj(x) && typeof x.terminal === "string";
const who_ = (x) => ({ terminal: x.terminal, ...(typeof x.chat === "string" ? { chat: x.chat } : {}) });

/** What the file says, with every part checked: a wrong part is dropped and the rest is kept, the person's widths above all.
 *  {w, sizes}, or null when it is no such file. live: the shared one. It is where a width under its floor (the person's, from
 *  a layout with other limits) is known from: the file alone never brings a side under its floor. */
export function fromFile(raw, live, now) {
  if (!isObj(raw) || raw.v !== 1 || !isObj(raw.owed)) return null;
  const list = (v) => (Array.isArray(v) ? v : []), sides = (v) => (isObj(v) ? SIDES.filter((x) => Object.hasOwn(v, x)) : []);
  const time = (v) => (num(v) ? Math.min(v, now) : 0), out = emptyWidth(), seenOf = (w, layout, side) => own(own(isObj(w?.seen) ? w.seen : {}, layout) ?? {}, side);
  const theirs = (v, layout, side) => (!width(v) ? null : v >= FLOOR[side] || v === seenOf(live, layout, side) || v === own(own(live?.owed ?? {}, layout) ?? {}, side)?.own ? v : FLOOR[side]);
  let lost = raw.lost === true;
  for (const [layout, l] of Object.entries(raw.owed)) {
    if (!isObj(l)) { lost = true; continue; }
    for (const side of sides(l)) {
      const e = isObj(l[side]) ? l[side] : {}, mine_ = theirs(e.own, layout, side) ?? theirs(seenOf(raw, layout, side), layout, side);
      if (mine_ === null) { lost = true; continue; } // there was an agent's width, and nobody knows what was before it
      const ours = list(e.ours).filter(width).slice(-KEEP);
      out.owed[layout] = { ...out.owed[layout], [side]: { want: e.want === "own" ? "own" : "agent", agent: width(e.agent) ? e.agent : null, own: mine_, at: time(e.at),
        ...(width(e.from) ? { from: e.from } : {}), ...(typeof e.ref === "string" ? { ref: e.ref } : {}), ...(whoOk(e.who) ? { who: who_(e.who) } : {}), ...(ours.length ? { ours } : {}),
        ...(num(e.sent) ? { sent: time(e.sent) } : {}), ...(width(e.put) ? { put: e.put } : {}), ...(num(e.tries) ? { tries: Math.min(Math.max(0, e.tries), TRIES) } : {}) } };
    }
  }
  for (const side of sides(raw.rec)) { const r = raw.rec[side]; if (isObj(r) && width(r.agent) && width(r.own)) out.rec[side] = { agent: r.agent, own: Math.max(r.own, FLOOR[side]) }; }
  for (const [layout, l] of Object.entries(isObj(raw.seen) ? raw.seen : {})) for (const side of sides(l)) if (l[side] === null || width(l[side])) out.seen[layout] = { ...out.seen[layout], [side]: l[side] };
  out.late = list(raw.late).filter((x) => isObj(x) && SIDES.includes(x.side) && width(x.px) && width(x.own)).map((x) => ({ side: x.side, px: x.px, own: Math.max(x.own, FLOOR[x.side]), at: time(x.at) })).slice(-KEEP);
  for (const k of ["by", "barred"]) out[k] = list(raw[k]).filter(whoOk).map(who_).slice(-KEEP);
  for (const side of sides(raw.book)) if (width(raw.book[side])) out.book = { ...out.book, [side]: raw.book[side] };
  out.done = list(raw.done).filter((x) => typeof x === "string").slice(-KEEP);
  out.n = Number.isSafeInteger(raw.n) && raw.n >= 0 ? raw.n : 0;
  out.on = typeof raw.on === "string" ? raw.on : null;
  out.dragAt = time(raw.dragAt);
  if (typeof raw.dragOn === "string") out.dragOn = raw.dragOn;
  if (lost) out.lost = true;
  const sizes = Object.fromEntries(sides(raw.sizes).filter((x) => width(raw.sizes[x]) && raw.sizes[x] >= FLOOR[x]).map((x) => [x, raw.sizes[x]]));
  return { w: out, sizes };
}
/** What has to be on disk. The rest may be lost: at rest, and while no agent changes anything, nothing is written. */
export const mustKeep = (w) => JSON.stringify([w.owed, w.rec, w.by, w.barred, w.lost ?? false]);

/** {chat, panel}: each side's px in the layout, null for a side that gets the rest. */
export function pxOf(tree) {
  const px = (id) => { const v = find(tree, id)?.size?.px; return num(v) ? v : null; };
  return { chat: px("main"), panel: px("panel") };
}

/** One look at the shown layout: what changed since the last one, and who did it. look: {layout, px (pxOf), sizes (the shared
 *  record), now, hold (put nothing back now), first: {px, sizes} at the very moment this layout came, fresh: this is the first look after it}. Returns {w, put: [[node, px]] to resize}. The same look again changes nothing. */
export function step(w0, { layout, px, sizes = {}, now, hold = false, first = null }) {
  const w = copy(w0), here = w.on === layout, owed = { ...own(w.owed, layout) }, seen = { ...own(w.seen, layout) }, put = [], stopped = [];
  let dragged = null;
  // A click made a moment ago brings what the shared record held then, also into the next layout. That is no drag.
  const record = first?.fresh ? first.sizes ?? {} : sizes; // by the first full look sizes.js has written this layout's px into it
  for (const side of SIDES) {
    const n = record[side];
    if (!num(n) || n === w.book?.[side]) continue;
    const was = written({ owed: w.owed, rec: w.rec, late: w.late }, side, n, now, first?.fresh);
    if (was && was.own !== n) { // an agent's, and it can have shown so shortly that no look saw it. One that was: `back` has just taken it away
      if (was.agent && w.rec[side]?.agent !== n) w.rec[side] = { agent: n, own: was.own };
      continue;
    }
    if (num(w.book?.[side])) note(w, { side, px: w.book[side], own: w.book[side] }, now);
    w.book = { ...w.book, [side]: n };
  }
  const known = { owed: w0.owed, rec: w0.rec, late: w.late, book: w.book };
  const came = (side) => { const v = first?.px?.[side], x = num(v) && written(known, side, v, now, true); return num(v) && (!x || (!x.agent && x.own === v)) ? v : null; }; // what this layout came with, when it was the person's
  for (const side of SIDES) {
    const v = px[side], r = w.rec[side]?.agent === record[side] ? w.rec[side] : undefined, on = `${side} ${layout}`;
    let e = owed[side];
    if (v === null) { // its px lives in the shared record only
      if (e?.want === "agent" && sizes[side] === e.agent) w.rec[side] = { agent: e.agent, own: e.own };
      else if (r && sizes[side] !== r.agent) delete w.rec[side];
      if (!(e && now - e.at < (e.want === "own" ? SETTLE_MS : e.from !== undefined ? LATE_MS : 0))) delete owed[side]; // a command on its way can still give it a px
      seen[side] = null;
      if (w.dragOn === on) delete w.dragOn;
      continue;
    }
    if (e?.agent === null) e = owed[side] = { ...e, agent: v }; // the file had lost which number was the agent's
    const drags = here && w.dragOn === on && now - w.dragAt < DRAG_MS, ours = drags || v === seen[side] ? null : written(known, side, v, now, !here);
    // The record's width came with a panel or layout switch. A layout that had this very number before keeps it.
    if (!e && r && v === r.agent && seen[side] !== v && !drags) e = owed[side] = { want: "agent", agent: v, own: num(seen[side]) ? seen[side] : r.own, at: now };
    else if (!e && ours && !ours.theirs) {
      const mineToo = num(seen[side]) ? seen[side] : ours.own === v ? came(side) ?? v : ours.own;
      if (mineToo !== v) e = owed[side] = { want: ours.agent ? "agent" : "own", agent: v, own: mineToo, at: now };
    }
    if (e && !e.from && own(w0.owed, layout)?.[side] === undefined && seen[side] === undefined && came(side) !== null) e = owed[side] = { ...e, own: came(side) }; // never seen before, but for that moment
    delete w.rec[side];
    if (!e) {
      if (!ours?.theirs && (num(seen[side]) ? v !== seen[side] : here && r && v !== r.own)) dragged = on; // the record's own may be a click or a drag: it stays, and nobody is stopped
      seen[side] = v;
    } else if (ours?.theirs && e.from === undefined && v !== e.own && !mine(e, v)) { // a click or a drag, and the person's either way: it stays, and nobody is stopped
      if (e.want === "own" && now - e.at < SETTLE_MS) owed[side] = { ...e, own: v, tries: 0 }; else { delete owed[side]; seen[side] = v; }
    } else if (e.want === "own") {
      const landed = e.put === e.own; // commands land in order: when ours shows, the agent's can't still come, and its number is one like any other
      if (!here) e = { ...e, tries: 0 }; // shown again: tried again
      if (v === e.own) {
        if (now - e.at >= SETTLE_MS || (landed && e.tries === 1)) { delete owed[side]; seen[side] = v; }
        else if (landed && e.agent !== e.own) owed[side] = { ...e, agent: e.own, ours: [] }; // sent more than once: only ours may still come
        else owed[side] = e;
      } else if (mine(e, v) || ours) {
        const tries = e.tries ?? 0;
        owed[side] = mine(e, v) ? e : { ...e, ours: add(e.ours, v) };
        if (!hold && tries < TRIES && !(now - e.sent < AGAIN_MS)) {
          put.push([NODE[side], e.own]);
          owed[side] = { ...owed[side], at: now, sent: now, put: e.own, tries: tries + 1, ours: add(owed[side].ours, e.own) };
        }
      } else { // a drag; it doesn't make the wait longer, or a slow drag could never reach the agent's number
        if (now - e.at >= SETTLE_MS) { delete owed[side]; seen[side] = v; } else owed[side] = { ...e, own: v, tries: 0 };
        dragged = on;
      }
    } else if (v === e.agent) { // it shows
      if (e.who) { w.by = [...w.by.filter((x) => !isWho(x, e.who)), e.who]; w.barred = w.barred.filter((x) => !isWho(x, e.who)); }
      const { from, who, ours: _, ...rest } = e;
      owed[side] = rest;
      w.rec[side] = { agent: e.agent, own: e.own };
    } else if (e.from !== undefined && (v === e.from || mine(e, v) || ours || (v === e.own && !drags))) { // on its way, or it never came
      const theirs = v === e.own || v === w.book?.[side]; // the record's own number is not an agent's
      if (!theirs) w.rec[side] = { agent: v, own: e.own };
      if (now - e.at <= LATE_MS) { if (v !== e.from) owed[side] = { ...e, from: v, ours: add(e.ours, e.from) }; continue; }
      if (v === e.own) { delete owed[side]; seen[side] = v; } else owed[side] = { want: theirs ? "own" : "agent", agent: v, own: e.own, at: now };
    } else if (ours?.agent) { // another number of an agent's, by a panel or layout switch
      owed[side] = { want: "agent", agent: v, own: e.own, at: now };
      w.rec[side] = { agent: v, own: e.own };
    } else if (ours) owed[side] = { want: "own", agent: v, own: e.own, at: now }; // one that has had its time
    else if (v === e.own && !drags) { delete owed[side]; seen[side] = v; } // the person's own is back
    else {
      if (e.from !== undefined && e.who && now - e.at < LAND_MS) stopped.push(e.who);
      dragged = on;
      if (e.from !== undefined) owed[side] = { want: "own", own: v, agent: e.agent, ...(e.ours ? { ours: e.ours } : {}), at: now }; // ours may still land on top of it
      else { delete owed[side]; seen[side] = v; }
    }
  }
  if (dragged) {
    w.dragAt = now; w.dragOn = dragged;
    for (const who of [...w.by, ...stopped]) w.barred = bar(w.barred, who);
    w.by = []; delete w.lost;
  }
  if (Object.keys(owed).length) w.owed[layout] = owed; else delete w.owed[layout];
  w.seen[layout] = seen;
  w.on = layout;
  retire(w0, w, now);
  if (same(w, w0)) return { w: w0, put };
  return { w: { ...w, n: w.n + 1 }, put };
}

/** What sizes.js may remember as the shared record: not an agent's px that is being put back, nor one that was an agent's and
 *  comes from a layout that nobody looked at while it got it. */
export function remember(w, layout, px, sizes) {
  const out = { ...sizes };
  for (const side of SIDES) {
    const e = own(w.owed, layout)?.[side], v = px[side];
    if (v === null) continue;
    const was = e || v === own(w.seen, layout)?.[side] || agents(w).some((x) => x.side === side && x.px === v) ? undefined : w.late?.findLast((x) => x.side === side && x.px === v);
    if (e?.want === "own" && mine(e, v)) out[side] = e.own; else if (was) out[side] = was.own;
  }
  return out;
}

const isWho = (a, b) => a.terminal === b.terminal || Boolean(a.chat && a.chat === b.chat);
export const isBarred = (w, who) => w.barred.some((x) => isWho(x, who));
const bar = (barred, who) => [...barred.filter((x) => !isWho(x, who)), who].slice(-KEEP);
/** The person dragged while this agent's request waited: it is stopped as well. */
export const stop = (w, who) => (isBarred(w, who) ? w : { ...w, n: w.n + 1, barred: bar(w.barred, who) });
/** A change that is on its way (or a width being put back) on this layout: another one has to wait. ref: not this request's own. */
export const busy = (w, layout, now, ref) => Object.values(own(w.owed, layout) ?? {}).some((e) => (e.want === "own" && !givenUp(e, now)) || (e.from !== undefined && e.ref !== ref && now - e.at < LAND_MS));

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
      const ours = add(e.ours, ...(num(e.from) && e.from !== e.own ? [e.from] : []));
      owed[layout][side] = e.want === "own" ? { ...e, tries: 0 } : { want: "own", own: e.own, agent: e.agent, ...(ours.length ? { ours } : {}), at: layout === shown ? now : 0 };
    }
  }
  for (const [side, r] of Object.entries(w.rec)) { count++; next[side] = r.own; }
  // `by` stays: a later drag stops them too. retire: a click made before this may still bring the agent's px from the record.
  return { w: retire(w, { ...w, n: w.n + 1, owed, rec: {} }, now), sizes: next, count };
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
