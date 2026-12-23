// What runs inside a board. `install` is sent to the page as text, so it can use nothing from outside itself.
// It leaves window.__check: look(opts) finds the faults that show in the layout; textsForContrast() and next() hand
// out the texts to be measured in the screenshot; ids(n) names the tagged elements as atelier_edit does.
export function install() {
  const W = innerWidth, H = innerHeight, home = scrollY;
  const root = document.getElementById('dc-root');
  const style = (e, pseudo) => getComputedStyle(e, pseudo);
  const clip = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const ownText = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ').trim();
  const label = (e) => clip(e.getAttribute('aria-label') || ownText(e) || e.innerText || e.getAttribute('placeholder') || e.getAttribute('alt') || e.value || '');
  const tagged = [];
  const tag = (e) => {
    let n = tagged.indexOf(e);
    if (n < 0) { n = tagged.push(e) - 1; e.setAttribute('data-check', n); }
    return n;
  };
  const who = (e) => ({ el: tag(e), tag: e.localName, label: label(e) });

  const visible = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  // The text's own line boxes, without the white space around them.
  const lines = (e) => [...e.childNodes].flatMap((n) => {
    if (n.nodeType !== 3 || !n.data.trim()) return [];
    const r = document.createRange();
    r.setStart(n, n.data.search(/\S/));
    r.setEnd(n, n.data.trimEnd().length);
    return [...r.getClientRects()].filter((q) => q.width > 0.5 && q.height > 0.5);
  });
  // The ancestors that can cut e off: an absolute element escapes the ones it isn't positioned in.
  function* clippers(e) {
    let position = style(e).position;
    for (let p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const s = style(p);
      if (position === 'fixed') return;
      if (position === 'absolute' && s.position === 'static' && s.transform === 'none') continue;
      yield [p, s];
      position = s.position;
    }
  }
  const inner = (p) => {
    const r = p.getBoundingClientRect(), left = r.left + p.clientLeft, top = r.top + p.clientTop;
    return { left, top, right: left + p.clientWidth, bottom: top + p.clientHeight };
  };
  const scrolls = (v) => v === 'auto' || v === 'scroll';
  const cuts = (v) => v === 'hidden' || v === 'clip';
  // The part of a box that is on the board and not cut off, or null.
  function seen(box, e) {
    let left = Math.max(box.left, 0), top = Math.max(box.top, 0), right = Math.min(box.right, W), bottom = Math.min(box.bottom, H);
    for (const [p, s] of [[e, style(e)], ...clippers(e)]) {
      const r = inner(p);
      if (s.overflowX !== 'visible' && p !== document.body) { left = Math.max(left, r.left); right = Math.min(right, r.right); }
      if (s.overflowY !== 'visible' && p !== document.body) { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
    }
    return right - left > 1 && bottom - top > 1 ? { left, top, right, bottom } : null;
  }
  // Whether a person can scroll the page itself that way: html decides, or body when html says nothing.
  const pageScrolls = (overflow) => {
    const own = style(document.documentElement)[overflow];
    return !cuts(own === 'visible' ? style(document.body)[overflow] : own);
  };
  // Scrolls what a person could scroll (never a hidden overflow) until e is in the middle.
  function reveal(e) {
    // From where the board opened, so what is in sight doesn't depend on what was looked at before.
    if (pageScrolls('overflowY')) scrollTo({ top: home, behavior: 'instant' });
    for (const [p, s] of clippers(e)) {
      const a = e.getBoundingClientRect(), b = inner(p);
      if (scrolls(s.overflowY) && p.scrollHeight > p.clientHeight && (a.top < b.top || a.bottom > b.bottom || a.bottom > H)) p.scrollBy({ top: (a.top + a.bottom - b.top - b.bottom) / 2, behavior: 'instant' });
      if (scrolls(s.overflowX) && p.scrollWidth > p.clientWidth && (a.left < b.left || a.right > b.right || a.right > W)) p.scrollBy({ left: (a.left + a.right - b.left - b.right) / 2, behavior: 'instant' });
    }
    const a = e.getBoundingClientRect();
    if ((a.top < 0 || a.bottom > H) && pageScrolls('overflowY')) scrollBy({ top: (a.top + a.bottom - H) / 2, behavior: 'instant' });
  }
  // True when something unrelated (a sheet, the next screen) lies over every point of e.
  function covered(e) {
    const own = style(e).pointerEvents === 'none', was = e.style.cssText;
    if (own) e.style.setProperty('pointer-events', 'auto', 'important');
    const boxes = lines(e).length ? lines(e) : [e.getBoundingClientRect()];
    const points = boxes.flatMap((r) => [[0.5, 0.5], [0.15, 0.25], [0.85, 0.25], [0.15, 0.75], [0.85, 0.75]].map(([x, y]) => [r.left + r.width * x, r.top + r.height * y]));
    const hits = points.map(([x, y]) => document.elementFromPoint(x, y)).filter(Boolean);
    if (own) e.style.cssText = was;
    return hits.length > 0 && hits.every((h) => h !== e && !e.contains(h) && !h.contains(e) && !(e.labels && [...e.labels].some((l) => l.contains(h))));
  }

  const elements = () => [...root.querySelectorAll('*')].filter((e) => !['SCRIPT', 'STYLE', 'TEMPLATE', 'OPTION', 'BR'].includes(e.tagName));
  const isText = (e) => e.namespaceURI === 'http://www.w3.org/1999/xhtml' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.tagName) && ownText(e) !== '';

  // ---------- buttons ----------
  const NATIVE = 'a[href], button, input:not([type=hidden]), select, textarea, summary';
  const ROLES = '[role=button], [role=tab], [role=checkbox], [role=switch], [role=radio], [role=link], [role=menuitem]';
  const handlers = (e) => e[Object.keys(e).find((n) => n.startsWith('__reactProps$'))];
  // A press for sure: what the element is, or says it is, or does on a click.
  const surely = (e) => e.matches(`${NATIVE}, ${ROLES}`) || !!handlers(e)?.onClick;
  // Or it answers a press-down or takes the keyboard.
  const control = (e) => surely(e) || !!handlers(e)?.onPointerDown || (e.hasAttribute('tabindex') && e.tabIndex >= 0);
  // Words beside the link make it part of a sentence; other links beside it are a menu.
  const worded = (n) => /[\p{L}\p{N}]/u.test(n.textContent) && (n.nodeType === 3 || (n.nodeType === 1 && !n.matches('a') && style(n).display === 'inline'));
  const inSentence = (a) => style(a).display === 'inline' && [...a.parentElement.childNodes].some((n) => n !== a && worded(n));
  // A part of a bigger press area: that one is measured instead. A box that only takes a press-down or the keyboard
  // takes in no part that is a press for sure.
  function swallowed(e, min) {
    for (let p = e.parentElement; p && p !== root; p = p.parentElement) {
      if (p.matches('a[href], button, label')) return true;
      if (!e.matches(NATIVE) && (surely(p) || (!surely(e) && control(p))) && p.offsetWidth >= min && p.offsetHeight >= min && p.offsetWidth * p.offsetHeight < (W * H) / 2) return true;
    }
    return false;
  }
  function small(e, min) {
    if (e.matches(':disabled') || e.closest('[aria-disabled=true], [inert], [aria-hidden=true]') || style(e).pointerEvents === 'none') return null;
    if (e.matches('a') && inSentence(e)) return null;
    const own = e.labels?.length ? [...e.labels] : [];
    if (!own.length && swallowed(e, min)) return null;
    const size = (x) => { const r = x.getBoundingClientRect(); return [x.offsetWidth ?? Math.round(r.width), x.offsetHeight ?? Math.round(r.height)]; };
    if ([e, ...own].some((x) => size(x).every((v) => v >= min))) return null;
    reveal(e);
    const r = e.getBoundingClientRect();
    if (!seen(r, e) || covered(e)) return null;
    const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, d = min / 2 - 0.5;
    const reaches = ([px, py]) => { const h = document.elementFromPoint(px, py); return !!h && [e, ...own].some((t) => t === h || t.contains(h)); };
    if ([[x - d, y], [x + d, y], [x, y - d], [x, y + d]].every(reaches)) return null;
    const [w, h] = size(e);
    return { kind: 'button', ...who(e), w, h, min, value: Math.min(w, h) };
  }

  // ---------- text that doesn't fit, and sideways scroll ----------
  function fit(e) {
    const rows = lines(e);
    if (!rows.length) return null;
    let box = e;
    while (box.parentElement && ['inline', 'contents'].includes(style(box).display)) box = box.parentElement;
    for (let x = e; x; x = x === box ? null : x.parentElement) {
      const s = style(x);
      if (s.textOverflow === 'ellipsis' && s.overflowX !== 'visible' && x.scrollWidth > x.clientWidth) return { kind: 'cut', ...who(e) };
      if (s.webkitLineClamp !== 'none' && x.scrollHeight > x.clientHeight + 1) return { kind: 'cut', ...who(e) };
    }
    const fault = (by) => ({ kind: 'text', ...who(e), by: Math.round(by), value: -by });
    const beyond = (r, b) => Math.max(r.right - b.right, b.left - r.left);
    const outside = (r, b) => { const y = (r.top + r.bottom) / 2; return Math.max(y - b.bottom, b.top - y); };
    const s = style(box), own = box.getBoundingClientRect();
    for (const r of rows) {
      if (!scrolls(s.overflowX) && beyond(r, own) > 1) return fault(beyond(r, own));
      if (!scrolls(s.overflowY) && own.height > 0 && outside(r, own) > 2) return fault(outside(r, own));
    }
    let x = true, y = true;
    for (const [p, ps] of [[box, s], ...clippers(box)]) {
      if (p === document.body) break;
      const b = inner(p);
      if (x && ps.overflowX !== 'visible') {
        x = false;
        // Wholly outside is a slide or a drawer put away; at the board's own edge it is the sideways rule's.
        const over = rows.filter((r) => r.left < b.right && r.right > b.left && beyond(r, b) > 1);
        if (cuts(ps.overflowX) && over.length && b.right < W - 1) return fault(beyond(over[0], b));
      }
      if (y && ps.overflowY !== 'visible') {
        y = false;
        // A box half the board high is a screen's content, which a real app scrolls.
        const under = rows.filter((r) => outside(r, b) > 0);
        // With no line in sight at all, it was put away on purpose.
        const shows = rows.some((r) => r.top < b.bottom && r.bottom > b.top);
        if (cuts(ps.overflowY) && p.clientHeight < H / 2 && p.clientHeight > 1 && under.length && shows) return fault(outside(under[0], b));
      }
    }
    return null;
  }
  // A scroller of its own on the way up, or a strip put there on purpose.
  const inStrip = (e) => [...clippers(e)].some(([p, s]) => scrolls(s.overflowX) && p.scrollWidth > p.clientWidth + 1);
  function pastSide(e) {
    const rows = isText(e) ? lines(e) : [e.getBoundingClientRect()];
    const over = Math.max(0, ...rows.filter((r) => r.left < W - 1 && r.right > 1).map((r) => Math.max(r.right - W, -r.left)));
    if (over <= 1 || inStrip(e) || covered(e)) return null;
    // Inside a box that ends before the board does, it is the text rule's.
    for (const [p, s] of clippers(e)) if (cuts(s.overflowX) && p !== document.body && inner(p).right < W - 1) return null;
    return { kind: 'sideways', ...who(e), by: Math.round(over), value: -over };
  }

  // A CSS or SVG picture from another address leaves no status to read: it is asked for once more, as a picture.
  async function lostElsewhere(all) {
    const asked = new Map();
    const ask = (url, e) => {
      const u = new URL(url, document.baseURI);
      if (/^https?:$/.test(u.protocol) && u.origin !== location.origin && !asked.has(u.href)) asked.set(u.href, e);
    };
    for (const e of [document.documentElement, document.body, ...all]) {
      if (!e.checkVisibility()) continue;
      if (e.localName === 'image' && e.href?.baseVal) ask(e.href.baseVal, e);
      for (const pseudo of [undefined, '::before', '::after']) {
        const s = style(e, pseudo);
        if (pseudo && s.content === 'none') continue;
        for (const [, url] of s.backgroundImage.matchAll(/url\("((?:[^"\\]|\\.)*)"\)/g)) ask(url, e);
      }
    }
    const found = await Promise.all([...asked].map(([url, e]) => new Promise((done) => {
      const img = new Image();
      // No answer in time says nothing about the picture.
      const late = setTimeout(() => done(null), 3000);
      const say = (fault) => { clearTimeout(late); done(fault); };
      img.onload = () => say(null);
      img.onerror = () => say({ kind: 'broken', ...who(e), src: url });
      img.src = url;
    })));
    return found.filter(Boolean);
  }
  // How far the page itself scrolls sideways, and the outermost element that reaches that far.
  function pageSideways(all) {
    if (!pageScrolls('overflowX')) return null;
    scrollTo({ left: 1e7, behavior: 'instant' });
    const by = Math.round(scrollX);
    scrollTo({ left: 0, behavior: 'instant' });
    if (by <= 1) return null;
    const shown = all.filter(visible).map((e) => [e, e.getBoundingClientRect().right]);
    const far = Math.max(...shown.map(([, right]) => right));
    const culprit = shown.find(([, right]) => right >= far - 1)?.[0];
    return culprit ? { kind: 'sideways', ...who(culprit), page: true, by, value: -by } : null;
  }
  // Pictures and nothing else: no words, nothing to press.
  function onlyPicture(all) {
    const shown = all.filter(visible);
    if (shown.some((e) => ownText(e) !== '' || control(e))) return false;
    return [document.documentElement, document.body, ...shown].some((e) => ['img', 'video', 'canvas', 'svg', 'picture'].includes(e.localName) || style(e).backgroundImage.includes('url('));
  }

  async function look({ min, width }) {
    const faults = [];
    const all = elements();
    const base = root.querySelector('[data-sc-name] > :not(style, script)') ?? root.firstElementChild;
    const wide = base && base.offsetWidth > W + 1;
    const page = wide ? null : pageSideways(all);
    if (page) faults.push(page);
    if (wide) faults.push({ kind: 'sideways', ...who(base), fixed: base.offsetWidth, at: width ?? W, value: -(base.offsetWidth - W) });
    else {
      for (const p of all) {
        const s = style(p);
        if (!scrolls(s.overflowX) || s.scrollSnapType.startsWith('x') || p.clientHeight < H / 2 || p.scrollWidth <= p.clientWidth + 1 || !visible(p)) continue;
        faults.push({ kind: 'sideways', ...who(p), by: p.scrollWidth - p.clientWidth, value: -(p.scrollWidth - p.clientWidth) });
      }
    }
    for (const e of all) {
      if (!visible(e)) continue;
      const press = control(e) ? small(e, min) : null;
      if (press) faults.push(press);
      const text = isText(e);
      if (!text && !e.matches(NATIVE)) continue;
      // Where the whole page scrolls sideways, that one line says it; no scroll brings what starts left of it.
      const past = wide || (page && e.getBoundingClientRect().left >= -1) ? null : pastSide(e);
      if (past) { faults.push(past); continue; }
      if (!text) continue;
      reveal(e);
      if (!seen(e.getBoundingClientRect(), e.parentElement) || covered(e)) continue;
      const f = fit(e);
      if (f && !(wide && f.kind === 'text')) faults.push(f);
    }
    for (const img of document.images) {
      if (img.complete && !img.naturalWidth && img.getAttribute('src')) faults.push({ kind: 'broken', ...who(img), src: img.currentSrc || img.src });
    }
    scrollTo({ top: home, behavior: 'instant' });
    const missing = performance.getEntriesByType('resource').filter((r) => r.responseStatus >= 400).map((r) => r.name);
    faults.push(...await lostElsewhere(all));
    return { faults, missing, onlyPicture: onlyPicture(all) };
  }

  // ---------- contrast ----------
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (colour) => {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = '#000';
    pen.fillStyle = colour;
    pen.fillRect(0, 0, 1, 1);
    const d = pen.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  let pending = [], hide;
  const NO_MOTION = 'transition: none !important; caret-color: transparent !important;';
  const CLEAR = `*, *::before, *::after, *::placeholder { -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important; -webkit-text-stroke-color: transparent !important; ${NO_MOTION} } svg text, svg tspan, svg textPath { fill: transparent !important; stroke: transparent !important; }`;
  // Puts the text back for a screenshot, or takes it away again.
  async function ink(on) {
    hide.textContent = on ? `*, *::before, *::after { ${NO_MOTION} }` : CLEAR;
    await frames();
  }
  function textsForContrast() {
    const found = [], unmeasured = [];
    for (const e of elements()) {
      const field = e.matches('input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file], [type=hidden]), textarea, select');
      const words = field ? (e.matches('select') ? e.selectedOptions[0]?.text : e.value || e.placeholder) : ownText(e);
      if (!words?.trim() || /^[\p{Extended_Pictographic}\u200d\ufe0f\s]+$/u.test(words) || !visible(e)) continue;
      if (e.matches(':disabled') || e.closest('[disabled], [aria-disabled=true]')) continue;
      const svg = e.namespaceURI === 'http://www.w3.org/2000/svg';
      if (svg && !['text', 'tspan', 'textPath', 'a'].includes(e.localName)) continue;
      const hint = field && !e.value && e.placeholder ? style(e, '::placeholder') : null;
      // SVG text is painted by its fill, and its size is the one on screen.
      const s = style(e), m = svg ? e.closest('text')?.getScreenCTM() : null, size = parseFloat(s.fontSize) * (m ? Math.hypot(m.a, m.b) : 1);
      if (svg && s.fill === 'none') continue;
      const colour = rgba(svg ? s.fill : hint ? hint.color : s.webkitTextFillColor || s.color);
      let alpha = colour[3] * (svg ? parseFloat(s.fillOpacity) : hint ? parseFloat(hint.opacity) : 1), filtered = false;
      for (let p = e; p; p = p.parentElement) {
        const ps = style(p);
        alpha *= parseFloat(ps.opacity);
        filtered ||= ps.filter !== 'none' || ps.mixBlendMode !== 'normal';
      }
      const reason = s.backgroundClip === 'text' || (svg && s.fill.startsWith('url(')) ? 'filled with a picture or gradient' : filtered ? 'under a filter or blend'
        : s.textShadow !== 'none' || (svg && s.stroke !== 'none') ? 'has a text shadow or outline' : null;
      if (reason) { unmeasured.push({ ...who(e), reason }); continue; }
      if (!size || alpha < 0.02) continue;
      const large = size >= 24 || (size >= 18.66 && parseInt(s.fontWeight, 10) >= 700);
      found.push({ e, field, colour: [colour[0], colour[1], colour[2], alpha], large });
    }
    pending = found;
    // The text goes clear, so the screenshot holds only what is behind it.
    hide = document.createElement('style');
    hide.textContent = CLEAR;
    document.head.append(hide);
    return unmeasured;
  }
  // Nothing behind it shows through: a solid colour, or a gradient over the whole box with only solid colours.
  function opaque(s) {
    if (s.backgroundImage === 'none') return rgba(s.backgroundColor)[3] === 1;
    const colours = s.backgroundImage.match(/rgba?\([^)]*\)/g) ?? [];
    return s.backgroundImage.includes('gradient') && s.backgroundSize === 'auto' && !/okl|lab\(|lch\(|color\(/.test(s.backgroundImage) && colours.length > 1 && colours.every((c) => rgba(c)[3] === 1);
  }
  const own = (e, h) => h === e || e.contains(h) || h.contains(e);
  // What is painted over the text there: elements above it that have something to paint.
  function above(e, x, y) {
    const stack = document.elementsFromPoint(x, y);
    const from = stack.findIndex((h) => own(e, h));
    return stack.slice(0, Math.max(from, 0)).filter((h) => {
      const s = style(h);
      return ['IMG', 'VIDEO', 'CANVAS', 'PICTURE', 'image'].includes(h.tagName) || rgba(s.backgroundColor)[3] > 0.02 || s.backgroundImage !== 'none' || s.backdropFilter !== 'none';
    });
  }
  // Why the text at this point can't be measured (a picture or a blur behind it), or null.
  function behind(e, x, y) {
    const stack = document.elementsFromPoint(x, y);
    const from = stack.findIndex((h) => own(e, h));
    for (const h of from < 0 ? [] : stack.slice(from)) {
      if (['IMG', 'VIDEO', 'CANVAS', 'PICTURE', 'image'].includes(h.tagName)) return 'over a picture';
      const s = style(h);
      if ([s, ...['::before', '::after'].map((p) => style(h, p)).filter((v) => v.content !== 'none')].some((v) => v.backgroundImage.includes('url('))) return 'over a picture';
      if (s.backdropFilter !== 'none') return 'over a blur';
      if (opaque(s)) break;
    }
    return null;
  }
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  // The boxes of a text that can be measured where the board is now scrolled to.
  const inSight = ({ e, field }) => (field ? [inner(e)] : lines(e))
    .map((b) => seen({ left: b.left + 1, right: b.right - 1, top: b.top + (b.bottom - b.top) * 0.2, bottom: b.bottom - (b.bottom - b.top) * 0.2 }, field ? e.parentElement : e))
    .filter(Boolean);
  // The texts that are in sight now, with the boxes to measure; scrolls on when none is. Empty means done.
  let veils = [];
  async function next() {
    for (;;) {
      const out = [], wait = [], unmeasured = [];
      veils = [];
      for (const t of pending) {
        const e = t.e;
        const parts = inSight(t);
        if (!parts.length) { wait.push(t); continue; }
        if (covered(e)) {
          // Under a bar that stays put: scrolled to for itself first.
          if (!t.tried) wait.push(t);
          continue;
        }
        const free = document.createElement('style');
        free.textContent = '* { pointer-events: auto !important; }';
        document.head.append(free);
        const centres = parts.map((p) => [(p.left + p.right) / 2, (p.top + p.bottom) / 2]);
        const reason = centres.map(([x, y]) => behind(e, x, y)).find(Boolean);
        const over = centres.flatMap(([x, y]) => above(e, x, y));
        free.remove();
        // A picture behind the text's box, or a layer over it, may still not reach its letters: screenshots tell
        // (see bare).
        if (reason && reason !== 'over a picture') unmeasured.push({ ...who(e), reason });
        else {
          veils.push(...over);
          out.push({ ...who(e), label: label(e), colour: t.colour, large: t.large, boxes: parts, picture: !!reason, veiled: over.length > 0 });
        }
      }
      pending = wait;
      if (out.length || unmeasured.length) { await frames(); return { texts: out, unmeasured, at: { x: scrollX, y: scrollY } }; }
      if (!pending.length) return { texts: [], unmeasured: [] };
      // Waiting for the screen costs, so the texts no scroll helps are dropped here, without it.
      while (pending.length) {
        const t = pending[0], was = t.e.getBoundingClientRect();
        t.tried = true;
        reveal(t.e);
        const now = t.e.getBoundingClientRect();
        // In sight: measured unless still under something. Out of sight but moved: looked at again once drawn.
        if (inSight(t).length ? !covered(t.e) : now.top !== was.top || now.left !== was.left) break;
        pending.shift();
      }
      await frames();
      // Nothing to scroll brings enough of it in: it is put away, and not on the board.
      if (pending.length && !inSight(pending[0]).length) pending.shift();
    }
  }

  // Takes off the board every picture ('pictures') or every layer over a text ('veils'); with no word, puts them back.
  let undo = [];
  async function bare(what) {
    for (const restore of undo.reverse()) restore();
    undo = [];
    const take = (e, property, value) => {
      const was = e.style.cssText;
      e.style.setProperty(property, value, 'important');
      undo.push(() => { e.style.cssText = was; });
    };
    if (what === 'pictures') {
      const off = document.createElement('style');
      off.textContent = 'img, video, canvas, picture, svg image { visibility: hidden !important; } *::before, *::after { background-image: none !important; }';
      document.head.append(off);
      undo.push(() => off.remove());
      for (const e of elements()) if (style(e).backgroundImage.includes('url(')) take(e, 'background-image', 'none');
    }
    if (what === 'veils') for (const e of new Set(veils)) take(e, 'visibility', 'hidden');
    await frames();
  }

  // The names atelier_edit takes, and the imported board an element sits in.
  const ids = () => Promise.all(tagged.map(async (e, n) => {
    const [found] = await window.__atelierBridgeOp('find', { selector: `[data-check="${n}"]` });
    const host = e.closest('[data-sc-name]')?.getAttribute('data-sc-name');
    return { id: found?.id ?? null, imported: host && host !== window.__dcRootName?.() ? host : undefined };
  }));

  window.__check = { look, textsForContrast, next, bare, ink, ids };
}

/** Waits until the board has stopped changing, then says how it started. */
export async function ready() {
  const op = window.__atelierBridgeOp;
  await op('wait', { timeoutMs: 5000 });
  // A {{ value }} or an imported board that is still on its way: looked for in the board only, never in its template.
  const pending = () => document.querySelector('#dc-root .sc-missing, #dc-root .sc-placeholder');
  if (pending()) {
    for (let i = 0; i < 80 && pending(); i++) await new Promise((r) => setTimeout(r, 100));
    await op('wait', { timeoutMs: 5000 });
  }
  // Endless animations stand at their start, so two runs see the same page.
  for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().iterations === Infinity) { a.pause(); a.currentTime = 0; }
  return op('status');
}
