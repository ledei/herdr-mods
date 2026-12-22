// What an agent draws on the canvas to show the person something (atelier_mark): POST /__agent/marks {canvas, marks | clear}.
// The shell draws it above the boards (shell/marks.js); nothing is saved, and no board's page or file gets it. Drawing
// needs what acting needs (pause.mjs, owners.js), checked again after the wait for an element, and the marks go with it.
import { sendJson, readJson } from './http.mjs';
import { fail } from './canvas.mjs';
import { parseId } from './tidmap.mjs';

const MAX = 20, MAX_TEXT = 80, FAR = 100000, SECONDS = 30;
const SHAPES = ['box', 'circle', 'arrow', 'label'], NUMS = ['x', 'y', 'width', 'height', 'x2', 'y2'], KEYS = ['shape', 'board', 'id', 'text', ...NUMS];
const CLOSED = 'Atelier is not open on this canvas, so there is nobody to show it to. Nothing was drawn.';

// One mark as the shell takes it, or a 400 that says which one is wrong and why.
function checkMark(c, m, i) {
  const no = (why) => fail(400, `mark ${i + 1}: ${why}. Nothing was drawn`);
  if (!m || typeof m !== 'object' || Array.isArray(m)) no('must be an object with shape');
  for (const k of Object.keys(m)) if (!KEYS.includes(k)) no(`has no ${k}; it takes ${KEYS.join(', ')}`);
  if (!SHAPES.includes(m.shape)) no(`shape must be one of ${SHAPES.join(', ')}`);
  for (const k of NUMS) if (m[k] !== undefined && !(Number.isFinite(m[k]) && Math.abs(m[k]) <= FAR)) no(`${k} must be a number within ${FAR} either way`);
  if (m.text !== undefined && typeof m.text !== 'string') no('text must be a string');
  const text = (m.text ?? '').replace(/\s+/g, ' ').trim();
  const long = [...text].length; // as the tool's maxLength counts: an emoji is not two
  if (long > MAX_TEXT) no(`text is ${long} characters, at most ${MAX_TEXT}`);
  if (m.shape === 'label' && !text) no('a label needs text');

  const at = m.id === undefined ? null : parseId(m.id);
  if (m.id !== undefined && !at) no('id must be an element id from atelier_tree or atelier_resolve');
  const board = m.board ?? at?.file;
  if (typeof board !== 'string') no('needs a board, or the id of an element');
  if (!Object.hasOwn(c.read().obj.boards, board)) no(`no board ${board.slice(0, 80)} on this canvas`);
  if (at && at.file !== board) no(`that element is not on ${board}`);

  const has = (...ks) => ks.some((k) => m[k] !== undefined), all = (...ks) => ks.every((k) => m[k] !== undefined);
  const arrow = m.shape === 'arrow', area = m.shape === 'box' || m.shape === 'circle';
  if (has('x2', 'y2') && !arrow) no('x2 and y2 are for an arrow');
  if (has('width', 'height') && !area) no('width and height are for a box or a circle');
  if (at && (arrow ? has('x2', 'y2') : has('x', 'y', 'width', 'height'))) no(arrow ? 'takes id or x2 and y2 for its end, not both' : 'takes id or x and y, not both');
  if (has(...NUMS) && !all('x', 'y')) no('needs both x and y');
  if (arrow && !at && has('x') && !all('x2', 'y2')) no('needs x2 and y2, where the arrow ends, or an id it points at');
  if (area && has('x') && !(m.width > 0 && m.height > 0)) no('needs width and height above 0');
  return { shape: m.shape, board, ...(at ? { id: m.id } : {}), ...(text ? { text } : {}), ...Object.fromEntries(NUMS.filter((k) => has(k)).map((k) => [k, m[k]])) };
}

export function mountMarks({ registry, ask, shellAlive, broadcast, pauses }) {
  const drawn = new Map(); // canvas id → Map(terminal → when its last mark goes)
  const clear = (canvas, by) => broadcast({ type: 'marks-clear', canvas, ...(by ? { by } : {}) });

  // A pause, a Take back or drives off that only panel-header's map has: read while there are marks.
  let timer = 0;
  async function watch() {
    for (const [id, who] of drawn) {
      for (const [by, until] of who) if (Date.now() > until) who.delete(by);
      if (!who.size || await pauses.paused(id)) { drawn.delete(id); continue; } // a pause clears them itself (onStop)
      for (const by of who.keys()) if (by && await pauses.denied(by)) { who.delete(by); clear(id, [by]); }
    }
    if (!drawn.size) { clearInterval(timer); timer = 0; }
  }

  async function marks(c, b, by, step) {
    const list = b.marks;
    if (b.clear !== undefined ? b.clear !== true || list !== undefined : !Array.isArray(list) || !list.length) fail(400, 'send marks or clear: marks is a list of 1 to 20 marks, clear is true');
    if (list?.length > MAX) fail(400, `at most ${MAX} marks at a time on a canvas. Nothing was drawn`);
    const out = (list ?? []).map((m, i) => checkMark(c, m, i));
    const may = async () => { step?.still(); const no = by && await pauses.denied(by); if (no) fail(423, no); };
    const shell = async (op, args) => {
      const r = await ask({ canvas: c.id, op, args, timeoutMs: 5000 });
      if (r.status === 409) fail(409, CLOSED);
      if (r.status === 504 && op === 'draw') fail(504, args.clear ? 'Atelier did not answer, so your marks may be there still. Send clear again' : 'Atelier did not answer, so the marks may be there. Look with atelier_shot, view true, before you draw again');
      if (r.status !== 200) fail(r.status === 502 ? 400 : r.status, `${r.body?.error || 'the shell did not answer'}. Nothing was drawn`);
      return r.body.result;
    };
    await may();
    if (!shellAlive(c.id)) fail(409, CLOSED);
    await Promise.all(out.map(async (m, i) => {
      if (!m.id) return;
      const r = await shell('bbox', { board: m.board, id: m.id });
      if (!r?.bbox) fail(400, `mark ${i + 1}: no element with that id is on the board now. Nothing was drawn`);
      m.box = r.bbox;
    }));
    await may();
    if (!b.clear) {
      if (!drawn.has(c.id)) drawn.set(c.id, new Map());
      drawn.get(c.id).set(by, Date.now() + SECONDS * 1000 + 5000);
      if (!timer) { timer = setInterval(() => watch().catch(() => {}), 1000); timer.unref(); }
    }
    const r = await shell('draw', { by, ...(b.clear ? { clear: true } : { marks: out }) });
    return b.clear ? r : { ...r, seconds: SECONDS };
  }

  function handle(req, res, url) {
    if (req.method !== 'POST' || url.pathname !== '/__agent/marks') return false;
    readJson(req).then((b) => marks(registry.get(b.canvas) || fail(404, 'unknown canvas: open it first with POST /__atelier/open {path}'), b, req.headers['x-herdr-terminal'] || null, req.step))
      .then((out) => sendJson(res, 200, out), (e) => sendJson(res, e.status || 500, { error: String(e.message || e) }));
    return true;
  }
  return Object.assign(handle, { stopped: (id) => clear(id), close: () => clearInterval(timer) });
}
