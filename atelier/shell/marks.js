// What an agent draws to show the person something (atelier_mark, server/marks.mjs): boxes, circles, arrows and labels over
// the boards, as the tray's element rings are, never in a board's page or file. One root on the layer, in screen px
// (scaled by 1 / --s, as the name strips), that takes no pointer. A mark on an element follows it: the board's bridge says
// where it is (op follow). Each goes 30 s after it was drawn, and with its board, its page or its element.
const MAX = 20, FOR = 30000, PAD = 8, HEAD = 12;
const NS = 'http://www.w3.org/2000/svg';
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/** page(): the shown page; only(): the board alone on screen (Play full screen), or null; tell(by): whose marks there are now. */
export function createMarks({ layer, boards, camera, page, only, tell }) {
  let list = [], told = null; // {n, by, shape, board, id?, x…, text?, box? (of the element, in board px), out?, timer}
  let no = 0;
  const root = document.createElement('div');
  root.className = 'amarks';

  const svg = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  function remove(gone) {
    if (!gone.length) return;
    for (const m of gone) clearTimeout(m.timer);
    list = list.filter((m) => !gone.includes(m));
    draw();
    for (const b of new Set(gone.map((m) => boards.get(m.board)))) if (b?.follows) follow(b); // it looks for the others only, or no more
  }
  /** by: the agents' terminals; without it every mark goes. */
  const clear = (by) => remove(by ? list.filter((m) => by.includes(m.by)) : [...list]);

  // The rectangle a mark is about, in screen px from the layer's corner; null while its element is not in sight.
  function area(m, b, s) {
    const r = m.id ? m.box : m.width ? [m.x, m.y, m.width, m.height] : [0, 0, b.w, b.h], pad = m.width ? 0 : PAD;
    return r && { l: (b.x + r[0]) * s - pad, t: (b.y + r[1]) * s - pad, r: (b.x + r[0] + r[2]) * s + pad, b: (b.y + r[1] + r[3]) * s + pad };
  }
  function arrow(m, b, s) {
    const at = (x, y) => [(b.x + x) * s, (b.y + y) * s];
    if (m.x2 !== undefined) return [at(m.x, m.y), at(m.x2, m.y2)];
    const a = area(m, b, s);
    if (!a) return null;
    if (m.x !== undefined) { const from = at(m.x, m.y); return [from, [clamp(from[0], a.l, a.r), clamp(from[1], a.t, a.b)]]; }
    // Only what it points at is given: from beside its corner, on the side where the words have room (clear of the toolbar).
    if (!m.side) {
      const { tx, ty } = camera.get(), { W, H } = camera.size(), left = a.l + tx, right = W - a.r - tx, up = a.t + ty, down = H - a.b - ty;
      m.side = [right < 330 && left > right ? -1 : 1, down < 110 && up > down ? -1 : 1];
    }
    const [h, v] = m.side, tip = [(h > 0 ? a.r : a.l) + 4 * h, (v > 0 ? a.b : a.t) + 7 * v];
    return [[tip[0] + 74 * h, tip[1] + 32 * v], tip];
  }
  function label(m, x, y, cls = '') {
    const e = document.createElement('span');
    e.className = `atext ${cls}`;
    e.textContent = m.text;
    e.style.left = `${x}px`; e.style.top = `${y}px`;
    return e;
  }
  function shape(m, b, s) {
    const g = svg('g', {}), out = [g];
    if (m.shape === 'arrow') {
      const p = arrow(m, b, s);
      if (!p) return null;
      const [[x, y], [x2, y2]] = p, dx = x2 - x, dy = y2 - y, a = Math.atan2(0.5625 * dy, 0.162 * dx); // the way it comes in
      const wing = (t) => `${x2 - HEAD * Math.cos(a + t)} ${y2 - HEAD * Math.sin(a + t)}`;
      g.append(svg('path', { d: `M${x} ${y}C${x + 0.486 * dx} ${y} ${x2 - 0.162 * dx} ${y2 - 0.5625 * dy} ${x2} ${y2}M${wing(0.49)}L${x2} ${y2}L${wing(-0.49)}` }));
      if (m.text) out.push(label(m, x + (dx > 0 ? -4 : 4), y, dx > 0 ? 'before' : 'after'));
      return out;
    }
    const a = area(m, b, s);
    if (!a) return null;
    if (m.shape === 'label') {
      if (m.id) out.push(label(m, a.l, a.t, 'over'));
      else out.push(label(m, (b.x + (m.x ?? PAD)) * s, (b.y + (m.y ?? PAD)) * s));
      return out;
    }
    const w = a.r - a.l, h = a.b - a.t;
    g.append(m.shape === 'box' ? svg('rect', { x: a.l, y: a.t, width: w, height: h, rx: Math.min(12, w / 2, h / 2) }) : svg('ellipse', { cx: a.l + w / 2, cy: a.t + h / 2, rx: w / 2, ry: h / 2 }));
    if (m.text) out.push(label(m, a.l, a.t - 6, 'over'));
    return out;
  }
  function draw() {
    const gone = list.filter((m) => { const b = boards.get(m.board); return !b || b.page !== page(); });
    if (gone.length) return remove(gone);
    const by = JSON.stringify([...new Set(list.map((m) => m.by ?? ''))]);
    if (by !== told) { told = by; tell(JSON.parse(by)); }
    if (!list.length) return root.remove();
    const { s } = camera.get(), lines = svg('svg', { width: 1, height: 1 }), words = [];
    for (const m of list) {
      const b = boards.get(m.board), hide = only() && only() !== b;
      const [g, ...text] = (!hide && shape(m, b, s)) || [svg('g', { display: 'none' })];
      g.dataset.n = m.n;
      m.parts = [g, ...text];
      lines.append(g); words.push(...text);
    }
    root.replaceChildren(lines, ...words);
    if (!root.isConnected) layer.append(root);
  }

  // The board tells where the elements are from now on. The first answer names each element (sig), so that after a
  // reload or an edit another one at the same place is not taken for it.
  async function follow(b, pin = false) {
    const mine = list.filter((m) => m.board === b.file && m.id);
    if (!mine.length) return b.follows && b.frame ? boards.ask(b, 'follow', { items: [] }).then(() => { b.follows = false; }, () => {}) : undefined;
    if (!b.frame && !pin) { for (const m of mine) m.box = null; return draw(); } // a snapshot: where the element is now is not known
    b.follows = true;
    try { moved(b, await boards.ask(b, 'follow', { items: mine.map((m) => ({ n: m.n, id: m.id, sig: m.sig })) }, { pin, ms: 3000 })); } catch { /* it loads again: main.js asks then */ }
  }
  function moved(b, places) {
    if (!Array.isArray(places)) return;
    const gone = [];
    for (const p of places) {
      const m = list.find((x) => x.n === p?.n && x.board === b.file);
      if (!m) continue;
      if (p.gone) { gone.push(m); continue; }
      m.box = Array.isArray(p.box) && p.box.length === 4 && p.box.every(Number.isFinite) ? p.box : null;
      m.sig ??= p.sig;
    }
    list.length && gone.length ? remove(gone) : draw();
  }

  /** An agent's call: {by, marks} or {by, clear: true} → {drawn, marks, outOfView?}. Throws, with nothing drawn, when the
   *  person cannot see them. They are there before the first wait, so a clear that comes meanwhile takes them. */
  async function add({ by = null, marks, clear: away }) {
    if (away) { clear([by]); return { cleared: true, marks: list.length }; }
    if (document.hidden) {
      await new Promise((r) => setTimeout(r, 500)); // another window with this canvas may show it, and answers first
      throw new Error('the canvas is not on screen, so the person would not see it');
    }
    const off = marks.find((m) => boards.get(m.board)?.page !== page());
    if (off) throw new Error(`${off.board} is not on the page the person has open`);
    if (list.length + marks.length > MAX) throw new Error(`at most ${MAX} marks on a canvas at a time, and ${list.length} are there now`);
    const mine = marks.map((m) => ({ ...m, by, n: ++no }));
    for (const m of mine) m.timer = setTimeout(() => remove([m]), FOR);
    list.push(...mine);
    draw();
    await Promise.all([...new Set(mine.filter((m) => m.id).map((m) => boards.get(m.board)))].map((b) => follow(b, true)));
    const v = layer.parentElement.getBoundingClientRect();
    const seen = (m) => m.parts?.some((n) => { const r = n.getBoundingClientRect(); return r.width + r.height > 0 && r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom; });
    const outOfView = mine.flatMap((m, i) => (list.includes(m) && seen(m) ? [] : [i + 1]));
    return { drawn: mine.length, marks: list.length, ...(outOfView.length ? { outOfView } : {}) };
  }
  return { root, add, clear, draw, follow, moved };
}
