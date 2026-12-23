// Agents that move the person's view (atelier_go, and pictures that need another view). The person's hand always wins: the
// agents wait in one line until it is still, and what moves the view then stops as soon as the hand is back. The view the
// person had is kept for Back. No DOM in here: main.js brings the camera and says what the person does.
const GIVE_UP = 10000; // from when an agent asked
const STILL = 1000, BOARD = 5000; // since the last pan, zoom, press or scroll in Atelier; since the last key in a field of it, and the last press, key or scroll in a board they play
const TURN = 3000; // a turn nobody used: the server looks at the pause in between, and may be gone
const AGAIN = 100, PICTURE = 900; // looks again; a picture's view settles
const OPEN = 3000; // the Back pill says who it was
const TOOK = 'The person took hold of the canvas meanwhile';

/** The same place, about: what the person had in the middle is near the middle, at about the same zoom. */
export function near(a, b, width) {
  const k = b.s / a.s;
  return a.page === b.page && k > 0.8 && k < 1.25 && Math.abs(a.x - b.x) * b.s < width * 0.15 && Math.abs(a.y - b.y) * b.s < 125;
}

/** camera: {place() → {x, y, s} (the middle), get, set, frame(rect), at(place) → aim, on(rect or () → rect, zoom) → aim, whole(zoom) → aim,
 *  jump(aim), fly(aim, how) → a promise: arrived?, stop(), width()}; an aim is worked out again when the width changes.
 *  page(), showPage(id); selection() → what is selected, reselect(it); hand(): what else the person does now, or null; playing();
 *  whole(): Play is in full screen; alive(source): that board's frame is still there; changed(): Back came, went or opened. */
export function createMoves({ clock, camera, page, showPage, selection, reselect, hand, playing, whole, alive, changed }) {
  // ---------- the line ----------
  const line = []; // {moves, until, ok, no, why}
  let turn = null; // {id, moves, until, on?: it runs, take?: the person's hand came, over: resolved when it ends}
  let n = 0, films = 0, wake = null, moved = -Infinity, used = -Infinity, pressed = null;
  const own = { held: false, until: -Infinity, why: '' }; // the person in Atelier's own window

  // Why the view can't be moved now: never, or not yet.
  const never = (moves) => (moves && whole() ? 'The person plays a board in full screen' : null);
  function busy(moves) {
    if (!moves) return null;
    const t = clock.now();
    if (pressed && !(playing() && alive(pressed))) pressed = null; // the frame went with the press
    return hand() ?? (own.held || t < own.until ? own.why : t - moved < STILL ? 'The person is moving the view' : playing() && (pressed || t - used < BOARD) ? 'The person is using the board they play' : films ? 'A picture or a recording is being made' : null);
  }
  function look() {
    wake?.(); wake = null;
    const t = clock.now();
    if (turn && !turn.on && t >= turn.until) turn = null;
    for (const j of [...line]) {
      const no = never(j.moves) ?? (t >= j.until ? `${j.why ?? 'Another move or picture came first'}, and it waited 10 seconds` : null);
      if (no) { line.splice(line.indexOf(j), 1); j.no(new Error(no)); }
    }
    const j = line[0];
    if (j && !turn && !(j.why = busy(j.moves))) {
      line.shift();
      turn = { id: `turn-${++n}`, moves: j.moves, until: t + TURN };
      j.ok(turn.id);
    }
    if (line.length || (turn && !turn.on)) wake = clock.after(AGAIN, look);
  }
  const end = () => { const done = turn?.end; turn = null; done?.(); look(); };

  /** Waits for its turn. moves: it moves the view. Resolves an id for run or drop; rejects with the reason. */
  const enter = (moves) => new Promise((ok, no) => { line.push({ moves, until: clock.now() + GIVE_UP, ok, no }); look(); });
  const drop = (id) => { if (turn?.id === id && !turn.on) end(); };
  async function run(id, fn) {
    if (turn?.id !== id || turn.on) throw new Error('That turn is over');
    const no = never(turn.moves) ?? busy(turn.moves);
    if (no) { end(); throw new Error(no); }
    turn.on = true;
    turn.over = new Promise((r) => { turn.end = r; });
    try { return await fn(); } finally { end(); }
  }
  /** A board's picture, or a recording: not while the view is being moved, and no move meanwhile. */
  async function still(fn) {
    while (turn?.on && turn.moves) await turn.over;
    films++;
    try { return await fn(); } finally { films--; look(); }
  }

  // ---------- the person's hand ----------
  /** The person moves the view, or takes hold of it while it moves: first it is theirs again. */
  function mine() {
    turn?.take?.();
    moved = clock.now();
    if (home) home.left = true;
  }

  /** What they do in Atelier's own window: 'press' until 'release', 'type' (a key in a field), 'touch' (a scroll). */
  function shell(kind) {
    if (kind === 'release' && !own.held) return;
    if (kind === 'press' || kind === 'release') own.held = kind === 'press';
    const until = clock.now() + (kind === 'type' ? BOARD : STILL);
    if (until >= own.until || own.held) Object.assign(own, { until: Math.max(until, own.until), why: kind === 'type' ? 'The person is typing in Atelier' : 'The person is using a panel in Atelier' });
    if (turn?.on && turn.take) mine();
  }

  // ---------- the view the person had ----------
  let home = null, fold = null; // home: {place, selection, movers: Map(id → name), blocked: Set(id), told: the names just blocked, left: they moved on, picked: they selected, open, going}
  const close = () => { home = null; fold?.(); changed(); };
  const named = (ids) => [...new Set(ids.map((id) => home.movers.get(id)).reverse())].reverse();
  /** Back opens by itself for a moment. */
  function says() {
    home.open = true;
    fold?.();
    fold = clock.after(OPEN, () => { if (home) home.open = false; changed(); });
    changed();
  }

  /** An agent's move. to: {page?, rect?, whole?}; zoom; or back. → {moved, note?} */
  async function go({ by, name, to = {}, zoom, back }) {
    if (back && (!home || home.left)) return { moved: false, note: home ? 'The person has moved the view since, so it stays where they are' : 'No move of an agent is left to undo' };
    if (back) return (await restore()) ? { moved: true } : { moved: false, note: TOOK };
    const place = { page: page(), ...camera.place() }, had = selection(), other = to.page !== undefined && to.page !== place.page;
    const aim = to.rect ? camera.on(to.rect, zoom) : to.whole ? camera.whole(zoom) : !zoom ? null : other ? () => camera.at({ ...camera.place(), s: zoom })() : camera.at({ ...place, s: zoom });
    if (!other && (!aim || same(aim(), camera.get()))) return { moved: false, note: 'The person sees that already' };
    if (!home || home.left) home = { place, selection: had, movers: new Map(), blocked: new Set(), told: null, left: false, picked: false };
    home.movers.delete(by);
    home.movers.set(by, name);
    home.blocked.delete(by); // the person asked for it
    home.told = null;
    says();
    if (other) { showPage(to.page); if (aim) camera.jump(aim()); return { moved: true }; }
    return (await fly(aim, 'agent')) ? { moved: true } : { moved: true, note: `${TOOK}, so it stopped on the way` };
  }
  async function fly(aim, how) {
    if (turn?.on) turn.take = () => camera.stop();
    return camera.fly(aim, how);
  }
  async function restore() {
    const h = home;
    h.going = true;
    changed();
    if (h.place.page !== page()) { showPage(h.place.page); camera.jump(camera.at(h.place)()); } else if (!(await fly(camera.at(h.place), 'back'))) { h.going = false; changed(); return false; }
    if (!h.picked) reselect(h.selection);
    if (home === h) close();
    return true;
  }

  /** A picture that shows rect for a moment, then the view the person had; their hand ends it at once. */
  async function picture(rect, take) {
    const was = camera.get();
    let over = false, stop;
    const taken = new Promise((ok) => { stop = ok; });
    turn.take = () => { if (!over) { over = true; camera.set(was); stop(); } };
    camera.frame(rect);
    const off = clock.after(PICTURE, () => stop());
    try {
      await taken;
      const out = over ? null : await take();
      if (over) throw new Error(TOOK);
      return out;
    } finally { off(); if (!over) camera.set(was); over = true; }
  }

  return {
    enter, run, drop, still, mine, shell, go, picture, close,
    /** Something moves the view now: the person's press takes hold of it. */
    moving: () => Boolean(turn?.on && turn.take),
    press(source) { pressed = source; this.used(); },
    release(source) { if (pressed && (!source || source === pressed)) { pressed = null; used = clock.now(); } },
    used() { used = clock.now(); if (turn?.on && turn.take) mine(); },
    picked() { if (home) home.picked = true; },
    /** These agents are blocked now: Back stays, and says so. */
    blocked(ids) {
      const now = home ? ids.filter((id) => home.movers.has(id)) : [];
      if (!now.length) return;
      for (const id of now) home.blocked.add(id);
      home.told = named(now);
      says();
    },
    /** The person's Back. */
    back() { if (home && !home.going) { mine(); return restore(); } return Promise.resolve(false); },
    /** The view stands still, or a page went: has the person found the way back? gone(page): there is no such page now. */
    settled(gone = () => false) {
      if (home && !home.going && !(turn?.on && turn.moves) && (gone(home.place.page) || (home.left && near(home.place, { page: page(), ...camera.place() }, camera.width())))) close();
    },
    /** names: who moved the view since the place Back goes to, the latest last; by, free: the ids and names of those who still
     *  can; told: the names just blocked, until somebody moves it again; open: just now. Or null. */
    home() {
      if (!home || home.going) return null;
      const all = [...home.movers.keys()], by = all.filter((id) => !home.blocked.has(id));
      return { by, free: named(by), names: named(all), told: home.told, open: home.open };
    },
  };
}
const same = (a, b) => Math.abs(a.s / b.s - 1) < 0.001 && Math.abs(a.tx - b.tx) < 1 && Math.abs(a.ty - b.ty) < 1;
