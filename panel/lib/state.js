// The side panel's state, for any layout with a `panel` node and a `panel-body` stack: which panels a space has open as
// tabs in the header (shared per space), whether the panel is shown and which tab is active per session (Herdr tab), and
// the layout commands that open, close or toggle one. The layout is the truth for what shows; the layout's own tab bar
// (main's sheet-tabs, tabs) restores the shown panel per space once its id is in shared "workspace.panels". install.sh
// copies this file into each panel mod (a mod can't import another's files). No imports: tested in node.

export const PANELS = [
  { id: "files", label: "Files", icon: "mods/files/file.svg" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg" },
  { id: "browser", label: "Browser", icon: "mods/browser/globe.svg", mod: "browser", multi: true },
  { id: "atelier", label: "Atelier", icon: "mods/atelier/atelier.svg", mod: "atelier", multi: true },
  { id: "simulator", label: "Simulator", icon: "mods/ios-sim/phone.svg", mod: "ios-sim" },
  { id: "prs", label: "PRs", icon: "mods/prs/icons/pull-request.svg", mod: "prs" },
  { id: "swarm", label: "Quest", icon: "mods/swarm/swarm.svg", mod: "swarm" },
];

export const MAX_BROWSER_TABS = 9;
export const SHOW = ["layout.show", { id: "panel" }], HIDE = ["layout.hide", { id: "panel" }];
export const select = (child) => ["layout.select", { stack: "panel-body", child }];
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));

export const isMulti = (panelId) => Boolean(PANELS.find((p) => p.id === panelId)?.multi);
export const isAgentTab = (tabId) => typeof tabId === "string" && tabId.startsWith("browser-agent:");

/** Parses "browser-agent:<group>:<webId>" (splitting at the last colon since group contains ":"). */
export function parseAgentTab(tabId) {
  if (!isAgentTab(tabId)) return null;
  const rest = tabId.slice("browser-agent:".length);
  const i = rest.lastIndexOf(":");
  if (i <= 0 || i === rest.length - 1) return null;
  return { group: rest.slice(0, i), webId: rest.slice(i + 1) };
}

/** The underlying panel-body child id ("browser", "atelier", "files", "changes", "simulator", "prs") for a tab id. */
export function panelOf(tabId) {
  if (!tabId) return null;
  if (isAgentTab(tabId)) return "browser";
  const i = tabId.indexOf(":");
  return i === -1 ? tabId : tabId.slice(0, i);
}

/** What a look at the layout sees: {shown (the panel), active (panel-body's child), ids (the PANELS it holds)}. */
export function seen(tree) {
  const panel = find(tree, "panel"), body = find(tree, "panel-body");
  const kids = new Set((body?.children ?? []).map((c) => c.id));
  return { shown: Boolean(panel && !panel.hidden), active: body?.active ?? body?.children?.[0]?.id, ids: PANELS.filter((p) => kids.has(p.id)).map((p) => p.id), ok: Boolean(panel && body) };
}

/** A key's command: `panel` shows or hides the panel; a panel id shows it, or hides the panel when it already shows.
 *  Null when this layout has no such panel. */
export function toggle(tree, id) {
  const s = seen(tree);
  if (!s.ok) return null;
  if (id === "panel") return [s.shown ? HIDE : SHOW];
  if (!s.ids.includes(id)) return null;
  return s.shown && s.active === id ? [HIDE] : [select(id), SHOW];
}

// A hide this soon after a space switch is the tab bar restoring that space's panel, not the person closing it.
const SWITCH_MS = 1000;
const entry = (mem, space) => mem.tabs?.[space] ?? { open: [], active: null, last: {}, sessions: {} };

/** True if any session other than (space, session) currently has the panel open. */
function anyOtherSessionShown(mem, space, session) {
  if (!session) return false;
  for (const [sp, e] of Object.entries(mem.tabs ?? {})) {
    for (const [sid, st] of Object.entries(e?.sessions ?? {})) {
      if (sp === space && sid === session) continue;
      if (st?.shown) return true;
    }
  }
  return false;
}

/** Drops closed Herdr tab ids from a space's session map while keeping live tabs and keepSession. */
function pruneSessions(sessions, liveSessions, keepSession) {
  const src = sessions ?? {};
  if (!Array.isArray(liveSessions) || liveSessions.length === 0) return src;
  const live = new Set(liveSessions);
  let dropped = false;
  for (const sid of Object.keys(src)) {
    if (sid !== keepSession && !live.has(sid)) { dropped = true; break; }
  }
  if (!dropped) return src;
  const next = {};
  for (const [sid, st] of Object.entries(src)) {
    if (sid === keepSession || live.has(sid)) next[sid] = st;
  }
  return next;
}

/** Picks a valid open tab for a session returning to an open panel, falling back if its saved tab was closed. */
function resolveSessionTab(e, savedActive, ids) {
  if (savedActive && ((isAgentTab(savedActive) && ids.includes("browser")) || (e.open.includes(savedActive) && ids.includes(panelOf(savedActive))))) {
    return savedActive;
  }
  return (e.active && e.open.includes(e.active) && ids.includes(panelOf(e.active)) ? e.active : null)
    ?? [...e.open].reverse().find((x) => ids.includes(panelOf(x)))
    ?? null;
}

function withSession(e, session, st) {
  if (!session) return e.sessions ?? {};
  return { ...(e.sessions ?? {}), [session]: st };
}

function clearSessionsShown(sessions, session) {
  const next = {};
  for (const [sid, st] of Object.entries(sessions ?? {})) {
    next[sid] = { ...st, shown: false, active: null };
  }
  if (session) next[session] = { shown: false, active: null };
  return next;
}

/** Upgrades legacy bare "browser" / "atelier" tab entries to "<kind>:<n>" instance ids. */
export function migrateMem(raw) {
  const mem = raw ?? {};
  const tabsIn = mem.tabs ?? {};
  let seq = Number.isInteger(mem.seq) ? mem.seq : 0;
  let needs = !Number.isInteger(mem.seq) || !Array.isArray(mem.closed);
  for (const e of Object.values(tabsIn)) {
    const sessActives = Object.values(e?.sessions ?? {}).map((s) => s?.active);
    for (const id of [...(e?.open ?? []), e?.active, ...sessActives]) {
      if (typeof id !== "string") continue;
      if (isMulti(id)) needs = true;
      const m = /^(?:browser|atelier):(\d+)$/.exec(id);
      if (m) seq = Math.max(seq, Number(m[1]));
    }
  }
  if (!needs) return mem;
  const tabs = {};
  for (const [space, e] of Object.entries(tabsIn)) {
    const mapped = new Map();
    const last = { ...(e?.last ?? {}) };
    const open = [];
    for (const id of e?.open ?? []) {
      if (typeof id !== "string") continue;
      const next = isMulti(id) ? `${id}:${++seq}` : id;
      if (isMulti(id)) {
        mapped.set(id, next);
        last[id] = next;
      }
      if (!open.includes(next)) open.push(next);
    }
    let active = e?.active ?? null;
    if (typeof active === "string" && isMulti(active)) {
      active = mapped.get(active) ?? `${active}:${++seq}`;
      if (!open.includes(active)) open.push(active);
      last[panelOf(active)] = active;
    }
    let sessions;
    if (e?.sessions && typeof e.sessions === "object") {
      sessions = {};
      for (const [sid, st] of Object.entries(e.sessions)) {
        let sActive = st?.active ?? null;
        if (typeof sActive === "string" && isMulti(sActive)) {
          sActive = mapped.get(sActive) ?? `${sActive}:${++seq}`;
          if (!open.includes(sActive)) open.push(sActive);
          last[panelOf(sActive)] = sActive;
        }
        sessions[sid] = { shown: Boolean(st?.shown), active: sActive };
      }
    }
    tabs[space] = { open, active, last, ...(sessions ? { sessions } : {}) };
  }
  return { ...mem, seq, tabs, closed: Array.isArray(mem.closed) ? mem.closed : [] };
}

function alloc(mem, kind) {
  const seq = (mem.seq ?? 0) + 1;
  return { id: `${kind}:${seq}`, seq };
}

/** One look, each tick. mem: {space, session, at (the last switch, ms), shown, seq, tabs: {[space]: {open, active, last,
 *  sessions: {[session]: {shown, active}}}}}; look: {space, session?, liveSessions?, now} plus seen(). Returns
 *  {mem, closed, cmds, switched}: closed when the person hid the panel and no other session has it open (then
 *  "panel.closed" ends the hidden panel mods' processes). Switching sessions restores that session's shown/active state. */
export function record(rawMem, { space, session = null, liveSessions = null, shown, active, ids, now }) {
  const mem = migrateMem(rawMem);
  if (!space) return { mem, closed: false, cmds: [], switched: false };
  const spaceSwitched = Boolean(mem.space && space !== mem.space);
  const sessionSwitched = Boolean(session && mem.session && session !== mem.session);
  const switched = spaceSwitched || sessionSwitched;
  const at = (space !== mem.space || (session && session !== mem.session)) ? now : mem.at;

  if (switched && session) {
    const was = entry(mem, space);
    const sessions = pruneSessions(was.sessions, liveSessions, session);
    const saved = sessions[session];
    if (saved?.shown) {
      const wantTab = resolveSessionTab(was, saved.active, ids);
      if (wantTab) {
        const wantKind = panelOf(wantTab);
        const cmds = !shown ? [select(wantKind), SHOW] : active !== wantKind ? [select(wantKind)] : [];
        const expect = cmds.length ? { shown: true, active: wantKind, at: now } : null;
        const last = isMulti(wantKind) && !isAgentTab(wantTab) ? { ...(was.last ?? {}), [wantKind]: wantTab } : (was.last ?? {});
        const nextEntry = { ...was, active: wantTab, last, sessions: { ...sessions, [session]: { shown: true, active: wantTab } } };
        return {
          mem: { ...mem, space, session, at: now, shown: true, expect, tabs: { ...mem.tabs, [space]: nextEntry } },
          closed: false,
          cmds,
          switched: true,
        };
      }
      const cmds = shown ? [HIDE] : [];
      const expect = cmds.length ? { shown: false, active: null, at: now } : null;
      const nextEntry = { ...was, sessions: { ...sessions, [session]: { shown: false, active: null } } };
      return {
        mem: { ...mem, space, session, at: now, shown: false, expect, tabs: { ...mem.tabs, [space]: nextEntry } },
        closed: false,
        cmds,
        switched: true,
      };
    }
    const cmds = shown ? [HIDE] : [];
    const expect = cmds.length ? { shown: false, active: null, at: now } : null;
    const nextEntry = { ...was, sessions: { ...sessions, [session]: { shown: false, active: saved?.active ?? null } } };
    return {
      mem: { ...mem, space, session, at: now, shown: false, expect, tabs: { ...mem.tabs, [space]: nextEntry } },
      closed: false,
      cmds,
      switched: true,
    };
  }

  if (mem.expect && now - (mem.expect.at ?? 0) < SWITCH_MS && (shown !== mem.expect.shown || (mem.expect.shown && active !== mem.expect.active))) {
    return { mem: { ...mem, space, ...(session ? { session } : {}), at }, closed: false, cmds: [], switched: false };
  }

  const was = entry(mem, space);
  const sessions = pruneSessions(was.sessions, liveSessions, session);
  const prevSession = session ? sessions[session] : null;
  const on = shown && ids.includes(active) ? active : null;
  let open = was.open, nextActive = was.active, last = was.last ?? {}, seq = mem.seq ?? 0;
  if (on) {
    if (prevSession?.active && panelOf(prevSession.active) === on && (was.open.includes(prevSession.active) || isAgentTab(prevSession.active))) {
      nextActive = prevSession.active;
      if (isMulti(on) && !isAgentTab(prevSession.active) && last[on] !== prevSession.active) {
        last = { ...last, [on]: prevSession.active };
      }
    } else if (was.active && panelOf(was.active) === on && (was.open.includes(was.active) || isAgentTab(was.active))) {
      nextActive = was.active;
    } else if (isMulti(on)) {
      const existing = (was.last?.[on] && was.open.includes(was.last[on]) ? was.last[on] : null) ?? was.open.find((x) => panelOf(x) === on);
      if (existing) {
        nextActive = existing;
        last = { ...last, [on]: existing };
      } else {
        const a = alloc({ seq }, on);
        seq = a.seq;
        open = [...was.open, a.id];
        nextActive = a.id;
        last = { ...last, [on]: a.id };
      }
    } else {
      open = was.open.includes(on) ? was.open : [...was.open, on];
      nextActive = on;
    }
  }

  let nextSessions = sessions;
  let sessionsChanged = sessions !== was.sessions;
  if (session) {
    const nextState = shown ? { shown: true, active: nextActive } : { shown: false, active: prevSession?.active ?? null };
    if (sessionsChanged || !prevSession || prevSession.shown !== nextState.shown || prevSession.active !== nextState.active) {
      nextSessions = { ...sessions, [session]: nextState };
      sessionsChanged = true;
    }
  }

  const entryChanged = open !== was.open || nextActive !== was.active || last !== was.last || sessionsChanged;
  const nextEntry = mem.tabs?.[space] && !entryChanged
    ? was
    : { open, active: nextActive, last, ...(session || was.sessions ? { sessions: nextSessions } : {}) };
  const nextTabs = nextEntry === was && mem.tabs?.[space] ? mem.tabs : { ...mem.tabs, [space]: nextEntry };
  const closed = Boolean(mem.shown && !shown && !switched && now - at >= SWITCH_MS && !anyOtherSessionShown({ tabs: nextTabs }, space, session));
  const same = !mem.expect && mem.tabs?.[space] && !entryChanged && seq === mem.seq;
  if (same && space === mem.space && (!session || session === mem.session) && at === mem.at && shown === mem.shown) {
    return { mem, closed, cmds: [], switched: false };
  }
  return {
    mem: {
      ...mem,
      seq,
      space,
      ...(session ? { session } : {}),
      at,
      shown,
      expect: null,
      tabs: nextTabs,
    },
    closed,
    cmds: [],
    switched: false,
  };
}

/** Resolves an external/agent panel request's target {space, session} from terminal id or explicit space/session.
 *  Guard: if a terminal or space/session was specified and cannot be matched, returns {invalid: true} instead of
 *  falling back to whichever tab happens to have focus. */
export function resolveTarget(req, spacesList = [], panesList = []) {
  if (!req || typeof req !== "object") return { invalid: true };
  if (typeof req.terminal === "string" && req.terminal) {
    const pane = (panesList ?? []).find((p) => p?.terminal === req.terminal);
    if (!pane?.tab) return { invalid: true };
    const sp = (spacesList ?? []).find((s) => (s?.tabs ?? []).some((t) => t?.id === pane.tab));
    if (!sp?.id) return { invalid: true };
    return { targetSpace: sp.id, targetSession: pane.tab, invalid: false };
  }
  if (req.space || req.session) {
    const sp = (spacesList ?? []).find((s) => s?.id === req.space || (!req.space && (s?.tabs ?? []).some((t) => t?.id === req.session)));
    if (!sp?.id) return { invalid: true };
    if (req.session && !(sp.tabs ?? []).some((t) => t?.id === req.session)) return { invalid: true };
    return { targetSpace: sp.id, targetSession: req.session ?? null, invalid: false };
  }
  return { targetSpace: null, targetSession: null, invalid: false };
}

/** A request from the header, the + menu, Browser shortcuts, a panel mod ("panel.ask"), or herdr-panel CLI:
 *  {op: "open" | "new" | "select" | "close", id, url?, canvas?, targetSpace?, targetSession?, at?}.
 *  When targetSpace/targetSession points to a non-focused session, updates that session's saved state without
 *  emitting live window cmds so the currently focused agent tab is never hijacked. */
function askRaw(rawMem, req, { space, session = null, shown, active, ids, now = Date.now() }) {
  const mem = migrateMem(rawMem);
  const targetSpace = req?.targetSpace ?? space;
  const targetSession = req?.targetSession ?? (req?.targetSpace && req.targetSpace !== space ? null : session);
  if (!targetSpace || !req?.op) return { mem, cmds: [] };
  const isFocused = targetSpace === space && (!targetSession || !session || targetSession === session);
  const e = entry(mem, targetSpace);

  if (req.op === "new") {
    const kind = req.id;
    if (!ids.includes(kind) || !isMulti(kind)) return { mem, cmds: [] };
    if (kind === "browser" && e.open.filter((x) => panelOf(x) === "browser").length >= MAX_BROWSER_TABS) {
      return { mem, cmds: [], error: `At most ${MAX_BROWSER_TABS} browser tabs` };
    }
    const a = alloc(mem, kind);
    const open = [...e.open, a.id];
    const last = { ...(e.last ?? {}), [kind]: a.id };
    const openUrl = kind === "browser" && req.url ? { tab: a.id, url: req.url, at: req.at ?? now } : mem.openUrl;
    const openCanvas = kind === "atelier" && req.canvas ? { tab: a.id, path: req.canvas, at: req.at ?? now } : mem.openCanvas;
    const sessions = withSession(e, targetSession, { shown: true, active: a.id });
    return {
      mem: {
        ...mem,
        seq: a.seq,
        ...(openUrl ? { openUrl } : {}),
        ...(openCanvas ? { openCanvas } : {}),
        ...(isFocused ? { expect: { shown: true, active: kind, at: now } } : {}),
        tabs: { ...mem.tabs, [targetSpace]: { open, active: isFocused ? a.id : e.active, last, ...(targetSession || e.sessions ? { sessions } : {}) } },
      },
      cmds: isFocused ? [select(kind), SHOW] : [],
    };
  }

  if (req.op === "open") {
    const kind = req.id;
    if (!ids.includes(kind)) return { mem, cmds: [] };
    // An open aimed at one tab (req.tab, the agent's own) that is not open here is a new tab, never another one's page.
    if (req.tab !== undefined && !(typeof req.tab === "string" && panelOf(req.tab) === kind && e.open.includes(req.tab))) {
      return askRaw(rawMem, { ...req, op: "new", tab: undefined }, { space, session, shown, active, ids, now });
    }
    if (isMulti(kind)) {
      // req.tab: the agent's own tab of this kind (set by the header from the owners map, owners.js openPlan).
      const existing = (typeof req.tab === "string" && panelOf(req.tab) === kind && e.open.includes(req.tab) ? req.tab : null)
        ?? (targetSession && e.sessions?.[targetSession]?.active && panelOf(e.sessions[targetSession].active) === kind && e.open.includes(e.sessions[targetSession].active) ? e.sessions[targetSession].active : null)
        ?? (e.last?.[kind] && e.open.includes(e.last[kind]) ? e.last[kind] : null)
        ?? e.open.find((x) => panelOf(x) === kind);
      let seq = mem.seq, open = e.open, id = existing;
      if (!id) {
        const a = alloc(mem, kind);
        seq = a.seq;
        id = a.id;
        open = [...e.open, id];
      }
      const last = { ...(e.last ?? {}), [kind]: id };
      const openUrl = kind === "browser" && req.url ? { tab: id, url: req.url, at: req.at ?? now } : mem.openUrl;
      const openCanvas = kind === "atelier" && req.canvas ? { tab: id, path: req.canvas, at: req.at ?? now } : mem.openCanvas;
      const sessions = withSession(e, targetSession, { shown: true, active: id });
      return {
        mem: {
          ...mem,
          seq,
          ...(openUrl ? { openUrl } : {}),
          ...(openCanvas ? { openCanvas } : {}),
          ...(isFocused ? { expect: { shown: true, active: kind, at: now } } : {}),
          tabs: { ...mem.tabs, [targetSpace]: { open, active: isFocused ? id : e.active, last, ...(targetSession || e.sessions ? { sessions } : {}) } },
        },
        cmds: isFocused ? [select(kind), SHOW] : [],
      };
    }
    const open = e.open.includes(kind) ? e.open : [...e.open, kind];
    const sessions = withSession(e, targetSession, { shown: true, active: kind });
    return {
      mem: {
        ...mem,
        ...(isFocused ? { expect: { shown: true, active: kind, at: now } } : {}),
        tabs: { ...mem.tabs, [targetSpace]: { open, active: isFocused ? kind : e.active, last: e.last ?? {}, ...(targetSession || e.sessions ? { sessions } : {}) } },
      },
      cmds: isFocused ? [select(kind), SHOW] : [],
    };
  }

  if (req.op === "select") {
    const tabId = req.id, kind = panelOf(tabId);
    if (!kind || !ids.includes(kind)) return { mem, cmds: [] };
    if (isAgentTab(tabId)) {
      if (!parseAgentTab(tabId)) return { mem, cmds: [] };
      const sessions = withSession(e, session, { shown: true, active: tabId });
      return {
        mem: { ...mem, expect: { shown: true, active: kind, at: now }, tabs: { ...mem.tabs, [space]: { ...e, active: tabId, ...(session || e.sessions ? { sessions } : {}) } } },
        cmds: [select(kind), SHOW],
      };
    }
    if (!e.open.includes(tabId) && isMulti(kind)) return { mem, cmds: [] };
    const open = e.open.includes(tabId) ? e.open : [...e.open, tabId];
    const last = isMulti(kind) ? { ...(e.last ?? {}), [kind]: tabId } : (e.last ?? {});
    const sessions = withSession(e, session, { shown: true, active: tabId });
    return {
      mem: { ...mem, expect: { shown: true, active: kind, at: now }, tabs: { ...mem.tabs, [space]: { open, active: tabId, last, ...(session || e.sessions ? { sessions } : {}) } } },
      cmds: [select(kind), SHOW],
    };
  }

  if (req.op !== "close") return { mem, cmds: [] };

  const tabId = req.id, kind = panelOf(tabId);
  if (!kind || !ids.includes(kind)) return { mem, cmds: [] };
  const closeAt = req.at ?? now;
  const sessionActive = (session && e.sessions?.[session]?.active) || e.active;

  if (isAgentTab(tabId)) {
    const parsed = parseAgentTab(tabId);
    if (!parsed) return { mem, cmds: [] };
    const closed = [...(mem.closed ?? []), { kind: "browser", id: tabId, webId: parsed.webId, at: closeAt }].slice(-20);
    if (sessionActive !== tabId && e.active !== tabId) return { mem: { ...mem, closed }, cmds: [] };
    const rest = e.open.filter((x) => ids.includes(panelOf(x)));
    const next = (e.last?.browser && rest.includes(e.last.browser) ? e.last.browser : null) ?? rest[rest.length - 1] ?? null;
    if (!next) {
      const sessions = withSession(e, session, { shown: false, active: null });
      return {
        mem: { ...mem, closed, expect: { shown: false, active: null, at: now }, tabs: { ...mem.tabs, [space]: { ...e, active: null, ...(session || e.sessions ? { sessions } : {}) } } },
        cmds: [HIDE],
      };
    }
    const nextKind = panelOf(next);
    const sessions = withSession(e, session, { shown: true, active: next });
    return {
      mem: { ...mem, closed, expect: { shown: true, active: nextKind, at: now }, tabs: { ...mem.tabs, [space]: { ...e, active: next, ...(session || e.sessions ? { sessions } : {}) } } },
      cmds: [select(nextKind)],
    };
  }

  const i = e.open.indexOf(tabId);
  if (i < 0) return { mem, cmds: [] };
  const open = e.open.filter((x) => x !== tabId);
  const last = { ...(e.last ?? {}) };
  if (isMulti(kind) && last[kind] === tabId) {
    const sameKind = open.filter((x) => panelOf(x) === kind);
    last[kind] = sameKind[sameKind.length - 1] ?? null;
  }
  const closed = isMulti(kind) ? [...(mem.closed ?? []), { kind, id: tabId, webId: tabId, at: closeAt }].slice(-20) : (mem.closed ?? []);
  const wasShowing = Boolean(shown && (sessionActive === tabId || e.active === tabId || (!e.active && active === kind)));
  if (!wasShowing) {
    const sessions = open.length === 0 ? clearSessionsShown(e.sessions, null) : e.sessions;
    return { mem: { ...mem, closed, tabs: { ...mem.tabs, [space]: { open, active: e.active, last, ...(sessions ? { sessions } : {}) } } }, cmds: [] };
  }
  const rest = open.filter((x) => ids.includes(panelOf(x)));
  const next = rest[Math.min(Math.max(i, 0), rest.length - 1)] ?? null;
  if (!next) {
    const sessions = clearSessionsShown(e.sessions, session);
    return {
      mem: { ...mem, closed, expect: { shown: false, active: null, at: now }, tabs: { ...mem.tabs, [space]: { open, active: null, last, ...(session || e.sessions ? { sessions } : {}) } } },
      cmds: [HIDE],
    };
  }
  const nextKind = panelOf(next);
  if (isMulti(nextKind)) last[nextKind] = next;
  const sessions = withSession(e, session, { shown: true, active: next });
  return {
    mem: { ...mem, closed, expect: { shown: true, active: nextKind, at: now }, tabs: { ...mem.tabs, [space]: { open, active: next, last, ...(session || e.sessions ? { sessions } : {}) } } },
    cmds: [select(nextKind)],
  };
}

/** ask() with the focus guard: an agent's ask (`by` set, or read from a request file: `fromFile`) never opens or
 *  switches the panel while the person types (look.typing). The window commands come back as `held` instead of `cmds`, to apply when typing stops; the saved tab
 *  state still updates, so the panel is ready when they look. The person's own asks are never held. */
export function ask(rawMem, req, look) {
  const r = askRaw(rawMem, req, look);
  if (!look?.typing || !(req?.fromFile || req?.by) || !r.cmds?.length) return r;
  const { expect: _unused, ...mem } = r.mem;
  return { ...r, mem, cmds: [], held: r.cmds };
}

/** The tab of this kind the person is on in a session (the one an agent drives), else the last or first open one. */
export function tabFor(rawMem, kind, space, session = null) {
  const e = entry(migrateMem(rawMem), space);
  const cur = (session && e.sessions?.[session]?.active) || e.active;
  if (cur && panelOf(cur) === kind) return cur;
  return (e.last?.[kind] && e.open.includes(e.last[kind]) ? e.last[kind] : null) ?? e.open.find((x) => panelOf(x) === kind) ?? kind;
}

/** This chat's own agent tab while `agents` is still the last chat's list (it follows a switch a moment later): true when
 *  the tab is open at all. Without this the person's tab was picked for a moment, and its page flashed. */
export const lateAgentTab = (e, session, own = []) => {
  const a = session ? e?.sessions?.[session]?.active : null;
  return isAgentTab(a) && own.includes(a);
};

/** Computes the shared "panel.active" payload for the active space (and session, if given), read by browser & atelier mods. */
export function activePayload(rawMem, space, agents = [], session = null, own = []) {
  const mem = migrateMem(rawMem);
  const e = entry(mem, space);
  const curActive = (session && e.sessions?.[session]?.active) || e.active;
  let browser = null;
  if (isAgentTab(curActive) && (agents.some((a) => a.tabId === curActive) || lateAgentTab(e, session, own))) {
    const parsed = parseAgentTab(curActive);
    if (parsed) browser = { tab: curActive, group: parsed.group, webId: parsed.webId, openUrl: mem.openUrl ?? null };
  }
  if (!browser) {
    const bTab = (panelOf(curActive) === "browser" && e.open.includes(curActive) ? curActive : null)
      ?? (e.last?.browser && e.open.includes(e.last.browser) ? e.last.browser : null)
      ?? e.open.find((x) => panelOf(x) === "browser")
      ?? null;
    if (bTab) browser = { tab: bTab, group: "user", webId: bTab, openUrl: mem.openUrl ?? null };
  }
  const aTab = (panelOf(curActive) === "atelier" && e.open.includes(curActive) ? curActive : null)
    ?? (e.last?.atelier && e.open.includes(e.last.atelier) ? e.last.atelier : null)
    ?? e.open.find((x) => panelOf(x) === "atelier")
    ?? null;
  const atelier = aTab ? { tab: aTab, ...(mem.openCanvas?.tab === aTab ? { openCanvas: mem.openCanvas } : {}) } : null;
  return { browser, atelier, closed: mem.closed ?? [] };
}

/** "workspace.panels" with this layout's mod panels added (the tab bar restores only the ids listed), or null when
 *  nothing is missing. Unset means the welcome's default, Files and Changes: never start from []. */
export function offer(current, ids) {
  const base = Array.isArray(current) ? current : ["files", "changes"];
  const add = ids.filter((id) => PANELS.some((p) => p.id === id && p.mod) && !base.includes(id));
  return add.length ? [...base, ...add] : null;
}

/** A keys.json chord as the Mac menu writes it: "cmd-shift-b" is "⇧⌘B". */
export function hint(chord) {
  if (!chord) return "";
  const parts = chord.split("-"), key = parts.pop() || "-";
  const mods = [["ctrl", "⌃"], ["alt", "⌥"], ["shift", "⇧"], ["cmd", "⌘"]].filter(([m]) => parts.includes(m)).map(([, s]) => s);
  return mods.join("") + key.toUpperCase();
}
