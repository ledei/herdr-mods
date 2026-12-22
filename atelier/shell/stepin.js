// The person steps in on the open canvas: atelierd then stops every agent that uses it (server/pause.mjs) until they press
// Continue. An agent's own steps are untrusted DOM events and never count. Nor do scrolling, zooming, moving, panning and
// looking around (pages, tools, opening a panel), nor what gives an agent input: a comment, a scope, Add to chat, Mark up.
const BOARDS = '.board, .lbl, .vboard'; // select or drag one; with Play, the board itself says it (server/bridge.js)
const HANDS = '.play, .pmenu, .vbar, .lpanel, .ipanel, .tweaks, .vpanel'; // play one, or change it from a panel
const GIVES = '#toolbar, #tb-more, .cpanel, .cpop, .pin, .scopechip, .cap-tray, .cap-edit, .pclose, .vclose, .ladd, .ltwist';
const FIELD = 'input, textarea, select, [contenteditable]';
const QUIET = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'Escape', 'Tab'];
const PRESSES = ['Enter', ' ', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

/** Is this event the person stepping in? marking: a tool that gives input is on (Comment, Area, Add to chat, Mark up);
 *  undo: there is a board move that Cmd-Z would undo. */
export function stepsIn(e, { marking, undo }) {
  const on = (s) => e.target?.closest?.(s);
  if (!e.isTrusted || on(GIVES)) return false;
  if (e.type === 'pointerdown') return e.button === 0 && Boolean(on(HANDS) || (!marking && on(BOARDS)));
  if (on(FIELD)) return Boolean(on(HANDS)) && !QUIET.includes(e.key);
  return e.key === 'z' && e.metaKey ? undo : Boolean(on(HANDS)) && PRESSES.includes(e.key);
}

/** Listens on the shell and on every board's frame. state() → {marking, undo}; stepIn() → a promise. */
export function watchPerson({ state, stepIn }) {
  let sending = false;
  const send = () => { if (!sending) { sending = true; stepIn().catch(() => {}).finally(() => { sending = false; }); } };
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, (e) => { if (stepsIn(e, state())) send(); }, true);
  addEventListener('message', (e) => {
    if (e.data?.__atelier === 'person' && [...document.querySelectorAll('.board > iframe, .vboard > iframe')].some((f) => f.contentWindow === e.source)) send();
  });
}
