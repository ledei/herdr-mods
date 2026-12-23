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

const READS = ['wait', 'logs', 'result', 'context/taken', 'scope/check', 'scope/written', 'go']; // go moves the view, not the canvas: no use of it, and go.mjs asks for the pause itself
const READ_OPS = ['tree', 'find', 'at', 'bbox', 'digest', 'status', 'logs', 'events', 'wait', 'mark'];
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

// Stuck (owners.js): an agent's tries here are its live steps, and its edits of the files. Every other change (a comment, a
// variant, a Tweak, a restore) starts the count again; pictures and recordings without steps, marks, and failures, do neither.
const EDITS = ['edit', 'write', 'board'].map((r) => `/__agent/${r}`), NEITHER = ['/__agent/shot', '/__agent/record', '/__agent/marks'];
// A slow answer to the third try. Each step has waited for 300 ms of quiet by then; a prototype's own mock delay is under 1 s.
const SETTLE = 1000;

/** appHome: the folder with data/panel/; shellAlive(id): the canvas is open; mark(id, board) → what the live board looks like
 *  now (bridge.js op mark), null when it cannot tell; onStop(id): a pause starts; files(id) → a hash of canvas.json and the boards' files. */
export function createPauses({ appHome, shellAlive, onStop, mark, files }) {
  const lib = panelLib();
  // canvas id → {at, seen, over (when), look (who waited), looked (since it is over, or was asked to), refused, files, gone, timer}
  const stops = new Map();
  const acted = new Map(); // canvas id → Map(terminal → when it last changed or drove the canvas through here)
  const tries = new Map(); // "<terminal> <canvas id>" → {run, once, no, files, boards: {board: mark}}, as they were when its last try came
  let owners = null; // the last good map: a missing or broken one ends no pause

  const readMap = (L) => (owners = L.readOwners(appHome) ?? owners);

  function stop(id, at, look = []) {
    const was = stops.get(id), waited = [...(was?.look ?? [])].filter((t) => !was.looked.has(t));
    const s = { at, seen: false, over: 0, look: new Set([...waited, ...look]), looked: new Set(), refused: new Map(), files: [[]], gone: 0 };
    s.timer = setInterval(() => lib.then((L) => tick(L, id, s)), AGAIN);
    s.timer.unref();
    stops.set(id, s);
    onStop?.(id);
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
      s.files[0].push(L.writeAskFile(appHome, req, Date.now() + (req.op === 'refused' ? 1 : 0)));
    } catch { /* filed again; the stop stands */ }
  }
  function report(L, id, s) {
    const key = pauseKey(id);
    s.files.unshift([]);
    file(L, s, { op: 'pause', key, why: s.tried ? 'stuck' : 'person', ...(s.tried ? { tried: s.tried } : {}), at: s.at, ...(s.terminal ? { terminal: s.terminal } : {}) });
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
    return L.isPaused({ paused: { [key]: p ?? { kind: 'atelier', why: s.tried ? 'stuck' : 'person', tried: s.tried } } }, key).reason;
  }
  const refuse = (error, extra) => { throw Object.assign(new Error(error), { status: 423, extra }); };

  // What the files and these boards look like now; a board that cannot say is null, which is never the same.
  const look = async (id, boards) => ({ files: files(id), boards: Object.fromEntries(await Promise.all(boards.map(async (b) => [b, await mark(id, b)]))) });
  const same = (was, is) => was.files === is.files && Object.entries(was.boards).every(([b, m]) => m !== null && m === is.boards[b]);

  /** An agent's try comes: says whether it may run (false: it did the same before, to no avail). board: a step's, live. */
  async function tryComes(L, id, by, act, board) {
    const k = `${by} ${id}`, was = tries.get(k), is = await look(id, [...new Set([...Object.keys(was?.boards ?? {}), ...(board ? [board] : [])])]);
    const still = Boolean(was) && same(was, is), t = L.tryBegin(was, act, still, owners.cleared?.[pauseKey(id)]);
    if (!still) is.boards = board ? { [board]: is.boards[board] } : {};
    tries.set(k, { ...t.tries, ...is, at: Date.now() });
    return !t.again;
  }
  /** It ran. Resolves the text for the agent when it was the third in a row that changed nothing: the canvas is paused. */
  async function tryRan(L, id, by, act, word) {
    const k = `${by} ${id}`, t = tries.get(k);
    if (!t) return null;
    if (L.tryLast(t, act)) {
      // A drive of the person's Atelier tab that they end meanwhile: that is the answer, and there is nothing to pause.
      const denied = () => L.gate(appHome, 'atelier', { terminal: by }).reason;
      const drove = Object.values(owners.tabs ?? {}).some((e) => e.driver === by && e.kind === 'atelier' && e.mode === 'driving-yours') && !denied();
      for (const end = Date.now() + SETTLE; ; await new Promise((ok) => setTimeout(ok, 100))) {
        if (!same(t, await look(id, Object.keys(t.boards)))) { tries.delete(k); return null; }
        if (Date.now() >= end) break;
      }
      const no = drove && denied();
      if (no) { tries.delete(k); return `${no} The last action ran.`; }
    }
    const r = L.tryRan(t, act, word);
    tries.set(k, { ...t, ...r.tries });
    const s = now(L, id);
    if (!r.tried || (s && !s.over)) return null; // paused meanwhile: the next check says so
    const mine = stop(id, Date.now(), [by]);
    Object.assign(mine, { tried: r.tried, terminal: by });
    mine.refused.set(by, mine.at); // so Continue wakes it
    report(L, id, mine);
    return L.stuckText('atelier', r.tried);
  }

  /** Before an agent's request to /__agent/*: throws the refusal. Resolves the checks around each live step:
   *  step(ran, all, results, s) before step s, or before the screenshot after them, throws when the canvas is paused, was
   *  since the call began, or s did nothing before; step.ran(ran, all, results, s) after s throws when the agent is stuck.
   *  An edit, or one step by cmd, is one try: step.done(answer) after it, with what the agent would be told, does the same. */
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
    const ended = () => refusal(L, id, terminal) ?? (stops.get(id) === began ? null : OVER);
    const check = (ran, all, steps) => {
      const stopped = ended();
      if (stopped) refuse(stopped.replace('Nothing was done.', ran < all ? `${ran} of ${all} steps ran, the rest did not.` : 'The steps ran, the screenshot was not taken.'), { steps });
    };
    const counts = terminal && shellAlive(id), one = p === '/__agent/cmd' ? b.op === 'play' : EDITS.includes(p); // closed: nobody could press Continue
    const board = p === '/__agent/cmd' ? b.args?.board : b.board, { canvas: _, expectSha: __, timeoutMs: ___, ...what } = b;
    const step = async (ran, all, steps, s) => {
      check(ran, all, steps);
      if (!s || !counts) return;
      if (!await tryComes(L, id, terminal, JSON.stringify([board, s]), board)) refuse(ran ? L.TRY_ELSE.replace('Nothing was done.', `${ran} of ${all} steps ran, the rest did not.`) : L.TRY_ELSE, { steps });
      check(ran, all, steps); // looking took a moment
    };
    step.still = () => { const stopped = ended(); if (stopped) refuse(stopped); }; // the same check for a call without steps
    step.ran = async (ran, all, steps, s) => {
      const stuck = counts && await tryRan(L, id, terminal, JSON.stringify([board, s]), 'step');
      if (stuck) refuse(ran < all ? stuck.replace(/The last (one ran too|action ran)\./, `${ran} of ${all} steps ran, the rest did not.`) : stuck, { steps });
    };
    if (!counts) return step;
    if (one) {
      const act = JSON.stringify([p, what]);
      if (!await tryComes(L, id, terminal, act, p === '/__agent/cmd' ? board : null)) refuse(L.TRY_ELSE);
      const stopped = refusal(L, id, terminal);
      if (stopped) refuse(stopped);
      step.done = async (answer) => {
        if (answer.result?.steps?.some((x) => !x.ok)) return; // the step failed
        const stuck = await tryRan(L, id, terminal, act, p === '/__agent/cmd' ? 'step' : 'edit');
        if (stuck) refuse(stuck, answer);
      };
    } else if (!b.steps && !NEITHER.includes(p)) tries.delete(`${terminal} ${id}`);
    return step;
  }

  /** Is the canvas paused now, and why may this terminal not draw on it? For marks.mjs, and go.mjs with its own words (no). Drawing drives nothing, so of the
   *  tabs the person took back only an Atelier one counts, and an own tab is no way around it. */
  const paused = async (id) => { const L = await lib, s = L && readMap(L) && now(L, id); return Boolean(s && !s.over); };
  const denied = async (terminal, no = 'You cannot draw on this canvas now; say it in a message instead. Nothing was drawn.') => {
    const L = await lib, who = L?.identify(appHome, terminal);
    if (!who) return null;
    let why;
    try {
      const o = L.readOwners(appHome), ours = (q) => ({ ...q, taken: Object.fromEntries(Object.entries(q.taken ?? {}).filter(([, t]) => t.kind === 'atelier')) });
      why = L.check(o && { ...o, quests: Object.fromEntries(Object.entries(o.quests).map(([k, q]) => [k, ours(q)])) }, { ...who, kind: 'atelier' }).reason;
    } catch { why = "The side panel's ownership check failed."; }
    return why ? `${why.split('. ')[0].replace(/\.$/, '')}. ${no}` : null;
  };
  /** Why this terminal may not act on the canvas now, or null; asked in the pause's own way, so Continue wakes it. For go.mjs. */
  const stopped = async (id, terminal) => { const L = await lib; return L && readMap(L) ? refusal(L, id, terminal) : null; };
  /** What the quest calls this terminal, or null. */
  const nameOf = async (terminal) => (await lib)?.identify(appHome, terminal)?.name ?? null;

  return { stepIn, gate, paused, denied, stopped, nameOf, close: () => { for (const s of stops.values()) clearInterval(s.timer); } };
}
