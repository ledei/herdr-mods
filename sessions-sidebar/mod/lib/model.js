// Pure data model for sessions-sidebar. Zero Node or GPUI dependencies so it runs
// identically inside Herdr's GPUI runtime and under `node --test`.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CHAT_PROVIDERS = new Set(["agy", "claude", "codex", "pi"]);

export function buildCliArgv(cmd, positionals = [], flags = []) {
  return ["--json", ...flags, cmd, "--", ...positionals];
}

export const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };

export function urgency(status) {
  return URGENCY[status] ?? 0;
}

export function cleanAgentTitle(raw) {
  return String(raw ?? "")
    .replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "")
    .trim();
}

export function normalizeProvider(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "agent";
  if (s === "agy" || s === "antigravity" || s.includes("antigravity")) return "agy";
  if (s === "claude" || s === "claude-code" || s === "claude code" || s.includes("claude")) return "claude";
  if (s === "codex" || s.includes("codex")) return "codex";
  if (s === "pi" || s === "omp") return "pi";
  return s;
}

export function providerDisplayName(provider) {
  switch (normalizeProvider(provider)) {
    case "agy":
      return "Antigravity";
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "pi":
      return "Pi";
    default:
      return "Agent";
  }
}

export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function normalizePath(p) {
  if (typeof p !== "string") return "";
  const trimmed = p.trim();
  if (!trimmed) return "";
  if (trimmed === "/") return "/";
  return trimmed.replace(/[/\\]+$/, "");
}

export function shortFolderLabel(cwd, defaultFolder) {
  const normCwd = normalizePath(cwd);
  if (!normCwd) return "";
  const normDef = normalizePath(defaultFolder);
  if (normDef && normCwd === normDef) return "";
  // Also omit bare home directory (parent of ~/Documents) so "/Users/<name>" never renders as the username.
  if (normDef && /[/\\]Documents$/i.test(normDef)) {
    const homeDir = normalizePath(normDef.replace(/[/\\]Documents$/i, ""));
    if (homeDir && normCwd === homeDir) return "";
  }
  const parts = normCwd.split(/[/\\]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

export function tildePath(p, homeDir) {
  const norm = normalizePath(p);
  if (!norm) return "";
  const home = normalizePath(homeDir);
  if (home && (norm === home || norm.startsWith(`${home}/`))) {
    return norm === home ? "~" : `~${norm.slice(home.length)}`;
  }
  return norm;
}

export function truncateTitle(text, max = 36) {
  const s = String(text ?? "").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function bucketDateLabel(timestampMs, nowMs = Date.now()) {
  if (!Number.isFinite(timestampMs)) return "Earlier";
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  if (timestampMs >= startOfToday) return "Today";

  const startOfYesterday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1).getTime();
  if (timestampMs >= startOfYesterday) return "Yesterday";

  const d = new Date(timestampMs);
  const label = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === nowDate.getFullYear() ? label : `${label}, ${d.getFullYear()}`;
}

export function buildHelperTrees({
  agents = [],
  terminals = [],
  helperChoices = {},
  defaultFolded = false,
} = {}) {
  const listed = new Map();
  for (const a of agents) {
    if (a?.address) listed.set(a.address, a.status);
  }

  const families = new Map();
  for (const k of terminals) {
    if (!k?.parent || k.state !== "live") continue;
    if (!families.has(k.parent)) families.set(k.parent, []);
    families.get(k.parent).push(k);
  }

  const walk = (parent, lead = [], visited = new Set()) => {
    if (visited.has(parent)) return [];
    visited.add(parent);
    const members = families.get(parent) ?? [];
    return members.flatMap((k, i) => {
      const last = i === members.length - 1;
      const rawStatus = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status ?? "idle");
      return [
        { terminal: k, status: rawStatus, lines: [...lead, last ? "└" : "├"] },
        ...walk(k.address, [...lead, last ? "" : "│"], visited),
      ];
    });
  };

  const byParent = new Map();
  const nested = new Set();

  for (const a of agents) {
    if (!a?.address) continue;
    const helpers = walk(a.address);
    for (const h of helpers) {
      if (h.terminal?.address) nested.add(h.terminal.address);
    }
    const effectiveStatus = [
      a.status,
      ...helpers.map((h) => (h.status === "done" ? "idle" : h.status)),
    ].reduce((top, next) => (urgency(next) > urgency(top) ? next : top), a.status ?? "idle");

    const forced = helpers.some((h) => h.status === "blocked");
    const choice = Object.hasOwn(helperChoices, a.address) ? Boolean(helperChoices[a.address]) : Boolean(defaultFolded);
    const folded = choice && !forced;

    byParent.set(a.address, { helpers, effectiveStatus, forced, folded });
  }

  return { byParent, nested, listed };
}

function resolveAgentLabels(list, panes, spaces) {
  const leads = new Map();
  for (const pane of panes) {
    if (!pane?.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) {
      leads.set(pane.tab, pane);
    }
  }
  const tabs = new Map(
    (spaces ?? [])
      .flatMap((s) => s?.tabs ?? [])
      .map((tab) => [tab.id, tab]),
  );
  const counts = new Map();
  for (const a of list) {
    counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  }

  const labels = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = (counts.get(a.tab) ?? 0) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = cleanAgentTitle(lead?.title || a.title);
    const looksPath = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = Boolean(
      live &&
        live !== (lead?.terminal ?? lead?.address) &&
        live !== program &&
        !looksPath &&
        !live.includes("@") &&
        live.toLowerCase() !== lead?.program?.key,
    );
    const rawLabel = tab
      ? (tab.name === program || !tab.named || many) && telling
        ? live
        : tab.name
      : live || a.program?.name || "";
    const label = /^\d+$/.test(rawLabel) ? (telling ? live : a.program?.name || a.space_name || rawLabel) : rawLabel;
    labels.set(a.address, label || a.space_name || "Session");
  }
  return labels;
}

export function normalizeLiveSessions({
  agents = [],
  terminals = [],
  panes = [],
  spaces = [],
  chatPanes = {},
  changedAt = {},
  defaultFolder = "",
  helperChoices = {},
  defaultFolded = false,
  nowMs = Date.now(),
} = {}) {
  const termByAddr = new Map();
  for (const t of terminals) {
    if (t?.address) termByAddr.set(t.address, t);
  }
  const paneById = new Map();
  const paneByTerm = new Map();
  for (const p of panes) {
    if (p?.pane) paneById.set(p.pane, p);
    if (p?.terminal) paneByTerm.set(p.terminal, p);
  }
  const spaceById = new Map();
  for (const s of spaces) {
    if (s?.id) spaceById.set(s.id, s);
  }

  const chatByTerminal = new Map();
  const chatByPane = new Map();
  if (chatPanes && typeof chatPanes === "object") {
    for (const entry of Object.values(chatPanes)) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.terminal) chatByTerminal.set(entry.terminal, entry);
      if (entry.pane) chatByPane.set(entry.pane, entry);
    }
  }

  const trees = buildHelperTrees({ agents, terminals, helperChoices, defaultFolded });
  const topAgents = agents.filter((a) => a && (a.pinned || !trees.nested.has(a.address)));
  const labels = resolveAgentLabels(topAgents, panes, spaces);

  const liveSessions = topAgents.map((a) => {
    const term = termByAddr.get(a.address) ?? null;
    const pane = paneById.get(a.pane) ?? paneByTerm.get(a.address) ?? null;
    const sp = spaceById.get(a.space) ?? null;
    const chatInfo = chatByTerminal.get(a.address) ?? chatByPane.get(a.pane) ?? null;
    const tree = trees.byParent.get(a.address) ?? {
      helpers: [],
      effectiveStatus: a.status ?? "idle",
      forced: false,
      folded: false,
    };

    const provider = normalizeProvider(
      term?.labels?.["herdr-chat.provider"] ||
        chatInfo?.provider ||
        a.app ||
        a.program?.key ||
        a.program?.name,
    );
    const chatId = term?.labels?.["herdr-chat.chat"] || chatInfo?.chat || null;
    const rawLabelSession = term?.labels?.["herdr-chat.session"] || null;
    const labelIsPath =
      typeof rawLabelSession === "string" &&
      (rawLabelSession.includes("/") || rawLabelSession.includes("\\") || /\.(jsonl|db)$/i.test(rawLabelSession));
    const sessionStem = labelIsPath
      ? (rawLabelSession.split(/[/\\]/).filter(Boolean).pop() || "").replace(/\.(jsonl|db)$/i, "") || null
      : null;
    const sessionId = labelIsPath
      ? (chatInfo?.sessionId || sessionStem)
      : (rawLabelSession || chatInfo?.sessionId || null);
    const resumeTarget = chatInfo?.sessionFile || (labelIsPath ? rawLabelSession : null);
    const cwd = pane?.cwd || sp?.folder || null;
    const rawSpaceName = (a.space_name || sp?.name || "").trim();
    const quietSpace = !rawSpaceName || rawSpaceName === "~" || rawSpaceName.toLowerCase() === "documents";
    const folderName = shortFolderLabel(cwd, defaultFolder) || (quietSpace ? "" : rawSpaceName);
    const title = labels.get(a.address) || cleanAgentTitle(a.title) || a.tab_name || a.space_name || "Session";
    const tab = sp?.tabs?.find((t) => t.id === a.tab);
    // herdr-chat names the tab itself, after the chat's title (cut with "…") or the agent: only another name is the person's.
    const titleChosen = Boolean(
      tab?.named &&
        title === tab.name &&
        !title.endsWith("…") &&
        ![cleanAgentTitle(a.title), a.program?.name, a.program?.key, provider].includes(title),
    );
    const changed = changedAt[a.address]?.at ?? a.since ?? nowMs;
    const key = sessionId ? `${provider}:${sessionId}` : `live:${a.address}`;

    return {
      key,
      liveKey: `live:${a.address}`,
      address: a.address,
      pane: a.pane,
      tab: a.tab,
      space: a.space,
      spaceName: a.space_name || sp?.name || "",
      provider,
      program: a.program ?? null,
      chatId,
      sessionId,
      resumeTarget,
      title,
      titleChosen,
      cwd,
      folderName,
      cwdExists: true,
      status: a.status ?? "idle",
      effectiveStatus: tree.effectiveStatus,
      helpers: tree.helpers,
      forced: tree.forced,
      folded: tree.folded,
      pinned: Boolean(a.pinned),
      herdrPinned: Boolean(a.pinned),
      focused: Boolean(a.focused),
      changedAt: changed,
      modifiedAt: changed,
      seq: a.seq ?? 0,
      isLive: true,
    };
  });

  liveSessions.sort(
    (a, b) =>
      urgency(b.effectiveStatus) - urgency(a.effectiveStatus) ||
      (b.changedAt ?? 0) - (a.changedAt ?? 0) ||
      (b.seq ?? 0) - (a.seq ?? 0),
  );

  return {
    liveSessions,
    orderedAddresses: liveSessions.map((s) => s.address),
    listed: trees.listed,
  };
}

function buildFolderLookup(folders = []) {
  const map = new Map();
  for (const folder of folders) {
    if (!folder?.id || !Array.isArray(folder.sessionIds)) continue;
    for (const sid of folder.sessionIds) {
      if (typeof sid === "string" && sid && !map.has(sid)) {
        map.set(sid, folder.id);
      }
    }
  }
  return map;
}

export function mergeLiveAndClosed({ liveSessions = [], diskSessions = [], state = {} } = {}) {
  const pins = new Set(Array.isArray(state?.pins) ? state.pins : []);
  const hidden = new Set(Array.isArray(state?.hidden) ? state.hidden : []);
  const titles = state?.titles && typeof state.titles === "object" ? state.titles : {};
  const folderByKey = buildFolderLookup(state?.folders);

  const mergedLive = liveSessions.map((live) => ({ ...live, isLive: true }));
  const byKey = new Map();
  const bySessionId = new Map();
  const byResumeTarget = new Map();
  const byChatId = new Map();
  const byTerminal = new Map();
  const helperTerminals = new Set();
  const helperSessionIds = new Set();
  const helperResumeTargets = new Set();
  const helperChatIds = new Set();

  for (let i = 0; i < mergedLive.length; i++) {
    const live = mergedLive[i];
    if (live.key) byKey.set(live.key, i);
    if (live.liveKey) byKey.set(live.liveKey, i);
    if (typeof live.address === "string" && live.address.trim()) {
      byTerminal.set(live.address.trim(), i);
    }

    const sids = [live.sessionId, live.providerSessionId].filter((v) => typeof v === "string" && v.trim());
    for (const sid of sids) {
      const clean = sid.trim();
      if (live.provider) bySessionId.set(`${live.provider}:${clean}`, i);
      if (!bySessionId.has(clean)) bySessionId.set(clean, i);
    }

    const targets = [live.resumeTarget, live.sessionFile, live.transcriptPath]
      .map(normalizePath)
      .filter(Boolean);
    for (const t of targets) {
      if (!byResumeTarget.has(t)) byResumeTarget.set(t, i);
    }

    const chats = [live.chatId, live.chat].filter((v) => typeof v === "string" && v.trim());
    for (const c of chats) {
      const clean = c.trim();
      if (!byChatId.has(clean)) byChatId.set(clean, i);
    }

    for (const helper of live.helpers ?? []) {
      const kt = helper?.terminal;
      if (!kt || typeof kt !== "object") continue;
      if (typeof kt.address === "string" && kt.address.trim()) helperTerminals.add(kt.address.trim());
      const hcChat = kt.labels?.["herdr-chat.chat"];
      if (typeof hcChat === "string" && hcChat.trim()) helperChatIds.add(hcChat.trim());
      const hcSess = kt.labels?.["herdr-chat.session"];
      if (typeof hcSess === "string" && hcSess.trim()) {
        const clean = hcSess.trim();
        if (clean.includes("/") || clean.includes("\\")) {
          const norm = normalizePath(clean);
          if (norm) helperResumeTargets.add(norm);
        } else {
          helperSessionIds.add(clean);
        }
      }
    }
  }

  const closed = [];
  for (const disk of diskSessions) {
    if (!disk || typeof disk !== "object") continue;
    let matchIdx;

    if (disk.key && byKey.has(disk.key)) {
      matchIdx = byKey.get(disk.key);
    } else if (disk.provider && disk.sessionId && bySessionId.has(`${disk.provider}:${disk.sessionId}`)) {
      matchIdx = bySessionId.get(`${disk.provider}:${disk.sessionId}`);
    } else if (disk.sessionId && bySessionId.has(disk.sessionId)) {
      const idx = bySessionId.get(disk.sessionId);
      const liveProv = mergedLive[idx].provider;
      if (!liveProv || !disk.provider || normalizeProvider(liveProv) === normalizeProvider(disk.provider)) {
        matchIdx = idx;
      }
    }

    if (matchIdx === undefined && disk.resumeTarget) {
      const norm = normalizePath(disk.resumeTarget);
      if (norm && byResumeTarget.has(norm)) matchIdx = byResumeTarget.get(norm);
    }

    if (matchIdx === undefined) {
      if (disk.chatId && byChatId.has(disk.chatId)) matchIdx = byChatId.get(disk.chatId);
      else if (disk.terminal && byTerminal.has(disk.terminal)) matchIdx = byTerminal.get(disk.terminal);
      else if (disk.sessionId && byChatId.has(disk.sessionId)) matchIdx = byChatId.get(disk.sessionId);
      else if (disk.key && byChatId.has(disk.key)) matchIdx = byChatId.get(disk.key);
    }

    // Disk session belongs to an active helper sub-agent already rendered under its parent's tree.
    if (matchIdx === undefined) {
      const diskNormTarget = disk.resumeTarget ? normalizePath(disk.resumeTarget) : "";
      if (
        (disk.terminal && helperTerminals.has(disk.terminal)) ||
        (disk.chatId && helperChatIds.has(disk.chatId)) ||
        (disk.sessionId && helperSessionIds.has(disk.sessionId)) ||
        (diskNormTarget && helperResumeTargets.has(diskNormTarget))
      ) {
        continue;
      }
    }

    if (matchIdx !== undefined) {
      const live = mergedLive[matchIdx];
      const nextKey = disk.key || live.key;
      mergedLive[matchIdx] = {
        ...disk,
        ...live,
        key: nextKey,
        matchedDiskKey: disk.key || null,
        provider: normalizeProvider(live.provider || disk.provider),
        sessionId: live.sessionId || disk.sessionId,
        title: (disk.named && !live.titleChosen && disk.title) || live.title || disk.title || "",
        cwd: live.cwd || disk.cwd || null,
        folderName: live.folderName ?? disk.folderName ?? "",
        cwdExists: live.cwdExists ?? disk.cwdExists ?? true,
        resumeTarget: live.resumeTarget || disk.resumeTarget || null,
        branchCount: live.branchCount ?? disk.branchCount,
        isSubsession: Boolean(live.isSubsession || disk.isSubsession),
        isLive: true,
      };
    } else {
      if (hidden.has(disk.key)) continue;
      const customTitle = Object.hasOwn(titles, disk.key) ? titles[disk.key] : "";
      const folderId = folderByKey.get(disk.key) ?? null;
      closed.push({
        ...disk,
        provider: normalizeProvider(disk.provider),
        title: customTitle || disk.title || "(untitled)",
        pinned: pins.has(disk.key) || Boolean(folderId),
        folderId,
        isLive: false,
      });
    }
  }

  for (let i = 0; i < mergedLive.length; i++) {
    const s = mergedLive[i];
    const customTitle =
      (Object.hasOwn(titles, s.key) ? titles[s.key] : "") ||
      (s.liveKey && Object.hasOwn(titles, s.liveKey) ? titles[s.liveKey] : "");
    const folderId = folderByKey.get(s.key) ?? (s.liveKey ? folderByKey.get(s.liveKey) : null) ?? null;
    const herdrPinned = Boolean(s.herdrPinned ?? s.pinned);
    const isPinned = Boolean(herdrPinned || pins.has(s.key) || (s.liveKey && pins.has(s.liveKey)) || folderId);
    mergedLive[i] = {
      ...s,
      title: customTitle || s.title || "Session",
      pinned: isPinned,
      herdrPinned,
      folderId,
    };
  }

  closed.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0));

  return { live: mergedLive, closed };
}

/** The live rows' names by terminal address, for the chat's @ menu. Null when `current` already says the same: a shared write redraws every mod. */
export function namesToShare(live, current) {
  const names = Object.fromEntries(live.filter((s) => s.address).map((s) => [s.address, s.title]));
  const old = current && typeof current === "object" ? current : {};
  const keys = Object.keys(names);
  const same = keys.length === Object.keys(old).length && keys.every((k) => old[k] === names[k]);
  return same ? null : names;
}

export function matchesSearch(session, query) {
  const trimmed = String(query ?? "").trim().toLowerCase();
  if (!trimmed) return true;
  const terms = trimmed.split(/\s+/).filter(Boolean);
  if (!terms.length) return true;

  const helperNames = Array.isArray(session.helpers)
    ? session.helpers.map((h) => h?.terminal?.name || h?.terminal?.template || h?.terminal?.address || "").join(" ")
    : "";

  const haystack = [
    session.title,
    session.folderName,
    session.cwd,
    session.provider,
    providerDisplayName(session.provider),
    session.spaceName,
    session.key,
    session.sessionId,
    helperNames,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return terms.every((term) => haystack.includes(term));
}

export function buildSidebarSections({
  liveSessions = [],
  closedSessions = [],
  state = {},
  filter = null,
  showSubsessions = null,
  query = "",
  nowMs = Date.now(),
} = {}) {
  const activeFilter = filter || state?.defaultFilter || "active";
  const includeSubsessions =
    typeof showSubsessions === "boolean" ? showSubsessions : Boolean(state?.showSubsessions);
  const q = String(query ?? "").trim();
  const hasQuery = q.length > 0;

  const hiddenClosedSubCount = closedSessions.filter((s) => s.isSubsession && !s.pinned).length;
  const hiddenLiveSubCount = liveSessions.filter(
    (s) => s.isSubsession && !s.pinned && s.effectiveStatus !== "blocked",
  ).length;
  const hiddenSubsessionCount = hiddenClosedSubCount + hiddenLiveSubCount;
  const eligibleLive = includeSubsessions
    ? liveSessions
    : liveSessions.filter((s) => !s.isSubsession || s.pinned || s.effectiveStatus === "blocked");
  const eligibleClosed = includeSubsessions
    ? closedSessions
    : closedSessions.filter((s) => !s.isSubsession || s.pinned);

  const allSessions = [...eligibleLive, ...eligibleClosed];

  const visible = allSessions.filter((item) => {
    if (hasQuery) {
      return matchesSearch(item, q);
    }
    if (activeFilter === "active") {
      return item.isLive || item.pinned;
    }
    if (activeFilter === "closed") {
      return !item.isLive;
    }
    return true;
  });

  const needsYou = [];
  const working = [];
  const remaining = [];

  for (const item of visible) {
    if (item.isLive && item.effectiveStatus === "blocked") {
      needsYou.push(item);
    } else if (item.isLive && item.effectiveStatus === "working") {
      working.push(item);
    } else {
      remaining.push(item);
    }
  }

  const folders = Array.isArray(state?.folders) ? state.folders : [];
  const folderBuckets = new Map(folders.map((f) => [f.id, []]));
  const pinnedLoose = [];
  const unpinned = [];

  for (const item of remaining) {
    if (item.folderId && folderBuckets.has(item.folderId)) {
      folderBuckets.get(item.folderId).push(item);
    } else if (item.pinned) {
      pinnedLoose.push(item);
    } else {
      unpinned.push(item);
    }
  }

  const pinnedFolders = folders
    .map((folder) => ({
      folder,
      sessions: folderBuckets.get(folder.id) ?? [],
    }))
    .filter((entry) => entry.sessions.length > 0 || (!hasQuery && activeFilter !== "closed"));

  // History groups: Today (live idle/done first, then closed today), Yesterday, MMM D...
  const historyMap = new Map();
  const historyOrder = [];
  const ensureBucket = (label) => {
    if (!historyMap.has(label)) {
      historyMap.set(label, []);
      historyOrder.push(label);
    }
    return historyMap.get(label);
  };

  const liveIdle = unpinned.filter((s) => s.isLive);
  const closedUnpinned = unpinned.filter((s) => !s.isLive);

  for (const s of liveIdle) {
    ensureBucket("Today").push(s);
  }
  for (const s of closedUnpinned) {
    const label = bucketDateLabel(s.modifiedAt, nowMs);
    ensureBucket(label).push(s);
  }

  const historyGroups = historyOrder.map((label) => ({
    label,
    sessions: historyMap.get(label),
  }));

  const closedRevealCount = eligibleClosed.filter((s) => !s.pinned).length;
  const showClosedReveal = activeFilter === "active" && !hasQuery && closedRevealCount > 0;
  const hasPinned = pinnedFolders.length > 0 || pinnedLoose.length > 0;

  return {
    filter: activeFilter,
    showSubsessions: includeSubsessions,
    hiddenSubsessionCount,
    query: q,
    needsYou,
    working,
    pinnedFolders,
    pinnedLoose,
    hasPinned,
    historyGroups,
    liveCount: eligibleLive.length,
    closedCount: eligibleClosed.length,
    closedRevealCount,
    showClosedReveal,
    isEmpty: visible.length === 0,
  };
}

function defaultChatId() {
  const bytes = Array.from({ length: 8 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `c-${bytes}`;
}

export function buildTerminalResumeArgv(session) {
  const provider = normalizeProvider(session?.provider);
  const target = session?.sessionId || session?.resumeTarget || "";
  if (!target) return [];
  switch (provider) {
    case "claude":
      return ["claude", "--resume", target];
    case "codex":
      return ["codex", "resume", target];
    case "agy":
      return ["agy", "--conversation", target];
    case "pi":
      return ["pi", "--session", session?.resumeTarget || target];
    default:
      return [];
  }
}

export function buildResumeAction(
  session,
  {
    hasChatMod = true,
    defaultFolder = "",
    activeSpaceId = null,
    forceDefaultFolder = false,
    chatIdGenerator = defaultChatId,
  } = {},
) {
  if (!forceDefaultFolder && session?.cwd && session.cwdExists === false) {
    return {
      kind: "missing-folder",
      sessionKey: session.key,
      title: session.title || "Session",
      missingCwd: session.cwd,
      fallbackCwd: defaultFolder,
    };
  }

  const cwd = forceDefaultFolder ? defaultFolder : session?.cwd || defaultFolder;
  const provider = normalizeProvider(session?.provider);
  const tabName = truncateTitle(session?.title, 36) || providerDisplayName(provider);

  if (hasChatMod && CHAT_PROVIDERS.has(provider)) {
    const chat = chatIdGenerator();
    return {
      kind: "chat",
      command: "tab.new",
      args: {
        ...(activeSpaceId ? { space: activeSpaceId } : {}),
        name: tabName,
        mod: "chat",
        props: {
          chat,
          provider,
          ...(cwd ? { cwd } : {}),
          ...(session?.resumeTarget ? { session: session.resumeTarget } : {}),
        },
      },
    };
  }

  const argv = buildTerminalResumeArgv(session);
  return {
    kind: "terminal",
    command: "tab.new",
    args: {
      ...(activeSpaceId ? { space: activeSpaceId } : {}),
      name: tabName,
      ...(cwd ? { folder: cwd } : {}),
      ...(argv.length ? { argv } : {}),
    },
  };
}

export function buildNewSessionAction({
  hasChatMod = true,
  defaultFolder = "",
  defaultProvider = "agy",
  activeSpaceId = null,
  chatIdGenerator = defaultChatId,
} = {}) {
  const provider = normalizeProvider(defaultProvider);
  if (hasChatMod && CHAT_PROVIDERS.has(provider)) {
    const chat = chatIdGenerator();
    return {
      kind: "chat",
      command: "tab.new",
      args: {
        ...(activeSpaceId ? { space: activeSpaceId } : {}),
        name: providerDisplayName(provider),
        mod: "chat",
        props: {
          chat,
          provider,
          ...(defaultFolder ? { cwd: defaultFolder } : {}),
        },
      },
    };
  }

  return {
    kind: "terminal",
    command: "tab.new",
    args: {
      ...(activeSpaceId ? { space: activeSpaceId } : {}),
      ...(defaultFolder ? { folder: defaultFolder } : {}),
    },
  };
}
