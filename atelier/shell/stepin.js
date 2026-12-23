// The person steps in on the open canvas: atelierd then stops every agent that uses it (server/pause.mjs) until they press
// Continue. Stepping in is changing or operating something. Pointing is not: selecting tells the agent what "this" is, as
// do comments, a scope and Add to chat; nor is looking around (scroll, zoom, pages, panels, versions). main.js reports a
// board that moved, by hand or by Cmd-Z. An agent's own steps are untrusted DOM events and never count.
const OPERATES = '.play, .pmenu button, .vbar button, .vpanel .restore, .tweaks .tbody button';
const VALUES = '.ipanel input, .tweaks input, .tweaks select';
const FIELD = 'input, textarea, select';
const COUNTS = { click: OPERATES, input: VALUES, dragstart: '.lpanel .lrow' };

export const stepsIn = (e) => Boolean(e.isTrusted && Object.hasOwn(COUNTS, e.type) && e.target?.closest?.(COUNTS[e.type]));

/** The boards' frames, also those of a comparison. */
export const frames = () => [...document.querySelectorAll('.board > iframe, .vboard > iframe')];

/** Text in the field the person is in that isn't saved yet. A panel keeps what it saved, or put there, as the field's
 *  default value. */
export function halfTyped(a = document.activeElement) {
  return Boolean(a?.matches?.('input:not([type=range]), textarea') && a.value !== a.defaultValue);
}

/** The person's hand in Atelier's own window, the canvas too: tell('press') until tell('release'), however the press ends,
 *  tell('type') for a key in a field, tell('touch') for a scroll or a key in a panel. */
export function watchShell(tell) {
  const on = (type, fn) => addEventListener(type, fn, true), end = () => { down = null; tell('release'); };
  const canvas = (e) => e.target.closest?.('#view'); // the camera has its own word for a scroll there
  let down = null, dragged = false; // the pointer that is held; dragged: the browser has taken it for a drag, until dragend
  on('pointerdown', (e) => { down = e.pointerId; dragged = false; tell('press'); });
  on('dragstart', () => { dragged = true; });
  on('dragend', end);
  for (const type of ['pointerup', 'pointercancel']) on(type, (e) => { if (e.pointerId === down && !(dragged && type === 'pointercancel')) end(); });
  on('pointermove', (e) => { if (down !== null && !e.buttons) end(); }); // let go where nobody saw it: a menu of the system, a row that was drawn again
  on('blur', (e) => { if (e.target === window) end(); });
  on('keydown', (e) => { if (e.target.matches?.(FIELD) && e.key !== 'Escape') tell('type'); // Esc ends it
    else if (!canvas(e) && e.target !== document.body) tell('touch'); });
  on('input', (e) => { if (e.target.matches('input:not([type=range]), textarea')) tell('type'); }); // without a key: dictation, a paste
  on('wheel', (e) => { if (!canvas(e)) tell('touch'); });
}

/** Listens on the shell, and on the boards while playing(): then every press and key in one is the person's (server/
 *  bridge.js tells). stepIn() → a promise. hand(kind, frame's window): 'press' until 'release', and 'use' for a key or a
 *  scroll, which holds nothing: only a press or a key steps in. Returns what main.js calls when a board moved. */
export function watchPerson({ playing, stepIn, hand }) {
  let sending = false;
  const send = () => { if (!sending) { sending = true; stepIn().catch(() => {}).finally(() => { sending = false; }); } };
  for (const type of Object.keys(COUNTS)) addEventListener(type, (e) => { if (stepsIn(e)) send(); }, true);
  addEventListener('message', (e) => {
    const kind = e.data?.__atelier;
    if (kind === 'release' && !e.source) return hand(kind, null); // the last word of a page that is gone by now
    if (!['person', 'release', 'scroll'].includes(kind) || !playing() || !frames().some((f) => f.contentWindow === e.source)) return;
    if (kind === 'person') send();
    hand(kind === 'release' ? kind : e.data.held ? 'press' : 'use', e.source);
  });
  return send;
}
