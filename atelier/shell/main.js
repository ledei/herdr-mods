// The shell: opens the canvas, shows a page, keeps the live budget, picks with Select, writes view-state for the
// agents and answers their commands (SSE {type:"cmd"} → the board's bridge → POST /__agent/result).
import * as api from './api.js';
import { createCamera } from './camera.js';
import { createBoards } from './boards.js';
import { createComments } from './comments.js';
import { createScope, boardAt, dragRect, stroke } from './scope.js';
import { createLayers } from './layers.js';
import { createInspector } from './inspector.js';
import { init as initTweaks } from './tweaks.js';
import { init as initVariants } from './variants.js';
import { init as initCapture } from './capture.js';
import { createWarmTooltips } from './tooltip.js';
import { createPagePicker } from './pages.js';
import { frames, halfTyped, watchPerson, watchShell } from './stepin.js';
import { createMarks } from './marks.js';
import { ROOM, createPills } from './pills.js';
import { createMoves } from './moves.js';
import { clock } from './clock.js';
import { LOOKS, createSends } from './board-send.js';

const $ = (id) => document.getElementById(id);
const view = $('view'), layer = $('layer');
const RUNNER = window.webkit?.messageHandlers?.atelierShell ? 'live-webkit' : 'live-chrome';
const CHAT_ICON = '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h9"/><path d="M16 5h6"/><path d="M19 2v6"/>';
const COMMENT_ICON = '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>';
const SLOT_KEY = 'atelier.commentSlot';
const tooltips = createWarmTooltips();
tooltips.attach($('toolbar'));
tooltips.attach($('pages'));
tooltips.attach($('zoom'));
const setState = (state, title, sub = '') => {
  document.body.dataset.state = state;
  if (title !== undefined) $('state').querySelector('.title').textContent = title;
  $('state-sub').textContent = sub;
};

let canvas = null, summary = null, boards = null, camera = null, comments = null, scope = null;
let layers = null, inspector = null, tweaks = null; // T10 layers and inspector, T11 Tweaks (Play)
let variants = null; // T9: variant groups, prop variants, compare, the Versions panel
let marks = null; // what agents draw to show the person something (atelier_mark)
let pills = null; // new boards you can't see, and the way back after an agent moved the view
let turns = null; // whose turn it is to move the view: agents wait for the person's hand
let sends = null; // what the drawing that plays hands to the Quest panel
let capture = null; // T12: marked screenshots, recordings, elements: the tray that goes with the next prompt
let page; // undefined until the first page is shown; null on a canvas without pages
const cams = new Map(); // page → camera, so a page comes back where it was left
const sel = { boards: new Set(), ids: [], labels: new Map(), els: new Map(), el: null }; // els: id → {board, id, bbox, …} each outlined; el: the latest
let tool = 'select';
let hasChatMod = false;
let commentSlotPref = (() => { try { const v = localStorage.getItem(SLOT_KEY); return v === 'annotate' || v === 'comment' || v === 'off' ? v : null; } catch { return null; } })();
const effectiveSlot = () => (hasChatMod ? (commentSlotPref || 'annotate') : 'comment');
let activeDrawer = null; // 'layers' | 'inspector' | null
let moreOpen = false;

// ---------- view-state: at most one PUT per 600 ms, and only when it changed ----------
let viewTimer = 0, viewLast = 0, viewSent = '';
function viewState() {
  const errs = summary.boards.map((r) => boards.get(r.file)).filter((b) => b?.errors.length);
  return {
    canvas: canvas.id, mode: tool === 'none' ? 'play' : 'canvas', page, zoom: Math.round(camera.get().s * 100) / 100,
    visibleArtboards: boards.visible().slice(0, 20).map((b) => b.file),
    selectedArtboards: [...sel.boards].slice(0, 20), selected: sel.ids.slice(-20),
    selection: sel.ids.slice(-5).map((id) => ({ id, kind: 'element', label: sel.labels.get(id) || '' })),
    erroredArtboards: errs.slice(0, 10).map((b) => b.file), firstError: errs[0] ? `${errs[0].file}: ${errs[0].errors[0]}`.slice(0, 300) : null,
    dirty: false, // no edits in the shell yet
    scope: scope?.get() ?? null, openComments: comments?.openCount() ?? 0,
    play: tool === 'none' ? played : null, tweaks: tweaks?.get() ?? null,
    targetSession: capture?.target()?.session ?? null, // the agent picked in the strip (its herdr address): atelier-hook
    context: capture?.context() ?? [], // the tray: atelier-hook gives the target session the items it has not had
  };
}
function queueView() {
  if (!canvas || viewTimer) return;
  viewTimer = setTimeout(() => {
    viewTimer = 0;
    const body = JSON.stringify(viewState());
    if (body === viewSent) return;
    viewSent = body; viewLast = Date.now();
    api.json('PUT', '/__atelier/view', JSON.parse(body)).catch(() => { viewSent = ''; });
  }, Math.max(0, viewLast + 600 - Date.now()));
}

// ---------- selection ----------
function outline() {
  for (const n of layer.querySelectorAll('.elsel')) n.remove();
  for (const b of boards.shown()) { b.el.classList.toggle('sel', sel.boards.has(b.file) && !sel.el); b.lbl.classList.toggle('sel', sel.boards.has(b.file)); }
  comments?.draw(); scope?.draw(); variants?.draw(); marks?.draw();
  for (const e of sel.els.values()) {
    const b = boards.get(e.board);
    if (!b || b.page !== page || !e.bbox || e.covered || tool === 'none') continue;
    const o = document.createElement('div');
    o.className = 'elsel';
    o.style.cssText = `left:${b.x + e.bbox[0]}px;top:${b.y + e.bbox[1]}px;width:${e.bbox[2]}px;height:${e.bbox[3]}px`;
    layer.append(o);
  }
}
// add (Cmd- or Shift-click): the element joins the selection, or leaves it when it is in it already; on another board
// it starts a new one. sel.el is the latest element: the inspector shows it, and a scope locks it alone (scope.js
// locks one element, as before; the others stay selected for the agent, in view-state selected and selection).
function select({ board = null, element = null, add = false } = {}) {
  const more = add && element && sel.el?.board === board;
  if (!more) { sel.ids = []; sel.labels = new Map(); sel.els = new Map(); }
  if (more && sel.els.has(element.id)) { sel.ids = sel.ids.filter((id) => id !== element.id); sel.labels.delete(element.id); sel.els.delete(element.id); }
  else if (element) { sel.ids.push(element.id); sel.labels.set(element.id, element.label); sel.els.set(element.id, { ...element, board }); }
  sel.boards = new Set(board ? [board] : []);
  sel.el = sel.els.get(sel.ids.at(-1)) ?? null;
  if (board) turns?.picked();
  outline();
  if (!board) activeDrawer = null;
  if (!sel.el && inspector?.isOpen()) {
    inspector.setOpen(false);
    if (activeDrawer === 'inspector') activeDrawer = null;
  }
  layers?.show(board, sel.el?.id ?? null, sel.ids);
  inspector?.show(sel.el ? { ...sel.el } : null);
  errorCard(board && boards.get(board));
  syncToolbar();
  boards.budget(keep);
  tweaks?.retarget(); playCheck();
  queueView();
}
const keep = (b) => sel.boards.has(b.file);
// What is selected, for Back; and again, but for what is gone since.
const selection = () => ({ board: [...sel.boards][0] ?? null, elements: [...sel.els.values()] });
function reselect({ board, elements }) {
  const b = board && boards.get(board);
  if (!b || b.page !== page) return select();
  select({ board });
  for (const element of elements) select({ board, element, add: true });
  refreshOutline(b); // it may have moved
}
// Play: the board being played (the selected one, else the first on screen), as Tweaks takes it, and whether it is
// still: from a wait when it becomes the one, then from every agent's wait on it (command()); null until known.
let played = { board: null, settled: null };
// While the view is lifted for a board it stays the one: the lift changes which board is nearest the middle.
const playTarget = () => [...sel.boards][0] || (camera.lifted() && boards.get(liftedFor)?.page === page ? liftedFor : boards.visible()[0]?.file) || null;
function playCheck() {
  if (tool !== 'none') return;
  const f = playTarget(), b = f && boards.get(f);
  if (f === played.board) return;
  played = { board: f, settled: null };
  boards.setPlaying(true, f); // its pill says Stop
  if (b?.frame) boards.ask(b, 'wait', { timeoutMs: 3000 }, { ms: 6000 }).then((r) => { if (played.board === f) { played.settled = !!r?.settled; queueView(); } }, () => {});
  lifting();
}
// ---------- the board you play moves up (PlayUpTryIt) ----------
// Where Tweaks is at the bottom (tweaks.css), over the board that plays, the view moves up until the board is 12 px clear
// of it, but never so far that the board's name goes under the row at the top. No more on a page where the person or an
// agent has moved the view, until Tweaks is closed or opened.
const moved = new Set(); // pages
let liftedFor = null;
let framed = false; // a picture shows another view for a moment (moves.js): no lift there
const down = new Set(); // where the person holds a press: a board's window, or 'shell'. Nothing moves under their hand
const held = () => [...down].some((w) => w === 'shell' || frames().some((f) => f.contentWindow === w)); // a frame may be gone
let taking = 0; // pictures and films being taken: the place was read, so no lift starts or ends meanwhile
/** fn takes a picture or a film: no agent moves the view, a glide is at its end, and the lift waits until fn is done. */
const steady = (fn) => turns.still(async () => {
  camera.land(); taking++;
  try { return await fn(); } finally { taking--; lifting(); }
});
function lifting() {
  if (!tweaks || framed || taking || held()) return;
  const b = tool === 'none' && !full && !moved.has(page) && tweaks.isOpen() && innerWidth < 724 && boards.get(playTarget());
  let y = 0;
  if (b && b.page === page && b.lbl) {
    const { s, ty } = camera.base(), top = ty + b.y * s; // from the camera: at a launch nothing is painted yet
    const over = top + b.h * s + 12 - tweaks.panel.getBoundingClientRect().top;
    const room = top - b.lbl.offsetHeight - 52 - (parseFloat(getComputedStyle(document.body).getPropertyValue('--top')) || 0);
    y = Math.round(Math.max(0, Math.min(over, room)));
  }
  if (y) liftedFor = b.file;
  if (!camera.lift(y, document.body.dataset.state === 'starting')) return;
  boards.budget(keep); marks?.draw(); pills?.update(); queueView();
}
function press(who, kind) {
  if (kind === 'press') { down.add(who); camera?.freeze(); }
  else if (kind === 'release') { if (who) down.delete(who); else for (const w of down) if (w !== 'shell') down.delete(w); lifting(); }
}
/** The person or an agent changed the view of this page. */
function viewMoved() {
  if (tool !== 'none' || !tweaks?.wanted()) return;
  camera.fold();
  moved.add(page);
}
// After a hot swap or an agent's steps the element may have moved, gone, or be under the next screen (or out again).
async function refreshOutline(b) {
  const mine = [...sel.els.values()].filter((e) => e.board === b.file);
  if (!mine.length) return;
  await Promise.all(mine.map(async (e) => {
    try { const r = await boards.ask(b, 'bbox', { id: e.id }); e.bbox = r?.bbox ?? null; e.covered = !!r?.covered; } catch { e.bbox = null; }
  }));
  outline();
}
async function pick(b, e) {
  const r = b.el.getBoundingClientRect(), { s } = camera.get();
  const x = (e.clientX - r.left) / s, y = (e.clientY - r.top) / s;
  if (!b.frame || !b.booted) return select({ board: b.file }); // a snapshot: the board, made live for the next pick
  try {
    const hit = await boards.ask(b, 'at', { x, y }, { ms: 3000 });
    select(hit ? { board: b.file, element: hit, add: e.metaKey || e.shiftKey } : { board: b.file });
  } catch { select({ board: b.file }); }
}
function errorCard(b) {
  const card = $('errcard');
  card.hidden = !b?.errors.length;
  if (card.hidden) return;
  card.querySelector('b').textContent = b.label;
  const msg = b.errors[0].trim();
  card.querySelector('p').textContent = `${msg}${/[.!?]$/.test(msg) ? '' : '.'} The board still runs. Agents see this error too.`;
}
$('errcard').querySelector('.x').onclick = () => { $('errcard').hidden = true; };

// ---------- pointer: a click selects (name strip: the board; inside a board with Select: the element). A drag that starts
// on a board or its name strip with Select moves that board (Cmd-Z puts it back); any other drag, and two-finger
// scroll anywhere, pans ----------
let drag = null;
const moves = []; // {file, from, to}: the person's board moves, newest last
const hits = (e) => {
  const all = document.elementsFromPoint(e.clientX, e.clientY);
  return { all, lbl: all.find((n) => n.classList?.contains('lbl')), board: all.find((n) => n.classList?.contains('board')) };
};
// Canvas px under the pointer.
const world = (e) => { const { s, tx, ty } = camera.get(); return { x: (e.clientX - tx) / s, y: (e.clientY - ty) / s }; };
function moveBoard(file, { x, y }) {
  if (!boards.move(file, x, y)) return false;
  outline(); // rings, pins, scope and variant frames follow
  return true;
}
// The board in hand, and its strip, lie above the others.
const holdBoard = (file, on) => { const b = boards.get(file); for (const n of [b?.el, b?.lbl]) n?.classList.toggle('held', on); };
// A dropped board stays above the ones it covers. Drawing order only, nothing saved.
// shortcut: only the latest drop is raised; keep an order if overlapping stacks become common.
function raise(file) {
  for (const n of layer.querySelectorAll('.dropped')) n.classList.remove('dropped');
  const b = boards.get(file); for (const n of [b?.el, b?.lbl]) n?.classList.add('dropped');
}
const unsaved = new Map(); // file → {n: saves under way, filed: where canvas.json has the board, failed}
function saveMove(file, to, from) {
  const u = unsaved.get(file) ?? { n: 0, filed: from };
  unsaved.set(file, u);
  u.n++;
  api.json('POST', '/__agent/board', { canvas: canvas.id, op: 'move', file, ...to })
    .then(() => { u.filed = to; }, () => { u.failed = true; })
    .finally(() => {
      if (--u.n) return;
      unsaved.delete(file);
      if (!u.failed) return;
      moveBoard(file, u.filed); // not saved: back, then to what canvas.json says now (someone else may have moved it)
      reloadCanvas().catch(() => {});
    });
}
function annotateDown(e) {
  const hit = boardAt(e, boards, camera);
  if (!hit) return false;
  dragRect(e, hit, { layer, camera }, async ({ b, rect, x, y }) => {
    if (rect) { capture?.snapRegion(b, rect); return; }
    const at = await boards.ask(b, 'at', { x, y }, { pin: !(b.frame && b.booted), ms: 10000 }).catch(() => null);
    if (at) {
      select({ board: b.file, element: at, add: e.metaKey || e.shiftKey });
      capture?.addElement(b.file, at.id, at.label, { direct: true });
    } else {
      select({ board: b.file });
      capture?.addSelection({ board: b.file });
    }
  });
  return true;
}
// The person moves the view, or fits it, or goes to another page: what an agent does with it ends first.
const mine = () => { turns?.mine(); viewMoved(); };
view.addEventListener('pointerdown', () => camera?.stop(), true); // an agent's has stopped by now (watchShell)
view.addEventListener('pointerdown', (e) => {
  if (moreOpen) setMoreOpen(false);
  if ((e.button !== 0 && e.button !== 1) || full) return; // Play full screen: the gutter holds the board
  if (e.button === 0 && (tool === 'comment' ? comments.down(e) : tool === 'area' ? scope.down(e) : tool === 'annotate' && annotateDown(e))) return; // a pin, an area, or annotate-to-chat
  drag = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
  if (e.button === 0 && tool === 'select' && boards) {
    const top = hits(e).all.find((n) => n.classList?.contains('lbl') || n.classList?.contains('board')); // what is seen on top
    const b = boards.get(top?.dataset.file);
    if (b) { const at = world(e); drag.board = { file: b.file, from: { x: b.x, y: b.y }, dx: b.x - at.x, dy: b.y - at.y }; }
  }
  view.setPointerCapture(e.pointerId);
});
view.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  if (!drag.moved) { drag.moved = true; view.classList.add('panning'); if (drag.board) holdBoard(drag.board.file, true); }
  drag.x = e.clientX; drag.y = e.clientY;
  const m = drag.board;
  if (!m) { mine(); return camera.pan(dx, dy); }
  const at = world(e); // from the camera as it is now: a scroll during the drag carries the board along
  if (!m.to) steppedIn();
  m.to = { x: Math.round(at.x + m.dx), y: Math.round(at.y + m.dy) };
  moveBoard(m.file, m.to);
});
view.addEventListener('pointerup', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { moved, board: m } = drag;
  drag = null;
  view.classList.remove('panning');
  if (m) holdBoard(m.file, false);
  if (moved && m?.to) { raise(m.file); moves.push(m); saveMove(m.file, m.to, m.from); boards.budget(keep); queueView(); }
  if (moved || e.button !== 0) return;
  const { all: hit, lbl, board } = hits(e);
  if (board && hit.some((n) => n.classList?.contains('retry'))) return boards.retryThumb(board.dataset.file);
  if (lbl) return select({ board: lbl.dataset.file });
  if (board && tool === 'select') return pick(boards.get(board.dataset.file), e);
  if (!board) select();
});
// A drag given up (pointercancel, Esc): the board goes back, nothing is saved.
function dropDrag() {
  if (drag?.board) holdBoard(drag.board.file, false);
  if (drag?.board?.to) moveBoard(drag.board.file, drag.board.from);
  drag = null; view.classList.remove('panning');
}
view.addEventListener('pointercancel', dropDrag);
// A release can be lost: then the drag ends as a press ends in watchShell.
addEventListener('pointermove', (e) => { if (drag && !e.buttons) dropDrag(); }, true);
addEventListener('blur', (e) => { if (e.target === window) dropDrag(); });
document.addEventListener('contextmenu', (e) => e.preventDefault()); // no WebKit Back/Reload menu in the canvas

// ---------- toolbar, drawers, pages, zoom, keys ----------
function stageCurrentSelection() {
  const board = sel.el?.board || [...sel.boards][0];
  if (!board) return false;
  capture?.addSelection({ board, elements: [...sel.els.values()] });
  return true;
}
function closeDrawers() {
  activeDrawer = null;
  layers?.setOpen(false);
  inspector?.setOpen(false);
}
function toggleDrawer(name, keepOther = false) {
  if (tool === 'none' || !sel.boards.size) return;
  if (name === 'inspector' && !sel.el) return;
  const target = name === 'layers' ? layers : inspector;
  const other = name === 'layers' ? inspector : layers;
  if (!target) return;
  const next = !target.isOpen();
  if (next) {
    if (tool === 'comment') setTool('select');
    variants?.closePanel();
    if (!keepOther) other?.setOpen(false);
    target.setOpen(true);
    activeDrawer = name;
  } else {
    target.setOpen(false);
    activeDrawer = other?.isOpen() ? (name === 'layers' ? 'inspector' : 'layers') : null;
  }
  syncToolbar();
}
function setMoreOpen(on) {
  const menuEl = $('tb-more'), btn = $('tb-more-btn');
  moreOpen = Boolean(on);
  if (!menuEl || !btn) return;
  menuEl.hidden = !moreOpen;
  btn.setAttribute('aria-expanded', String(moreOpen));
  if (moreOpen) {
    if (pagePicker.isOpen()) pagePicker.setOpen(false);
    tooltips.hide(true);
    syncToolbar();
    const r = btn.getBoundingClientRect();
    const mw = menuEl.offsetWidth || 216;
    const left = Math.round(Math.min(Math.max(8, r.right - mw), Math.max(8, innerWidth - mw - 8)));
    const bottom = Math.round(innerHeight - r.top + 10);
    menuEl.style.left = `${left}px`;
    menuEl.style.bottom = `${bottom}px`;
  }
}
function syncToolbar() {
  const tb = $('toolbar');
  if (!tb) return;
  const slot = effectiveSlot();
  const slotBtn = $('tb-chat-or-comment');
  if (slotBtn) {
    slotBtn.hidden = slot === 'off';
    if (slot === 'annotate') {
      slotBtn.dataset.tool = 'annotate';
      const svg = slotBtn.querySelector('svg');
      if (svg && svg.dataset.kind !== 'annotate') { svg.dataset.kind = 'annotate'; svg.innerHTML = CHAT_ICON; }
      const tip = sel.boards.size && tool !== 'annotate' ? 'Add selection to chat' : 'Add to chat';
      slotBtn.setAttribute('aria-label', `${tip} (C)`);
      tooltips.setTip(slotBtn, tip, 'C');
    } else if (slot === 'comment') {
      slotBtn.dataset.tool = 'comment';
      const svg = slotBtn.querySelector('svg');
      if (svg && svg.dataset.kind !== 'comment') { svg.dataset.kind = 'comment'; svg.innerHTML = COMMENT_ICON; }
      slotBtn.setAttribute('aria-label', 'Comment (C)');
      tooltips.setTip(slotBtn, 'Comment', 'C');
    }
  }
  const ctx = $('tb-ctx');
  const play = tool === 'none', hasBoard = sel.boards.size > 0 && !play;
  if (ctx) ctx.hidden = !hasBoard && !play;
  const inspBtn = $('tb-inspector');
  if (inspBtn) inspBtn.hidden = play || !sel.el;
  $('tb-layers').hidden = play;
  syncTweaks();
  const sendSelBtn = $('tb-send-sel');
  if (sendSelBtn) sendSelBtn.hidden = !(hasBoard && hasChatMod);
  $('tb-layers')?.setAttribute('aria-pressed', String(Boolean(layers?.isOpen())));
  inspBtn?.setAttribute('aria-pressed', String(Boolean(inspector?.isOpen())));
  $('tb-markup')?.setAttribute('aria-pressed', String(Boolean(capture?.isPicking())));
  $('tb-more-btn')?.setAttribute('aria-pressed', String(moreOpen));
  for (const b of tb.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  const slotRow = $('tb-slot-row');
  if (slotRow) {
    slotRow.hidden = !hasChatMod;
    for (const r of slotRow.querySelectorAll('[data-slot]')) r.setAttribute('aria-checked', String(r.dataset.slot === slot));
  }
  const verDot = $('tb-more')?.querySelector('.tb-dot');
  if (verDot) verDot.hidden = !variants?.isOpen();
  badge();
  pills?.update();
}
// The Tweaks button, there while a board plays: pressed while the panel shows, a dot when something is changed.
function syncTweaks() {
  const btn = $('tb-tweaks'), changed = Boolean(tweaks?.get());
  btn.hidden = tool !== 'none';
  btn.setAttribute('aria-pressed', String(Boolean(tweaks?.isOpen())));
  btn.setAttribute('aria-label', changed ? 'Tweaks, something is changed' : 'Tweaks');
  const tip = changed ? 'Tweaks: something is changed' : 'Tweaks';
  if (btn.dataset.tip !== tip) tooltips.setTip(btn, tip);
  btn.querySelector('.tw-dot').hidden = !changed;
}
// At the bottom (tweaks.css) Tweaks and the open tray have the same place, so they take turns.
const trayTurn = () => { tweaks?.setAside(innerWidth < 724 && Boolean(capture?.trayOpen())); lifting(); }; // the tray moves the panel
function setTool(t) {
  tool = t;
  document.body.classList.toggle('select', t === 'select');
  document.body.classList.toggle('marking', t === 'comment' || t === 'area' || t === 'annotate'); // the shell takes the clicks, as with Select
  document.body.classList.toggle('commenting', t === 'comment'); // shell.css: the comments panel has the right side
  if (t !== 'select' && capture?.isPicking()) capture.stopPicking();
  if (rightPanel(t)) {
    if (variants?.isOpen()) variants.closePanel();
    closeDrawers();
  }
  comments?.setTool(t === 'comment');
  modeSwitch();
  syncToolbar();
  queueView();
}
const rightPanel = (t) => t === 'comment' || t === 'none'; // tools with a panel on the right: Comments, Tweaks
$('tb-chat-or-comment').onclick = () => {
  if (effectiveSlot() === 'annotate') {
    if (tool !== 'annotate' && sel.boards.size) { stageCurrentSelection(); return; }
    setTool(tool === 'annotate' ? 'select' : 'annotate');
    return;
  }
  setTool(tool === 'comment' ? 'select' : 'comment');
};
$('toolbar').querySelector('[data-tool="select"]').onclick = () => setTool(tool === 'select' ? 'none' : 'select');
$('tb-markup').onclick = () => { setMoreOpen(false); capture?.pickRegion(); syncToolbar(); };
$('tb-more-btn').onclick = (e) => { e.stopPropagation(); setMoreOpen(!moreOpen); };
$('tb-layers').onclick = (e) => toggleDrawer('layers', e.shiftKey && innerWidth >= 900);
$('tb-inspector').onclick = (e) => toggleDrawer('inspector', e.shiftKey && innerWidth >= 900);
$('tb-tweaks').onclick = () => tweaks?.toggle();
$('tb-send-sel').onclick = () => stageCurrentSelection();
$('tb-more').addEventListener('click', (e) => {
  const slotBtn = e.target.closest?.('[data-slot]');
  if (slotBtn) {
    commentSlotPref = slotBtn.dataset.slot;
    try { localStorage.setItem(SLOT_KEY, commentSlotPref); } catch {}
    if (tool === 'annotate' && commentSlotPref !== 'annotate') setTool('select');
    else if (tool === 'comment' && commentSlotPref === 'off') setTool('select');
    syncToolbar();
    return;
  }
  const item = e.target.closest?.('[data-more]');
  if (!item) return;
  const action = item.dataset.more;
  setMoreOpen(false);
  if (action === 'area') setTool(tool === 'area' ? 'select' : 'area');
  else if (action === 'screenshot') capture?.screenshot();
  else if (action === 'record') capture?.record();
  else if (action === 'versions') {
    if (!variants?.isOpen() && rightPanel(tool)) setTool('select');
    variants?.togglePanel();
  } else if (action === 'comments') setTool(tool === 'comment' ? 'select' : 'comment');
});
addEventListener('pointerdown', (e) => {
  if (moreOpen && !$('tb-more')?.contains(e.target) && e.target.closest?.('#tb-more-btn') !== $('tb-more-btn')) setMoreOpen(false);
}, true);
addEventListener('blur', () => { if (moreOpen) setMoreOpen(false); });
// ---------- Design / Play ----------
// Play is no shell tool at all: clicks, taps and keys go to the boards. Design brings Select back. Each board's name
// strip has a Play pill (as in Claude Design): its menu plays that board on the canvas or full screen; Stop while it plays.
function modeSwitch() {
  const play = tool === 'none';
  boards?.setPlaying(play, play ? playTarget() : null);
  if (!play) press(null, 'release'); // a board that stops never says that its press ended
  if (!play && $('tb-ctx').contains(document.activeElement)) view.focus({ preventScroll: true }); // the Tweaks button goes
  capture?.setPlaying(play); // folds the tray, so Tweaks can have its place
  tweaks?.setPlaying(play);
  if (boards) outline(); // the element outline is Design's: not over a board being played
  turns?.release();
  if (play) playCheck(); else { played = { board: null, settled: null }; leaveFull(); }
}
function playBoard(b, whole) {
  if (!sel.boards.has(b.file)) select({ board: b.file }); // the target (playTarget); a picked element in it stays
  setTool('none');
  if (!whole) return;
  turns?.mine(); // not viewMoved: the view comes back when full screen ends
  full = { b, cam: camera.base(), asked: viewMode !== 'full' };
  document.body.classList.add('playfull');
  b.el.classList.add('solo');
  marks.draw();
  hide(true);
  camera.hold(true);
  fitSolo();
  pills.update();
  if (full.asked) post({ type: 'full' });
}
// Play full screen: the board alone, fitted with an 8 px gutter; the canvas chrome hidden (shell.css body.playfull) and
// herdr's chat too (the mod's full screen, asked only when not in it already). Leaving puts back the camera and the view.
let full = null, viewMode = 'panel';
// Out of reach while hidden: the other boards (their frames still run an agent's steps), every name strip and pill.
const hide = (on) => { for (const n of layer.children) n.inert = on && !n.classList.contains('solo'); };
new MutationObserver(() => { if (full) hide(true); }).observe(layer, { childList: true }); // boards an agent brings in meanwhile
const fitSolo = () => camera.fit(full.b, { pad: 8, top: document.body.classList.contains('popped') ? 44 : 8, bottom: 8, most: 2 });
function leaveFull() {
  if (!full) return;
  const { b, cam, asked } = full;
  full = null;
  document.body.classList.remove('playfull');
  b.el?.classList.remove('solo');
  marks.draw();
  hide(false);
  camera.hold(false);
  camera.set(cam);
  lifting();
  if (asked && viewMode === 'full') post({ type: 'esc' });
}
// The pill's menu: right under the strip, keys (arrows, Enter, Esc or Tab give the focus back), closed by a click
// elsewhere or in a frame, a camera move or a page switch. Opened by key its first item has the focus; by mouse the menu
// itself, so no item looks picked.
const menu = document.createElement('div');
menu.className = 'pmenu'; menu.setAttribute('role', 'menu'); menu.tabIndex = -1; menu.hidden = true;
document.body.append(menu);
let menuFor = null; // the pill it opened from
addEventListener('resize', () => closeMenu(false)); // placed once, by the pill's place then
function closeMenu(refocus) {
  if (menu.hidden) return;
  if (refocus) menuFor?.focus(); else if (menu.contains(document.activeElement)) document.activeElement.blur(); // a hidden item would take the next Esc
  menu.hidden = true; menuFor = null;
}
function playPill(b, e) {
  if (tool === 'none' && played.board === b.file) return setTool('select'); // Stop
  const pill = b.lbl.querySelector('.play');
  if (menuFor === pill) return closeMenu(true);
  menuFor = pill;
  menu.setAttribute('aria-label', `Play ${b.label}`);
  menu.replaceChildren(...[['Play on canvas', false], ['Play full screen', true]].map(([text, whole]) => {
    const i = document.createElement('button');
    i.type = 'button'; i.tabIndex = -1; i.setAttribute('role', 'menuitem'); i.textContent = text;
    i.onclick = () => { closeMenu(false); playBoard(b, whole); };
    return i;
  }));
  const r = pill.firstChild.getBoundingClientRect();
  menu.style.cssText = `top:${b.lbl.getBoundingClientRect().bottom}px;right:${Math.max(8, innerWidth - r.right)}px`;
  menu.hidden = false;
  (e?.detail === 0 ? menu.firstChild : menu).focus();
}
menu.addEventListener('keydown', (e) => {
  const items = [...menu.children], n = items.length, down = e.key === 'ArrowDown';
  const i = items.indexOf(document.activeElement), from = i < 0 && !down ? 0 : i; // from none: Down the first, Up the last
  if (down || e.key === 'ArrowUp') items[(from + (down ? 1 : n - 1)) % n].focus();
  else if (e.key === 'Escape' || e.key === 'Tab') closeMenu(true); // the focus back on the pill
  else return;
  e.preventDefault(); e.stopPropagation();
});
addEventListener('pointerdown', (e) => { if (!menu.contains(e.target) && e.target.closest?.('.play') !== menuFor) closeMenu(false); }, true);
addEventListener('blur', () => closeMenu(false)); // a click in a board's frame
// Room at the top for the page tabs and the page title (22 px, screen-sized, above the name strips).
const pageRoom = () => ({ top: ($('pages').hidden ? 16 : 56) + 64 });
const fitPage = (animate) => camera.fit(boards.bounds(), { animate, ...pageRoom() });
const pageTitle = (pid) => (summary.pages?.length ? (summary.pages.find((p) => p.id === pid)?.name || pid) : summary.title) || '';
$('zoom').onclick = () => { mine(); fitPage(true); };
// Esc (here or in a board) clears a selection; with none, it goes to the mod (full screen: the chat comes back).
// An open comment or an unlocked area goes first; a locked scope stays (it has its own unlock button).
// Play full screen: Esc stops it, back to Design and the view it came from.
const esc = () => {
  if (pagePicker.isOpen()) { pagePicker.setOpen(false); return; }
  if (moreOpen) { setMoreOpen(false); return; }
  if (capture?.isPicking()) { capture.stopPicking(); syncToolbar(); return; }
  if (comments?.escape() || scope?.escape()) return;
  if (variants?.isOpen()) { variants.closePanel(); syncToolbar(); return; }
  if (layers?.isOpen() || inspector?.isOpen()) { closeDrawers(); syncToolbar(); return; }
  if (full) { setTool('select'); return; }
  if (tweaks?.isOpen()) { tweaks.toggle(); return; }
  if (tool !== 'select') { setTool('select'); return; }
  if (sel.boards.size || sel.ids.length) { select(); return; }
  post({ type: 'esc' });
};
addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, [contenteditable]')) return;
  if (e.key === 'Escape') return drag?.board?.to ? dropDrag() : esc();
  if (!boards) return;
  if (e.key === 'z' && e.metaKey && !e.shiftKey && !drag && moves.length) {
    e.preventDefault();
    const m = moves.pop(), b = boards.get(m.file);
    // Someone else moved it since: their place stays.
    if (b?.x === m.to.x && b.y === m.to.y && moveBoard(m.file, m.from)) { steppedIn(); saveMove(m.file, m.from, m.to); }
  } else if (e.metaKey || e.ctrlKey || e.altKey) return;
  else if (e.key === 'v' || e.key === 'V') setTool(tool === 'select' ? 'none' : 'select');
  else if (e.key === 'C' && e.shiftKey) setTool(tool === 'comment' ? 'select' : 'comment');
  else if (e.key === 'c' || e.key === 'C') $('tb-chat-or-comment')?.click();
  else if (e.key === 'r') setTool(tool === 'area' ? 'select' : 'area');
  else if (e.key === 'R' && e.shiftKey) capture?.record();
  else if (e.key === 'm' || e.key === 'M') { capture?.pickRegion(); syncToolbar(); }
  else if (e.key === 's' || e.key === 'S') capture?.screenshot();
  else if ((e.key === 'p' || e.key === 'P') && !e.shiftKey && (summary?.pages?.length ?? 0) > 1) { e.preventDefault(); pagePicker.toggle(); }
  else if (e.key === 'l' || e.key === 'L') toggleDrawer('layers', e.shiftKey && innerWidth >= 900);
  else if (e.key === 'i' || e.key === 'I') toggleDrawer('inspector', e.shiftKey && innerWidth >= 900);
  else if (e.key === '!' && e.shiftKey && !full) { mine(); fitPage(true); }
});
const steppedIn = watchPerson({
  playing: () => tool === 'none',
  stepIn: async () => { if (boards) await api.json('POST', '/__atelier/stepin', { canvas: canvas.id }); },
  hand: (kind, frame) => {
    if (kind === 'press') turns.press(frame); else if (kind === 'release') turns.release(frame); else turns.used();
    press(frame, kind);
    // The played board has the mouse, so a drag that is still set has lost its release, and so has the shell's press.
    if (drag && frame && kind !== 'use') { dropDrag(); turns.shell('release'); press('shell', 'release'); }
  },
});
watchShell((kind) => { turns?.shell(kind); press('shell', kind); });
const pagePicker = createPagePicker({
  button: $('pages'),
  popover: $('pages-pop'),
  tooltips,
  onSelect: (pid) => { turns?.mine(); showPage(pid); }, // another page is no move of this one
  onOpenChange: (on) => { if (on && moreOpen) setMoreOpen(false); },
});
function tabs() {
  pagePicker.update({ pages: summary.pages || [], boards: summary.boards || [], activePage: page });
}

// ---------- pages ----------
function showPage(pid, focus) {
  if (page !== undefined) cams.set(page, camera.base());
  closeMenu(false);
  if (pid !== page) marks.clear();
  page = pid;
  Object.assign(sel, { boards: new Set(), ids: [], labels: new Map(), els: new Map(), el: null });
  outline(); // clears the ring on the page that goes
  layers?.show(null); inspector?.show(null);
  errorCard(null);
  const first = summary.pages?.[0]?.id ?? null;
  boards.showPage(pid, summary.notes, first, pageTitle(pid));
  tabs();
  const f = focus && boards.get(focus);
  if (f) camera.fit({ x: f.x, y: f.y - 30, w: f.w, h: f.h + 30 });
  else if (cams.has(pid)) camera.set(cams.get(pid));
  else fitPage(false);
  boards.budget(keep); // first: the boards going live take their snapshots last
  boards.wantThumbs();
  comments.draw(); scope.draw(); variants.draw(); // the page's pins and scope (showPage cleared the layer)
  pills.update();
  queueView();
}
// The New board pill: its boards, together; one alone is selected, so you see which one is new.
function goTo(list, rect) {
  turns?.mine();
  const here = list[0].page === page;
  if (!here) showPage(list[0].page);
  viewMoved();
  camera.fit(rect, { ...ROOM, animate: here });
  select(list.length === 1 ? { board: list[0].file } : {});
}

// ---------- events from atelierd ----------
async function onEvent(ev) {
  if (ev.canvas && ev.canvas !== canvas.id) return;
  variants.onEvent(ev); // groups, compare, a board file changed
  if (ev.type === 'cmd') return command(ev);
  if (ev.type === 'props') return tweaks.refresh(ev.board, true); // an agent's atelier_props set or reset
  if (ev.type === 'settings') return tweaks.chosen(ev.tweaksOpen); // opened or closed in another view
  if (ev.type === 'thumb') return ev.error ? boards.thumbFailed(ev.file) : boards.thumbReady(ev.file);
  if (ev.type === 'marks-clear') return marks.clear(ev.by); // a pause, a Take back, drives off
  if (ev.type === 'comments') return comments.reload();
  if (ev.type === 'context-taken') return capture.taken(Array.isArray(ev.ids) ? ev.ids : []); // the hook put them in a prompt
  if (ev.type !== 'file') return;
  if (ev.file === 'canvas.json') return reloadCanvas();
  if (ev.file.endsWith('.dc.html')) comments.fileChanged(ev.file);
  await boards.fileChanged(ev.file);
}
// An agent's command for one board: forwarded to its bridge (live first, over the budget if need be), answered with the runner.
async function command(ev) {
  if (ev.op === 'shot') return liveShot(ev);
  if (ev.op === 'go' || ev.op === 'view') return askTurn(ev);
  if (ev.op === 'turn') return takeTurn(ev);
  if (ev.op === 'frames') return capture.frames(ev); // atelier_record live: native frames
  const { board, ...args } = ev.args && typeof ev.args === 'object' ? ev.args : {};
  let out, stepped = null;
  try {
    if (ev.op === 'draw') { out = { id: ev.id, result: await marks.add(args) }; return; }
    const b = typeof board === 'string' ? boards.get(board) : null;
    if (!b) throw new Error(board ? `no board ${board} on this canvas` : 'args.board is required');
    const ms = Number.isFinite(ev.ms) ? Math.min(Math.max(ev.ms, 1), 60000) : 15000; // the server stops waiting after ms
    if (!LOOKS.includes(ev.op)) stepped = sends.step(b.file);
    const r = await boards.ask(b, ev.op, args, { pin: true, ms });
    out = { id: ev.id, result: r && typeof r === 'object' && !Array.isArray(r) ? { ...r, runner: RUNNER } : r };
    if (['play', 'state', 'wait'].includes(ev.op)) refreshOutline(b); // an agent's steps change the board under the outline
    if (ev.op === 'wait' && board === played.board && typeof r?.settled === 'boolean' && played.settled !== r.settled) { played.settled = r.settled; queueView(); }
  } catch (e) { out = { id: ev.id, error: String(e.message || e) }; } finally { stepped?.(); api.json('POST', '/__agent/result', out).catch(() => {}); }
}
// ---------- agents that move the view (moves.js) ----------
// Two trips: here a move, or a picture of the view, waits until it is free. atelierd then looks at the pause, a Take back
// and Block once more, and says turn. Every open view is asked by itself; only the one on the person's screen says yes.
const HIDDEN = "This canvas is not on the person's screen now";
const answer = (ev, out) => api.json('POST', '/__agent/result', { id: ev.id, ...out, ...(document.hidden ? { hidden: true } : {}) });
async function askTurn(ev) {
  let turn;
  try {
    if (document.hidden) throw new Error(HIDDEN);
    if (!turns || document.body.dataset.state !== 'ready') throw new Error('Atelier is still opening this canvas');
    turn = await turns.enter(ev.op === 'go' || ev.args?.moves === true);
  } catch (e) { return answer(ev, { error: e.message }).catch(() => {}); }
  return answer(ev, { result: { turn } }).catch(() => turns.drop(turn)); // nobody waits for it: another view was first
}
async function takeTurn(ev) {
  const { turn, drop, go, picture } = ev.args ?? {};
  if (drop) { turns?.drop(turn); return answer(ev, { result: {} }).catch(() => {}); }
  let out;
  try {
    if (!turns) throw new Error('That turn is over');
    if (go?.compare) go.to = await variants.compared(go.compare); // before run: it looks at the person's hand last
    out = { result: await turns.run(turn, async () => {
      if (document.hidden) throw new Error(HIDDEN);
      if (picture) return liveView(picture);
      const r = await turns.go(go), { s, tx, ty } = camera.get(), { W, H } = camera.size();
      return { ...r, page, zoom: Math.round(s * 1000) / 1000, view: { x: -tx / s, y: -ty / s, w: W / s, h: H / s } };
    }) };
  } catch (e) { turns?.drop(turn); out = { error: String(e.message || e) }; }
  answer(ev, out).catch(() => {});
}
// ---------- live shots ----------
// atelier_shot on the live board: wait in the board until it is still, then a native snapshot of its rect on screen.
// The page cannot capture a cross-origin frame, so the mod asks atelier-web (into its shots folder, named by ref,
// where atelierd collects it); window.__atelierShot(ref, {w, h} | {error}) brings the answer back.
const shots = new Map(); // ref → resolve
window.__atelierShot = (ref, r) => { const done = shots.get(ref); shots.delete(ref); done?.(r); return !!done; };
// The canvas chrome: toolbar, tabs, outline, comment pins, scope, panels, toasts. Hidden until the returned nodes are shown.
// keepTitles: the group frames and variant titles stay, their Keep / New variant bars go (a view shot's canvas
// content; a board shot drops them all).
function hideChrome(keepTitles = false) {
  const hide = [$('toolbar'), $('tb-more'), $('pages'), $('pages-pop'), $('zoom'), $('errcard'), marks.root, layer.querySelector('.elsel'), ...document.querySelectorAll(`.wt-shell, .marks, .cpanel, .ctoast, .lpanel, .ipanel, .tweaks, ${keepTitles ? '.vbar, ' : '.vmarks, '}.vpanel, .cap-tray, .cap-toast`)].filter(Boolean);
  for (const n of hide) n.style.visibility = 'hidden';
  return hide;
}
// rect in page px; width: the snapshot's width in points (the helper scales it by the screen), else the rect's.
async function nativeShot(ref, rect, width) {
  const snap = await new Promise((ok, no) => {
    const t = setTimeout(() => { shots.delete(ref); no(new Error('the native snapshot did not answer')); }, 10000);
    shots.set(ref, (x) => { clearTimeout(t); ok(x); });
    post({ type: 'snapshot', ref, rect, ...(width ? { width } : {}) });
  });
  if (snap?.error) throw new Error(`native snapshot: ${snap.error}`);
  return snap;
}
async function liveShot(ev) {
  const { board, ref, id, region, force, timeoutMs } = ev.args && typeof ev.args === 'object' ? ev.args : {};
  let out;
  let hide = [], shown = null;
  try {
    const b = typeof board === 'string' ? boards.get(board) : null;
    if (!b) throw new Error(board ? `no board ${board} on this canvas` : 'args.board is required');
    if (!window.webkit?.messageHandlers?.atelierShell) throw new Error('live shots need the native view in herdr; use runner "headless"');
    if (typeof ref !== 'string' || !/^[0-9a-f-]{36}$/.test(ref)) throw new Error('bad shot ref');
    const ms = Math.min(Math.max(Number(timeoutMs) || 5000, 300), 20000);
    const w = await boards.ask(b, 'wait', { timeoutMs: ms }, { pin: true, ms: ms + 3000 });
    if (!w.settled && !force) { out = { id: ev.id, result: { ...w, runner: RUNNER } }; return; } // atelierd refuses it
    let box = [0, 0, b.w, b.h];
    if (typeof id === 'string') { const r = await boards.ask(b, 'bbox', { id }, { pin: true, ms: 5000 }); if (!r) throw new Error('no rendered element with that id'); box = r.bbox; }
    else if (region) box = [region.x, region.y, region.w, region.h];
    const scale = await steady(async () => {
      const r = b.el.getBoundingClientRect(), s = r.width / b.w;
      // Whole pixels inside the board's edges: a half-covered edge pixel would blend in whatever is beside the board.
      const l = r.left + box[0] * s, t = r.top + box[1] * s, x = Math.ceil(l), y = Math.ceil(t);
      const rect = { x, y, w: Math.floor(l + box[2] * s) - x, h: Math.floor(t + box[3] * s) - y };
      if (b.page !== page || rect.w < 1 || rect.h < 1 || rect.x < 0 || rect.y < 0 || rect.x + rect.w > innerWidth || rect.y + rect.h > innerHeight) {
        throw new Error('that part of the board is not fully on screen in Atelier; bring it into view, or use runner "headless"');
      }
      hide = hideChrome(); // the board alone
      shown = pills.pose();
      await nativeShot(ref, rect);
      return s;
    });
    out = { id: ev.id, result: { settled: w.settled, ms: w.ms, running: w.running, scale: Math.round(scale * 1000) / 1000, runner: RUNNER } };
  } catch (e) { out = { id: ev.id, error: String(e.message || e) }; } finally {
    for (const n of hide) n.style.visibility = '';
    shown?.();
    api.json('POST', '/__agent/result', out).catch(() => {});
  }
}
// atelier_shot view: the whole panel as the person sees it (zoom, frames, titles, selection). fit: the whole page, area:
// {x, y, w, h} in page px, each shown for the shot, then their view back; both may go below the 10 % zoom floor, as a
// big page needs. At most MAX_PX on the long side: a vision model downscales anything larger and text blurs.
const MAX_PX = 2560;
function frame(r) {
  const { W, H } = camera.size(), pad = 24, s = Math.min((W - pad * 2) / Math.max(r.w, 1), (H - pad * 2) / Math.max(r.h, 1), 2);
  camera.set({ s, tx: Math.round((W - r.w * s) / 2 - r.x * s), ty: Math.round((H - r.h * s) / 2 - r.y * s) });
}
async function liveView({ ref, fit, chrome, area }) {
  if (!window.webkit?.messageHandlers?.atelierShell) throw new Error('View shots need the native view in herdr');
  if (typeof ref !== 'string' || !/^[0-9a-f-]{36}$/.test(ref)) throw new Error('Bad shot ref');
  const shown = pills.pose();
  const take = async () => {
    camera.land(); taking++;
    const hide = chrome === false ? hideChrome(true) : [];
    try {
      const W = innerWidth, H = innerHeight, k = Math.min(1, MAX_PX / (Math.max(W, H) * devicePixelRatio));
      await nativeShot(ref, { x: 0, y: 0, w: W, h: H }, Math.round(W * k));
      return { zoom: Math.round(camera.get().s * 1000) / 1000, page, runner: RUNNER };
    } finally { for (const n of hide) n.style.visibility = ''; taking--; lifting(); }
  };
  try { return await (fit || area ? turns.picture(area || boards.bounds(), take) : take()); } finally { shown(); }
}
// canvas.json changed (a board moved, added, removed): the page stays as it is, live boards keep running.
let asked = 0, had = 0;
async function reloadCanvas() {
  const n = ++asked, now = await api.json('GET', `/__atelier/canvas?canvas=${encodeURIComponent(canvas.id)}`);
  if (n < had) return; // a newer answer overtook this one: it would bring back a board that is gone
  had = n; summary = now;
  const came = summary.boards.map((b) => b.file).filter((f) => f.endsWith('.dc.html') && !boards.get(f));
  boards.setBoards(summary.boards);
  const first = summary.pages?.[0]?.id ?? null;
  turns.settled((pid) => Boolean(summary.pages?.length) && !summary.pages.some((p) => p.id === pid)); // a page that is gone is no way back
  if (summary.pages?.length && !summary.pages.some((p) => p.id === page)) { turns?.mine(); showPage(first); return pills.arrived(came); }
  boards.showPage(page, summary.notes, first, pageTitle(page));
  tabs();
  if ([...sel.boards].some((f) => boards.get(f)?.page !== page)) select(); // removed or archived: no longer there to select
  outline();
  boards.wantThumbs();
  boards.budget(keep);
  variants.reload(); // groups.json changes with canvas.json (ops.variant)
  pills.arrived(came);
  lifting(); // the played board may have moved
  queueView();
}

// ---------- views: the mod says where the page is shown ('panel' | 'popped' | 'full') ----------
// Popped out, the page is a window of its own that herdr does not draw around: it draws a strip with a Dock button.
function post(m) { try { window.webkit?.messageHandlers?.atelierShell?.postMessage(m); } catch {} }
const popstrip = document.createElement('header');
popstrip.id = 'popstrip';
popstrip.innerHTML = '<span class="dim small">Atelier</span><button class="ghost" type="button" title="Back into the herdr panel">'
  + '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg>Dock</button>';
popstrip.querySelector('button').onclick = () => post({ type: 'dock' });
document.body.prepend(popstrip);
window.__atelierMode = (mode) => {
  document.body.classList.toggle('popped', mode === 'popped');
  lifting(); // the row at the top is lower when popped out
  const was = viewMode;
  viewMode = mode;
  if (full && was === 'full' && mode !== 'full') setTool('select'); // herdr left its full screen (its own Esc): Play full screen ends
};

// ---------- start ----------
// The mod hands the token over once this page loaded (again after every reload): __atelierInit(token) → true, once.
// Nothing reaches atelierd before it.
window.__atelierInit = (t) => {
  if (typeof t !== 'string' || !t) return false;
  delete window.__atelierInit;
  api.setToken(t);
  main().catch((e) => { setState('error', 'Atelier could not open this canvas', String(e.message || e)); });
  return true;
};
if (!api.params.canvas) {
  setState('empty');
  $('state').replaceChildren($('empty-state').content.cloneNode(true));
}
async function main() {
  if (!api.params.canvas) return;
  const { canvases } = await api.json('GET', '/__atelier/canvases');
  const known = canvases.find((c) => c.id === api.params.canvas);
  if (!known) throw new Error('This canvas is not known to Atelier. Open it again from the canvas button.');
  canvas = await api.json('POST', '/__atelier/open', { path: known.path });
  summary = await api.json('GET', `/__atelier/canvas?canvas=${encodeURIComponent(canvas.id)}`);
  const settings = await api.json('GET', '/__atelier/settings').catch(() => ({}));
  const n = summary.boards.filter((b) => b.file.endsWith('.dc.html')).length;
  setState('starting', 'Starting Atelier…', `Loading ${n} board${n === 1 ? '' : 's'}`);
  api.events(canvas.id, onEvent, () => { boards.wantThumbs({ retry: true }); reloadCanvas().catch(() => {}); }); // boards may have come meanwhile

  camera = createCamera(view, layer, {
    onMove: () => { closeMenu(false); pills?.turn(); }, // the menu would stay where the Play button was
    onZoom: (s) => { $('zoom').textContent = `${Math.round(s * 100)}%`; boards.zoomed(s); marks?.draw(); },
    onSettle: () => { boards.budget(keep); boards.wantThumbs(); tweaks?.retarget(); playCheck(); lifting(); turns?.settled(); pills?.update(); queueView(); },
    onHand: mine,
  });
  boards = createBoards({
    layer, canvas: canvas.id, boardsUrl: canvas.boards, camera,
    onChange: (kind, b, e) => {
      if (kind === 'live' && b.frame) turns?.release(b.frame.contentWindow); // it loads again: a press in it ended without a word
      if (kind === 'esc') esc();
      if (kind === 'play') playPill(b, e);
      if (kind === 'follow') marks.moved(b, e);
      if (kind === 'send') sends.send(b, e);
      if (kind === 'swapped' || kind === 'live') marks.follow(b);
      if (kind === 'errors') { if (sel.boards.has(b.file)) errorCard(b); queueView(); }
      if (kind === 'swapped' || (kind === 'live' && b.booted)) { refreshOutline(b); comments.refresh(b); scope.refresh(b); layers.refresh(b.file); inspector.refresh(b.file); }
      if (kind === 'live' && b.booted) tweaks.live(b); // its Tweaks and motion come back to a frame that loaded again
      if (kind === 'swapped') tweaks.refresh(b.file);
      if (kind === 'painted' && document.body.dataset.state === 'starting' && boards.painted()) ready();
    },
  });
  sends = createSends({ clock, toApp: (m) => post({ ...m, canvas: canvas.id }), tell: boards.tell,
    state: () => ({ app: Boolean(window.webkit?.messageHandlers?.atelierShell), hidden: document.hidden, playing: tool === 'none' ? played.board : null, page }) });
  window.__atelierSent = sends.answered; // the mod: the Quest panel's answer
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sends.shown(); });
  const shown = () => page;
  turns = createMoves({
    clock, page: shown, showPage, selection, reselect, changed: () => pills?.update(),
    // get and set: a picture's round trip keeps the lift. jump and fly: an agent's move, or Back.
    camera: { ...camera, get: camera.snapshot, set: (v) => { framed = false; camera.restore(v); lifting(); }, frame: (r) => { framed = true; frame(r); }, width: () => camera.size().W,
      jump: (v) => { viewMoved(); camera.set(v); }, fly: (aim, how) => { viewMoved(); return camera.fly(aim, how); }, on: (rect, zoom) => () => camera.on(typeof rect === 'function' ? rect() : rect, { ...ROOM, zoom })(),
      whole: (zoom) => () => camera.on(boards.bounds(), { ...pageRoom(), zoom })() },
    playing: () => tool === 'none', whole: () => Boolean(full), alive: (w) => frames().some((f) => f.contentWindow === w),
    hand: () => (drag ? 'The person holds the canvas' : stroke.on ? 'The person is drawing' : comments.isOpen() ? 'The person has a comment box open' : halfTyped() ? 'The person has typed something that isn\'t saved yet' : null),
  });
  marks = createMarks({ layer, boards, camera, page: shown, only: () => full?.b ?? null, tell: (by) => post({ type: 'marks', by }) });
  marks.draw(); // a page that loads again has none: the mod hears it
  window.__atelierMarksClear = marks.clear; // the mod: the person's Clear marks, or by: agents that ended
  comments = createComments({ layer, canvas: canvas.id, boards, camera, page: shown,
    focus: (file) => { const b = boards.get(file); if (b && b.page !== page) { turns?.mine(); showPage(b.page, file); viewMoved(); } },
    onChange: (kind) => { if (kind === 'tool') setTool('comment'); else { badge(); pills?.update(); queueView(); } } });
  scope = createScope({ layer, canvas: canvas.id, boards, camera, page: shown, onChange: queueView,
    selection: () => (sel.el ? { kind: 'element', board: sel.el.board, id: sel.el.id, bbox: sel.el.bbox, label: sel.labels.get(sel.el.id) } : sel.boards.size ? { kind: 'board', board: [...sel.boards][0] } : null) });
  layers = createLayers({
    layer, canvas: canvas.id, boards, page: shown, select,
    addToContext: (board, id, label) => capture?.addElement(board, id, label, { direct: true }),
    onClose: () => { if (activeDrawer === 'layers') activeDrawer = inspector?.isOpen() ? 'inspector' : null; syncToolbar(); },
  });
  inspector = createInspector({
    canvas: canvas.id,
    onClose: () => { if (activeDrawer === 'inspector') activeDrawer = layers?.isOpen() ? 'layers' : null; syncToolbar(); },
    onAddToChat: (c) => capture?.addElement(c.board, c.id, c.label || '', { direct: true }),
  });
  tweaks = initTweaks({ api, boards, canvas: canvas.id, target: playTarget, onChange: () => { syncTweaks(); lifting(); queueView(); },
    onOpen: () => { moved.clear(); if (innerWidth < 724) capture.foldTray(); }, onClose: () => { moved.clear(); $('tb-tweaks').focus({ preventScroll: true }); } });
  new ResizeObserver(lifting).observe(tweaks.panel); // its rows come after it opens
  variants = initVariants({
    layer, canvas: canvas.id, boardsUrl: canvas.boards, boards, page: shown,
    camera: { ...camera, fit: (...a) => { mine(); camera.fit(...a); } },
    selected: () => (sel.boards.size === 1 ? [...sel.boards][0] : null), tell: post,
    onPanelChange: (open) => { if (open) closeDrawers(); syncToolbar(); },
  });
  capture = initCapture({
    api, boards, camera, layer, canvas: canvas.id, post, onChange: queueView,
    selection: () => (sel.boards.size ? { board: [...sel.boards][0] } : null),
    onAgentChange: (a) => {
      hasChatMod = Boolean(a?.hasChatMod || a?.isChat);
      layers?.setChatMode(hasChatMod);
      inspector?.setChatMode(hasChatMod);
      if (!hasChatMod && tool === 'annotate') setTool('select');
      syncToolbar();
    },
    onPickChange: () => syncToolbar(),
    onTray: trayTurn,
    pose: () => pills.pose(), still: steady,
  });
  pills = createPills({ view, boards, camera, page: shown, pageName: pageTitle, goTo,
    playing: () => (tool === 'none' && played.board && boards.get(played.board)) || null, whole: () => Boolean(full),
    waiting: () => stroke.on || comments.isOpen(),
    home: () => turns.home(), goBack: () => turns.back(), closeBack: () => turns.close(),
    async block() { const agents = turns.home()?.by ?? []; await api.json('POST', '/__atelier/block', { canvas: canvas.id, agents }); turns.blocked(agents); } });
  stroke.ended = pills.update;
  tweaks.chosen(settings.tweaksOpen);
  await scope.restore(); // before the first view-state write, which would drop it
  boards.setBoards(summary.boards);
  const focus = boards.get(api.params.board || summary.play); // the board in the address wins
  showPage(focus ? focus.page : summary.pages?.[0]?.id ?? null, focus?.file);
  $('toolbar').hidden = false; $('zoom').hidden = false;
  setTool('select');
  if (focus && !api.params.board) playBoard(focus, false);
  comments.reload();
  if (boards.painted()) ready();
  setTimeout(ready, 4000); // never hide the canvas behind the spinner for long
  addEventListener('resize', () => { trayTurn(); if (full) fitSolo(); else camera.resized(); turns.settled(); lifting(); pills.update(); if (moreOpen) setMoreOpen(false); if (pagePicker.isOpen()) pagePicker.setOpen(false); boards.budget(keep); queueView(); });
}
// The Comment tool's open count.
function badge() {
  const n = comments?.openCount() ?? 0;
  const k = $('tb-chat-or-comment')?.querySelector('.count');
  const m = $('tb-more')?.querySelector('.tb-badge');
  const label = n > 99 ? '99+' : String(n);
  if (k) { k.textContent = label; k.hidden = n === 0 || effectiveSlot() !== 'comment'; }
  if (m) { m.textContent = label; m.hidden = n === 0 || effectiveSlot() === 'comment'; }
}
function ready() {
  if (document.body.dataset.state !== 'starting') return;
  setState('ready');
  performance.mark('atelier-painted'); // tests read it: every visible board shows its snapshot or its placeholder
}
