// ReactBits WarmTooltip port for the Atelier shell (plain ES module, no framework deps).
// Cold hover waits `delay` ms before popping in; once open or within `warmWindow` ms after close,
// sibling triggers open immediately and glide the shared tooltip capsule with directional slide.

const MARGIN = 8;
const ARROW_MARGIN = 10;
const GAP = 9;
const MAX_TILT_DEG = 5;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

export function createWarmTooltips({ delay = 380, warmWindow = 300, grace = 80 } = {}) {
  const shell = document.createElement('div');
  shell.className = 'wt-shell';
  shell.setAttribute('role', 'tooltip');
  shell.hidden = true;

  const card = document.createElement('div');
  card.className = 'wt-card';
  const stage = document.createElement('div');
  stage.className = 'wt-stage';
  const measure = document.createElement('div');
  measure.className = 'wt-measure';
  measure.setAttribute('aria-hidden', 'true');
  const arrow = document.createElement('span');
  arrow.className = 'wt-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  card.append(stage, arrow);
  shell.append(card);
  document.body.append(shell, measure);

  let activeEl = null;
  let state = 'closed'; // 'closed' | 'open' | 'closing'
  let warmUntil = -Infinity;
  let openTimer = 0;
  let leaveTimer = 0;
  let closeTimer = 0;
  let tiltTimer = 0;
  let prevAnchorX = null;

  const clearTimers = () => {
    clearTimeout(openTimer);
    clearTimeout(leaveTimer);
    clearTimeout(closeTimer);
    clearTimeout(tiltTimer);
  };

  const isWarm = () => state !== 'closed' || now() < warmUntil;

  function renderContent(target, label, key) {
    const span = document.createElement('span');
    span.className = target;
    const text = document.createElement('span');
    text.textContent = label;
    span.append(text);
    if (key) {
      const kbd = document.createElement('kbd');
      kbd.className = 'wt-kbd';
      kbd.textContent = key;
      span.append(kbd);
    }
    return span;
  }

  function finishClose() {
    state = 'closed';
    activeEl = null;
    prevAnchorX = null;
    shell.hidden = true;
    shell.classList.remove('open', 'moving', 'cold');
    stage.replaceChildren();
  }

  function beginClose(instant = false) {
    clearTimers();
    if (state === 'closed') return;
    warmUntil = now() + warmWindow;
    if (instant || reduced()) return finishClose();
    state = 'closing';
    shell.classList.remove('open');
    closeTimer = setTimeout(() => {
      if (state === 'closing') finishClose();
    }, 130);
  }

  function place(el, label, key, mode) {
    const side = el.dataset.tipSide || el.closest('[data-tip-side]')?.dataset.tipSide || 'top';
    const m = renderContent('wt-content', label, key);
    measure.replaceChildren(m);
    const mw = Math.ceil(measure.offsetWidth);
    const mh = Math.ceil(measure.offsetHeight);

    const rect = el.getBoundingClientRect();
    const anchorX = rect.left + rect.width / 2;
    const anchorY = side === 'bottom' ? rect.bottom + GAP : rect.top - GAP;
    const x = Math.round(clamp(anchorX - mw / 2, MARGIN, Math.max(MARGIN, window.innerWidth - MARGIN - mw)));
    const y = Math.round(
      side === 'bottom'
        ? clamp(anchorY, MARGIN, Math.max(MARGIN, window.innerHeight - MARGIN - mh))
        : clamp(anchorY - mh, MARGIN, Math.max(MARGIN, window.innerHeight - MARGIN - mh)),
    );
    const arrowLeft = Math.round(clamp(anchorX - x, ARROW_MARGIN, Math.max(ARROW_MARGIN, mw - ARROW_MARGIN)));

    let dir = 0;
    let tiltDeg = 0;
    if (mode === 'move' && prevAnchorX !== null && !reduced()) {
      const dx = anchorX - prevAnchorX;
      dir = Math.sign(dx);
      tiltDeg = Math.tanh(dx / 46) * MAX_TILT_DEG * (side === 'bottom' ? -1 : 1);
    }
    prevAnchorX = anchorX;

    shell.dataset.side = side;
    const nextLayer = renderContent('wt-layer', label, key);
    if (mode === 'move' && dir !== 0 && !reduced()) {
      nextLayer.style.setProperty('--wt-dir', String(dir));
      nextLayer.classList.add('enter');
      for (const old of [...stage.children]) {
        old.classList.add('exit');
        old.style.setProperty('--wt-dir', String(dir));
        setTimeout(() => old.remove(), 160);
      }
      stage.append(nextLayer);
      requestAnimationFrame(() => nextLayer.classList.remove('enter'));
    } else {
      stage.replaceChildren(nextLayer);
    }

    shell.classList.toggle('moving', mode === 'move' && !reduced());
    shell.classList.toggle('cold', mode === 'cold' && !reduced());
    shell.hidden = false;
    shell.style.width = `${mw}px`;
    shell.style.height = `${mh}px`;
    shell.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    arrow.style.left = `${arrowLeft}px`;
    shell.style.setProperty('--wt-tilt', `${tiltDeg.toFixed(2)}deg`);

    if (mode === 'cold' && !reduced()) {
      shell.classList.remove('open');
      void shell.offsetWidth;
    }
    shell.classList.add('open');

    if (tiltDeg !== 0) {
      clearTimeout(tiltTimer);
      tiltTimer = setTimeout(() => {
        shell.style.setProperty('--wt-tilt', '0deg');
      }, 90);
    }
  }

  function show(el, instant = false) {
    const label = el?.dataset.tip?.trim();
    if (!label || el.hidden || el.closest('[hidden]') || (el.disabled && !el.dataset.tipDisabled)) return;
    const key = el.dataset.key?.trim() || '';
    clearTimeout(leaveTimer);
    clearTimeout(closeTimer);
    const wasOpen = state === 'open' || state === 'closing';
    const mode = instant || reduced() ? 'instant' : wasOpen ? 'move' : 'cold';
    activeEl = el;
    state = 'open';
    place(el, label, key, mode);
  }

  function arm(el, fromFocus = false) {
    clearTimeout(openTimer);
    clearTimeout(leaveTimer);
    const label = el?.dataset.tip?.trim();
    if (!label) return;
    if (fromFocus || isWarm()) return show(el, false);
    openTimer = setTimeout(() => {
      openTimer = 0;
      if (activeEl === el || el.matches(':hover')) show(el, false);
    }, delay);
  }

  function leave(el, instant = false) {
    clearTimeout(openTimer);
    if (activeEl && el !== activeEl && !activeEl.contains(el)) return;
    if (state === 'closed') {
      if (activeEl === el) activeEl = null;
      return;
    }
    if (instant || reduced()) return beginClose(true);
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => beginClose(false), grace);
  }

  function attach(root) {
    if (!root) return;
    let over = null;
    root.addEventListener('pointerover', (e) => {
      const target = e.target.closest?.('[data-tip]');
      if (!target || !root.contains(target)) return;
      if (target === over) return;
      over = target;
      arm(target, false);
    });
    root.addEventListener('pointerout', (e) => {
      const leaving = e.target.closest?.('[data-tip]');
      const next = e.relatedTarget?.closest?.('[data-tip]');
      if (leaving && leaving === next) return;
      over = null;
      if (next && root.contains(next)) return;
      leave(leaving || activeEl, false);
    });
    root.addEventListener('focusin', (e) => {
      const target = e.target.closest?.('[data-tip]');
      if (target && root.contains(target) && target.matches(':focus-visible')) arm(target, true);
    });
    root.addEventListener('focusout', (e) => {
      const next = e.relatedTarget?.closest?.('[data-tip]');
      if (next && root.contains(next)) return;
      leave(activeEl, true);
    });
    root.addEventListener('pointerdown', () => beginClose(true), true);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') beginClose(true);
  });
  window.addEventListener('blur', () => beginClose(true));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') beginClose(true);
  }, true);

  return {
    attach,
    setTip(el, label, shortcut = '') {
      if (!el) return;
      el.removeAttribute('title');
      if (label) el.dataset.tip = label;
      else delete el.dataset.tip;
      if (shortcut) el.dataset.key = shortcut;
      else delete el.dataset.key;
      if (activeEl === el && state === 'open') show(el, true);
    },
    refresh(el) {
      if (el && activeEl === el && state === 'open') show(el, true);
    },
    hide(instant = true) {
      beginClose(instant);
    },
    reset() {
      clearTimers();
      warmUntil = -Infinity;
      finishClose();
    },
  };
}
