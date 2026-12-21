// Who drives which side-panel tab (panel.owners), and the rules that decide it. Pure: no host, no fs, no imports, so
// panel-header (the one writer), the Quest panel's Tabs view and the MCP gates (panel/lib/guard.mjs) all use the same
// rules. install.sh copies this file into each panel mod, like state.js. The map is for clarity and consent, not
// security: any process of the same user can claim a terminal id.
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
};
const EARLIER_MAX = 20;
const reviewerLike = (role) => role === "reviewer" || role === "verifier";

export const emptyOwners = () => ({ tabs: {}, quests: {}, earlier: [] });
const quest = (o, q) => o.quests?.[q] ?? { allow: true, taken: {} };
const withQuest = (o, q, patch) => ({ ...o, quests: { ...o.quests, [q]: { ...quest(o, q), ...patch } } });
const later = (o, entry) => ({ ...o, earlier: [...(o.earlier ?? []), entry].slice(-EARLIER_MAX) });

export function setAllow(o, q, allow) {
  const cur = quest(o, q);
  // Allowing again forgets the Take backs of this quest: the agent may drive those tabs once more.
  return withQuest(o, q, { allow: Boolean(allow), taken: allow ? {} : cur.taken });
}

/** May this agent act now? req: {by, role, quest, kind, tabId?, own?}. No agent (by) is never blocked. */
export function check(o, req) {
  if (!req?.by) return { ok: true };
  if (req.kind === "atelier" && reviewerLike(req.role)) return { ok: false, reason: DENY.designs };
  if (req.own) return { ok: true };
  const q = quest(o, req.quest);
  if (q.allow === false) return { ok: false, reason: DENY.off };
  const hit = Object.entries(q.taken ?? {}).some(([k, v]) => {
    const [by, tab] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
    return by === req.by && (req.tabId ? tab === req.tabId : v.kind === req.kind);
  });
  return hit ? { ok: false, reason: DENY.takenBack } : { ok: true };
}

/** An agent drives the person's tab (or opens its own, own: true). req: {by, name, provider, role, quest, tabId, kind, label, own?}. */
export function take(o, req, now) {
  if (!req?.by) return { owners: o, refused: DENY.nobody, events: [] };
  if (String(req.tabId ?? "").startsWith("browser-agent:")) req = { ...req, own: true }; // an agent tab is never the person's
  const c = check(o, req);
  if (!c.ok) return { owners: o, refused: c.reason, events: [] };
  const cur = o.tabs?.[req.tabId];
  if (cur && cur.driver !== req.by && cur.driver !== "user") {
    return { owners: o, refused: `${cur.agent?.name ?? cur.driver} is driving this tab. Ask it to release it, or work in your own tab.`, events: [] };
  }
  const entry = {
    kind: req.kind, label: req.label ?? req.kind, owner: req.own ? req.by : "user", driver: req.by,
    mode: req.own ? "own" : "driving-yours", quest: req.quest ?? null,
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
  const done = later({ ...o, tabs }, { tab: tabId, kind: e.kind, label: e.label, quest: e.quest, agent: e.agent, by: e.driver, at: now, why });
  return { owners: extra.taken ? withQuest(done, e.quest, { taken: { ...quest(done, e.quest).taken, [`${e.driver}|${tabId}`]: { kind: e.kind, at: now } } }) : done,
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
  const mapped = Object.entries(o.tabs ?? {}).filter(([, e]) => e.quest === q).sort((a, b) => a[1].since - b[1].since).map(([id, e]) => ({
    id, kind: e.kind, label: e.label, agent: e.agent?.name ?? e.driver, provider: e.agent?.provider ?? null, mode: MODE[e.mode] ?? e.mode,
    since: ago(now - e.since), canTakeBack: e.mode === "driving-yours", canOpen: e.mode === "own",
  }));
  const inUse = mapped.concat(own.filter((r) => !mapped.some((m) => m.id === r.id)));
  const earlier = (o.earlier ?? []).filter((e) => e.quest === q).slice().reverse().map((e) => ({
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

/** Ops a request FILE may carry. allow and takeback are the person's: only the header's own buttons and the Quest Tabs
 *  view (shared panel.ask, in process) may send them, so an agent cannot flip the switch or fake a Take back. */
export const FILE_OWNER_OPS = new Set(["take", "release"]);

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
        if (e.quest !== req.quest || e.mode !== "driving-yours") continue;
        const r = takeBack(cur, id, ctx.now);
        cur = r.owners; events = events.concat(r.events);
      }
    }
    return { owners: setAllow(cur, req.quest, req.allow !== false), events };
  }
  return null;
}

/** An agent's `open browser --url` or `open atelier --canvas` acts on the person's tab, so it is a take: recorded (banner,
 *  row, log) when allowed; when not allowed it becomes `new`, the agent's own tab. Anything else passes through. */
export function openPlan(o, req, ctx) {
  if (req.op !== "open" || !req.by || !req.quest || !(req.url || req.canvas) || !["browser", "atelier"].includes(req.id)) return { req, owners: o, events: [] };
  const tab = ctx.tabOf(req.id);
  const t = take(o, { ...req, tabId: tab, kind: req.id, label: ctx.labelOf(tab) }, ctx.now);
  return t.refused ? { req: { ...req, op: "new" }, owners: o, events: [], refused: t.refused } : { req, owners: t.owners, events: t.events };
}

// ---- where an agent's browser tools act, and what the panel says above the tab ----

/** Where an agent's browser tools act: {target: "own"} | {target: "drive", tab} | {target: "refused", reason}.
 *  who: {by, role, quest} from members.json, or null. Fails closed: only a recorded take of the person's browser tab by
 *  this agent drives it; anything else (no quest, no take, a broken map) stays in its own tabs. The Rust MCP
 *  (browser/helpers/chrome/src/drive.rs) follows the same rules; panel/test/fixtures/browser-route.json pins both. */
export function browserRoute(o, who) {
  if (!who?.by || !o || typeof o !== "object") return { target: "own" };
  // Only a tab of the person's ("browser:<n>"): not an agent tab, not the bare panel name (no browser tab was open).
  const hit = Object.entries(o.tabs ?? {}).find(([id, e]) => id.startsWith("browser:") && e?.driver === who.by && e.kind === "browser" && e.mode === "driving-yours");
  if (!hit) return { target: "own" };
  const c = check(o, { ...who, kind: "browser", tabId: hit[0] });
  return c.ok ? { target: "drive", tab: hit[0] } : { target: "refused", reason: c.reason };
}

/** How long "Yours again" stays on the tab after Take back. */
export const BACK_MS = 5000;
const isAgentTabId = (id) => typeof id === "string" && id.startsWith("browser-agent:");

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
  if (isAgentTabId(tab)) {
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
