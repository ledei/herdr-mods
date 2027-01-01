// Sessions Sidebar GPUI mod for Herdr: live operational status (Needs you, Working + swarm
// helpers), Pinned folders & sessions, and resumable cross-provider history with 1-click resume.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Popover } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  layout,
  layoutOptions,
  notify,
  openOverlay,
  panes,
  pickFolder,
  readTextFile,
  run,
  setAgentOrder,
  setShared,
  settings,
  shared,
  spaces,
  terminals,
  theme,
  watchFolder,
  window as appWindow,
} from "herdr";
import { devlog } from "./devlog.js";
const log = devlog("sessions-sidebar");
const SHARED_NAMES = "sessions-sidebar.names"; // {terminal address: the row's name}
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload
import {
  buildCliArgv,
  buildNewSessionAction,
  buildResumeAction,
  buildSidebarSections,
  formatAge,
  mergeLiveAndClosed,
  namesToShare,
  normalizeLiveSessions,
  tildePath,
  urgency,
} from "./lib/model.js";

const REFRESH_MS = 30_000;
const TICK_MS = 1_000;
const CLI_TIMEOUT_MS = 15_000;
const DEFAULT_SIDEBAR_WIDTH = 268;
const NARROW_THRESHOLD = 120;
const MOD_ICON_PREFIX = "mods/sessions-sidebar/icons/";
const SPINNER_ICON = "mods/workspace-chrome/spinner.svg";
const STORAGE_CHANGED = "sessions-sidebar.changed";
const STORAGE_HELPERS = "helpers.folded";

function withAlpha(hex, alphaHex) {
  if (typeof hex !== "string" || !hex.startsWith("#")) return "#00000000";
  let body = hex.slice(1);
  if (body.length === 3) {
    body = body[0] + body[0] + body[1] + body[1] + body[2] + body[2];
  }
  if (body.length < 6) return hex;
  return `#${body.slice(0, 6)}${alphaHex}`;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function isChatHost(t) {
  return Boolean(t?.labels?.["herdr-chat.chat"]);
}

function markFocusedChat(list) {
  const f = focused();
  if (!f?.pane || panes().find((p) => p.pane === f.pane)?.mod !== "chat") return;
  const hosts = new Set(terminals().filter(isChatHost).map((t) => t.address));
  const mine = list.filter((a) => a.tab === f.tab && hosts.has(a.address));
  if (mine.length === 1) mine[0].focused = true;
}

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function modIcon(name, size = 14, color = null) {
  return svg(`${MOD_ICON_PREFIX}${name}.svg`)
    .size(size)
    .flex_none()
    .when(Boolean(color), (el) => el.text_color(color));
}

function providerIcon(session, size, t, dimmed = false) {
  const prog = session?.program;
  let el = null;
  if (prog?.icon) {
    el = prog.tint
      ? svg(prog.icon).size(size).flex_none().text_color(dimmed ? t.muted : t.foreground)
      : image(prog.icon).size(size).flex_none();
  } else {
    switch (session?.provider) {
      case "agy":
        el = image("icons/antigravity.svg").size(size).flex_none();
        break;
      case "claude":
        el = image("icons/claude.svg").size(size).flex_none();
        break;
      case "codex":
        el = image("icons/codex.svg").size(size).flex_none();
        break;
      case "pi":
        el = svg("icons/pi.svg").size(size).flex_none().text_color(dimmed ? t.muted : t.foreground);
        break;
      default:
        el = svg("icons/agent.svg").size(size).flex_none().text_color(dimmed ? t.muted : t.foreground);
        break;
    }
  }
  return dimmed ? el.opacity(0.68) : el;
}

function statusMark(t, status, compact = false) {
  if (status === "blocked") {
    return h_flex()
      .h(compact ? 16 : 18)
      .px(compact ? 4 : 6)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .bg(withAlpha(t.blocked, "26"))
      .text_color(t.blocked)
      .text_size(10.5)
      .font_semibold()
      .whitespace_nowrap()
      .child(compact ? "!" : "Needs you");
  }
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") {
    return slot.child(svg(SPINNER_ICON).size(12).text_color(t.working).spin(900));
  }
  const dot = div().size(7).rounded_full();
  if (status === "idle") {
    return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  }
  if (status === "done") {
    return slot.child(dot.bg(t.done));
  }
  return slot;
}

function colors() {
  const t = theme();
  const light = settings()?.dark === false;
  const err = t.ansi1 ?? (light ? "#c73636" : "#e56767");
  const purple = t.ansi5 ?? (light ? "#6d28d9" : "#a78bfa");
  const accent = t.accent ?? (light ? "#2563eb" : "#7aa7e8");
  return {
    t,
    light,
    err,
    purple,
    accent,
    pop: t.popover ?? t.surface,
    ctrlBorder: t.input ?? t.border,
    tintErr: withAlpha(err, light ? "14" : "1c"),
    tintErrBorder: withAlpha(err, light ? "40" : "52"),
    monoFont: settings()?.font_family ?? "JetBrains Mono",
  };
}

function defaultDocsDir() {
  const h = home();
  return h ? `${h}/Documents` : "~/Documents";
}

function safeId(raw) {
  return String(raw ?? "").replace(/[^A-Za-z0-9._-]/g, "_");
}

export default class SessionsSidebar extends View {
  init(_props, cx) {
    this.closed = false;
    this.folderWatch = null;
    this.pendingWatchRefresh = false;
    this.peekOverlay = null;
    this.refreshSeq = 0;
    this.stateSeq = 0;
    this.mutationQueue = Promise.resolve();
    this.lastRefreshAt = 0;

    this.hasChatMod = true;
    this.diskSessions = [];
    this.diskLoaded = false;
    this.storeState = {
      version: 1,
      defaultFolder: defaultDocsDir(),
      defaultFilter: "active",
      pins: [],
      folders: [],
      titles: {},
      hidden: [],
    };
    this.filter = "active";
    this.filterPicked = false;
    this.showSubsessions = false;
    this.showSubsessionsPicked = false;
    this.query = "";
    this.searchFocused = false;
    this.filterMenuOpen = false;
    this.spacesMenuOpen = false;
    this.pinnedOpen = true;
    this.foldedSections = new Set();

    this.hoveredKey = null;
    this.openMenuKey = null;
    this.folderPickerKey = null;
    this.resumingKey = null;
    this.recovery = null;
    this.renamingKey = null;
    this.creatingFolderForKey = null;
    this.undoHidden = null;

    this.changed = checking() ? {} : readJsonStorage(STORAGE_CHANGED, {});

    this.searchInput = InputState.new({ placeholder: "Search" });
    this.searchInput.on("change", (_e, cx) => {
      this.query = this.searchInput.value();
      cx.notify();
    });
    this.searchInput.on("focus", (_e, cx) => {
      this.searchFocused = true;
      cx.notify();
    });
    this.searchInput.on("blur", (_e, cx) => {
      this.searchFocused = false;
      cx.notify();
    });

    this.renameInput = InputState.new({ placeholder: "Session title" });
    this.renameInput.on("submit", (_e, cx) => this.commitRename(cx));

    this.folderInput = InputState.new({ placeholder: "New folder name" });
    this.folderInput.on("submit", (_e, cx) => this.commitNewFolder(cx));

    if (checking()) return;

    log("init", { loaded: LOADED });
    log.watchGaps(cx);
    this.detectChatMod(cx);
    this.startWatch(cx);
    this.refresh(cx, { silent: true });

    cx.timer.every(TICK_MS, (cx) => {
      if (this.closed || appWindow()?.visible === false) return;
      if (this.pendingWatchRefresh || Date.now() - this.lastRefreshAt >= REFRESH_MS) {
        this.refresh(cx, { silent: true });
        if (agents().length > 0) cx.notify();
      }
    });
  }

  close() {
    this.closed = true;
    log("close");
    if (this.diskLoaded) setShared(SHARED_NAMES, null);
    void log.flush(true);
    try { this.folderWatch?.cancel(); } catch {}
    if (this.peekOverlay) {
      try { closeOverlay(this.peekOverlay); } catch {}
      this.peekOverlay = null;
    }
    for (const input of [this.searchInput, this.renameInput, this.folderInput]) {
      try { input?.release(); } catch {}
    }
  }

  detectChatMod(cx) {
    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(`${appHome()}/mods/chat/mod.json`);
        if (this.closed) return;
        this.hasChatMod = raw !== null;
        cx.notify();
      } catch {
        if (this.closed) return;
        const chatPanes = shared("herdr-chat.panes");
        this.hasChatMod = Boolean(chatPanes && Object.keys(chatPanes).length > 0);
      }
    });
  }

  async runCli(cmd, positionals = [], flags = []) {
    try {
      const res = await exec(`${appHome()}/bin/herdr-sessions`, buildCliArgv(cmd, positionals, flags), {
        timeout: CLI_TIMEOUT_MS,
      });
      const raw = (res.stdout || "").trim();
      let parsed = null;
      if (raw) {
        try { parsed = JSON.parse(raw); } catch {}
      }
      if (res.code === 0) {
        return { ok: true, data: parsed ?? {} };
      }
      const message = parsed?.error || (res.stderr || "").trim() || raw || `herdr-sessions exited ${res.code}`;
      return { ok: false, error: message };
    } catch (err) {
      log.error("cli", err);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  startWatch(cx) {
    const dir = `${appHome()}/data/sessions-sidebar`;
    cx.spawn(async (cx) => {
      while (!this.closed) {
        try {
          const watch = watchFolder(dir);
          this.folderWatch = watch;
          const changed = await watch;
          this.folderWatch = null;
          if (this.closed) return;
          if (Array.isArray(changed) && changed.length > 0) {
            if (appWindow()?.visible === false) {
              this.pendingWatchRefresh = true;
            } else {
              this.refresh(cx, { silent: true });
            }
          }
        } catch {
          this.folderWatch = null;
          if (this.closed) return;
          await cx.sleep(5000);
        }
      }
    });
  }

  refresh(cx, { silent = false } = {}) {
    if (checking() || this.closed) return;
    const seq = ++this.refreshSeq;
    const startStateSeq = this.stateSeq;
    this.lastRefreshAt = Date.now();
    this.pendingWatchRefresh = false;

    cx.spawn(async (cx) => {
      const res = await this.runCli("list", [], ["--limit", "160"]);
      if (this.closed || seq !== this.refreshSeq) return;
      if (res.ok && res.data) {
        if (Array.isArray(res.data.sessions)) {
          this.diskSessions = res.data.sessions;
          this.diskLoaded = true;
        }
        if (this.stateSeq === startStateSeq && res.data.state && typeof res.data.state === "object") {
          this.storeState = res.data.state;
          if (!this.filterPicked && res.data.state.defaultFilter) {
            this.filter = res.data.state.defaultFilter;
          }
          if (!this.showSubsessionsPicked && typeof res.data.state.showSubsessions === "boolean") {
            this.showSubsessions = res.data.state.showSubsessions;
          }
        }
      } else if (!silent) {
        notify({ title: "Sessions refresh failed", body: res.error, level: "warning" });
      }
      try { cx.notify(); } catch {}
    });
  }

  trackLiveChanges(list, now) {
    let dirty = false;
    for (const a of list) {
      const st = a.status === "done" ? "idle" : a.status;
      const prev = this.changed[a.address];
      if ((prev?.s ?? prev?.status) === st) continue;
      this.changed[a.address] = { s: st, at: a.since ?? now };
      dirty = true;
    }
    if (!dirty || checking()) return;
    const addrs = new Set(list.map((a) => a.address));
    for (const [addr, entry] of Object.entries(this.changed)) {
      if (!addrs.has(addr) && now - (entry?.at ?? 0) > 30 * 86_400_000) {
        delete this.changed[addr];
      }
    }
    writeJsonStorage(STORAGE_CHANGED, this.changed);
  }

  activeSpaceId() {
    const f = focused();
    if (f?.space) return f.space;
    const active = spaces().find((s) => s.active);
    return active?.id ?? spaces()[0]?.id ?? null;
  }

  defaultFolder() {
    return this.storeState?.defaultFolder || defaultDocsDir();
  }

  openNewSession(cx) {
    this.spacesMenuOpen = false;
    const action = buildNewSessionAction({
      hasChatMod: this.hasChatMod,
      defaultFolder: this.defaultFolder(),
      defaultProvider: "agy",
      activeSpaceId: this.activeSpaceId(),
    });
    run(action.command, action.args);
    cx.notify();
  }

  openChatPeek(addr) {
    const t = terminals().find((x) => x.address === addr);
    if (!isChatHost(t)) return false;
    run("overlay.close", { id: "terminal-peek" });
    if (this.peekOverlay) {
      try { closeOverlay(this.peekOverlay); } catch {}
    }
    const provider = t.labels["herdr-chat.provider"];
    this.peekOverlay = openOverlay({
      mod: "chat",
      kind: "dialog",
      width: 0.8,
      height: 0.8,
      props: {
        chat: t.labels["herdr-chat.chat"],
        peek: addr,
        ...(provider ? { provider } : {}),
      },
    });
    return true;
  }

  handleHelperClick(helperTerminal, listed) {
    if (listed.has(helperTerminal.address)) {
      run("pane.focus", { terminal: helperTerminal.address });
      return;
    }
    if (!this.openChatPeek(helperTerminal.address)) {
      run("terminal.peek", { terminal: helperTerminal.address });
    }
  }

  handleRowClick(session, cx) {
    this.openMenuKey = null;
    this.folderPickerKey = null;
    if (session.isLive) {
      run("pane.focus", { pane: session.pane });
      return;
    }
    this.resumeSession(session, cx, { forceDefaultFolder: false });
  }

  resumeSession(session, cx, { forceDefaultFolder = false } = {}) {
    const action = buildResumeAction(session, {
      hasChatMod: this.hasChatMod,
      defaultFolder: this.defaultFolder(),
      activeSpaceId: this.activeSpaceId(),
      forceDefaultFolder,
    });

    if (action.kind === "missing-folder") {
      this.recovery = action;
      cx.notify();
      return;
    }

    this.recovery = null;
    this.resumingKey = session.key;
    cx.notify();

    run(action.command, action.args);

    const key = session.key;
    cx.timer.after(2500, (cx) => {
      if (this.resumingKey === key) {
        this.resumingKey = null;
        cx.notify();
      }
    });
  }

  setFilter(next, cx) {
    this.filter = next;
    this.filterPicked = true;
    this.filterMenuOpen = false;
    cx.notify();
    this.runMutation("set-filter", [next], cx, { silent: true });
  }

  toggleShowSubsessions(cx) {
    const next = !this.showSubsessions;
    this.showSubsessions = next;
    this.showSubsessionsPicked = true;
    cx.notify();
    this.runMutation("set-show-subsessions", [String(next)], cx, { silent: true });
  }

  clearSearch(cx) {
    this.query = "";
    this.searchInput.set_value("");
    cx.notify();
  }

  runMutation(cmd, positionals, cx, { onSuccess, silent = false } = {}) {
    if (checking() || this.closed) return;
    this.stateSeq++;
    const prev = this.mutationQueue;
    let release;
    this.mutationQueue = new Promise((resolve) => { release = resolve; });
    cx.spawn(async (innerCx) => {
      try {
        await prev;
        if (this.closed) return;
        const res = await this.runCli(cmd, positionals);
        if (this.closed) return;
        if (res.ok) {
          this.stateSeq++;
          if (res.data?.state) this.storeState = res.data.state;
          if (onSuccess) onSuccess(res.data, innerCx);
          try { innerCx.notify(); } catch {}
        } else if (!silent) {
          notify({ title: "Session action failed", body: res.error, level: "error" });
        }
      } finally {
        release();
      }
    });
  }

  togglePin(session, cx) {
    this.openMenuKey = null;
    this.folderPickerKey = null;
    if (session.pinned) {
      this.runMutation("unpin", [session.key], cx);
      if (session.liveKey && session.liveKey !== session.key) {
        this.runMutation("unpin", [session.liveKey], cx);
      }
      if (session.isLive && session.address && session.herdrPinned) {
        run("terminal.pin", { terminal: session.address, pinned: false });
      }
    } else {
      this.runMutation("pin", [session.key], cx);
    }
    cx.notify();
  }

  toggleFolder(folderId, cx) {
    this.storeState = {
      ...this.storeState,
      folders: (this.storeState.folders ?? []).map((f) =>
        f.id === folderId ? { ...f, collapsed: !f.collapsed } : f,
      ),
    };
    cx.notify();
    this.runMutation("folder-toggle", [folderId], cx);
  }

  moveToFolder(sessionKey, folderId, cx) {
    this.openMenuKey = null;
    this.folderPickerKey = null;
    const positionals = folderId ? [sessionKey, folderId] : [sessionKey];
    this.runMutation("folder-move", positionals, cx);
    cx.notify();
  }

  startCreateFolder(sessionKey, cx) {
    this.openMenuKey = null;
    this.folderPickerKey = null;
    this.creatingFolderForKey = sessionKey;
    this.folderInput.set_value("");
    cx.notify();
    this.folderInput.focus();
  }

  commitNewFolder(cx) {
    const name = this.folderInput.value().trim();
    const targetKey = this.creatingFolderForKey;
    this.creatingFolderForKey = null;
    if (!name) {
      cx.notify();
      return;
    }
    this.runMutation("folder-create", [name], cx, {
      onSuccess: (data, innerCx) => {
        const folderId = data?.folder?.id;
        if (folderId && targetKey) {
          this.runMutation("folder-move", [targetKey, folderId], innerCx);
        }
      },
    });
    cx.notify();
  }

  startRename(session, cx) {
    this.openMenuKey = null;
    this.folderPickerKey = null;
    this.renamingKey = session.key;
    this.renameInput.set_value(session.title || "");
    cx.notify();
    this.renameInput.focus();
  }

  commitRename(cx) {
    const key = this.renamingKey;
    if (!key) return;
    const title = this.renameInput.value().trim();
    this.renamingKey = null;
    cx.notify();
    this.runMutation("rename", [key, title], cx);
  }

  hideSession(session, cx) {
    this.openMenuKey = null;
    this.folderPickerKey = null;
    this.undoHidden = { key: session.key, title: session.title };
    this.runMutation("hide", [session.key], cx);
    cx.notify();

    const hiddenKey = session.key;
    cx.timer.after(8000, (cx) => {
      if (this.undoHidden?.key === hiddenKey) {
        this.undoHidden = null;
        cx.notify();
      }
    });
  }

  undoHide(cx) {
    const item = this.undoHidden;
    if (!item) return;
    this.undoHidden = null;
    this.runMutation("unhide", [item.key], cx);
    cx.notify();
  }

  pickDefaultFolder(cx) {
    this.spacesMenuOpen = false;
    cx.notify();
    if (checking()) return;
    cx.spawn(async (innerCx) => {
      try {
        const chosen = await pickFolder({ prompt: "Set Default Folder" });
        if (this.closed || !chosen) return;
        this.runMutation("set-default-folder", [chosen], innerCx, {
          silent: true,
          onSuccess: (_data, c) => this.refresh(c, { silent: true }),
        });
      } catch {}
    });
  }

  toggleHelpers(address, currentlyFolded, cx) {
    const choices = readJsonStorage(STORAGE_HELPERS, {});
    choices[address] = !currentlyFolded;
    if (!checking()) writeJsonStorage(STORAGE_HELPERS, choices);
    cx.notify();
  }

  renderSpacesPopover(c) {
    const { t } = c;
    const allSpaces = spaces();
    const defLabel = tildePath(this.defaultFolder(), home()) || "~/Documents";

    const trigger = h_flex()
      .id("sessions-spaces-trigger")
      .w(28)
      .h(32)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(8)
      .text_color(this.spacesMenuOpen ? t.foreground : t.dim)
      .when(this.spacesMenuOpen, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .cursor_pointer()
      .tooltip("Spaces and default folder")
      .child(modIcon("layers", 14));

    const content = v_flex()
      .w(210)
      .p(4)
      .gap(1)
      .rounded(9)
      .bg(c.pop)
      .border_1()
      .border_color(c.ctrlBorder)
      .shadow_md()
      .child(
        div()
          .px(8)
          .py(4)
          .text_size(11)
          .font_semibold()
          .text_color(t.dim)
          .child("Default folder & spaces"),
      )
      .child(
        h_flex()
          .id("sessions-default-folder-opt")
          .h(27)
          .px(8)
          .gap(7)
          .rounded(6)
          .items_center()
          .justify_between()
          .text_size(12)
          .text_color(t.foreground)
          .hover((s) => s.bg(t.selected))
          .cursor_pointer()
          .on_click((_e, cx) => this.pickDefaultFolder(cx))
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(6)
              .items_center()
              .child(modIcon("folder", 12, t.muted))
              .child(div().truncate().child(defLabel)),
          )
          .child(div().flex_none().font_family(c.monoFont).text_size(10.5).text_color(t.dim).child("default")),
      )
      .when(allSpaces.length > 0, (el) =>
        el
          .child(div().h(1).mx(4).my(3).bg(t.border))
          .children(
            allSpaces.map((sp) =>
              h_flex()
                .id(`sessions-space-${safeId(sp.id)}`)
                .h(27)
                .px(8)
                .gap(7)
                .rounded(6)
                .items_center()
                .justify_between()
                .text_size(12)
                .text_color(t.foreground)
                .when(sp.active, (row) => row.bg(t.selected))
                .hover((s) => s.bg(t.selected))
                .cursor_pointer()
                .on_click((_e, cx) => {
                  this.spacesMenuOpen = false;
                  run("space.select", { id: sp.id });
                  cx.notify();
                })
                .child(
                  h_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(7)
                    .items_center()
                    .child(
                      div()
                        .size(7)
                        .flex_none()
                        .rounded_full()
                        .bg(sp.status === "blocked" ? t.blocked : sp.status === "working" ? t.working : sp.active ? c.accent : t.dim),
                    )
                    .child(div().truncate().child(sp.name || "Space")),
                )
                .when((sp.tabs?.length ?? 0) > 0, (row) =>
                  row.child(
                    div()
                      .flex_none()
                      .font_family(c.monoFont)
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(`${sp.tabs.length}`),
                  ),
                ),
            ),
          ),
      )
      .child(div().h(1).mx(4).my(3).bg(t.border))
      .child(
        h_flex()
          .id("sessions-new-space-opt")
          .h(27)
          .px(8)
          .gap(7)
          .rounded(6)
          .items_center()
          .text_size(12)
          .text_color(t.foreground)
          .hover((s) => s.bg(t.selected))
          .cursor_pointer()
          .on_click((_e, cx) => {
            this.spacesMenuOpen = false;
            run("space.new");
            cx.notify();
          })
          .child(modIcon("plus", 12, t.muted))
          .child("New space"),
      );

    return Popover.new("sessions-spaces-popover")
      .anchor("top_right")
      .open(this.spacesMenuOpen)
      .on_open_change((open, cx) => {
        this.spacesMenuOpen = open;
        cx.notify();
      })
      .trigger(trigger)
      .when(this.spacesMenuOpen, (el) => el.content(content));
  }

  renderFilterPopover(c, view) {
    const { t } = c;
    const label = view.filter === "active" ? "Active" : view.filter === "closed" ? "Closed" : "All";
    const highlighted = view.filter !== "active" || Boolean(view.showSubsessions) || this.filterMenuOpen;

    const trigger = h_flex()
      .id("sessions-filter-trigger")
      .h(22)
      .px(6)
      .gap(4)
      .flex_none()
      .items_center()
      .rounded(5)
      .text_size(11)
      .font_medium()
      .text_color(highlighted ? t.foreground : t.dim)
      .when(highlighted, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .cursor_pointer()
      .tooltip("Filter sessions (Active / All / Closed)")
      .child(modIcon("filter", 11))
      .child(label);

    const opt = (id, mode, title, count = null) => {
      const selected = view.filter === mode;
      return h_flex()
        .id(id)
        .h(28)
        .px(8)
        .rounded(6)
        .items_center()
        .justify_between()
        .text_size(12)
        .text_color(t.foreground)
        .when(selected, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.selected))
        .cursor_pointer()
        .on_click((_e, cx) => this.setFilter(mode, cx))
        .child(
          h_flex()
            .gap(5)
            .items_center()
            .child(title)
            .when(count !== null, (el) =>
              el.child(div().text_size(11).text_color(t.dim).child(String(count))),
            ),
        )
        .when(selected, (el) => el.child(modIcon("check", 12, c.accent)));
    };

    const content = v_flex()
      .w(188)
      .p(4)
      .gap(1)
      .rounded(9)
      .bg(c.pop)
      .border_1()
      .border_color(c.ctrlBorder)
      .shadow_md()
      .child(opt("filter-opt-active", "active", "Active", view.liveCount))
      .child(opt("filter-opt-all", "all", "All", null))
      .child(opt("filter-opt-closed", "closed", "Closed", view.closedCount))
      .child(div().h(1).mx(4).my(3).bg(t.border))
      .child(
        h_flex()
          .id("filter-opt-subsessions")
          .h(28)
          .px(8)
          .rounded(6)
          .items_center()
          .justify_between()
          .text_size(12)
          .text_color(t.foreground)
          .when(Boolean(view.showSubsessions), (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.selected))
          .cursor_pointer()
          .on_click((_e, cx) => this.toggleShowSubsessions(cx))
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .child("Show subsessions")
              .when((view.hiddenSubsessionCount ?? 0) > 0, (el) =>
                el.child(div().text_size(11).text_color(t.dim).child(String(view.hiddenSubsessionCount))),
              ),
          )
          .when(Boolean(view.showSubsessions), (el) => el.child(modIcon("check", 12, c.accent))),
      );

    return Popover.new("sessions-filter-popover")
      .anchor("top_right")
      .open(this.filterMenuOpen)
      .on_open_change((open, cx) => {
        this.filterMenuOpen = open;
        cx.notify();
      })
      .trigger(trigger)
      .when(this.filterMenuOpen, (el) => el.content(content));
  }

  renderRowMenu(c, session) {
    const { t } = c;
    const sid = safeId(session.key);
    const isOpen = this.openMenuKey === session.key;
    const folders = this.storeState?.folders ?? [];
    const showingFolders = this.folderPickerKey === session.key;

    const trigger = h_flex()
      .id(`row-menu-btn-${sid}`)
      .size(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(isOpen ? t.foreground : t.dim)
      .when(isOpen, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .cursor_pointer()
      .tooltip("Session actions")
      .child(modIcon("more-horizontal", 13));

    const menuItem = (id, iconName, text, onClick, opts = {}) =>
      h_flex()
        .id(id)
        .h(27)
        .px(8)
        .gap(8)
        .rounded(6)
        .items_center()
        .text_size(12)
        .text_color(opts.danger ? c.err : t.foreground)
        .hover((s) => s.bg(t.selected))
        .cursor_pointer()
        .on_click((e, cx) => {
          cx.stop_propagation();
          onClick(e, cx);
        })
        .child(modIcon(iconName, 13, opts.danger ? c.err : t.muted))
        .child(div().flex_1().min_w(0).truncate().child(text))
        .when(Boolean(opts.rightIcon), (el) => el.child(modIcon(opts.rightIcon, 11, t.dim)));

    const content = v_flex()
      .w(196)
      .p(4)
      .gap(1)
      .rounded(9)
      .bg(c.pop)
      .border_1()
      .border_color(c.ctrlBorder)
      .shadow_md()
      .when(!session.isLive, (el) =>
        el.child(
          menuItem(`mi-resume-${sid}`, "play", "Resume session", (_e, cx) => {
            this.openMenuKey = null;
            this.resumeSession(session, cx);
          }),
        ),
      )
      .child(
        menuItem(
          `mi-pin-${sid}`,
          session.pinned ? "pin-off" : "pin",
          session.pinned ? "Unpin" : "Pin",
          (_e, cx) => this.togglePin(session, cx),
        ),
      )
      .child(
        menuItem(
          `mi-folder-${sid}`,
          "folder",
          "Move to folder",
          (_e, cx) => {
            this.folderPickerKey = showingFolders ? null : session.key;
            cx.notify();
          },
          { rightIcon: showingFolders ? "chevron-down" : "chevron-right" },
        ),
      )
      .when(showingFolders, (el) =>
        el.child(
          v_flex()
            .pl(12)
            .py(2)
            .gap(1)
            .children(
              folders.map((f) =>
                h_flex()
                  .id(`mi-fld-${sid}-${safeId(f.id)}`)
                  .h(25)
                  .px(8)
                  .gap(6)
                  .rounded(5)
                  .items_center()
                  .justify_between()
                  .text_size(11.5)
                  .text_color(t.foreground)
                  .hover((s) => s.bg(t.selected))
                  .cursor_pointer()
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.moveToFolder(session.key, f.id, cx);
                  })
                  .child(div().truncate().child(f.name))
                  .when(session.folderId === f.id, (r) => r.child(modIcon("check", 11, c.accent))),
              ),
            )
            .when(Boolean(session.folderId), (box) =>
              box.child(
                h_flex()
                  .id(`mi-fld-none-${sid}`)
                  .h(25)
                  .px(8)
                  .rounded(5)
                  .items_center()
                  .text_size(11.5)
                  .text_color(t.muted)
                  .hover((s) => s.bg(t.selected).text_color(t.foreground))
                  .cursor_pointer()
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.moveToFolder(session.key, "", cx);
                  })
                  .child("Remove from folder"),
              ),
            )
            .child(
              h_flex()
                .id(`mi-fld-new-${sid}`)
                .h(25)
                .px(8)
                .gap(6)
                .rounded(5)
                .items_center()
                .text_size(11.5)
                .text_color(c.accent)
                .hover((s) => s.bg(t.selected))
                .cursor_pointer()
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.startCreateFolder(session.key, cx);
                })
                .child(modIcon("plus", 11, c.accent))
                .child("New folder..."),
            ),
        ),
      )
      .child(
        menuItem(`mi-rename-${sid}`, "edit", "Rename session", (_e, cx) =>
          this.startRename(session, cx),
        ),
      )
      .when(!session.isLive, (el) =>
        el
          .child(div().h(1).mx(4).my(3).bg(t.border))
          .child(
            menuItem(
              `mi-hide-${sid}`,
              "eye-off",
              "Hide from history",
              (_e, cx) => this.hideSession(session, cx),
              { danger: true },
            ),
          ),
      );

    return Popover.new(`row-menu-pop-${sid}`)
      .anchor("top_right")
      .open(isOpen)
      .on_open_change((open, cx) => {
        this.openMenuKey = open ? session.key : null;
        if (!open) this.folderPickerKey = null;
        cx.notify();
      })
      .trigger(trigger)
      .when(isOpen, (el) => el.content(content));
  }

  renderInlineRename(c) {
    const { t } = c;
    return h_flex()
      .id("sessions-inline-rename")
      .h(30)
      .px(6)
      .gap(4)
      .rounded(7)
      .bg(t.surface)
      .border_1()
      .border_color(c.accent)
      .items_center()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(
        div()
          .flex_1()
          .min_w(0)
          .h(24)
          .child(
            Input.new(this.renameInput)
              .h_full()
              .px(4)
              .bg("#00000000")
              .border_0()
              .text_size(12.5)
              .text_color(t.foreground),
          ),
      )
      .child(
        h_flex()
          .id("sessions-rename-save")
          .size(20)
          .rounded(4)
          .items_center()
          .justify_center()
          .text_color(c.accent)
          .hover((s) => s.bg(t.selected))
          .cursor_pointer()
          .tooltip("Save name")
          .on_click((_e, cx) => this.commitRename(cx))
          .child(modIcon("check", 12, c.accent)),
      )
      .child(
        h_flex()
          .id("sessions-rename-cancel")
          .size(20)
          .rounded(4)
          .items_center()
          .justify_center()
          .text_color(t.dim)
          .hover((s) => s.bg(t.selected).text_color(t.foreground))
          .cursor_pointer()
          .tooltip("Cancel")
          .on_click((_e, cx) => {
            this.renamingKey = null;
            cx.notify();
          })
          .child(modIcon("x", 12)),
      );
  }

  renderInlineNewFolder(c) {
    const { t } = c;
    return h_flex()
      .id("sessions-inline-new-folder")
      .h(30)
      .mx(2)
      .my(2)
      .px(6)
      .gap(5)
      .rounded(7)
      .bg(t.surface)
      .border_1()
      .border_color(c.accent)
      .items_center()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(modIcon("folder", 12, t.dim))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .h(24)
          .child(
            Input.new(this.folderInput)
              .h_full()
              .px(4)
              .bg("#00000000")
              .border_0()
              .text_size(12)
              .text_color(t.foreground),
          ),
      )
      .child(
        h_flex()
          .id("sessions-folder-save")
          .size(20)
          .rounded(4)
          .items_center()
          .justify_center()
          .text_color(c.accent)
          .hover((s) => s.bg(t.selected))
          .cursor_pointer()
          .on_click((_e, cx) => this.commitNewFolder(cx))
          .child(modIcon("check", 12, c.accent)),
      )
      .child(
        h_flex()
          .id("sessions-folder-cancel")
          .size(20)
          .rounded(4)
          .items_center()
          .justify_center()
          .text_color(t.dim)
          .hover((s) => s.bg(t.selected).text_color(t.foreground))
          .cursor_pointer()
          .on_click((_e, cx) => {
            this.creatingFolderForKey = null;
            cx.notify();
          })
          .child(modIcon("x", 12)),
      );
  }

  renderRecoveryCard(c, session) {
    const { t } = c;
    const rec = this.recovery;
    if (!rec || rec.sessionKey !== session.key) return null;
    const missingShort = tildePath(rec.missingCwd, home()) || rec.missingCwd;
    const fallbackShort = tildePath(rec.fallbackCwd, home()) || "~/Documents";

    return v_flex()
      .id(`recovery-card-${safeId(session.key)}`)
      .mx(4)
      .my(4)
      .p(9)
      .gap(6)
      .rounded(8)
      .bg(c.tintErr)
      .border_1()
      .border_color(c.tintErrBorder)
      .child(
        div()
          .text_size(12)
          .font_semibold()
          .text_color(t.foreground)
          .child("Folder no longer exists"),
      )
      .child(
        div()
          .text_size(11.5)
          .text_color(t.muted)
          .child(`Folder ${missingShort} was removed. Resume in ${fallbackShort} instead?`),
      )
      .child(
        h_flex()
          .gap(6)
          .mt(2)
          .items_center()
          .child(
            h_flex()
              .id(`recovery-resume-${safeId(session.key)}`)
              .h(23)
              .px(8)
              .rounded(5)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(11)
              .font_semibold()
              .items_center()
              .cursor_pointer()
              .hover((s) => s.opacity(0.9))
              .on_click((_e, cx) => this.resumeSession(session, cx, { forceDefaultFolder: true }))
              .child(`Resume in ${fallbackShort}`),
          )
          .child(
            h_flex()
              .id(`recovery-dismiss-${safeId(session.key)}`)
              .h(23)
              .px(8)
              .rounded(5)
              .bg(t.raised)
              .border_1()
              .border_color(c.ctrlBorder)
              .text_color(t.foreground)
              .text_size(11)
              .font_medium()
              .items_center()
              .cursor_pointer()
              .hover((s) => s.bg(t.selected))
              .on_click((_e, cx) => {
                this.recovery = null;
                cx.notify();
              })
              .child("Dismiss"),
          ),
      );
  }

  renderHelperSubRow(c, parentKey, helper, shownAgent, listed) {
    const { t } = c;
    const k = helper.terminal;
    const active = k.address === shownAgent;
    const pic = k.program?.icon
      ? k.program.tint
        ? svg(k.program.icon).size(13).flex_none().text_color(t.muted)
        : image(k.program.icon).size(13).flex_none()
      : null;

    return h_flex()
      .id(`helper-${safeId(parentKey)}-${safeId(k.address)}`)
      .h(26)
      .pl(24)
      .pr(8)
      .rounded(7)
      .flex_none()
      .items_center()
      .when(active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .cursor_pointer()
      .on_click(() => this.handleHelperClick(k, listed))
      .children(
        helper.lines.map((line) =>
          div()
            .self_start()
            .mt(-4)
            .w(9)
            .h(17)
            .mr(4)
            .flex_none()
            .when(Boolean(line), (el) => el.border_l(1.5).border_color(c.ctrlBorder))
            .when(line === "└" || line === "├", (el) => el.border_b(1.5).rounded_bl(6)),
        ),
      )
      .when(Boolean(pic), (el) => el.child(div().mr(6).flex_none().child(pic)))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(12)
          .text_color(active ? t.foreground : t.muted)
          .child(k.name || k.template || k.program?.name || k.address),
      )
      .child(statusMark(t, helper.status, true));
  }

  renderSessionRow(c, session, now, opts = {}) {
    if (this.renamingKey === session.key) {
      return [this.renderInlineRename(c)];
    }

    const { t } = c;
    const sid = safeId(session.key);
    const isClosed = !session.isLive;
    const isHovered = this.hoveredKey === session.key;
    const isMenuOpen = this.openMenuKey === session.key;
    const showHoverActions = isHovered || isMenuOpen;
    const isResuming = this.resumingKey === session.key;
    const hasRecovery = this.recovery?.sessionKey === session.key;
    const showFolderTag = Boolean(opts.showFolderTag && session.folderName);
    const showIcon = opts.showIcon !== false;
    const indentPl = opts.indented ? 24 : 8;
    const helpers = session.helpers ?? [];
    const helperStatus = helpers.reduce(
      (top, kid) => (urgency(kid.status) > urgency(top) ? kid.status : top),
      null,
    );

    const elapsed = session.isLive
      ? formatAge(now - (session.changedAt ?? now))
      : session.modifiedAt
        ? formatAge(now - session.modifiedAt)
        : "";

    const mainHit = h_flex()
      .id(`session-hit-${sid}`)
      .flex_1()
      .min_w(0)
      .h_full()
      .gap(7)
      .items_center()
      .cursor_pointer()
      .on_click((_e, cx) => this.handleRowClick(session, cx))
      .when(isResuming, (el) =>
        el.child(svg(SPINNER_ICON).size(13).flex_none().text_color(c.accent).spin(900)),
      )
      .when(!isResuming && hasRecovery, (el) =>
        el.child(modIcon("alert-triangle", 13, c.err)),
      )
      .when(!isResuming && !hasRecovery && showIcon, (el) =>
        el.child(providerIcon(session, opts.iconSize ?? 14, t, isClosed)),
      )
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(4)
          .items_center()
          .when(showFolderTag, (el) =>
            el
              .child(
                div()
                  .flex_none()
                  .text_size(12)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child(session.folderName),
              )
              .child(div().flex_none().text_size(12).text_color(t.dim).child("·")),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12.5)
              .text_color(
                isClosed && !showHoverActions && !hasRecovery
                  ? t.muted
                  : session.isLive && session.effectiveStatus === "idle" && !session.focused
                    ? t.muted
                    : t.foreground,
              )
              .child(session.title || "(untitled)"),
          ),
      );

    const row = h_flex()
      .id(`session-row-${sid}`)
      .h(30)
      .pl(indentPl)
      .pr(8)
      .gap(5)
      .rounded(7)
      .flex_none()
      .items_center()
      .when(session.focused || isMenuOpen || isResuming, (el) => el.bg(t.selected))
      .when(hasRecovery && !session.focused, (el) => el.bg(t.hover))
      .hover((s) => s.bg(t.hover))
      .tooltip(
        [session.title, session.cwd ? tildePath(session.cwd, home()) : null]
          .filter(Boolean)
          .join(" · "),
      )
      .on_hover((over, cx) => {
        if (over) {
          this.hoveredKey = session.key;
          cx.notify();
        } else if (this.hoveredKey === session.key) {
          this.hoveredKey = null;
          cx.notify();
        }
      })
      .child(mainHit)
      // Swarm fold chevron when helpers exist
      .when(session.isLive && helpers.length > 0, (el) =>
        el.child(
          h_flex()
            .id(`swarm-fold-${sid}`)
            .h(18)
            .px(3)
            .gap(2)
            .flex_none()
            .items_center()
            .rounded(4)
            .text_size(11)
            .text_color(session.folded ? t[helperStatus] ?? t.dim : t.dim)
            .when(!session.forced, (btn) =>
              btn
                .cursor_pointer()
                .hover((s) => s.bg(t.selected).text_color(t.foreground))
                .tooltip(session.folded ? "Show helpers" : "Hide helpers")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.toggleHelpers(session.address, session.folded, cx);
                }),
            )
            .child(modIcon(session.folded ? "chevron-right" : "chevron-down", 11))
            .when(session.folded, (btn) => btn.child(String(helpers.length))),
        ),
      )
      // Resuming label
      .when(isResuming, (el) =>
        el.child(
          div()
            .flex_none()
            .font_family(c.monoFont)
            .text_size(10.5)
            .text_color(c.accent)
            .child("Resuming"),
        ),
      )
      // Hover actions for closed rows: Resume pill + ··· menu
      .when(!isResuming && isClosed && showHoverActions, (el) =>
        el
          .child(
            h_flex()
              .id(`resume-pill-${sid}`)
              .h(18)
              .px(6)
              .flex_none()
              .items_center()
              .rounded(5)
              .bg(t.raised)
              .border_1()
              .border_color(c.ctrlBorder)
              .text_size(10.5)
              .font_medium()
              .text_color(t.foreground)
              .hover((s) => s.bg(t.selected))
              .cursor_pointer()
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.resumeSession(session, cx);
              })
              .child("Resume"),
          )
          .child(this.renderRowMenu(c, session)),
      )
      // Hover actions for live rows: ··· menu + live status mark
      .when(!isResuming && session.isLive && showHoverActions, (el) =>
        el
          .child(this.renderRowMenu(c, session))
          .child(statusMark(t, session.effectiveStatus, false)),
      )
      // Resting metadata when not hovered
      .when(!isResuming && !showHoverActions, (el) =>
        el
          .when(Boolean(session.branchCount > 0), (r) =>
            r.child(
              h_flex()
                .gap(2)
                .flex_none()
                .items_center()
                .font_family(c.monoFont)
                .text_size(11)
                .font_medium()
                .text_color(c.purple)
                .child(modIcon("git-branch", 11, c.purple))
                .child(String(session.branchCount)),
            ),
          )
          .when(
            session.isLive && (session.effectiveStatus === "working" || session.effectiveStatus === "idle") && Boolean(elapsed),
            (r) => r.child(div().flex_none().text_size(11).text_color(t.dim).child(elapsed)),
          )
          .when(session.isLive, (r) => r.child(statusMark(t, session.effectiveStatus, false))),
      );

    const out = [row];

    if (hasRecovery) {
      const card = this.renderRecoveryCard(c, session);
      if (card) out.push(card);
    }

    if (session.isLive && helpers.length > 0 && !session.folded) {
      for (const helper of helpers) {
        out.push(this.renderHelperSubRow(c, session.key, helper, opts.shownAgent, opts.listed));
      }
    }

    return out;
  }

  sectionHeader(c, id, label, { count = null, color = null, collapsible = false, open = true, onClick = null } = {}) {
    const { t } = c;
    return h_flex()
      .id(id)
      .mt(6)
      .h(24)
      .px(8)
      .gap(5)
      .flex_none()
      .items_center()
      .rounded(6)
      .text_size(11.5)
      .font_medium()
      .text_color(color ?? t.dim)
      .when(Boolean(onClick), (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(color ?? t.muted))
          .on_click(onClick),
      )
      .child(label)
      .when(count !== null && count !== undefined, (el) =>
        el.child(div().text_size(11).text_color(color ?? t.dim).opacity(0.75).child(String(count))),
      )
      .when(collapsible, (el) =>
        el.child(modIcon(open ? "chevron-down" : "chevron-right", 11, color ?? t.dim)),
      );
  }

  renderRail(c, liveSessions) {
    const { t } = c;
    return v_flex()
      .id("sessions-rail")
      .size_full()
      .min_h(0)
      .py(6)
      .gap(6)
      .items_center()
      .child(
        h_flex()
          .id("rail-new-session")
          .w(34)
          .h(30)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(7)
          .text_color(t.muted)
          .hover((s) => s.bg(t.selected).text_color(t.foreground))
          .cursor_pointer()
          .tooltip("New session")
          .on_click((_e, cx) => this.openNewSession(cx))
          .child(modIcon("plus", 15)),
      )
      .child(div().w(20).h(1).flex_none().bg(t.border))
      .child(
        v_flex()
          .id("rail-live-agents")
          .flex_1()
          .min_h(0)
          .gap(4)
          .items_center()
          .overflow_y_scrollbar()
          .mode("hover")
          .children(
            liveSessions.map((s) =>
              h_flex()
                .id(`rail-agent-${safeId(s.key)}`)
                .w(36)
                .h(28)
                .px(2)
                .gap(2)
                .flex_none()
                .items_center()
                .justify_center()
                .rounded(7)
                .when(s.focused, (el) => el.bg(t.selected))
                .hover((st) => st.bg(t.hover))
                .cursor_pointer()
                .tooltip([s.folderName || s.spaceName, s.title].filter(Boolean).join(" · "))
                .on_click(() => run("pane.focus", { pane: s.pane }))
                .child(providerIcon(s, 14, t, false))
                .child(statusMark(t, s.effectiveStatus, true)),
            ),
          ),
      );
  }

  render() {
    const c = colors();
    const { t } = c;

    const root = layout();
    const sidebarNode = findNode(root, "sidebar");
    const width = sidebarNode?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = width < NARROW_THRESHOLD;

    const now = Date.now();
    const rawAgents = agents().map((a) => ({ ...a }));
    markFocusedChat(rawAgents);
    this.trackLiveChanges(rawAgents, now);

    const helperChoices = checking() ? {} : readJsonStorage(STORAGE_HELPERS, {});
    const defaultFolded = layoutOptions()?.helpers === "folded";

    const normalized = normalizeLiveSessions({
      agents: rawAgents,
      terminals: terminals(),
      panes: panes(),
      spaces: spaces(),
      chatPanes: shared("herdr-chat.panes"),
      changedAt: this.changed,
      defaultFolder: this.defaultFolder(),
      helperChoices,
      defaultFolded,
      nowMs: now,
    });

    setAgentOrder(normalized.orderedAddresses);

    const merged = mergeLiveAndClosed({
      liveSessions: normalized.liveSessions,
      diskSessions: this.diskSessions,
      state: this.storeState,
    });

    // The chat's @ menu shows these names too. Not before the saved names are read: they would change twice.
    if (this.diskLoaded && !this.closed && !checking()) {
      const names = namesToShare(merged.live, shared(SHARED_NAMES));
      if (names) setShared(SHARED_NAMES, names);
    }

    if (narrow) {
      return this.renderRail(c, merged.live);
    }

    const view = buildSidebarSections({
      liveSessions: merged.live,
      closedSessions: merged.closed,
      state: this.storeState,
      filter: this.filter,
      showSubsessions: this.showSubsessions,
      query: this.query,
      nowMs: now,
    });

    const shownAgent = focused()?.agent ?? null;
    const hasQuery = view.query.length > 0;
    const rows = [];

    // 1. Needs you
    if (view.needsYou.length > 0) {
      const open = !this.foldedSections.has("needs-you");
      rows.push(
        this.sectionHeader(c, "sec-needs-you", "Needs you", {
          count: view.needsYou.length,
          color: t.blocked,
          onClick: (_e, cx) => {
            if (open) this.foldedSections.add("needs-you");
            else this.foldedSections.delete("needs-you");
            cx.notify();
          },
        }).mt(2),
      );
      if (open) {
        for (const s of view.needsYou) {
          rows.push(
            ...this.renderSessionRow(c, s, now, {
              showFolderTag: true,
              showIcon: true,
              shownAgent,
              listed: normalized.listed,
            }),
          );
        }
      }
    }

    // 2. Working
    if (view.working.length > 0) {
      const open = !this.foldedSections.has("working");
      rows.push(
        this.sectionHeader(c, "sec-working", "Working", {
          count: view.working.length,
          color: t.working,
          onClick: (_e, cx) => {
            if (open) this.foldedSections.add("working");
            else this.foldedSections.delete("working");
            cx.notify();
          },
        }),
      );
      if (open) {
        for (const s of view.working) {
          rows.push(
            ...this.renderSessionRow(c, s, now, {
              showFolderTag: true,
              showIcon: true,
              shownAgent,
              listed: normalized.listed,
            }),
          );
        }
      }
    }

    // Inline new-folder input when triggered from menu
    if (this.creatingFolderForKey) {
      rows.push(this.renderInlineNewFolder(c));
    }

    // 3. Pinned
    if (view.hasPinned) {
      rows.push(
        this.sectionHeader(c, "sec-pinned", "Pinned", {
          collapsible: true,
          open: this.pinnedOpen,
          onClick: (_e, cx) => {
            this.pinnedOpen = !this.pinnedOpen;
            cx.notify();
          },
        }),
      );
      if (this.pinnedOpen) {
        for (const { folder, sessions } of view.pinnedFolders) {
          const fOpen = !folder.collapsed;
          rows.push(
            h_flex()
              .id(`pinned-folder-${safeId(folder.id)}`)
              .h(28)
              .px(8)
              .gap(7)
              .rounded(7)
              .flex_none()
              .items_center()
              .hover((s) => s.bg(t.hover))
              .cursor_pointer()
              .on_click((_e, cx) => this.toggleFolder(folder.id, cx))
              .child(modIcon("code", 13, t.dim))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(12.5)
                  .font_medium()
                  .text_color(t.foreground)
                  .child(folder.name),
              )
              .child(modIcon(fOpen ? "chevron-down" : "chevron-right", 11, t.dim)),
          );
          if (fOpen) {
            for (const s of sessions) {
              rows.push(
                ...this.renderSessionRow(c, s, now, {
                  indented: true,
                  showIcon: false,
                  showFolderTag: false,
                  shownAgent,
                  listed: normalized.listed,
                }),
              );
            }
          }
        }
        for (const s of view.pinnedLoose) {
          rows.push(
            ...this.renderSessionRow(c, s, now, {
              showIcon: true,
              iconSize: 13,
              showFolderTag: false,
              shownAgent,
              listed: normalized.listed,
            }),
          );
        }
      }
    }

    // 4. Chronological history (Today, Yesterday, Dec 15...)
    for (const group of view.historyGroups) {
      const isToday = group.label === "Today";
      rows.push(
        this.sectionHeader(c, `sec-hist-${safeId(group.label)}`, group.label, {
          count: isToday || hasQuery ? group.sessions.length : null,
        }),
      );
      for (const s of group.sessions) {
        rows.push(
          ...this.renderSessionRow(c, s, now, {
            showIcon: isToday || hasQuery || s.isLive,
            iconSize: 13,
            showFolderTag: false,
            shownAgent,
            listed: normalized.listed,
          }),
        );
      }
    }

    // 5. Quiet 1-click reveal for closed sessions when viewing Active
    if (view.showClosedReveal) {
      rows.push(
        h_flex()
          .id("sessions-closed-reveal")
          .mt(10)
          .h(26)
          .px(8)
          .rounded(7)
          .flex_none()
          .items_center()
          .justify_between()
          .text_size(11.5)
          .font_medium()
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer()
          .on_click((_e, cx) => this.setFilter("all", cx))
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .child("Closed sessions")
              .child(div().text_size(11).opacity(0.75).child(String(view.closedRevealCount))),
          )
          .child(modIcon("chevron-right", 12)),
      );
    }

    // 6. Empty state
    if (view.isEmpty) {
      rows.push(
        v_flex()
          .id("sessions-empty-state")
          .px(10)
          .py(16)
          .gap(7)
          .child(
            div()
              .text_size(12.5)
              .font_medium()
              .text_color(t.foreground)
              .child(hasQuery ? `No sessions match "${view.query}"` : "No sessions yet"),
          )
          .child(
            div()
              .text_size(11.5)
              .text_color(t.muted)
              .child(
                hasQuery
                  ? "Try another title, folder name, or provider."
                  : "Click New to start a session or switch the filter to All.",
              ),
          )
          .when(hasQuery, (el) =>
            el.child(
              h_flex()
                .id("sessions-empty-clear")
                .h(24)
                .px(8)
                .rounded(5)
                .bg(t.raised)
                .border_1()
                .border_color(c.ctrlBorder)
                .text_size(11.5)
                .font_medium()
                .text_color(t.foreground)
                .items_center()
                .self_start()
                .cursor_pointer()
                .hover((s) => s.bg(t.selected))
                .on_click((_e, cx) => this.clearSearch(cx))
                .child("Clear search"),
            ),
          ),
      );
    }

    // Top 2 rows: + New pill (with tucked Spaces trigger beside it) + quiet Search & Filter row
    const topControls = v_flex()
      .flex_none()
      .px(8)
      .pt(2)
      .pb(6)
      .gap(2)
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .child(
            h_flex()
              .id("sessions-new-btn")
              .flex_1()
              .min_w(0)
              .h(32)
              .px(10)
              .gap(9)
              .rounded(8)
              .bg(t.hover)
              .hover((s) => s.bg(t.selected))
              .items_center()
              .text_color(t.foreground)
              .text_size(13)
              .font_medium()
              .cursor_pointer()
              .on_click((_e, cx) => this.openNewSession(cx))
              .child(modIcon("plus", 15))
              .child("New"),
          )
          .child(this.renderSpacesPopover(c)),
      )
      .child(
        h_flex()
          .id("sessions-search-box")
          .h(30)
          .px(8)
          .gap(6)
          .rounded(8)
          .items_center()
          .border_1()
          .border_color(this.searchFocused || hasQuery ? t.border : "#00000000")
          .bg(this.searchFocused || hasQuery ? t.surface : "#00000000")
          .when(!this.searchFocused && !hasQuery, (el) => el.hover((s) => s.bg(t.hover)))
          .child(modIcon("search", 14, this.searchFocused || hasQuery ? c.accent : t.muted))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .h(24)
              .child(
                Input.new(this.searchInput)
                  .h_full()
                  .px(2)
                  .bg("#00000000")
                  .border_0()
                  .text_size(12.5)
                  .text_color(t.foreground),
              ),
          )
          .when(hasQuery, (el) =>
            el.child(
              h_flex()
                .id("sessions-search-clear")
                .size(18)
                .flex_none()
                .items_center()
                .justify_center()
                .rounded(4)
                .text_color(t.muted)
                .hover((s) => s.bg(t.selected).text_color(t.foreground))
                .cursor_pointer()
                .tooltip("Clear search")
                .on_click((_e, cx) => this.clearSearch(cx))
                .child(modIcon("x", 12)),
            ),
          )
          .child(this.renderFilterPopover(c, view)),
      );

    return v_flex()
      .size_full()
      .min_h(0)
      .text_size(13)
      .child(topControls)
      .child(
        v_flex()
          .id("sessions-scroll-list")
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(10)
          .gap(1)
          .overflow_y_scrollbar()
          .mode("hover")
          .children(rows),
      )
      .when(Boolean(this.undoHidden), (el) =>
        el.child(
          h_flex()
            .id("sessions-undo-toast")
            .flex_none()
            .mx(8)
            .mb(8)
            .px(10)
            .py(7)
            .rounded(8)
            .bg(c.pop)
            .border_1()
            .border_color(c.ctrlBorder)
            .items_center()
            .justify_between()
            .text_size(11.5)
            .child(div().text_color(t.foreground).child("Session hidden from history"))
            .child(
              div()
                .id("sessions-undo-btn")
                .px(4)
                .text_color(c.accent)
                .font_semibold()
                .cursor_pointer()
                .hover((s) => s.underline())
                .on_click((_e, cx) => this.undoHide(cx))
                .child("Undo"),
            ),
        ),
      );
  }
}
