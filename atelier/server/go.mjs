// What moves the view of the person: atelier_go (POST /__agent/go), an agent's comparison (groups.mjs) and pictures that need
// another view (play.mjs). The shell keeps the line, the person's hand and the way back (shell/moves.js). Two trips: the view
// on the person's screen says that it is free, then everything that may forbid the move is looked at once more, then it moves.
import crypto from 'node:crypto';
import { sendJson, readJson } from './http.mjs';
import { fail } from './canvas.mjs';
import { summary } from './layout.mjs';
import { parseId } from './tidmap.mjs';

const TARGETS = ['board', 'boards', 'id', 'area', 'whole', 'back'], KEYS = ['canvas', 'page', 'zoom', 'asked', ...TARGETS];
const CLOSED = 'Atelier is not open on this canvas, so there is no view to move.';
const STAY = 'Nothing was moved.';
const WAIT = 12000, MOVE = 5000, PICTURE = 30000; // the shell gives up its line after 10 s by itself
const PROGRAMS = [[/claude/i, 'Claude'], [/codex/i, 'Codex'], [/antigravity|gemini|agy/i, 'Antigravity']];

const num = (v, a, z) => Number.isFinite(v) && v >= a && v <= z;
function check(b) {
  for (const k of Object.keys(b)) if (!KEYS.includes(k)) fail(400, `go has no ${k}; it takes ${KEYS.join(', ')}. ${STAY}`);
  const given = TARGETS.filter((k) => b[k] !== undefined);
  if (given.length > 1) fail(400, `Go to one thing at a time: ${given.join(' or ')}. ${STAY}`);
  if (!given.length && b.page === undefined && b.zoom === undefined) fail(400, `Say where to: ${TARGETS.join(', ')}, page or zoom. ${STAY}`);
  for (const k of ['whole', 'back', 'asked']) if (b[k] !== undefined && b[k] !== true) fail(400, `${k} can only be true. ${STAY}`);
  if (b.back && (b.zoom !== undefined || b.page !== undefined)) fail(400, `back goes to the place and the zoom of before, and takes no other. ${STAY}`);
  if (b.zoom !== undefined && !num(b.zoom, 0.1, 2)) fail(400, `zoom must be a number from 0.1 (10 %) to 2 (200 %). ${STAY}`);
  if (b.area !== undefined && !(b.area && num(b.area.x, -1e6, 1e6) && num(b.area.y, -1e6, 1e6) && num(b.area.w, 1, 1e6) && num(b.area.h, 1, 1e6))) fail(400, `area must be {x, y, w, h} in page px, with w and h of 1 or more. ${STAY}`);
  if (b.boards !== undefined && !(Array.isArray(b.boards) && b.boards.length && b.boards.length <= 100)) fail(400, `boards must be a list of 1 to 100 boards. ${STAY}`);
}

export function mountGo({ registry, ask, shellAlive, pauses }) {
  const blocked = new Map(); // canvas id → the agents the person blocked there; gone when atelierd stops

  const who = (req) => {
    const terminal = req.headers['x-herdr-terminal'] || null, program = String(req.headers['x-atelier-program'] || '').slice(0, 60);
    return { terminal, by: terminal ?? (String(req.headers['x-atelier-agent'] || '').slice(0, 80) || 'unknown'), program: PROGRAMS.find(([re]) => re.test(program))?.[1] ?? (program || 'An agent') };
  };
  /** A check to make before a move waits and again after it: the pause, Take back, agent drives and Block. no: what did not
   *  happen. asked: the person's word lifts a Block once, on arrival, so one they press while it waits counts. */
  const mayMove = (c, me, no, asked) => async () => {
    const why = await pauses.stopped(c.id, me.terminal) ?? (me.terminal && await pauses.denied(me.terminal, `You cannot move the person's view now; say it in a message instead. ${no}`));
    if (why) fail(423, why);
    if (asked) blocked.get(c.id)?.delete(me.by);
    asked = false;
    if (blocked.get(c.id)?.has(me.by)) fail(423, `The person blocked you: you can't move their view on this canvas until they ask for it. Ask the person first. ${no}`);
  };

  async function shell(c, op, args, timeoutMs) {
    const r = await ask({ canvas: c.id, op, args, timeoutMs });
    if (r.status === 200) return r.body.result ?? {};
    if (r.status === 504) fail(504, 'Atelier did not answer in time. Look with atelier_view before you try again.');
    fail(409, r.status === 409 ? CLOSED : `${r.body?.error || 'The view did not answer'}. The view was left alone; try again later, or say it in a message.`);
  }
  /** Waits for the view and uses it. may(): throws what forbids it, before the wait and after it. args(): worked out last. */
  async function turn(c, op, moves, may, args, ms) {
    await may();
    if (!shellAlive(c.id)) fail(409, CLOSED);
    const { turn: id } = await shell(c, op, { moves }, WAIT);
    let what;
    try { await may(); what = args(); } catch (e) { shell(c, 'turn', { turn: id, drop: true }, 1000).catch(() => {}); throw e; }
    return shell(c, 'turn', { turn: id, ...what }, ms);
  }

  const boxOf = (s, file) => s.boards.find((x) => x.file === file) ?? fail(400, `No board ${String(file).slice(0, 80)} on this canvas. ${STAY}`);
  /** {page?, rect?, whole?} from the files as they are now. bbox: the element's, in its board. */
  function target(c, b, bbox) {
    const s = summary(c);
    if (b.page !== undefined && !s.pages.some((p) => p.id === b.page)) fail(400, `No page ${String(b.page).slice(0, 80)} on this canvas; it has ${s.pages.map((p) => p.id).join(', ') || 'none'}. ${STAY}`);
    const files = b.boards ?? (b.board !== undefined ? [b.board] : b.id !== undefined ? [parseId(b.id).file] : null);
    if (!files) return { ...(b.page !== undefined ? { page: b.page } : {}), ...(b.area ? { rect: b.area } : {}), ...(b.whole ? { whole: true } : {}) };
    const list = files.map((f) => boxOf(s, f)), page = list[0].page;
    if (list.some((x) => x.page !== page) || (b.page !== undefined && b.page !== page)) fail(400, `Those boards are not all on one page; go to one page at a time. ${STAY}`);
    if (bbox) return { page, rect: { x: list[0].x + bbox[0], y: list[0].y + bbox[1], w: Math.max(bbox[2], 1), h: Math.max(bbox[3], 1) } };
    const x = Math.min(...list.map((k) => k.x)), y = Math.min(...list.map((k) => k.y));
    return { page, rect: { x, y, w: Math.max(...list.map((k) => k.x + k.w)) - x, h: Math.max(...list.map((k) => k.y + k.h)) - y } };
  }

  const nameOf = async (me) => await pauses.nameOf(me.terminal) ?? me.program;
  async function go(c, b, me) {
    check(b);
    if (b.id !== undefined && !parseId(b.id)) fail(400, `id must be an element id from atelier_tree or atelier_resolve. ${STAY}`);
    target(c, b);
    const may = mayMove(c, me, STAY, b.asked);
    const name = await nameOf(me);
    let bbox;
    const first = async () => { // the element only once the agent may move at all
      await may();
      if (b.id === undefined || bbox || !shellAlive(c.id)) return;
      bbox = (await shell(c, 'bbox', { board: parseId(b.id).file, id: b.id }, 5000)).bbox ?? fail(400, `No element with that id is on the board now. ${STAY}`);
    };
    const { view, ...r } = await turn(c, 'go', true, first, () => ({ go: { by: me.by, name, zoom: b.zoom, ...(b.back ? { back: true } : { to: target(c, b, bbox) }) } }), MOVE);
    const on = summary(c).boards.filter((k) => k.page === r.page);
    return { ...r, boardsInView: on.filter((k) => k.x < view.x + view.w && k.x + k.w > view.x && k.y < view.y + view.h && k.y + k.h > view.y).length, boardsOnPage: on.length };
  }

  /** The move to a comparison that is open by now (groups.mjs). Never throws: the comparison stays also when the view does. */
  async function compared(c, me, compare) {
    try {
      const name = await nameOf(me), { moved, note } = await turn(c, 'go', true, mayMove(c, me, STAY), () => ({ go: { by: me.by, name, compare } }), MOVE);
      return { moved, note };
    } catch (e) { return { moved: false, note: String(e.message || e) }; }
  }

  /** A picture of the view for play.mjs. With fit or area it moves the view for a moment. */
  const picture = (c, me, step, args) => {
    const moves = args.fit || args.area !== undefined, may = moves ? mayMove(c, me, 'No picture was taken; one without fit and area does not move the view.') : () => {};
    return turn(c, 'view', moves, async () => { step?.still(); await may(); }, () => ({ picture: args }), PICTURE);
  };

  function handle(req, res, url) {
    const block = url.pathname === '/__atelier/block';
    if (req.method !== 'POST' || (!block && url.pathname !== '/__agent/go')) return false;
    readJson(req).then((b) => {
      const c = registry.get(b.canvas) || fail(404, 'unknown canvas: open it first with POST /__atelier/open {path}');
      if (!block) return go(c, b, who(req));
      const agents = Array.isArray(b.agents) ? b.agents.filter((x) => typeof x === 'string' && x.length <= 80).slice(0, 50) : [];
      if (!blocked.has(c.id)) blocked.set(c.id, new Set());
      for (const a of agents) blocked.get(c.id).add(a);
      return { blocked: agents.length };
    }).then((out) => sendJson(res, 200, out), (e) => sendJson(res, e.status || 500, { error: String(e.message || e) }));
    return true;
  }
  return Object.assign(handle, { who, picture, compared });
}
