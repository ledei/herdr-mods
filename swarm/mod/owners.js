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
//            earlier: [{tab, kind, label, quest, agent, at, why: "taken back"|"released"}] }   (newest last, 20 kept)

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
/** The person presses Take back: the drive ends at once and that agent may not drive that tab again this quest. */
export const takeBack = (o, tabId, now) => end(o, tabId, "taken back", now, { type: "take_back", taken: o.tabs?.[tabId]?.mode === "driving-yours" });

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
const FILE_OPS = new Set(["open", "new", "select", "close", ...FILE_OWNER_OPS]);

/** A request FILE as the header acts on it: only known fields, `fromFile: true`, and identity from `who` (whoAmong over
 *  members.json for req.terminal), never from the file's own by/quest/role/name. take/release need a quest member; an
 *  open by a terminal in no quest keeps `by` (the terminal) only so its own tab can be named. Null when dropped. */
export function trustedAsk(req, who, questTitle) {
  if (!isObj(req) || !FILE_OPS.has(req.op)) return null;
  const str = (v, n = 4096) => (typeof v === "string" && v ? v.slice(0, n) : undefined);
  const base = { op: req.op, id: str(req.id, 200), at: typeof req.at === "number" ? req.at : undefined, terminal: str(req.terminal, 200), space: str(req.space, 200),
    session: str(req.session, 200), url: str(req.url), canvas: str(req.canvas), why: str(req.why, 200), fromFile: true };
  for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];
  if (who) return { ...base, ...who, ...(typeof questTitle === "string" ? { questTitle: questTitle.slice(0, 120) } : {}) };
  if (FILE_OWNER_OPS.has(req.op)) return null;
  return base.terminal ? { ...base, by: base.terminal } : base;
}

/** One ask that is about ownership: {op: "take"|"release"|"takeback"|"allow", ...}. ctx: {tabOf(kind) -> the tab the
 *  person is on for that kind, labelOf(tabId), now}. Returns {owners, events, refused?}; null for any other op. */
export function applyOp(o, req, ctx) {
  const kindOf = (id) => String(id ?? "").split(":")[0].replace(/^browser-agent$/, "browser");
  const tabId = (id) => (String(id).includes(":") ? id : ctx.tabOf(id) ?? id);
  if (req.op === "take") {
    const id = tabId(req.id);
    return take(o, { ...req, tabId: id, kind: kindOf(id), label: ctx.labelOf(id) }, ctx.now); // the kind is the tab's, never the request's
  }
  if (req.op === "release") return release(o, tabId(req.id), req.by, ctx.now);
  if (req.op === "takeback") return takeBack(o, req.id, ctx.now);
  if (req.op === "allow") {
    // Off ends the drives that are running (the agents move to their own tabs); on lets them drive again.
    let cur = o, events = [{ type: req.allow === false ? "deny_drives" : "allow_drives", quest: req.quest, at: ctx.now }];
    if (req.allow === false) {
      for (const [id, e] of Object.entries(o.tabs ?? {})) {
        if (e.mode !== "driving-yours" || !inQuest(e, req.quest)) continue;
        const r = takeBack(cur, id, ctx.now);
        cur = r.owners; events = events.concat(r.events);
      }
    }
    return { owners: setAllow(cur, req.quest, req.allow !== false), events };
  }
  return null;
}

/** An `open`/`new` with a url or canvas from a request FILE (fromFile, set by trustedAsk) acts for an agent. Only an
 *  allowed take of a quest agent navigates the person's tab (recorded: banner, row, log). Anything else (no quest, an
 *  unknown terminal, Off, Take back) opens a tab of the agent's own: the one it already has while that is open
 *  (req.tab), else a new one. `own: true` asks the caller to record the new tab as that agent's own (it has a `by`).
 *  The person's own asks (in process: no fromFile, no agent `by`) pass through. ctx: {tabOf, labelOf, now, isOpen(tabId)}. */
export function openPlan(o, req, ctx) {
  const pass = { req, owners: o, events: [] };
  if (!(req.fromFile || req.by) || !["open", "new"].includes(req.op) || !(req.url || req.canvas) || !["browser", "atelier"].includes(req.id)) return pass;
  let refused;
  if (req.op === "open" && req.by && questsOf(req).length) {
    const tab = ctx.tabOf(req.id);
    const t = take(o, { ...req, tabId: tab, kind: req.id, label: ctx.labelOf(tab) }, ctx.now);
    if (!t.refused && t.owners.tabs[tab]?.mode === "driving-yours") return { req, owners: t.owners, events: t.events };
    refused = t.refused ?? "an agent's own tab";
  }
  const mine = req.by && validOwners(o) ? Object.entries(o.tabs).find(([id, e]) => e?.mode === "own" && e.owner === req.by && e.kind === req.id
    && !isAgentTabId(id) && ctx.isOpen?.(id)) : null;
  const next = mine ? { ...req, op: "open", tab: mine[0] } : { ...req, op: "new" };
  return { req: next, owners: o, events: [], own: Boolean(req.by) && !mine, ...(refused ? { refused } : {}) };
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
 *  ctx: {agents: shared browser.tabs agents, names: {terminal: {name, provider}} from the quests' members, now}. */
export function panelLine(o, tab, { agents = [], names = {}, now } = {}) {
  if (!tab) return null;
  const e = o?.tabs?.[tab];
  if (e?.mode === "driving-yours") {
    const name = e.agent?.name ?? e.driver;
    const sub = [`Quest: ${e.questTitle || e.quest || "none"}`, e.why].filter(Boolean).join(" · ");
    return { mode: "drive", tab, agent: name, provider: e.agent?.provider ?? null, text: `${name} is driving this tab`, sub };
  }
  if (isAgentTabId(tab) || e?.mode === "own") {
    const a = agents.find((x) => x.tabId === tab);
    if (!a && e?.mode !== "own") return null;
    const who = names[a?.terminal] ?? null;
    const name = who?.name ?? e?.agent?.name ?? a?.agent ?? "An agent";
    return { mode: "own", tab, agent: name, provider: who?.provider ?? e?.agent?.provider ?? null, text: `${name}'s own tab. Your tabs are untouched.` };
  }
  const back = (o?.earlier ?? []).filter((x) => x.tab === tab).at(-1);
  if (back?.why === "taken back" && now - back.at < BACK_MS) {
    const name = back.agent?.name ?? back.by;
    return { mode: "back", tab, agent: name, provider: back.agent?.provider ?? null, text: "Yours again.", sub: `${name} carries on in its own tab.`, until: back.at + BACK_MS };
  }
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
