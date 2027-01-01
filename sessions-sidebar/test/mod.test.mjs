import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  bucketDateLabel,
  buildCliArgv,
  buildHelperTrees,
  buildNewSessionAction,
  buildResumeAction,
  buildSidebarSections,
  cleanAgentTitle,
  formatAge,
  matchesSearch,
  mergeLiveAndClosed,
  namesToShare,
  normalizeLiveSessions,
  shortFolderLabel,
} from "../mod/lib/model.js";

describe("bucketDateLabel", () => {
  it("buckets timestamps accurately across local midnight boundaries", () => {
    const now = new Date(2026, 11, 17, 14, 30, 0).getTime(); // Dec 17, 2026 14:30 local
    const startOfToday = new Date(2026, 11, 17, 0, 0, 0, 0).getTime();
    const justBeforeMidnight = startOfToday - 1; // Dec 16, 2026 23:59:59.999
    const startOfYesterday = new Date(2026, 11, 16, 0, 0, 0, 0).getTime();
    const dec15Late = startOfYesterday - 1; // Dec 15, 2026 23:59:59.999
    const prevYear = new Date(2025, 10, 4, 12, 0, 0).getTime(); // Nov 4, 2025

    assert.equal(bucketDateLabel(now, now), "Today");
    assert.equal(bucketDateLabel(startOfToday, now), "Today");
    assert.equal(bucketDateLabel(justBeforeMidnight, now), "Yesterday");
    assert.equal(bucketDateLabel(startOfYesterday, now), "Yesterday");
    assert.equal(bucketDateLabel(dec15Late, now), "Dec 15");
    assert.equal(bucketDateLabel(prevYear, now), "Nov 4, 2025");
  });
});

describe("formatting helpers", () => {
  it("hides folder label when cwd matches defaultFolder and returns basename otherwise", () => {
    assert.equal(shortFolderLabel("/Users/me/Documents", "/Users/me/Documents"), "");
    assert.equal(shortFolderLabel("/Users/me/Documents/", "/Users/me/Documents"), "");
    assert.equal(shortFolderLabel("/Users/me/Documents/acme", "/Users/me/Documents"), "acme");
    assert.equal(shortFolderLabel("", "/Users/me/Documents"), "");
  });

  it("formats elapsed age cleanly", () => {
    assert.equal(formatAge(5_000), "<1m");
    assert.equal(formatAge(6 * 60_000), "6m");
    assert.equal(formatAge(3 * 3600_000), "3h");
    assert.equal(formatAge(2 * 86400_000), "2d");
  });

  it("strips agent status prefixes from terminal titles", () => {
    assert.equal(cleanAgentTitle("[ ! ] Fix login flow"), "Fix login flow");
    assert.equal(cleanAgentTitle("⏳ Building modules"), "Building modules");
  });
});

describe("buildHelperTrees", () => {
  it("builds multi-level tree lines and auto-unfolds when any helper is blocked", () => {
    const agents = [
      { address: "t1", status: "working", pinned: false, seq: 1 },
      { address: "t2", status: "idle", pinned: false, seq: 2 },
    ];
    const terminals = [
      { address: "t1", state: "live", status: "working" },
      { address: "h1", parent: "t1", state: "live", status: "working", name: "demo-core" },
      { address: "h1a", parent: "h1", state: "live", status: "blocked", name: "sub-check" },
      { address: "h2", parent: "t1", state: "live", status: "idle", name: "tea-shelf" },
      { address: "h-dead", parent: "t1", state: "exited", status: "idle", name: "old" },
      { address: "t2", state: "live", status: "idle" },
      { address: "h3", parent: "t2", state: "live", status: "working", name: "worker-a" },
    ];

    const trees = buildHelperTrees({
      agents,
      terminals,
      helperChoices: { t1: true, t2: true },
      defaultFolded: true,
    });

    const t1 = trees.byParent.get("t1");
    assert.equal(t1.helpers.length, 3);
    assert.deepEqual(
      t1.helpers.map((h) => [h.terminal.address, h.lines, h.status]),
      [
        ["h1", ["├"], "working"],
        ["h1a", ["│", "└"], "blocked"],
        ["h2", ["└"], "idle"],
      ],
    );
    assert.equal(t1.forced, true, "blocked helper must force unfold");
    assert.equal(t1.folded, false, "forced unfold overrides user folded choice");
    assert.equal(t1.effectiveStatus, "blocked", "blocked helper escalates parent urgency");

    const t2 = trees.byParent.get("t2");
    assert.equal(t2.forced, false);
    assert.equal(t2.folded, true, "user folded choice holds when no helper is blocked");
    assert.equal(t2.effectiveStatus, "working");
  });
});

describe("mergeLiveAndClosed", () => {
  it("deduplicates disk sessions matching live tabs by key, sessionId, resumeTarget, or chatId", () => {
    const liveSessions = [
      {
        key: "live:t1",
        address: "t1",
        pane: "p1",
        provider: "claude",
        sessionId: "abc-123",
        title: "Live Claude Tab",
        cwd: "/Users/me/dev/herdr-mods",
        folderName: "herdr-mods",
        status: "working",
        effectiveStatus: "working",
        isLive: true,
      },
      {
        key: "live:t2",
        address: "t2",
        pane: "p2",
        provider: "agy",
        chatId: "chat-xyz",
        resumeTarget: "/Users/me/.gemini/antigravity-cli/conversations/u-2.db",
        title: "Live Agy Tab",
        cwd: "/Users/me/Documents",
        folderName: "",
        status: "idle",
        effectiveStatus: "idle",
        isLive: true,
      },
    ];

    const diskSessions = [
      {
        key: "claude:abc-123",
        provider: "claude",
        sessionId: "abc-123",
        title: "Disk Claude Title",
        cwd: "/Users/me/dev/herdr-mods",
        folderName: "herdr-mods",
        cwdExists: true,
        modifiedAt: 2000,
        resumeTarget: "/Users/me/.claude/projects/x/abc-123.jsonl",
      },
      {
        key: "agy:u-2",
        provider: "agy",
        sessionId: "u-2",
        title: "Disk Agy Title",
        cwd: "/Users/me/Documents",
        folderName: "",
        cwdExists: true,
        modifiedAt: 3000,
        resumeTarget: "/Users/me/.gemini/antigravity-cli/conversations/u-2.db",
        branchCount: 4,
      },
      {
        key: "codex:c-9",
        provider: "codex",
        sessionId: "c-9",
        title: "Closed Codex Session",
        cwd: "/Users/me/Documents",
        folderName: "",
        cwdExists: true,
        modifiedAt: 1500,
        resumeTarget: "/Users/me/.codex/sessions/c-9.jsonl",
      },
      {
        key: "claude:hidden-1",
        provider: "claude",
        sessionId: "hidden-1",
        title: "Hidden Session",
        cwd: "/Users/me/Documents",
        folderName: "",
        cwdExists: true,
        modifiedAt: 1600,
        resumeTarget: "/Users/me/.claude/projects/x/hidden-1.jsonl",
      },
    ];

    const state = {
      pins: ["agy:u-2"],
      folders: [],
      titles: { "codex:c-9": "Renamed Codex" },
      hidden: ["claude:hidden-1"],
    };

    const merged = mergeLiveAndClosed({ liveSessions, diskSessions, state });
    assert.equal(merged.live.length, 2);
    assert.equal(merged.closed.length, 1);

    assert.equal(merged.live[0].key, "claude:abc-123");
    assert.equal(merged.live[0].isLive, true);

    assert.equal(merged.live[1].key, "agy:u-2");
    assert.equal(merged.live[1].branchCount, 4);
    assert.equal(merged.live[1].pinned, true);

    assert.equal(merged.closed[0].key, "codex:c-9");
    assert.equal(merged.closed[0].title, "Renamed Codex");
    assert.equal(merged.closed[0].isLive, false);
  });
});

describe("buildSidebarSections", () => {
  const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
  const todayTs = new Date(2026, 11, 17, 10, 0, 0).getTime();
  const yesterdayTs = new Date(2026, 11, 16, 11, 0, 0).getTime();
  const dec15Ts = new Date(2026, 11, 15, 9, 0, 0).getTime();

  const state = {
    defaultFolder: "/Users/me/Documents",
    defaultFilter: "active",
    pins: ["agy:pin-folder-1", "codex:pin-loose-1"],
    folders: [
      { id: "fld_1", name: "seedlings", collapsed: false, sessionIds: ["agy:pin-folder-1"] },
    ],
    titles: {},
    hidden: [],
  };

  const liveSessions = [
    {
      key: "agy:live-blocked",
      provider: "agy",
      title: "Read Handover Notes",
      folderName: "acme",
      cwd: "/Users/me/Documents/acme",
      status: "blocked",
      effectiveStatus: "blocked",
      isLive: true,
      pinned: false,
      changedAt: now - 6 * 60_000,
    },
    {
      key: "claude:live-working",
      provider: "claude",
      title: "Panel Persistence",
      folderName: "herdr-mods",
      cwd: "/Users/me/dev/herdr-mods",
      status: "working",
      effectiveStatus: "working",
      isLive: true,
      pinned: false,
      changedAt: now - 20 * 60_000,
    },
    {
      key: "agy:live-idle",
      provider: "agy",
      title: "Read AGENTS",
      folderName: "",
      cwd: "/Users/me/Documents",
      status: "idle",
      effectiveStatus: "idle",
      isLive: true,
      pinned: false,
      changedAt: now - 2 * 60_000,
    },
  ];

  const closedSessions = [
    {
      key: "agy:pin-folder-1",
      provider: "agy",
      title: "Acme garden design",
      folderName: "",
      cwd: "/Users/me/Documents",
      cwdExists: true,
      modifiedAt: todayTs,
      isLive: false,
      pinned: true,
      folderId: "fld_1",
    },
    {
      key: "codex:pin-loose-1",
      provider: "codex",
      title: "Nova Sage task research",
      folderName: "",
      cwd: "/Users/me/Documents",
      cwdExists: true,
      modifiedAt: dec15Ts,
      isLive: false,
      pinned: true,
      folderId: null,
    },
    {
      key: "agy:closed-today",
      provider: "agy",
      title: "Today closed thread",
      folderName: "",
      cwd: "/Users/me/Documents",
      cwdExists: true,
      modifiedAt: todayTs,
      isLive: false,
      pinned: false,
      folderId: null,
    },
    {
      key: "agy:closed-yesterday",
      provider: "agy",
      title: "/nova-design splash",
      folderName: "acme",
      cwd: "/Users/me/Documents/acme",
      cwdExists: true,
      modifiedAt: yesterdayTs,
      branchCount: 5,
      isLive: false,
      pinned: false,
      folderId: null,
    },
    {
      key: "claude:closed-dec15",
      provider: "claude",
      title: "Spotlight exclusion script",
      folderName: "",
      cwd: "/Users/me/Documents",
      cwdExists: true,
      modifiedAt: dec15Ts,
      isLive: false,
      pinned: false,
      folderId: null,
    },
  ];

  it("Active default filter shows Needs you, Working, Pinned (even closed), live Today, and closedRevealCount", () => {
    const view = buildSidebarSections({
      liveSessions,
      closedSessions,
      state,
      filter: "active",
      query: "",
      nowMs: now,
    });

    assert.deepEqual(view.needsYou.map((s) => s.key), ["agy:live-blocked"]);
    assert.deepEqual(view.working.map((s) => s.key), ["claude:live-working"]);
    assert.equal(view.pinnedFolders.length, 1);
    assert.equal(view.pinnedFolders[0].folder.name, "seedlings");
    assert.deepEqual(view.pinnedFolders[0].sessions.map((s) => s.key), ["agy:pin-folder-1"]);
    assert.deepEqual(view.pinnedLoose.map((s) => s.key), ["codex:pin-loose-1"]);

    // Today contains ONLY the live idle session in Active mode
    assert.equal(view.historyGroups.length, 1);
    assert.equal(view.historyGroups[0].label, "Today");
    assert.deepEqual(view.historyGroups[0].sessions.map((s) => s.key), ["agy:live-idle"]);

    // Closed reveal shows the 3 unpinned closed sessions
    assert.equal(view.closedRevealCount, 3);
    assert.equal(view.showClosedReveal, true);
    assert.equal(view.liveCount, 3);
    assert.equal(view.closedCount, 5);
  });

  it("All filter reveals date-grouped closed sessions and hides the closed reveal row", () => {
    const view = buildSidebarSections({
      liveSessions,
      closedSessions,
      state,
      filter: "all",
      query: "",
      nowMs: now,
    });

    assert.equal(view.showClosedReveal, false);
    assert.deepEqual(
      view.historyGroups.map((g) => [g.label, g.sessions.map((s) => s.key)]),
      [
        ["Today", ["agy:live-idle", "agy:closed-today"]],
        ["Yesterday", ["agy:closed-yesterday"]],
        ["Dec 15", ["claude:closed-dec15"]],
      ],
    );
  });

  it("Closed filter shows only closed sessions across Pinned and history buckets", () => {
    const view = buildSidebarSections({
      liveSessions,
      closedSessions,
      state,
      filter: "closed",
      query: "",
      nowMs: now,
    });

    assert.equal(view.needsYou.length, 0);
    assert.equal(view.working.length, 0);
    assert.equal(view.showClosedReveal, false);
    assert.deepEqual(view.pinnedFolders[0].sessions.map((s) => s.key), ["agy:pin-folder-1"]);
    assert.deepEqual(view.pinnedLoose.map((s) => s.key), ["codex:pin-loose-1"]);
    assert.deepEqual(
      view.historyGroups.map((g) => [g.label, g.sessions.map((s) => s.key)]),
      [
        ["Today", ["agy:closed-today"]],
        ["Yesterday", ["agy:closed-yesterday"]],
        ["Dec 15", ["claude:closed-dec15"]],
      ],
    );
  });

  it("Search matches across BOTH live and closed sessions even when filter is active", () => {
    const view = buildSidebarSections({
      liveSessions,
      closedSessions,
      state,
      filter: "active",
      query: "acme",
      nowMs: now,
    });

    assert.equal(view.showClosedReveal, false);
    assert.deepEqual(view.needsYou.map((s) => s.key), ["agy:live-blocked"]);
    assert.deepEqual(view.pinnedFolders[0].sessions.map((s) => s.key), ["agy:pin-folder-1"]);
    assert.deepEqual(
      view.historyGroups.map((g) => [g.label, g.sessions.map((s) => s.key)]),
      [["Yesterday", ["agy:closed-yesterday"]]],
    );
    assert.equal(view.isEmpty, false);

    // Search matching a closed-only session while filter is active
    const closedOnly = buildSidebarSections({
      liveSessions,
      closedSessions,
      state,
      filter: "active",
      query: "spotlight",
      nowMs: now,
    });
    assert.equal(closedOnly.isEmpty, false);
    assert.deepEqual(
      closedOnly.historyGroups.map((g) => [g.label, g.sessions.map((s) => s.key)]),
      [["Dec 15", ["claude:closed-dec15"]]],
    );
  });

  it("matchesSearch checks helper names and provider display names", () => {
    const s = {
      title: "swarm coordinator",
      provider: "agy",
      folderName: "demo-shop",
      helpers: [{ terminal: { name: "demo-core" } }],
    };
    assert.equal(matchesSearch(s, "antigravity"), true);
    assert.equal(matchesSearch(s, "demo-core"), true);
    assert.equal(matchesSearch(s, "demo core"), true);
    assert.equal(matchesSearch(s, "shop core"), true);
    assert.equal(matchesSearch(s, "nonexistent"), false);
  });
});

describe("resume & new session payload builders", () => {
  const genId = () => "c-12345678";

  it("returns missing-folder recovery action when cwdExists is false unless forceDefaultFolder is set", () => {
    const session = {
      key: "claude:old-1",
      provider: "claude",
      sessionId: "old-1",
      title: "Old worktree: feat-billing",
      cwd: "/Users/me/dev/feat-billing",
      cwdExists: false,
      resumeTarget: "/Users/me/.claude/projects/x/old-1.jsonl",
    };

    const recovery = buildResumeAction(session, {
      hasChatMod: true,
      defaultFolder: "/Users/me/Documents",
      activeSpaceId: "sp1",
      chatIdGenerator: genId,
    });
    assert.equal(recovery.kind, "missing-folder");
    assert.equal(recovery.missingCwd, "/Users/me/dev/feat-billing");
    assert.equal(recovery.fallbackCwd, "/Users/me/Documents");

    const forced = buildResumeAction(session, {
      hasChatMod: true,
      defaultFolder: "/Users/me/Documents",
      activeSpaceId: "sp1",
      forceDefaultFolder: true,
      chatIdGenerator: genId,
    });
    assert.equal(forced.kind, "chat");
    assert.equal(forced.command, "tab.new");
    assert.equal(forced.args.mod, "chat");
    assert.equal(forced.args.props.cwd, "/Users/me/Documents");
    assert.equal(forced.args.props.provider, "claude");
    assert.equal(forced.args.props.session, session.resumeTarget);
    assert.equal(forced.args.props.chat, "c-12345678");
  });

  it("builds terminal CLI fallback commands when chat mod is absent", () => {
    const claude = buildResumeAction(
      { key: "claude:s1", provider: "claude", sessionId: "s1", title: "C1", cwd: "/tmp/a", cwdExists: true, resumeTarget: "/f.jsonl" },
      { hasChatMod: false, defaultFolder: "/Users/me/Documents", activeSpaceId: "sp1" },
    );
    assert.equal(claude.kind, "terminal");
    assert.deepEqual(claude.args.argv, ["claude", "--resume", "s1"]);
    assert.equal(claude.args.folder, "/tmp/a");

    const codex = buildResumeAction(
      { key: "codex:s2", provider: "codex", sessionId: "s2", title: "X1", cwd: "/tmp/b", cwdExists: true, resumeTarget: "/c.jsonl" },
      { hasChatMod: false, defaultFolder: "/Users/me/Documents" },
    );
    assert.deepEqual(codex.args.argv, ["codex", "resume", "s2"]);

    const agy = buildResumeAction(
      { key: "agy:u-9", provider: "agy", sessionId: "u-9", title: "A1", cwd: "/tmp/c", cwdExists: true, resumeTarget: "/u-9.db" },
      { hasChatMod: false, defaultFolder: "/Users/me/Documents" },
    );
    assert.deepEqual(agy.args.argv, ["agy", "--conversation", "u-9"]);

    const pi = buildResumeAction(
      { key: "pi:p-1", provider: "pi", sessionId: "p-1", title: "P1", cwd: "/tmp/d", cwdExists: true, resumeTarget: "/p-1.jsonl" },
      { hasChatMod: false, defaultFolder: "/Users/me/Documents" },
    );
    assert.equal(pi.kind, "terminal");
    assert.deepEqual(pi.args.argv, ["pi", "--session", "/p-1.jsonl"]);
  });

  it("builds new session action for chat mod and plain terminal fallback", () => {
    const chatNew = buildNewSessionAction({
      hasChatMod: true,
      defaultFolder: "/Users/me/Documents",
      defaultProvider: "agy",
      activeSpaceId: "sp1",
      chatIdGenerator: genId,
    });
    assert.equal(chatNew.command, "tab.new");
    assert.equal(chatNew.args.mod, "chat");
    assert.equal(chatNew.args.space, "sp1");
    assert.equal(chatNew.args.props.cwd, "/Users/me/Documents");
    assert.equal(chatNew.args.props.provider, "agy");

    const termNew = buildNewSessionAction({
      hasChatMod: false,
      defaultFolder: "/Users/me/Documents",
      activeSpaceId: "sp1",
    });
    assert.equal(termNew.command, "tab.new");
    assert.equal(termNew.args.folder, "/Users/me/Documents");
    assert.equal(termNew.args.mod, undefined);
  });
});

describe("normalizeLiveSessions", () => {
  it("resolves live agent provider, title, folderName, and helper trees", () => {
    const res = normalizeLiveSessions({
      agents: [
        {
          address: "t1",
          pane: "p1",
          space: "sp1",
          space_name: "acme",
          tab: "tab1",
          tab_name: "1",
          status: "working",
          pinned: false,
          focused: true,
          seq: 5,
          app: "antigravity",
          program: { key: "antigravity", name: "Antigravity", agent: true },
          title: "⏳ Refactoring sidebar",
        },
      ],
      terminals: [
        {
          address: "t1",
          state: "live",
          status: "working",
          labels: { "herdr-chat.chat": "c-11", "herdr-chat.provider": "agy" },
        },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab1", cwd: "/Users/me/Documents/acme", title: "⏳ Refactoring sidebar", program: { key: "antigravity", name: "Antigravity", agent: true } },
      ],
      spaces: [
        { id: "sp1", name: "acme", folder: "/Users/me/Documents/acme", tabs: [{ id: "tab1", name: "1", named: false }] },
      ],
      chatPanes: {},
      changedAt: { t1: { s: "working", at: 1000 } },
      defaultFolder: "/Users/me/Documents",
      helperChoices: {},
      defaultFolded: false,
    });

    assert.equal(res.liveSessions.length, 1);
    assert.equal(res.liveSessions[0].provider, "agy");
    assert.equal(res.liveSessions[0].chatId, "c-11");
    assert.equal(res.liveSessions[0].folderName, "acme");
    assert.equal(res.liveSessions[0].title, "Refactoring sidebar");
    assert.equal(res.liveSessions[0].focused, true);
  });

  it("omits bare home dir username and falls back to meaningful space_name", () => {
    const res = normalizeLiveSessions({
      agents: [
        { address: "t1", pane: "p1", tab: "tab1", space: "sp1", space_name: "acme", status: "working", seq: 2, program: { key: "antigravity", name: "Antigravity", agent: true }, title: "Handover" },
        { address: "t2", pane: "p2", tab: "tab2", space: "sp2", space_name: "~", status: "working", seq: 1, program: { key: "antigravity", name: "Antigravity", agent: true }, title: "AGENTS" },
      ],
      terminals: [
        { address: "t1", state: "live", status: "working", labels: {} },
        { address: "t2", state: "live", status: "working", labels: {} },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab1", cwd: "/Users/me", title: "Handover", program: { key: "antigravity", name: "Antigravity", agent: true } },
        { pane: "p2", terminal: "t2", tab: "tab2", cwd: "/Users/me", title: "AGENTS", program: { key: "antigravity", name: "Antigravity", agent: true } },
      ],
      spaces: [
        { id: "sp1", name: "acme", folder: "/Users/me", tabs: [{ id: "tab1", name: "Handover", named: true }] },
        { id: "sp2", name: "~", folder: "/Users/me", tabs: [{ id: "tab2", name: "AGENTS", named: true }] },
      ],
      chatPanes: {},
      changedAt: { t1: { s: "working", at: 1000 }, t2: { s: "working", at: 900 } },
      defaultFolder: "/Users/me/Documents",
      helperChoices: {},
      defaultFolded: false,
    });
    const byAddr = new Map(res.liveSessions.map((s) => [s.address, s]));
    assert.equal(byAddr.get("t1").folderName, "acme");
    assert.equal(byAddr.get("t2").folderName, "");
  });

  it("deduplicates live herdr-chat tabs via published sessionFile and Pi TUI via path-shaped herdr-chat.session", () => {
    const claudeFile = "/Users/me/.claude/projects/-Users-me-repo/sess-claude-1.jsonl";
    const piFile = "/Users/me/.pi/agent/sessions/--Users-me-repo--/2026-12-17T10-00-00_pi-uuid.jsonl";

    const normalized = normalizeLiveSessions({
      agents: [
        { address: "t-chat", pane: "p-chat", tab: "tab1", space: "sp1", status: "idle", pinned: true, seq: 2, app: "claude", title: "Live Claude Chat" },
        { address: "t-pi", pane: "p-pi", tab: "tab2", space: "sp1", status: "working", pinned: false, seq: 1, app: "pi", title: "Live Pi TUI" },
      ],
      terminals: [
        { address: "t-chat", state: "live", status: "idle", labels: { "herdr-chat.chat": "c-100", "herdr-chat.provider": "claude" } },
        { address: "t-pi", state: "live", status: "working", labels: { "herdr-chat.provider": "pi", "herdr-chat.session": piFile } },
      ],
      panes: [
        { pane: "p-chat", terminal: "t-chat", tab: "tab1", cwd: "/Users/me/repo", title: "Live Claude Chat" },
        { pane: "p-pi", terminal: "t-pi", tab: "tab2", cwd: "/Users/me/repo", title: "Live Pi TUI" },
      ],
      spaces: [{ id: "sp1", name: "repo", folder: "/Users/me/repo", tabs: [] }],
      chatPanes: {
        "p-chat": { pane: "p-chat", chat: "c-100", terminal: "t-chat", provider: "claude", name: "Live Claude Chat", sessionFile: claudeFile },
      },
      defaultFolder: "/Users/me/Documents",
    });

    const liveChat = normalized.liveSessions.find((s) => s.address === "t-chat");
    const livePi = normalized.liveSessions.find((s) => s.address === "t-pi");
    assert.equal(liveChat.resumeTarget, claudeFile);
    assert.equal(liveChat.herdrPinned, true);
    assert.equal(livePi.resumeTarget, piFile);
    assert.equal(livePi.sessionId, "2026-12-17T10-00-00_pi-uuid");
    assert.equal(livePi.key, "pi:2026-12-17T10-00-00_pi-uuid");

    const diskSessions = [
      { key: "claude:sess-claude-1", provider: "claude", sessionId: "sess-claude-1", title: "Disk Claude", cwd: "/Users/me/repo", resumeTarget: claudeFile, modifiedAt: 2000 },
      { key: "pi:pi-uuid", provider: "pi", sessionId: "pi-uuid", title: "Disk Pi", cwd: "/Users/me/repo", resumeTarget: piFile, modifiedAt: 3000 },
      { key: "codex:other", provider: "codex", sessionId: "other", title: "Other Closed", cwd: "/Users/me/repo", resumeTarget: "/x/other.jsonl", modifiedAt: 1000 },
    ];

    const merged = mergeLiveAndClosed({ liveSessions: normalized.liveSessions, diskSessions, state: {} });
    assert.equal(merged.live.length, 2);
    assert.equal(merged.closed.length, 1);
    assert.equal(merged.closed[0].key, "codex:other");
    assert.equal(merged.live.find((s) => s.address === "t-chat").key, "claude:sess-claude-1");
    assert.equal(merged.live.find((s) => s.address === "t-pi").key, "pi:pi-uuid");
  });
});

describe("buildSidebarSections empty user-created folders (#14)", () => {
  it("shows empty user-created folders in active/all without query and hides them on closed/search", () => {
    const state = {
      defaultFilter: "active",
      pins: [],
      folders: [{ id: "fld_empty", name: "Backlog", collapsed: false, sessionIds: [] }],
      titles: {},
      hidden: [],
    };
    const activeView = buildSidebarSections({ liveSessions: [], closedSessions: [], state, filter: "active", query: "" });
    assert.equal(activeView.pinnedFolders.length, 1);
    assert.equal(activeView.pinnedFolders[0].folder.name, "Backlog");
    assert.equal(activeView.hasPinned, true);

    const closedView = buildSidebarSections({ liveSessions: [], closedSessions: [], state, filter: "closed", query: "" });
    assert.equal(closedView.pinnedFolders.length, 0);
    assert.equal(closedView.hasPinned, false);

    const searchView = buildSidebarSections({ liveSessions: [], closedSessions: [], state, filter: "active", query: "something" });
    assert.equal(searchView.pinnedFolders.length, 0);
    assert.equal(searchView.hasPinned, false);
  });
});

describe("subsession hiding and live helper deduplication", () => {
  it("deduplicates disk sessions belonging to live helpers and hides closed subsessions unless showSubsessions is enabled", () => {
    const now = Date.now();
    const merged = mergeLiveAndClosed({
      liveSessions: [
        {
          key: "live:t6q",
          liveKey: "live:t6q",
          address: "t6q",
          provider: "agy",
          title: "demo swarm",
          isLive: true,
          effectiveStatus: "working",
          helpers: [{ terminal: { address: "t7c", name: "k-shop-admin", labels: {} } }],
        },
      ],
      diskSessions: [
        { key: "agy:coord-1", provider: "agy", sessionId: "coord-1", terminal: "t6q", title: "demo swarm", modifiedAt: now },
        { key: "agy:helper-1", provider: "agy", sessionId: "helper-1", terminal: "t7c", title: "/swarm Read K1", isSubsession: true, modifiedAt: now - 1000 },
        { key: "agy:sub-closed", provider: "agy", sessionId: "sub-closed", title: "This is a side chat (/btw)", isSubsession: true, modifiedAt: now - 2000 },
        { key: "claude:real-closed", provider: "claude", sessionId: "real-closed", title: "Real user session", modifiedAt: now - 3000 },
      ],
      state: { pins: [], folders: [], titles: {}, hidden: [] },
    });

    assert.equal(merged.live.length, 1);
    assert.equal(merged.live[0].key, "agy:coord-1", "live parent deduped via terminal address");
    assert.deepEqual(
      merged.closed.map((s) => s.key),
      ["agy:sub-closed", "claude:real-closed"],
      "live helper disk session must not leak into closedSessions",
    );

    const hiddenView = buildSidebarSections({
      liveSessions: merged.live,
      closedSessions: merged.closed,
      state: { showSubsessions: false },
      filter: "all",
      nowMs: now,
    });
    assert.equal(hiddenView.hiddenSubsessionCount, 1);
    assert.equal(hiddenView.closedCount, 1);
    assert.deepEqual(
      hiddenView.historyGroups.flatMap((g) => g.sessions.map((s) => s.key)),
      ["claude:real-closed"],
    );

    const shownView = buildSidebarSections({
      liveSessions: merged.live,
      closedSessions: merged.closed,
      state: { showSubsessions: true },
      filter: "all",
      nowMs: now,
    });
    assert.equal(shownView.closedCount, 2);
    assert.deepEqual(
      shownView.historyGroups.flatMap((g) => g.sessions.map((s) => s.key)),
      ["agy:sub-closed", "claude:real-closed"],
    );

    // Live /btw side chats tagged isSubsession are hidden unless blocked or showSubsessions is enabled
    const liveWithSide = [
      ...merged.live,
      {
        key: "agy:live-btw",
        provider: "agy",
        title: "Side chat",
        isLive: true,
        isSubsession: true,
        effectiveStatus: "idle",
      },
      {
        key: "agy:live-btw-blocked",
        provider: "agy",
        title: "Side chat waiting",
        isLive: true,
        isSubsession: true,
        effectiveStatus: "blocked",
      },
    ];
    const activeHidden = buildSidebarSections({
      liveSessions: liveWithSide,
      closedSessions: [],
      state: { showSubsessions: false },
      filter: "active",
      nowMs: now,
    });
    assert.equal(activeHidden.liveCount, 2, "idle live subsession hidden; blocked live subsession stays visible");
    assert.equal(activeHidden.hiddenSubsessionCount, 1);
    assert.deepEqual(activeHidden.needsYou.map((s) => s.key), ["agy:live-btw-blocked"]);
  });
});

describe("SessionsSidebar controller regressions (#1, #3, #7, #9)", () => {
  it("isolates CLI positionals with --, forwards innerCx in commitNewFolder, unpins completely, and guards refresh/mutation races", async () => {
    const execCalls = [];
    const runCalls = [];
    let execHandler = async () => ({ code: 0, stdout: JSON.stringify({ ok: true, state: { version: 1, pins: [], folders: [], titles: {}, hidden: [] } }), stderr: "" });

    const makeNodeSrc = `
      function makeNode(tag, idArg) {
        const node = {
          tag,
          idVal: idArg ?? null,
          childrenList: [],
          mouseDownHandlers: [],
          clickHandlers: [],
          triggerNode: null,
          contentNode: null,
          openVal: null,
          onOpenChangeFn: null,
        };
        const proxy = new Proxy(node, {
          get(target, prop) {
            if (prop in target) return target[prop];
            if (prop === "id") return (v) => { target.idVal = v; return proxy; };
            if (prop === "child") return (c) => { if (c) target.childrenList.push(c); return proxy; };
            if (prop === "children") return (arr) => { if (Array.isArray(arr)) target.childrenList.push(...arr); return proxy; };
            if (prop === "when") return (cond, fn) => { if (cond) fn(proxy); return proxy; };
            if (prop === "on_mouse_down") return (btn, fn) => { target.mouseDownHandlers.push({ btn, fn }); return proxy; };
            if (prop === "on_click") return (fn) => { target.clickHandlers.push(fn); return proxy; };
            if (prop === "trigger") return (t) => { target.triggerNode = t; return proxy; };
            if (prop === "content") return (c) => { target.contentNode = c; return proxy; };
            if (prop === "open") return (v) => { target.openVal = v; return proxy; };
            if (prop === "on_open_change") return (fn) => { target.onOpenChangeFn = fn; return proxy; };
            return () => proxy;
          },
        });
        return proxy;
      }
    `;
    const STUBS = {
      "gpui-kit": `${makeNodeSrc} export class View {} export const div = () => makeNode("div"); export const image = () => makeNode("image"); export const svg = () => makeNode("svg");`,
      "gpui-base": `
        ${makeNodeSrc}
        export const h_flex = () => makeNode("h_flex");
        export const v_flex = () => makeNode("v_flex");
        export const Popover = { new: (id) => makeNode("Popover", id) };
        export const Input = { new: () => makeNode("Input") };
        export const InputState = { new: () => ({ _v: "", value() { return this._v; }, set_value(v) { this._v = v; }, on() {}, focus() {}, release() {} }) };
      `,
      "herdr": `
        export const agents = () => [];
        export const appHome = () => "/tmp/app-home";
        export const checking = () => false;
        export const closeOverlay = () => {};
        export const exec = (...a) => globalThis.__sidebarHooks.exec(...a);
        export const focused = () => null;
        export const home = () => "/tmp/home";
        export const layout = () => ({});
        export const layoutOptions = () => ({});
        export const notify = () => {};
        export const openOverlay = () => null;
        export const panes = () => [];
        export const pickFolder = async () => null;
        export const readTextFile = async () => null;
        export const run = (...a) => globalThis.__sidebarHooks.run(...a);
        export const setAgentOrder = () => {};
        export const setShared = () => null;
        export const settings = () => ({});
        export const shared = () => ({});
        export const spaces = () => [];
        export const terminals = () => [];
        export const theme = () => ({});
        export const watchFolder = async () => [];
        export const window = () => ({ visible: true });
      `,
    };
    globalThis.__sidebarHooks = {
      exec: (...a) => { execCalls.push(a); return execHandler(...a); },
      run: (...a) => { runCalls.push(a); },
    };
    registerHooks({
      resolve(specifier, ctx, next) {
        if (specifier in STUBS) return { shortCircuit: true, url: `stub-sb://${specifier}` };
        return next(specifier, ctx);
      },
      load(url, ctx, next) {
        if (url.startsWith("stub-sb://")) return { shortCircuit: true, format: "module", source: STUBS[url.slice(10)] };
        return next(url, ctx);
      },
    });

    const { default: SessionsSidebar } = await import("../mod/main.js");
    const makeFreshCx = () => {
      let expired = false;
      const cx = {
        notify() {},
        spawn(fn) {
          if (expired) throw new Error("used expired outer GPUI cx");
          Promise.resolve().then(() => {
            const inner = makeFreshCx();
            return fn(inner);
          });
        },
        timer: { every() {}, after() {} },
        sleep: async () => {},
        expire() { expired = true; },
      };
      return cx;
    };

    const view = new SessionsSidebar();
    view.closed = false;
    view.refreshSeq = 0;
    view.stateSeq = 0;
    view.mutationQueue = Promise.resolve();
    view.filterMenuOpen = false;
    view.spacesMenuOpen = false;
    view.showSubsessions = false;
    view.showSubsessionsPicked = false;
    view.diskSessions = [];
    view.storeState = { version: 1, defaultFolder: "/tmp/home/Documents", defaultFilter: "active", pins: [], folders: [], titles: {}, hidden: [] };
    view.renameInput = { _v: "", value() { return this._v; }, set_value(v) { this._v = v; }, focus() {} };
    view.folderInput = { _v: "", value() { return this._v; }, set_value(v) { this._v = v; }, focus() {} };

    // #1: buildCliArgv + commitRename places -- before user-entered title
    assert.deepEqual(buildCliArgv("rename", ["agy:1", "--home=/tmp/evil"]), ["--json", "rename", "--", "agy:1", "--home=/tmp/evil"]);
    execCalls.length = 0;
    view.renamingKey = "agy:1";
    view.renameInput.set_value("--home=/tmp/evil");
    view.commitRename(makeFreshCx());
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(execCalls[0][1], ["--json", "rename", "--", "agy:1", "--home=/tmp/evil"]);

    // #3: commitNewFolder uses inner async cx (outer cx expires immediately after synchronous call)
    execCalls.length = 0;
    execHandler = async (_bin, argv) => {
      if (argv.includes("folder-create")) {
        return { code: 0, stdout: JSON.stringify({ ok: true, folder: { id: "fld_new", name: "--help" }, state: view.storeState }), stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify({ ok: true, state: view.storeState }), stderr: "" };
    };
    view.creatingFolderForKey = "claude:s-1";
    view.folderInput.set_value("--help");
    const outerCx = makeFreshCx();
    view.commitNewFolder(outerCx);
    outerCx.expire(); // outer cx is expired before folder-create completes
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(execCalls.length, 2);
    assert.deepEqual(execCalls[0][1], ["--json", "folder-create", "--", "--help"]);
    assert.deepEqual(execCalls[1][1], ["--json", "folder-move", "--", "claude:s-1", "fld_new"]);

    // #7: togglePin unpins session.key, session.liveKey, and Herdr terminal.pin
    execCalls.length = 0;
    runCalls.length = 0;
    view.togglePin({ key: "claude:s-1", liveKey: "live:t1", address: "t1", isLive: true, pinned: true, herdrPinned: true }, makeFreshCx());
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(execCalls.map((c) => c[1]), [
      ["--json", "unpin", "--", "claude:s-1"],
      ["--json", "unpin", "--", "live:t1"],
    ]);
    assert.deepEqual(runCalls, [["terminal.pin", { terminal: "t1", pinned: false }]]);

    // #9: stale refresh() never overwrites newer storeState from runMutation(), and mutations serialize FIFO
    execCalls.length = 0;
    let releaseRefresh;
    let releaseFirstMut;
    const order = [];
    execHandler = (_bin, argv) => {
      if (argv.includes("list")) {
        return new Promise((resolve) => {
          releaseRefresh = () => resolve({
            code: 0,
            stdout: JSON.stringify({
              sessions: [{ key: "agy:disk-1" }],
              state: { version: 1, defaultFolder: "/tmp", defaultFilter: "active", pins: ["stale-pin"], folders: [], titles: {}, hidden: [] },
            }),
            stderr: "",
          });
        });
      }
      if (argv.includes("pin")) {
        order.push("start:pin");
        return new Promise((resolve) => {
          releaseFirstMut = () => {
            order.push("end:pin");
            resolve({
              code: 0,
              stdout: JSON.stringify({ ok: true, state: { version: 1, defaultFolder: "/tmp", defaultFilter: "active", pins: ["fresh-pin"], folders: [], titles: {}, hidden: [] } }),
              stderr: "",
            });
          };
        });
      }
      order.push("start:rename");
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ ok: true, state: { version: 1, defaultFolder: "/tmp", defaultFilter: "active", pins: ["fresh-pin"], folders: [], titles: { "fresh-pin": "New" }, hidden: [] } }),
        stderr: "",
      });
    };

    view.refresh(makeFreshCx(), { silent: true });
    await new Promise((r) => setTimeout(r, 5));
    view.runMutation("pin", ["fresh-pin"], makeFreshCx());
    view.runMutation("rename", ["fresh-pin", "New"], makeFreshCx());
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(order, ["start:pin"], "second mutation must wait for first mutation to finish");

    releaseFirstMut();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, ["start:pin", "end:pin", "start:rename"]);
    assert.deepEqual(view.storeState.pins, ["fresh-pin"]);
    assert.equal(view.storeState.titles["fresh-pin"], "New");

    // Now the older refresh resolves: diskSessions updates, but stale state is rejected
    releaseRefresh();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(view.diskSessions.length, 1);
    assert.deepEqual(view.storeState.pins, ["fresh-pin"]);
    assert.equal(view.storeState.titles["fresh-pin"], "New");

    // 5. Popover triggers must NOT swallow left mouse_down via stop_propagation()
    //    (in GPUI, Popover wraps trigger and listens for mouse_down; stop_propagation on trigger blocks opening).
    const c = {
      t: {
        foreground: "#fff",
        muted: "#aaa",
        dim: "#777",
        border: "#333",
        hover: "#222",
        selected: "#2a2a2a",
        surface: "#1a1a1a",
        raised: "#252525",
        blocked: "#f59e0b",
        working: "#f59e0b",
      },
      accent: "#3b82f6",
      err: "#ef4444",
      pop: "#1e1e1e",
      ctrlBorder: "#333",
      monoFont: "Menlo",
    };
    const assertTriggerAllowsPopoverPress = (pop, label) => {
      assert.ok(pop.triggerNode, `${label} must provide a trigger`);
      for (const h of pop.triggerNode.mouseDownHandlers) {
        if (h.btn !== "left") continue;
        let stopped = false;
        h.fn({}, { stop_propagation() { stopped = true; } });
        assert.equal(stopped, false, `${label} trigger must not call stop_propagation() on left mouse_down`);
      }
    };

    const filterView = { filter: "all", liveCount: 2, closedCount: 5 };
    const filterPopClosed = view.renderFilterPopover(c, filterView);
    assertTriggerAllowsPopoverPress(filterPopClosed, "renderFilterPopover");
    assert.equal(filterPopClosed.openVal, false);

    // Opening via Popover on_open_change opens menu and clicking Active switches filter
    filterPopClosed.onOpenChangeFn(true, makeFreshCx());
    assert.equal(view.filterMenuOpen, true);
    const filterPopOpen = view.renderFilterPopover(c, { ...filterView, filter: view.filter });
    assert.equal(filterPopOpen.openVal, true);
    assert.ok(filterPopOpen.contentNode, "open filter popover must materialize content");
    const findById = (n, id) => {
      if (!n || typeof n !== "object") return null;
      if (n.idVal === id) return n;
      for (const ch of n.childrenList ?? []) {
        const hit = findById(ch, id);
        if (hit) return hit;
      }
      return null;
    };
    const activeOpt = findById(filterPopOpen.contentNode, "filter-opt-active");
    assert.ok(activeOpt && activeOpt.clickHandlers.length > 0, "filter-opt-active must be clickable");
    activeOpt.clickHandlers[0]({}, makeFreshCx());
    assert.equal(view.filter, "active");
    assert.equal(view.filterMenuOpen, false);

    // Toggling Show subsessions updates view.showSubsessions and sends set-show-subsessions mutation
    const subOpt = findById(filterPopOpen.contentNode, "filter-opt-subsessions");
    assert.ok(subOpt && subOpt.clickHandlers.length > 0, "filter-opt-subsessions must be clickable");
    assert.equal(view.showSubsessions, false);
    subOpt.clickHandlers[0]({}, makeFreshCx());
    assert.equal(view.showSubsessions, true);

    const spacesPop = view.renderSpacesPopover(c);
    assertTriggerAllowsPopoverPress(spacesPop, "renderSpacesPopover");

    const rowMenuPop = view.renderRowMenu(c, {
      key: "claude:abc",
      provider: "claude",
      title: "Demo",
      isLive: false,
      pinned: false,
      folderId: null,
    });
    assertTriggerAllowsPopoverPress(rowMenuPop, "renderRowMenu");
  });
});

describe("a live Claude chat has the name Claude gave it", () => {
  const merged = ({ tab, title = "i think we should wait with the other one", provider = "claude", named = true, titles = {} }) => {
    const { liveSessions } = normalizeLiveSessions({
      agents: [{ address: "t1", pane: "p1", tab: "tab1", space: "sp1", status: "idle", app: provider, title }],
      terminals: [{ address: "t1", state: "live", status: "idle", labels: { "herdr-chat.provider": provider, "herdr-chat.session": "s1" } }],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", cwd: "/Users/me/repo", title }],
      spaces: [{ id: "sp1", name: "repo", folder: "/Users/me/repo", tabs: [{ id: "tab1", ...tab }] }],
    });
    const disk = { key: `${provider}:s1`, provider, sessionId: "s1", title: "Plan the move", ...(named ? { named } : {}), modifiedAt: 1 };
    return mergeLiveAndClosed({ liveSessions, diskSessions: [disk], state: { titles } }).live[0].title;
  };

  it("shows it over a message, also when the chat named its tab after that message", () => {
    assert.equal(merged({ tab: { name: "1", named: false } }), "Plan the move");
    assert.equal(merged({ tab: { name: "i think we should wait with the…", named: true } }), "Plan the move");
    assert.equal(merged({ title: "yes do it", tab: { name: "yes do it", named: true } }), "Plan the move");
    assert.equal(merged({ tab: { name: "claude", named: true } }), "Plan the move");
  });

  it("keeps a name the person gave the tab or the row", () => {
    assert.equal(merged({ tab: { name: "My tab", named: true } }), "My tab");
    assert.equal(merged({ tab: { name: "1", named: false }, titles: { "claude:s1": "My row" } }), "My row");
  });

  it("leaves chats without such a name as they were", () => {
    const tab = { name: "1", named: false };
    assert.equal(merged({ tab, named: false }), "i think we should wait with the other one");
    assert.equal(merged({ tab, provider: "codex", named: false }), "i think we should wait with the other one");
  });
});

describe("the names other mods can show", () => {
  const live = [{ address: "t1", title: "Plan the move" }, { address: "t2", title: "Fix it" }, { title: "no terminal" }];

  it("gives each live row's terminal its name, and nothing when that is what they already have", () => {
    const names = { t1: "Plan the move", t2: "Fix it" };
    assert.deepEqual(namesToShare(live, null), names);
    assert.equal(namesToShare(live, { t2: "Fix it", t1: "Plan the move" }), null, "a write redraws every mod");
    assert.deepEqual(namesToShare(live, { ...names, t1: "yes do it" }), names);
    assert.deepEqual(namesToShare(live, { ...names, t9: "gone" }), names);
    assert.equal(namesToShare([], null), null);
    assert.deepEqual(namesToShare([], names), {});
  });
});
