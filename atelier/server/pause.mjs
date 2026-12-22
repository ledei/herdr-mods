// The pause on a canvas (panel/lib/owners.js, "the pause"): the person stepped in on the open canvas, so every agent there
// waits until they press Continue. The shell says when (POST /__atelier/stepin); atelierd stops the agents by itself at
// once, asks panel-header to record the pause, and holds its own stop until the map answers: paused[key] (then the map
// decides) or cleared[key] >= at (over). The person's own requests, marked by the shell, never come through here.
import fs from 'node:fs';
import path from 'node:path';

const AGAIN = 2000, KEEP = 10; // an unanswered pause is filed again this often; the files of the last KEEP times stay
const OVER = 'The pause on this canvas is over, and the person may have changed it. Nothing was done. First look at it again (atelier_shot, atelier_tree or atelier_canvas), then go on.';
export const pauseKey = (id) => `atelier:${id}`;

/** panel/lib's guard.mjs and owners.js, installed (<home>/lib) or in the repo; null when they are missing: no pause then. */
export async function panelLib() {
  for (const dir of ['../../lib/', '../../panel/lib/']) {
    try { return { ...await import(new URL(`${dir}owners.js`, import.meta.url)), ...await import(new URL(`${dir}guard.mjs`, import.meta.url)) }; } catch { /* the other layout */ }
  }
  return null;
}

const READS = ['wait', 'logs', 'result', 'context/taken', 'scope/check', 'scope/written'];
const READ_OPS = ['tree', 'find', 'at', 'bbox', 'digest', 'status', 'logs', 'events', 'wait'];
/** Does this POST to /__agent/* change the canvas or act in the live view? A new route does until it is listed here.
 *  live: what a shot or recording with no runner uses; both hide the toolbar under the person's hand. */
export function touches(p, b, live) {
  const r = p.slice('/__agent/'.length);
  if (READS.includes(r)) return false;
  if (r === 'cmd') return !READ_OPS.includes(b.op);
  if (r === 'state' || r === 'props') return (b.action ?? 'get') !== 'get';
  if (r === 'variants') return b.action !== 'list';
  if (r === 'shot' && b.view === true) return b.fit === true || b.area !== undefined || b.chrome === false;
  if (r === 'shot' || r === 'record') return b.runner === undefined ? live : b.runner !== 'headless';
  return true;
}
// What counts as looking again. Not GET view: the MCP server calls it by itself.
const looks = (m, p, b) => (m === 'GET' ? ['canvas', 'tree', 'resolve'].some((r) => p === `/__agent/${r}`)
  : (p === '/__agent/shot' && !b.steps) || ((p === '/__agent/state' || p === '/__agent/props') && !touches(p, b)));

/** appHome: the folder with data/panel/; shellAlive(id): the canvas is open. */
export function createPauses({ appHome, shellAlive }) {
  const lib = panelLib();
  // canvas id → {at, seen, over (when), look (who waited), looked (since it is over, or was asked to), refused, files, gone, timer}
  const stops = new Map();
  const acted = new Map(); // canvas id → Map(terminal → when it last changed or drove the canvas through here)
  let owners = null; // the last good map: a missing or broken one ends no pause

  const readMap = (L) => (owners = L.readOwners(appHome) ?? owners);

  function stop(id, at, look = []) {
    const was = stops.get(id), waited = [...(was?.look ?? [])].filter((t) => !was.looked.has(t));
    const s = { at, seen: false, over: 0, look: new Set([...waited, ...look]), looked: new Set(), refused: new Map(), files: [[]], gone: 0 };
    s.timer = setInterval(() => lib.then((L) => tick(L, id, s)), AGAIN);
    s.timer.unref();
    stops.set(id, s);
    return s;
  }
  const end = (s) => { s.over = Date.now(); clearInterval(s.timer); };

  // The canvas's stop as the map has it now; null when there is none.
  function now(L, id) {
    const key = pauseKey(id), o = readMap(L), p = o?.paused?.[key];
    let s = stops.get(id);
    if (p) {
      if (!s || s.over) s = stop(id, p.at);
      if (!s.seen) { s.seen = true; for (const [t, at] of s.refused) if (!p.held.some((h) => h.by === t && h.refused)) file(L, s, { op: 'refused', key, at, terminal: t }); }
      for (const h of p.held) s.look.add(h.by);
    } else if (s && !s.over && (s.seen || o?.cleared?.[key] >= s.at)) end(s);
    return s ?? null;
  }

  // at names the pause and stays; the file name needs a new time each time, or panel-header takes it for an old one.
  function file(L, s, req) {
    try {
      s.files[0].push(L.writeAskFile(appHome, { at: Date.now() + (req.op === 'refused' ? 1 : 0), toJSON: () => req }));
    } catch { /* filed again; the stop stands */ }
  }
  function report(L, id, s) {
    const key = pauseKey(id);
    s.files.unshift([]);
    file(L, s, { op: 'pause', key, why: 'person', at: s.at, ...(s.terminal ? { terminal: s.terminal } : {}) });
    for (const [terminal, at] of s.refused) file(L, s, { op: 'refused', key, at, terminal });
    for (const f of s.files.splice(KEEP).flat()) fs.rmSync(f, { force: true });
  }
  function tick(L, id, s) {
    now(L, id);
    if (s.over || s.seen) return;
    s.gone = shellAlive(id) ? 0 : s.gone + 1;
    if (s.gone > 1) end(s); // the canvas was closed (a page that loads again is back sooner)
    else report(L, id, s);
  }

  /** The person clicked or typed on the open canvas. Stops only when an agent uses it now. */
  async function stepIn(id) {
    const L = await lib;
    if (!L || !readMap(L)) return false; // no side panel: nobody could press Continue
    const s = now(L, id), t = Date.now();
    if (s && !s.over) return true;
    const mine = [...(acted.get(id) ?? [])].filter(([, at]) => t - at < L.USE_MS).map(([by]) => by);
    const used = Object.values(owners.uses?.[pauseKey(id)] ?? {}).filter((u) => t - u.at < L.USE_MS).map((u) => u.by);
    // An agent drives an Atelier tab: panel-header knows which canvas that tab shows, and clears this one if it is another.
    const driven = Object.values(owners.tabs ?? {}).some((e) => e.kind === 'atelier' && e.mode === 'driving-yours');
    if (!mine.length && !used.length && !driven) return false;
    const next = stop(id, t, [...mine, ...used]);
    next.terminal = mine.at(-1); // panel-header may not have read that it uses the canvas
    report(L, id, next);
    return true;
  }

  // Why this terminal may not act on the canvas now, or null.
  function refusal(L, id, terminal) {
    const s = now(L, id), key = pauseKey(id);
    if (!s) return null;
    if (s.over) { // who waited is asked once to look; just after it, everyone: a refusal by an MCP server alone may not be known here
      if (!terminal || s.looked.has(terminal) || !(s.look.has(terminal) || Date.now() - s.over < L.USE_MS)) return null;
      s.looked.add(terminal);
      return OVER;
    }
    const p = owners?.paused?.[key];
    if (p) L.pauseGate(appHome, key, { terminal }); // files "refused", once per pause
    else if (terminal && !s.refused.has(terminal)) {
      s.refused.set(terminal, Date.now());
      file(L, s, { op: 'refused', key, at: s.refused.get(terminal), terminal });
    }
    if (terminal) s.look.add(terminal);
    return L.isPaused({ paused: { [key]: p ?? { kind: 'atelier', why: 'person' } } }, key).reason;
  }
  const refuse = (error, extra) => { throw Object.assign(new Error(error), { status: 423, extra }); };

  /** Before an agent's request to /__agent/*: throws the refusal. Resolves the check for between live steps:
   *  step(ran, all, results) throws when the canvas is paused, or was since the call began. */
  async function gate(id, terminal, method, p, b) {
    const L = await lib;
    if (!L || !readMap(L)) return undefined;
    if (looks(method, p, b) && now(L, id)?.over) stops.get(id).looked.add(terminal);
    if (method !== 'POST' || !touches(p, b, shellAlive(id))) return undefined;
    const why = refusal(L, id, terminal);
    if (why) refuse(why);
    const began = stops.get(id); // a later one, over again by the next step, still ends this call
    if (terminal) {
      if (!acted.has(id)) acted.set(id, new Map());
      const m = acted.get(id);
      m.delete(terminal); // so the last one is the latest
      m.set(terminal, Date.now());
      L.pauseGate(appHome, pauseKey(id), { terminal }); // files "used"
    }
    return (ran, all, steps) => {
      const stopped = refusal(L, id, terminal) ?? (stops.get(id) === began ? null : OVER);
      if (stopped) refuse(stopped.replace('Nothing was done.', ran < all ? `${ran} of ${all} steps ran, the rest did not.` : 'The steps ran, the screenshot was not taken.'), { steps });
    };
  }

  return { stepIn, gate, close: () => { for (const s of stops.values()) clearInterval(s.timer); } };
}
