// What a board may hand to the Quest panel: a list of changes for a card there, never a message. A board's own script can
// post at any time, so everything here holds without a press: the fields are checked and copied one by one, only the board
// that plays on the person's screen gets through, and none while an agent takes steps in it.

const WAIT_MS = 5000; // the panel leaves a request older than 4 s alone, so no card comes after the board said no
const QUIET_MS = 2000;
/** Commands of an agent that take no step in a board: the reads of server/pause.mjs without wait, which play calls. */
export const LOOKS = ['tree', 'find', 'at', 'bbox', 'digest', 'status', 'logs', 'events', 'mark'];

const MAKERS = ['claude', 'codex', 'agy', 'anyone'];
const NOBODY = ['all', 'coordinator', 'user', 'person', 'you', 'council']; // with the pattern below: validateName, swarm/lib/store.mjs
const WORD = /^[A-Za-z0-9 ._-]{1,60}$/, MODEL = /^[A-Za-z0-9 ._:/[\]-]{1,80}$/, AGENT = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const is = (re, v) => typeof v === 'string' && re.test(v);
const need = (ok, what) => { if (!ok) throw new Error(what); };
// One line that can't end its own quotes: no line breaks, control, bidi or other hidden characters (the joiners of emoji stay).
const line = (text) => text.replace(/\r\n|[\t-\r\u0085\u2028\u2029]/g, ' ').replaceAll('"', "'").replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}]/gu, '').trim();

function change(c, i) {
  const at = `Change ${i + 1}: `, anyone = c?.maker === 'anyone';
  need(is(WORD, c?.step), `${at}the step is not valid`);
  need(is(AGENT, c.agent) && !NOBODY.includes(c.agent) && !c.agent.startsWith('coordinator-'), `${at}the agent's name is not valid`);
  need(MAKERS.includes(c.maker), `${at}the maker is not valid`);
  need(anyone ? c.model === '' : is(MODEL, c.model), `${at}the model is not valid`);
  need(anyone ? c.effort === '' : is(WORD, c.effort), `${at}the effort is not valid`);
  need(typeof c.why === 'string', `${at}the reason is not text`);
  need(c.why.length <= 200, `${at}the reason is longer than 200 characters`);
  return { step: c.step, agent: c.agent, maker: c.maker, model: c.model, effort: c.effort, why: line(c.why) };
}
/** {v, changes} as they may go on; throws why not. */
export function check(m) {
  need(Array.isArray(m.changes), 'The list of changes is missing');
  need(m.changes.length > 0, 'There are no changes');
  need(m.changes.length <= 30, 'There can be at most 30 changes');
  need(Number.isSafeInteger(m.v) && m.v >= 0, 'The version of the plan is not valid');
  return { v: m.v, changes: Array.from(m.changes, change) }; // map would skip the holes of a list
}

/** state(): {app: runs in Herdr, hidden, playing: the file of the board that plays, page} now; toApp(message); tell(board,
 *  loads, message): to that board, unless it was loaded again since loads. */
export function createSends({ clock, state, toApp, tell, now = Date.now }) {
  const steps = new Map(); // file → {n: steps under way, at: when the last one ended}
  const open = new Map(); // ref → {b, loads, end}
  let fresh = clock.now(); // when the page came on the screen, or last refused a send because it just had
  function gate(b) {
    const s = state(), st = steps.get(b.file);
    need(s.app, 'Changes can only be sent from Atelier in Herdr');
    need(!s.hidden, 'This drawing is not on the screen now');
    need(s.playing === b.file && s.page === b.page, 'Only the drawing that plays can send changes');
    if (clock.now() - fresh < QUIET_MS) { // before the reasons below: a drawing that sends all the time would get through when one of them ends
      fresh = clock.now();
      throw new Error('Atelier has just come on the screen. Wait two seconds, then send again');
    }
    need(b.ready, 'The drawing is still loading');
    need(!st || (!st.n && clock.now() - st.at >= QUIET_MS), 'An agent is trying this drawing now');
    need(![...open.values()].some((o) => o.b === b && o.loads === b.loads), 'The last changes are still on their way');
  }
  return {
    /** The page shows again after it was hidden. */
    shown() { fresh = clock.now(); },
    /** An agent's step in that board begins; returns: it ended. */
    step(file) {
      const st = steps.get(file) ?? { n: 0, at: 0 };
      steps.set(file, st);
      st.n++;
      return () => { st.n--; st.at = clock.now(); };
    },
    /** A board's {__atelier: 'send'}. */
    send(b, m) {
      const { loads } = b, id = is(/^[A-Za-z0-9-]{1,64}$/, m.id) ? m.id : null;
      const say = (ok, why) => tell(b, loads, { __atelier: 'sent', id, ok, why });
      let what;
      try { need(id !== null, 'The id of the send is not valid'); gate(b); what = check(m); } catch (e) { return say(false, e.message); }
      const ref = crypto.randomUUID();
      const end = (ok, why) => { stop(); open.delete(ref); say(ok, why); };
      const stop = clock.after(WAIT_MS, () => end(false, 'The Quest panel did not answer'));
      open.set(ref, { b, loads, end });
      toApp({ type: 'quest-send', ref, ...what, at: now() });
    },
    /** The panel's answer. False: not one this page waits for. */
    answered(ref, ok, why) {
      const o = open.get(ref);
      if (!o) return false;
      if (ok === true) o.end(true, ''); else o.end(false, typeof why === 'string' && why ? why.slice(0, 300) : 'The Quest panel did not take them');
      return true;
    },
  };
}
