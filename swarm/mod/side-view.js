// The side halls, as data: the orchestrator's room and what the Hall shows for 0 to 5 side quests. Pure functions: no
// drawing and no imports. Copied from the approved boards OrchestratorRoom and SideQuests; all positions are art px.
//
// Input, one plain object (every field may be missing; what is missing or odd is shown as unknown or left out):
//   { paused?: Pause,            the whole quest
//     sideQuests: [ {            in tab order, 2 to 5 (0 means a quest without side quests)
//       id, name,
//       state: "working" | "needs" | "waiting" | "done" | "stopped",
//       working?: number,        agents working in it now
//       needs?: [name],          who waits for the person
//       waitsFor?: id,           the side quest it waits for
//       reason?: string,         why it stopped, why it waits, or why nobody works in it
//       steps?: { done, total },
//       paused?: Pause } ],
//     direct?: [name] }          the ones of one step: they have no house and run from the main hall
//   Pause = { by: "you" | "quota", finishing?: [name], until?: ms }   finishing: still finishing their step ([] = nobody)

/** The room, in hall-data's shape. design/orchestrator/bake.py reads this line. */
export const MAP_KEEP = {"cols":15,"rows":9,"ox":8,"oy":14,"doorX":112,"w":256,"h":160,"title":"Keep","life":{"screen":[24,56,37,12,"#0d1512"],"glow":[90,76,22,14,"#ffb84a"]},"furn":[["table.png",126,53,112,56,108],["candle.png",126,47,6,14,109],["candle.png",232,47,6,14,109],["desk.png",20,54,88,56,110],["keep-furn-10.png",52,87,24,31,119],["keep-furn-0.png",2,127,16,32,159],["keep-furn-2.png",238,127,16,32,159]],"blocked":[[0,0],[1,0],[2,0],[3,0],[4,0],[5,0],[6,0],[7,0],[8,0],[9,0],[10,0],[11,0],[12,0],[13,0],[14,0],[0,1],[1,1],[2,1],[3,1],[4,1],[5,1],[6,1],[7,1],[8,1],[9,1],[10,1],[11,1],[12,1],[13,1],[14,1],[0,2],[1,2],[2,2],[3,2],[4,2],[5,2],[6,2],[7,2],[8,2],[9,2],[10,2],[11,2],[12,2],[13,2],[14,2],[0,3],[1,3],[2,3],[3,3],[4,3],[5,3],[7,3],[8,3],[9,3],[10,3],[11,3],[12,3],[13,3],[14,3],[0,4],[1,4],[2,4],[3,4],[4,4],[5,4],[7,4],[8,4],[9,4],[10,4],[11,4],[12,4],[13,4],[14,4],[0,5],[1,5],[2,5],[3,5],[4,5],[5,5],[7,5],[8,5],[9,5],[10,5],[11,5],[12,5],[13,5],[14,5],[0,6],[0,7],[0,8],[14,6],[14,7],[14,8]],"slots":{"keep-1":[3,5,"u","seat"],"map-1":[10,6,"u","stand"],"stand-1":[7,6,"u","stand"],"stand-2":[13,6,"u","stand"],"stand-3":[6,5,"r","stand"],"stand-4":[9,7,"u","stand"],"door":[6,8,"d","door",-8,0],"enter":[6,7,"u","enter",-8,0]}};

export const VISITOR_SLOTS = ["stand-1", "stand-2", "stand-3", "stand-4"];
/** The orchestrator walks to the map while a coordinator reports. */
export const orchestratorSlot = (reporting) => (reporting ? "map-1" : "keep-1");

/** The board's tab colours. `words` and `ask` are the small line under a tab's name. */
export const TAB_COLORS = { bg: "#0d1018", hover: "#151a26", picked: "#1c2232", name: "#c8cfdf", pickedName: "#ffffff", words: "#9aa5bd", ask: "#f5b86a" };
const DOT = { working: "#60a5fa", needs: "#f5b86a", waiting: "#6b7488", done: "#34d399", stopped: "#6b7488", unknown: "#6b7488" };
/** Branch colours on the large screen (not for text). */
const HUE = { working: "#5a9df5", needs: "#f5b04a", waiting: "#5d6675", done: "#3fbf80" };
const STATES = ["working", "needs", "waiting", "done", "stopped"], CRASHED = "#f87171";
const MAX = 5, BLOCKS = 7;

const isObj = (v) => Boolean(v) && typeof v === "object";
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const names = (v) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const some = (list) => (list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", "));
const cut = (s) => ([...s].length > 24 ? `${[...s].slice(0, 23).join("")}…` : s);
const knownPause = (p) => p?.by === "you" || p?.by === "quota";
const listOf = (input) => (Array.isArray(input?.sideQuests) ? input.sideQuests : []);

/** One side quest, checked. `still`: paused, and the data says nobody is at work in it. `named`: its agents in the whole pause's list. */
function read(raw, wholePause, named) {
  const q = isObj(raw) ? raw : {}, needs = names(q.needs), working = count(q.working);
  let state = STATES.includes(q.state) ? q.state : "unknown";
  if (needs.length && (state === "working" || state === "waiting")) state = "needs";
  const over = state === "done" || state === "stopped", own = q.paused, any = own || wholePause;
  const pause = !over && knownPause(any) ? any : null;
  // Its own list of who is finishing decides; the whole quest's list may name agents from other side quests.
  const still = Boolean(pause) && (pause === own && Array.isArray(own.finishing) ? !own.finishing.length : (Array.isArray(pause.finishing) && !pause.finishing.length) || (working === 0 && !named.length));
  const finishing = Boolean(pause) && !still && (working > 0 || named.length > 0 || (pause === own && names(own.finishing).length > 0));
  const done = count(q.steps?.done), total = count(q.steps?.total), steps = total > 0 && done !== null && done <= total ? { done, total } : null;
  return { id: text(q.id), name: text(q.name) || "unknown", state, needs, working, steps, own, pause, over, still, finishing, waitsFor: text(q.waitsFor), reason: text(q.reason) };
}
/**
 * The side quests on show. `asking` and `crashed` are the house's own lists (`houses`: { name, quest }), so a tab says who
 * waits for the person from the same list that seats them at the Council; without them the data's `needs` counts.
 * `groups` is the step list's: a side quest with a step that passed before says so as the list does, with its reason.
 */
const quests = (input, { asking, crashed, groups } = {}) => listOf(input).slice(0, MAX).map((raw) => {
  const id = text(raw?.id), here = (list) => (list ?? []).filter((a) => a.quest !== null && a.quest === id).map((a) => a.name);
  const needs = asking && here(asking);
  const said = needs ? { ...raw, needs, state: raw?.state === "needs" && !needs.length ? "working" : raw?.state } : raw;
  // `working` counts workers only: a side coordinator still typing is in the whole pause's list by name.
  const typing = names(input.paused?.finishing).filter((n) => isObj(input.members) && input.members[n] === id);
  const again = [...new Set((groups ?? []).filter((g) => id && g.id === id).flatMap((g) => g.rows).filter((r) => r.again).map((r) => r.who))];
  return { ...read(said, input.paused, typing), crashed: here(crashed), again };
});
const asks = (q) => q.state === "needs" || q.needs.length > 0;
/** The state a castle and a branch show: a stopped or paused-out one stands dark, like one that waits. */
const shown = (q) => (q.state === "stopped" || (q.still && q.state === "working") ? "waiting" : q.state);

function when(until, now) {
  const d = new Date(typeof until === "number" && until > 0 ? until : NaN);
  if (Number.isNaN(d.getTime())) return null;
  const two = (n) => String(n).padStart(2, "0"), time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const today = new Date(now), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const away = Math.round((day(d) - day(today)) / 86400000);
  if (away === 0) return `at ${time}`;
  if (away === 1) return `tomorrow at ${time}`;
  if (away === -1) return `yesterday at ${time}`;
  return `${"Sun Mon Tue Wed Thu Fri Sat".split(" ")[d.getDay()]} ${d.getDate()} ${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[d.getMonth()]} at ${time}`;
}

/** The Pause or Resume button and the words beside it, for the whole quest or one side quest. */
export function pauseControl(pause, { now = Date.now() } = {}) {
  if (!pause) return { state: "running", button: "Pause", words: "" };
  if (pause.by !== "you" && pause.by !== "quota") return { state: "unknown", button: null, words: "Pause state unknown." };
  let why = "Paused by you.";
  if (pause.by === "quota") {
    const back = when(pause.until, now), came = back && pause.until <= now ? "came" : "comes";
    why = `Paused at your quota limit. ${back ? `Quota ${came} back ${back}.` : "When the quota comes back is unknown."}`;
  }
  const left = names(pause.finishing);
  const rest = !Array.isArray(pause.finishing) ? "What is still finishing is unknown." : left.length ? `Still finishing: ${some(left)}.` : "Nothing is still running.";
  return { state: "paused", button: "Resume", words: `${why} ${rest}` };
}

/** It was finished, newer work changed its files, and nobody checks it yet. */
const toCheck = (q) => q.again.length > 0 && !q.working && !q.pause && !q.crashed.length && !asks(q) && (q.state === "waiting" || q.state === "working");

function wordsOf(q, all) {
  if (asks(q)) return q.needs.length ? `needs you: ${some(q.needs)}` : "needs you";
  if (q.crashed.length) return `crashed: ${some(q.crashed)}`;
  if (q.state === "done" || q.state === "unknown") return q.state;
  if (q.state === "stopped") return q.reason ? `stopped: ${q.reason}` : "stopped";
  if (q.pause) return q.finishing ? "pausing" : "paused";
  if (toCheck(q)) return "to check again";
  if (q.state === "waiting") {
    const first = q.waitsFor && all.find((o) => o !== q && o.id === q.waitsFor && o.name !== "unknown");
    return first ? `waits for ${cut(first.name)}` : q.reason ? `waiting: ${q.reason}` : "waiting";
  }
  return q.working === null ? "working" : `${q.working} working`;
}

function pauseOf(q, wholePause, opts) {
  if (q.over) return { state: "over", button: null, words: "" };
  if (q.own) return pauseControl(q.own, opts);
  if (knownPause(wholePause)) return { state: "paused", button: null, words: "Paused with the whole quest." };
  if (wholePause) return pauseControl(wholePause, opts);
  return pauseControl(null, opts);
}

const castle = (q, i, n) => {
  const st = shown(q);
  if (st === "unknown") return null; // no picture claims anything; the others keep their places
  const file = `${st === "working" ? `working-${(i % 2) + 1}` : st}.png`;
  return { file, x: 133 + Math.round(n > 1 ? (i * 74) / (n - 1) : 37), y: 38, w: 24, h: 32, z: 112 + i };
};

/** Tabs, the main hall's tab and the castles on the map. `show` is false for a quest without side quests. */
export function sideView(input, opts = {}) {
  const all = quests(input, opts), n = all.length, here = names(input?.direct).length;
  if (!n && !here) return { show: false, main: null, tabs: [], castles: [] };
  const total = listOf(input).length + here, more = total - here - n, pause = pauseControl(input.paused, opts);
  const running = `${total} side quest${total === 1 ? "" : "s"}${here ? `, ${here} run${here === 1 ? "s" : ""} from here` : ""}${more ? `, ${more} not shown` : ""}`;
  const finishing = names(input.paused?.finishing).length > 0 || all.some((q) => q.finishing);
  // The main tab counts people, as many as wait for you. One alone goes by its side quest's name, else by its own.
  const askers = opts.asking ?? all.filter(asks).map((q) => ({ name: q.name, quest: q.id }));
  const waiting = askers.length, tail = waiting === 1 ? "needs you" : "need you";
  const who = waiting === 1 ? cut(all.find((q) => q.id && q.id === askers[0].quest)?.name ?? askers[0].name) : `${waiting}`;
  const ask = waiting ? `${who} ${tail}` : null;
  return {
    show: true,
    // `tail`: the end of `words` that is never cut off; the name before it is.
    main: { name: "Main hall", words: ask ?? (pause.state === "paused" ? (finishing ? "pausing" : "paused") : running), tail: ask ? tail : null, ask: Boolean(ask), dot: ask ? DOT.needs : DOT.done, pause },
    tabs: all.map((q) => ({ id: q.id, name: q.name, label: cut(q.name), state: q.state, words: wordsOf(q, all), ...(toCheck(q) ? { cause: q.again.join(". ") } : {}), reason: q.reason, ask: asks(q), dot: asks(q) ? DOT.needs : q.crashed.length ? CRASHED : q.pause ? DOT.waiting : DOT[q.state], pause: pauseOf(q, input.paused, opts) })),
    castles: all.map((q, i) => castle(q, i, n)),
  };
}

/** Finished steps as lit blocks: one per step up to the seven the screens have room for, scaled above that; full only when every step is. */
const lit = ({ done, total }) => (total <= BLOCKS ? done : Math.floor((done * BLOCKS) / total));

/**
 * The desk's screens. `seated`: somebody sits at the desk; only then, and without reduced motion, does anything move.
 * graph: the large screen, one branch per side quest (`quest` is its index) on the line of the whole quest.
 * bars: the second screen, one row per side quest, one block per finished step. `blink` marks the step in progress.
 */
export function screens(input, { seated = false, reduced = false, asking, crashed } = {}) {
  const all = quests(input, { asking, crashed }), n = all.length, live = Boolean(seated) && !reduced;
  if (!n) return { graph: [], bars: [] };
  const graph = [{ x: 29, y: 47, w: 72, h: 1, bg: "#d9a850" }, ...[29, 100].map((x) => ({ x: x - 1, y: 46, w: 3, h: 3, bg: "#ffdf98" }))], bars = [];
  all.forEach((q, i) => {
    const st = shown(q), blocks = q.steps ? Math.min(q.steps.total, BLOCKS) : 0, at = q.steps ? lit(q.steps) : 0, active = st === "working" && q.working !== 0 && Boolean(q.steps) && q.steps.done < q.steps.total;
    const h = n > 4 ? 1 : 2, row = 57 + i * (n > 4 ? 2 : n > 3 ? 2.75 : 3) + (n < 4 ? 1 : 0);
    bars.push({ x: 68, y: row, w: 2, h, bg: "#d9a850" });
    for (let k = 0; k < blocks; k++) bars.push({ x: 72 + k * 4, y: row, w: 3, h, bg: k < at || (active && k === at) ? "#d9a850" : "#2c2618", blink: active && k === at && live });
    if (st === "unknown") return;
    const gap = n > 4 ? 4.5 : n > 3 ? 5.5 : 7, y = Math.round(46 - gap * (n - i)) + 1, x = 34 + i * 3, end = x + 5 + (st === "done" ? at || BLOCKS : at) * 6;
    const put = (b) => graph.push({ ...b, bg: HUE[st], quest: i });
    put({ x, y, w: 1, h: 47 - y });
    put({ x, y, w: Math.max(6, end - x), h: 1 });
    if (st === "done") put({ x: end, y, w: 1, h: 47 - y });
    for (let k = 0; k < at; k++) put({ x: x + 5 + k * 6, y: y - 1, w: 3, h: 3 });
    if (active) put({ x: end, y: y - 1, w: 3, h: 3, blink: live });
  });
  return { graph, bars };
}

// ---- who is in which house ----

/**
 * view-state's hallNodes, split by house with `selected.hallView` (side quests, plus `members`: agent name to side quest
 * id). The main hall holds the orchestrator, everybody without a side quest, and whoever is done, waits for the person or
 * rests because of a pause, and the side coordinators in `meeting` (name -> { peers }) while they plan with somebody who
 * can come; a side quest's house
 * holds the rest of its agents, its coordinator at the desk. Returns { main: [node], sides: { id: [node] }, asking,
 * crashed }, the last two [{ name, quest }]: who waits for the person and who crashed, `quest` null for no side quest.
 * Without side quests and without a pause `main` is `nodes` itself.
 */
export function houses(nodes, view, { meeting } = {}) {
  const list = listOf(view), members = list.length && isObj(view.members) ? view.members : {};
  const whole = knownPause(view?.paused) ? view.paused : null, quests = new Map(list.filter((q) => text(q?.id)).map((q) => [q.id, q]));
  const asking = [], crashed = [];
  if (!quests.size && !whole && !names(view?.direct).length) return { main: nodes, sides: {}, asking, crashed };
  const questOf = (name) => (Object.hasOwn(members, name) && quests.has(members[name]) ? members[name] : null);
  const sides = Object.fromEntries([...quests.keys()].map((id) => [id, []])), main = [];
  const factsOf = (n) => {
    const id = questOf(n.name), quest = id === null ? null : quests.get(id), leads = quest !== null && n.role === "coordinator";
    const asks = !n.trouble && (n.status === "blocked" || names(quest?.needs).includes(n.name));
    const pause = knownPause(quest?.paused) ? quest.paused : whole;
    // Paused: it rests once the pause no longer lists it (a side coordinator for its whole side quest). Unknown: it works on.
    const finishing = Array.isArray(pause?.finishing) ? names(pause.finishing) : null;
    const rests = finishing !== null && !asks && !n.trouble && n.status !== "done" && n.status !== "rate_limited"
      && !finishing.some((x) => x === n.name || (leads && questOf(x) === id));
    return { id, quest, leads, asks, rests, away: rests || Boolean(n.trouble) || Boolean(n.gone) || n.status === "rate_limited" };
  };
  const facts = new Map(nodes.filter((n) => !n.isCoordinator).map((n) => [n.name, factsOf(n)]));
  // Somebody who waits for you sits at the table too; a partner who can't come leaves nobody to plan with.
  const comes = (name) => Boolean(facts.get(name)) && (facts.get(name).asks || !facts.get(name).away);
  for (const n of nodes) {
    if (n.isCoordinator) {
      if (n.status === "blocked") asking.push({ name: "Orchestrator", quest: null });
      main.push(quests.size ? { ...n, title: "Orchestrator" } : n);
      continue;
    }
    const { id, quest, leads, asks, rests, away } = facts.get(n.name);
    if (asks) asking.push({ name: n.name, quest: id });
    if (n.trouble === "crashed") crashed.push({ name: n.name, quest: id });
    // Waiting for you, a pause and whatever stops it keep an agent from the planning. There it goes by its side quest's name.
    const plans = !asks && !away && [...(meeting?.get(n.name)?.peers ?? [])].some(comes);
    const node = asks ? { ...n, status: "blocked" } : rests ? { ...n, resting: true } : plans ? { ...n, meeting: true, title: quest?.name } : n;
    if (id === null || asks || rests || plans || (n.status === "done" && !n.trouble)) main.push(node);
    else sides[id].push(leads ? { ...node, desk: true } : node);
  }
  return { main, sides, asking, crashed };
}
