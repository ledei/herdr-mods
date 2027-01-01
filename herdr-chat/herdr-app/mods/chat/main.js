// chat (the herdr-chat mod): an agent (Pi, Claude Code, Codex) as a native chat in a Herdr tab. A `tab.new {mod: "chat",
// props: {chat, cwd}}` pane. It finds (or starts) the chat's herdr-chat-host in
// a herdr-core terminal whose pane sits in this tab, hidden (hostpane.js: the
// tab and the agents list show the agent's status, nothing draws the host),
// connects over TCP and renders the host's timeline. It never talks to Pi directly.
//
// Modules: connection (host life + socket), hostpane (the host's hidden pane), store (state + items), rows
// (items → timeline rows: work groups, footers, activity), timeline (own
// measured scroller), cards (rows), rich (blocks, code, diffs, output),
// composer (text, keys, the card), chrome (footer controls, statuses,
// widgets, queue, the plan strip, empty state), menus (slash/@ menus, pickers), dialogs,
// files (open in an editor), keymap (its key bindings, kept when Herdr rebuilds
// the app's keymap), debug (E2E dump).
//
// Commands (`chat.<c>`, also how E2E drives what a click does):
//   focus · toggle:<id> (an item, a group `g-…`, `code:…`) · click:<control>
//   · scroll:up|down · scroll:by:<dy> (the timeline by dy layout px: a wheel event of dy × the UI zoom pt) · hover:<itemId> · svghover:<itemId>:<k> (a diagram's ⤢ hint) · key:<k> · drop:<paths> · clear · type:<text>
//   · wheel:<dy> (the open menu or picker, as the mouse wheel does) · outside (a press outside it)
//   · shortcut:<action> (keys.default.json's actions, as their keys do)
//   controls: chip:model|thinking|permission, latest, send, stop, restart,
//   dialog:submit|cancel|choice:<id>|reason:<text>|other:<q>:<text>,
//   picker:<n>, picker:scope:<n> (its scope tabs: /resume's folder/all, /model's accounts), copy:<itemId>, edit:<itemId>, open:<itemId>, enlarge:<itemId>:<k> (the viewer: viewer.js, its own viewer:… commands),
//   enlarge:chip:<i>, chip-x:<i> (a composer image chip's thumbnail and ✕),
//   widget:<key>, status:hide|show:<key>, queue:edit|move|remove:<message id> (a queued row),
//   status:toggle-hidden, statuses (the +N popover), plan (opens or closes the plan strip's steps),
//   handoff:return|show|close|cancel (the hand-off banner), conflict:go|take

import { View, div } from "gpui-kit";
import { fps_monitor } from "gpui-fps";
import { v_flex, h_flex, Popup, SliderState } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, readTextFile, focused, hc, home, layout, nextCommand, notify, openOverlay, panes, pickFolder, props, run, settings, setShared, shared, spaces, terminals, theme, updates, window as appWindow } from "herdr";
import * as fs from "fs/promises";
import { modPanes, readDoc } from "./place.js";
import { getDoc, hideHost, locate } from "./hostpane.js";
import { SHORTCUTS, actionName, chordOf, errors as keyErrors, keyHint, loadShortcuts, shortcuts, withKey } from "./shortcuts.js";
import { keepKeys } from "./keymap.js";
import { firstKeystroke } from "./chord.js";
import { PLATFORM } from "./platform.js";
import { Connection, NotTaken, chatFlush, chatlog, readConfig, readRegistry, registeredHost, registryPath, runsHost } from "./connection.js";
import { Store } from "./store.js";
import { Timeline } from "./timeline.js";
import { lineOf, planProgress, row, samePlan, toolOutput } from "./cards.js";
import { buildRows, cardLive, defaultOpen, groupCards } from "./rows.js";
import { SPACE, space } from "./space.js";
import { branchChip, composerContextStrip, detectQuestionPrompt, emptyState, footerControls, formatQuickAnswers, planStrip, queueChips, queueLabels, rateLimitBannerState, runningTasks, shortProviderName, swarmStrip, swarmStripState, taskStrip, widgetTray } from "./chrome.js";
import { openFile } from "./files.js";
import { linkTarget, openWebUrl } from "./links.js";
import { Composer } from "./composer.js";
import { PinCard } from "./pins.js";
import { quotedQuestions } from "./pinview.js";
import { holdChatText } from "./rich.js";
import { Picker, attachmentMentionItems, hcMentionItems, menuView, slashItems, wheel as wheelMenu } from "./menus.js";
import { DialogCard } from "./dialogs.js";
import { Debug } from "./debug.js";
import { Updater, quiet } from "./update.js";
import { CodeView, OutputView, owners } from "./codeview.js";
import { Viewer, readSvgSize } from "./viewer.js";
import { TermBar } from "./termbar.js";
import { publishChatPane, unpublishChatPane, consumeStagedItems } from "./stage.js";
import { AUTO_RESUME_PROMPT, USAGE_PREFS_KEY, USAGE_REFRESH_KEY, USAGE_STATE_KEY, formatCountdown, planAutoResume } from "./auto-resume.js";
import { MAIN_DRAFT_PREFIX, SIDE_ALIVE_PREFIX, SIDE_INBOX_PREFIX, SIDE_SEED_PREFIX, buildClientBtwPrompt, buildSideChatSeed, clientBtwArgs, formatClientBtwCard } from "./btw.js";
import { DEFAULT_PROVIDER, MOD, PROVIDERS, PROVIDER_NAMES, alpha, baseName, hexId, homeRel, icon, message, monoFont, plural, providerIcon, relTime, spansText, skillsOf, uiScale, spinner, tildePath, typedText } from "./util.js";

const COL_MAX = 800;
const TIMELINE_MIN = 120; // px of chat a tall dialog card leaves on screen (its list scrolls instead)
const FAST_MS = 10_000; // how long a new chat or host is polled fast (100 ms) for its place and its host's hiding
const APP_READ_AFTER_ECHO = 380; // ms from seeing a label echo to just before the app's next read (beforeAppRead)
let VIEWS = 0;

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

// A model provider's name for the model picker's scope tabs: its id with the dashes
// out. The agent names its providers (two Claude Code logins are two providers, so an
// account is a tab); the mod names none of them.
const modelTab = (p) => p.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const MCP_CONFIG_PATHS = {
  agy: (h) => `${h}/.gemini/config/mcp_config.json`,
  claude: (h) => `${h}/.claude.json`,
  codex: (h) => `${h}/.codex/config.toml`,
};

async function pathExists(p, read = readTextFile) {
  try {
    return (await read(p)) !== null;
  } catch (e) {
    return !/no such file|enoent|os error 2\b/i.test(message(e));
  }
}

function hasMcpServer(provider, rawConfig, name) {
  if (!rawConfig) return false;
  if (provider === "codex") {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*"?${esc}"?\\s*[.\\]]`, "m").test(rawConfig);
  }
  try {
    const obj = JSON.parse(rawConfig);
    return Boolean(obj?.mcpServers && typeof obj.mcpServers === "object" && obj.mcpServers[name]);
  } catch {
    return false;
  }
}

/** Normalizes user-entered provider names/aliases to a known provider id, or null. */
export function normalizeProviderArg(raw) {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!v) return null;
  if (v === "antigravity") return "agy";
  if (v === "claude code" || v === "claude-code") return "claude";
  return PROVIDERS.includes(v) ? v : null;
}

/**
 * Inspects whether installed herdr-mods tools exist under `appHomeDir` while the
 * active CLI's MCP config is missing them.
 */
export async function detectMissingTools({ provider, appHomeDir, homeDir, readTextFile: read = readTextFile }) {
  const cfgFn = MCP_CONFIG_PATHS[provider];
  if (!cfgFn || !appHomeDir || !homeDir) {
    return { needed: false, missing: [], installed: [], provider, configPath: null, hasSetupScript: false };
  }
  const checks = [
    ["herdr-browser", `${appHomeDir}/bin/herdr-browser`],
    ["herdr-simulator", `${appHomeDir}/bin/herdr-simulator`],
    ["atelier", `${appHomeDir}/mods/atelier`],
  ];
  const installed = [];
  for (const [name, p] of checks) if (await pathExists(p, read)) installed.push(name);
  const configPath = cfgFn(homeDir);
  if (!installed.length) return { needed: false, missing: [], installed, provider, configPath, hasSetupScript: false };
  let raw = null;
  try { raw = await read(configPath); } catch {}
  const missing = installed.filter((name) => !hasMcpServer(provider, raw, name));
  const hasSetupScript = missing.length > 0 ? await pathExists(`${appHomeDir}/bin/setup-agents.mjs`, read) : false;
  return { needed: missing.length > 0, missing, installed, provider, configPath, hasSetupScript };
}

const REVIVE_MS = 1000;
const LIVE_VIEWS = Symbol.for("herdr-chat.views");
const VIEW_BUILDS = Symbol.for("herdr-chat.viewBuilds");
const VIEW_BUILD = (globalThis[VIEW_BUILDS] = (globalThis[VIEW_BUILDS] ?? 0) + 1);

export function retireOlderViews(build = VIEW_BUILD) {
  const live = globalThis[LIVE_VIEWS];
  if (!live) return 0;
  let retired = 0;
  for (const v of [...live]) {
    if ((v._build ?? 0) < build) {
      live.delete(v);
      try { v.stopTasks?.(); } catch {}
      retired++;
    }
  }
  return retired;
}
retireOlderViews(VIEW_BUILD);

const sidebarLabel = (t) => {
  // Same names as the left panel: a sub-agent shows its name; a chat shows its tab, under its space.
  const sp = spaces();
  const tabId = t.labels?.["herdr.tab"];
  const space = sp.find((x) => x.tabs.some((y) => y.id === tabId));
  const tab = space?.tabs.find((y) => y.id === tabId);
  const shown = shared("sessions-sidebar.names")?.[t.address]; // what the left panel's row says, when it is there
  return { name: (typeof shown === "string" && shown) || t.name || tab?.name || "", where: [space?.name || String(t.labels?.where ?? "").split(" / ")[0], t.name && tab?.name && tab.name !== t.name ? tab.name : null].filter(Boolean).join(" · ") };
};

export default class HerdrChat extends View {
  init(_props, cx) {
    this._build = VIEW_BUILD;
    (globalThis[LIVE_VIEWS] ??= new Set()).add(this);
    const p = props() ?? {};
    if (p.viewer) {
      // An enlarged image or diagram, opened by a chat as an overlay (viewer.js: zoom and pan).
      this.viewer = new Viewer(p.viewer, cx);
      return;
    }
    if (p.termbar) {
      // The bar over an agent's terminal a chat opened in a dialog (termbar.js).
      this.termbar = new TermBar(p.termbar, cx);
      return;
    }
    this.chat = p.chat ?? "c-unknown";
    // A sub-agent's chat (docs/dev/research/subagent-chat.md): its host is another agent's child, started
    // with `hc run` (bin/herdr-chat-subagent), and is the parent's to end. This view never starts, kills,
    // restarts, hides or moves it. `peek`: the chat as the agents list's peek dialog (no place, no
    // layout writes); `subagent`: the chat in a tab of its own (Open as tab), the host left paneless.
    this.sub = p.peek || p.subagent || null;
    this.peekMode = Boolean(p.peek);
    this.provider = p.provider ?? null; // an id of PROVIDERS; null: the registry's, else DEFAULT_PROVIDER
    this.cwd = p.cwd || null;
    this.store = new Store();
    this.timeline = new Timeline("herdr-chat-timeline", uiScale);
    this.pinCard = new PinCard(this);
    this.expanded = new Set();
    this.localBtwCards = [];
    this.full = new Map();
    this.dialog = new DialogCard((cx) => { this.debug?.mark(); cx?.notify(); }, () => this.composer.focus());
    this.picker = null;
    this.handoff = null;
    this.transcript = false;
    this.flashText = null;
    this.ops = [];
    this.logLines = [];
    this.loadingOlder = false;
    this.editorAcked = null;
    this.hover = null; // the message under the pointer (its action row shows)
    this.copiedAt = new Map(); // copy button id → when (✓ for 1.5 s)
    this.groups = new Map(); // work group id → open (the person's choice)
    this.groupAnims = new Map(); // work group id → {target, step, h} while it slides
    this.groupH = new Map(); // work group id → its cards' natural height (layout px)
    this.codeViews = new Map(); // "<item>:<block>" → {entity, props, block}: finished code blocks (codeview.js)
    this.outputViews = new Map(); // tool item id → {entity, src}: an open tool card's output (codeview.js OutputView)
    this.codeSel = new Map(); // view key ("<item>:<block>", "out:<tool id>") → its LineSelect (selection.js): the E2E's chat.codesel
    this.uid = `v${++VIEWS}`;
    owners.set(this.uid, this);
    this.svgSizes = new Map(); // image path → {w, h} | null (loading)
    this.thumbsSeen = null; // debug only: image path → [[ms, w, h]…], the boxes its thumbnail was drawn at
    this.widthPt = 0; // the chat's width as reported (window pt); `width` is in layout px
    this.homeDir = home();
    this.lastProvider = this.providerId();
    this._publishedPaneId = null;
    this.toolsNotice = null;
    this.toolsDismissed = false;
    this.dismissedQuickId = null;
    this.quickPicks = null;
    this.switchingProvider = false;
    this.installedProviders = null;
    this.autoResumeOverride = null;
    this.autoResumeEpisode = null;
    this.lastAutoResumeSec = null;
    this.contextOpen = false;
    this.unifiedOpen = false;
    this.unifiedSub = null;
    this.modelsCache = null;
    this.modelsFetching = false;
    this.folderOpen = false;
    this.runMode = this.cwd && /\/\.herdr\/worktrees\//.test(this.cwd) ? "worktree" : "local";
    this.localBaseCwd = null;
    this.worktreeBusy = false;
    this.effortOpen = false;
    this.effortDraft = null;
    this.effortSlider = null;
    this.effortSliderKey = "";
    this.effortSnapGen = 0;
    this.queueCollapsed = new Set();
    this.sideOf = p.sideOf ?? null;
    this.sideParentPane = p.sideParentPane ?? null;
    this.sideTitle = p.sideTitle ?? null;
    this.sideChatId = null;
    this.pendingSidePrompt = null;
    this.pendingSideContext = null;
    if (this.sideOf) {
      const seed = shared(`${SIDE_SEED_PREFIX}${this.chat}`);
      if (seed) {
        setShared(`${SIDE_SEED_PREFIX}${this.chat}`, null);
        if (seed.parentTitle && !this.sideTitle) this.sideTitle = seed.parentTitle;
        if (seed.parentPane && !this.sideParentPane) this.sideParentPane = seed.parentPane;
        if (seed.question && seed.prompt) this.pendingSidePrompt = seed.prompt;
        else if (seed.prompt) this.pendingSideContext = seed.prompt;
      }
    }
    this.closed = false;
    this.sweeping = false;
    this.redirectPending = false;
    this.refocusTimers = [];
    this.tickTimer = null;
    this.fastTimer = null;
    this.bootFocusTimer = null;
    this.lookupPlaceTimer = null;
    this._keysInitTask = null;
    this._updaterInitTask = null;
    this._stopKeys = null;
    this._stopCommands = null;
    this.prefs = loadPrefs();
    this.place = null; // {pane, tab, space}: this chat's own pane, from the layout document (place.js)
    this.placeFrom = null; // "doc" | "guess" (no document to read)
    this.hide = null; // the host's pane in the layout document: {terminal, pane, hidden, …} (keepHostHidden)
    this.fallback = null; // {terminal, reason, at}: the hidden flag can't be written, the pane is 0 px instead
    this.openDebug(cx);
    if (!this.peekMode) this.lookupPlace(cx);
    this.composer = new Composer(cx, {
      placeholder: `Message ${PROVIDER_NAMES[this.provider ?? DEFAULT_PROVIDER] ?? "the agent"}…`,
      onChange: (cx) => { this.markTyping(); this.updateMenu(cx); this.debug.mark(); cx.notify(); },
      onPasteOther: (cx) => this.pasteImage(cx),
      // req logs a failure. An older host has no detach_image: its chips aren't the chat's copies.
      // A paste still being saved has no file yet: pasteImage detaches the one that comes.
      onRemoveChip: (ch) => { if (ch.path) this.req("detach_image", { path: ch.path }).catch(() => {}); },
      skills: () => this.commandList().filter((c) => c.source === "skill").map((c) => ({ command: c.name, name: c.name.replace(/^skill:/, "") })),
    });
    this.conn = new Connection({
      chat: this.chat,
      cwd: this.cwd ?? home(),
      session: p.session ?? null,
      provider: this.provider,
      hostEnv: p.hostEnv ?? null,
      // Continue as chat on a top-level Pi TUI (new-chat's continueInPlace): its pid, model and thinking.
      handOver: p.afterPid ? { pid: p.afterPid, model: p.model ?? null, thinking: p.thinking ?? null } : null,
      attachOnly: Boolean(this.sub),
      place: () => this.findPlace(),
      onRecord: (rec, cx) => this.onRecord(rec, cx),
      onFlush: (cx) => { this.debug.mark(); cx.notify(); },
      onChange: (cx) => { this.debug.mark(); cx.notify(); },
      log: (m) => this.log(m),
    });
    if (!this.cwd) this.cwd = p.cwd ?? null;
    this.updater = new Updater({ sub: Boolean(this.sub), log: (m) => this.log(m) }); // a host older than the install (update.js)
    this._updaterInitTask = cx.spawn(async (cx) => {
      await this.updater.load();
      if (this.closed) return;
      try {
        const cfg = await readConfig();
        if (this.closed) return;
        const found = PROVIDERS.filter((id) => Boolean(cfg?.agent?.(id)?.command));
        if (found.length) this.installedProviders = found;
      } catch {}
      if (this.closed) return;
      this.debug.mark();
      cx.notify();
    });
    this.startTasks(cx);
    this.composer.focus();
    this.bootFocusTimer = cx.timer.after(400, () => { if (!this.closed) this.composer.focus(); });
    this.checkToolsOnBoot(cx);
    // The right-click menu's Open as a chat tab (chat-menu): straight on to the tab.
    if (this.peekMode && p.then === "tab") this.openAsTab(cx);
  }

  openDebug(cx) {
    this.debug = new Debug(cx, this.peekMode ? `${this.chat}.peek` : this.chat, () => this.dump(), () => {
      this.timeline.trace(this.debug);
      this.thumbsSeen = this.debug.trace();
    });
  }

  // What runs while the chat is open; stopTasks ends it, revive starts it again.
  startTasks(cx) {
    // Chat-scoped shortcuts (shortcuts.js): defaults, then the person's keys.json; then the
    // chat's bindings in the app's keymap, kept there when Herdr rebuilds it (keymap.js).
    this._keysInitTask = cx.spawn(async (cx) => {
      await loadShortcuts();
      if (this.closed) return;
      this._stopKeys = keepKeys(cx);
      this.keysReady = true;
      this.debug.mark();
      cx.notify();
    });
    this.conn.start(cx);
    this.commands(cx);
    // Data, not animation: where the host pane is, a TUI that finished, a
    // dialog's countdown. Cheap when nothing changed (no notify).
    this.tickTimer = cx.timer.every(400, (cx) => { if (!this.closed) this.tick(cx); });
    // A new host's pane is hidden, then labeled, in steps (keepHostHidden): until both are done the
    // steps are tried every 100 ms, not at the tick's 400, for FAST_MS after the chat opens or a new host
    // appears (then the tick goes on alone). Its own quiet and app-read waits still hold.
    this.armFastHide(cx);
  }

  // A stopped view that is drawn again is still the person's chat (seen on macOS, 22 Dec 2026: the chat stayed on
  // screen as "connected" with no link, and every send failed until Herdr restarted). So it starts again. Not within
  // REVIVE_MS of the stop: Herdr may draw a view that is going away once more.
  revive(cx) {
    if (!this.closed || Date.now() - this.closedAt < REVIVE_MS) return;
    chatlog("view revived", { chat: this.chat, stoppedFor: Date.now() - this.closedAt });
    this.closed = false;
    try {
      (globalThis[LIVE_VIEWS] ??= new Set()).add(this);
      owners.set(this.uid, this);
      this.conn = this.conn.renew();
      this.openDebug(cx);
      this.startTasks(cx);
      chatFlush(cx);
    } catch (e) {
      // The view's build was replaced: its tasks can't start, and the new build draws the chat.
      chatlog.error("view revive", e);
      this.stopTasks();
    }
  }

  armFastHide(cx) {
    this.fastUntil = Date.now() + FAST_MS;
    if (this.sub || this.peekMode || this.closed || this.fastTimer || !cx?.timer?.every) return;
    this.fastTimer = cx.timer.every(100, (cx) => {
      if (this.closed || this.sub || this.peekMode || Date.now() > this.fastUntil) {
        this.fastTimer?.cancel?.();
        this.fastTimer = null;
        return;
      }
      const term = this.conn.hostTerminal();
      if (!term || (this.hide?.terminal === term.address && this.hide.hidden === true && term.labels?.["herdr.tab"])) return;
      this.keepHostHidden(this.myPane(), cx);
    });
  }

  log(m) {
    this.logLines.push(`${new Date().toISOString().slice(11, 23)} ${m}`);
    if (this.logLines.length > 60) this.logLines.shift();
    this.debug?.mark();
  }

  // The person is typing in the composer: the side panel's focus guard reads `panel.typing`
  // (a time, fresh for 3 s), so nothing takes the focus meanwhile. At most once a second.
  markTyping() {
    const now = Date.now();
    if (now - (this.typingSharedAt ?? 0) < 1000) return;
    this.typingSharedAt = now;
    setShared("panel.typing", now);
  }

  // A pin's message: scrolled to near the top when it's in the timeline.
  revealMessage(pin, cx) {
    const want = (pin.text ?? "").trim();
    const hit = (r) => r.item && (r.item.id === pin.item || (want && (r.item.text ?? "").trim() === want));
    if (this.timeline.reveal(hit)) return cx.notify();
    this.flash(this.store.hasOlder ? "That message is further back: scroll up to load older messages" : "That message isn't in this chat's timeline any more", cx);
  }

  flash(text, cx) {
    this.flashText = text ? { text, at: Date.now() } : null;
    this.debug.mark();
    cx?.notify();
  }

  // ---- where this chat lives ---------------------------------------------------

  // This chat's pane, tab and space, or null until known. Never guessed from
  // focus (feedback row 12): lookupPlace() reads it from the layout document.
  findPlace() {
    if (!this.place) return null;
    const p = panes().find((x) => x.pane === this.place.pane);
    if (!p) {
      this.log(`place lost: pane ${this.place.pane} is gone`);
      this.place = null;
      this.placeFrom = null;
      return null;
    }
    if (p.tab !== this.place.tab) { // the pane moved to another tab: it keeps its id
      this.place.tab = p.tab;
      this.place.space = spaces().find((sp) => sp.tabs.some((x) => x.id === p.tab))?.id ?? this.place.space;
    }
    return this.place;
  }

  // Ask the core's layout document which pane has this chat's props. The
  // document may lag a new tab by a moment: tick() asks again until it knows.
  lookupPlace(cx) {
    if (this.placeLooking || Date.now() - (this.placeTried ?? 0) < (this.place ? 600 : 100)) return;
    if (this.place && this.findPlace()) return;
    this.placeLooking = true;
    this.placeTried = Date.now();
    cx.spawn(async (cx) => {
      try {
        const doc = await readDoc();
        this.docPanes = modPanes(doc, MOD);
        this.docAt = Date.now();
        const live = this.docPanes.filter((x) => x.props?.chat === this.chat).find((x) => panes().some((p) => p.pane === x.pane));
        if (live) {
          this.place = { pane: live.pane, tab: live.tab, space: live.space };
          this.placeFrom = "doc";
          this.syncPanePublish();
          this.log(`place: pane ${live.pane} in tab ${live.tab} (layout document)`);
        } else this.placeMisses = (this.placeMisses ?? 0) + 1;
      } catch (e) {
        this.placeError = message(e);
        this.placeErrors = (this.placeErrors ?? 0) + 1;
        if (this.placeErrors === 1) this.log(`layout document: ${this.placeError}`);
        if (this.placeErrors >= 3 && !this.place) this.guessPlace();
      } finally {
        this.placeLooking = false;
      }
      this.debug.mark();
      cx.notify();
      // A new tab's pane reaches the layout document a moment late: ask again soon, not at the next 400 ms tick.
      if (!this.closed && !this.place && !this.findPlace() && Date.now() < this.fastUntil) {
        this.lookupPlaceTimer?.cancel?.();
        this.lookupPlaceTimer = cx.timer.after(120, (cx) => { if (!this.closed) this.lookupPlace(cx); });
      }
    });
  }

  // No layout document (no hc on PATH?): the host's tab label, else the only chat pane.
  guessPlace() {
    const mine = panes().filter((p) => p.mod === MOD);
    const hostTab = this.conn.hostTerminal()?.labels?.["herdr.tab"];
    const pane = (hostTab && mine.find((p) => p.tab === hostTab)) || (mine.length === 1 ? mine[0] : null);
    if (!pane || String(pane.tab).includes("/")) return;
    const space = spaces().find((sp) => sp.tabs.some((x) => x.id === pane.tab))?.id;
    if (!space) return;
    this.place = { pane: pane.pane, tab: pane.tab, space };
    this.placeFrom = "guess";
    this.log(`place guessed: pane ${pane.pane} (${this.placeError})`);
  }

  // What the chat is called: the session's name, an extension's title, else
  // the first thing the person asked (trimmed), else "New chat".
  displayName() {
    const s = this.store.state;
    if (s.sessionName) return s.sessionName;
    if (s.title) return s.title;
    const first = this.store.items.find((it) => it.kind === "user" && (it.text?.trim() || skillsOf(it).length));
    if (first) {
      const line = (first.text.trim() ? first.text : typedText(first)).trim().split("\n")[0].replace(/\s+/g, " ");
      return line.length > 48 ? line.slice(0, 47).trimEnd() + "…" : line;
    }
    return "New chat";
  }

  // The Herdr tab follows the chat's name while nobody renamed it: only when
  // it's still the agent's id (the launcher's) or the name we gave it last.
  renameTab() {
    const me = this.myPane();
    const name = this.displayName();
    if (!me || name === "New chat") return;
    const tab = spaces().flatMap((sp) => sp.tabs).find((t) => t.id === me.tab);
    if (!tab || tab.name === name) return;
    const ours = PROVIDERS.includes(tab.name) || tab.name === this.tabName || !tab.named; // the launcher names it after the agent
    if (!ours) return;
    const short = name.length > 32 ? name.slice(0, 31).trimEnd() + "…" : name;
    if (tab.name === short) return;
    this.tabName = short;
    run("tab.rename", { id: me.tab, name: short });
  }

  myPane() {
    return this.place ? panes().find((p) => p.pane === this.place.pane) ?? null : null;
  }

  hostPane() {
    const term = this.conn.hostTerminal();
    return term ? panes().find((p) => p.terminal === term.address) ?? null : null;
  }

  // Zoom another pane of this tab over the rest (a hand-off's terminal, the
  // editor): one pane fills the tab. The app may not take it while focus is
  // moving, so tick() retries for a few seconds. (pane null: the chat's own.)
  zoomPane(pane, on = true) {
    this.zoomWant = { pane, on, until: Date.now() + 3000, last: 0 };
    this.applyZoom();
  }

  applyZoom() {
    const w = this.zoomWant;
    const me = this.myPane();
    if (!w || !me) return;
    if (focused()?.tab !== me.tab) return; // not while another tab shows
    const target = w.pane ? panes().find((p) => p.pane === w.pane) : me;
    if (!target || Boolean(target.zoomed) === w.on || Date.now() > w.until) {
      this.zoomWant = null;
      return;
    }
    if (Date.now() - w.last < 700) return;
    w.last = Date.now();
    run("pane.zoom", { pane: target.pane });
  }

  // The app hands the keyboard to the pane a moment after pane.focus: take
  // it into the composer (or the open picker / dialog field) then, each
  // time only while `ok()` still holds.
  refocus(cx, ok = () => true) {
    for (const t of this.refocusTimers ?? []) t?.cancel?.();
    this.refocusTimers = [
      cx.timer.after(150, () => { if (!this.closed && ok()) this.focusInput(); }),
      cx.timer.after(500, () => { if (!this.closed && ok()) this.focusInput(); }),
    ];
  }

  // The switch to this chat's tab (seen in render, on the focus change, and in
  // tick) puts the keyboard where focusInput puts it (the picker, the dialog's
  // field, else the composer, whose keys drive a menu or a card), so the person
  // can type at once. It keeps out when the window isn't active, another pane of
  // the tab has the focus, or a hand-off or the editor has the keyboard.
  focusOnShow(cx) {
    const me = this.myPane();
    const shown = Boolean(me) && focused()?.tab === me.tab;
    const entered = shown && !this.wasShown;
    this.wasShown = shown;
    if (!entered || this.peekMode || this.closed) return;
    const ours = () => Boolean(appWindow()?.active) && this.myPane()?.pane === focused()?.pane
      && !this.handoff && !this.editorTerm && this.store.state.phase !== "handoff";
    this.refocus(cx, ours);
  }

  focusInput() {
    const me = this.myPane();
    if (me && focused()?.tab !== me.tab) return; // never take the keyboard from another tab
    const d = this.store.state.dialog;
    if (this.picker) this.picker.focus();
    // The pin's words for this very question don't count: the card's field says them too.
    // After a cut-off answer a question waits for a click; its own words say that it had one.
    else if ((!this.dialog.cutOff || this.dialog.half) && !this.hasDraft() && !this.pinCard?.typing(d?.id) && d && this.dialog.field && ["input", "editor"].includes(d.method)) this.dialog.field.focus();
    else this.composer.focus();
  }

  tick(cx) {
    let changed = false;
    if (!this.peekMode && !this.findPlace()) this.lookupPlace(cx);
    this.syncPanePublish();
    if (this.syncSideChat(cx)) changed = true;
    this.consumeStageGuarded(cx);
    this.applyZoom();
    if (this.store.loaded && !this.sub && !this.sideOf) this.renameTab();
    const me = this.myPane();
    const zk = `${Boolean(me?.zoomed)}:${panes().find((p) => p.tab === me?.tab && p.zoomed)?.pane ?? ""}`;
    if (zk !== this.lastZoomed) { this.lastZoomed = zk; this.debug.mark(); } // the dump shows it
    // Layout moves only while this tab is the shown one: a chat in a
    // background tab must never pull the person over to it.
    const shown = Boolean(me) && focused()?.tab === me.tab;
    this.focusOnShow(cx);
    if (!this.sub) {
      this.keepPin();
      if (this.healHost(cx)) changed = true;
      if (this.updateTick(shown, cx)) changed = true;
      this.keepHostHidden(me, cx);
      if (this.redirectFocus(cx)) changed = true;
    }
    if (shown) this.markSeen(me, cx);
    if (this.sub && this.subKey() !== this.lastSubKey) { this.lastSubKey = this.subKey(); changed = true; } // the header bar
    // The hand-off's terminal (in its dialog): finished, back to the chat (the
    // host resumes the agent by itself).
    if (this.handoff?.terminal) {
      const t = terminals().find((x) => x.address === this.handoff.terminal);
      // terminals() learns of a new terminal a moment after hc run returns.
      if (t?.state === "live") this.handoff.seen = true;
      const gone = this.handoff.seen ? t?.state !== "live" : Date.now() - this.handoff.at > 15000;
      if (gone) this.finishHandoff(cx);
    }
    // A reopened chat in a hand-off: its TUI gone (closed while the mod was away), resume;
    // still running but never reported (the mod reloaded before it could), report it.
    if (this.store.loaded && !this.handoffChecked && Date.now() - (this.loadedAt ?? 0) > 1500) {
      this.handoffChecked = true;
      const h = this.store.state.handoff;
      const live = (a) => terminals().some((x) => x.address === a && x.state === "live");
      if (this.store.state.phase === "handoff" && h && !this.handoff) {
        const tui = h.terminal ?? terminals().find((x) => x.state === "live" && x.labels?.["herdr-chat.tui"] === this.chat)?.address ?? null;
        if (h.terminal && !live(h.terminal)) {
          this.log(`the hand-off's terminal ${h.terminal} is gone: resume`);
          this.fire("resume", {}, cx);
        } else if (tui) {
          this.log(`hand-off in ${tui}: reported again`);
          this.req("handoff_started", { terminal: tui }, cx).catch(() => {});
        }
      }
    }
    if (this.olderWanted && !this.loadingOlder && this.conn.status === "connected") this.fetchOlder(cx);
    if (this.tickAutoResume(cx)) changed = true;
    if (shown && !this.sub) this.pollSwarmIndex(cx);
    // The editor, zoomed over the tab; closed, its pane goes (and the zoom with it): back to the chat.
    if (this.editorTerm) {
      const t = terminals().find((x) => x.address === this.editorTerm.address);
      if (t?.state === "live") this.editorTerm.seen = true;
      const tp = !this.editorTerm.focused && panes().find((p) => p.terminal === this.editorTerm.address);
      if (tp && shown) { run("pane.focus", { pane: tp.pane }); this.zoomPane(tp.pane, true); this.editorTerm.focused = true; }
      if (this.editorTerm.seen ? t?.state !== "live" : Date.now() - this.editorTerm.at > 15000) {
        this.editorTerm = null;
        changed = true;
        if (shown) {
          if (me) run("pane.focus", { pane: me.pane });
          this.refocus(cx);
        }
      }
    }
    if (this.conn.status === "connected" && this.store.loaded) this.syncTheme(cx);
    if (this.svgWanted?.size) this.loadSizes(cx);
    if (Date.now() - (this.sweptAt ?? 0) > 30000) this.sweepOrphans(cx);
    // Elapsed seconds (thinking, the activity line) while Pi works: data, once a second.
    const sec = Math.floor(Date.now() / 1000);
    // The task row's elapsed seconds count on the same second, only while a task runs.
    if ((this.store.working() || this.store.state.dialog || runningTasks(this.store.state).length) && sec !== this.lastSec) { this.lastSec = sec; changed = true; }
    if (this.copiedAt.size) for (const [k, at] of this.copiedAt) if (Date.now() - at > 1500) {
      this.copiedAt.delete(k);
      changed = true;
      if (k.startsWith("code:")) this.setCodeProps(k.slice(5), null, cx);
    }
    if (this.flashText && Date.now() - this.flashText.at > 6000) { this.flashText = null; changed = true; }
    if (this.confirmClose && Date.now() - this.confirmClose > 10000) { this.confirmClose = null; changed = true; }
    if (this.store.state.dialog?.timeoutAt) changed = true;
    if (changed) { this.debug.mark(); cx.notify(); }
  }

  // ---- the host's pane ------------------------------------------------------------

  // Feedback row 12: a host that sits in another tab (labeled for it, or its
  // pane there in the layout document) is restarted in this chat's own tab,
  // on the same session (the registry keeps it). Only once the place is
  // certain (the layout document). The new host gets a new hidden pane.
  healHost(cx) {
    // The old host, shutting down, can still take a reconnect (its welcome clears
    // autoStart): once its terminal has ended, start the new one for certain.
    const hl = this.healing;
    // An old host that said bye but hangs on its way out (hosts before 0.3 waited on their clients): ended for it.
    if (hl && !hl.restarted && !hl.killed && Date.now() - hl.at > 5000 && this.conn.status !== "connected" && terminals().some((t) => t.address === hl.terminal && t.state === "live")) {
      hl.killed = true;
      this.log(`the old host ${hl.terminal} didn't end after its shutdown: killing it`);
      run("terminal.kill", { terminal: hl.terminal });
    }
    if (hl && !hl.restarted && !terminals().some((t) => t.address === hl.terminal && t.state === "live") && this.conn.status !== "connected") {
      hl.restarted = true;
      this.byeAt = null; // (its bye was ours, not another chat's)
      if (hl.freshSession && cx?.spawn) {
        this.log(`the old host ${hl.terminal} ended: clearing stale session and starting replacement`);
        cx.spawn(async () => {
          await this.clearRegistrySessionFile();
          if (!this.conn?.closed) this.conn.restart();
        });
      } else {
        this.conn.restart();
        this.log(`the old host ${hl.terminal} ended: starting its replacement`);
      }
    }
    const term = this.conn.hostTerminal();
    if (term?.parent) return false; // a sub-agent is its parent's: never restarted from here
    const label = term?.labels?.["herdr.tab"];
    const docTab = this.hide?.terminal === term?.address ? this.hide?.tab : null;
    const tab = label || docTab;
    if (!term || !tab || this.placeFrom !== "doc" || !this.place || tab === this.place.tab) return false;
    if (this.healing && Date.now() - this.healing.at < 15000) return false;
    this.healed = (this.healed ?? 0) + 1;
    this.log(`host ${term.address} sits in tab ${tab}, not this chat's ${this.place.tab}: restarting it here on the same session`);
    this.replaceHost(term, tab, cx);
    return true;
  }

  // A new host on the same session (the registry keeps it): the old one shuts
  // down (killed if it doesn't answer), and healHost starts the new one once
  // the old terminal has ended. `from`: why, for the dump (a tab, "update").
  // When `freshSession` is true (retargetCwd), autoStart stays paused until the
  // old host exits and the stale registry file is cleared.
  replaceHost(term, from, cx, { freshSession = false } = {}) {
    this.healing = { at: Date.now(), from, terminal: term.address, oldStart: this.conn.welcome?.host?.startedAt, freshSession };
    if (freshSession) this.conn.autoStart = false;
    else this.conn.restart();
    const kill = () => run("terminal.kill", { terminal: term.address });
    chatlog("replace host", { chat: this.chat, from, terminal: term.address, freshSession });
    if (this.conn.status === "connected") this.req("shutdown", {}, cx, { timeout: 5000 }).catch((e) => { chatlog.error("host shutdown (killing it)", e); chatFlush(cx); kill(); });
    else kill();
  }

  async clearRegistrySessionFile() {
    try {
      await fs.unlink(registryPath(this.chat));
    } catch {}
    if (this.conn) {
      this.conn.entry = null;
      this.conn.started = null;
    }
  }

  // The chat is in the agents list as its host's terminal, and a pin is the terminal's: it would
  // end with it. So the chat remembers its host's pin and gives it to the next host, however the
  // old one ended (an update, healHost, a crash).
  keepPin() {
    const term = this.conn.hostTerminal();
    const a = term && agents().find((x) => x.address === term.address);
    if (!a) return;
    const p = this.pin;
    if (p && p.terminal !== a.address && p.pinned && !a.pinned) {
      this.log(`host ${a.address} replaced ${p.terminal}: pinned as it was`);
      run("terminal.pin", { terminal: a.address, pinned: true });
      this.pin = { terminal: a.address, pinned: true };
      return;
    }
    if (!p || p.terminal !== a.address || p.pinned !== a.pinned) this.pin = { terminal: a.address, pinned: a.pinned };
  }

  // A replacement host is on its way (replaceHost): the old one's bye and welcome are ours.
  replacing() {
    return Boolean(this.healing && !this.healing.restarted);
  }

  // A host older than the install (update.js): restart it once the person asked and the chat is quiet
  // (asked for every chat: once it's also on screen). `shown`: this chat's tab is the one showing.
  updateTick(shown, cx) {
    if (this.conn.status !== "connected" || !this.store.loaded) return false;
    const host = this.conn.hostTerminal();
    if (!this.updater.due({ welcome: this.conn.welcome, state: this.store.state, host, replacing: this.replacing(), shown })) return false;
    if (this.conn.welcome.host?.restarts) this.restartHost(host, cx);
    else this.replaceHost(host, "update", cx);
    return true;
  }

  // The host becomes the installed one in its own terminal (host/restart.ts): nothing to end or start here,
  // the connection finds it again. Refused (the installed host doesn't run): this one simply goes on.
  restartHost(host, cx) {
    this.healing = { at: Date.now(), from: "update", terminal: host.address, oldStart: this.conn.welcome.host.startedAt, restarted: true };
    chatlog("restart host in place", { chat: this.chat, terminal: host.address });
    this.req("restart", {}, cx, { timeout: 20000 }).catch((e) => {
      if (!(e instanceof NotTaken)) return; // the link went before its answer: it is restarting
      this.updater.refused(/not done/.test(e.message));
      chatlog.error("host restart refused", e);
      chatFlush(cx);
      this.flash(`Not restarted: ${e.message}`, cx);
    });
  }

  // Feedback row 11 (docs/dev/research/split-glitch.md): the host's pane stays in
  // the chat's tab for the chat's whole life, hidden (hostpane.js), so a
  // split is one ordinary reflow and the chat stays in Herdr's agents list.
  // A new host (started without herdr.* labels) gets a hidden node, then its
  // labels; a host that shows (an older chat's, a client that dropped the
  // flag) gets the flag; a parked one (an older chat's) gets a node. The
  // document is checked when the tab's panes change, and every 5 s while
  // the tab shows (30 s when it doesn't), and written only when the tab is quiet. If the flag can't be written or
  // doesn't stick, the pane is resized to 0 px instead (fallbackHide).
  keepHostHidden(me, cx) {
    const term = this.conn.hostTerminal();
    if (!me || !term || this.placeFrom !== "doc" || !this.place) return;
    let h = this.hide;
    if (h?.terminal !== term.address) {
      h = this.hide = { terminal: term.address, at: Date.now(), pane: null, tab: null, hidden: null, checkedAt: 0, writes: [], errors: 0, stale: true };
      this.armFastHide(cx);
      this.debug.mark();
    }
    const sig = panes().filter((p) => p.tab === me.tab).map((p) => p.pane).sort().join(",");
    if (sig !== this.tabSig) { this.tabSig = sig; this.tabSigAt = Date.now(); h.stale = true; }
    // Quiet: no pane moved in this tab in the last 400 ms, and no pane or tab anywhere in the last second (see beforeAppRead).
    const world = `${spaces().flatMap((s) => s.tabs.map((t) => t.id)).join(",")}|${panes().map((p) => p.pane).join(",")}`;
    if (world !== this.worldSig) { this.worldSig = world; this.worldSigAt = Date.now(); }
    const quiet = Date.now() - (this.tabSigAt ?? 0) > 400 && Date.now() - (this.worldSigAt ?? 0) > 1000;
    // Another client can drop the flag without moving a pane: checked every 5 s while the tab shows.
    const period = focused()?.tab === me.tab ? 5000 : 30000;
    const due = h.stale || h.hidden !== true || Date.now() - h.checkedAt > period;
    if (h.busy || !quiet || !due || Date.now() - h.checkedAt < 300) return;
    h.busy = true;
    h.stale = false;
    cx.spawn(async (cx) => {
      try {
        const { value } = await getDoc();
        const at = locate(value, this.chat, term.address);
        h.checkedAt = Date.now();
        const was = h.hidden;
        h.pane = at.host?.pane ?? null;
        h.tab = at.host?.tab ?? null;
        h.hidden = at.host ? at.host.hidden : null;
        if (was !== h.hidden) this.log(`host ${term.address}: ${at.host ? `pane ${at.host.pane}${at.host.hidden ? ", hidden" : ", shown"}` : "no pane"} in the layout document`);
        // No pane of this chat in the document: closing, or not written yet. Never write then.
        if (!at.chat || at.chat.tab !== this.place.tab) return;
        if (this.fallback?.terminal === term.address) return this.fallbackHide(term, null, cx, at.host?.px);
        if (at.host && at.host.tab !== this.place.tab) return; // another tab's: healHost restarts it here
        if (!h.hidden) {
          const recent = h.writes.filter((t) => Date.now() - t < 20000);
          if (recent.length >= 3) return this.fallbackHide(term, `the hidden flag didn't stick (${recent.length} writes in 20 s)`, cx);
          // The app's own change goes first; after ~20 s of that (a mismatch inStep can't explain), write anyway.
          const r = await hideHost(this.place.tab, term.address, { force: Boolean(h.waitingSince) && Date.now() - h.waitingSince >= 20000, beforeWrite: () => this.beforeAppRead(term.address, cx) });
          if (r.did === "waiting") {
            h.waits = (h.waits ?? 0) + 1;
            h.waitingSince ??= Date.now();
            h.stale = true;
            if (Date.now() - h.waitingSince >= 20000 && !h.forceLogged) {
              h.forceLogged = true;
              this.log(`host ${term.address}: the layout document still differs from the app's tabs: writing anyway`);
            }
            return;
          }
          h.waitingSince = null;
          h.forceLogged = false;
          h.writes.push(Date.now());
          h.stale = true; // read it back
          this.log(`host ${term.address}: ${r.did === "added" ? `hidden pane ${r.pane} added` : r.did === "flagged" ? `pane ${r.pane} hidden` : `pane ${r.pane} already hidden`} (layout document)`);
          return;
        }
        h.errors = 0;
        // In the document, hidden: now its labels, so `hc ls` and every client agree where it is.
        // (A host labeled for another tab is healHost's.)
        if (!term.labels?.["herdr.tab"] && !h.labeling) {
          h.labeling = true;
          const { space, tab } = this.place;
          const r = await hc(["label", term.address, `herdr.space=${space}`, `herdr.tab=${tab}`]);
          h.labeling = false;
          if (r.code !== 0) this.log(`hc label ${term.address}: ${(r.stderr || r.stdout).trim()}`);
          else this.log(`host ${term.address}: labeled for tab ${tab}`);
        }
        // An older chat was zoomed over its host: the host hidden now, the zoom has nothing to hide.
        // (Once, while its tab shows: layout moves never happen in a background tab.)
        const mine = this.myPane();
        if (!this.unzoomed && mine && focused()?.tab === mine.tab && !this.handoff && !this.editorTerm && this.store.state.phase !== "handoff") {
          this.unzoomed = true;
          const others = panes().filter((p) => p.tab === mine.tab && p.pane !== mine.pane && p.pane !== h.pane);
          if (mine.zoomed && !others.length) { this.log("the host is hidden: the chat's zoom goes"); this.zoomPane(null, false); }
        }
      } catch (e) {
        h.errors++;
        h.error = message(e);
        this.log(`hiding the host ${term.address}: ${h.error}`);
        if (h.errors >= 3) this.fallbackHide(term, `the layout document can't be written: ${h.error}`, cx);
      } finally {
        h.busy = false;
        this.debug.mark();
        cx.notify();
      }
    });
  }

  // The app reads the layout document once per loop of its own (500 ms
  // apart). A change it makes between a write of ours and that read is lost:
  // its own write then conflicts, and it takes our document instead ("Layout
  // changed elsewhere": a tab just opened with a mod in it is gone). So the
  // write is rare (once per host), waits for a second with no tab or pane
  // moving, and lands just before the app's next read: a label written now
  // shows in terminals() when the app's loop takes it in, and the next loop
  // runs about 500 ms later. The write's process is started ahead and sends
  // at that time (hostpane.js rpc `at`), so its start-up doesn't push it
  // past the read. A host that can't take the label (it just ended) gets no write.
  async beforeAppRead(address, cx) {
    const n = String(Date.now());
    const r = await hc(["label", address, `herdr-chat.sync=${n}`]);
    if (r.code !== 0) return false;
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      if (terminals().find((t) => t.address === address)?.labels?.["herdr-chat.sync"] === n) {
        this.phased = (this.phased ?? 0) + 1;
        return Date.now() + APP_READ_AFTER_ECHO;
      }
      await cx.sleep(10);
    }
    this.unphased = (this.unphased ?? 0) + 1; // no echo: written anyway
    return null;
  }

  // The fallback (split-glitch.md §4-E): the host's pane at 0 px
  // (layout.resize, a documented command), an 8 px seam instead of a hidden
  // pane. Never parked. A host without a pane is labeled for this tab first,
  // so the app adopts it.
  fallbackHide(term, reason, cx, px = null) {
    if (reason && this.fallback?.terminal !== term.address) {
      this.fallback = { terminal: term.address, reason, at: Date.now(), resized: null, resizedAt: 0 };
      this.log(`fallback for the host ${term.address}: ${reason}`);
      chatlog("pane hide fallback", { chat: this.chat, terminal: term.address, reason });
      this.noticeFallback(reason);
    }
    const f = this.fallback;
    const pane = panes().find((p) => p.terminal === term.address);
    if (!pane) {
      if (term.labels?.["herdr.tab"] || f.labeled) return;
      f.labeled = true;
      const { space, tab } = this.place;
      cx.spawn(async () => { await hc(["label", term.address, `herdr.space=${space}`, `herdr.tab=${tab}`]); });
      return;
    }
    if (px === 0 || (f.resized === pane.pane && Date.now() - f.resizedAt < 3000)) return; // (px: what the document says)
    f.resized = pane.pane;
    f.resizedAt = Date.now();
    run("layout.resize", { id: pane.pane, px: 0 });
    this.log(`fallback: the host's pane ${pane.pane} resized to 0 px`);
  }

  // Whether the app's text marking runs across every view on screen (pins.js): Herdr 0.1.16's does, 0.1.21's
  // keeps the Pinned card's and the chat's apart. An untried or unnamed app counts as newer.
  spanningMarking() {
    let version = null;
    try { version = updates()?.app?.version ?? null; } catch {}
    const [major, minor, patch] = String(version).split(".").map(Number);
    return major === 0 && (minor < 1 || (minor === 1 && patch <= 16));
  }

  // The fallback's notice: once per Herdr version (shared, so not once per
  // chat), naming the likely cause: the hidden flag is a Herdr internal.
  noticeFallback(reason) {
    let version = null;
    try { version = updates()?.app?.version ?? null; } catch {}
    const key = "chat.hiddenPaneFallback";
    if (shared(key) === (version ?? "unknown")) return;
    setShared(key, version ?? "unknown");
    notify({
      title: "Chat",
      body: `Herdr${version ? ` ${version}` : ""} changed how panes hide; the chat uses a fallback: the agent's terminal sits in a thin seam at the tab's edge. (${reason})`,
      level: "warning",
    });
  }

  // Any route to the agent (the agents list, agent.next, a notification)
  // lands on the host's hidden pane: give the chat the focus back at once.
  // From render too (focused() changes re-render), not only the 400 ms tick.
  redirectFocus(cx) {
    const me = this.myPane();
    const host = this.hostPane();
    if (!me || !host || host.tab !== me.tab || focused()?.pane !== host.pane || this.handoff) return false;
    if (Date.now() - (this.redirectAt ?? 0) < 250) return false;
    this.redirectAt = Date.now();
    this.redirects = (this.redirects ?? 0) + 1;
    run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    return true;
  }

  // Herdr marks an agent seen only when its terminal is drawn, and the host
  // never is: while the person looks at the chat (the window active, its tab
  // shown), the host's turn is labeled seen (herdr.seen, shared by every
  // client), so "done" becomes "idle" as for any agent you look at.
  markSeen(me, cx) {
    const term = this.conn.hostTerminal();
    if (!term || term.turn == null || !appWindow()?.active || focused()?.tab !== me.tab) return;
    const key = `${term.address}:${term.turn}`;
    if (String(term.labels?.["herdr.seen"] ?? "") === String(term.turn) || this.seenSent === key) return;
    this.seenSent = key;
    cx.spawn(async () => {
      const r = await hc(["label", term.address, `herdr.seen=${term.turn}`]);
      if (r.code !== 0) { this.seenSent = null; this.log(`hc label herdr.seen: ${(r.stderr || r.stdout).trim()}`); }
    });
  }

  // A host terminal that shouldn't run, ended once two checks 30 s apart agree:
  // - an orphan: its chat has no pane any more, and it didn't end itself
  //   (host/panewatch.ts): a host from before that, one whose chat's pane closed
  //   before it ever saw it (never armed), one whose watch couldn't reach the core;
  // - a duplicate: a second host of a chat whose registry names another live
  //   host (from before a host refused to be a chat's second, host/claim.ts);
  // - the shell herdr-core restored in a host's place.
  sweepOrphans(cx) {
    if (this.closed || this.sweeping || checking()) return;
    this.sweeping = true;
    this.sweptAt = Date.now();
    cx.spawn(async () => {
      try {
        let doc;
        try { doc = await readDoc(); } catch { return; }
        if (this.closed || !doc?.spaces) return;
        this.docPanes = modPanes(doc, MOD);
        this.docAt = Date.now();
        const chats = new Set(this.docPanes.map((x) => x.props?.chat).filter(Boolean));
        const registries = new Map(); // chat → its registry entry, read once per sweep
        const toEnd = new Map(); // terminal → why it goes
        for (const t of terminals()) {
          const chat = t.labels?.["herdr-chat.chat"];
          if (t.state !== "live" || !chat) continue;
          // A sub-agent (a parent, or the launcher's role=subagent) has no pane by design and is its parent's.
          if (runsHost(t) && (t.parent || t.labels?.["herdr-chat.role"] !== "host")) continue;
          let why = null;
          if (!runsHost(t)) why = `${t.address} is a shell restored in chat ${chat}'s host's place`;
          else if (!chats.has(chat)) why = `orphan host ${t.address} (chat ${chat} has no pane)`;
          else {
            if (!registries.has(chat)) registries.set(chat, await readRegistry(chat));
            if (this.closed) return;
            const host = registeredHost(registries.get(chat));
            if (host && host.address !== t.address) why = `${t.address} is a second host of chat ${chat} (its registry names ${host.address})`;
          }
          if (!why) continue;
          toEnd.set(t.address, why);
          if (this.orphans?.get(t.address) !== why) continue;
          this.log(`${why}: ending it`);
          run("terminal.kill", { terminal: t.address });
        }
        this.orphans = toEnd;
        // The host removes the attachments of chats closed while their host was down (protocol.md
        // "Attachments"). An older host has no sweep_attachments: req logs it.
        if (this.conn?.status === "connected") this.req("sweep_attachments", { open: [...chats] }).catch(() => {});
      } finally {
        this.sweeping = false;
      }
    });
  }

  // ---- records ------------------------------------------------------------------

  // The Pinned card took or gave back the marking (pins.js marking): the cached text views draw again.
  redrawText(cx) {
    for (const v of this.codeViews.values()) if (v.props.markdown != null) cx.notify(v.entity);
  }

  // Finished code blocks become retained views (codeview.js): made here, in
  // the record handler (never in render), updated when their props change.
  syncCode(cx) {
    const seen = new Set();
    const items = this.store.items;
    for (let i = Math.max(0, items.length - 400); i < items.length; i++) {
      const it = items[i];
      if (it.kind !== "assistant" || !it.blocks?.length) continue;
      const last = it.blocks.length - 1;
      it.blocks.forEach((b, k) => {
        // Markdown: once the stream moved past it. Code: once its fence closed.
        if (b.type === "markdown" ? it.streaming && k === last : b.type !== "code" || b.open) return;
        const key = `${it.id}:${k}`;
        seen.add(key);
        this.setCodeProps(key, b, cx);
      });
    }
    for (const [k, v] of this.codeViews) if (!seen.has(k)) { v.entity.release(); this.codeViews.delete(k); this.codeSel.delete(k); }
  }

  // An open tool card's output is a retained view (codeview.js OutputView), so a
  // selection in it lives across renders: made for each open card here (never in
  // render), its props updated when the item or its full output changes, and
  // released once the card closes or the item goes.
  syncOutputs(cx) {
    const seen = new Set();
    for (const id of this.expanded) {
      const it = this.store.get(id);
      if (it?.kind !== "tool") continue;
      const full = this.full.get(id);
      const cur = this.outputViews.get(id);
      if (cur && cur.src.it === it && cur.src.full === full) { seen.add(id); continue; }
      const o = toolOutput(it, full);
      if (!o) continue;
      const props = { owner: this.uid, key: `out:${id}`, ...o };
      if (cur) {
        cur.src = { it, full };
        cur.entity.set_props(props);
      } else if (cx?.new) this.outputViews.set(id, { entity: cx.new(OutputView, props), src: { it, full } });
      else continue;
      seen.add(id);
    }
    for (const [id, v] of this.outputViews) if (!seen.has(id)) { v.entity.release(); this.outputViews.delete(id); this.codeSel.delete(`out:${id}`); }
  }

  setCodeProps(key, b, cx) {
    const cur = this.codeViews.get(key);
    const block = b ?? cur?.block;
    if (!block) return;
    const props = block.type === "markdown" ? { owner: this.uid, key, markdown: block.text ?? "", id: `md-${key.replace(":", "-")}` }
      : { owner: this.uid, key, lang: block.lang ?? null, code: block.code ?? "", lines: block.lines ?? null,
        full: this.expanded.has(`code:${key}`), copied: this.copiedAt.has(`code:${key}`) };
    if (!cur) {
      if (!cx?.new) return;
      this.codeViews.set(key, { entity: cx.new(CodeView, props), props, block });
      return;
    }
    const p = cur.props;
    if (p.markdown === props.markdown && p.code === props.code && p.lang === props.lang && p.full === props.full && p.copied === props.copied && (p.lines?.length ?? 0) === (props.lines?.length ?? 0)) return;
    cur.props = props;
    cur.block = block;
    cur.entity.set_props(props);
  }

  // set_theme (protocol v2): the colors the host draws mermaid SVGs with.
  // After each connect, and whenever theme() changes.
  syncTheme(cx) {
    const t = theme();
    const colors = { background: t.background, foreground: t.foreground, muted: t.muted, border: t.border, accent: t.accent };
    for (let i = 0; i < 16; i++) colors[`ansi${i}`] = t[`ansi${i}`];
    const dark = Boolean(settings()?.dark ?? true);
    const key = `${this.conn.connects}:${JSON.stringify(colors)}:${dark}`;
    if (key === this.themeSent) return;
    this.themeSent = key;
    this.req("set_theme", { colors, dark }, cx).then(() => { this.themeOk = true; }, () => { this.themeOk = false; });
  }

  onRecord(rec, cx) {
    if (rec.t === "welcome") {
      cx.spawn(async (cx) => {
        const note = await this.updater.onWelcome(rec, this.healing?.oldStart, cx);
        if (note) this.flash(note, cx);
        this.debug.mark();
        cx.notify();
      });
    } else if (rec.t === "snapshot") {
      this.store.snapshot(rec);
      this.loadedAt = Date.now();
      if (!this.cwd) this.cwd = this.store.state.cwd;
      this.full.clear();
      this.afterState(cx);
      this.syncCode(cx);
      this.syncOutputs(cx);
    } else if (rec.t === "patch") {
      if (!this.store.patch(rec)) {
        this.log(`seq gap at ${rec.seq} (had ${this.store.seq}): resync`);
        this.conn.resync();
        return;
      }
      if (rec.state) this.afterState(cx);
      // A delta that only ends the stream (`streaming: false`) carries no blocks: its last markdown chunk is new to syncCode too.
      if (rec.upsert?.some((it) => it.kind === "assistant" && (it.blocks || "blocksFrom" in it || "streaming" in it))) this.syncCode(cx);
      if (this.outputViews.size || rec.upsert?.some((it) => this.expanded.has(it.id))) this.syncOutputs(cx);
    } else if (rec.t === "toast") {
      notify({ title: this.providerName(), body: rec.text, level: rec.level === "warning" ? "warning" : rec.level === "error" ? "error" : "info" });
      this.log(`toast ${rec.level}: ${rec.text}`);
    } else if (rec.t === "bye") {
      this.log(`bye: ${rec.reason}`);
      // Closed on purpose: another chat took the session over (not our own replaceHost).
      if (rec.reason === "shutdown" && !this.replacing()) this.byeAt = Date.now();
    }
  }

  afterState(cx) {
    const s = this.store.state;
    this.syncProviderChange(cx);
    this.syncPanePublish();
    this.syncSideChat(cx);
    // A permission or questions card leaves the keyboard in the composer
    // (number keys, Enter and Esc answer while it's empty).
    const dialogChanged = this.syncDialog();
    if (dialogChanged && s.dialog?.method === "questions") this.timeline.toBottom();
    this.composer.dialogKeys = s.dialog?.method === "select" || s.dialog?.method === "confirm";
    this.composer.askCard = s.dialog?.method === "permission" || s.dialog?.method === "questions" ? s.dialog.method : null;
    if (s.editorText != null && s.editorText !== this.editorAcked) {
      // The host piles up text until it is acknowledged: only what this view hasn't added yet goes in.
      const added = this.editorAcked && s.editorText.startsWith(`${this.editorAcked}\n\n`) ? s.editorText.slice(this.editorAcked.length + 2) : s.editorText;
      this.editorAcked = s.editorText;
      this.toComposer(added);
      this.req("ack_editor_text", {}, cx);
    } else if (s.editorText == null) this.editorAcked = null;
    if (this.composer.menu?.kind === "slash") this.updateMenu(cx);
    // The strip's steps stay open while the same plan is on, not for the next one.
    if (!samePlan(this.planShown, s.plan)) this.planOpen = false;
    if (!runningTasks(s).length) this.tasksOpen = false;
    this.planShown = s.plan;
  }

  // The pin's questions have their fields before anything draws them, and the card in the chat takes a kept
  // question's: the same words in both places. True when the card shows another dialog.
  syncDialog() {
    this.pinCard.questions.sync();
    const q = this.keptQuestion();
    return this.dialog.sync(this.store.state.dialog, q ? this.pinCard.questions.form(q) : null,
      { pin: this.pinCard.typing(), draft: this.hasDraft() });
  }

  // A half-written message. Not whether the composer has the keyboard: a window in the background has none.
  hasDraft() {
    return Boolean(this.composer?.value.trim());
  }

  // The dialog as a question the pin keeps, or null: a permission card, an older host, a pins file that can't be
  // written.
  keptQuestion(d = this.store.state.dialog) {
    return d && d.method !== "permission" ? this.pinCard.questions.list?.find((q) => q.id === d.id) ?? null : null;
  }

  // The dialogs behind the card in the chat: not the questions closed there.
  pendingDialogs() {
    return this.store.state.dialogsPending - (this.pinCard.questions.list ?? []).filter((q) => q.closed && q.state === "waiting").length;
  }

  // The card's part of the debug dump. A private answer is in none.
  dialogDump() {
    const d = this.store.state.dialog;
    if (!d) return null;
    const hidden = this.keptQuestion()?.private;
    return { id: d.id, method: d.method, title: d.title, value: !hidden && this.dialog.field ? this.dialog.value() : null, commandShown: this.dialog.commandShown ?? null,
      ...(hidden ? {} : this.dialog.form?.debugState()) };
  }

  // ---- ops ------------------------------------------------------------------------

  req(op, args = {}, cx, opts) {
    const at = Date.now();
    const entry = { op, at, ok: null };
    this.ops.push(entry);
    if (this.ops.length > 40) this.ops.shift();
    return this.conn.req(op, args, opts).then((data) => {
      entry.ok = true;
      entry.data = data;
      this.debug.mark();
      return data;
    }, (e) => {
      entry.ok = false;
      entry.error = message(e);
      this.log(`${op} failed: ${message(e)}`);
      this.debug.mark();
      throw e;
    });
  }

  // Run an op from an event: errors go to the flash line.
  fire(op, args, cx, then) {
    cx.spawn(async (cx) => {
      try {
        const d = await this.req(op, args, cx);
        then?.(d, cx);
      } catch (e) {
        this.flash(`${op}: ${message(e)}`, cx);
      }
      cx.notify();
    });
  }

  // Text (and image chips) handed back to the composer: a queued message taken out to edit, a send
  // the agent rejected, text the host returns (`editorText`). It goes after what is typed there,
  // never over it.
  toComposer(text, images = [], attachments = []) {
    const now = this.composer.value.replace(/\s+$/, "");
    if (text) this.composer.set(now.trim() ? `${now}\n\n${text}` : text);
    for (const im of images) this.composer.addChip(im.path, { size: im.size ?? null });
    for (const att of attachments) {
      const chips = (att.images ?? []).map((im) => this.composer.addChip(im.path, { size: im.size ?? null }));
      this.composer.addAttachment?.({ ...att, chips });
    }
    this.composer.focus();
  }

  // `mode`: "auto" (Enter: steers while the agent works) or "followUp" (Alt+Enter: after this run).
  // A follow-up taken out of its lane for editing goes back to it on Enter (its lane never changes implicitly).
  send(cx, mode = "auto") {
    // A pasted image still being saved has no file to send yet: the message waits for it, as typed.
    if (this.composer.chips.some((c) => !c.path)) return this.flash("Attaching the pasted image…", cx);
    this.dialog?.settle();
    const editing = this.editingQueued;
    if (mode === "auto" && editing?.lane === "followUp") mode = "followUp";
    this.editingQueued = null;
    // The draft as typed (its skill pills as `/skill:…`, its chips, its annotation cards), for when the send fails.
    const linked = new Set(this.composer.attachments.flatMap((a) => a.chips ?? []));
    const draft = {
      text: this.composer.value.replace(/\s+$/, ""),
      images: this.composer.chips.filter((c) => !linked.has(c)).map((c) => ({ path: c.path, size: c.size })),
      attachments: this.composer.attachments.map((a) => ({
        id: a.id,
        title: a.title,
        subtitle: a.subtitle,
        text: a.text,
        source: a.source,
        images: (a.chips ?? []).map((c) => ({ path: c.path, size: c.size })),
      })),
    };
    const text = this.composer.message().replace(/\s+$/, "");
    const images = this.composer.chips.map((c) => c.path);
    const hasMedia = Boolean(images.length || draft.attachments.length);
    if (!text.trim() && !images.length) return;
    const m = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
    // /reload on a host older than the install restarts the host, not just the agent.
    if (m?.[1] === "reload" && !hasMedia && this.updater.canRestart(this.conn.welcome)) {
      this.composer.clear();
      this.updater.want();
      const quietNow = quiet(this.store.state, this.conn.hostTerminal()?.address, this.conn.welcome?.host?.restarts);
      return this.flash(quietNow ? `Restarting on ${this.updater.label()}` : `Restarts on ${this.updater.label()} when ${this.providerName()} is done`, cx);
    }
    if (m && m[1] === "btw" && !hasMedia) {
      this.composer.clear();
      this.openSideChat(m[2].trim(), cx);
      return;
    }
    if (m && !hasMedia) {
      const cmd = this.commandList().find((c) => c.name === m[1]);
      if (cmd?.handler === "client") {
        this.composer.clear();
        this.clientCommand(m[1], m[2].trim(), cx);
        return;
      }
    }
    this.composer.clear();
    this.autoResumeEpisode = null;
    this.autoResumeOverride = null;
    this.lastAutoResumeSec = null;
    this.timeline.toBottom();
    const pendingCtx = !m && this.sideOf && this.pendingSideContext ? this.pendingSideContext : null;
    const sendText = pendingCtx ? (text ? `${pendingCtx}\n\nUser question: ${text}` : pendingCtx) : text;
    if (pendingCtx) this.pendingSideContext = null;
    // A failed send's draft goes back to the composer (a rejection after the host answered `pending`
    // comes back as `editorText` instead). A send that timed out or lost the link may have gone through
    // all the same: the draft comes back, with a warning.
    const sendTimeout = 90_000; // past the host's wait for a starting agent (2 × 30 s) and its 1.5 s for the reply
    // The pin's questions this message still answers (an answer edited back from the queue).
    const questions = /^\/\S/.test(sendText) ? [] : quotedQuestions(this.store.state.pins, editing?.questions, sendText);
    cx.spawn(async (cx) => {
      try {
        await this.req("send", { text: sendText, ...(images.length ? { images } : {}), mode, ...(questions.length ? { questions } : {}) }, cx, { timeout: sendTimeout });
      } catch (e) {
        if (pendingCtx && !this.pendingSideContext) this.pendingSideContext = pendingCtx;
        this.toComposer(draft.text, draft.images, draft.attachments);
        this.editingQueued ??= editing;
        this.flash(`send: ${message(e)}${e instanceof NotTaken ? "" : " (it may have been sent)"}`, cx);
      }
      cx.notify();
    });
  }

  abort(cx) {
    this.fire("abort", {}, cx, (d, cx) => {
      const restored = (d?.restored ?? []).filter(Boolean);
      if (restored.length) {
        const now = this.composer.value.trim();
        this.composer.set([...restored, ...(now ? [now] : [])].join("\n\n"));
      }
      this.composer.focus();
      cx.notify();
    });
  }

  syncPanePublish() {
    if (this.peekMode) return;
    const paneId = this.place?.pane ?? null;
    if (this._publishedPaneId && this._publishedPaneId !== paneId) {
      unpublishChatPane(this._publishedPaneId);
      this._publishedPaneId = null;
    }
    if (!paneId) return;
    this._publishedPaneId = paneId;
    publishChatPane(paneId, {
      chat: this.chat,
      terminal: this.conn.hostTerminal()?.address ?? null,
      provider: this.providerId(),
      name: this.displayName(),
      sessionFile: this.store.state.sessionFile ?? null,
    });
  }

  consumeStageGuarded(cx) {
    if (this._consumingStage || this.viewer || this.termbar || this.peekMode) return 0;
    this._consumingStage = true;
    try {
      return consumeStagedItems(this, cx);
    } finally {
      this._consumingStage = false;
    }
  }

  syncProviderChange(cx) {
    const cur = this.providerId();
    if (cur === this.lastProvider) return false;
    this.lastProvider = cur;
    this.toolsDismissed = false;
    this.modelsCache = null;
    this.modelsFetching = false;
    if (this.picker) this.picker = null;
    this.composer.setPlaceholder(`Message ${this.providerName()}…`);
    this.checkToolsOnBoot(cx, true);
    return true;
  }

  checkToolsOnBoot(cx, force = false) {
    if (checking() || this.sub || this.peekMode) return;
    if (this.toolsChecked && !force) return;
    this.toolsChecked = true;
    const provider = this.providerId();
    cx.spawn(async (cx) => {
      try {
        const res = await detectMissingTools({ provider, appHomeDir: appHome(), homeDir: this.homeDir, readTextFile });
        if (this.providerId() !== provider) return;
        this.toolsNotice = res.needed ? res : null;
      } catch {
        this.toolsNotice = null;
      }
      this.debug.mark();
      cx.notify();
    });
  }

  connectHerdrTools(cx) {
    const provider = this.providerId();
    const appHomeDir = appHome();
    const script = `${appHomeDir}/bin/setup-agents.mjs`;
    cx.spawn(async (cx) => {
      try {
        if (!(await pathExists(script))) {
          if (this.providerId() !== provider) return;
          this.toolsDismissed = true;
          this.flash("Herdr tools installer (setup-agents.mjs) is not installed yet", cx);
          this.debug.mark();
          cx.notify();
          return;
        }
        const cfg = await readConfig();
        const r = await exec(cfg.node || "node", [script, "install", "--only", provider, "--app-home", appHomeDir, "--real"]);
        if (this.providerId() !== provider) return;
        if (r.code !== 0) {
          this.flash(`Connect Herdr tools failed: ${(r.stderr || r.stdout || `exit ${r.code}`).trim()}`, cx);
        } else {
          this.toolsNotice = null;
          this.flash(`Connected Herdr tools for ${this.providerName()}`, cx);
        }
      } catch (e) {
        if (this.providerId() !== provider) return;
        this.flash(`Connect Herdr tools: ${message(e)}`, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  clientCommand(name, rest, cx) {
    if (name === "auto-resume") {
      const arg = rest.trim().toLowerCase();
      const cur = this.autoResumeOverride !== null ? this.autoResumeOverride : Boolean(shared(USAGE_PREFS_KEY)?.autoResume);
      const next = arg === "on" || arg === "enable" ? true : arg === "off" || arg === "disable" ? false : !cur;
      this.autoResumeOverride = next;
      this.flash(next ? "Auto-resume enabled for this chat" : "Auto-resume disabled for this chat", cx);
      cx.notify();
      return;
    }
    if (name === "agent") {
      if (!this.canSwitchProvider(cx, "/agent isn't available in a sub-agent's chat")) return;
      if (rest) {
        const parts = rest.trim().split(/\s+/);
        const continueNow = parts.includes("continue") || parts.includes("--continue");
        const targetRaw = parts.filter((x) => x !== "continue" && x !== "--continue").join(" ");
        const provider = normalizeProviderArg(targetRaw);
        if (!provider) return this.flash(`Unknown provider "${targetRaw}" (known: ${PROVIDERS.join(", ")})`, cx);
        return this.switchProvider(provider, { continueNow }, cx);
      }
      return this.openProviderPicker(cx);
    }
    if (name === "model") {
      if (rest) {
        const [provider, ...id] = rest.split("/");
        return this.fire("set_model", id.length ? { provider, modelId: id.join("/") } : { model: rest }, cx);
      }
      return this.openModelPicker(cx);
    }
    if (name === "thinking") {
      if (rest) return this.fire("set_thinking", { level: rest }, cx);
      return this.openThinkingPicker(cx);
    }
    if (name === "resume") return this.openSessionsPicker(cx);
    if (name === "fork") return this.openForkPicker(cx);
    if (name === "transcript") return this.showTranscript(cx);
    if (name === "btw") return this.openSideChat(rest, cx);
    if (name === "copy") {
      const text = this.store.lastAssistantText();
      if (text) {
        cx.write_to_clipboard(text);
        this.copied = text.length;
        this.flash("Copied the last answer", cx);
      } else this.flash("Nothing to copy yet", cx);
      return;
    }
    // The rest of the client built-ins come from the host, per provider (protocol
    // "Built-in commands per provider"): one with `argv` is a terminal utility
    // (/login, /settings…) run as it is; any other is a hand-off to the agent's
    // own TUI on this session (/tui, and /tree, /export… where the agent lists them).
    const cmd = this.store.state.commands.find((c) => c.name === name && c.handler === "client");
    if (cmd?.argv?.length) return this.startHandoff("utility", name, cx, cmd.argv, cmd.input);
    if (cmd || name === "tui") return this.startHandoff("session", name, cx, null, cmd?.input);
    this.fire("send", { text: `/${name}${rest ? " " + rest : ""}`, mode: "auto" }, cx);
  }

  /** Opens or focuses a split Side Chat pane seeded with the live session snapshot. */
  openSideChat(question, cx) {
    const q = String(question ?? "").trim();
    if (this.sideOf) {
      if (!q) return this.flash("Already in side chat", cx);
      const ctx = this.pendingSideContext;
      this.pendingSideContext = null;
      this.timeline.toBottom();
      this.fire("send", { text: ctx ? `${ctx}\n\nUser question: ${q}` : q, mode: "auto" }, cx);
      this.debug.mark();
      cx.notify();
      return;
    }
    const alive = this.sideChatId ? shared(`${SIDE_ALIVE_PREFIX}${this.sideChatId}`) : null;
    const openPanes = panes();
    const paneStillOpen = Boolean(alive && (!openPanes.length || !alive.pane || openPanes.some((x) => x.pane === alive.pane)));
    if (alive && paneStillOpen) {
      if (alive.pane) run("pane.focus", { pane: alive.pane });
      if (q) {
        const prev = shared(`${SIDE_INBOX_PREFIX}${this.sideChatId}`) ?? [];
        setShared(`${SIDE_INBOX_PREFIX}${this.sideChatId}`, [...prev, { text: q, ts: Date.now() }]);
        this.flash("Sent to side chat", cx);
      } else {
        this.flash("Focused side chat", cx);
      }
      this.debug.mark();
      cx.notify();
      return;
    }

    const sideChatId = `c-${hexId(8)}`;
    const provider = this.providerId();
    const me = this.myPane();
    const parentTitle = this.displayName() !== "New chat" ? this.displayName() : this.providerName();
    const prompt = buildSideChatSeed({
      question: q,
      provider,
      phase: this.store.state.phase,
      cwd: this.cwd || this.store.state.cwd,
      sessionName: this.store.state.sessionName,
      model: this.store.state.model,
      plan: this.store.state.plan,
      items: this.store.items,
      terms: terminals(),
    });
    setShared(`${SIDE_SEED_PREFIX}${sideChatId}`, {
      parentChat: this.chat,
      parentPane: me?.pane ?? null,
      parentTitle,
      prompt,
      question: q,
    });
    this.sideChatId = sideChatId;
    const hostEnv = props()?.hostEnv;
    run("pane.split", {
      direction: "right",
      ...(me?.pane ? { pane: me.pane } : {}),
      mod: MOD,
      props: {
        chat: sideChatId,
        provider,
        ...(this.cwd ? { cwd: this.cwd } : {}),
        sideOf: this.chat,
        sideParentPane: me?.pane ?? null,
        sideTitle: parentTitle,
        ...(hostEnv ? { hostEnv } : {}),
      },
    });
    this.flash(q ? "Opened side chat" : "Opened side chat · context ready", cx);
    this.debug.mark();
    cx.notify();
  }

  /** Syncs side-chat liveness, auto-sends queued /btw questions, and delivers drafts sent back to main. */
  syncSideChat(cx) {
    if (this.viewer || this.termbar) return false;
    let changed = false;
    if (this.sideOf) {
      const paneId = this.place?.pane ?? null;
      const prevAlive = shared(`${SIDE_ALIVE_PREFIX}${this.chat}`);
      if (!prevAlive || (paneId && prevAlive.pane !== paneId)) {
        setShared(`${SIDE_ALIVE_PREFIX}${this.chat}`, {
          chat: this.chat,
          pane: paneId,
          parentChat: this.sideOf,
          ts: Date.now(),
        });
      }
      if (this.conn?.status === "connected" && this.store.loaded) {
        if (this.pendingSidePrompt && !this.store.working()) {
          const prompt = this.pendingSidePrompt;
          this.pendingSidePrompt = null;
          this.timeline.toBottom();
          this.fire("send", { text: prompt, mode: "auto" }, cx);
          changed = true;
        }
        const inbox = shared(`${SIDE_INBOX_PREFIX}${this.chat}`);
        if (Array.isArray(inbox) && inbox.length) {
          setShared(`${SIDE_INBOX_PREFIX}${this.chat}`, null);
          for (const item of inbox) {
            let msg = String(item?.text ?? "").trim();
            if (this.pendingSideContext) {
              msg = msg ? `${this.pendingSideContext}\n\nUser question: ${msg}` : this.pendingSideContext;
              this.pendingSideContext = null;
            }
            if (msg) {
              this.timeline.toBottom();
              this.fire("send", { text: msg, mode: "auto" }, cx);
              changed = true;
            }
          }
        }
      }
    }
    const incoming = shared(`${MAIN_DRAFT_PREFIX}${this.chat}`);
    if (incoming?.text) {
      setShared(`${MAIN_DRAFT_PREFIX}${this.chat}`, null);
      this.toComposer(incoming.text);
      this.flashText = { text: "Copied from side chat. Review and press Enter.", at: Date.now() };
      changed = true;
    }
    return changed;
  }

  /** Client-side `/btw` fallback so already-running hosts answer mid-turn without queuing. */
  runClientBtw(question, cx) {
    const s = this.store.state;
    const provider = this.providerId();
    const cards = (this.localBtwCards ??= []);
    const card = {
      id: `btw-local-${Date.now()}-${cards.length}`,
      kind: "custom",
      ts: Date.now(),
      customType: "btw",
      text: formatClientBtwCard(question, null),
    };
    cards.push(card);
    this.timeline.toBottom();
    this.debug.mark();
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const cfg = await readConfig();
        const cmd = cfg.agent(provider).command || provider;
        const prompt = buildClientBtwPrompt({
          question,
          provider,
          phase: s.phase,
          cwd: this.cwd,
          sessionName: s.sessionName,
          model: s.model,
          plan: s.plan,
          items: this.store.items,
          terms: terminals(),
        });
        const args = clientBtwArgs(provider, s.model?.id ?? null, prompt);
        if (!args) {
          card.text = formatClientBtwCard(question, null, `Side questions (/btw) aren't supported for ${this.providerName()} yet.`);
        } else {
          const r = await exec(cmd, args, { cwd: this.cwd || undefined, timeout: 60_000 });
          const out = r.stdout?.trim() ?? "";
          if (r.code === 0 && out) card.text = formatClientBtwCard(question, out);
          else card.text = formatClientBtwCard(question, null, r.stderr?.trim() || (r.code === 0 ? "Empty /btw response" : `${cmd} exited with code ${r.code}`));
        }
      } catch (e) {
        card.text = formatClientBtwCard(question, null, message(e));
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // The chip shows at once, pending, while the host saves the clipboard's image (a large one takes
  // seconds), and gets its file when the host answers. Its label stays "Pasted image": the saved file's name is made up. A clipboard the host can't read at all (Linux:
  // no wl-paste or xclip, no display) answers an error that says why, shown as it is; an empty one, "no image".
  pasteImage(cx) {
    const chip = this.composer.addChip(null, { pending: true, label: "Pasted image" });
    this.debug.mark();
    cx.notify();
    this.settleChip(chip, this.req("clipboard_image", {}, cx).then((d) => {
      if (!d?.path) throw new Error("The clipboard has no image");
      return d;
    }), cx);
  }

  drop(paths, cx) {
    let text = this.composer.value;
    for (const p of paths) {
      if (IMAGE.test(p)) {
        this.attachImage(this.composer.addChip(p, { pending: true }), cx);
        continue;
      }
      const rel = this.cwd && p.startsWith(this.cwd + "/") ? p.slice(this.cwd.length + 1) : p;
      text += (text && !/\s$/.test(text) ? " " : "") + `@${rel} `;
    }
    if (text !== this.composer.value) this.composer.set(text);
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  // A dropped image's chip holds the dropped file until the host has made the chat's copy
  // (attach_image), which the chip can show: a send in between carries the file itself. An older
  // host has no attach_image: the chip keeps the file.
  attachImage(chip, cx) {
    this.settleChip(chip, this.req("attach_image", { path: chip.path }, cx), cx);
  }

  // A pending chip gets the file the host made (`request`: {path, size}). A chip removed meanwhile (or
  // sent away with a cleared composer) lets go of that file; a failure takes the chip away, with its reason.
  settleChip(chip, request, cx) {
    cx.spawn(async (cx) => {
      try {
        const { path, size } = await request;
        if (this.composer.chips.includes(chip)) Object.assign(chip, { path, size: size ?? null });
        else this.req("detach_image", { path }).catch(() => {});
      } catch (e) {
        const i = this.composer.chips.indexOf(chip);
        // An older host without the op: a chip that holds a file keeps it; a paste's has none to keep.
        if (i >= 0 && !(chip.path && /^Unknown op/.test(message(e)))) {
          this.composer.removeChip(i);
          this.flash(message(e), cx);
        }
      }
      chip.pending = false;
      this.debug.mark();
      cx.notify();
    });
  }

  // ---- menus and pickers --------------------------------------------------------

  updateMenu(cx) {
    const w = this.composer.wanted();
    if (!w) {
      this.composer.menu = null;
      return;
    }
    const prev = this.composer.menu;
    if (w.kind === "slash") {
      const list = w.skillsOnly ? this.commandList().filter((c) => c.source === "skill") : this.commandList();
      const items = slashItems(list, w.query);
      const same = prev?.kind === "slash" && prev.query === w.query && prev.start === w.start;
      const sel = same ? Math.min(prev.sel, Math.max(0, items.length - 1)) : 0;
      this.composer.menu = items.length ? { kind: "slash", query: w.query, items, sel, start: w.start, skillsOnly: Boolean(w.skillsOnly) } : null;
      return;
    }
    const attSig = `${this.composer.attachments.length}:${this.composer.chips.length}`;
    if (prev?.kind === "files" && prev.query === w.query && prev.attSig === attSig) return;
    const attItems = attachmentMentionItems(this.composer.attachments, this.composer.chips, w.query);
    const hcItems = hcMentionItems(terminals(), w.query, { excludeAddress: this.conn?.hostTerminal?.()?.address ?? null, labelFor: sidebarLabel });
    const immediate = [...attItems, ...hcItems];
    const menu = { kind: "files", query: w.query, attSig, items: immediate.length ? immediate : (prev?.kind === "files" ? prev.items : []), sel: 0, loading: true };
    this.composer.menu = menu;
    const token = (this.filesToken = (this.filesToken ?? 0) + 1);
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("files", { query: w.query, limit: 50 }, cx);
        if (token !== this.filesToken || this.composer.menu !== menu) return;
        menu.items = [...immediate, ...(d?.files ?? [])];
        menu.sel = Math.min(menu.sel, Math.max(0, menu.items.length - 1));
        menu.loading = false;
        if (!menu.items.length) this.composer.menu = null;
      } catch {
        if (this.composer.menu === menu) {
          menu.items = immediate;
          menu.loading = false;
          if (!menu.items.length) this.composer.menu = null;
        }
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // The slash commands: the host's (built-ins, then the agent's) plus client-side /agent and /btw side chat.
  commandList() {
    const btwCmd = {
      name: "btw",
      description: "Open or message a side chat without interrupting this run",
      source: "builtin",
      handler: "client",
      args: "[question]",
    };
    const raw = normalizeSkillCommands(this.store.state.commands ?? []);
    let hasBtw = false;
    let out = raw.map((c) => {
      if (c.name !== "btw") return c;
      hasBtw = true;
      return btwCmd;
    });
    if (!hasBtw) out = [...out, btwCmd];
    if (!this.sub && !out.some((c) => c.name === "auto-resume")) {
      out = [...out, { name: "auto-resume", description: "Auto-resume this chat when quota resets", source: "builtin", handler: "client", args: "[on|off]" }];
    }
    if (this.sub || out.some((c) => c.name === "agent")) return out;
    return [...out, { name: "agent", description: "Switch agent provider", source: "builtin", handler: "client", args: "[provider]" }];
  }

  // The shortcut a slash command shares, for the menu: "⇧⌘M" beside /model.
  slashKey(name) {
    const a = { model: "model", thinking: "effort", resume: "resume", tui: "tui" }[name];
    return a ? keyHint(a) : null;
  }

  pickMenu(i, cx, { complete = false } = {}) {
    const m = this.composer.menu;
    const it = m?.items?.[i ?? m.sel];
    if (!it) return;
    if (m.kind === "files") {
      if (it && typeof it === "object" && (it.kind === "hc" || it.kind === "image" || it.kind === "attachment")) this.composer.insertMention(it);
      else this.composer.insertFile(it);
    } else if (it.source === "skill" || m.skillsOnly) { // a pill; the person goes on typing
      this.composer.insertSkill({ command: it.name, name: it.name.replace(/^skill:/, "") });
    } else if (complete || /^</.test(it.args ?? "")) { // required args: complete, let the person type them
      this.composer.set(`/${it.name} `);
      this.composer.menu = null;
    } else {
      this.composer.set(`/${it.name}`);
      this.composer.menu = null;
      this.send(cx);
    }
    // A command that opened a picker (/resume, /thinking) leaves the keyboard in it.
    if (this.picker) this.picker.focus();
    else this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  openPicker(picker, cx) {
    // A press outside the picker closed it on the way to the chip that opens it: a toggle, not a reopen.
    if (this.pickerClosed?.kind === picker.kind && Date.now() - this.pickerClosed.at < 350) return;
    this.unifiedOpen = false;
    this.unifiedSub = null;
    this.effortOpen = false;
    this.effortDraft = null;
    this.contextOpen = false;
    this.folderOpen = false;
    this.statusesOpen = false;
    this.picker = picker;
    this.composer.menu = null;
    picker.focus();
    this.debug.mark();
    cx.notify();
  }

  closePicker(cx) {
    this.picker = null;
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  // A press outside the open menu or picker closes it (the composer keeps its text).
  outside(cx) {
    if (this.picker) {
      this.pickerClosed = { kind: this.picker.kind, at: Date.now() };
      this.closedBy = "outside";
      return this.closePicker(cx);
    }
    if (this.composer.menu) {
      this.composer.menu = null;
      this.closedBy = "outside";
      this.debug.mark();
      cx.notify();
    }
  }

  // The mouse wheel over the open menu or picker: its rows move, the selection stays.
  wheel(dy, cx) {
    const m = this.picker ?? this.composer.menu;
    if (!m) return;
    const moved = this.picker ? this.picker.wheel(dy) : wheelMenu(m, dy, m.items?.length ?? 0);
    this.debug.mark();
    if (moved) cx.notify();
  }

  // The chat-scoped shortcuts (shortcuts.js, KEYS.md). The same actions for
  // every agent; one it can't do says so.
  // `command`: run by a Herdr command (nextCommand), not by one of the chat's own keys.
  shortcut(a, cx, { command = false } = {}) {
    this.lastShortcut = { action: a, at: Date.now() };
    this.log(`shortcut ${a}`);
    const caps = this.caps();
    const toggle = (kind, open) => (this.picker?.kind === kind ? this.closePicker(cx) : open());
    switch (a) {
      case "steer": return this.send(cx);
      case "followUp": return this.send(cx, "followUp");
      case "model": return toggle("model", () => this.openModelPicker(cx));
      case "effort":
        if (!this.hasThinking()) return this.flash(`${this.providerName()} has no thinking levels for this model`, cx);
        return toggle("thinking", () => this.openThinkingPicker(cx));
      case "cycleEffort": return this.cycleEffort(cx);
      case "mode": return toggle("permission", () => this.openModePicker(cx));
      case "cycleMode": return this.cycleMode(cx);
      case "stop": {
        // Off macOS Ctrl+C also copies. Where the pointer on Pinned hides the chat's marking (pins.js hides),
        // there is nothing to copy and the key lands here: it must not stop the agent.
        const copy = !command && !PLATFORM.mac && this.pinCard.hides
          && shortcuts().stop?.some((k) => firstKeystroke(k, false) === "ctrl-c");
        if (copy) {
          // The composer's button is Stop only while nothing is typed (composer.js).
          const button = this.store.working() && !(this.composer.value.trim() || this.composer.chips.length || this.composer.attachments.length);
          return this.flash(`Move the pointer off Pinned to copy.${button ? " The Stop button still stops the agent." : ""}`, cx);
        }
        if (!this.store.working()) return this.flash("Nothing to stop", cx);
        return this.abort(cx);
      }
      case "tui":
        if (caps?.tui === false) return this.flash(`${this.providerName()} has no terminal UI to continue in`, cx);
        return this.startHandoff("session", "tui", cx);
      case "resume": return toggle("sessions", () => this.openSessionsPicker(cx));
      case "latest": this.timeline.toBottom(); break;
      case "focusComposer":
        if (this.picker) this.picker = null;
        this.composer.focus();
        break;
      case "newChat": return this.newChat(cx);
      case "pins": return this.pinCard.toggle(cx, { key: true });
      default: this.log(`unknown shortcut ${a}`);
    }
    this.debug.mark();
    cx.notify();
  }

  hasThinking() {
    return this.thinkingLevels().length > 0;
  }

  // Shift+Tab: outdents if the composer has leading indent, else cycles permission mode (or thinking level).
  cycleMode(cx) {
    if (!this.picker && !this.composer.menu?.items?.length && this.composer.canOutdent()) {
      this.composer.indent(true);
      this.debug.mark();
      cx.notify();
      return;
    }
    const s = this.store.state;
    const modes = this.caps()?.permissionModes ?? [];
    if (!modes.length) return this.cycleEffort(cx);
    const i = modes.findIndex((m) => m.id === s.permissionMode);
    const next = modes[(i + 1) % modes.length];
    this.flash(`Mode: ${next.label}`, cx);
    this.fire("set_permission_mode", { mode: next.id }, cx);
  }

  // The next thinking level (effort) the current model allows, wrapping around.
  cycleEffort(cx) {
    if (!this.hasThinking()) return this.flash(`${this.providerName()} has no thinking levels for this model`, cx);
    const levels = this.thinkingLevels();
    if (!levels.length) return this.flash(`${this.providerName()} has no thinking levels for this model`, cx);
    const next = levels[(levels.indexOf(this.store.state.thinking) + 1) % levels.length]; // unknown or unset: the first
    this.flash(`Thinking: ${next}`, cx);
    this.fire("set_thinking", { level: next }, cx);
  }

  // A queued row (chrome.js queueChips): × removes it, ⇄ moves it to the other
  // lane, a click takes it back into the composer (sending re-queues it).
  queueRow(op, id, cx) {
    if (op === "toggle") {
      const set = (this.queueCollapsed ??= new Set());
      if (set.has(id)) set.delete(id); else set.add(id);
      this.debug.mark();
      cx.notify();
      return;
    }
    const q = /** @type {{steeringIds?: (string | null)[]}} */ (this.store.state.queue);
    const lane = q?.steeringIds?.includes(id) ? "steer" : "followUp";
    if (op === "remove") return this.fire("queue_remove", { message: id }, cx);
    if (op === "move") {
      const to = lane === "steer" ? "followUp" : "steer";
      this.flash(to === "steer" ? "Steering with it now" : "Moved to the follow-ups: it goes after this run", cx);
      return this.fire("queue_move", { message: id, to }, cx);
    }
    if (op === "send-now") {
      const canSteer = this.store.state.capabilities?.steer !== false;
      this.flash(canSteer ? "Steering with it now" : "Stopping current run to send now…", cx);
      cx.spawn(async (cx) => {
        try {
          await this.req("queue_send_now", { message: id }, cx);
        } catch (e) {
          const msg = message(e);
          if (/unknown op/i.test(msg)) {
            if (canSteer) {
              try {
                await this.req("queue_move", { message: id, to: "steer" }, cx);
                cx.notify();
                return;
              } catch (e2) {
                this.flash(`queue_move: ${message(e2)}`, cx);
                cx.notify();
                return;
              }
            }
            this.flash("Send now needs /reload on this chat (started before the update)", cx);
          } else {
            this.flash(`queue_send_now: ${msg}`, cx);
          }
        }
        cx.notify();
      });
      return;
    }
    if (op === "edit") {
      return this.fire("queue_edit", { message: id }, cx, (d, cx) => {
        this.toComposer(d?.text ?? "", (d?.images ?? []).map((path) => ({ path })));
        this.editingQueued = { lane, questions: [...(this.editingQueued?.questions ?? []), ...(d?.questions ?? [])] };
        const k = chordOf("steer") === "enter" || !chordOf("steer") ? "Enter" : keyHint("steer");
        this.flash(lane === "followUp" ? `Editing a follow-up: ${k} queues it again` : `Editing a steer: ${k} steers with it`, cx);
        this.debug.mark();
      });
    }
    this.log(`unknown queue control ${op}`);
  }

  // A new chat tab beside this one: same agent, this folder, or `cwd` on `session` (/resume, another folder's).
  newChat(cx, { cwd = this.cwd, session = null } = {}) {
    const place = this.findPlace();
    const provider = this.providerId();
    const chat = `c-${hexId(8)}`;
    const hostEnv = props()?.hostEnv; // (E2E: the fake agent's scenario)
    this.lastNewChat = chat;
    run("tab.new", { name: provider, ...(place?.space ? { space: place.space } : {}), mod: MOD,
      props: { chat, provider, ...(cwd ? { cwd } : {}), ...(session ? { session } : {}), ...(hostEnv ? { hostEnv } : {}) } });
    this.debug.mark();
  }

  canSwitchProvider(cx, subMsg = "Cannot switch provider in a sub-agent's chat") {
    if (this.sub) { this.flash(subMsg, cx); return false; }
    if (this.store.working()) { this.flash(`Cannot switch provider while ${this.providerName()} is working`, cx); return false; }
    if (this.store.state.phase === "handoff") { this.flash(`Cannot switch provider while ${this.providerName()} is open in its terminal UI`, cx); return false; }
    return true;
  }

  openProviderPicker(cx) {
    if (!this.canSwitchProvider(cx)) return;
    const cur = this.providerId();
    const s = this.store.state;
    const items = [];
    if (s.rateLimit) {
      const rl = rateLimitBannerState(s, cur, Date.now(), {
        installedProviders: this.installedProviders,
        usageLimitsState: shared(USAGE_STATE_KEY),
      });
      const best = rl?.fallbackProvider;
      if (best) {
        const bestLabel = best === "agy" ? "Antigravity" : (PROVIDER_NAMES[best] ?? best);
        items.push({
          value: `${best}:continue`,
          provider: best,
          continueNow: true,
          label: `Switch to ${bestLabel} & Continue now`,
          detail: `${best} · resume turn immediately`,
          meta: "rate-limited",
          icon: () => providerIcon(best, 13),
        });
      }
    }
    for (const p of PROVIDERS) {
      items.push({
        value: p,
        provider: p,
        continueNow: false,
        label: shortProviderName(p),
        detail: p === cur ? `${PROVIDER_NAMES[p]} · current` : PROVIDER_NAMES[p],
        meta: p,
        current: p === cur,
        icon: () => providerIcon(p, 13),
      });
    }
    this.openPicker(new Picker("provider", "Agent provider", items, (it, cx) => {
      this.closePicker(cx);
      this.switchProvider(it.provider, { continueNow: Boolean(it.continueNow) }, cx);
    }), cx);
  }

  switchProvider(provider, { continueNow = false } = {}, cx) {
    if (!this.canSwitchProvider(cx)) return;
    if (this.switchingProvider) return this.flash("Already switching provider…", cx);
    this.switchingProvider = true;
    this.autoResumeEpisode = null;
    this.autoResumeOverride = null;
    this.lastAutoResumeSec = null;
    this.flash(`Switching to ${PROVIDER_NAMES[provider] ?? provider}…`, cx);
    cx.spawn(async (cx) => {
      try {
        await this.req("switch_provider", { provider, continueNow: Boolean(continueNow) }, cx, { timeout: 60_000 });
        this.flash(`Switched to ${PROVIDER_NAMES[provider] ?? provider}`, cx);
      } catch (e) {
        this.flash(`switch_provider: ${message(e)}`, cx);
      } finally {
        this.switchingProvider = false;
        this.debug.mark();
        cx.notify();
      }
    });
  }

  openModelPicker(cx) {
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("models", {}, cx);
        this.modelsCache = { provider: this.providerId(), models: d?.models ?? [] };
        const cur = this.store.state.model;
        const models = [...(d?.models ?? [])].sort((a, b) => Number(Boolean(b.enabled)) - Number(Boolean(a.enabled)));
        const rows = (provider) => models.filter((m) => !provider || m.provider === provider)
          .map((m) => ({ value: `${m.provider}/${m.id}`, label: m.name || m.id, detail: `${m.provider}/${m.id}${m.enabled ? "" : " · not enabled"}`, current: cur && cur.provider === m.provider && cur.id === m.id, m }));
        // One tab per provider, after All, so a model is picked from one account at a
        // time. In id order: the agent lists its models in no order the tabs can keep.
        const providers = [...new Set(models.map((m) => m.provider))].sort();
        const tabs = [{ label: "All", provider: null }, ...providers.map((p) => ({ label: modelTab(p), provider: p }))];
        const picker = new Picker("model", "Model", rows(null), (it, cx) => {
          this.closePicker(cx);
          this.fire("set_model", { provider: it.m.provider, modelId: it.m.id }, cx);
        }, {
          hint: keyHint("model"),
          scopes: providers.length < 2 ? null
            : {
              labels: tabs.map((x) => x.label), index: 0,
              onChange: (i, cx) => { picker.setItems(rows(tabs[i].provider), {}, cx); this.debug.mark(); },
            },
        });
        this.openPicker(picker, cx);
      } catch (e) {
        this.flash(`models: ${message(e)}`, cx);
      }
    });
  }

  openThinkingPicker(cx) {
    const cur = this.store.state.thinking ?? "off";
    const items = this.thinkingLevels().map((l) => ({ value: l, label: l, current: l === cur }));
    this.openPicker(new Picker("thinking", "Thinking level", items, (it, cx) => {
      this.closePicker(cx);
      this.fire("set_thinking", { level: it.value }, cx);
    }, { hint: keyHint("effort") }), cx);
  }

  // Permission modes (capabilities.permissionModes): Ask, Accept edits, Plan… as the agent names them.
  openModePicker(cx) {
    const s = this.store.state;
    const items = (s.capabilities?.permissionModes ?? []).map((m) => ({ value: m.id, label: m.label, detail: m.description ?? "", current: m.id === s.permissionMode }));
    if (!items.length) return this.flash(`${this.providerName()} has no permission modes`, cx);
    this.openPicker(new Picker("permission", "Permission mode", items, (it, cx) => {
      this.closePicker(cx);
      this.fire("set_permission_mode", { mode: it.value }, cx);
    }, { hint: keyHint("mode") }), cx);
  }

  // What the agent can do (state.capabilities); null until the host says.
  caps() {
    return this.store.state.capabilities ?? null;
  }

  // Whether the cost shows (the footer's and each run's): the agent reports one and settings.json doesn't hide it
  // (`"cost": false`; readConfig, as the updater last read it: at start and on each welcome).
  costShown() {
    return this.caps()?.cost !== false && this.updater.cfg?.showCost !== false;
  }

  // Whether the usage limits chip may show: settings.json doesn't hide it (`"limits": false`). Not before the
  // settings are read, so a restored chat's chip never flashes in and out.
  limitsShown() {
    return this.updater.cfg?.showLimits === true;
  }

  thinkingLevels() {
    return this.caps()?.thinkingLevels ?? [];
  }

  providerId() {
    return this.store?.state?.provider ?? this.conn?.provider ?? this.provider ?? DEFAULT_PROVIDER;
  }

  providerName() {
    return this.store?.state?.providerName ?? PROVIDER_NAMES[this.providerId()] ?? "the agent";
  }

  // /resume: this folder's sessions, or every folder's (Tab, as in Pi's own picker),
  // every one, newest first. The host searches them (name, first message, folder) as
  // the filter changes, and is asked again while it's still reading them (`loading`).
  // This folder's switches this chat; another folder's opens in a chat tab there.
  openSessionsPicker(cx) {
    const SCOPES = ["cwd", "all"];
    let seq = 0;
    const row = (s, scope, now) => ({
      value: s.path, s, current: s.path === this.store.state.sessionFile,
      label: oneLine(s.name || s.firstMessage) || baseName(s.path),
      meta: [scope === "all" && s.cwd ? tildePath(s.cwd, this.homeDir) : null, s.messageCount == null ? null : plural(s.messageCount, "message"), relTime(s.modified, now)]
        .filter(Boolean).join(" · "),
    });
    const load = (cx, refresh) => {
      const n = ++seq;
      const live = () => n === seq && this.picker === picker;
      cx.spawn(async (cx) => {
        try {
          for (let again = refresh; ; again = false) {
            const scope = SCOPES[picker.scopes.index];
            const d = await this.req("sessions", { scope, query: picker.query, refresh: again }, cx);
            if (!live()) return;
            const now = Date.now();
            picker.empty = scope === "all" ? "No sessions yet" : "No sessions in this folder yet";
            // A host from before this picker (a chat open across the upgrade) ignores `query`, has no
            // `loading`: the picker filters what it sent itself, as it did then.
            if (d && !("loading" in d)) picker.onQuery = null;
            picker.setItems((d?.sessions ?? []).map((s) => row(s, scope, now)), { progress: d?.loading ?? null }, cx);
            this.debug.mark();
            cx.notify();
            if (!d?.loading) return;
            await cx.sleep(300);
            if (!live()) return;
          }
        } catch (e) {
          if (!live()) return;
          picker.setItems([], {}, cx);
          this.flash(`sessions: ${message(e)}`, cx);
        }
      });
    };
    const picker = new Picker("sessions", "Resume a session", [], (it, cx) => {
      this.closePicker(cx);
      // (A host older than `here` lists only this folder's.)
      if (it.s.here !== false || !it.s.cwd) this.fire("switch_session", { path: it.value }, cx);
      else this.newChat(cx, { cwd: it.s.cwd, session: it.value });
    }, {
      hint: keyHint("resume"), loading: true,
      scopes: { labels: ["This folder", "All folders"], index: 0, onChange: (_i, cx) => load(cx, true) },
      onQuery: (cx) => load(cx, false),
    });
    this.openPicker(picker, cx);
    load(cx, true);
  }

  // /fork: the person's messages, newest first. The pick makes a new session up to
  // that message (the agent's own fork; this one stays as it was) and puts the
  // message back in the composer, to edit and send.
  openForkPicker(cx) {
    if (this.sub) return this.flash("/fork isn't available in a sub-agent's chat: its parent drives this session", cx);
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("fork_points", {}, cx);
        const items = (d?.points ?? []).map((p, i) => ({ value: p.id, label: oneLine(p.text) || "(an image)", detail: i === 0 ? "the last message" : null }));
        if (!items.length) return this.flash("Nothing to fork from yet", cx);
        this.openPicker(new Picker("fork", "Fork from a message", items, (it, cx) => {
          this.closePicker(cx);
          this.fire("fork", { point: it.value }, cx, (r, cx) => {
            this.composer.set(r?.text ?? "");
            this.composer.focus();
          });
        }), cx);
      } catch (e) {
        this.flash(`fork: ${message(e)}`, cx);
      }
    });
  }

  // ---- keys ---------------------------------------------------------------------

  action(a, cx) {
    this.log(`action ${a}`);
    const pk = this.picker;
    const m = this.composer.menu?.items?.length ? this.composer.menu : null;
    const dlg = this.store.state.dialog;
    // A key that answers counts only for the dialog on the screen: since the last draw another one can have taken
    // its place, or it can have gone. The key then does nothing at all: it sends no message and stops no agent.
    // Esc answers with words in the composer too.
    const answers = this.composer.value.trim() ? a === "herdrchat_escape" : /^herdrchat_(enter|escape|space|up|down|digit_[1-9])$/.test(a);
    if (answers && !pk && !m && (dlg?.id ?? null) !== (this.drawnDialog ?? null)) {
      if (a === "herdrchat_escape" && this.pinCard.open) { this.pinCard.close(cx); this.debug.mark(); } // the pin only
      return;
    }
    // The rest of a cut-off answer must not answer the card that came in its place: a digit or a space is text for the
    // message box, and a Return with that empty does nothing. The next Return is meant.
    if (dlg && !pk && !m && this.dialog.cutOff) {
      const text = a === "herdrchat_space" ? " " : /^herdrchat_digit_(\d)$/.exec(a)?.[1];
      if (text) return this.composer.ta.replace(text);
      if (a === "herdrchat_enter" && !this.composer.value.trim()) return this.dialog.settle();
    }
    // A permission or questions card, the composer empty: 1–9, ↑↓, Space, Enter, Esc answer it.
    if (!pk && !m && dlg && this.composer.askCard && !this.composer.value.trim() && this.askAction(a, dlg, cx)) {
      this.debug.mark();
      cx.notify();
      return;
    }
    if (!pk && !m && dlg && this.composer.dialogKeys && !this.composer.value.trim() && ["herdrchat_up", "herdrchat_down", "herdrchat_enter"].includes(a)) {
      const n = dlg.method === "select" ? (dlg.options ?? []).length : 2;
      if (a === "herdrchat_enter") {
        if (dlg.method === "select") this.answer("value", dlg.options[this.dialog.sel], cx);
        else this.answer("confirm", this.dialog.sel === 0, cx);
      } else if (n) { this.dialog.sel = (this.dialog.sel + (a === "herdrchat_up" ? -1 : 1) + n) % n; this.dialog.reveal(); }
    } else if (pk) {
      if (a === "herdrchat_up") pk.move(-1);
      else if (a === "herdrchat_down") pk.move(1);
      else if (a === "herdrchat_enter") pk.choose(null, cx);
      else if (a === "herdrchat_tab") pk.tab(cx);
      else if (a === "herdrchat_escape") this.closePicker(cx);
    } else if (a === "herdrchat_up" && m) this.composer.moveSel(-1);
    else if (a === "herdrchat_down" && m) this.composer.moveSel(1);
    else if (a === "herdrchat_enter" && m) return this.pickMenu(null, cx);
    else if (a === "herdrchat_tab" && m) return this.pickMenu(null, cx, { complete: true });
    else if (a === "herdrchat_tab") this.composer.indent(false);
    else if (a === "herdrchat_shift_tab") {
      if (this.composer.canOutdent()) this.composer.indent(true);
      else this.cycleMode(cx);
    }
    else if (a === "herdrchat_shift_enter") this.composer.shiftEnter();
    else if (a === "herdrchat_up") this.composer.recall(this.store.sentPrompts(), -1);
    else if (a === "herdrchat_down") this.composer.recall(this.store.sentPrompts(), 1);
    else if (a === "herdrchat_enter") this.send(cx);
    else if (a === "herdrchat_stop") this.abort(cx);
    else if (a === "herdrchat_open_mentions") return this.toggleMentions(cx);
    else if (a === "herdrchat_escape") {
      if (m) this.composer.menu = null;
      else if (this.pinCard.open) this.pinCard.close(cx);
      else if (this.store.state.dialog) this.answer("cancel", null, cx);
      else if (this.store.working()) this.abort(cx);
      else if (this.peekMode) return this.closePeek();
    }
    this.debug.mark();
    cx.notify();
  }

  /** Toggles the @ Mention Deck popover from the composer's leading `+` trigger. */
  toggleMentions(cx) {
    if (this.composer.menu?.kind === "files") {
      this.composer.menu = null;
    } else {
      if (!/(^|\s)@([^\s@]*)$/.test(this.composer.value)) {
        const suffix = this.composer.value && !/\s$/.test(this.composer.value) ? " @" : "@";
        this.composer.set(`${this.composer.value}${suffix}`);
      }
      this.updateMenu(cx);
    }
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  askAction(a, d, cx) {
    const digit = /^herdrchat_digit_(\d)$/.exec(a);
    if (d.method === "permission") {
      if (digit) return this.answer("choice", this.dialog.choiceFor(d, Number(digit[1])), cx), true;
      if (a === "herdrchat_enter") return this.answer("choice", this.dialog.choiceFor(d, "enter"), cx), true;
      if (a === "herdrchat_escape") {
        const deny = this.dialog.choiceFor(d, "escape");
        if (deny) this.answer("choice", deny, cx); else this.answer("cancel", null, cx);
        return true;
      }
      if (a === "herdrchat_up" || a === "herdrchat_down") {
        this.dialog.movePermission(a === "herdrchat_up" ? -1 : 1, d);
        return true;
      }
      return false;
    }
    if (d.method === "questions") {
      const key = /^herdrchat_(up|down|space|enter)$/.exec(a)?.[1];
      if (a === "herdrchat_escape") this.answer("cancel", null, cx);
      else if (digit) this.dialog.form.digit(Number(digit[1]));
      else if (key) { const ans = this.dialog.form.key(key); if (ans) this.answer("answers", ans, cx); }
      else return false;
      if (!this.timeline.sticky) this.timeline.toBottom();
      this.dialog.reveal(); // when rendered in empty-chat fallback
      return true;
    }
    return false;
  }

  // The open dialog's card. A press on it answers the dialog it was drawn for, or nothing: another one can have
  // taken its place before the screen was drawn again.
  dialogView(t, c, opts) {
    const d = this.store.state.dialog;
    return this.dialog.view(d, this.pendingDialogs(), t, (k, v, cx) => this.answer(k, v, cx, d.id), c, opts);
  }

  // `drawn`: the id of the card that was pressed.
  answer(kind, value, cx, drawn = null) {
    const d = this.store.state.dialog;
    if (!d || (drawn != null && d.id !== drawn)) return;
    this.dialog.settle(d.id);
    const kept = this.keptQuestion(d);
    if (kept) return this.answerKept(kept, kind, value, cx);
    let args;
    if (kind === "cancel") args = { dialog: d.id, cancelled: true };
    else if (kind === "confirm") args = { dialog: d.id, confirmed: Boolean(value) };
    else if (kind === "submit") args = { dialog: d.id, value: this.dialog.value() };
    else if (kind === "choice") { if (!value) return; args = { dialog: d.id, ...value }; }
    else if (kind === "answers") { if (!value) return; args = { dialog: d.id, answers: value }; }
    else args = { dialog: d.id, value };
    this.lastAnswer = { ...args, at: Date.now() };
    this.fire("dialog_answer", args, cx);
    this.composer.focus();
  }

  // The card of a question the pin keeps. Closing it closes it in the chat only: the agent still waits, and the
  // pin keeps it. An answer goes as one from the pin, with the same results.
  answerKept(q, kind, value, cx) {
    if (kind === "cancel") {
      this.lastAnswer = { dialog: q.id, closed: true, at: Date.now() };
      this.fire("pin_close", { question: q.id }, cx);
    } else {
      const fields = kind === "answers" ? value && { answers: value }
        : kind === "confirm" ? { confirmed: Boolean(value) }
        : { value: kind === "submit" ? this.dialog.value() : value };
      if (!fields) return;
      this.lastAnswer = { dialog: q.id, ...(q.private ? {} : fields), at: Date.now() };
      this.pinCard.questions.send([{ question: q.id, ...fields }], cx);
    }
    this.composer.focus();
  }

  toggle(id, cx) {
    if (id.startsWith("g-")) {
      const r = buildRows(this.store.items, this.store.state).find((x) => x.id === id);
      const now = this.groups.get(id) ?? (r ? defaultOpen(r) : false);
      this.groups.set(id, !now);
      this.animateGroup(id, now ? "close" : "open", cx);
    } else {
      const wasOpen = this.expanded.has(id);
      if (wasOpen) this.expanded.delete(id);
      else this.expanded.add(id);
      if (this.store.get(id)?.kind === "thinking") {
        this.animateGroup(`think:${id}`, wasOpen ? "close" : "open", cx);
      }
    }
    if (id.startsWith("code:")) this.setCodeProps(id.slice(5), null, cx);
    else this.syncOutputs(cx);
    this.debug.mark();
    cx.notify();
  }

  // A group's cards slide open or shut: step 0 draws the start height, step
  // 1 the end one (the transition runs natively between them), then the
  // explicit height goes. `groupH` keeps each open group's natural height.
  animateGroup(id, target, cx) {
    const a = { target, step: 0, h: this.groupH.get(id) ?? null, at: Date.now() };
    this.groupAnims.set(id, a);
    cx.spawn(async (cx) => {
      if (target === "close" || a.h != null) {
        await cx.sleep(20);
        if (this.groupAnims.get(id) !== a) return;
        a.step = 1;
        cx.notify();
      }
      await cx.sleep(240);
      if (this.groupAnims.get(id) === a) { this.groupAnims.delete(id); cx.notify(); }
    });
  }

  // h: as on_size_change reports it (window pt); kept in layout px, the unit .h() takes.
  groupMeasured(id, pt, cx) {
    const h = pt / uiScale();
    if (Math.abs((this.groupH.get(id) ?? -1) - h) < 0.01) return;
    this.groupH.set(id, h);
    const a = this.groupAnims.get(id);
    if (a?.target === "open" && a.h == null) {
      a.h = h;
      a.step = 1;
      cx.notify();
    }
  }

  setHover(id, on, cx) {
    const next = on ? id : this.hover === id ? null : this.hover;
    if (next === this.hover) return;
    this.hover = next;
    this.debug.mark();
    cx.notify();
  }

  // The diagram under the pointer (rich.js shows its ⤢ enlarge hint).
  setSvgHover(key, on, cx) {
    const next = on ? key : this.svgHover === key ? null : this.svgHover ?? null;
    if (next === (this.svgHover ?? null)) return;
    this.svgHover = next;
    this.debug.mark();
    cx.notify();
  }

  // The status chips' popover (chrome.js), opened and closed by its trigger.
  setStatusesOpen(open, cx) {
    this.statusesOpen = open;
    if (open) {
      this.contextOpen = false;
      this.unifiedOpen = false;
      this.unifiedSub = null;
      this.effortOpen = false;
      this.effortDraft = null;
      this.folderOpen = false;
    }
    this.debug.mark();
    cx.notify();
  }

  // The context window breakdown popover (chrome.js), opened and closed by its trigger.
  setContextOpen(open, cx) {
    this.contextOpen = Boolean(open);
    if (open) {
      this.statusesOpen = false;
      this.unifiedOpen = false;
      this.unifiedSub = null;
      this.effortOpen = false;
      this.effortDraft = null;
      this.folderOpen = false;
    }
    this.debug.mark();
    cx.notify();
  }

  // Up to 4 quick-pick models for the unified composer pill popover.
  quickModels() {
    const cur = this.store?.state?.model ?? null;
    const provider = this.providerId();
    const raw = this.modelsCache?.provider === provider && Array.isArray(this.modelsCache.models)
      ? this.modelsCache.models
      : [];
    const sameModel = (a, b) => Boolean(a && b && a.id === b.id && (!a.provider || !b.provider || a.provider === b.provider));
    const sorted = [...raw].sort((a, b) => Number(b.enabled !== false) - Number(a.enabled !== false));
    const list = [];
    for (const m of sorted) {
      if (!m?.id || list.some((x) => sameModel(x, m))) continue;
      list.push(m);
      if (list.length === 4) break;
    }
    if (cur?.id && !list.some((x) => sameModel(x, cur))) {
      if (list.length >= 4) list[3] = cur;
      else list.unshift(cur);
    }
    const hasExplicitDefault = list.some((m) => Boolean(m.isDefault || m.default));
    return list.map((m, idx) => ({
      provider: m.provider ?? null,
      id: m.id,
      name: m.name || m.id,
      isDefault: hasExplicitDefault ? Boolean(m.isDefault || m.default) : idx === 0,
      selected: sameModel(cur, m),
    }));
  }

  prefetchModels(cx) {
    const provider = this.providerId();
    if (this.modelsFetching || this.conn?.status !== "connected") return;
    if (this.modelsCache?.provider === provider) return;
    this.modelsFetching = true;
    cx.spawn(async (innerCx) => {
      try {
        const d = await this.req("models", {}, innerCx);
        if (this.providerId() === provider) {
          this.modelsCache = { provider, models: d?.models ?? [] };
        }
      } catch {} finally {
        this.modelsFetching = false;
        this.debug?.mark();
        innerCx.notify();
      }
    });
  }

  selectQuickModel(model, cx) {
    this.setUnifiedOpen(false, cx);
    if (!model?.id) return;
    const cur = this.store.state.model;
    if (cur && cur.id === model.id && (!model.provider || cur.provider === model.provider)) return;
    this.fire("set_model", model.provider ? { provider: model.provider, modelId: model.id } : { model: model.id }, cx);
  }

  setUnifiedOpen(open, cx) {
    const want = Boolean(open);
    this.unifiedOpen = want;
    if (!want) {
      this.unifiedSub = null;
      this.effortOpen = false;
      this.effortSnapGen = (this.effortSnapGen ?? 0) + 1;
      this.effortDraft = null;
      this.debug.mark();
      cx.notify();
      return;
    }
    this.statusesOpen = false;
    this.contextOpen = false;
    this.folderOpen = false;
    this.prefetchModels(cx);
    this.debug.mark();
    cx.notify();
  }

  setUnifiedSub(sub, cx) {
    const next = sub || null;
    this.unifiedSub = next;
    if (next === "effort") {
      this.unifiedOpen = true;
      this.effortOpen = true;
      this.syncEffortSlider();
    } else {
      this.effortOpen = false;
      this.effortSnapGen = (this.effortSnapGen ?? 0) + 1;
      this.effortDraft = null;
    }
    this.debug.mark();
    cx.notify();
  }

  setFolderOpen(open, cx) {
    this.folderOpen = Boolean(open);
    if (this.folderOpen) {
      this.statusesOpen = false;
      this.contextOpen = false;
      this.unifiedOpen = false;
      this.unifiedSub = null;
      this.effortOpen = false;
      this.effortDraft = null;
    }
    this.debug.mark();
    cx.notify();
  }

  recentFolders() {
    const norm = (p) => {
      const s = String(p ?? "").trim();
      return s.length > 1 ? s.replace(/[\\/]+$/, "") : s;
    };
    const homeDir = this.homeDir || home() || "";
    const cur = norm(this.store?.state?.cwd || this.cwd || "");
    const raw = [
      cur,
      homeDir ? `${norm(homeDir)}/Documents` : "",
      ...(spaces() ?? []).map((sp) => sp?.folder),
      ...(terminals() ?? []).map((tm) => tm?.cwd),
    ];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const p = norm(item);
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push({
        path: p,
        label: baseName(p) || p,
        detail: tildePath(p, homeDir),
        current: p === cur,
      });
      if (out.length >= 8) break;
    }
    return out;
  }

  canRetargetWorkspace() {
    return !this.sub && !this.sideOf && !this.store.hasOlder && !this.localBtwCards?.length
      && !this.store.items.some((it) => it.kind !== "notice") && !this.store.working();
  }

  retargetCwd(dir, reason, cx) {
    this.cwd = dir;
    this.store.state.cwd = dir;
    this.store.state.sessionFile = null;
    if (this.conn?.o) {
      this.conn.o.cwd = dir;
      this.conn.o.session = null;
      this.conn.o.provider = this.providerId();
    }
    this.syncPanePublish();
    const term = this.conn?.hostTerminal?.();
    if (term) {
      this.replaceHost(term, reason, cx, { freshSession: true });
    } else if (this.healing && !this.healing.restarted) {
      this.healing.freshSession = true;
      if (this.conn) this.conn.autoStart = false;
    } else if (cx?.spawn) {
      if (this.conn) this.conn.autoStart = false;
      cx.spawn(async () => {
        await this.clearRegistrySessionFile();
        if (!this.conn?.closed) this.conn?.restart?.();
      });
    } else {
      this.conn?.restart?.();
    }
  }

  switchFolder(dir, cx) {
    this.folderOpen = false;
    const target = String(dir ?? "").trim();
    const cur = String(this.store?.state?.cwd || this.cwd || "").trim();
    if (!target || target.replace(/[\\/]+$/, "") === cur.replace(/[\\/]+$/, "")) {
      this.debug?.mark();
      cx?.notify();
      return;
    }
    if (this.canRetargetWorkspace()) {
      this.store.state.git = null;
      this.runMode = /\/\.herdr\/worktrees\//.test(target) ? "worktree" : "local";
      this.localBaseCwd = null;
      this.retargetCwd(target, "folder", cx);
      this.flash(`Folder: ${baseName(target) || target}`, cx);
      return;
    }
    this.newChat(cx, { cwd: target });
    this.flash(`Opened new chat in ${baseName(target) || target}`, cx);
  }

  pickChatFolder(cx) {
    this.folderOpen = false;
    this.debug?.mark();
    cx?.notify();
    cx.spawn(async (innerCx) => {
      try {
        const picked = await pickFolder({ prompt: "Choose working folder" });
        if (picked) this.switchFolder(picked, innerCx);
      } catch (e) {
        this.flash(`Pick folder: ${message(e)}`, innerCx);
      }
    });
  }

  toggleWorktreeMode(cx) {
    if (!this.canRetargetWorkspace()) {
      this.flash("Switch Local/Worktree on a new chat", cx);
      return;
    }
    if (this.worktreeBusy) return;
    const curMode = this.runMode === "worktree" ? "worktree" : "local";
    if (curMode === "worktree") {
      this.runMode = "local";
      const base = this.localBaseCwd;
      this.localBaseCwd = null;
      if (base && base !== (this.store.state.cwd || this.cwd)) {
        this.store.state.git = null;
        this.retargetCwd(base, "local", cx);
        this.flash(`Run mode: Local (${baseName(base) || base})`, cx);
      } else {
        this.flash("Run mode: Local", cx);
      }
      return;
    }
    const cwd = this.store.state.cwd || this.cwd;
    if (!cwd) {
      this.flash("No working folder set", cx);
      return;
    }
    const homeDir = (this.homeDir || home() || "").replace(/[\\/]+$/, "");
    if (!homeDir) {
      this.flash("Cannot determine home directory for worktree", cx);
      return;
    }
    this.worktreeBusy = true;
    cx.spawn(async (innerCx) => {
      try {
        const rev = await exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
        if (this.conn?.closed || !this.canRetargetWorkspace() || (this.store.state.cwd || this.cwd) !== cwd) {
          return;
        }
        if (rev.code !== 0 || !rev.stdout?.trim()) {
          this.runMode = "local";
          this.flash("Worktree mode requires a git repository", innerCx);
          return;
        }
        const top = rev.stdout.trim();
        const repo = (baseName(top) || "repo").replace(/[^a-zA-Z0-9._-]/g, "-");
        const slug = `chat-${hexId(6)}`;
        const branch = `herdr/${slug}`;
        const wtDir = `${homeDir}/.herdr/worktrees/${repo}/${slug}`;
        const add = await exec("git", ["-C", top, "worktree", "add", "-b", branch, wtDir]);
        if (this.conn?.closed || !this.canRetargetWorkspace() || (this.store.state.cwd || this.cwd) !== cwd) {
          return;
        }
        if (add.code !== 0) {
          this.runMode = "local";
          this.flash(`Worktree failed: ${(add.stderr || add.stdout || `exit ${add.code}`).trim()}`, innerCx);
          return;
        }
        this.localBaseCwd = cwd;
        this.runMode = "worktree";
        this.store.state.git = { name: branch, detached: false };
        this.retargetCwd(wtDir, "worktree", innerCx);
        this.flash(`Worktree ready: ${slug}`, innerCx);
      } catch (e) {
        if (!this.conn?.closed && this.canRetargetWorkspace() && (this.store.state.cwd || this.cwd) === cwd) {
          this.runMode = "local";
          this.flash(`Worktree failed: ${message(e)}`, innerCx);
        }
      } finally {
        this.worktreeBusy = false;
        this.debug?.mark();
        if (!this.conn?.closed) innerCx.notify();
      }
    });
  }

  isMaxEffort() {
    const levels = this.thinkingLevels();
    const shown = this.effortDraft ?? this.store.state.thinking ?? null;
    if (!shown) return false;
    if (levels.length > 1) return levels.indexOf(shown) === levels.length - 1;
    return shown === "max" || shown === "xhigh";
  }

  animateEffortSliderTo(targetIdx, cx) {
    const slider = this.effortSlider;
    if (!slider) return;
    const start = Number(slider.value?.() ?? targetIdx);
    if (!Number.isFinite(start) || Math.abs(targetIdx - start) < 0.005) {
      slider.set_value(targetIdx);
      cx.notify();
      return;
    }
    const gen = (this.effortSnapGen = (this.effortSnapGen ?? 0) + 1);
    const duration = 75;
    const t0 = Date.now();
    cx.spawn(async (innerCx) => {
      while (this.effortSnapGen === gen && this.effortSlider === slider) {
        const p = Math.min(1, (Date.now() - t0) / duration);
        const eased = 1 - Math.pow(1 - p, 4);
        slider.set_value(start + (targetIdx - start) * eased);
        innerCx.notify();
        if (p >= 1) break;
        await innerCx.sleep(16);
      }
    });
  }

  releaseEffortSlider() {
    this.effortSnapGen = (this.effortSnapGen ?? 0) + 1;
    if (this.effortSlider) {
      try { this.effortSlider.release?.(); } catch {}
      this.effortSlider = null;
      this.effortSliderKey = "";
    }
  }

  syncEffortSlider() {
    const levels = this.thinkingLevels();
    const cur = this.store.state.thinking ?? levels[0] ?? "off";
    const idx = Math.max(0, levels.indexOf(cur));
    if (levels.length > 1) {
      const key = levels.join("|");
      if (!this.effortSlider || this.effortSliderKey !== key) {
        this.releaseEffortSlider();
        const slider = SliderState.new({ min: 0, max: levels.length - 1, step: 0.01, value: idx });
        slider.on("change", (val, innerCx) => {
          this.effortSnapGen = (this.effortSnapGen ?? 0) + 1;
          const lvls = this.thinkingLevels();
          const next = lvls[Math.max(0, Math.min(lvls.length - 1, Math.round(val)))];
          if (next && next !== this.effortDraft) {
            this.effortDraft = next;
            innerCx.notify();
          }
        });
        slider.on("release", (val, innerCx) => {
          const lvls = this.thinkingLevels();
          const targetIdx = Math.max(0, Math.min(lvls.length - 1, Math.round(val)));
          const next = lvls[targetIdx];
          this.effortDraft = null;
          this.animateEffortSliderTo(targetIdx, innerCx);
          if (next && next !== this.store.state.thinking) {
            this.fire("set_thinking", { level: next }, innerCx);
          } else {
            innerCx.notify();
          }
        });
        this.effortSlider = slider;
        this.effortSliderKey = key;
      } else {
        this.effortSnapGen = (this.effortSnapGen ?? 0) + 1;
        this.effortSlider.set_value(idx);
      }
    } else {
      this.releaseEffortSlider();
    }
    this.effortDraft = null;
  }

  // The thinking effort slider popover (chrome.js), retaining one SliderState off render.
  setEffortOpen(open, cx) {
    const want = Boolean(open);
    this.effortOpen = want;
    if (!want) {
      this.effortSnapGen = (this.effortSnapGen ?? 0) + 1;
      this.effortDraft = null;
      if (this.unifiedSub === "effort") {
        this.unifiedSub = null;
        this.unifiedOpen = false;
      }
      this.debug.mark();
      cx.notify();
      return;
    }
    this.statusesOpen = false;
    this.contextOpen = false;
    this.folderOpen = false;
    this.unifiedOpen = true;
    this.unifiedSub = "effort";
    this.syncEffortSlider();
    this.debug.mark();
    cx.notify();
  }

  setEffortLevel(level, cx) {
    const levels = this.thinkingLevels();
    const idx = levels.indexOf(level);
    if (idx < 0) return;
    this.effortDraft = null;
    if (this.effortSlider) this.animateEffortSliderTo(idx, cx);
    if (level !== this.store.state.thinking) this.fire("set_thinking", { level }, cx);
    else cx.notify();
    this.debug.mark();
  }

  // Text selected in a code block or a tool's output (codeview.js), on ⌘C.
  copySelection(text, cx) {
    cx.write_to_clipboard(text);
    this.lastCopy = { id: "code-selection", len: text.length, text: text.slice(0, 500) };
    this.flash(`Copied ${text.length} character${text.length === 1 ? "" : "s"}`, cx);
  }

  copy(id, text, cx) {
    cx.write_to_clipboard(text ?? "");
    this.copied = (text ?? "").length;
    this.copiedAt.set(id, Date.now());
    this.lastCopy = { id, len: (text ?? "").length };
    if (id.startsWith("code:")) this.setCodeProps(id.slice(5), null, cx);
    this.debug.mark();
    cx.notify();
  }

  // Edit and resend: the message's text back in the composer. The person's own messages
  // only: a report card (`from`) is another agent's.
  editResend(it, cx) {
    if (it.kind !== "user" || it.from) return;
    this.composer.set(typedText(it));
    this.composer.focus();
    this.debug.mark();
    cx.notify();
  }

  // An image or diagram, big, in a dialog over the window.
  enlarge(path, size, cx) {
    const rel = homeRel(path, appHome());
    if (!rel) return this.flash("Can't show a file outside the app's folder", cx);
    const w = Math.min(1400, Math.max(320, (size?.w ?? 900) + 48));
    const h = Math.min(1000, Math.max(240, (size?.h ?? 600) + 80));
    this.enlarged = path;
    openOverlay({ mod: MOD, kind: "dialog", width: 0.85, height: 0.85, props: { viewer: { path: rel, w: size?.w ?? null, h: size?.h ?? null, want: [w, h] } } });
    this.debug.mark();
  }

  // An SVG's natural size, from its viewBox / width / height (read once, off
  // render). Raster images come with theirs (items' `imageSizes`): the mod
  // can't read them (no fs.read grant), and a size read late would resize a drawn row.
  svgSize(path) {
    if (!path) return null;
    if (this.svgSizes.has(path)) return this.svgSizes.get(path);
    if (/\.svg$/i.test(path)) (this.svgWanted ??= new Set()).add(path);
    return null;
  }

  loadSizes(cx) {
    const want = [...this.svgWanted];
    this.svgWanted.clear();
    for (const p of want) this.svgSizes.set(p, null);
    cx.spawn(async (cx) => {
      for (const p of want) {
        try {
          const sz = await readSvgSize(p);
          if (sz) this.svgSizes.set(p, sz);
        } catch {}
      }
      cx.notify();
    });
  }

  absPath(path) {
    return /^(\/|[A-Za-z]:[\\/])/.test(path) ? path : `${this.cwd ?? this.store.state.cwd}/${path}`;
  }

  // A file a tool touched, in an editor (files.js).
  openFile(path, line, cx) {
    const me = this.myPane();
    // Absolute: /…, or C:\… on Windows. A network path (\\server\…) is refused in openFile.
    const abs = this.absPath(path);
    this.lastOpen = { path: abs, line, at: Date.now(), how: null };
    cx.spawn(async (cx) => {
      try {
        const r = await openFile({ path: abs, line, cwd: this.cwd ?? this.store.state.cwd, pane: me?.pane, tab: me?.tab, space: this.place?.space });
        this.lastOpen.how = r.how;
        if (r.terminal) {
          this.editorTerm = { address: r.terminal, at: Date.now(), seen: false };
        }
      } catch (e) {
        this.lastOpen.how = "failed";
        this.flash(`open ${path}: ${message(e)}`, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // A link clicked in markdown the chat draws (links.js): a web page in the browser, a local file in the
  // editor, as a tool card's path. Anything else is refused out loud, not dropped.
  openLink(url, cx) {
    const to = linkTarget(url);
    if (to.kind === "web") openWebUrl(to.url, cx, { layout, setShared, run });
    else if (to.kind === "file") {
      // A tool's path exists; a link's may not (or be a folder): say so, not an empty editor. fs/promises
      // reads only under home; readTextFile reads anywhere: null when absent, an error for a folder (and for
      // a binary or a big file, which open).
      cx.spawn(async (cx) => {
        const why = await readTextFile(this.absPath(to.path)).then((t) => (t === null ? "no such file" : null),
          (e) => (/directory|os error 21\b/i.test(message(e)) ? "it's a folder" : null));
        if (why) this.flash(`Not opening ${to.path}: ${why}`, cx);
        else this.openFile(to.path, to.line, cx);
      });
    } else this.flash(`Not opening ${to.url || "an empty link"}: only web pages and local files open`, cx);
  }

  // Extension statuses: the non-empty ones, minus those hidden from the footer.
  visibleStatuses() {
    if (this.caps()?.extensionUi === false) return []; // this agent has no extension UI
    const hidden = new Set(this.prefs.hiddenStatuses);
    return this.store.state.statuses.map((x) => ({ key: x.key, spans: x.spans, text: spansText(x.spans).trim() }))
      .filter((x) => x.text && !hidden.has(x.key));
  }

  hiddenStatuses() {
    const hidden = new Set(this.prefs.hiddenStatuses);
    return this.store.state.statuses.filter((x) => hidden.has(x.key) && spansText(x.spans).trim());
  }

  widgetOpen(key) {
    return Boolean(this.prefs.widgetsOpen[key]);
  }

  more(id, cx) {
    this.fire("tool_output", { item: id }, cx, (d) => {
      this.full.set(id, d?.text ?? "");
      this.syncOutputs(cx);
      this.debug.mark();
    });
  }

  // The click handlers' code, by name (also `chat.click:<name>`).
  control(name, cx) {
    const what = name;
    const d = this.store.state.dialog;
    switch (what) {
      case "chip:unified": return this.setUnifiedOpen(!this.unifiedOpen, cx);
      case "chip:provider": return this.openProviderPicker(cx);
      case "chip:model": return this.openModelPicker(cx);
      case "chip:thinking": return this.openThinkingPicker(cx);
      case "chip:effort": return this.setEffortOpen(!this.effortOpen, cx);
      case "chip:context": return this.setContextOpen(!this.contextOpen, cx);
      case "context:compact": this.setContextOpen(false, cx); return this.fire("compact", {}, cx);
      case "chip:permission": return this.openModePicker(cx);
      case "auto-resume:arm": this.autoResumeOverride = true; this.flash("Auto-resume armed for this chat", cx); break;
      case "auto-resume:cancel": this.autoResumeOverride = false; this.flash("Auto-resume paused for this chat", cx); break;
      case "ctx:folder": return this.setFolderOpen(!this.folderOpen, cx);
      case "ctx:run-mode": return this.toggleWorktreeMode(cx);
      case "tools:connect": return this.connectHerdrTools(cx);
      case "tools:dismiss": this.toolsDismissed = true; break;
      case "quick:yes-all": {
        const qp = detectQuestionPrompt(this.store.items);
        if (!qp || this.store.working() || this.store.state.dialog) break;
        this.quickPicks = null;
        this.dismissedQuickId = qp.itemId;
        this.timeline.toBottom();
        this.fire("send", { text: qp.reply, mode: "auto" }, cx);
        break;
      }
      case "quick:dismiss":
        this.quickPicks = null;
        this.dismissedQuickId = detectQuestionPrompt(this.store.items)?.itemId ?? this.dismissedQuickId;
        break;
      case "quick:submit": {
        const qp = detectQuestionPrompt(this.store.items);
        if (!qp || this.store.working() || this.store.state.dialog || !(qp.questions?.length >= 1)) break;
        const picks = this.quickPicks?.itemId === qp.itemId ? this.quickPicks.picks : new Map();
        const text = formatQuickAnswers(qp.questions, picks);
        if (!text) return this.flash("Pick an option for every question first", cx);
        this.quickPicks = null;
        this.dismissedQuickId = qp.itemId;
        this.timeline.toBottom();
        this.fire("send", { text, mode: "auto" }, cx);
        break;
      }
      case "dialog:yes-all": {
        const a = this.dialog.form?.acceptAll?.();
        if (a) return this.answer("answers", a, cx);
        break;
      }
      case "tui:offline": return this.openTerminalInstead(cx);
      case "handoff:return": return this.returnToChat(cx);
      case "handoff:show": return this.showHandoff(cx);
      case "handoff:close": return this.closeTui(cx);
      case "handoff:cancel": this.confirmClose = null; break;
      case "conflict:go": return this.goToConflict(cx);
      case "conflict:take": return this.fire("take_over", {}, cx);
      case "statuses": return this.setStatusesOpen(!this.statusesOpen, cx);
      case "update:restart": this.updater.want(); break;
      case "branch": {
        const what = this.store.state.git?.name;
        if (!what) return;
        cx.write_to_clipboard(what);
        this.copied = what.length;
        this.lastCopy = { id: "branch", len: what.length, text: what };
        return this.flash(`Copied ${what}`, cx);
      }
      case "status:toggle-hidden": this.showHidden = !this.showHidden; break;
      case "plan": this.planOpen = !this.planOpen; break;
      case "tasks": this.tasksOpen = !this.tasksOpen; break;
      case "swarm:open": {
        const info = swarmStripState(this.swarmIndex, { terminal: this.conn?.terminal ?? null, cwd: this.cwd || this.store.state.cwd });
        const now = Date.now();
        if (info?.swarmId) setShared("swarm.focus", { swarmId: info.swarmId, terminal: this.conn?.terminal ?? null, at: now });
        setShared("panel.ask", { op: "open", id: "swarm", at: now });
        break;
      }
      case "latest": this.timeline.toBottom(); break;
      case "send": return this.send(cx);
      case "peek:tab": return this.openAsTab(cx);
      case "peek:close": return this.closePeek();
      case "side:to-main": {
        const text = this.store.lastAssistantText();
        if (!text || !this.sideOf) return this.flash("Nothing to send to main chat yet", cx);
        const livePanes = panes();
        const paneMap = shared("herdr-chat.panes");
        const byChat = paneMap && typeof paneMap === "object"
          ? Object.values(paneMap).find((e) => e?.chat === this.sideOf && livePanes.some((p) => p.pane === e.pane))
          : null;
        const me = this.myPane();
        const savedAlive = this.sideParentPane && livePanes.some((p) => p.pane === this.sideParentPane) ? this.sideParentPane : null;
        const sibling = me ? livePanes.find((p) => p.tab === me.tab && p.pane !== me.pane && p.mod === MOD) : null;
        const targetPane = byChat?.pane ?? savedAlive ?? sibling?.pane ?? null;
        const targetChat = byChat?.chat ?? (targetPane && paneMap?.[targetPane]?.chat) ?? this.sideOf;
        if (!targetPane) {
          cx.write_to_clipboard?.(text);
          return this.flash("Parent chat is closed. Copied answer to clipboard.", cx);
        }
        this.sideParentPane = targetPane;
        setShared(`${MAIN_DRAFT_PREFIX}${targetChat}`, { text, fromTitle: this.sideTitle, ts: Date.now() });
        run("pane.focus", { pane: targetPane });
        return this.flash("Sent answer to main chat composer", cx);
      }
      case "side:close": {
        if (this.sideOf) {
          setShared(`${SIDE_ALIVE_PREFIX}${this.chat}`, null);
          setShared(`${SIDE_INBOX_PREFIX}${this.chat}`, null);
        }
        const me = this.myPane();
        run("pane.close", me?.pane ? { pane: me.pane } : {});
        return;
      }
      case "stop": return this.abort(cx);
      case "restart":
        if (this.conn.status === "stopped" || this.conn.status === "failed") { this.byeAt = null; this.conn.restart(); }
        else this.fire("resume", {}, cx);
        break;
      case "dialog:submit": return this.answer("submit", null, cx);
      case "dialog:cancel": return this.answer("cancel", null, cx);
      default:
        if (what.startsWith("switch:")) {
          const target = what.slice(7);
          if (PROVIDERS.includes(target)) return this.switchProvider(target, { continueNow: Boolean(this.store.state.rateLimit) }, cx);
          break;
        }
        if (what.startsWith("quick:pick:")) {
          const [, , qiRaw, oiRaw] = what.split(":");
          const qi = Number(qiRaw), oi = Number(oiRaw);
          const qp = detectQuestionPrompt(this.store.items);
          if (!qp || this.store.working() || this.store.state.dialog) break;
          const q = qp.questions?.[qi];
          const opt = q?.options?.[oi];
          if (!opt) break;
          if (qp.questions.length === 1 && !q.multiSelect) {
            this.quickPicks = null;
            this.dismissedQuickId = qp.itemId;
            this.timeline.toBottom();
            this.fire("send", { text: opt.reply, mode: "auto" }, cx);
            break;
          }
          if (this.quickPicks?.itemId !== qp.itemId) {
            this.quickPicks = { itemId: qp.itemId, picks: new Map() };
          }
          if (q.multiSelect) {
            const prev = this.quickPicks.picks.get(qi);
            const set = prev instanceof Set ? new Set(prev) : new Set();
            if (set.has(oi)) set.delete(oi);
            else set.add(oi);
            if (set.size > 0) this.quickPicks.picks.set(qi, set);
            else this.quickPicks.picks.delete(qi);
          } else {
            this.quickPicks.picks.set(qi, oi);
          }
          break;
        }
        if (what.startsWith("dialog:choice:")) {
          const ch = d?.choices?.find((x) => x.id === what.slice(14));
          if (ch) return this.answer("choice", this.dialog.choiceAnswer(ch), cx);
          break;
        }
        if (what.startsWith("dialog:reason:")) { this.dialog.field?.set_value?.(what.slice(14)); break; }
        if (what.startsWith("dialog:other:")) { // dialog:other:<question index>:<text>
          const [qi, ...rest] = what.slice(13).split(":");
          this.dialog.form?.setOther(Number(qi), rest.join(":"));
          break;
        }
        if (what.startsWith("picker:scope:")) return this.picker?.scope(Number(what.slice(13)), cx);
        if (what.startsWith("picker:")) return this.picker?.choose(Number(what.slice(7)), cx);
        if (what.startsWith("copy:")) {
          const it = this.store.get(what.slice(5));
          if (it) this.copy(`msg:${it.id}`, it.kind === "user" ? typedText(it) : it.text ?? "", cx);
          break;
        }
        if (what.startsWith("edit:")) {
          const it = this.store.get(what.slice(5));
          if (it) this.editResend(it, cx);
          break;
        }
        if (what.startsWith("enlarge:chip:")) {
          const ch = this.composer.chips[Number(what.slice(13))];
          if (ch?.path) this.enlarge(ch.path, ch.size, cx);
          break;
        }
        if (what.startsWith("chip-x:")) {
          this.composer.removeChip(Number(what.slice(7)));
          break;
        }
        if (what.startsWith("enlarge:")) {
          const [, id, k] = what.split(":");
          const it = this.store.get(id);
          const b = it?.blocks?.[Number(k)];
          if (b?.type === "image") { if (b.path) this.enlarge(b.path, b.size ?? null, cx); break; }
          const svg = b?.svg;
          const img = svg ?? it?.images?.[Number(k)] ?? it?.imagePaths?.[Number(k)];
          if (img) this.enlarge(img, svg ? this.svgSize(svg) : it.imageSizes?.[Number(k)] ?? null, cx);
          break;
        }
        if (what.startsWith("open:")) {
          const it = this.store.get(what.slice(5));
          const d = it?.detail;
          if (d?.path) this.openFile(d.path, lineOf(d), cx);
          break;
        }
        if (what.startsWith("queue:")) {
          const [, op, id] = what.split(":");
          return this.queueRow(op, id, cx);
        }
        if (what.startsWith("widget:")) {
          const k = what.slice(7);
          this.prefs.widgetsOpen[k] = !this.prefs.widgetsOpen[k];
          savePrefs(this.prefs);
          break;
        }
        if (what.startsWith("status:hide:") || what.startsWith("status:show:")) {
          const k = what.slice(12);
          const set = new Set(this.prefs.hiddenStatuses);
          if (what.startsWith("status:hide:")) set.add(k); else set.delete(k);
          this.prefs.hiddenStatuses = [...set];
          savePrefs(this.prefs);
          break;
        }
        this.log(`unknown control ${name}`);
    }
    this.debug.mark();
    cx.notify();
  }

  commands(cx) {
    const queue = [];
    let wake = null;
    let stopped = false;
    const reader = cx.spawn(async () => {
      while (!stopped && !this.closed) {
        const c = await nextCommand();
        if (stopped || this.closed) return;
        queue.push(c);
        if (wake) wake();
      }
    });
    const worker = cx.spawn(async (cx) => {
      while (!stopped && !this.closed) {
        if (!queue.length) await new Promise((r) => (wake = r));
        wake = null;
        if (stopped || this.closed) return;
        const c = queue.shift();
        if (c == null) continue;
        try {
          this.command(c, cx);
        } catch (e) {
          this.log(`command ${c}: ${message(e)}`);
        }
        this.debug.mark();
        cx.notify();
      }
    });
    this._stopCommands = () => {
      stopped = true;
      if (wake) { const w = wake; wake = null; w(); }
      reader?.cancel?.();
      worker?.cancel?.();
    };
  }

  command(c, cx) {
    this.log(`command ${c}`);
    // codesel:<block key>:<line>:<col>:<line>:<col>: select in a code block, as a drag does (E2E).
    if (c.startsWith("codesel:")) {
      const [r0, c0, r1, c1] = c.split(":").slice(-4).map(Number);
      const key = c.slice(8).split(":").slice(0, -4).join(":");
      const v = this.codeSel.get(key);
      if (v) { v.sel = { a: { r: r0, c: c0 }, b: { r: r1, c: c1 } }; v.focus.focus(); cx.notify((key.startsWith("out:") ? this.outputViews.get(key.slice(4)) : this.codeViews.get(key))?.entity); }
      else this.log(`codesel: no code block ${key}`);
      return;
    }
    if (c === "focus") this.focusInput(); else if (c.startsWith("toggle:")) this.toggle(c.slice(7), cx);
    else if (c.startsWith("click:")) this.control(c.slice(6), cx);
    else if (c.startsWith("scroll:by:")) {
      const dy = Number(c.slice(10));
      if (Number.isFinite(dy)) this.timeline.scrollBy(dy); else this.log(`scroll:by: not a number: ${c.slice(10)}`);
    }
    else if (c === "scroll:up") this.timeline.scrollBy(600);
    else if (c === "scroll:down") this.timeline.scrollBy(-600);
    else if (c.startsWith("key:")) this.action(`herdrchat_${c.slice(4)}`, cx);
    else if (c.startsWith("drop:")) this.drop(c.slice(5).split(","), cx);
    else if (c.startsWith("hover:")) this.setHover(c.slice(6) || this.hover, Boolean(c.slice(6)), cx);
    else if (c.startsWith("svghover:")) this.setSvgHover(c.slice(9) || this.svgHover, Boolean(c.slice(9)), cx);
    else if (c === "clear") this.composer.clear();
    else if (c.startsWith("wheel:")) this.wheel(Number(c.slice(6)), cx);
    else if (c === "outside") this.outside(cx);
    else if (c.startsWith("shortcut:")) this.shortcut(c.slice(9), cx, { command: true });
    else if (c.startsWith("type:")) { this.composer.set(this.composer.value + c.slice(5)); this.updateMenu(cx); } // E2E: when the window drops keys
  }

  // ---- terminal hand-offs ----------------------------------------------------------

  showTranscript(cx) {
    // The host's pane is hidden (a zoom can't show it): a peek over the tab.
    const term = this.conn.hostTerminal();
    if (!term) return this.flash("The chat's host isn't running", cx);
    run("terminal.peek", { terminal: term.address });
    this.transcript = "peek";
    this.debug.mark();
    cx.notify();
  }

  // mode "session": the chat's session in the agent's TUI (op handoff → its
  // argv, then resume); "utility": a built-in's own argv (/login, /settings),
  // in the chat's folder, then resume. Either runs in a terminal with no pane,
  // shown in a dialog over the chat (openTermDialog): the chat stays where it
  // is, and the dialog closes when the terminal ends. `input`: typed into the
  // terminal once the agent is idle ("/login"), so the person lands on that screen.
  startHandoff(mode, name, cx, utilityArgv, input) {
    if (this.sub) return this.flash(`/${name} isn't available in a sub-agent's chat: its parent drives this session (/transcript shows the host's terminal)`, cx);
    if (this.handoff) return this.flash(`${this.providerName()}'s terminal is already open`, cx);
    this.handoff = { mode, name, terminal: null, at: Date.now(), overlay: null };
    chatlog("handoff start", { chat: this.chat, mode, name });
    this.debug.mark();
    cx.spawn(async (cx) => {
      try {
        const cfg = await readConfig();
        // The TUI's command: the adapter's (e.g. `claude --resume <id>`). The
        // person's settings `<agent>.tui` replaces the program, keeping its arguments.
        const prog = cfg.agent(this.providerId()).tui;
        let argv;
        if (mode === "session") {
          let d = null;
          try {
            d = await this.req("handoff", {}, cx, { timeout: this.conn.status === "connected" ? 20000 : 2000 });
          } catch (e) {
            // Host unreachable (Reconnecting…): rebuild the command from the registry, so the terminal UI is always one click away.
            if (this.conn.status === "connected") throw e;
            chatlog("offline terminal fallback", { chat: this.chat, status: this.conn.status, why: message(e) });
            d = { argv: this.offlineTuiArgv(cfg) };
          }
          if (!d?.argv?.length) throw new Error("this chat has no session yet");
          argv = prog ? withProgram(d.argv, prog) : [...d.argv];
        } else argv = prog ? withProgram(utilityArgv, prog) : [...utilityArgv];
        // No herdr.space/tab labels: no pane, so the layout and the chat's tab stay as they are.
        const r = await hc(["run", "--bg", "--json", "--no-parent", "--name", `chat-tui-${this.chat}`, "--cwd", this.cwd ?? this.store.state.cwd ?? "/",
          "--label", `herdr-chat.tui=${this.chat}`, "--", ...argv]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc run failed");
        this.handoff.terminal = JSON.parse(r.stdout).address;
        this.handoff.argv = argv;
        this.log(`handoff ${name}: ${argv.join(" ")} in ${this.handoff.terminal}`);
        this.openTermDialog();
        // The host owns the hand-off: it watches this terminal and resumes when it ends.
        if (mode === "session") this.req("handoff_started", { terminal: this.handoff.terminal }, cx)
          .then(() => { this.handoff && (this.handoff.reported = true); }, () => {});
        if (input) this.typeWhenIdle(this.handoff.terminal, input);
      } catch (e) {
        chatlog.error(`handoff ${name}`, e);
        chatFlush(cx);
        this.flash(`/${name}: ${message(e)}`, cx);
        const wasSession = this.handoff?.mode === "session"; // (a utility never stopped the agent)
        this.handoff = null;
        if (wasSession && this.store.state.phase === "handoff") this.fire("resume", {}, cx);
      }
      this.debug.mark();
      cx.notify();
    });
  }

  // The agent's terminal command for this chat's session, without the host (registry: provider, session file).
  // Claude only: its resume command is `claude --resume <session id>`; the other agents' commands come from the host.
  offlineTuiArgv(cfg) {
    const e = this.conn.entry;
    const id = String(e?.sessionFile ?? "").split("/").pop()?.replace(/\.jsonl$/, "");
    if (this.providerId() !== "claude" || !id) throw new Error(`the host is down and ${this.providerName()}'s terminal command needs it: Restart the chat first`);
    return [cfg.agent("claude").command || "claude", "--resume", id];
  }

  // The stuck chat's way out (Reconnecting…, host stopped): stop its host, then continue the same session in the terminal UI.
  openTerminalInstead(cx) {
    const term = this.conn.hostTerminal();
    if (term) { this.log(`terminal instead: closing host ${term.address}`); run("terminal.kill", { terminal: term.address }); }
    this.conn.status !== "connected" && (this.handoff = null);
    this.startHandoff("session", "tui", cx);
  }

  // The hand-off's terminal in a dialog over the window, under termbar.js's bar.
  openTermDialog() {
    const h = this.handoff ?? (this.store.state.handoff?.terminal ? { mode: "session", name: "tui", terminal: this.store.state.handoff.terminal } : null);
    if (!h?.terminal) return;
    const agent = this.providerName();
    const termbar = { terminal: h.terminal, mode: h.mode, provider: this.providerId(), agent,
      title: h.name === "tui" ? `${agent} · terminal UI` : `${agent} · /${h.name}` };
    h.overlay = openOverlay({ kind: "dialog", modal: true, width: 0.86, height: 0.86, layout: { type: "column", children: [
      { type: "block", size: { px: 40 }, content: { mod: MOD, props: { termbar } } },
      { type: "block", content: { terminal: h.terminal } },
    ] } });
    if (!this.handoff) this.handoff = { ...h, at: Date.now(), seen: true, reported: true };
  }

  // Types `text` into a terminal once its agent is idle (`hc wait`, then `hc send --if idle`).
  typeWhenIdle(terminal, text) {
    hc(["wait", terminal, "--timeout", "30", "--json"])
      .then(() => hc(["send", terminal, text, "--if", "idle", "--json"]))
      .then((r) => this.log(`typed ${text} into ${terminal}: ${(r?.stdout ?? "").trim()}`), (e) => this.log(`typing ${text} into ${terminal}: ${message(e)}`));
  }

  // A host that owns the hand-off (state.handoff) resumes by itself; an older one is asked to.
  hostOwnsHandoff() {
    return "handoff" in this.store.state;
  }

  finishHandoff(cx) {
    const h = this.handoff;
    this.handoff = null;
    this.confirmClose = null;
    if (h.overlay) closeOverlay(h.overlay);
    this.log(`handoff ${h.name} finished`);
    chatlog("handoff end", { chat: this.chat, name: h.name, mode: h.mode, ms: Date.now() - h.at, reported: Boolean(h.reported) });
    if (h.mode === "utility" || !this.hostOwnsHandoff() || !h.reported) this.fire("resume", {}, cx);
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    this.debug.mark();
  }

  // The banner's Show it: the hand-off's terminal in its dialog again (closed, or
  // gone with an app restart), else its tab when Open as tab gave it one.
  showHandoff(cx) {
    const term = this.handoff?.terminal ?? this.store.state.handoff?.terminal ?? null;
    if (!term) return;
    const pane = panes().find((p) => p.terminal === term);
    if (pane) run("pane.focus", { pane: pane.pane });
    else this.openTermDialog();
    this.debug.mark();
    cx.notify();
  }

  // The banner's Return to chat: a TUI still running is closed first, after a confirm.
  returnToChat(cx) {
    const term = this.store.state.handoff?.terminal ?? this.handoff?.terminal ?? null;
    const live = term && terminals().some((t) => t.address === term && t.state === "live");
    if (live) {
      this.confirmClose = Date.now();
      this.debug.mark();
      cx.notify();
      return;
    }
    this.closeTui(cx);
  }

  closeTui(cx) {
    const term = this.store.state.handoff?.terminal ?? this.handoff?.terminal ?? null;
    this.confirmClose = null;
    if (term) run("terminal.kill", { terminal: term });
    if (this.handoff?.overlay) closeOverlay(this.handoff.overlay);
    this.log(`return to chat${term ? `: closed ${term}` : ""}`);
    this.handoff = null;
    this.fire("resume", {}, cx);
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me.pane });
    this.refocus(cx);
    this.debug.mark();
    cx.notify();
  }

  // The conflict banner's Go to that chat: its own pane (the layout document), else its host's terminal.
  goToConflict(cx) {
    const c = this.store.state.conflict;
    if (!c) return;
    cx.spawn(async (cx) => {
      try {
        this.docPanes = modPanes(await readDoc(), MOD);
      } catch {}
      const other = this.docPanes?.find((x) => x.props?.chat === c.chat && panes().some((p) => p.pane === x.pane));
      if (other) {
        run("tab.select", { id: other.tab });
        run("pane.focus", { pane: other.pane });
      } else if (c.terminal) run("agent.focus", { terminal: c.terminal });
      else this.flash("The other chat isn't open in this window", cx);
      this.debug.mark();
      cx.notify();
    });
  }

  stopTasks() {
    globalThis[LIVE_VIEWS]?.delete(this);
    if (this.viewer) { this.viewer.close?.(); return; }
    if (this.termbar) { this.termbar.dispose?.(); return; }
    this.closed = true;
    this.closedAt = Date.now();
    chatlog("view stopped", { chat: this.chat, by: String(new Error().stack).slice(0, 400) });
    chatlog.flush?.(true);
    this.tickTimer?.cancel?.();
    this.tickTimer = null;
    this.fastTimer?.cancel?.();
    this.fastTimer = null;
    this.bootFocusTimer?.cancel?.();
    this.bootFocusTimer = null;
    this.lookupPlaceTimer?.cancel?.();
    this.lookupPlaceTimer = null;
    for (const t of this.refocusTimers ?? []) t?.cancel?.();
    this.refocusTimers = [];
    this._keysInitTask?.cancel?.();
    this._keysInitTask = null;
    this._updaterInitTask?.cancel?.();
    this._updaterInitTask = null;
    this._stopKeys?.();
    this._stopKeys = null;
    this._stopCommands?.();
    this._stopCommands = null;
    this.debug?.close?.();
    this.conn?.close?.();
  }

  close() {
    this.stopTasks();
    if (this.viewer || this.termbar) return;
    if (this.sideOf) {
      setShared(`${SIDE_ALIVE_PREFIX}${this.chat}`, null);
      setShared(`${SIDE_INBOX_PREFIX}${this.chat}`, null);
    }
    this.releaseEffortSlider();
    owners.delete(this.uid);
    const paneId = this._publishedPaneId ?? this.place?.pane ?? null;
    if (paneId) unpublishChatPane(paneId);
    this._publishedPaneId = null;
  }

  // ---- a sub-agent's chat ----------------------------------------------------------

  subTerm() {
    return this.sub ? terminals().find((t) => t.address === this.sub) ?? null : null;
  }

  subStatus() {
    return agents().find((a) => a.address === this.sub)?.status ?? this.subTerm()?.status ?? null;
  }

  subKey() {
    const k = this.subTerm();
    return `${k?.state}:${this.subStatus()}:${k?.name}:${k?.parent}`;
  }

  closePeek() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  // Open as tab: the chat in a tab of the parent's space (the one already open, if any). The host
  // stays paneless, under its parent: a tab closed (which ends its panes' terminals) leaves it running.
  openAsTab(cx) {
    const k = this.subTerm();
    const all = terminals();
    const parent = k?.parent ? all.find((t) => t.address === k.parent) : null;
    const tabOf = (addr) => parent?.labels?.["herdr.tab"] ?? panes().find((p) => p.terminal === addr)?.tab ?? null;
    const ptab = parent ? tabOf(parent.address) : null;
    const space = parent?.labels?.["herdr.space"] ?? spaces().find((sp) => sp.tabs.some((x) => x.id === ptab))?.id ?? focused()?.space ?? null;
    const name = k?.name || this.displayName();
    const provider = this.store.state.provider ?? this.conn.provider ?? this.provider ?? null;
    cx.spawn(async (cx) => {
      let open = null;
      try {
        open = modPanes(await readDoc(), MOD).find((x) => x.props?.chat === this.chat && x.props?.subagent && panes().some((p) => p.pane === x.pane));
      } catch {}
      if (open) {
        run("tab.select", { id: open.tab });
        run("pane.focus", { pane: open.pane });
      } else {
        run("tab.new", { name: name.length > 32 ? name.slice(0, 31) + "…" : name, ...(space ? { space } : {}), mod: MOD,
          props: { chat: this.chat, subagent: this.sub, ...(provider ? { provider } : {}), ...(this.cwd ? { cwd: this.cwd } : {}) } });
      }
      this.log(`open as tab: ${open ? `tab ${open.tab} already has it` : `new tab in ${space ?? "the focused space"}`}`);
      this.closePeek();
      this.debug.mark();
      cx.notify();
    });
  }

  // The bar on top of a sub-agent's chat, as the peek mod draws it: who, how it's doing, from whom.
  subBar(t) {
    const k = this.subTerm();
    const st = this.subStatus();
    const parent = k?.parent ? terminals().find((p) => p.address === k.parent) : null;
    const words = { working: "working", blocked: "needs you", done: "finished", idle: "idle", error: "error" };
    const color = st === "error" ? t.ansi1 : t[st] ?? t.dim;
    const button = (id, label, what) => div().id(id).flex_none().px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.control(what, cx)).child(label);
    const ended = k?.state !== "live";
    return h_flex().id("sub-bar").flex_none().h(34).w_full().px(12).gap(8).items_center().bg(t.surface).border_b_1().border_color(t.border).text_size(12)
      .child(st === "working" && !ended ? spinner(11) : div().w(12).flex_none().text_color(color).child(ended ? "·" : st === "idle" ? "○" : "●"))
      .child(div().truncate().font_semibold().text_color(t.foreground).child(k?.name || k?.template || this.displayName()))
      .child(div().flex_none().text_color(ended ? t.dim : color).child(ended ? "ended" : words[st] ?? st ?? ""))
      .when(Boolean(parent), (e) => e.child(div().truncate().text_color(t.dim).child(`from ${parent.name || parent.address}`)))
      .child(div().flex_1())
      .when(this.peekMode && !ended, (e) => e.child(button("sub-tab", "↗ Open as tab", "peek:tab")))
      .when(this.peekMode, (e) => e.child(button("sub-close", "✕", "peek:close")));
  }

  sideBar(t) {
    const accent = t.accent ?? t.foreground;
    const answerReady = Boolean(this.store.lastAssistantText());
    const button = (id, label, what) => div().id(id).flex_none().px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.control(what, cx)).child(label);
    return h_flex().id("side-bar").flex_none().h(32).w_full().px(12).gap(8).items_center()
      .bg(t.surface ?? t.background).border_b_1().border_color(t.border).text_size(12)
      .child(icon("message", 12).text_color(accent))
      .child(div().flex_none().font_semibold().text_color(t.foreground).child("Side chat"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${this.sideTitle || "linked"}`))
      .when(Boolean(this.pendingSideContext), (e) => e.child(div().flex_none().px(6).py(1).rounded(5)
        .bg(alpha(accent, 0.14)).text_size(10.5).font_medium().text_color(accent).child("context ready")))
      .when(answerReady, (e) => e.child(button("side-to-main", "→ To main", "side:to-main")))
      .child(button("side-close", "✕", "side:close"));
  }

  // ---- what the E2E reads -------------------------------------------------------

  dump() {
    const s = this.store.state;
    const host = this.conn.hostTerminal();
    const me = this.myPane();
    const m = this.composer.menu;
    // Built here too, not taken from the last render: a window that isn't drawn (locked screen) doesn't render.
    const rows = buildRows(this.store.items, s);
    const group = (r) => {
      const open = this.groups.get(r.id) ?? defaultOpen(r);
      return { items: r.items.map((x) => x.id), open, cards: groupCards(r, open, rows.children).map((x) => x.id) };
    };
    return {
      chat: this.chat, cwd: this.cwd, props: props(), renders: this.renders ?? 0,
      sub: this.sub, peekMode: this.peekMode, subStatus: this.sub ? this.subStatus() : null, subState: this.subTerm()?.state ?? null,
      connection: { status: this.conn.status, error: this.conn.error, connects: this.conn.connects, autoStart: this.conn.autoStart, link: this.conn.link?.kind ?? null },
      seq: this.store.seq, snapshots: this.store.snapshots,
      provider: s.provider ?? this.conn.provider ?? this.provider ?? null, providerName: this.providerName(),
      capabilities: s.capabilities ?? null, permissionMode: s.permissionMode ?? null,
      phase: s.phase, error: s.error, model: s.model ? `${s.model.provider}/${s.model.id}` : null, thinking: s.thinking,
      sessionFile: s.sessionFile, sessionName: s.sessionName, usage: s.usage, limits: s.limits ?? null, queue: s.queue,
      tasks: runningTasks(s).length ? { running: runningTasks(s).length, listed: s.tasks.length, open: Boolean(this.tasksOpen) } : null,
      plan: s.plan?.steps?.length ? { ...planProgress(s.plan), steps: s.plan.steps.map((x) => [x.text, x.status]), open: Boolean(this.planOpen) } : null,
      dialog: this.dialogDump(),
      statuses: s.statuses.map((x) => ({ key: x.key, text: x.spans.map((y) => y.text).join("") })),
      widgets: s.widgets.map((w) => w.key), commands: s.commands.length, commandNames: s.commands.map((c) => c.name),
      items: this.store.items.map((it) => ({ id: it.id, kind: it.kind, ...(it.parent ? { parent: it.parent } : {}), ...(it.status ? { status: it.status } : {}), ...(it.streaming ? { streaming: true } : {}),
        ...(it.detail?.type === "agent" ? { live: cardLive(it, rows.children).map((x) => x.id) } : {}),
        ...(it.kind === "user" ? { text: it.text.slice(0, 200), source: it.source, from: it.from ?? null, skills: skillsOf(it).map((s) => s.name) } : {}),
        ...(it.kind === "tool" ? { name: it.name, title: it.title, images: it.images ?? [], ...(it.noResult ? { noResult: true } : {}) } : {}),
        ...(it.kind === "assistant" ? { len: it.text.length, stopReason: it.stopReason ?? null } : {}),
        ...(it.kind === "notice" ? { level: it.level, text: (it.text ?? "").slice(0, 200), source: it.source ?? null } : {}) })),
      hasOlder: this.store.hasOlder, held: this.store.held, loadingOlder: this.loadingOlder || Boolean(this.olderWanted),
      expanded: [...this.expanded], full: [...this.full.keys()],
      sticky: this.timeline.sticky, top: Math.round(this.timeline.top), viewH: this.timeline.viewH, scale: uiScale(), rowsAt: this.timeline.rowsAt(), shown: this.timeline.shown,
      composer: { text: this.composer.value, pills: this.composer.tokens().map((x) => ({ ...x.range, id: x.token.id, label: x.token.label ?? null })), cursor: this.composer.cursor, message: this.composer.message(), chips: this.composer.chips.map((c) => c.path), pending: this.composer.chips.filter((c) => c.pending).length, chipImages: this.composer.chips.map((c) => homeRel(c.path, appHome())), chipSizes: this.composer.chips.map((c) => c.size), chipsDrawn: this.composer.drawn, focused: this.composer.focused, context: this.composer.context(), history: this.composer.history ? this.composer.history.i : null },
      menu: m ? { kind: m.kind, query: m.query, start: m.start ?? null, sel: m.sel, top: m.top ?? 0, count: m.items.length,
        items: m.items.slice(0, 12).map((x) => (typeof x === "string" ? x : x.name)) } : null,
      picker: this.picker ? pickerDump(this.picker) : null,
      closedBy: this.closedBy ?? null, footerTier: this.footerTier ?? null, footerStatuses: this.footerStatuses ?? null, bottomH: this.bottomH ?? null, queueLabels: queueLabels(s).map((x) => x[0]), byeAt: this.byeAt ?? null,
      handoff: this.handoff, transcript: this.transcript, hostHandoff: s.handoff ?? null, conflict: s.conflict ?? null,
      confirmClose: Boolean(this.confirmClose),
      placeFrom: this.placeFrom, placeError: this.placeError ?? null, healed: this.healed ?? 0,
      hostHidden: this.hide?.hidden ?? null, hostNodePane: this.hide?.pane ?? null, hostNodeTab: this.hide?.tab ?? null, hideWrites: this.hide?.writes.length ?? 0, hideWaits: this.hide?.waits ?? 0, hidePhased: this.phased ?? 0, hideUnphased: this.unphased ?? 0,
      hideError: this.hide?.error ?? null, widths: this.widths ?? [],
      hostAgent: ((a) => (a ? { pane: a.pane, tab: a.tab, status: a.status, pinned: a.pinned } : null))(host && agents().find((x) => x.address === host.address)),
      windowActive: Boolean(appWindow()?.active), tabStatus: spaces().flatMap((sp) => sp.tabs).find((x) => x.id === me?.tab)?.status ?? null, fallback: this.fallback, redirects: this.redirects ?? 0, redirectsFromRender: this.redirectsFromRender ?? 0, seenSent: this.seenSent ?? null,
      hostTab: host?.labels?.["herdr.tab"] ?? null, tabPanes: panes().filter((p) => p.tab === me?.tab).map((p) => ({ pane: p.pane, terminal: p.terminal, mod: p.mod ?? null })),
      shortcuts: this.keysReady ? shortcuts() : null, keyErrors: keyErrors, lastShortcut: this.lastShortcut ?? null, lastNewChat: this.lastNewChat ?? null,
      reports: this.store.items.filter((it) => it.kind === "user" && it.from).map((it) => it.id),
      hover: this.hover, hoverActions: this.hover && this.hoverActions?.id === this.hover ? this.hoverActions.list : null,
      place: this.place, zoomed: me?.zoomed ?? null, zoomedPane: panes().find((p) => p.tab === me?.tab && p.zoomed)?.pane ?? null, paneTitle: me?.title ?? null, name: this.displayName(),
      tabName: spaces().flatMap((sp) => sp.tabs).find((x) => x.id === me?.tab)?.name ?? null, host: host ? { address: host.address, status: host.status } : null,
      hostPane: this.hostPane()?.pane ?? null, focusedPane: focused()?.pane ?? null,
      flash: this.flashText?.text ?? null, lastAnswer: this.lastAnswer ?? null, copied: this.copied ?? null,
      ops: this.ops.slice(-20).map((o) => ({ op: o.op, ok: o.ok, error: o.error, data: o.op === "send" || o.op === "abort" || o.op === "handoff" ? o.data : undefined })),
      log: this.logLines.slice(-30),
      // v2 view state
      width: this.width, colW: this.colW(), empty: this.isEmpty(),
      rows: space(rows).map((r) => ({ id: r.id, kind: r.kind, gap: r.gap, slot: r.slot, ...(r.kind === "group" ? group(r) : {}),
        ...(r.footer ? { footer: r.footer } : {}), ...(r.kind === "item" ? { item: r.item.kind } : {}) })),
      activity: this.activity(), lastCopy: this.lastCopy ?? null,
      codeViews: [...this.codeViews.keys()], codeBlocks: [...this.codeSel].map(([key, v]) => ({ key, linesW: Math.round(v.linesW), viewW: Math.round(v.viewW), sel: v.sel, focused: Boolean(v.focus?.is_focused?.()) })), lastOpen: this.lastOpen ?? null, editorTerm: this.editorTerm ?? null,
      statusesShown: this.visibleStatuses().map((x) => x.key), statusesHidden: this.prefs.hiddenStatuses, footerChips: this.footerChips ?? null, footerLimits: this.footerLimits ?? null, branch: this.branchShown ?? null,
      update: { ...this.updater.dump(this.conn.welcome), healing: this.healing ?? null },
      widgetsOpen: this.prefs.widgetsOpen, themeSent: Boolean(this.themeSent), themeOk: this.themeOk ?? null,
      enlarged: this.enlarged ?? null, svgHover: this.svgHover ?? null, svgSizes: Object.fromEntries(this.svgSizes),
      heightsSeen: this.timeline.heightsSeen?.dump() ?? null, thumbsSeen: this.thumbsSeen?.dump() ?? null,
      blocks: this.store.items.filter((it) => it.kind === "assistant" && it.blocks?.length).map((it) => ({ id: it.id, types: it.blocks.map((b) => b.type + (b.open ? "*" : "") + (b.type === "image" && b.error ? "!" : "")) })),
      renderError: this.renderError ?? null,
      settings: { font_family: settings()?.font_family ?? null, font: settings()?.font ?? null, dark: settings()?.dark ?? null },
    };
  }

  // ---- view -------------------------------------------------------------------------

  syncAutoResumeEpisode(s, now = Date.now()) {
    const rl = s?.rateLimit;
    if (!rl) {
      this.autoResumeEpisode = null;
      this.autoResumeOverride = null;
      this.lastAutoResumeSec = null;
      return null;
    }
    const key = `${rl.provider ?? ""}:${rl.resetAt ?? ""}:${rl.message ?? ""}`;
    if (this.autoResumeEpisode?.key === key) return this.autoResumeEpisode;
    const prev = this.autoResumeEpisode;
    const sameRetry = prev && prev.provider === (rl.provider ?? "") && prev.lastSentAt > 0 && now - prev.lastSentAt < 120_000;
    this.autoResumeEpisode = sameRetry
      ? { ...prev, key, message: rl.message ?? "", at: now, sending: false, refreshRequested: false }
      : { key, provider: rl.provider ?? "", message: rl.message ?? "", at: now, attempts: 0, lastSentAt: 0, sending: false, refreshRequested: false };
    return this.autoResumeEpisode;
  }

  autoResumeState(now = Date.now()) {
    const s = this.store.state;
    const ep = this.syncAutoResumeEpisode(s, now);
    return planAutoResume({
      rateLimit: s.rateLimit,
      providerId: this.providerId(),
      model: s.model,
      usageLimitsState: shared(USAGE_STATE_KEY),
      globalEnabled: Boolean(shared(USAGE_PREFS_KEY)?.autoResume),
      override: this.autoResumeOverride,
      episode: ep,
      now,
    });
  }

  tickAutoResume(cx, now = Date.now()) {
    if (this.sub || this.peekMode || this.viewer || this.termbar) return false;
    const s = this.store.state;
    if (!s.rateLimit) {
      if (!this.autoResumeEpisode && this.autoResumeOverride === null && this.lastAutoResumeSec === null) return false;
      this.autoResumeEpisode = null;
      this.autoResumeOverride = null;
      this.lastAutoResumeSec = null;
      return true;
    }
    const ep = this.syncAutoResumeEpisode(s, now);
    const ar = this.autoResumeState(now);
    let changed = false;
    const sec = ar.armed && ar.remainingMs !== null ? Math.ceil(ar.remainingMs / 1000) : null;
    if (sec !== this.lastAutoResumeSec) {
      this.lastAutoResumeSec = sec;
      changed = true;
    }
    if (ar.needsRefresh && ep) {
      ep.refreshRequested = true;
      setShared(USAGE_REFRESH_KEY, now);
    }
    if (ar.ready && this.conn.status === "connected" && !this.store.working() && !s.dialog) {
      ep.sending = true;
      ep.attempts += 1;
      ep.lastSentAt = now;
      if (s.phase === "exited" || s.phase === "error") {
        this.log("auto-resume: restarting exited host after quota reset");
        this.flash("Quota reset · Reconnecting…", cx);
        cx.spawn(async (cx) => {
          try { await this.req("resume", {}, cx); }
          catch (e) { this.flash(`resume: ${message(e)}`, cx); }
          finally { ep.sending = false; this.debug.mark(); cx.notify(); }
        });
        return true;
      }
      this.log(`auto-resume: ${ar.clearedByUsageLimits ? "usage-limits cleared" : "reset timer elapsed"}, sending continue`);
      this.flash("Quota reset · Resuming…", cx);
      this.timeline.toBottom();
      cx.spawn(async (cx) => {
        try { await this.req("send", { text: AUTO_RESUME_PROMPT, mode: "auto" }, cx); }
        catch (e) { this.flash(`send: ${message(e)}`, cx); }
        finally { ep.sending = false; this.debug.mark(); cx.notify(); }
      });
      return true;
    }
    return changed;
  }

  banner(t) {
    const c = this.conn;
    const s = this.store.state;
    // buttons: [[id, label, control]] (the first is the main one)
    const row = (color, iconEl, text, buttons = []) => h_flex().w_full().px(12).py(8).gap(10).items_center().rounded(10).border_1()
      .border_color(alpha(color, 0.35)).bg(alpha(color, 0.08)).text_size(12.5).text_color(t.foreground)
      .child(iconEl.text_color(color)).child(div().flex_1().min_w(0).child(text))
      .children(buttons.map(([id, label, what], i) => h_flex().id(id).flex_none().h(26).px(10).items_center().rounded(6).cursor_pointer()
        .bg(i === 0 ? t.solid : t.raised).text_color(i === 0 ? t.solid_foreground : t.foreground)
        .border_1().border_color(i === 0 ? t.solid : t.input).text_size(12).hover((x) => x.opacity(0.85))
        .on_click((_e, cx) => this.control(what, cx)).child(label)));
    const restart = (label) => [["banner-btn", label, "restart"], ["banner-tui", "Open in terminal", "tui:offline"]];
    if (this.sub && (c.status === "stopped" || c.status === "failed")) return row(t.muted, icon("info", 13), "The sub-agent ended. Its parent started it and ends it; the session is kept.");
    if (c.status === "stopped" && this.byeAt) return row(t.muted, icon("info", 13), "This chat was closed: its session moved to another chat (Take over there).", restart("Reopen here"));
    if (c.status === "stopped") return row(t.blocked, icon("alert", 13), "The chat's host stopped. The session is kept.", restart("Restart"));
    if (c.status === "failed") return row(t.ansi1, icon("alert", 13), c.error ?? "Couldn't start the host", restart("Retry"));
    if (c.status === "starting") return row(t.muted, spinner(12), `Starting ${this.providerName()}…`);
    if (c.status === "connecting" && !this.store.loaded) return row(t.muted, spinner(12), c.error ? `Connecting… (${c.error})` : "Connecting…");
    if (c.status === "reconnecting" || c.status === "connecting") return row(t.blocked, spinner(12), "Reconnecting…", [["banner-tui", "Open in terminal", "tui:offline"]]);
    const rl = rateLimitBannerState(s, this.providerId(), Date.now(), {
      installedProviders: this.installedProviders,
      usageLimitsState: shared(USAGE_STATE_KEY),
    });
    const ar = rl?.kind === "rateLimit" ? this.autoResumeState() : null;
    const rlText = (msg) => {
      if (!ar?.armed || ar.capped) return msg;
      const tail = ar.remainingMs !== null ? `Auto-resuming in ${formatCountdown(ar.remainingMs)}` : "Auto-resuming when quota clears";
      return `${msg} · ${tail}`;
    };
    const rlButtons = (extra = []) => {
      const btns = [];
      if (ar && !ar.capped) {
        if (ar.armed) btns.push(["auto-resume-cancel", "Cancel auto-resume", "auto-resume:cancel"]);
        else btns.push(["auto-resume-arm", ar.remainingMs !== null ? `Auto-resume (${formatCountdown(ar.remainingMs)})` : "Auto-resume", "auto-resume:arm"]);
      }
      if (rl?.fallbackProvider) {
        const target = rl.fallbackProvider;
        const label = target === "agy" ? "Switch to Antigravity (agy)" : `Switch to ${PROVIDER_NAMES[target] ?? target}`;
        btns.push(["rate-limit-switch", label, `switch:${target}`]);
      }
      return [...btns, ...extra];
    };
    if (s.phase === "exited" || s.phase === "error") {
      if (rl) {
        return row(t.ansi1, icon("alert", 13), rlText(rl.message || s.error || `${this.providerName()} exited`), rlButtons([
          ["banner-btn", `Restart ${this.providerName()}`, "restart"],
        ]));
      }
      return row(t.ansi1, icon("alert", 13), s.error ?? `${this.providerName()} exited`, restart(`Restart ${this.providerName()}`));
    }
    if (s.phase === "handoff") {
      if (this.confirmClose) return row(t.blocked, icon("terminal", 13), `Close ${this.providerName()}'s terminal UI? What it's doing there stops.`,
        [["handoff-close", "Close it", "handoff:close"], ["handoff-cancel", "Cancel", "handoff:cancel"]]);
      return row(t.muted, icon("terminal", 13), `${this.providerName()} is open in its terminal UI. Quit it there, or come back here.`,
        [["handoff-show", "Show it", "handoff:show"], ["handoff-return", "Return to chat", "handoff:return"]]);
    }
    if (s.phase === "conflict") {
      const k = s.conflict ?? {};
      const where = k.chat ? "another chat" : `another ${this.providerName()}${k.pid ? ` (pid ${k.pid})` : ""}`;
      if (!k.chat) return row(t.blocked, icon("alert", 13), `This session is open in ${where}. Quit it there, then check again.`,
        [["conflict-again", "Check again", "restart"]]);
      return row(t.blocked, icon("alert", 13), `This session is open in ${where}. Two writers would corrupt it.`,
        [["conflict-go", "Go to that chat", "conflict:go"], ["conflict-take", "Take over", "conflict:take"]]);
    }
    if (rl) return row(t.blocked, icon("alert", 13), rlText(rl.message), rlButtons());
    const u = this.updater.bar(c.welcome, this.providerName());
    if (u) return row(t.muted, icon("rotate", 13), u.text, u.button ? [["update-restart", "Restart", "update:restart"]] : []);
    if (this.toolsNotice?.needed && !this.toolsDismissed) {
      return row(t.muted, icon("plug", 13), `Connect Herdr tools (${this.toolsNotice.missing.join(", ")}) for ${this.providerName()}`, [
        ["tools-connect", "Connect Herdr tools", "tools:connect"],
        ["tools-dismiss", "Dismiss", "tools:dismiss"],
      ]);
    }
    return null;
  }

  // Inline AgentGate quick-reply card shown inside the timeline (or above the composer
  // on an empty chat) when an idle assistant message ends with numbered/recommended questions.
  quickPromptCard(t, { inline = false, qp: given = null } = {}) {
    const s = this.store.state;
    if (s.phase !== "idle" || s.dialog || this.composer.value.trim()) return null;
    const qp = given ?? detectQuestionPrompt(this.store.items);
    if (!qp || qp.itemId === this.dismissedQuickId) return null;
    const accent = t.accent ?? t.foreground;
    const surface = t.popover ?? t.surface ?? t.background;
    const raised = t.raised ?? t.surface ?? t.background;
    const hover = t.hover ?? raised;
    const border = t.border ?? t.input ?? t.dim ?? t.muted;
    const inputCol = t.input ?? border;
    const solid = t.solid ?? t.foreground;
    const solidFg = t.solid_foreground ?? t.background;
    const card = v_flex().id("quick-prompt-card").w_full().p(6).gap(6).rounded(inline ? 16 : 20)
      .border_1().border_color(alpha(border, 0.9)).bg(surface);
    const root = inline ? card.shadow_sm() : card.shadow_lg();

    const makeHeader = (title, subtitle, rightEl = null) =>
      h_flex().px(8).pt(8).pb(6).gap(12).items_center()
        .child(div().flex_none().w(40).h(40).rounded(12).flex().items_center().justify_center()
          .bg(alpha(accent, 0.14)).border_1().border_color(alpha(accent, 0.24))
          .child(icon("help", 18).text_color(accent)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(14.5).font_semibold().text_color(t.foreground).truncate().child(title))
          .child(div().text_size(12.5).text_color(t.muted).truncate().child(subtitle)))
        .children(rightEl ? [rightEl] : []);

    const dismissPill = () =>
      div().id("quick-dismiss").h(26).px(8).rounded(8).flex().items_center().cursor_pointer()
        .bg(alpha(t.background, 0.7)).border_1().border_color(alpha(border, 0.7))
        .text_size(11).text_color(t.dim)
        .hover((x) => x.bg(hover).text_color(t.foreground))
        .on_click((_e, cx) => this.control("quick:dismiss", cx))
        .child("Dismiss");

    const qs = qp.questions ?? [];
    if (qs.length === 1 && qs[0].options.length >= 2 && !qs[0].multiSelect) {
      const optionRows = qs[0].options.map((opt, oi) =>
        h_flex().id(`quick-opt-0-${oi}`).min_h(38).px(10).py(8).gap(10).items_center()
          .rounded(inline ? 6 : 10).cursor_pointer()
          .border_1().border_color(opt.recommended ? alpha(accent, 0.35) : alpha(t.background, 0))
          .bg(opt.recommended ? alpha(raised, 0.72) : alpha(t.background, 0))
          .hover((x) => x.bg(raised).border_color(alpha(accent, 0.55)))
          .on_click((_e, cx) => this.control(`quick:pick:0:${oi}`, cx))
          .child(div().flex_none().w(22).h(22).rounded(6).flex().items_center().justify_center()
            .text_size(11).font_semibold()
            .bg(opt.recommended ? alpha(accent, 0.16) : raised)
            .border_1().border_color(opt.recommended ? alpha(accent, 0.35) : alpha(border, 0.8))
            .text_color(opt.recommended ? accent : t.muted)
            .child(opt.key))
          .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground)
            .when(opt.recommended, (e) => e.font_medium())
            .child(opt.label))
          .when(opt.recommended, (e) => e.child(div().flex_none().h(20).px(7).rounded(6).flex().items_center()
            .bg(alpha(accent, 0.14)).border_1().border_color(alpha(accent, 0.24))
            .text_size(10.5).font_medium().text_color(accent).child("Recommended")))
          .child(icon("chevron-right", 13).text_color(t.dim)));
      return root
        .child(makeHeader("Choose an option", "Click an option to reply, or type your own below.", dismissPill()))
        .child(v_flex().w_full().p(4).gap(4).rounded(inline ? 10 : 14).bg(t.background).children(optionRows));
    }

    if (qs.length >= 1 && qs.every((q) => q.options.length >= 2)) {
      const picks = this.quickPicks?.itemId === qp.itemId ? this.quickPicks.picks : null;
      const blocks = qs.map((q, qi) => {
        const cur = picks?.get(qi);
        const optionRows = q.options.map((opt, oi) => {
          const on = q.multiSelect ? (cur instanceof Set && cur.has(oi)) : cur === oi;
          const markerBox = q.multiSelect
            ? div().flex_none().w(15).h(15).rounded(4).border_1()
                .border_color(on ? accent : inputCol)
                .bg(on ? accent : alpha(t.background, 0))
                .flex().items_center().justify_center()
                .child(on ? div().text_size(10).font_semibold().text_color(solidFg).child("✓") : div())
            : div().flex_none().w(15).h(15).rounded_full().border_1()
                .border_color(on ? accent : inputCol)
                .flex().items_center().justify_center()
                .child(on ? div().w(7).h(7).rounded_full().bg(accent) : div());
          return h_flex().id(`quick-opt-${qi}-${oi}`).min_h(36).px(10).py(6).gap(10).items_center()
            .rounded(inline ? 6 : 10).cursor_pointer()
            .border_1().border_color(on ? alpha(accent, 0.6) : alpha(t.background, 0))
            .bg(on ? raised : alpha(t.background, 0))
            .when(on, (e) => e.shadow_sm())
            .hover((x) => x.bg(on ? raised : alpha(raised, 0.6)))
            .on_click((_e, cx) => this.control(`quick:pick:${qi}:${oi}`, cx))
            .child(markerBox)
            .child(div().flex_none().text_size(11).text_color(on ? accent : t.dim).child(opt.key))
            .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground)
              .when(on, (e) => e.font_medium())
              .child(opt.label))
            .when(opt.recommended, (e) => e.child(div().flex_none().h(20).px(7).rounded(6).flex().items_center()
              .bg(alpha(accent, 0.14)).border_1().border_color(alpha(accent, 0.24))
              .text_size(10.5).font_medium().text_color(accent).child("Recommended")));
        });
        return v_flex().gap(6)
          .when(Boolean(q.prompt || q.multiSelect), (e) => e.child(h_flex().px(6).gap(8).items_center()
            .when(Boolean(q.prompt), (x) => x.child(div().flex_1().min_w(0).text_size(12.5).font_medium().text_color(t.foreground).child(q.prompt)))
            .when(Boolean(q.multiSelect), (x) => x.child(div().flex_none().text_size(10.5).text_color(t.dim).child("Select all that apply")))))
          .child(v_flex().w_full().p(4).gap(4).rounded(inline ? 10 : 14).bg(t.background).children(optionRows));
      });
      const answered = picks ? qs.filter((_, i) => {
        const v = picks.get(i);
        return v instanceof Set ? v.size > 0 : typeof v === "number";
      }).length : 0;
      const ready = answered === qs.length;
      const submitLabel = ready ? "Send answers" : answered > 0 ? `Send answers (${answered}/${qs.length})` : "Send answers";
      const footer = h_flex().w_full().gap(6)
        .when(qp.hasRecommended, (e) => e.child(h_flex().id("quick-yes-all").flex_1().h(38).px(14).items_center().justify_center()
          .rounded(inline ? 10 : 14).cursor_pointer()
          .border_1().border_color(alpha(border, 0.9)).bg(raised).text_color(t.foreground).text_size(13).font_medium()
          .hover((x) => x.bg(hover)).on_click((_e, cx) => this.control("quick:yes-all", cx)).child("Yes to all")))
        .child(h_flex().id("quick-submit").flex_1().h(38).px(14).items_center().justify_center()
          .rounded(inline ? 10 : 14).cursor_pointer()
          .border_1().border_color(ready ? solid : alpha(border, 0.7))
          .bg(ready ? solid : raised).text_color(ready ? solidFg : t.dim).text_size(13).font_semibold()
          .hover((x) => x.opacity(ready ? 0.9 : 1))
          .on_click((_e, cx) => this.control("quick:submit", cx))
          .child(submitLabel));
      const title = qs.length === 1 ? "Select options" : `Answer ${qs.length} questions`;
      const subtitle = qs.length === 1
        ? "Toggle all that apply, then send."
        : qp.hasRecommended ? "Pick answers for each question, or accept recommended defaults." : "Pick answers for each question, then send.";
      return root
        .child(makeHeader(title, subtitle, dismissPill()))
        .children(blocks)
        .child(footer);
    }

    return root
      .child(makeHeader(
        qp.hasRecommended ? "Accept all recommended answers?" : "Reply to these questions?",
        qp.hasRecommended ? "Sends the recommended default for every question above." : "Confirms all choices above in one reply.",
      ))
      .child(h_flex().w_full().gap(6)
        .child(h_flex().id("quick-dismiss").flex_1().h(38).px(14).items_center().justify_center().rounded(inline ? 10 : 14).cursor_pointer()
          .border_1().border_color(alpha(border, 0.9)).bg(raised).text_color(t.foreground).text_size(13).font_medium()
          .hover((x) => x.bg(hover)).on_click((_e, cx) => this.control("quick:dismiss", cx)).child("Dismiss"))
        .child(h_flex().id("quick-yes-all").flex_1().h(38).px(14).items_center().justify_center().rounded(inline ? 10 : 14).cursor_pointer()
          .bg(solid).text_color(solidFg).text_size(13).font_semibold()
          .hover((x) => x.opacity(0.9)).on_click((_e, cx) => this.control("quick:yes-all", cx)).child("Yes to all")));
  }

  // A new chat: nothing said yet (startup notices don't count).
  isEmpty() {
    return this.store.loaded && !this.store.hasOlder && !this.localBtwCards?.length && !this.store.items.some((it) => it.kind !== "notice") && !this.store.working();
  }

  // What the activity line says while Pi works or waits.
  activity() {
    const s = this.store.state;
    if (s.dialog) return { text: "Waiting for you", waiting: true, since: null };
    if (s.phase === "compacting") return { text: "Compacting…", since: null };
    if (s.phase !== "working") return null;
    const items = this.store.items;
    for (let i = items.length - 1; i >= 0 && i >= items.length - 40; i--) {
      const it = items[i];
      if (it.kind === "tool" && (it.status === "running" || it.status === "pending")) return { text: `Running ${it.name}`, since: it.ts };
      // Its row counts the seconds, or the live row of the folded card it's in (rows.js liveSteps).
      if (it.kind === "thinking" && it.streaming) return { text: "Working", since: null };
      if (it.kind === "assistant" && it.streaming) return { text: it.text ? "Writing" : "Working", since: null };
      if (it.kind === "user") break;
    }
    return { text: "Working", since: null };
  }

  // The one column everything shares: ≤ 800 px, centered, 24 px padding (12 below 600 px).
  column(el) {
    return div().w_full().flex().justify_center().child(el.w_full().max_w(COL_MAX).px(this.pad()));
  }

  // The widths the chat was laid out at, newest last (the E2E counts a split's reflows).
  sized(w) {
    (this.widths ??= []).push(Math.round(w));
    if (this.widths.length > 16) this.widths.shift();
    this.debug.mark();
  }

  // Layout px: the width as reported, at the zoom now (a zoom change needn't re-report it).
  get width() {
    return this.widthPt / uiScale();
  }

  pad() {
    return this.width && this.width < 600 ? 12 : 24;
  }

  colW() {
    return Math.min(COL_MAX, this.width || COL_MAX) - 2 * this.pad();
  }

  ctx(t) {
    return {
      t, mono: monoFont(), expanded: this.expanded, full: this.full, cwd: this.cwd, colW: this.colW(), now: Date.now(),
      codeBg: t.background, line: alpha(t.border, 0.7), hover: this.hover, activity: this.activity(),
      codeView: (key) => this.codeViews.get(key)?.entity ?? null, outputView: (id) => this.outputViews.get(id)?.entity ?? null,
      toggle: (id, cx) => this.toggle(id, cx), more: (id, cx) => this.more(id, cx),
      copy: (id, text, cx) => this.copy(id, text, cx), copied: (id) => this.copiedAt.has(id),
      enlarge: (p, size, cx) => this.enlarge(p, size, cx), svgSize: (p) => this.svgSize(p), traceThumb: (p, w, h) => this.thumbsSeen?.add(p, w, h),
      traceActions: (id, list) => { this.hoverActions = { id, list }; },
      // Pin on the hover bar: only with a host that keeps pins (an older one has no state.pins).
      canPin: Boolean(this.store.state.pins), pinned: this.pinCard.pinnedIds(), pin: (it, cx) => this.pinCard.pinItem(it, cx),
      openFile: (p, line, cx) => this.openFile(p, line, cx), openLink: (url, cx) => this.openLink(url, cx), editResend: (it, cx) => this.editResend(it, cx),
      setHover: (id, on, cx) => this.setHover(id, on, cx), svgHover: this.svgHover ?? null,
      setSvgHover: (key, on, cx) => this.setSvgHover(key, on, cx), groupOpen: (id) => this.groups.get(id),
      groupAnim: (id) => this.groupAnims.get(id) ?? null, groupMeasured: (id, h, cx) => this.groupMeasured(id, h, cx),
      thinkAnim: (id) => this.groupAnims.get(`think:${id}`) ?? null, thinkMeasured: (id, h, cx) => this.groupMeasured(`think:${id}`, h, cx),
      modelName: (m) => this.modelName(m), showCost: this.costShown(),
      children: this.children, color: (fg) => (fg?.startsWith("#") ? fg : theme()[fg] ?? null),
    };
  }

  modelName(m) {
    const s = this.store.state.model;
    if (s && (`${s.provider}/${s.id}` === m || s.id === m)) return s.name || s.id;
    // An alias resolved by the agent ("haiku" → "claude-haiku-5-5"): the current model's name.
    if (s?.id && s.name && String(m).toLowerCase().includes(String(s.id).toLowerCase())) return s.name;
    const known = this.modelNames?.get(m);
    return known ?? String(m).split("/").pop();
  }

  render(cx) {
    if (this.viewer) return this.viewer.render(cx);
    if (this.termbar) return this.termbar.render(cx);
    holdChatText(this.pinCard.holds, this.pinCard.chatMark); // rich.js: before any of the chat's text is drawn
    this.revive(cx);
    // The host's hidden pane took the focus (agent.focus, the agents list, cmd-]): a
    // focus change re-renders, so give it back now, not on the next tick.
    const fp = focused()?.pane;
    this.focusOnShow(cx);
    if (!this.closed && !this.redirectPending && fp && fp === this.hide?.pane && !this.handoff) {
      this.redirectPending = true;
      cx.spawn(async (cx) => {
        try {
          await cx.sleep(1);
          if (!this.closed && this.redirectFocus(cx)) {
            this.redirectsFromRender = (this.redirectsFromRender ?? 0) + 1;
            this.debug.mark();
            cx.notify();
          }
        } finally {
          this.redirectPending = false;
        }
      });
    }
    let el;
    try {
      el = this.renderChat(cx);
    } catch (e) {
      // A render that throws keeps the last frame: say why in the dump (and on screen).
      this.renderError = `${message(e)} ${String(e?.stack ?? "").split("\n").slice(0, 4).join(" | ")}`;
      this.debug.mark();
      return div().p(16).text_color(theme().ansi1).child(`render failed: ${this.renderError}`);
    }
    this.renderError = null;
    return el;
  }

  // Chat | Terminal: the way to the agent's own terminal UI, in every state (healthy, Reconnecting, host stopped).
  modeTabs(t) {
    const tab = (id, label, active, on) => h_flex().id(id).h(28).px(10).items_center().text_size(12)
      .border_b_2().border_color(active ? t.foreground : alpha(t.foreground, 0))
      .text_color(active ? t.foreground : t.muted)
      .when(!active, (e) => e.cursor_pointer().hover((x) => x.text_color(t.foreground)).on_click((_e, cx) => on(cx)))
      .child(label);
    return div().flex_none().w_full().px(12).child(h_flex().gap(4).items_center()
      .child(tab("mode-chat", "Chat", true, () => {}))
      .child(tab("mode-terminal", "Terminal", false, (cx) => (this.conn.status === "connected" ? this.startHandoff("session", "tui", cx) : this.openTerminalInstead(cx)))));
  }

  renderChat(cx) {
    this.renders = (this.renders ?? 0) + 1;
    this.syncProviderChange(cx);
    this.syncPanePublish();
    this.consumeStageGuarded(cx);
    const t = theme();
    const s = this.store.state;
    this.drawnDialog = s.dialog?.id ?? null; // here, not in the card's row: scrolled out of view, it still takes keys
    const allItems = this.localBtwCards?.length ? [...this.store.items, ...this.localBtwCards] : this.store.items;
    const rows = (this.rows = space(buildRows(allItems, s)));
    this.children = rows.children;
    const c = this.ctx(t);
    const empty = this.isEmpty();
    const banner = this.banner(t);
    const widgets = s.capabilities?.extensionUi === false ? [] : s.widgets;
    const above = widgets.filter((w) => w.placement !== "belowEditor");
    const below = widgets.filter((w) => w.placement === "belowEditor");
    // The open menu or picker: an overlay above the composer (a Popup anchored to it,
    // painted over the timeline), never in the flow.
    const menu = this.picker ? this.picker.view(t, (a, cx) => this.action(a, cx), { onOutside: (cx) => this.outside(cx) })
      : menuView(this.composer.menu, t, { onPick: (i, cx) => this.pickMenu(i, cx), onWheel: (dy, cx) => this.wheel(dy, cx),
        onOutside: (cx) => this.outside(cx), keys: (name) => this.slashKey(name) });
    const working = this.store.working();
    const maxEffort = this.isMaxEffort();
    const inlineQuestion = !empty && s.dialog?.method === "questions";
    const quickPromptMeta = !s.dialog && s.phase === "idle" && !this.composer.value.trim()
      ? detectQuestionPrompt(this.store.items) : null;
    const hasQuickPrompt = Boolean(quickPromptMeta && quickPromptMeta.itemId !== this.dismissedQuickId);
    const inlineQuick = !empty && hasQuickPrompt;
    const footer = footerControls(this, t, { width: Math.max(120, this.colW() - 90) });
    const keyName = (a, plain) => (chordOf(a) === "enter" ? plain : keyHint(a));
    const sendKey = keyName("steer", "Enter");
    const followKey = keyName("followUp", null);
    const hintText = this.flashText?.text ?? (s.dialog
      ? (s.dialog.method === "permission" ? "Answer above · Esc denies" : `Answer ${inlineQuestion ? "in chat" : "above"} · Esc ${this.keptQuestion() ? "closes" : "cancels"}`)
      : working
        ? [sendKey && `${sendKey} ${s.capabilities?.steer === false ? "queues" : "steers"}`, followKey && `${followKey} after this run`, "Esc stops"].filter(Boolean).join(" · ")
        : this.composer.focused && !this.composer.value ? [sendKey && `${sendKey} sends`, "Shift+Enter new line", "/ commands", "@ mentions", this.peekMode && "Esc closes"].filter(Boolean).join(" · ") : null);
    const composer = Popup.new("composer-anchor", this.composer.view(t, {
      ...c, cx, working, maxEffort, footer, action: (a, cx) => this.action(a, cx),
    }))
      .anchor("bottom_left").w_full()
      .when(Boolean(menu), (e) => e.content(div().w(this.colW()).pb(8).child(menu)));
    if (this.flashText) this.branchShown = s.git?.name ?? null;
    const quickPrompt = hasQuickPrompt && !inlineQuick ? this.quickPromptCard(t, { qp: quickPromptMeta }) : null;
    // Its height is in the dump: an open menu must not change it (an overlay, not the flow).
    const bottom = v_flex().id("chat-bottom").w_full().gap(8)
      .on_size_change((sz, cx) => { if (sz.height !== this.bottomH) { this.bottomH = sz.height; this.debug.mark(); } })
      .when(Boolean(s.dialog) && !inlineQuestion, (e) => e.child(this.dialogView(t, c)))
      .when(Boolean(quickPrompt), (e) => e.child(quickPrompt))
      .children([widgetTray(this, above, t), queueChips(this, s, t), taskStrip(this, s, t), planStrip(this, s, t)].filter(Boolean))
      .child(composer)
      .children([widgetTray(this, below, t)].filter(Boolean))
      // Quiet Folder · Local/Worktree · Branch strip directly below the composer;
      // transient flashText takes over cleanly while active, and shortcut hints tuck on the right when space allows.
      .child(this.flashText
        ? h_flex().h(24).px(6).gap(10).items_center()
          .child(div().flex_1().min_w(0).text_size(11.5).truncate().text_color(t.blocked).child(this.flashText.text))
        : h_flex().h(24).px(4).gap(10).items_center().justify_between()
          .child(composerContextStrip(this, t, { width: this.colW() }))
          .when(Boolean(hintText && this.colW() >= 520), (e) => e.child(div().flex_1().min_w(0).text_right().text_size(11).truncate().text_color(t.dim).child(hintText))));
    const swarmInfo = !this.sub ? swarmStripState(this.swarmIndex, { terminal: this.conn?.terminal ?? null, cwd: this.cwd || this.store.state.cwd }) : null;
    const swarmBar = swarmInfo ? swarmStrip(this, swarmInfo, t) : null;
    let root = v_flex().id("herdr-chat").key_context("HerdrChat").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((sz, cx) => { if (Math.abs(sz.width - this.widthPt) > 0.5) { this.widthPt = sz.width; this.sized(this.width); cx.notify(); } })
      .on_drop((e, cx) => this.drop(e.paths ?? [], cx))
      .children(this.sub ? [this.subBar(t)] : this.sideOf ? [this.sideBar(t)] : [this.modeTabs(t)])
      .children(banner ? [div().flex_none().pt(10).child(this.column(div().child(banner)))] : [])
      .children(swarmBar ? [div().flex_none().pt(8).child(this.column(div().child(swarmBar)))] : []);
    for (const a of Object.keys(SHORTCUTS)) root = root.on_action(actionName(a), (_e, cx) => this.shortcut(a, cx));
    root = root.on_action("herdrchat_pins_escape", (_e, cx) => this.pinCard.close(cx));
    // The button came up (pins.js release). Newer apps report it anywhere in the window; older ones over the
    // chat, so after a release outside it the next one does.
    const release = (e, cx) => this.pinCard.release(cx, e);
    root = root.on_mouse_move((_e, cx) => this.pinCard.moved(cx));
    root = root.on_window_mouse_up ? root.on_window_mouse_up("left", release) : root.on_mouse_up("left", release);

    if (empty) {
      // Startup notices (an extension's warning) don't end the empty state: they show under it.
      const notes = rows.filter((r) => r.kind === "item" && r.item.kind === "notice").slice(-3);
      // min_h(0) down to `bottom`, the rest flex_none: a dialog taller than the chat scrolls its list
      // here too (dialogs.js), and its Submit and the composer stay on screen.
      const emptyBox = v_flex().id("empty-box").relative().flex_1().min_h(0).justify_center().pb(40)
        .child(this.column(v_flex().min_h(0).gap(18).child(div().flex_none().child(emptyState(this, t))).child(bottom.min_h(0))
          .when(notes.length > 0, (e) => e.child(v_flex().flex_none().gap(2).children(notes.map((r) => row(r, c)))))).min_h(0));
      return this.hud(root.child(this.pinBox(emptyBox, t, cx)));
    }
    const timelineRows = inlineQuestion ? rows.filter((r) => r.kind !== "activity") : inlineQuick ? [...rows] : rows;
    if (inlineQuestion) {
      timelineRows.push({
        id: `inline-dlg-${s.dialog.id}`,
        kind: "inline",
        gap: SPACE.block,
        render: () => this.dialogView(t, c, { inline: true }),
      });
    } else if (inlineQuick) {
      timelineRows.push({
        id: `inline-quick-${quickPromptMeta.itemId}`,
        kind: "inline",
        gap: SPACE.block,
        render: () => this.quickPromptCard(t, { inline: true, qp: quickPromptMeta }),
      });
    }
    const timeline = this.timeline.view(
      timelineRows,
      (r) => this.column(r.kind === "inline" ? div().pt(r.gap ?? SPACE.block).child(r.render()) : row(r, c)),
      {
        onNearTop: () => this.wantOlder(),
        thumb: alpha(t.muted, 0.35),
      },
    );
    return this.hud(root
      // min_h: a dialog card taller than the chat gives way first (its list scrolls), and the chat keeps
      // a few lines to read (#52).
      .child(this.pinBox(div().id("timeline-box").relative().flex_1().min_h(TIMELINE_MIN).flex().flex_col()
        .child(timeline)
        // Scrolled up: a band of background at the bottom edge, so ↓ Latest sits on it, never on text.
        .when(!this.timeline.sticky, (e) => e.child(div().absolute().bottom(0).left(0).right(0).h(16).bg(alpha(t.background, 0.92)))), t, cx))
      // ↓ Latest (or ↓ Question) sits on the timeline's bottom edge, over the gap above the composer, not the text.
      // pt: room between the last output and the composer (feedback row 5)
      // It shrinks to the chat's height when a dialog card is taller than that (many questions, long
      // options): the card's list scrolls (dialogs.js), and its Submit and the composer stay on screen.
      .child(div().relative().flex_shrink_1().min_h(0).flex().flex_col().pt(20).pb(6).child(this.column(bottom).min_h(0))
        .when(!this.timeline.sticky, (e) => e.child(div().absolute().top(-14).left(0).right(0).flex().justify_center()
          .child(h_flex().id("latest").h(26).px(11).gap(6).items_center()
            .rounded(13).bg(t.popover).border_1().border_color(inlineQuestion ? (t.accent ?? t.input) : t.input)
            .text_size(12).text_color(t.foreground).cursor_pointer().shadow_md()
            .hover((x) => x.bg(t.hover)).on_click((_e, cx) => this.control("latest", cx))
            .child(inlineQuestion ? icon("arrow-down", 12).text_color(t.accent ?? t.foreground) : icon("arrow-down", 12))
            .child(inlineQuestion ? "Question" : "Latest"))))));
  }

  // The box the Pinned tab and card sit in (pins.js): it reports its size; they go last, over its content.
  pinBox(el, t, cx) {
    return el.on_size_change((sz, cx) => {
      const k = this.timeline.scale();
      const w = sz.width / k, h = sz.height / k;
      if (Math.abs(w - this.pinCard.w) > 0.5 || Math.abs(h - this.pinCard.h) > 0.5) { this.pinCard.w = w; this.pinCard.h = h; cx.notify(); }
    }).children(this.pinCard.view(t, cx));
  }

  // The FPS HUD (debug/fps): on top of the chat, last child of the root.
  hud(el) {
    return this.debug?.fps ? el.relative().child(fps_monitor()) : el;
  }

  // Reads the compact herdr-swarm index.json periodically (zero subprocess spawns) to drive the Swarm Strip.
  pollSwarmIndex(cx) {
    if (checking() || this.swarmIndexBusy) return;
    const now = Date.now();
    if (this.swarmIndexAt && now - this.swarmIndexAt < 3000) return;
    this.swarmIndexAt = now;
    this.swarmIndexBusy = true;
    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(`${appHome()}/data/herdr-swarm/index.json`);
        if (raw !== this.swarmIndexRaw) {
          this.swarmIndexRaw = raw;
          this.swarmIndex = raw ? JSON.parse(raw) : null;
          cx.notify();
        }
      } catch {}
      finally {
        this.swarmIndexBusy = false;
      }
    });
  }

  // From render: only notice; tick() fetches.
  wantOlder() {
    if (this.store.hasOlder && !this.loadingOlder && this.store.items.length) this.olderWanted = true;
  }

  fetchOlder(cx) {
    this.olderWanted = false;
    this.loadingOlder = true;
    const before = this.store.items[0]?.id;
    cx.spawn(async (cx) => {
      try {
        const d = await this.req("history", { before, limit: 100 }, cx);
        const older = d?.items ?? [];
        this.timeline.prepended();
        this.store.prepend(older, d?.hasOlder);
      } catch (e) {
        this.flash(`history: ${message(e)}`, cx);
      } finally {
        this.loadingOlder = false;
        this.debug.mark();
        cx.notify();
      }
    });
  }
}

const NON_SKILL_SLASH = new Set([
  "goal", "schedule", "browser", "plan", "grill-me", "teamwork", "learn", "boost", "usage", "swarm",
  "compact", "init", "review", "diff", "mcp", "hooks", "export", "status", "statusline",
  "cost", "doctor", "help", "logout", "login", "memory", "permissions", "pr-comments",
  "release-notes", "vim", "config", "context", "fast", "insights", "stats", "tasks", "voice", "worktree",
]);

/** Promotes non-builtin agent commands to skills only when a host reports zero explicit skills (e.g. pre-update agy/ACP hosts). */
export function normalizeSkillCommands(commands) {
  const list = Array.isArray(commands) ? commands : [];
  if (list.some((c) => c?.source === "skill")) return list;
  return list.map((c) => {
    if (!c || (c.source !== "extension" && c.source !== "prompt")) return c;
    if (NON_SKILL_SLASH.has(c.name)) return c;
    return { ...c, source: "skill" };
  });
}

// The open picker in the debug dump: its first 12 rows.
function pickerDump(pk) {
  const items = pk.items();
  const top = items.slice(0, 12);
  return {
    kind: pk.kind, sel: pk.sel, top: pk.top ?? 0, count: items.length, hint: pk.hint,
    items: top.map((x) => x.value), labels: top.map((x) => x.label), metas: top.map((x) => x.meta ?? null),
    scope: pk.scopes?.index ?? null, scopeLabels: pk.scopes?.labels ?? null, loading: pk.loading, stale: pk.stale, progress: pk.progress,
  };
}

// A message on one line, for a picker row.
function oneLine(text) {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > 140 ? t.slice(0, 139).trimEnd() + "…" : t;
}

// An argv with its program replaced (settings `<agent>.tui`), keeping an
// `env K=V…` prefix (Pi's hand-off: `env HERDR_CHAT_HANDOFF=… pi --session <f>`).
function withProgram(argv, prog) {
  let i = 0;
  if (/(^|\/)env$/.test(argv[0] ?? "")) {
    i = 1;
    while (i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i])) i++;
  }
  return [...argv.slice(0, i), ...prog, ...argv.slice(i + 1)];
}

// Per-key choices that outlive the chat: statuses hidden from the footer,
// widgets left open (localStorage, per mod copy).
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem("herdr-chat.prefs") ?? "{}");
    return { hiddenStatuses: Array.isArray(p.hiddenStatuses) ? p.hiddenStatuses : [], widgetsOpen: p.widgetsOpen ?? {} };
  } catch {
    return { hiddenStatuses: [], widgetsOpen: {} };
  }
}

function savePrefs(p) {
  try {
    localStorage.setItem("herdr-chat.prefs", JSON.stringify(p));
  } catch {}
}
