// The API on the UI origin: /__atelier/* for the shell, /__agent/* for agents (MCP, hook).
// Every route needs Authorization: Bearer <token>, except GET /__atelier/ping; the SSE stream takes ?t=<token> instead,
// since EventSource cannot send headers.
import crypto from 'node:crypto';
import { sendJson, readJson } from './http.mjs';
import { atomicWrite, fail } from './canvas.mjs';
import { ops, kopia, summary } from './layout.mjs';
import * as side from './sidecar.mjs';
import { versions } from './versions.mjs';
import fs from 'node:fs';
import { tidmap, resolve as resolveId, sourceTree, parseId } from './tidmap.mjs';
import { writeReference } from './reference.mjs';
import { createThumbs } from './thumbs.mjs';
import { createPlay } from './play.mjs';
import { mountComments } from './comments.mjs';
import { mountGroups } from './groups.mjs';
import { mountEdit } from './edit.mjs';
import { writeScope } from './scope.mjs';
import { mountProps } from './props.mjs';
import { mountRecord } from './record.mjs';
import { mountMarkup } from './markup.mjs';
import { createPauses } from './pause.mjs';
import { mountMarks } from './marks.mjs';
import { mountGo } from './go.mjs';
import path from 'node:path';

const EACH = ['draw', 'go', 'view', 'turn'];
const SHELL_GRACE = 3000; // a shell that dropped its stream this recently counts as open (it is reconnecting)
const tokenOk = (got, token) => typeof got === 'string' && got.length === token.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(token));

export function createApi({ registry, token, origins }) {
  const clients = new Set(); // {res, role, canvas}
  const pending = new Map(); // cmd id → {res, timer, ids: Map(cmd id → the shell asked, or null for any), lost?, why?}
  let lastView = null, shellGone = 0, busy = 0, lastUsed = Date.now();
  // Home is where the registry lives (<home>/canvases.json); the boards origin is known once both listeners are up.
  const thumbs = createThumbs({ home: path.dirname(registry.file), boards: () => origins.boards, emit: (ev) => registry.emit('event', ev) });
  // Play, wait, state, logs and shots (T7). atelier-web, the native view, writes live snapshots under its own folder,
  // <HERDR_APP_HOME>/data/atelier-web, beside this home (<…>/data/atelier).
  const helperShots = path.join(path.dirname(path.dirname(registry.file)), 'atelier-web', 'shots');
  const player = createPlay({ ask: (b) => ask(b), shellAlive: (id) => shellAlive(id), thumbs, helperShots, picture: (...a) => go.picture(...a) });
  const PLAY = { '/__agent/play': 'play', '/__agent/wait': 'wait', '/__agent/state': 'state', '/__agent/logs': 'logs', '/__agent/shot': 'shot' };

  // The person's choices in the shell that go for every canvas, kept beside the registry: the native view forgets its own
  // storage when it closes. Missing or broken: the defaults.
  const settingsFile = path.join(path.dirname(registry.file), 'settings.json');
  const settings = () => { try { return { tweaksOpen: JSON.parse(fs.readFileSync(settingsFile, 'utf8')).tweaksOpen === true }; } catch { return { tweaksOpen: false }; } };

  const sse = (ev) => `data: ${JSON.stringify(ev)}\n\n`;
  const broadcast = (ev) => {
    const msg = sse(ev);
    for (const k of clients) if ((ev.type !== 'cmd' || k.role === 'shell') && (!k.canvas || !ev.canvas || k.canvas === ev.canvas)) k.res.write(msg);
  };
  registry.on('event', broadcast);
  const heartbeat = setInterval(() => { for (const k of clients) k.res.write(': ping\n\n'); }, 15000);
  heartbeat.unref();

  const shells = (id) => [...clients].filter((k) => k.role === 'shell' && (!id || !k.canvas || k.canvas === id));
  const shellAlive = (id) => shells(id).length > 0;
  // How long a live board has to say what it looks like. Longer only for pause.test, whose stand-in shell shares a busy process.
  const markMs = Number(process.env.ATELIER_MARK_MS) || 500;
  const pauses = createPauses({ appHome: path.dirname(path.dirname(path.dirname(registry.file))), shellAlive, onStop: (id) => marks.stopped(id),
    mark: async (id, board) => { try { return (await ask({ canvas: id, op: 'mark', args: { board }, timeoutMs: markMs })).body.result.mark ?? null; } catch { return null; } },
    files: (id) => { const { dir } = registry.get(id), h = crypto.createHash('sha256'); for (const f of fs.readdirSync(dir).sort()) if (f === 'canvas.json' || f.endsWith('.dc.html')) h.update(`${f}\0`).update(fs.readFileSync(path.join(dir, f))); return h.digest('hex'); } });
  const comments = mountComments({ registry, broadcast, shellAlive });
  const marks = mountMarks({ registry, ask: (b) => ask(b), shellAlive, broadcast, pauses });
  // T9 variant groups and versions, T10 element edits, T11 Tweaks: each answers its own routes, as comments does.
  const go = mountGo({ registry, ask: (b) => ask(b), shellAlive, pauses });
  const mounted = [comments, marks, go, mountGroups({ registry, broadcast, shellAlive, go }), mountEdit({ registry }), mountProps({ registry, ask: (b) => ask(b), shellAlive, broadcast }),
    mountRecord({ registry, ask: (b) => ask(b), shellAlive, thumbs, helperShots }), mountMarkup({ registry, ask: (b) => ask(b), shellAlive, thumbs, player })]; // T12

  const canvasOf = (ref) => registry.get(ref) || fail(404, 'unknown canvas: open it first with POST /__atelier/open {path}');

  function events(req, res, url) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 1000\n\n');
    const k = { res, role: url.searchParams.get('role') === 'shell' ? 'shell' : 'viewer', canvas: url.searchParams.get('canvas') || null };
    clients.add(k);
    req.on('close', () => {
      clients.delete(k); lastUsed = Date.now();
      if (k.role !== 'shell') return;
      shellGone = Date.now();
      for (const [id, p] of [...pending]) if (p.ids.get(id) === k) { p.lost = true; without(id, p, 'the view closed before it answered'); }
    });
  }

  function settle(p, status, body) {
    clearTimeout(p.timer);
    for (const id of p.ids.keys()) pending.delete(id);
    sendJson(p.res, status, body);
  }
  /** One view did not do it: the call fails when no other is left, with the reason of one that is on screen. 504 when one
   *  never said, so it may have done it. */
  function without(id, p, error, hidden) {
    if (!hidden || !p.why) p.why = error;
    if (p.ids.size === 1) return settle(p, p.lost ? 504 : 502, { id, error: p.why });
    p.ids.delete(id);
    pending.delete(id);
  }

  // Agent → shell: queued as an SSE event; resolves with the shell's POST /__agent/result, 504 on timeout.
  async function cmd(req, res, b) {
    const c = b.canvas ? canvasOf(b.canvas) : null;
    if (typeof b.op !== 'string' || !/^[A-Za-z][\w.-]{0,63}$/.test(b.op)) fail(400, 'op must be a short name');
    if (!shellAlive(c?.id)) {
      // shortcut: the 3 s grace only covers a shell that was connected and dropped; a shell opening for the first time must already be connected.
      while (Date.now() - shellGone < SHELL_GRACE && !shellAlive(c?.id)) await new Promise((r) => setTimeout(r, 100));
      if (!shellAlive(c?.id)) return sendJson(res, 409, { error: 'Atelier is not open' });
    }
    const id = crypto.randomUUID();
    const ms = Math.min(Math.max(Number.isFinite(b.timeoutMs) ? b.timeoutMs : 15000, 1), 60000);
    // The first answer counts. These go to each view under its own id: one on another page or off the screen refuses, and
    // another may do it.
    const ids = EACH.includes(b.op) ? new Map(shells(c?.id).map((k) => [crypto.randomUUID(), k])) : new Map([[id, null]]);
    const p = { res, ids, timer: setTimeout(() => settle(p, 504, { error: 'timeout', id }), ms) };
    for (const i of ids.keys()) pending.set(i, p);
    res.on('close', () => { if (!res.writableEnded) { clearTimeout(p.timer); for (const i of ids.keys()) pending.delete(i); } });
    for (const [i, k] of ids) {
      const ev = { type: 'cmd', id: i, canvas: c?.id ?? null, op: b.op, args: b.args ?? null, ms };
      if (k) k.res.write(sse(ev)); else broadcast(ev);
    }
  }

  // cmd() for routes that need the answer: resolves {status, body} with what cmd() would have sent (409 no shell, 504 timeout).
  const ask = (b) => new Promise((ok, no) => {
    const sink = { writeHead(status) { this.status = status; }, end(text) { this.writableEnded = true; ok({ status: this.status, body: JSON.parse(text) }); }, on() {} };
    cmd(null, sink, b).catch(no);
  });

  // A board's layers. Live from the shell (it forwards op "tree" to the board's bridge and names its runner);
  // with no shell, from source: tags and template text, no bbox, runner "source".
  async function tree(url) {
    const q = (k) => url.searchParams.get(k);
    const c = canvasOf(q('canvas')), board = q('board'), file = c.file(board);
    const depth = Math.min(Math.max(Number(q('depth')) || 8, 1), 12), root = q('root') || null;
    if (root && parseId(root)?.file !== board) fail(400, 'root must be an id on that board');
    if (shellAlive(c.id)) {
      const r = await ask({ canvas: c.id, op: 'tree', args: { board, root, depth }, timeoutMs: 10000 });
      if (r.status === 200) return { board, runner: 'live', ...r.body.result };
      if (r.status !== 409) fail(r.status, r.body.error || 'the shell did not answer');
    }
    let buf; try { buf = fs.readFileSync(file); } catch { fail(404, 'no such board file'); }
    const map = tidmap(buf);
    if (!map.found) fail(404, 'the board has no <x-dc> template');
    return { board, runner: 'source', sha: map.sha, tree: sourceTree(board, map, { depth, root: root ? parseId(root).tid : null }) };
  }

  // An id → source location. ?selector= or ?text= (with board) asks the live board which elements match first
  // (needs the shell), then resolves each match.
  async function locate(url) {
    const q = (k) => url.searchParams.get(k);
    const c = canvasOf(q('canvas'));
    if (q('id')) return resolveId(c, q('id'));
    const selector = q('selector'), text = q('text'), board = q('board');
    if (!selector && !text) fail(400, 'id, selector or text is required');
    c.file(board);
    const r = await ask({ canvas: c.id, op: 'find', args: { board, ...(selector ? { selector } : { text }) }, timeoutMs: 10000 });
    if (r.status === 409) fail(409, 'resolving by selector or text needs the board open in Atelier; use an id');
    if (r.status !== 200) fail(r.status, r.body.error || 'the shell did not answer');
    const found = Array.isArray(r.body.result) ? r.body.result : [];
    return { board, runner: 'live', matches: found.slice(0, 5).map((m) => { try { return { ...resolveId(c, m.id), label: m.label, bbox: m.bbox }; } catch (e) { return { id: m.id, error: e.message }; } }) };
  }

  function result(res, b) {
    const p = pending.get(b.id);
    if (!p) return sendJson(res, 404, { error: 'no pending command with that id' });
    if (b.error !== undefined) without(b.id, p, String(b.error).slice(0, 2000), b.hidden === true);
    else settle(p, 200, { id: b.id, result: b.result ?? null });
    sendJson(res, 200, { ok: true });
  }

  function view(url) {
    const ref = url.searchParams.get('canvas') || lastView;
    const c = ref ? registry.get(ref) : null;
    if (!c) return { canvas: null, shellAlive: shellAlive(null) };
    const v = c.sideRead('view-state.json', {});
    return { ...v, canvas: { id: c.id, path: c.dir }, openComments: side.listComments(c).filter((k) => k.status !== 'resolved').length, shellAlive: shellAlive(c.id) };
  }

  async function route(req, res, url) {
    const p = url.pathname, m = req.method;
    const q = (k) => url.searchParams.get(k);
    const body = () => readJson(req);

    if (p === '/__atelier/open' && m === 'POST') {
      const c = registry.add((await body()).path);
      return { id: c.id, path: c.dir, boards: `${origins.boards}/c/${c.id}/` };
    }
    if (p === '/__atelier/canvases' && m === 'GET') return { canvases: Object.entries(registry.known).map(([id, dir]) => ({ id, path: dir })) };
    if (p === '/__atelier/view' && m === 'PUT') {
      const b = await body(), c = canvasOf(b.canvas);
      lastView = c.id;
      return c.locked(() => side.writeView(c, b));
    }
    if (p === '/__atelier/settings' && m === 'GET') return settings();
    if (p === '/__atelier/settings' && m === 'POST') {
      const { tweaksOpen } = await body();
      if (typeof tweaksOpen !== 'boolean') fail(400, 'tweaksOpen must be true or false');
      atomicWrite(settingsFile, JSON.stringify({ tweaksOpen }));
      broadcast({ type: 'settings', tweaksOpen });
      return { tweaksOpen };
    }
    if (p === '/__agent/view' && m === 'GET') return view(url);
    if (p === '/__atelier/canvas' && m === 'GET') return summary(canvasOf(q('canvas'))); // the shell's: no reference pages written
    if (p === '/__atelier/thumb' && m === 'GET') { // a board's PNG, or 202 while it renders (SSE {type:"thumb"} when done)
      const t = thumbs.get(canvasOf(q('canvas')), q('board'));
      if (!t.png) { sendJson(res, 202, { pending: true, sha: t.sha }); return null; }
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-sha': t.sha });
      res.end(t.png);
      return null;
    }
    if (p === '/__agent/canvas' && m === 'GET') { // with readFirst: the reference pages, refreshed
      const c = canvasOf(q('canvas'));
      return { ...summary(c), readFirst: await c.locked(() => writeReference(c)) };
    }
    if (p === '/__agent/reference' && m === 'GET') { const c = canvasOf(q('canvas')); return { files: await c.locked(() => writeReference(c)) }; }
    if (p === '/__agent/tree' && m === 'GET') return tree(url);
    if (p === '/__agent/resolve' && m === 'GET') return locate(url); // POST /__agent/resolve is the comment one
    if (p === '/__agent/comments' && m === 'GET') return { comments: side.listComments(canvasOf(q('canvas'))) };
    if (p === '/__agent/versions' && m === 'GET') {
      const c = canvasOf(q('canvas')), file = q('file');
      if (file) c.file(file);
      return { file, versions: file ? versions(c.dir, file) : undefined, checkpoints: c.sideRead('checkpoints.json', []) };
    }
    if (m !== 'POST') return undefined;

    const b = await body();
    if (p === '/__agent/cmd') return cmd(req, res, b).then(() => null);
    if (p === '/__agent/result') { result(res, b); return null; }
    const c = canvasOf(b.canvas);
    if (p === '/__atelier/stepin') return { stopped: await pauses.stepIn(c.id) }; // the person clicked or typed on the canvas
    if (p === '/__agent/context/taken') { // atelier-hook printed these tray items into a prompt: the shell drops them
      const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x) => typeof x === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(x)).slice(0, 8);
      registry.emit('event', { type: 'context-taken', canvas: c.id, ids });
      return { ok: true, ids };
    }
    if (Object.hasOwn(PLAY, p)) return player[PLAY[p]](c, b, req.step, go.who(req)); // not under the canvas lock: they write nothing it guards, and take seconds
    const posts = {
      '/__agent/comments': () => side.createComment(c, b),
      '/__agent/reply': () => side.replyComment(c, b),
      '/__agent/resolve': () => side.resolveComment(c, b),
      '/__agent/write': () => {
        if (typeof b.content !== 'string') fail(400, 'content must be a string');
        const outOfScope = writeScope(c, b.file, b.content, b.outOfScope); // held to the locked scope like /__agent/edit
        return { file: b.file, sha: side.writeBoard(c, b.file, b.content, b.expectSha), ...(outOfScope ? { outOfScope } : {}) };
      },
      '/__agent/restore': () => side.restore(c, b),
      '/__agent/checkpoint': () => side.checkpoint(c, b),
      '/__agent/asset': () => side.addAsset(c, b.path),
      '/__agent/board': () => {
        if (b.op === 'kopia') { const n = registry.add(kopia(c)); return { id: n.id, path: n.dir }; }
        if (!Object.hasOwn(ops, b.op)) fail(400, `op must be one of ${[...Object.keys(ops), 'kopia'].join(', ')}`);
        return ops[b.op](c, b);
      },
    };
    return Object.hasOwn(posts, p) ? c.locked(posts[p]) : undefined; // writes run one at a time per canvas
  }

  // Agents wait while the person has stepped in. The shell marks its requests (shell/api.js): the person's own go through.
  async function gate(req, url) {
    if (!url.pathname.startsWith('/__agent/') || req.headers['x-atelier-shell']) return;
    const b = req.method === 'POST' ? await readJson(req) : {}, ref = req.method === 'POST' ? b.canvas : url.searchParams.get('canvas'); // as the routes read it
    if (url.pathname === '/__agent/cmd' && b.op === 'play' && b.args?.steps?.length > 1) fail(400, 'one step at a time here; /__agent/play takes a list');
    if (url.pathname === '/__agent/cmd' && b.op === 'draw') fail(400, 'draw with /__agent/marks, which checks the marks');
    if (url.pathname === '/__agent/cmd' && ['go', 'view', 'turn'].includes(b.op)) fail(400, 'move the view with /__agent/go, and take a picture of it with /__agent/shot, view true: they ask whether you may');
    // A command that names no canvas goes to every open one.
    const ids = ref ? [registry.get(ref)?.id] : url.pathname === '/__agent/cmd' ? shells().map((k) => k.canvas) : [];
    for (const id of new Set(ids.filter(Boolean))) req.step = await pauses.gate(id, req.headers['x-herdr-terminal'] || null, req.method, url.pathname, b);
  }
  // An agent's edit answers through here: once it has run it is counted, and when it makes the agent stuck, done throws
  // and the agent gets that, with the edit's own answer.
  const counted = (res, done) => ({
    on: res.on.bind(res), writeHead(status, h) { this.status = status; this.h = h; },
    end(text) {
      this.headersSent = this.writableEnded = true;
      const out = JSON.parse(text);
      (this.status === 200 ? done(out) : Promise.resolve()).then(() => { res.writeHead(this.status, this.h); res.end(text); }, (e) => sendJson(res, e.status || 500, { ...e.extra, error: e.message }));
    },
  });

  async function handle(req, res, url) {
    const p = url.pathname;
    if (!p.startsWith('/__atelier/') && !p.startsWith('/__agent/')) return sendJson(res, 404, { error: 'not found' });
    if (p === '/__atelier/ping' && req.method === 'GET') return sendJson(res, 200, { ok: true, app: 'atelierd' });
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
    if (p === '/__atelier/events' && req.method === 'GET') return tokenOk(bearer ?? url.searchParams.get('t'), token) ? events(req, res, url) : sendJson(res, 401, { error: 'token required' });
    if (!tokenOk(bearer, token)) return sendJson(res, 401, { error: 'token required' });
    busy++;
    res.once('close', () => { busy--; lastUsed = Date.now(); });
    try {
      await gate(req, url);
      if (req.step?.done) res = counted(res, req.step.done);
      if (mounted.some((m) => m(req, res, url))) return;
      const out = await route(req, res, url);
      if (out === undefined) sendJson(res, 404, { error: 'no such route' });
      else if (out !== null) sendJson(res, 200, out);
    } catch (e) {
      if (!e.status) throw e;
      sendJson(res, e.status, { error: e.message, ...(e.extra || {}) });
    }
  }

  // How long nothing has used atelierd: 0 while a page listens or a request runs.
  handle.idleFor = () => (clients.size || busy ? 0 : Date.now() - lastUsed);
  handle.busy = () => busy > 0;
  handle.close = () => {
    comments.close();
    pauses.close();
    marks.close();
    const gone = thumbs.close();
    clearInterval(heartbeat);
    registry.off('event', broadcast);
    for (const k of clients) k.res.end();
    for (const p of new Set(pending.values())) settle(p, 503, { error: 'atelierd stopped' });
    return gone;
  };
  return handle;
}
