// Pan and zoom: one transform on the board layer, written once per frame; --s (the zoom) only when it changed, so
// panning never restyles or lays out anything. Two-finger scroll pans; pinch or ⌘/ctrl+wheel zooms (Chrome sends
// pinch as ctrl+wheel, WebKit as gesture events). Zoom 10%-200%.
const MIN = 0.1, MAX = 2;
const clamp = (v) => Math.min(MAX, Math.max(MIN, v));

// A flight to another place: how long and how. An agent's is slower, so the person sees where they are taken.
const FLY = { fit: [200, 'cubic-bezier(.2, .8, .2, 1)'], back: [200, 'cubic-bezier(.2, .8, .2, 1)'], agent: [450, 'cubic-bezier(.77, 0, .175, 1)'] };

/** onMove(): any move, as it is asked for; onZoom(s): a frame applied a new zoom; onSettle(): 140 ms after the last move,
 *  or at the end of a flight; onHand(): the person is about to pan or zoom. */
export function createCamera(view, layer, { onMove, onZoom, onSettle, onHand }) {
  let s = 1, tx = 0, ty = 0, shownS = null, raf = 0, settle = 0;
  // The lift: how far the view stands higher on screen than ty says, so that Tweaks does not cover the board that plays
  // (main.js). Kept apart from the view, in the layer's own `translate`, which the computed transform leaves out.
  let lift = 0, up = false; // up: the layer may be raised, or on its way down
  let flight = null; // {anim, aim, how, end}: s, tx and ty are already where it goes
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  const css = () => `translate(${tx}px, ${ty}px) scale(${s})`;
  const shown = () => new DOMMatrix(getComputedStyle(layer).transform);
  const standing = () => parseFloat(getComputedStyle(layer).translate.split(' ')[1]) || 0; // as on screen, mid-glide too
  const raise = (y, glide) => {
    layer.style.transition = glide ? 'translate .2s cubic-bezier(.77, 0, .175, 1)' : 'none'; // no transitionend is waited for: a hidden page never sends one
    layer.style.translate = y ? `0px ${y}px` : '';
  };
  /** Takes the lift off, and says whether the layer was raised: its transform is then to be written in the same step. */
  const drop = () => { const was = up; if (up) { lift = 0; up = false; raise(0); } return was; };
  /** The lift goes into the view, so nothing moves on screen: the person or an agent moves it from here. */
  function fold() {
    if (!up) return;
    ty += standing();
    drop();
    layer.style.transform = css();
  }
  const zoomed = (z) => { if (z !== shownS) { layer.style.setProperty('--s', z); layer.classList.toggle('far', z < 0.2); shownS = z; onZoom(z); } };
  const rest = () => { if (!flight) { layer.classList.remove('moving'); onSettle(); } };
  function apply() {
    onMove();
    layer.classList.add('moving');
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0;
      layer.style.transform = css();
      if (!flight) zoomed(s);
    });
    clearTimeout(settle);
    settle = setTimeout(rest, 140);
  }
  // The transform runs in the compositor, so boards that load do not make it stutter; the zoom follows for what keeps its
  // size on screen (name strips).
  function start(from, ms, f) {
    const anim = layer.animate([{ transform: from }, { transform: css() }], { duration: ms, easing: FLY[f.how][1] });
    flight = { ...f, anim };
    anim.onfinish = () => { flight = null; zoomed(s); rest(); f.end(true); };
    const follow = () => { if (flight?.anim !== anim) return; zoomed(shown().a); requestAnimationFrame(follow); };
    requestAnimationFrame(follow);
    apply();
  }
  /** Takes hold of the view: a flight ends where it is right now. */
  function stop() {
    if (!flight) return;
    const { anim, end } = flight, m = shown();
    flight = null;
    anim.cancel();
    ({ a: s, e: tx, f: ty } = m);
    layer.style.transform = css();
    apply();
    end(false);
  }
  /** Flies to aim() → {s, tx, ty}. Resolves true there, false when something took hold of the view. */
  function fly(aim, how) {
    stop();
    fold();
    const from = css();
    ({ s, tx, ty } = aim());
    if (reduced.matches || document.hidden) { apply(); return Promise.resolve(true); }
    return new Promise((end) => start(from, FLY[how][0], { aim, how, end }));
  }
  /** The view got another size: a flight goes on from where it is, to the same target in the new size. */
  function resized() {
    if (!flight) return;
    const { anim, aim, how, end } = flight, from = getComputedStyle(layer).transform, left = Math.max(120, FLY[how][0] - (anim.currentTime ?? 0));
    flight = null;
    anim.cancel();
    ({ s, tx, ty } = aim());
    start(from, left, { aim, how, end });
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) flight?.anim.finish(); }); // no frames there: it would never end
  function zoomAt(factor, cx, cy) {
    fold();
    const n = clamp(s * factor);
    tx = cx - (cx - tx) * (n / s); ty = cy - (cy - ty) * (n / s); s = n;
    apply();
  }
  const pan = (dx, dy) => { fold(); tx += dx; ty += dy; apply(); };
  /** The zoom at which fit shows rect. */
  const scaleOf = (rect, { pad = 48, top = pad, bottom = 80, most = 1 } = {}) =>
    Math.min((view.clientWidth - pad * 2) / Math.max(rect.w, 1), (view.clientHeight - top - bottom) / Math.max(rect.h, 1), most);
  /** The aim that shows rect {x,y,w,h} (canvas px) with pad px around it (top px above); zoom: that one, else what fits, at
   *  most `most`. */
  const on = (rect, { pad = 48, top = pad, bottom = 80, most = 1, zoom } = {}) => () => {
    const W = view.clientWidth, H = view.clientHeight, z = clamp(zoom ?? scaleOf(rect, { pad, top, bottom, most }));
    const free = (H - top - bottom - rect.h * z) / 2; // what is too tall shows its top
    return { s: z, tx: Math.round((W - rect.w * z) / 2 - rect.x * z), ty: Math.round(top + Math.max(0, free) - rect.y * z) };
  };
  // Animated only for an explicit fit.
  function fit(rect, { animate = false, ...room } = {}) { if (animate) fly(on(rect, room), 'fit'); else set(on(rect, room)()); }
  function set(v) {
    stop();
    const raised = drop();
    ({ s, tx, ty } = v);
    if (raised) layer.style.transform = css(); // else one frame shows the old view without its lift
    apply();
  }
  /** Raises the view by y screen px (0: back down); glides unless atOnce, less motion or a hidden page. False: already so. */
  function setLift(y, atOnce) {
    if (y === lift) return false;
    lift = y;
    if (y) up = true;
    raise(-y, !(atOnce || reduced.matches || document.hidden));
    return true;
  }
  /** A glide ends where it is, until the next setLift. */
  function freeze() { if (up) { const y = standing(); raise(y); lift = -y; } }
  const land = () => { if (up) layer.style.transition = 'none'; }; // a glide is at its end at once
  document.addEventListener('visibilitychange', () => { if (document.hidden) land(); });

  const take = () => { stop(); onHand(); };
  let held = false; // hold(true): the person can neither pan nor zoom; fit and set still move it (Play full screen)
  view.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (held) return;
    take();
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
    else pan(-e.deltaX, -e.deltaY);
  }, { passive: false });
  let g0 = 1;
  view.addEventListener('gesturestart', (e) => { e.preventDefault(); if (!held) take(); g0 = s; });
  view.addEventListener('gesturechange', (e) => { e.preventDefault(); if (!held) { take(); zoomAt((g0 * e.scale) / s, e.clientX, e.clientY); } });
  view.addEventListener('gestureend', (e) => e.preventDefault());

  return {
    pan, zoomAt, fit, on, fly, stop, set, resized, scaleOf, hold: (yes) => { held = yes; },
    lift: setLift, fold, freeze, land,
    lifted: () => lift !== 0,
    /** The view as it is on screen; base: without the lift, the one to keep (Back, a page, full screen). snapshot and
     *  restore: both, for a picture that puts the view back as it was. */
    get: () => ({ s, tx, ty: ty - lift }),
    base: () => ({ s, tx, ty }),
    snapshot: () => ({ s, tx, ty, lift }),
    restore(v) { set({ s: v.s, tx: v.tx, ty: v.ty }); setLift(v.lift, true); },
    /** What is in the middle, and the zoom: the same place at every size. at: the aim for it. */
    place: () => ({ x: (view.clientWidth / 2 - tx) / s, y: (view.clientHeight / 2 - ty) / s, s }),
    at: (p) => () => ({ s: p.s, tx: view.clientWidth / 2 - p.x * p.s, ty: view.clientHeight / 2 - p.y * p.s }),
    size: () => ({ W: view.clientWidth, H: view.clientHeight }),
  };
}
