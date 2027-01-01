// Two small pills at the sides of the view, halfway up, clear of the open panels, in no picture and no recording.
// New: a board came where you can't see it. It is at the side where the board is. A press goes there; the cross or Esc
// dismisses it; finding the board yourself clears it.
// Back: an agent moved your view (moves.js). It is on the left, says who it was, and a press takes you back; the cross or Esc
// closes it, and Block, outside the cross, keeps those agents from moving your view again: Back says so, and stays.
import { own } from './scope.js';

const READ = 0.2; // from this zoom a board can be read: only then does having it in view count as seeing it
const EDGE = 10, CLEAR = 8, HIGH = 28, NEXT = 34, SHUT = 80, OPEN = 260; // px: from the side, from a panel, its height, from one to the one below it, room for it closed, open
const BLOCK = 56, BESIDE = OPEN * 2 + BLOCK + CLEAR; // Block's width; the room two open pills need beside each other
const TOP = 52, BOTTOM = 66; // the page button and the zoom, the toolbar
const PANELS = '.lpanel, .ipanel, .cpanel, .vpanel, .tweaks, .cap-tray';
/** Around the boards that a press goes to: how camera.fit places them. */
export const ROOM = { pad: 28, top: 103, bottom: 127 };

const X = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const ARROW = '<svg class="ico dir" viewBox="0 0 24 24" aria-hidden="true"><g><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></g></svg>';
const UNDO = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
const PAGE = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>';

const around = (list) => {
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  return { x, y, w: Math.max(...list.map((b) => b.x + b.w)) - x, h: Math.max(...list.map((b) => b.y + b.h)) - y };
};

/** Where pills of that height on these sides ('l', 'r' or 'lr') stand: {y, l: {edge: px from its side, max: how wide}, r}.
 *  Halfway up, further in where a panel has the side; where a panel leaves no room beside it, the nearest free row above or
 *  below it. Null: none. */
export function placeAt(sides, panels, W, H, top = TOP, high = HIGH) {
  const mid = Math.round(H / 2) - high / 2;
  const rows = panels.flatMap((r) => [r.top - CLEAR - high, r.bottom + CLEAR]).filter((y) => y >= top && y <= H - BOTTOM - high)
    .sort((a, z) => Math.abs(a - mid) - Math.abs(z - mid));
  for (const y of [mid, ...rows]) {
    const at = [...sides].map((side) => [side, room(side, panels, W, y, high)]);
    if (at.every(([, x]) => x)) return { y, ...Object.fromEntries(at) };
  }
  return null;
}
function room(side, panels, W, y, high) {
  let from = EDGE, to = W - EDGE; // from its side inwards
  const row = panels.filter((r) => r.top < y + high + CLEAR && r.bottom > y - CLEAR)
    .map((r) => (side === 'l' ? [r.left, r.right] : [W - r.right, W - r.left])).sort((a, z) => a[0] - z[0]);
  for (const [near, far] of row) if (near - CLEAR < from + SHUT) from = Math.max(from, far + CLEAR); else to = Math.min(to, near - CLEAR);
  return to - from >= SHUT && { edge: from, max: to - from };
}

/** view: takes the focus when a pill that has it goes. page(), pageName(id); playing(): the board that plays, or null;
 *  whole(): Play is in full screen; waiting(): a stroke or an open comment box; goTo(list, rect): shows those boards.
 *  home(): who moved the view (moves.js), or null; goBack(), closeBack(); block() → a promise: they are
 *  blocked, and home() says so. */
export function createPills({ view, boards, camera, page, pageName, playing, whole, waiting, goTo, home, goBack, closeBack, block }) {
  const fresh = new Set(); // the files of new boards not seen yet, the oldest first
  let side = null, angle = null, target = [], posing = 0, frame = 0, ring = false;
  let fits = '', panels = [], bars = [], size = { W: 0, H: 0, top: TOP }, passed = false;

  const root = own(document.createElement('div'));
  root.id = 'pills';
  root.innerHTML = `<div class="sr" role="status"></div><div class="sr" role="status"></div>`
    + `<div class="npill back l"><button class="go" type="button" tabindex="0"><span class="way">${UNDO}</span><span class="main">Back</span><span class="more"></span></button>`
    + `<button class="cl" type="button" tabindex="0" aria-label="Close" title="Close">${X}</button><button class="blk" type="button" tabindex="0">Block</button></div>`
    + `<div class="npill new r"><button class="go" type="button" tabindex="0"><span class="way">${ARROW}${PAGE}</span><span class="main"></span><span class="more"></span></button>`
    + `<button class="cl" type="button" tabindex="0" aria-label="Dismiss" title="Dismiss">${X}</button></div>`; // tabindex: WebKit's Tab skips a button without one
  view.after(root);
  const [say, tell] = root.querySelectorAll('[role=status]'), was = root.querySelector('.back'), undo = was.querySelector('.go'), stop = was.querySelector('.blk');
  const pill = root.querySelector('.new'), go = pill.querySelector('.go');
  const [arrow, sheet] = go.querySelectorAll('svg');
  const isOn = (n = pill) => n.classList.contains('on');
  // Tab from the canvas comes here before it goes through the boards; Shift-Tab goes back to the canvas, and then Tab goes on
  // through the boards.
  const first = () => (isOn(was) ? undo : isOn() ? go : null);
  view.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.shiftKey || e.target !== view) return;
    if (!passed && first()) { e.preventDefault(); first().focus(); }
    passed = false;
  });
  view.addEventListener('blur', () => { passed = false; });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (was.contains(e.target)) closeBack(); else dismiss(); }
    if (e.key === 'Tab' && e.shiftKey && e.target === first()) { e.preventDefault(); view.focus({ preventScroll: true }); passed = true; }
  });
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
  undo.onclick = goBack;
  const cross = was.querySelector('.cl');
  cross.onclick = closeBack;
  // Small, all of the pill is Back, also the room before the cross that has not come yet; it may open during the press.
  let small = false;
  was.onpointerdown = (e) => { small = e.target === was && !cross.offsetWidth; };
  was.onclick = (e) => { if (small && e.target === was) goBack(); };
  stop.onclick = () => block().catch(() => {}); // not blocked: the pill stays as it is, to press again
  arrow.addEventListener('animationend', () => arrow.classList.remove('a', 'b')); // a pill that waited and shows again does not nudge again

  function seen(b) {
    const { s, tx, ty } = camera.get(), { W, H } = camera.size();
    if (b.page !== page() || s < READ) return false;
    const x = (b.x + b.w / 2) * s + tx, y = (b.y + b.h / 2) * s + ty;
    return x > 0 && y > 0 && x < W && y < H;
  }
  // While you play a board, the pill waits only where it would lie over it.
  function covers(b, at) {
    if (!b || b.page !== page()) return false;
    const { s, tx, ty } = camera.get(), y = at.y + at.off, x = side === 'l' ? at.edge : size.W - at.edge - SHUT;
    return b.x * s + tx < x + SHUT && (b.x + b.w) * s + tx > x && b.y * s + ty < y + HIGH && (b.y + b.h) * s + ty > y;
  }
  /** {back, fresh}: {y, off: from there up or down, edge, max}, or null: no row is free. Both on one side, or too little room
   *  beside each other: one above the other, so an open one never covers the other's cross. */
  function places(back, some) {
    const { W, H, top } = size, one = (d, high) => placeAt(d, panels, W, H, top, high);
    const at = (p, d) => p && { y: p.y, off: 0, ...p[d] };
    // Back never waits: with no free row it stands between the page button and the zoom, where no panel is.
    const l = one('l') ?? (() => { const y = bars.length ? bars[0].top + (bars[0].height - HIGH) / 2 : EDGE; return { y, l: room('l', [...panels, ...bars], W, y, HIGH) || { edge: EDGE, max: W - EDGE * 2 } }; })();
    const mine = some ? one(side) : null;
    if (!back || !some || !mine) return { back: back ? at(l, 'l') : null, fresh: at(mine, side) };
    const apart = side === 'r' && (Math.abs(l.y - mine.y) >= NEXT || W - l.l.edge - mine.r.edge >= BESIDE);
    if (apart) return { back: at(l, 'l'), fresh: at(mine, side) };
    const both = one(side === 'l' ? 'l' : 'lr', HIGH + NEXT);
    if (!both) return { back: at(l, 'l'), fresh: Math.abs(l.y - mine.y) >= NEXT ? at(mine, side) : null };
    const put = (p, d, y) => ({ y: p.y, off: y - p.y, ...both[d] });
    return { back: put(l, 'l', both.y), fresh: put(mine, side, both.y + NEXT) };
  }
  // The focus goes to the canvas with a pill that goes.
  const left = (n) => { if (n.contains(document.activeElement)) view.focus({ preventScroll: true }); };
  function drawBack(h, at) {
    if (h) {
      const { edge, max, y, off } = at, last = h.names.at(-1), and = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
      const told = h.told && `Blocked ${and(h.told)}`;
      undo.setAttribute('aria-label', `Back to where you were. ${told ?? `Moved by ${last}`}.`);
      undo.title = h.told?.length > 1 ? told : '';
      if (h.by.length) {
        stop.title = `Block ${and(h.free)}: can't move your view again until you ask`;
        stop.setAttribute('aria-label', stop.title);
      } else if (stop === document.activeElement) undo.focus({ preventScroll: true }); // the word goes under the focus
      stop.hidden = !h.by.length;
      undo.style.maxWidth = `${Math.min(OPEN, max - (stop.hidden ? 0 : BLOCK)) - 38}px`; // 38: the cross, apart from Back, and the border
      const more = undo.querySelector('.more'), say = h.told?.length > 1 ? `Blocked ${h.told.length} agents` : told ?? `moved by ${last}`, key = say + undo.style.maxWidth;
      if (key !== fits) { // measured once for each text and width: the shorter one where the whole has no room
        fits = key;
        put(more, say);
        const { paddingLeft, paddingRight } = getComputedStyle(undo), room = parseFloat(undo.style.maxWidth) - parseFloat(paddingLeft) - parseFloat(paddingRight) - (undo.querySelector('.main').getBoundingClientRect().right - undo.querySelector('.way').getBoundingClientRect().left);
        if (!told && more.scrollWidth > room) put(more, `by ${last}`);
      }
      was.style.cssText = `top:${y}px;--edge:${edge}px;--off:${off}px`;
      put(tell, told ?? `${last} moved your view`);
    } else { put(tell, ''); left(was); }
    was.classList.toggle('is-open', Boolean(h?.open));
    was.classList.toggle('on', Boolean(h));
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
      const half = (r.w / 2) * s;
      side = !mine.length || dx + half < 0 ? 'l' : dx - half > 0 ? 'r' : side ?? 'r'; // straight above or below it keeps its side, or takes the right
    }
    const h = whole() ? null : home(), at = places(h, all.length > 0);
    const on = all.length > 0 && at.fresh && !whole() && !covers(playing(), at.fresh) && (isOn() || !waiting());
    drawBack(h, on ? at.back : places(h, false).back);
    if (on) {
      const where = pages.size > 1 ? ` on ${pages.size} pages` : mine.length ? '' : ` in ${pageName(target[0].page)}`;
      put(go.querySelector('.main'), one ? 'New' : `${all.length} new`);
      put(go.querySelector('.more'), (one ? `${where && `${where}:`} ${all[0].label}` : where || ' boards').slice(1)); // the page first: a long name never cuts it
      go.setAttribute('aria-label', one ? `Go to new board${where && `${where}:`} ${all[0].label}` : `Go to ${all.length} new boards${where}`);
      arrow.toggleAttribute('hidden', !mine.length); sheet.toggleAttribute('hidden', mine.length > 0);
      arrow.style.transform = `rotate(${angle}deg)`;
      const { y, off, edge, max } = at.fresh;
      pill.style.cssText = `top:${y}px;max-width:${Math.min(OPEN, max)}px;--edge:${edge}px;--off:${off}px`;
      pill.classList.toggle('l', side === 'l'); pill.classList.toggle('r', side === 'r');
      put(say, `${one ? `New board ${all[0].label}` : `${all.length} new boards`}${where}`);
    } else { put(say, ''); left(pill); }
    pill.classList.toggle('on', Boolean(on)); // off, it fades out as it was
  }
  /** Something changed: the view stands still, a panel came or went, a board is gone, a mode. */
  function update() {
    if (posing) return; // a picture may have moved the view
    const boxes = (s) => [...document.querySelectorAll(s)].map((n) => n.getBoundingClientRect()).filter((r) => r.width && r.height);
    size = { ...camera.size(), top: TOP + (parseFloat(getComputedStyle(document.body).getPropertyValue('--top')) || 0) };
    panels = boxes(PANELS); bars = boxes('#pages, #zoom');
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
