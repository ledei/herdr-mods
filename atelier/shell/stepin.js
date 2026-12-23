// The person steps in on the open canvas: atelierd then stops every agent that uses it (server/pause.mjs) until they press
// Continue. Stepping in is changing or operating something. Pointing is not: selecting tells the agent what "this" is, as
// do comments, a scope and Add to chat; nor is looking around (scroll, zoom, pages, panels, versions). main.js reports a
// board that moved, by hand or by Cmd-Z. An agent's own steps are untrusted DOM events and never count.
const OPERATES = '.play, .pmenu button, .vbar button, .vpanel .restore, .tweaks .tbody button';
const VALUES = '.ipanel input, .tweaks input, .tweaks select';
const COUNTS = { click: OPERATES, input: VALUES, dragstart: '.lpanel .lrow' };

export const stepsIn = (e) => Boolean(e.isTrusted && Object.hasOwn(COUNTS, e.type) && e.target?.closest?.(COUNTS[e.type]));

/** The boards' frames, also those of a comparison. */
export const frames = () => [...document.querySelectorAll('.board > iframe, .vboard > iframe')];

/** Listens on the shell, and on the boards while playing(): then every press and key in one is the person's (server/
 *  bridge.js tells). stepIn() → a promise. hand(kind, frame's window): 'press' until 'release', and 'use' for a key or a
 *  scroll, which holds nothing: only a press or a key steps in. Returns what main.js calls when a board moved. */
export function watchPerson({ playing, stepIn, hand }) {
  let sending = false;
  const send = () => { if (!sending) { sending = true; stepIn().catch(() => {}).finally(() => { sending = false; }); } };
  for (const type of Object.keys(COUNTS)) addEventListener(type, (e) => { if (stepsIn(e)) send(); }, true);
  addEventListener('message', (e) => {
    const kind = e.data?.__atelier;
    if (!['person', 'release', 'scroll'].includes(kind) || !playing() || !frames().some((f) => f.contentWindow === e.source)) return;
    if (kind === 'person') send();
    hand(kind === 'release' ? kind : e.data.held ? 'press' : 'use', e.source);
  });
  return send;
}
