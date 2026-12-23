// The New board pill: a board that came where you can't see it shows as a small pill at the side where it is. A press goes
// there; the cross or Esc dismisses it; finding the board yourself clears it. It stands halfway up its side, clear of the
// open panels, and is in no picture and no recording.
import { own } from './scope.js';

const READ = 0.2; // from this zoom a board can be read: only then does having it in view count as seeing it
const EDGE = 10, CLEAR = 8, HIGH = 28, SHUT = 80, OPEN = 260; // px: from the side, from a panel, its height, room for it closed, open
const TOP = 52, BOTTOM = 66; // the page button and the zoom, the toolbar
const PANELS = '.lpanel, .ipanel, .cpanel, .vpanel, .tweaks, .cap-tray';
/** Around the boards that a press goes to: how camera.fit places them. */
export const ROOM = { pad: 28, top: 103, bottom: 127 };

const X = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const ARROW = '<svg class="ico dir" viewBox="0 0 24 24" aria-hidden="true"><g><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></g></svg>';
const PAGE = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>';

const around = (list) => {
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  return { x, y, w: Math.max(...list.map((b) => b.x + b.w)) - x, h: Math.max(...list.map((b) => b.y + b.h)) - y };
};

/** Where a pill on that side ('l' or 'r') stands: {y, edge: px from its side, max: how wide it may open}. Halfway up, further
 *  in where a panel has the side; where a panel leaves no room beside it, the nearest free row above or below it. */
export function placeAt(side, panels, W, H, top = TOP) {
  const at = (y) => {
    let from = EDGE, to = W - EDGE; // from its side inwards
    const row = panels.filter((r) => r.top < y + HIGH + CLEAR && r.bottom > y - CLEAR)
      .map((r) => (side === 'l' ? [r.left, r.right] : [W - r.right, W - r.left])).sort((a, z) => a[0] - z[0]);
    for (const [near, far] of row) if (near - CLEAR < from + SHUT) from = Math.max(from, far + CLEAR); else to = Math.min(to, near - CLEAR);
    return to - from >= SHUT && { y, edge: from, max: Math.min(OPEN, to - from) };
  };
  const mid = Math.round(H / 2) - HIGH / 2;
  const rows = panels.flatMap((r) => [r.top - CLEAR - HIGH, r.bottom + CLEAR]).filter((y) => y >= top && y <= H - BOTTOM - HIGH)
    .sort((a, z) => Math.abs(a - mid) - Math.abs(z - mid));
  for (const y of [mid, ...rows]) { const p = at(y); if (p) return p; }
  return { y: top, edge: EDGE, max: Math.min(OPEN, W - EDGE * 2) }; // no free row: over the panel's top, never out of reach
}

/** view: takes the focus when a pill that has it goes. page(), pageName(id); playing(): the board that plays, or null;
 *  whole(): Play is in full screen; waiting(): a stroke or an open comment box; goTo(list, rect): shows those boards. */
export function createPills({ view, boards, camera, page, pageName, playing, whole, waiting, goTo }) {
  const fresh = new Set(); // the files of new boards not seen yet, the oldest first
  let side = null, angle = null, target = [], posing = 0, frame = 0, ring = false;
  let places = { l: placeAt('l', [], 0, 0), r: placeAt('r', [], 0, 0) };

  const root = own(document.createElement('div'));
  root.id = 'pills';
  root.innerHTML = `<div class="sr" role="status"></div><div class="npill new r"><button class="go" type="button" tabindex="0"><span class="way">${ARROW}${PAGE}</span><span class="main"></span><span class="more"></span></button>`
    + `<button class="cl" type="button" tabindex="0" aria-label="Dismiss">${X}</button></div>`; // tabindex: WebKit's Tab skips a button without one
  view.after(root);
  view.addEventListener('keydown', (e) => { // Tab from the canvas comes here before it goes through the boards
    if (e.key !== 'Tab' || e.shiftKey || e.target !== view || !isOn()) return;
    e.preventDefault(); go.focus();
  });
  const say = root.querySelector('[role=status]'), pill = root.querySelector('.npill'), go = pill.querySelector('.go');
  const [arrow, sheet] = go.querySelectorAll('svg');
  const isOn = () => pill.classList.contains('on');
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; }; // the same text again would be read out again

  go.onclick = () => {
    const list = []; // as many as can be read together
    for (const b of target) if (!list.length || camera.scaleOf(around([...list, b]), ROOM) >= READ) list.push(b);
    for (const b of list) fresh.delete(b.file); // seen, also one so big that it can't be read yet
    goTo(list, around(list));
    update();
  };
  const dismiss = () => { fresh.clear(); draw(); };
  pill.querySelector('.cl').onclick = dismiss;
  pill.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); } });
  arrow.addEventListener('animationend', () => arrow.classList.remove('a', 'b')); // a pill that waited and shows again does not nudge again

  function seen(b) {
    const { s, tx, ty } = camera.get(), { W, H } = camera.size();
    if (b.page !== page() || s < READ) return false;
    const x = (b.x + b.w / 2) * s + tx, y = (b.y + b.h / 2) * s + ty;
    return x > 0 && y > 0 && x < W && y < H;
  }
  // While you play a board, the pill waits only where it would lie over it.
  function covers(b) {
    if (!b || b.page !== page()) return false;
    const { s, tx, ty } = camera.get(), { W } = camera.size(), { y, edge } = places[side], x = side === 'l' ? edge : W - edge - SHUT;
    return b.x * s + tx < x + SHUT && (b.x + b.w) * s + tx > x && b.y * s + ty < y + HIGH && (b.y + b.h) * s + ty > y;
  }
  function draw() {
    if (posing) return;
    const all = [...fresh].map(boards.get).filter(Boolean), one = all.length === 1;
    const mine = all.filter((b) => b.page === page()), pages = new Set(all.map((b) => b.page));
    target = mine.length ? mine : all.filter((b) => b.page === all[0].page);
    if (all.length) {
      const { s, tx, ty } = camera.get(), { W, H } = camera.size(), r = around(target);
      const dx = (r.x + r.w / 2) * s + tx - W / 2, dy = (r.y + r.h / 2) * s + ty - H / 2;
      const turn = Math.round((Math.atan2(dy, dx) * 180) / Math.PI + 90); // up is 0
      angle = turn + (angle === null ? 0 : 360 * Math.round((angle - turn) / 360)); // the short way round
      if (!mine.length) side = 'l'; else if (!side || Math.abs(dx) > W * 0.1) side = dx < 0 ? 'l' : 'r'; // it changes only when the boards clearly have
    }
    const on = all.length > 0 && !whole() && !covers(playing()) && (isOn() || !waiting());
    if (on) {
      const where = pages.size > 1 ? ` on ${pages.size} pages` : mine.length ? '' : ` in ${pageName(target[0].page)}`;
      put(go.querySelector('.main'), one ? 'New' : `${all.length} new`);
      put(go.querySelector('.more'), (one ? `${where && `${where}:`} ${all[0].label}` : where || ' boards').slice(1)); // the page first: a long name never cuts it
      go.setAttribute('aria-label', one ? `Go to new board${where && `${where}:`} ${all[0].label}` : `Go to ${all.length} new boards${where}`);
      arrow.toggleAttribute('hidden', !mine.length); sheet.toggleAttribute('hidden', mine.length > 0);
      arrow.style.transform = `rotate(${angle}deg)`;
      const { y, edge, max } = places[side];
      pill.style.cssText = `top:${y}px;max-width:${max}px;--edge:${edge}px`;
      pill.classList.toggle('l', side === 'l'); pill.classList.toggle('r', side === 'r');
      put(say, `${one ? `New board ${all[0].label}` : `${all.length} new boards`}${where}`);
    } else {
      put(say, '');
      if (pill.contains(document.activeElement)) view.focus({ preventScroll: true });
    }
    pill.classList.toggle('on', on); // off, it fades out as it was
  }
  /** Something changed: the view stands still, a panel came or went, a board is gone, a mode. */
  function update() {
    if (posing) return; // a picture may have moved the view
    const { W, H } = camera.size(), top = TOP + (parseFloat(getComputedStyle(document.body).getPropertyValue('--top')) || 0);
    const open = [...document.querySelectorAll(PANELS)].map((n) => n.getBoundingClientRect()).filter((r) => r.width && r.height);
    places = { l: placeAt('l', open, W, H, top), r: placeAt('r', open, W, H, top) };
    for (const f of fresh) { const b = boards.get(f); if (!b || (!whole() && seen(b))) fresh.delete(f); }
    draw();
  }
  const resized = new ResizeObserver(update); // also a panel that opens or closes
  for (const n of document.querySelectorAll(PANELS)) resized.observe(n);

  return {
    update,
    /** New boards on the canvas. */
    arrived(files) {
      if (files.length) {
        if (!fresh.size) side = angle = null;
        for (const f of files) fresh.add(f);
        ring = !ring;
        arrow.classList.toggle('a', ring); arrow.classList.toggle('b', !ring); // the other one of two like it: the nudge starts again
      }
      update();
    },
    /** The view moves: the arrow follows, at most once a frame. */
    turn() { if (fresh.size && !frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); },
    /** Out of sight for a picture or a recording, until the returned function is called. */
    pose() {
      let over = false;
      root.classList.toggle('posing', ++posing > 0);
      return () => { if (over) return; over = true; root.classList.toggle('posing', --posing > 0); update(); };
    },
  };
}
