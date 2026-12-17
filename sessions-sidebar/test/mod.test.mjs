import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bucketDateLabel,
  buildHelperTrees,
  buildNewSessionAction,
  buildResumeAction,
  buildSidebarSections,
  cleanAgentTitle,
  formatAge,
  matchesSearch,
  mergeLiveAndClosed,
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
    assert.equal(shortFolderLabel("/Users/me/Documents/wellr", "/Users/me/Documents"), "wellr");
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
      { address: "h1", parent: "t1", state: "live", status: "working", name: "saga-core" },
      { address: "h1a", parent: "h1", state: "live", status: "blocked", name: "sub-check" },
      { address: "h2", parent: "t1", state: "live", status: "idle", name: "music-nook" },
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
      { id: "fld_1", name: "onboardning", collapsed: false, sessionIds: ["agy:pin-folder-1"] },
    ],
    titles: {},
    hidden: [],
  };

  const liveSessions = [
    {
      key: "agy:live-blocked",
      provider: "agy",
      title: "Read Handover Notes",
      folderName: "wellr",
      cwd: "/Users/me/Documents/wellr",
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
      title: "Wellr Halsoprofil design",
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
      folderName: "wellr",
      cwd: "/Users/me/Documents/wellr",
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
    assert.equal(view.pinnedFolders[0].folder.name, "onboardning");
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
      query: "wellr",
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
      folderName: "ashsa",
      helpers: [{ terminal: { name: "saga-core" } }],
    };
    assert.equal(matchesSearch(s, "antigravity"), true);
    assert.equal(matchesSearch(s, "saga-core"), true);
    assert.equal(matchesSearch(s, "ashsa saga"), true);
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
          space_name: "wellr",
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
        { pane: "p1", terminal: "t1", tab: "tab1", cwd: "/Users/me/Documents/wellr", title: "⏳ Refactoring sidebar", program: { key: "antigravity", name: "Antigravity", agent: true } },
      ],
      spaces: [
        { id: "sp1", name: "wellr", folder: "/Users/me/Documents/wellr", tabs: [{ id: "tab1", name: "1", named: false }] },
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
    assert.equal(res.liveSessions[0].folderName, "wellr");
    assert.equal(res.liveSessions[0].title, "Refactoring sidebar");
    assert.equal(res.liveSessions[0].focused, true);
  });

  it("omits bare home dir username and falls back to meaningful space_name", () => {
    const res = normalizeLiveSessions({
      agents: [
        { address: "t1", pane: "p1", tab: "tab1", space: "sp1", space_name: "wellr", status: "working", seq: 2, program: { key: "antigravity", name: "Antigravity", agent: true }, title: "Handover" },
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
        { id: "sp1", name: "wellr", folder: "/Users/me", tabs: [{ id: "tab1", name: "Handover", named: true }] },
        { id: "sp2", name: "~", folder: "/Users/me", tabs: [{ id: "tab2", name: "AGENTS", named: true }] },
      ],
      chatPanes: {},
      changedAt: { t1: { s: "working", at: 1000 }, t2: { s: "working", at: 900 } },
      defaultFolder: "/Users/me/Documents",
      helperChoices: {},
      defaultFolded: false,
    });
    const byAddr = new Map(res.liveSessions.map((s) => [s.address, s]));
    assert.equal(byAddr.get("t1").folderName, "wellr");
    assert.equal(byAddr.get("t2").folderName, "");
  });
});
