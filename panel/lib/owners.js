// Who drives which side-panel tab (panel.owners), and the rules that decide it. Pure: no host, no fs, no imports, so
// panel-header (the one writer), the Quest panel's Tabs view and the MCP gates (panel/lib/guard.mjs) all use the same
// rules. install.sh copies this file into each panel mod, like state.js. The map is for clarity and consent, not
// security: any process of the same user can write the file. What the rules do guarantee: no valid map means no drive of
// the person's tab (fail closed), and who an agent is (its quests and role) comes from the quests' members.json, never
// from what a request says.
//
// owners = { tabs: { [tabId]: {kind, label, owner: "user"|"<terminal>", driver: "user"|"<terminal>",
//                              mode: "own"|"driving-yours"|"watching", quest, agent: {name, provider, role}, since,
//                              why?, questTitle?} },
//            quests: { [quest]: { allow: boolean (default true), taken: { "<terminal>|<tabId>": {kind, at} } } },
//            earlier: [{tab, kind, label, quest, agent, at, why: "taken back"|"released"}],   (newest last, 20 kept)
//            paused, cleared, uses: see "the pause" below }

export const DENY = {
  off: "The person turned off agent drives for this quest. Work in your own tab instead (herdr-panel open <panel> --new).",
  takenBack: "The person took this tab back. Work in your own tab instead (herdr-panel open <panel> --new); you may drive it again only when they allow it from Quest Tabs.",
  designs: "Reviewers and verifiers do not drive the Atelier canvas. Read the approved designs in the Plan tab instead (the frozen snapshots).",
  nobody: "A drive needs an agent: run it from an agent terminal (HC_TERMINAL_ID).",
  noMap: "The side panel's ownership map (data/panel/owners.json) is missing or unreadable, so no drive of the person's tab is allowed. Work in your own tab instead (herdr-panel open <panel> --new).",
  noQuest: "Only an agent in a quest may drive the person's tab. Work in your own tab instead (herdr-panel open <panel> --new).",
};
const EARLIER_MAX = 20;
const isAgentTabId = (id) => typeof id === "string" && id.startsWith("browser-agent:");
const reviewerLike = (role) => role === "reviewer" || role === "verifier";

export const emptyOwners = () => ({ tabs: {}, quests: {}, earlier: [] });
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
/** The map as panel-header writes it: an object with a tabs object and a quests object. Anything else is no map. */
export const validOwners = (o) => isObj(o) && isObj(o.tabs) && isObj(o.quests);
/** Every quest the agent is in (members.json), else the one it was recorded with. */
const questsOf = (req) => (Array.isArray(req?.quests) && req.quests.length ? req.quests : req?.quest ? [req.quest] : []);
const quest = (o, q) => o.quests?.[q] ?? { allow: true, taken: {} };
const withQuest = (o, q, patch) => ({ ...o, quests: { ...o.quests, [q]: { ...quest(o, q), ...patch } } });
const later = (o, entry) => ({ ...o, earlier: [...(o.earlier ?? []), entry].slice(-EARLIER_MAX) });

/** Is this map entry (a drive, a Take back, an earlier row) part of quest q? Its quest, or any quest its agent was in. */
const inQuest = (e, q) => e?.quest === q || (Array.isArray(e?.quests) && e.quests.includes(q));

export function setAllow(o, q, allow) {
  const cur = quest(o, q);
  if (!allow) return withQuest(o, q, { allow: false, taken: cur.taken });
  // Allowing again forgets the Take backs of this quest, also those filed under another quest of the same agent: the
  // agent may drive those tabs once more.
  const quests = {};
  for (const [name, v] of Object.entries(o.quests ?? {})) {
    if (name === q) continue;
    const taken = Object.fromEntries(Object.entries(v?.taken ?? {}).filter(([, t]) => !inQuest(t, q)));
    quests[name] = { ...v, taken };
  }
  return { ...o, quests: { ...quests, [q]: { ...cur, allow: true, taken: {} } } };
}

/** True when the person took a tab back from this agent in one of these quests: it then drives none of the person's
 *  tabs, of any kind, until the person allows drives again for that quest. */
const takenFrom = (o, by, qs) => qs.some((q) => Object.keys(quest(o, q).taken ?? {}).some((k) => k.slice(0, k.indexOf("|")) === by));

/** May this agent act now? req: {by, role, quest, quests?, kind, tabId?, own?}. No agent (by) is never blocked. A drive
 *  of the person's tab needs a valid map and a quest; Off or a Take back in ANY of the agent's quests refuses it. */
export function check(o, req) {
  if (!req?.by) return { ok: true };
  if (req.kind === "atelier" && reviewerLike(req.role)) return { ok: false, reason: DENY.designs };
  if (req.own) return { ok: true };
  if (!validOwners(o)) return { ok: false, reason: DENY.noMap };
  const qs = questsOf(req);
  if (!qs.length) return { ok: false, reason: DENY.noQuest };
  if (qs.some((q) => quest(o, q).allow === false)) return { ok: false, reason: DENY.off };
  return takenFrom(o, req.by, qs) ? { ok: false, reason: DENY.takenBack } : { ok: true };
}

/** An agent drives the person's tab (or opens its own, own: true). req: {by, name, provider, role, quest, tabId, kind, label, own?}. */
export function take(o, req, now) {
  if (!req?.by) return { owners: o, refused: DENY.nobody, events: [] };
  if (String(req.tabId ?? "").startsWith("browser-agent:")) req = { ...req, own: true }; // an agent tab is never the person's
  const cur = validOwners(o) ? o.tabs[req.tabId] : undefined;
  if (cur?.mode === "own") { // an agent's own tab stays its own: a take never turns it into the person's tab driven
    if (cur.owner !== req.by) return { owners: o, refused: `That is ${cur.agent?.name ?? cur.owner}'s own tab. Work in your own tab (herdr-panel open <panel> --new).`, events: [] };
    req = { ...req, own: true };
  }
  const c = check(o, req);
  if (!c.ok) return { owners: o, refused: c.reason, events: [] };
  if (!validOwners(o)) o = emptyOwners(); // an own tab needs no map; start one
  if (cur && cur.driver !== req.by && cur.driver !== "user") {
    return { owners: o, refused: `${cur.agent?.name ?? cur.driver} is driving this tab. Ask it to release it, or work in your own tab.`, events: [] };
  }
  const entry = {
    kind: req.kind, label: req.label ?? req.kind, owner: req.own ? req.by : "user", driver: req.by,
    mode: req.own ? "own" : "driving-yours", quest: req.quest ?? null, ...(questsOf(req).length > 1 ? { quests: questsOf(req) } : {}),
    agent: { name: req.name ?? req.by, provider: req.provider ?? null, role: req.role ?? null }, since: now,
    ...(req.why ? { why: String(req.why).slice(0, 200) } : {}), ...(req.questTitle ? { questTitle: String(req.questTitle).slice(0, 120) } : {}),
  };
  return { owners: { ...o, tabs: { ...o.tabs, [req.tabId]: entry } }, events: [{ type: req.own ? "own" : "take", tab: req.tabId, kind: req.kind, by: req.by, agent: entry.agent.name, quest: entry.quest, at: now }] };
}

function end(o, tabId, why, now, extra = {}) {
  const e = o.tabs?.[tabId];
  if (!e) return { owners: o, events: [] };
  const tabs = { ...o.tabs };
  delete tabs[tabId];
  const qs = Array.isArray(e.quests) ? { quests: e.quests } : {};
  const done = later({ ...o, tabs }, { tab: tabId, kind: e.kind, label: e.label, quest: e.quest, ...qs, agent: e.agent, by: e.driver, at: now, why });
  return { owners: extra.taken ? withQuest(done, e.quest, { taken: { ...quest(done, e.quest).taken, [`${e.driver}|${tabId}`]: { kind: e.kind, at: now, ...qs } } }) : done,
    events: [{ type: extra.type, tab: tabId, kind: e.kind, by: e.driver, agent: e.agent?.name, quest: e.quest, at: now }] };
}

/** The agent gives the tab back. Only the driver may. */
export const release = (o, tabId, by, now) => (o.tabs?.[tabId]?.driver === by ? end(o, tabId, "released", now, { type: "release" }) : { owners: o, events: [] });
/** The person presses Take back: the drive ends at once and that agent may not drive that tab again this quest. It ends
 *  the tab's pause too (key: its pause key), also when the agent had released the tab while it was paused. On a device
 *  or canvas only the driver is let go: another agent held there still waits. */
export function takeBack(o, tabId, now, key = tabId) {
  const e = o.tabs?.[tabId], p = pauseOf(o, key);
  const r = end(o, tabId, "taken back", now, { type: "take_back", taken: e?.mode === "driving-yours" });
  const hit = (k) => k === key || (Boolean(e) && tabId === "simulator" && k.startsWith("simulator:"));
  const freed = letGo(r.owners, now, "take_back", (k, h) => hit(k) && (!e || k === tabId || h.by === e.driver));
  let owners = freed.owners;
  if (!e && p?.drive) for (const h of p.held) {
    if (h.quest) owners = withQuest(owners, h.quest, { taken: { ...quest(owners, h.quest).taken, [`${h.by}|${tabId}`]: { kind: p.kind, at: now, ...(h.quests ? { quests: h.quests } : {}) } } });
  }
  return { owners, events: e ? r.events : freed.events };
}

// ---- the pause: the person stepped in, or an agent is stuck; every agent waits there until Continue ----
//
// owners.paused  = { [key]: {kind: "browser"|"simulator"|"atelier", why: "person"|"stuck", at, held: [{by, name?, provider?,
//                    quest?, quests?, refused?}], tried?, helper?, drive?} }
// owners.cleared = { [key]: at }    when the key's last pause ended (Continue, Take back, closed, ended), or the at of a
//                    report with nobody to hold; kept a day
// owners.chats   = { [terminal]: chat id, or "" for no chat }    held agents, drivers and those taken back from, as last seen live
// owners.uses    = { [key]: { [terminal]: {at, by, name?, provider?, quest?, quests?} } }   simulator and atelier, USE_MS
//
// key: "browser:<n>" (a panel tab) | "browser-agent:<group>:<web id>" (an agent's own tab) | "simulator:<udid or serial>" |
//      "atelier:<canvas id>". It lies beside `tabs`, never in a tab's entry: take() builds a new entry.
// held: who is named in the bar and may be woken. The pause itself refuses EVERY agent on that key, in a quest or not.
//   refused: it tried to act while paused, so Continue wakes it. at: ms, the report's own time; it names the pause.
//   tried: what a stuck agent did, "<1 to 99> <word>" and nothing else (the bar adds "nothing changed"), so no agent's own
//   text reaches another agent or the bar. The words, one or many: click, tap, swipe, scroll, key press, text input, page
//   load, app launch, script, edit, step; action for a mix. Any other text is dropped, the pause stays. helper: the browser helper's id, for
//   its own tabs. drive: the person's tab was being driven (the 40 px bar with Take back, also after a release).
//
// Who may write it: panel-header only. Anyone may ASK it to, by a request file (guard.mjs writeAskFile, data/panel/ask/):
//   {op: "pause", key, why, at, terminal?, tried?, helper?}  a helper or a stuck agent. It can only stop work. terminal:
//       an agent to hold (needed for an own tab). When no agent uses that key it pauses nothing.
//   {op: "used" | "refused", key, at, terminal}  a tool door: this agent acted on that device or canvas, or was refused
//       there (then Continue wakes it; terminal is required). guard.mjs pauseGate files both. A door that is not Node (the
//       Browser's) files "refused" itself, once per pause and agent; a browser key needs no "used".
//   The file: <14-digit ms>-<[a-z0-9]+>.json, JSON, 0600, written under a name starting with "." and then renamed.
// Continue is the person's: only the bar sends it, in process, as shared "panel.continue" {[key]: the pause's at}. No file
// op ends a pause. A restart or reload keeps it, also of a chat's host: the chat's new terminal takes its place (follow). A helper stops
// the agent by itself at once, and holds that stop with no time limit until the map answers its report: paused[key] (from
// then on the map decides) or cleared[key] >= the report's at (that pause is over). While unanswered it files the report
// again about every 2 s: the same at in the body, a new time in the file name, and any "refused" the map lacks after it.
// So the header answers every pause it reads: it records it, or sets cleared[key] = at when there is nobody to hold. The
// same report again changes nothing, also after Continue or Take back. A header that never answers leaves the agent
// stopped; closing the tab or hiding the panel ends it.
// Mods tell the header what their tabs show: shared "simulator.tabs" and "atelier.tabs" {keys: {[panel tab id]: key}}, and
// "browser.tabs" {helper: id, own: [every agent tab id "browser-agent:...", in all chats]}.

/** An agent uses a device or canvas until this long after its last action there; a click later pauses nobody, unless it
 *  drives the tab. */
export const USE_MS = 300000;
const DAY_MS = 86400000, MISSING_MS = 10000;
const TRIED = /^[1-9]\d? (?:(?:click|tap|swipe|scroll|text input|page load|script|edit|step|action)s?|key press(?:es)?|app launch(?:es)?)$/;
const PAUSE_KEY = /^(?:browser:\d+|browser-agent:\S+:[^\s:]+|simulator:\S+|atelier:\S+)$/;
const NOUN = { browser: ["tab", "page"], simulator: ["device", "screen"], atelier: ["canvas", "canvas"] };
const kindOf = (id) => String(id ?? "").split(":")[0].replace(/^browser-agent$/, "browser");
const pauseOf = (o, key) => (isObj(o?.paused) && Object.hasOwn(o.paused, key) ? o.paused[key] : null);
const whoOf = (x) => Object.fromEntries(["by", "name", "provider", "quest", "quests"].filter((k) => x[k] != null).map((k) => [k, x[k]]));
const recent = (o, key, now) => Object.values(o.uses?.[key] ?? {}).filter((u) => now - u.at < USE_MS);

/** May an agent act on this key now? {ok: true} | {ok: false, reason}. The one refusal text, for every door. */
export function isPaused(o, key) {
  const p = pauseOf(o, key);
  if (!p) return { ok: true };
  const [thing, page] = NOUN[p.kind] ?? NOUN.browser;
  const why = p.why === "stuck" ? `Paused as stuck: ${p.tried ? `${p.tried}, and nothing changed` : "the last actions changed nothing"}.` : `Paused: the person stepped in on this ${thing}.`;
  return { ok: false, reason: `${why} Nothing was done. Do not retry and do not work around it: end your turn and wait until the person presses Continue (you get a message). Then read the ${page} again before you act${p.why === "stuck" ? ", and try something else" : "; it may have changed"}.` };
}

// ---- stuck: three tries in a row that change nothing ----
// A try is an action meant to change something, that ran. Each door compares what it can see when the next action comes
// (so a slow change counts) and keeps one `tries` per agent and key: {run: [[word, act], ...] since the last change, once:
// acts that may run once more after Continue, no: acts that did and changed nothing again}. act: tool and arguments, as one
// string. The Browser's copy is in agent.swift; keep them the same.
const TRIES = 3;
export const TRY_ELSE = "You did exactly this before and it changed nothing, again. Nothing was done. Try something else: another element, another way, or read again what is there. This action works again once something has changed.";
/** An action comes. same: true only when nothing changed since the last one came; not known counts as changed. cleared: when
 *  the key's last pause ended; after tries.at (the door's: when the last one came) the count starts again, as the person may
 *  have fixed something. again: do not run it, answer TRY_ELSE. */
export function tryBegin(tries, act, same, cleared = 0) {
  const { run, once, no } = same === true && tries ? tries : { run: [], once: [], no: [] };
  return { tries: { run: cleared > tries?.at ? [] : run, once, no }, again: no.includes(act) };
}
/** Would this action, if it changes nothing, pause? Then the door waits a moment for a slow change first. */
export const tryLast = (t, act) => t?.run.length === TRIES - 1 && !t.once.includes(act);
/** It ran and nothing changed yet. tried: pause as stuck, with this text. */
export function tryRan(t, act, word) {
  const { run, once, no } = t ?? { run: [], once: [], no: [] };
  if (once.includes(act)) return { tries: { run, once: once.filter((a) => a !== act), no: [...no, act] } };
  const all = [...run, [word, act]];
  if (all.length < TRIES) return { tries: { run: all, once, no } };
  const one = all.every(([w]) => w === word) ? word : "action";
  return { tries: { run: [], once: [...new Set([...once, ...no, ...all.map(([, a]) => a)])], no: [] }, tried: `${TRIES} ${one}${/(?:s|ch)$/.test(one) ? "es" : "s"}` };
}
/** The answer of the call that made it stuck: it did run. */
export const stuckText = (kind, tried) => isPaused({ paused: { x: { kind, why: "stuck", tried } } }, "x").reason.replace("Nothing was done.", "The last one ran too.");

/** A pause is reported. req: {key, why, at, by?, tried?, helper?}; ctx: {now, keys?: {[panel tab]: key}, helper?: the
 *  browser helper that runs now: another's report is dropped, and its own replaces a pause of an earlier run}. Holds the agent
 *  it names, the driver or owner of that tab, and everyone who used the device or canvas lately; nobody: no pause, and
 *  cleared says so to the helper that waits for an answer. While paused, a new report only adds who else is held. One
 *  from before the key's last pause ended is old news. */
export function pause(o, req, { now, keys = {}, helper }) {
  const same = { owners: o, events: [] };
  const key = req?.key, at = Math.min(Number.isFinite(req?.at) ? req.at : now, now);
  if (typeof key !== "string" || !PAUSE_KEY.test(key) || at <= (o.cleared?.[key] ?? -1)) return same;
  if (helper && req.helper && req.helper !== helper) return same; // not the browser that runs now; that one files again
  const on = Object.entries(o.tabs ?? {}).filter(([id, e]) => id !== "simulator" && (keys[id] ?? id) === key && e.driver !== "user").map(([, e]) => e);
  // One Simulator panel, many devices: its driver is on this one unless it lately used only another.
  const sim = kindOf(key) === "simulator" && o.tabs?.simulator?.mode === "driving-yours" ? o.tabs.simulator : null;
  const uses = (k) => recent(o, k, now).some((u) => u.by === sim.driver);
  if (sim && (uses(key) || !Object.keys(o.uses ?? {}).some((k) => k.startsWith("simulator:") && uses(k)))) on.push(sim);
  const was = pauseOf(o, key), cur = helper && req.helper && was?.helper && was.helper !== helper ? null : was; // an earlier run's tab of that id
  const held = [...(cur?.held ?? [])];
  for (const w of [...(req.by ? [req] : []), ...on.map((e) => ({ ...e, ...e.agent, by: e.driver })), ...recent(o, key, now)]) {
    if (!held.some((h) => h.by === w.by)) held.push(whoOf(w));
  }
  // An own tab's helper always names the agent: a report without one is not a helper's, and must not end its stop.
  if (!held.length) return isAgentTabId(key) ? same : { owners: { ...o, cleared: { ...keptCleared(o, now), [key]: at } }, events: [] };
  if (held.length === cur?.held.length) return same;
  const drive = on.some((e) => e.mode === "driving-yours");
  const next = cur ? { ...cur, held } : { kind: kindOf(key), why: req.why === "stuck" ? "stuck" : "person", at, held,
    ...(typeof req.tried === "string" && TRIED.test(req.tried) ? { tried: req.tried } : {}), ...(req.helper ? { helper: req.helper } : {}), ...(drive ? { drive: true } : {}) };
  return { owners: { ...o, paused: { ...o.paused, [key]: next } }, events: held.slice(cur?.held.length ?? 0).map((h) => pauseEvent("pause", key, next, h, now)) };
}
const pauseEvent = (type, key, p, h, now) => ({ type, tab: key, kind: p.kind, by: h.by, agent: h.name, quest: h.quest ?? null, why: p.why, at: now });

/** An agent acted on a device or canvas: a click there now knows whom to hold. req: {key, by, name?, ...}. */
export function used(o, req, now) {
  if (typeof req.key !== "string" || !PAUSE_KEY.test(req.key) || !req.by) return { owners: o, events: [] };
  const uses = {};
  for (const k of Object.keys(o.uses ?? {})) {
    const left = recent(o, k, now);
    if (left.length) uses[k] = Object.fromEntries(left.map((u) => [u.by, u]));
  }
  return { owners: { ...o, uses: { ...uses, [req.key]: { ...uses[req.key], [req.by]: { at: now, ...whoOf(req) } } } }, events: [] };
}

/** An agent was refused by this pause: Continue wakes it. */
export function refused(o, req) {
  const p = pauseOf(o, req.key), was = p?.held.find((h) => h.by === req.by);
  if (!p || !req.by || req.at < p.at || was?.refused) return { owners: o, events: [] };
  const held = was ? p.held.map((h) => (h === was ? { ...h, refused: true } : h)) : [...p.held, { ...whoOf(req), refused: true }];
  return { owners: { ...o, paused: { ...o.paused, [req.key]: { ...p, held } } }, events: [] };
}

const keptCleared = (o, now) => Object.fromEntries(Object.entries(o.cleared ?? {}).filter(([, at]) => now - at < DAY_MS));

/** Lets go of the held agents that pred(key, held, pause) picks; a pause that holds nobody any more is over. */
function letGo(o, now, type, pred, endedAt = () => now) {
  const paused = {}, over = {}, events = [];
  for (const [key, p] of Object.entries(o.paused ?? {})) {
    const held = p.held.filter((h) => !pred(key, h, p));
    if (held.length) paused[key] = held.length === p.held.length ? p : { ...p, held };
    else over[key] = endedAt(key, p);
    for (const h of p.held) if (!held.includes(h)) events.push(pauseEvent(type, key, p, h, now));
  }
  if (!events.length) return { owners: o, events };
  return { owners: { ...o, paused, cleared: { ...keptCleared(o, now), ...over } }, events };
}

/** The person pressed Continue. pressed: shared "panel.continue", {[key]: the at of the pause it was pressed for}, so a
 *  press never ends a later pause. wake: [{by, text}], the held agents that were refused. */
export function resume(o, pressed, now) {
  const hit = (key, p) => isObj(pressed) && Object.hasOwn(pressed, key) && pressed[key] === p.at;
  const wake = Object.entries(o.paused ?? {}).filter(([key, p]) => hit(key, p)).flatMap(([, p]) => p.held.filter((h) => h.refused).map((h) => {
    const [thing, page] = NOUN[p.kind] ?? NOUN.browser;
    return { by: h.by, text: `The person pressed Continue: you may act on the ${thing} again. Read the ${page} again first, it may have changed${p.why === "stuck" ? ", and try something else than before" : ""}.` };
  }));
  return { ...letGo(o, now, "continue", (key, _h, p) => hit(key, p)), wake };
}

/** What ended without a button. ctx: {open: Set of open panel tab ids, closed?: panel tab ids that closed since the last
 *  look, keys?, helper?: the browser helper now, agentTabs?: every agent browser tab now, gone?: ended agents' terminals}.
 *  What is not known (just after a restart) ends nothing. */
export function sweep(o, { open, closed = [], keys = {}, helper, agentTabs, gone = [] }, now) {
  let cur = o, events = [];
  for (const [id, e] of Object.entries(o.tabs ?? {})) { // an ended agent drives nothing
    if (e.mode !== "driving-yours" || !gone.includes(e.driver)) continue;
    const r = release(cur, id, e.driver, now);
    cur = r.owners; events = events.concat(r.events);
  }
  const earlier = (key, p) => isAgentTabId(key) && Boolean(helper && p.helper) && p.helper !== helper;
  const shut = (key, p) => {
    if (isAgentTabId(key)) return earlier(key, p) || Array.isArray(agentTabs) && !agentTabs.includes(key);
    if (p.kind === "browser") return !open.has(key);
    if (p.kind === "simulator") return closed.includes("simulator");
    return closed.some((id) => keys[id] === key) && ![...open].some((id) => keys[id] === key);
  };
  const r = letGo(cur, now, "unpause", (key, h, p) => gone.includes(h.by) || shut(key, p),
    (key, p) => (earlier(key, p) ? p.at : now)); // a click in the new run's tab of that id is not over
  return { owners: r.owners, events: events.concat(r.events) };
}

const CHAT = "herdr-chat.chat";
/** A live terminal known to run an agent now. `agent` in the list is any program's name ("zsh" too), so it says nothing. */
const runsAgent = (t) => t?.state === "live" && Boolean(t.program) && !t.program.shell && Boolean(t.program.agent || t.labels?.[CHAT]);
/** Where this agent runs now: its terminal, or its chat's new one after the chat's host restarted. Null when not known. */
export const agentAt = (list, by, chat) => (list ?? []).find((t) => t?.address === by && runsAgent(t)) ?? (chat ? (list ?? []).find((t) => t?.labels?.[CHAT] === chat && runsAgent(t)) : null) ?? null;

/** Drivers and held agents. */
export const agentsIn = (o) => [...new Set([...Object.values(o.tabs ?? {}).filter((e) => e.mode === "driving-yours").map((e) => e.driver), ...Object.values(o.paused ?? {}).flatMap((p) => p.held.map((h) => h.by))])];

/** Remembers which chat each of them is, and moves one whose chat runs in a new terminal there: it is the same agent. So
 *  is one the person took a tab back from: a restart does not lift the Take back. */
export function follow(o, list) {
  const chats = {}, moved = {};
  const back = Object.values(o.quests ?? {}).flatMap((q) => Object.keys(q?.taken ?? {})).map((k) => k.slice(0, k.indexOf("|")));
  for (const by of new Set([...agentsIn(o), ...back])) {
    const t = (list ?? []).find((x) => x?.address === by);
    const chat = t?.labels?.[CHAT] ?? (t?.state === "live" ? o.chats?.[by] || "" : o.chats?.[by]);
    const at = chat ? agentAt(list, by, chat)?.address ?? by : by;
    if (at !== by) moved[by] = at;
    if (chat !== undefined) chats[at] = chat;
  }
  if (!Object.keys(moved).length) return JSON.stringify(chats) === JSON.stringify(o.chats ?? {}) ? o : { ...o, chats };
  const to = (by) => (Object.hasOwn(moved, by) ? moved[by] : by);
  const each = (map, f) => Object.fromEntries(Object.entries(map ?? {}).map(([k, v]) => [k, f(v)]));
  const held = (list) => list.reduce((out, h) => {
    const was = out.find((x) => x.by === to(h.by));
    if (was && h.refused) was.refused = true;
    return was ? out : [...out, { ...h, by: to(h.by) }];
  }, []);
  const taken = (q) => ({ ...q, taken: Object.fromEntries(Object.entries(q?.taken ?? {}).map(([k, v]) => { const i = k.indexOf("|"); return [to(k.slice(0, i)) + k.slice(i), v]; })) });
  return { ...o, chats, quests: each(o.quests, taken), tabs: each(o.tabs, (e) => ({ ...e, driver: to(e.driver), owner: to(e.owner) })), paused: each(o.paused, (p) => ({ ...p, held: held(p.held) })),
    uses: each(o.uses, (u) => Object.fromEntries(Object.values(u).map((x) => [to(x.by), { ...x, by: to(x.by) }]))) };
}

/** Which of these agent terminals ended. list: terminals(). A finished one at once; one that is only missing after 10 s
 *  while others are listed (an empty list is a core that is not there yet). missing: {[terminal]: since}, for the next look.
 *  Only what is known to be gone: a terminal seen live as no chat (chats, from follow), or an agent its quest stopped
 *  (killed: terminals and chat ids). A chat's host may be restarting: it stays, and the person can always Continue. */
export function ended(bys, list, missing, now, { chats = {}, killed = new Set() } = {}) {
  const gone = [], next = {}, any = (list ?? []).some((t) => t?.state === "live");
  for (const by of new Set(bys)) {
    const t = (list ?? []).find((x) => x?.address === by);
    if (t ? t.state !== "finished" : !any) continue;
    const since = t ? -Infinity : missing[by] ?? now;
    if (now - since >= MISSING_MS && (chats[by] === "" || killed.has(by) || killed.has(chats[by]))) gone.push(by);
    else next[by] = since;
  }
  return { gone, missing: next };
}

/** Would closing this panel tab end a pause? Then a request file may not close it: that would be a Continue. */
export const closesPaused = (o, tabId, keys = {}) => Object.keys(o.paused ?? {}).some((k) => k === (keys[tabId] ?? tabId) || (tabId === "simulator" && k.startsWith("simulator:")));

// ---- ask queue: one file per request, so two agents' asks never overwrite each other ----

/** "<14-digit ms>-<rand>.json": sorts by time, never collides. */
export const askFileName = (at, rand) => `${String(at).padStart(14, "0")}-${rand}.json`;
const ASK_FILE = /^(\d{14})-[a-z0-9]+\.json$/;
/** The files to read now: well-formed, not read yet, and not from before `since` (ms). Oldest first. */
export const freshAsks = (names, seen, since) => names.filter((n) => { const m = ASK_FILE.exec(n); return m && !seen.has(n) && Number(m[1]) >= since; }).sort();

// ---- the Quest Tabs view ----

const ago = (ms) => (ms < 60000 ? "just now" : ms < 3600000 ? `${Math.floor(ms / 60000)} min` : `${Math.floor(ms / 3600000)} h`);
const MODE = { "driving-yours": "driving yours", own: "own tab", watching: "watching" };
const clock = (at) => new Date(at).toTimeString().slice(0, 5);

/** What the Quest panel's Tabs section lists for one quest: {allow, inUse: rows, earlier: rows}. `own`: ownRows() of
 *  the agent browser tabs that exist now, listed after the map's rows (a tab already in the map is not listed twice). */
export function tabRows(o, q, now, own = []) {
  const mapped = Object.entries(o.tabs ?? {}).filter(([, e]) => inQuest(e, q)).sort((a, b) => a[1].since - b[1].since).map(([id, e]) => ({
    id, kind: e.kind, label: e.label, agent: e.agent?.name ?? e.driver, provider: e.agent?.provider ?? null, mode: MODE[e.mode] ?? e.mode,
    since: ago(now - e.since), canTakeBack: e.mode === "driving-yours", canOpen: e.mode === "own",
  }));
  const inUse = mapped.concat(own.filter((r) => !mapped.some((m) => m.id === r.id)));
  const earlier = (o.earlier ?? []).filter((e) => inQuest(e, q)).slice().reverse().map((e) => ({
    id: e.tab, kind: e.kind, label: e.label, agent: e.agent?.name ?? e.by, provider: e.agent?.provider ?? null,
    note: e.why === "taken back" ? `you took it back ${clock(e.at)}` : `released ${clock(e.at)}`,
  }));
  return { allow: quest(o, q).allow !== false, inUse, earlier };
}

/** Who a terminal is in one quest's members.json (parsed): {by, name, provider, role}, or null. */
export function memberOf(m, terminal) {
  if (!m || !terminal) return null;
  if (m.coordinator?.terminal === terminal) return { by: terminal, name: m.coordinator.name ?? "coordinator", provider: m.coordinator.provider ?? null, role: "coordinator" };
  const mem = Object.values(m.members ?? {}).find((x) => x?.terminal === terminal);
  return mem ? { by: terminal, name: mem.name, provider: mem.provider ?? null, role: mem.role ?? "worker" } : null;
}

/** Who a terminal is over every quest it is in. list: [{quest, members (parsed members.json)}]. Returns {by, name,
 *  provider, role, quest, quests} or null. quests: all of them, sorted, so Off and Take back in any one apply. quest:
 *  the first where it was added as a member (not its own coordinator seat), else the first. role: a reviewer or
 *  verifier anywhere stays one (a quest of its own does not make it a coordinator). */
export function whoAmong(list, terminal) {
  const hits = (list ?? []).filter((x) => x && typeof x.quest === "string").slice().sort((a, b) => (a.quest < b.quest ? -1 : a.quest > b.quest ? 1 : 0))
    .map((x) => ({ quest: x.quest, who: memberOf(x.members, terminal) })).filter((x) => x.who);
  if (!hits.length) return null;
  const main = hits.find((x) => x.who.role !== "coordinator") ?? hits[0];
  const strict = hits.find((x) => reviewerLike(x.who.role));
  return { ...main.who, role: strict ? strict.who.role : main.who.role, quest: main.quest, quests: hits.map((x) => x.quest) };
}

/** Ops a request FILE may carry. allow and takeback are the person's: only the header's own buttons and the Quest Tabs
 *  view (shared panel.ask, in process) may send them, so an agent cannot flip the switch or fake a Take back. */
export const FILE_OWNER_OPS = new Set(["take", "release"]);
/** The pause's file ops (see "the pause"): a helper has no terminal and an agent may be in no quest. Never a continue. */
export const PAUSE_OPS = new Set(["pause", "used", "refused"]);
/** The side panel's width (width.js): any terminal may read it or put the person's back; only a terminal may set it. */
export const SIZE_OPS = new Set(["size"]);
const FILE_OPS = new Set(["open", "new", "select", "close", ...FILE_OWNER_OPS, ...PAUSE_OPS, ...SIZE_OPS]);
const sizeOk = (r) => /^[0-9a-f]{16}$/.test(r.ref ?? "") && (r.width === undefined || r.width === "back"
  || Boolean(r.terminal && typeof r.terminal === "string") && (["phone", "half"].includes(r.width) || Number.isInteger(r.width) && r.width > 0 && r.width < 100000));

/** A request FILE as the header acts on it: only known fields, `fromFile: true`, and identity from `who` (whoAmong over
 *  members.json for req.terminal), never from the file's own by/quest/role/name. take/release need a quest member; an
 *  open by a terminal in no quest keeps `by` (the terminal) only so its own tab can be named. Null when dropped. */
export function trustedAsk(req, who, questTitle) {
  if (!isObj(req) || !FILE_OPS.has(req.op) || SIZE_OPS.has(req.op) && !sizeOk(req)) return null;
  const str = (v, n = 4096) => (typeof v === "string" && v ? v.slice(0, n) : undefined);
  const base = { op: req.op, id: str(req.id, 200), at: typeof req.at === "number" ? req.at : undefined, terminal: str(req.terminal, 200), space: str(req.space, 200),
    session: str(req.session, 200), url: str(req.url), canvas: str(req.canvas), why: str(req.why, 200),
    ...(PAUSE_OPS.has(req.op) ? { key: str(req.key, 300), tried: str(req.tried, 80), helper: str(req.helper, 80) } : {}),
    ...(SIZE_OPS.has(req.op) ? { width: req.width, asked: req.asked === true || undefined, ref: req.ref } : {}), fromFile: true };
  for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];
  if (who) return { ...base, ...who, ...(typeof questTitle === "string" ? { questTitle: questTitle.slice(0, 120) } : {}) };
  if (FILE_OWNER_OPS.has(req.op) || (PAUSE_OPS.has(req.op) && req.op !== "pause" && !base.terminal)) return null;
  return base.terminal ? { ...base, by: base.terminal } : base;
}

/** One ask that is about ownership: {op: "take"|"release"|"takeback"|"allow"|"pause"|"used"|"refused", ...}. ctx:
 *  {tabOf(kind) -> the tab the person is on for that kind, labelOf(tabId), now, keys?: {[panel tab]: pause key}, helper?}. Returns {owners, events, refused?}; null for any other op. */
export function applyOp(o, req, ctx) {
  const keyOf = (id) => ctx.keys?.[id] ?? id;
  const tabId = (id) => (String(id).includes(":") ? id : ctx.tabOf(id) ?? id);
  if (req.op === "take") {
    const id = tabId(req.id);
    return take(o, { ...req, tabId: id, kind: kindOf(id), label: ctx.labelOf(id) }, ctx.now); // the kind is the tab's, never the request's
  }
  if (req.op === "release") return release(o, tabId(req.id), req.by, ctx.now);
  if (req.op === "takeback") return takeBack(o, req.id, ctx.now, keyOf(req.id));
  if (req.op === "pause") return pause(o, req, ctx);
  if (req.op === "used") return used(o, req, ctx.now);
  if (req.op === "refused") return refused(o, req);
  if (req.op === "allow") {
    // Off ends the drives that are running (the agents move to their own tabs); on lets them drive again.
    let cur = o, events = [{ type: req.allow === false ? "deny_drives" : "allow_drives", quest: req.quest, at: ctx.now }];
    if (req.allow === false) {
      for (const [id, e] of Object.entries(o.tabs ?? {})) {
        if (e.mode !== "driving-yours" || !inQuest(e, req.quest)) continue;
        const r = takeBack(cur, id, ctx.now, keyOf(id));
        cur = r.owners; events = events.concat(r.events);
      }
      const r = letGo(cur, ctx.now, "unpause", (_k, h, p) => p.drive && inQuest(h, req.quest)); // released while paused
      cur = r.owners; events = events.concat(r.events);
    }
    return { owners: setAllow(cur, req.quest, req.allow !== false), events };
  }
  return null;
}

/** An `open`/`new` with a url or canvas from a request FILE (fromFile, set by trustedAsk) acts for an agent. Only an
 *  allowed take of a quest agent navigates the person's tab (recorded: banner, row, log). Anything else (no quest, an
 *  unknown terminal, Off, Take back) opens a tab of the agent's own: the one it already has while that is open
 *  (req.tab), else a new one. `own: true` asks the caller to record the new tab as that agent's own (it has a `by`).
 *  The person's own asks (in process: no fromFile, no agent `by`) pass through. ctx: {tabOf, labelOf, now, isOpen(tabId),
 *  keys?}. A paused tab is not navigated and nothing else opens instead: req is null, the agent waits. */
export function openPlan(o, req, ctx) {
  const pass = { req, owners: o, events: [] };
  const wait = (tab) => { const p = isPaused(o, ctx.keys?.[tab] ?? tab); return p.ok ? null : { req: null, owners: refused(o, { ...req, key: ctx.keys?.[tab] ?? tab, at: ctx.now }).owners, events: [], refused: p.reason }; };
  if (!(req.fromFile || req.by) || !["open", "new"].includes(req.op) || !(req.url || req.canvas) || !["browser", "atelier"].includes(req.id)) return pass;
  let deny;
  if (req.op === "open" && req.by && questsOf(req).length) {
    const tab = ctx.tabOf(req.id);
    const t = take(o, { ...req, tabId: tab, kind: req.id, label: ctx.labelOf(tab) }, ctx.now);
    if (!t.refused && t.owners.tabs[tab]?.mode === "driving-yours") return wait(tab) ?? { req, owners: t.owners, events: t.events };
    deny = t.refused ?? "an agent's own tab";
  }
  const mine = req.by && validOwners(o) ? Object.entries(o.tabs).find(([id, e]) => e?.mode === "own" && e.owner === req.by && e.kind === req.id
    && !isAgentTabId(id) && ctx.isOpen?.(id)) : null;
  const own = mine ? wait(mine[0]) : null;
  if (own && req.op === "open") return own; // --new opens another tab instead
  const next = mine && !own ? { ...req, op: "open", tab: mine[0] } : { ...req, op: "new" };
  return { req: next, owners: o, events: [], own: Boolean(req.by) && next.op === "new", ...(deny ? { refused: deny } : {}) };
}

// ---- where an agent's browser tools act, and what the panel says above the tab ----

/** Where an agent's browser tools act: {target: "own"} | {target: "drive", tab} | {target: "refused", reason}.
 *  who: {by, role, quest} from members.json, or null. Fails closed: only a recorded take of the person's browser tab by
 *  this agent drives it; anything else (no quest, no take, a broken map) stays in its own tabs. The Rust MCP
 *  (browser/helpers/chrome/src/drive.rs) follows the same rules; panel/test/fixtures/browser-route.json pins both. */
export function browserRoute(o, who) {
  if (!who?.by || !validOwners(o)) return { target: "own" };
  // Only a tab of the person's ("browser:<n>"): not an agent tab, not the bare panel name (no browser tab was open), and
  // recorded for a quest this agent is in.
  const qs = questsOf(who);
  const hit = Object.entries(o.tabs).find(([id, e]) => id.startsWith("browser:") && e?.driver === who.by && e.kind === "browser" && e.mode === "driving-yours" && qs.includes(e.quest));
  if (!hit) return { target: "own" };
  const c = check(o, { ...who, kind: "browser", tabId: hit[0] });
  return c.ok ? { target: "drive", tab: hit[0] } : { target: "refused", reason: c.reason };
}

/** How long "Yours again" stays on the tab after Take back. */
export const BACK_MS = 5000;

/** The line the panel draws above the tab it shows (QuestTabs.dc.html states 1, 3, 4), or null.
 *  ctx: {agents: shared browser.tabs agents, names: {terminal: {name, provider}} from the quests' members, now, keys:
 *  {[panel tab]: pause key}, marks: {[key]: true} where an agent has drawn}. A pause (StepIn.dc.html) is the same line, of
 *  the same mode and so the same height, with `paused` {key, why, at}. */
export function panelLine(o, tab, { agents = [], names = {}, now, keys = {}, marks = {} } = {}) {
  if (!tab) return null;
  const e = o?.tabs?.[tab], key = keys[tab] ?? tab, p = pauseOf(o, key);
  const called = (h) => names[h.by]?.name ?? h.name ?? agents.find((x) => x.tabId === tab)?.agent ?? "An agent";
  if (p) {
    const all = p.held.map(called), stuck = p.why === "stuck", many = !stuck && all.length > 1;
    const who = !many ? all[0] : all.length === 2 ? `${all[0]} and ${all[1]}` : `${all[0]} and ${all.length - 1} others`;
    const head = `${who} ${many ? "are" : "is"} ${stuck ? "stuck" : "paused"}`, tried = p.tried ? `${p.tried}, nothing changed` : "Its last actions changed nothing";
    const waits = many ? "They wait for you." : "It waits for you.";
    const line = { tab, agent: all[0], provider: names[p.held[0].by]?.provider ?? p.held[0].provider ?? null, paused: { key, why: p.why, at: p.at } };
    if (e?.mode === "driving-yours" || p.drive) return { mode: "drive", ...line, text: head, sub: stuck ? tried : `You stepped in. ${waits}` };
    return { mode: "own", ...line, text: stuck ? `${head}: ${tried[0].toLowerCase()}${tried.slice(1)}.` : `${head}. ${waits}` };
  }
  const drawn = marks[key] ? { marks: true } : {};
  if (e?.mode === "driving-yours") {
    const name = e.agent?.name ?? e.driver;
    const sub = [`Quest: ${e.questTitle || e.quest || "none"}`, e.why].filter(Boolean).join(" · ");
    return { mode: "drive", tab, agent: name, provider: e.agent?.provider ?? null, text: `${name} is driving this tab`, sub, ...drawn };
  }
  if (isAgentTabId(tab) || e?.mode === "own") {
    const a = agents.find((x) => x.tabId === tab);
    if (!a && e?.mode !== "own") return null;
    const who = names[a?.terminal] ?? null;
    const name = who?.name ?? e?.agent?.name ?? a?.agent ?? "An agent";
    return { mode: "own", tab, agent: name, provider: who?.provider ?? e?.agent?.provider ?? null, text: `${name}'s own tab. Your tabs are untouched.`, ...drawn };
  }
  const back = (o?.earlier ?? []).filter((x) => x.tab === tab).at(-1);
  if (back?.why === "taken back" && now - back.at < BACK_MS) {
    const name = back.agent?.name ?? back.by;
    return { mode: "back", tab, agent: name, provider: back.agent?.provider ?? null, text: "Yours again.", sub: `${name} carries on in its own tab.`, until: back.at + BACK_MS };
  }
  // An agent works on the device or canvas without driving the tab: said before a pause, so that one moves nothing.
  const at = recent(o ?? {}, key, now)[0];
  if (at) return { mode: "own", tab, agent: called(at), provider: names[at.by]?.provider ?? at.provider ?? null, text: `${called(at)} is using this ${NOUN[kindOf(key)][0]}.`, ...drawn };
  return null;
}

/** Quest Tabs rows for the agent browser tabs that exist now (shared browser.tabs agents) whose terminal is a member
 *  of the quest (`names`: {terminal: {name, provider}}). They open, there is nothing to take back. */
export function ownRows(agents, names) {
  return (agents ?? []).filter((a) => names?.[a.terminal]).map((a) => ({
    id: a.tabId, kind: "browser", label: a.label || "Agent tab", agent: names[a.terminal].name, provider: names[a.terminal].provider ?? null,
    mode: MODE.own, since: null, canTakeBack: false, canOpen: true,
  }));
}

/** {terminal: {name, provider}} over parsed members.json files (one per quest), for the own-tab line and rows. */
export function memberNames(list) {
  const out = {};
  for (const m of list ?? []) {
    if (!m || typeof m !== "object") continue;
    for (const x of [m.coordinator, ...Object.values(m.members ?? {})]) {
      if (x?.terminal && typeof x.terminal === "string") out[x.terminal] = { name: x.name ?? x.terminal, provider: x.provider ?? null };
    }
  }
  return out;
}
