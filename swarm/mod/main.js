// Swarm Studio: native GPUI Lo-fi pixel office and live multi-agent board for herdr-swarm.
// Pure render(cx): all background refreshes run on timers or click handlers, never inside render.
import { createHash } from "crypto";
import { View, div, image, svg } from "gpui-kit";
import { devlog } from "./devlog.js";
import { renderTabs, tabCount } from "./tabs-view.js";
import { findQuote, partsOf, pickerModel, quoteOf, sectionsOf, withExistingSnapshots } from "./designs-view.js";
import * as base from "gpui-base";
import * as herdr from "herdr";
import { h_flex, v_flex, InputState, Input, ScrollHandle, Popover, TextView } from "gpui-base";
import {
  agents, appHome, checking, closeOverlay, exec, focused, home, nextCommand,
  notify, openOverlay, readTextFile, run, setShared, settings, shared, spaces, terminals, theme, watchFolder, window, writeTextFile,
} from "herdr";
import {
  STAGE_W, assignBays, planBriefMarkdown, planFileOf, buildStudioViewState, gateOf, nextQuestMap, providerMeta, questSummary, REST_MS, restOn, rests, stepOwners, stepTitles, waitWords, wrapUpHidden, wrapUpLines, wrapUpSeen,
} from "./view-state.js";
import { drawSteps, quietButton } from "./step-list.js";
import { newHallMemo, memoToJson, mergeMemo, assignRooms, fitStage, roomData, ownerOf, kindOf, slotOf, tileXY, summonAt, wakesAt, SUMMON_SEC, TILE } from "./hall.js";
import { houses, sideView, screens, pauseControl } from "./side-view.js";
import { tabRow, mapScreens, pauseLine, lineButton } from "./side-panel.js";
import { NEED, signOf } from "./house.js";
import { HousePeople, houseEls, peopleEls } from "./house-view.js";
import { doing, labelRects } from "./labels.js";
import { stepActors, poseOf, spriteRect, startErrand, sayAtDesk, errandBlocked, lookAtViewer, isSeated, CHAR_ZY_OFFSET } from "./motion.js";
import { newHearth, stepHearth, hearthPlacements } from "./hearth.js";
import {
  hideChat, showChat, isHidden, stageHeight, stageHidden, setStageHeight, hideStage, stageFit, unreadCount, scrollMark, restoreIndex, previewOf, mentionQuery, mentionOptions, withoutMention,
  wakeTarget, chipFilter, postText, quoteText, EXPLAIN, bubbleOf,
} from "./chat-state.js";

const log = devlog("swarm");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload
const POLL_MS = 1800;
const NOTE_MS = 30_000; // how long "Read plan" in the bar may wait for a panel that is still opening
const WRAP_HIDDEN = "swarm.wrapUpHidden"; // swarm id -> what a Hide of the "Everyone is done" card saw
// Board changes arrive through a folder watch; the poll only refreshes when nothing has for this long.
const STALE_MS = 5000;
const POLL_GONE_MS = 20000; // hc is given 8 s: a poll older than this is not coming back
const WATCH_COALESCE_MS = 300;
const WATCH_RETRY_MS = 5000;
const WATCH_EMPTY_MS = 1000;
const HEAD_WIDE = 440; // from here on the head has room for the makers' signs and the words "Add agent"
const NONE = "#00000000";
const DOC_PT = 13; // the plan's and the report's text
/** The size a heading's view is given, by its level: the kit draws # 27/15, ## 20/15 and ### 17/15 as large, and they are to be 15, 14 and 13. */
const HEAD_PT = [null, 15 * 15 / 27, 14 * 15 / 20, 13 * 15 / 17];
const QUOTED = "#76a8ff"; // the words that are asked about
const MARK_PT = 230; // the room that the two choices for marked words take
const TAB_MS = 1500; // how long the side panel may take to bring a tab to the front
const PLAN_READ_MAX = 4000; // ms before a plan file that does not come counts as one that cannot be read
// worktrees/ (big), logs/ and hall.json change all the time and say nothing the panel shows.
const watchNoise = (p, dir) => {
  const rel = String(p).startsWith(dir) ? String(p).slice(dir.length) : String(p);
  return rel.includes("/worktrees/") || rel.includes("/logs/") || /^\/(worktrees|logs)$/.test(rel) || rel === "/hall.json";
};
// The hall walk steps at WALK_MS while someone moves, slows when the hall is still and stops while the window is hidden.
const WALK_MS = 50;
const WALK_IDLE_MS = 250;
const WALK_CUT_MS = 1000; // after a walk that did not finish
const WALK_HIDDEN_MS = 1000;
/** How long to wait before a draw that was cut off is tried again: twice as long each time, at most the normal poll. */
const waitAfter = (cut, wait) => (cut ? Math.min(wait * 2, POLL_MS) : WALK_IDLE_MS);

function hexAlpha(hex, a) {
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{3,8}$/.test(hex)) return hex;
  const h = hex.slice(1);
  const full = h.length <= 4 ? h.slice(0, 3).split("").map((c) => c + c).join("") : h.slice(0, 6);
  // A theme color can carry its own alpha (#rrggbbaa): scale it, never replace it.
  const own = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
  const aa = Math.max(0, Math.min(255, Math.round(a * own * 255))).toString(16).padStart(2, "0");
  return `#${full}${aa}`;
}

/** A close that failed to copy the records: the quest pill writes it, so this panel can offer to close without them. */
const NOT_CLOSED = "swarm.notclosed";
const FRESH_MS = 90000; // a post older than this is no news, and the planning it was part of is over

// The parts of the PLAN button's bar, by the step's mark in the list.
const STEP_COLORS = { done: "#34d399", now: "#60a5fa", rest: "#60a5fa", ask: "#fbbf24", off: "#fbbf24", stop: "#71717a" };
const stepColor = (mark) => STEP_COLORS[mark] || "#2a3042";
const inTree = (node, id) => (node?.id === id ? node : (node?.children ?? []).map((c) => inTree(c, id)).find(Boolean));
/** Two that could not be sent, as one. */
const joined = (a, b) => (a ? { text: [a.text, b.text].filter(Boolean).join(" "), quotes: [...a.quotes, ...b.quotes] } : b);
/** The window's height in points. */
const windowHeight = () => { try { return globalThis.window.viewport_size().height / (settings()?.zoom || 1); } catch { return 800; } };
function activeSpaceCwd() {
  try {
    const sp = spaces().find((s) => s.active);
    return sp?.folder || null;
  } catch {
    return null;
  }
}

function activeCoordinatorInfo() {
  try {
    const foc = focused();
    const list = terminals();
    const t = list.find((x) => x.address === foc?.terminal)
      || list.find((x) => x.labels?.["herdr-chat.chat"])
      || null;
    return {
      terminal: t?.address || null,
      provider: t?.labels?.["herdr-chat.provider"] || null,
    };
  } catch {
    return { terminal: null, provider: null };
  }
}

/** The feed opens at its bottom, so what still waits for the person is drawn last; `st.posts` stays in post order. */
const feedRows = (posts) => [...posts.filter((r) => !r.waits), ...posts.filter((r) => r.waits)];

export default class SwarmStudio extends View {
  onScreen = {}; // per place ("wait", "ask", "close"): what its buttons mean on the screen, and since when (restOn)
  nextFaces = {}; // what they mean in the draw that is under way

  init(_props, cx) {
    this.snapshot = null;
    this.selectedSwarmId = null;
    this.viewMode = "studio"; // "studio" | "plan" | "tabs"
    this.planPath = null;
    this.planText = null;
    this.designs = []; // approved designs of the open quest (designs.json), for the Plan tab picker
    this.designsFor = null;
    this.designSel = null; // slug of the design open in the Plan tab; null is the plan
    this.docMenuOpen = false;
    this.stepFacts = new Map(); // per quest: what syncStepFacts read, { plan: { owners, titles }, record, turns }
    this.factsTurn = 0;
    this.replayMode = "live"; // "live" | "brief" | "talk"
    this.filter = "all";
    this.focusedMember = null;
    this.stepsOpen = false;
    this.stepFolds = {}; // per quest: the groups of the step list the person opened or closed
    this.agentMenuOpen = false;
    this.swarmMenuOpen = false;
    this.showOlderSwarms = false;
    this.chip = null; // the @ chip: an agent name, "all" or null (no chip wakes everyone)
    this.chatBoxes = {}; // per quest: { hidden, since, scroll } (chat-state.js), kept in data/herdr-swarm/chat-ui.json
    this.mentionQ = null;
    this.actionsMenuOpen = false;
    this.expandedPosts = new Set();
    this.approvalScope = "once"; // "once" | "session"
    this.errandQueue = [];
    this.seenFor = null;
    this.seenSeq = 0;
    this.spawnOpen = false;
    this.newSwarmOpen = false;
    this.spawnProvider = "auto";
    this.spawnWorkspace = "worktree";
    this.confirmKill = null;
    this.stopAsk = null; // the engine's refusal to stop an agent with unsaved work, while the person reads it
    this.busyAction = null;
    this.approveError = null; // { of: quest, text }: why the last Approve was refused; it stays beside the newer plan that it speaks of
    this.planNote = false; // "The plan was updated" shows by the Approve button
    this.restDrawn = 0; // when a button that was drawn resting has rested: draw it again then
    this.answered = null; // the card that was answered: its buttons stay off until it is gone
    this.boxRows = null; // what stands over the message box, under the cards (renderComposer)
    this.sure = null; // what the line was about when they pressed Complete quest (waitNow's `of`), while it asks "Close all agents?"
    this.unsent = null; // { of, extra }: they pressed Approve, Complete or Close over words that are not sent, on the line or card `of` (waitNow, closeNow); `extra` goes with the close
    this.quotes = new Map(); // by quest: the parts of the plan their next message is about (designs-view.js, quoteOf)
    this.docParts = {}; // per document: its text cut in parts, kept until the text changes
    this.marks = new Map(); // what is marked in the plan now, by the view that said it
    this.markMenu = null; // { from, to, words, x, y }: the marked words, and where their two choices stand
    this.stageAt = { x: 0, y: 0 }; // where the Plan tab begins in the window
    this.askOpen = false;
    this.drawing = null; // the quest whose drawing is being made
    this.opening = null; // the canvas a tab is being found for
    this.designSent = null; // "<quest>|<question>": the yes to this design is on its way
    this.designError = null;
    this.planFor = this.planSeen = null; // the quest and the plan last shown
    this.planWait = null; // the plan file that is loading: { id, path }
    this.lastError = null;
    this.widthPt = STAGE_W;
    this.polling = false;
    this.shownPeek = null;
    this.feedScroll = ScrollHandle.new();
    this.actors = new Map();
    this.hearth = newHearth();
    // The people in the Hall are a view of their own: a step redraws them, not the house or the rest of the panel.
    this.people = cx?.new ? cx.new(HousePeople, { owner: this }) : null;
    this.stillKey = ""; // the house on screen (houseFacts); null while it is drawn, so also when that was cut off
    this.drawAt = 0;
    this.drawWait = WALK_IDLE_MS;
    this.peopleCut = false; // the same three for the people's own view
    this.peopleAt = 0;
    this.peopleWait = WALK_IDLE_MS;
    this.said = new Set(); // the bubbles on screen
    this.hallMemo = newHallMemo();
    this.hallSnap = null;
    this.hallRooms = null;
    this.hallFitKey = "";
    this.hallFit = null;
    this.hallWarm = false;
    // Side quests: the house on screen ("main" or a side quest's id), each side house's rooms and seats, the reports
    // waiting at the map, and what a Pause or a close said when it failed.
    this.house = "main";
    this.hallTurn = "";
    this.sideMemos = new Map();
    this.savedSides = {};
    this.reports = [];
    this.silent = false; // the last poll had no word from hc
    this.meet = new Map(); // side coordinators planning at the Council: name -> { at: their last post to each other, peers }
    this.seenNames = null;
    this.pauseError = null;
    this.notClosed = null;
    // The Hall's clock (seconds) times the Keep's summon, played once per joining worker; other room life loops natively.
    this.hallClock = 0;
    this.summon = null;
    this.reduceMotion = false;
    this.pinned = null;
    this.ctxKey = "";
    this.heightPt = 0;
    this.feedKey = "";
    this.lastWalk = Date.now();

    this.notSent = new Map(); // by quest: { text, quotes } that could not be sent while the person wrote on
    this.composerInput = InputState.new({ placeholder: "Message the team…" });
    this.composerInput.on("submit", (_e, cx) => {
      // Enter with the @ list open picks its first agent instead of posting.
      const first = this.mentionQ != null && !this.quotesOf(this.viewState()).length ? mentionOptions(this.mentionQ, this.snapshotNodes())[0] : null;
      if (first) this.pickChip(first.name, cx); else this.sendBoardPost(cx);
    });
    // The Keep's write state follows the message box: you type, the Guildmaster's monitor shows it.
    this.composerInput.on("change", (_e, cx) => {
      const writing = this.composerInput.value().trim().length > 0;
      const q = mentionQuery(this.composerInput.value());
      if (writing !== this.writing || q !== this.mentionQ) { this.writing = writing; this.mentionQ = q; cx.notify(); }
    });
    this.spawnNameInput = InputState.new({ placeholder: "worker name (e.g. api, ui, verifier)" });
    this.spawnBriefInput = InputState.new({ placeholder: "Assignment brief and done criteria..." });
    this.spawnBriefInput.on("submit", (_e, cx) => this.submitSpawn(cx));
    this.newTitleInput = InputState.new({ placeholder: "Quest title (e.g. Auth refactor)" });
    this.newGoalInput = InputState.new({ placeholder: "Goal / acceptance criteria..." });
    this.newGoalInput.on("submit", (_e, cx) => this.submitNewSwarm(cx));

    if (checking()) return;
    if (this.people) this.listenForPeople(cx);
    log("init", { loaded: LOADED });
    log.watchGaps(cx);
    this.refresh(cx);
    this.pollTask = cx.timer.every(POLL_MS, (cx) => this.tick(cx));
    if (!checking()) this.listenForCommands(cx);
    this.readReduceMotion();
    this.loadChatBoxes(cx);
    this.scheduleWalk(cx, WALK_MS);
  }

  /** One loop waits for key commands ("<mod>:select:<swarm>"); nextCommand() is a promise, so it is awaited once here, never polled from tick. */
  listenForCommands(cx) {
    cx.spawn(async (cx) => {
      let cmd;
      try { cmd = await nextCommand(); } catch { return; }
      if (this.closed) return;
      this.listenForCommands(cx); // the next wait first: handling this one may be cut off
      try {
        if (typeof cmd === "string" && cmd.startsWith("select:")) {
          this.pinSwarm(cmd.slice(7).trim() || null);
          this.filter = "all";
          this.focusedMember = null;
          this.confirmKill = null;
        }
        this.refresh(cx);
        cx.notify();
      } catch (e) { log.error("command", e); }
    });
  }

  /** Repaints the panel and the people in the Hall. */
  paint(cx) {
    cx.notify();
    if (this.people) cx.notify(this.people);
  }

  /** A click on somebody happens in the people's view, which cannot repaint the panel itself: it wakes this loop, which can. */
  listenForPeople(cx) {
    cx.spawn(async (cx) => {
      while (!this.closed) {
        await new Promise((resolve) => { this.wakePanel = resolve; });
        if (!this.closed) this.paint(cx);
      }
    });
  }

  /** One walk timer at a time, re-armed after each step; close() cancels it so a rebuilt view leaves no timer behind. */
  scheduleWalk(cx, ms) {
    if (this.closed) return;
    this.walkTask = cx.timer.after(ms, (cx) => {
      // The next step is armed first: a walk that is cut off must not end the chain. One cut off before waits longer.
      const pace = this.walkUnfinished ? WALK_CUT_MS : ms;
      this.scheduleWalk(cx, pace);
      this.walkUnfinished = true;
      let next = WALK_IDLE_MS;
      try { next = this.walk(cx); } catch (e) { log.error("walk", e); }
      this.walkUnfinished = false;
      if (next === pace || this.closed) return;
      this.walkTask.cancel();
      this.scheduleWalk(cx, next);
    });
  }

  /** Scrolls the feed to its end when a new post arrives or the swarm/filter changes (oldest first, waiting questions last). */
  followFeed() {
    try {
      const st = this.viewState();
      if (isHidden(this.chatBoxes, st.swarmId)) return; // a folded list keeps where it was
      const last = st.posts[st.posts.length - 1];
      const key = `${st.swarmId}|${this.filter}|${last ? last.seq : 0}`;
      if (key !== this.feedKey) {
        if (st.posts.length) this.feedScroll.scroll_to_item(st.posts.length - 1);
        this.feedKey = key;
      }
    } catch {}
  }

  /**
   * The guild hall for the current snapshot and panel size: rooms and seats (once per snapshot, build order kept in
   * hallMemo until the swarm changes) and the packed layout (once per built rooms and panel size).
   */
  hallState(st) {
    const swarmId = st.swarmId || null;
    // Herdr stops a script after about 50 ms, with no catch and no finally: whatever says "done" is saved after the work.
    if (this.hallMemo.swarmId !== swarmId) {
      this.enterHouse("main");
      this.sideMemos = new Map();
      this.savedSides = {};
      this.seenNames = null;
      this.actors.clear();
      this.hearth = newHearth();
      this.hallSnap = null;
      this.hallWarm = false;
      this.errandQueue = [];
      this.meet = new Map();
      this.chip = null; // a chip belongs to its quest
      this.hallMemo = newHallMemo(swarmId);
    }
    if (this.hallPending && this.hallPending.swarmId === swarmId) {
      mergeMemo(this.hallMemo, this.hallPending.data);
      this.savedSides = this.hallPending.data?.sides ?? {};
      this.sideMemos = new Map();
      this.hallRooms = null;
      this.hallPending = null;
    }
    if (this.hallSnap !== this.snapshot || !this.hallRooms || this.hallTurn !== this.turnKey()) {
      const split = houses(st.hallNodes, this.snapshot?.selected?.hallView, { meeting: this.meet }), tabs = Object.keys(split.sides);
      if (this.house !== "main" && !tabs.includes(this.house)) this.enterHouse("main");
      // The orchestrator goes to the map only while a coordinator is really there to report: not closed, not waiting for you.
      this.reports = this.reports.filter((r) => !split.asking.some((a) => a.name === r.name)
        && st.hallNodes.some((n) => n.name === r.name && !n.gone && !n.trouble && n.status !== "rate_limited"));
      const turn = this.turnKey();
      const side = this.house !== "main";
      let nodes = side ? split.sides[this.house] : split.main;
      // A coordinator that reports stands at the map for as long as that takes, unless it is in the main hall already.
      const from = side ? null : this.reports[0]?.name;
      const visitor = from && !nodes.some((n) => n.name === from) && st.hallNodes.find((n) => n.name === from);
      // At the map a coordinator goes by its side quest's name (board SideQuests).
      const house = visitor && this.snapshot?.selected?.hallView?.members?.[visitor.name];
      if (visitor) nodes = [...nodes, { ...visitor, visiting: true, title: this.snapshot.selected.hallView.sideQuests.find((q) => q?.id === house)?.name }];
      const built = assignRooms(nodes, side ? this.sideMemo(this.house) : this.hallMemo, { boardEmpty: !this.snapshot?.selected?.posts?.length, stage: st.readOnly ? null : this.snapshot?.selected?.plan?.stage || null, awaitingApproval: st.awaitingApproval,
        smallJob: st.smallJob, stuck: nodes.filter((n) => n.trouble).map((n) => n.name),
        ...(side ? { side: true } : { keep: tabs.length ? "orchestrator" : "keep", reporting: Boolean(from) }) });
      this.hallRooms = { ...built, nodes, tabs, asking: split.asking, crashed: split.crashed };
      this.hallSnap = this.snapshot;
      this.hallTurn = turn;
    }
    this.logHallRooms(swarmId);
    const memo = this.house === "main" ? this.hallMemo : this.sideMemo(this.house);
    const key = `${this.house}|${memo.built.join(",")}|${Math.round(this.widthPt)}|${Math.round(this.heightPt || 0)}`;
    if (key !== this.hallFitKey) {
      this.hallFit = fitStage(memo.built, this.widthPt, this.heightPt); // how much of it shows is up to the line above the chat
      this.hallFitKey = key;
    }
    return { ...this.hallRooms, ...this.hallFit };
  }

  turnKey() { return `${this.house}|${this.reports[0]?.name ?? ""}|${[...this.meet.keys()]}`; }

  /** A side quest's house keeps its own rooms and seats, from hall.json when it was there. */
  sideMemo(id) {
    let memo = this.sideMemos.get(id);
    if (!memo) {
      memo = newHallMemo(this.hallMemo.swarmId);
      mergeMemo(memo, this.savedSides[id]);
      this.sideMemos.set(id, memo);
    }
    return memo;
  }

  /** Walks into another house: whoever is in it is already there, nobody walks in from the gate for it. */
  enterHouse(id) {
    this.reports = [];
    this.pauseError = null;
    if (id === this.house) return;
    this.house = id;
    this.actors.clear();
    this.hearth = newHearth();
    this.hallWarm = false;
    this.hallRooms = null;
    this.errandQueue = [];
    this.summon = null;
    this.said = new Set();
  }

  /**
   * The built rooms and seats survive a reload: read once per swarm, written when they change (one write per new
   * room or seat change). Runs from the poll, never from render.
   */
  syncHallFile(swarmId, cx) {
    if (!swarmId || checking()) return;
    const file = `${appHome()}/data/herdr-swarm/${swarmId}/hall.json`;
    if (this.hallFileFor !== swarmId) {
      readTextFile(file).then((txt) => {
        if (this.hallFileFor !== swarmId) return;
        this.hallDisk = txt ?? null; // writeTextFile only replaces what it last saw
        try { if (txt) this.hallPending = { swarmId, data: JSON.parse(txt) }; } catch {}
        this.hallLoaded = swarmId;
        this.hallSnap = null;
        this.paint(cx);
      }).catch(() => { if (this.hallFileFor === swarmId) this.hallLoaded = swarmId; });
      this.hallLoaded = null;
      this.hallSaved = null;
      this.hallFileFor = swarmId;
      return;
    }
    if (this.hallLoaded !== swarmId || this.hallMemo.swarmId !== swarmId || !this.hallMemo.built.length) return;
    const sides = { ...this.savedSides };
    for (const [id, memo] of this.sideMemos) if (memo.built.length) sides[id] = memoToJson(memo);
    const json = JSON.stringify({ ...memoToJson(this.hallMemo), ...(Object.keys(sides).length ? { sides } : {}) });
    if (json === this.hallSaved) return;
    writeTextFile(file, json, this.hallDisk).then(() => { this.hallDisk = json; }).catch(() => {
      this.hallSaved = null;
      readTextFile(file).then((t) => { this.hallDisk = t ?? null; }).catch(() => {});
    });
    this.hallSaved = json;
  }

  /** Where a plan's markdown file is, or null. */
  planFilePath(plan) {
    const raw = planFileOf(plan);
    return raw && (raw.startsWith("~/") ? home() + raw.slice(1) : raw);
  }

  /** Reads the plan's markdown file for the Plan tab; runs from the poll, never from render, and repaints only on a change. */
  syncPlanFile(plan, cx) {
    const path = this.planFilePath(plan), id = this.snapshot?.selected?.swarmId;
    if (!path) return this.showPlan(null, null, cx);
    const show = (text) => { if (this.snapshot?.selected?.swarmId === id) this.showPlan(path, text, cx); }; // else a late answer
    if ((this.planFor !== id || this.planPath !== path) && (this.planWait?.id !== id || this.planWait.path !== path)) {
      const wait = this.planWait = { id, path };
      cx.timer.after(PLAN_READ_MAX, (cx) => { if (this.planWait === wait && this.snapshot?.selected?.swarmId === id) this.showPlan(path, null, cx); });
    }
    readTextFile(path).then(show).catch(() => show(null));
  }

  /** True until the plan file of the quest on screen has been read, or could not be: Approve waits for that. */
  planLoading() {
    const sel = this.snapshot?.selected, path = this.planFilePath(sel?.plan);
    return Boolean(path) && (this.planFor !== sel.swarmId || this.planPath !== path);
  }

  /** The plan has a file, and it could not be read: nobody has seen this plan, so it can't be approved. */
  planUnread() {
    return this.planText == null && !this.planLoading() && Boolean(this.planFilePath(this.snapshot?.selected?.plan));
  }

  /** Reads the plan file again, as for a quest that has just come on screen: "Loading the plan" until it is there or gives up. */
  retryPlan(cx) {
    this.planFor = null;
    this.syncPlanFile(this.snapshot?.selected?.plan, cx);
    cx.notify();
  }

  /**
   * The plan text on screen (null: none, or it cannot be read). When the plan of this quest changes while it waits for
   * approval, that shows by the button.
   */
  showPlan(path, text, cx) {
    this.planWait = null;
    const sel = this.snapshot?.selected, seen = `${path}|${text ?? sel?.plan?.council?.planSha}`;
    if (sel?.swarmId === this.planFor && seen === this.planSeen) return;
    this.planNote = sel?.swarmId === this.planFor && Boolean(sel) && !sel.readOnly && gateOf(sel.plan).awaiting;
    this.planText = text;
    this.planPath = path;
    this.planFor = sel?.swarmId;
    this.planSeen = seen;
    if (this.planNote) cx.timer.after(REST_MS, (cx) => cx.notify());
    cx.notify();
  }

  /** Reads the quest's designs.json for the Plan tab picker; from the poll, repaints only on a change. */
  syncDesigns(swarmId, cx) {
    if (!swarmId) return;
    if (this.designsFor !== swarmId) { this.designs = []; this.designSel = null; this.docMenuOpen = false; this.designsFor = swarmId; }
    readTextFile(`${appHome()}/data/herdr-swarm/${swarmId}/designs.json`).then((txt) => {
      if (this.designsFor !== swarmId) return;
      let list = [];
      try { const v = txt ? JSON.parse(txt) : []; list = Array.isArray(v) ? v.filter((d) => d && typeof d.slug === "string") : []; } catch {}
      const apply = (names) => {
        if (this.designsFor !== swarmId) return;
        if (names) list = withExistingSnapshots(list, names);
        if (JSON.stringify(list) === JSON.stringify(this.designs)) return;
        this.designs = list;
        cx.notify();
      };
      if (!list.some((d) => d.snapshot)) return apply(null);
      // The host has no exists check: list the folder, so a deleted snapshot shows the placeholder, not a broken image.
      exec("/bin/ls", ["-1", `${appHome()}/data/herdr-swarm/${swarmId}/designs`], { timeout: 3000 })
        .then((r) => apply(r.code === 0 ? String(r.stdout ?? "").split("\n").filter(Boolean) : []), () => apply(null));
    }).catch(() => {});
  }

  /** What is known of this quest's files goes on a new snapshot; null: not read yet, and then no step is done by it. */
  addStepFacts(sel) {
    if (!sel?.planSteps?.length && !sel?.plan?.sideQuests) return;
    const { plan, record = null, turns } = this.stepFacts.get(sel.swarmId) ?? {};
    // `recordRead` tells a record that could not be read from one that has not been read yet.
    Object.assign(sel, { owners: plan ? plan.owners : this.planFilePath(sel.plan) ? null : undefined, titles: plan?.titles, record, recordRead: turns?.record !== undefined });
  }

  /**
   * Reads what the engine's snapshot leaves out of a step: its owner and full name in the plan file, and with side quests
   * the engine's record of it, which does not wait for the plan file. Runs from the poll and holds nothing up; a change is
   * shown and published when it comes. An answer older than the last one is dropped. A plan text without every step the
   * engine lists is not read, or half written: the last good owners and names stay.
   */
  syncStepFacts(sel, publish, cx) {
    if (!sel?.planSteps?.length && !sel?.plan?.sideQuests) return;
    const id = sel.swarmId, turn = ++this.factsTurn;
    const read = (name, file, parse, unread) => {
      const take = (value) => {
        const known = this.stepFacts.get(id) ?? {};
        if (turn < (known.turns?.[name] ?? 0)) return;
        const same = known.turns?.[name] !== undefined && JSON.stringify(known[name]) === JSON.stringify(value);
        this.stepFacts.set(id, { ...known, [name]: value, turns: { ...known.turns, [name]: turn } });
        const now = this.snapshot?.selected;
        if (same || now?.swarmId !== id) return;
        const next = { ...now };
        this.addStepFacts(next);
        this.snapshot = { ...this.snapshot, selected: next }; // a new object: the counts are kept per snapshot
        publish(next);
        this.paint(cx);
      };
      readTextFile(file).then((text) => (text == null ? unread() : parse(text))).catch(unread).then(take).catch((e) => log.error("step-facts", e));
    };
    const plan = sel.planSteps?.length ? this.planFilePath(sel.plan) : null;
    const lastGood = () => this.stepFacts.get(id)?.plan ?? null;
    const factsIn = (text) => {
      const owners = stepOwners(text);
      return sel.planSteps.every((s) => Object.hasOwn(owners, String(s.id))) ? { owners, titles: stepTitles(text) } : lastGood();
    };
    if (plan) read("plan", plan, factsIn, lastGood);
    if (sel.plan.sideQuests) read("record", `${appHome()}/data/herdr-swarm/${id}/side-quests.json`, JSON.parse, () => null);
  }

  /**
   * Shows a canvas in the Atelier panel: the tab of this space that has it, else a new one. A tab with another canvas is never
   * taken over. shortcut: after a restart Atelier says what a tab shows once it has been looked at, so until then a second tab
   * can come; let it say so for saved tabs when that gets in the way.
   */
  openCanvas(canvas, cx) {
    if (this.opening === canvas) return;
    // Asked of the layout, not of time: an Atelier that is only slow is there.
    const shown = herdr.layout?.();
    if (shown && !inTree(inTree(shown, "panel-body"), "atelier")) return this.sayFailed("Atelier can't be shown", "This side panel has no Atelier tab.", cx);
    this.opening = canvas;
    cx.spawn(async (cx) => {
      try {
        const real = String((await exec("/bin/sh", ["-c", 'cd -- "$1" && pwd -P', "sh", canvas], { timeout: 8000 })).stdout ?? "").replace(/\n$/, "") || canvas;
        const key = `atelier:${createHash("sha256").update(real.replace(/^\/System\/Volumes\/Data(?=\/)/, "")).digest("hex").slice(0, 12)}`; // as Atelier names a canvas
        const active = () => shared("panel.active"), space = active()?.space, inFront = () => active()?.atelier ?? {};
        const ask = async (req, done) => {
          setShared("panel.ask", { ...req, at: this.askedAt = Math.max(Date.now(), (this.askedAt ?? 0) + 1) });
          for (let ms = 0; ms < TAB_MS && !done(); ms += 100) await new Promise((r) => cx.timer.after(100, r));
          return done();
        };
        const keys = shared("atelier.tabs")?.keys ?? {}, front = inFront();
        const loading = front.openCanvas?.path === canvas && !keys[front.tab] ? [front.tab] : []; // opened a moment ago
        // A tab of another space is not open here: picking it does nothing, and it does not come to the front.
        for (const tab of [...loading, ...Object.keys(keys).filter((t) => keys[t] === key).sort((x, y) => (y === front.tab) - (x === front.tab))]) {
          if (await ask({ op: "select", id: tab }, () => inFront().tab === tab)) return;
          if (active()?.space !== space) return; // they went elsewhere meanwhile
        }
        await ask({ op: "new", id: "atelier", canvas }, () => inFront().openCanvas?.path === canvas);
      } catch (e) {
        this.sayFailed("Atelier can't be shown", String(e?.message ?? e).split("\n")[0], cx);
      } finally { this.opening = null; }
    });
  }

  /** Said in a notice: the line in the panel is gone at the next poll. */
  sayFailed(title, body, cx) {
    this.lastError = `${title}: ${body}`;
    notify({ title, body, level: "warning" });
    cx.notify();
  }

  /** Makes the drawing of who does what and shows it. Beside everything else: Send and Approve go on working. */
  openDiagram(st, cx) {
    if (this.drawing) return;
    this.drawing = st.swarmId;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(this.swarmBin(), ["diagram", st.swarmId], { timeout: 30000 });
        let said = null;
        try { said = JSON.parse(res.stdout); } catch {}
        if (res.code !== 0 || !said?.data?.canvas) throw new Error(said?.error || res.stderr?.trim() || (res.code ? `The quest tool stopped (exit ${res.code}).` : "No drawing came back."));
        this.openCanvas(said.data.canvas, cx);
      } catch (e) {
        this.sayFailed("The diagram could not be made", String(e?.message ?? e).split("\n")[0], cx);
      } finally {
        this.drawing = null;
        cx.notify();
      }
    });
  }

  /** The system's Reduce motion setting (macOS), read once: the Hall's room life then stands still. */
  readReduceMotion() {
    exec("defaults", ["read", "com.apple.universalaccess", "reduceMotion"], { timeout: 3000 })
      .then((res) => { this.reduceMotion = String(res?.stdout ?? "").trim() === "1"; })
      .catch(() => {});
  }

  /** Moves the hall agents and its clock; only repaints when someone actually moved (and while the Keep plays its summon). */
  walk(cx) {
    if (window()?.visible === false) { this.lastWalk = Date.now(); return WALK_HIDDEN_MS; }
    const now = Date.now();
    const dt = Math.min(0.5, (now - this.lastWalk) / 1000);
    this.lastWalk = now;
    this.hallClock += dt;
    if (this.dirty) this.kick(cx);
    if (this.restDrawn && now >= this.restDrawn) { this.restDrawn = 0; this.paint(cx); }
    if (this.viewMode !== "studio" || !this.snapshot || checking()) return WALK_IDLE_MS;
    const st = this.viewState();
    if (st.empty) return WALK_IDLE_MS;
    const hall = this.hallState(st);
    this.queueErrands();
    const started = this.runErrands();
    // The first step after a swarm (re)loads places everyone; agents that join later walk in from the street.
    // With several houses, somebody who comes from another house was not summoned: only a name never seen before was.
    const seen = hall.tabs.length ? this.seenNames : null;
    // The orchestrator's room draws no summon, so none starts there.
    const onJoin = (name) => { if (hall.layout.cards.keep && name !== "coordinator" && !seen?.has(name)) this.summon = { name, at: this.hallClock }; };
    const lively = stepHearth(this.hearth, hall.placements, this.actors, dt, { reduced: this.reduceMotion });
    const moved = stepActors(this.actors, hearthPlacements(this.hearth, hall.placements), dt, { layout: hall.layout, walkIn: this.hallWarm, onJoin, instant: this.reduceMotion });
    this.hallWarm = true;
    this.seenNames = new Set(st.hallNodes.map((n) => n.name));
    // The Keep's summon is drawn from the hall clock: repaint while it plays and once more when it ends.
    const summoning = Boolean(this.summon) && this.hallClock - this.summon.at < SUMMON_SEC;
    const ended = Boolean(this.summon) && !summoning;
    if (ended) this.summon = null;
    // Herdr stops a slow draw halfway (about 50 ms), and then the house on screen is still the old one: draw it again, moved
    // or not, but later each time (waitAfter), or a busy Mac gets busier.
    if (this.stillKey === null) { if (now - this.drawAt >= this.drawWait) this.paint(cx); }
    else if (this.peopleCut ? now - this.peopleAt >= this.peopleWait
      : moved || lively || started || (summoning && !this.reduceMotion) || ended || (this.people && this.peopleSt !== st)) {
      // The house itself changes only when somebody arrives, leaves, starts or stops: then the whole panel repaints.
      if (!this.people || this.houseFacts(st, hall, this.whoIsWhere(st, hall)).key !== this.stillKey) this.paint(cx);
      else cx.notify(this.people);
    }
    // A talk (bubble) is timed by this loop: keep the fast step while one is open or waiting.
    const talking = this.errandQueue.length > 0 || this.reports.length > 0 || [...this.actors.values()].some((x) => x.errand || x.say);
    return moved || talking || (summoning && !this.reduceMotion) ? WALK_MS : WALK_IDLE_MS;
  }

  /** New board posts become walks: the author goes over to everyone they @mentioned (or to the table for @all). */
  queueErrands() {
    const sel = this.snapshot?.selected;
    if (!sel) return;
    const posts = Array.isArray(sel.posts) ? sel.posts : [];
    const top = posts.reduce((m, x) => Math.max(m, x.seq || 0), 0);
    // What was said before the panel first read the board is not said again; a planning under way still gathers.
    const first = this.seenFor !== sel.swarmId;
    const now = Date.now(), errands = [], reports = []; // kept after the reading: a cut one is read again
    for (const post of posts) {
      if (!first && (post.seq || 0) <= this.seenSeq) continue;
      if (post.from === "user" || post.as_person || post.kind === "brief") continue;
      if (now - (post.ts || now) > FRESH_MS) continue;
      const to = Array.isArray(post.to) ? post.to : [];
      // Side coordinators who write to each other plan at the Council (board SideQuests), and the post is said there.
      const peers = !to.includes("coordinator") && this.leadsSideQuest(post.from) ? to.filter((t) => t !== post.from && this.leadsSideQuest(t)) : [];
      if (peers.length) {
        const together = [post.from, ...peers];
        for (const name of together) this.meet.set(name, { at: post.ts || now, peers: new Set([...(this.meet.get(name)?.peers ?? []), ...together.filter((o) => o !== name)]) });
        if (!first && this.house === "main") errands.push({ from: post.from, to: to.filter((t) => t !== post.from), text: String(post.text || ""), at: now, meet: true });
        continue;
      }
      if (first) continue;
      // A side quest's coordinator reports to the orchestrator: it comes to the map (runReport).
      if (this.house === "main" && to.includes("coordinator") && this.leadsSideQuest(post.from)) {
        reports.push({ name: post.from, text: String(post.text || ""), at: now, said: false });
        continue;
      }
      const names = to.filter((t) => t !== post.from && this.actors.has(t));
      if (to.includes("all") || names.length) {
        errands.push({ from: post.from, to: to.includes("all") ? "all" : names, text: String(post.text || ""), at: now });
      }
    }
    if (first) this.errandQueue = [];
    this.errandQueue.push(...errands);
    this.reports.push(...reports);
    this.seenSeq = first ? top : Math.max(this.seenSeq, top);
    this.seenFor = sel.swarmId;
  }

  /** Starts the queued errands whose sender is free; returns true when one started (its bubble or walk needs a repaint). */
  runErrands() {
    const reported = this.runReport(), now = Date.now();
    this.endPlanning(now);
    if (!this.errandQueue?.length) return reported;
    let started = reported;
    this.errandQueue = this.errandQueue.filter((e) => {
      // A planning post waits for those it gathers to come in, but no longer than any post waits.
      if (e.meet && now - e.at <= 35000 && [e.from, ...e.to].some((n) => this.meet.has(n) && !this.actors.has(n))) return true;
      if (!this.actors.has(e.from)) return false;
      // Waited too long, or Reduce motion: no walk, said at the desk. False while the sender is out or talking: keep it.
      if (this.reduceMotion || now - e.at > 35000) {
        if (!sayAtDesk(this.actors, e.from, e.to, e.text)) return true;
      } else {
        if (errandBlocked(this.actors, e.from, e.to)) return true; // this post waits its turn
        if (!startErrand(this.actors, e.from, e.to, e.text) && !sayAtDesk(this.actors, e.from, e.to, e.text)) return true;
      }
      started = true;
      return false;
    });
    return started;
  }

  /** The planning is over for whoever has written nothing to another side coordinator for a while, once they have spoken. */
  endPlanning(now) {
    for (const [name, { at }] of this.meet) {
      const a = this.actors.get(name);
      if (now - at > FRESH_MS && !a?.errand && !a?.say) this.meet.delete(name);
    }
  }

  leadsSideQuest(name) {
    const view = this.snapshot?.selected?.hallView;
    return Boolean(view?.sideQuests?.length) && Object.hasOwn(view.members ?? {}, name) && this.snapshot.selected.members?.[name]?.role === "coordinator";
  }

  /** The first report: said once its coordinator and the orchestrator stand still, then both go back. True when it moved on. */
  runReport() {
    const report = this.reports[0];
    if (!report) return false;
    const a = this.actors.get(report.name), boss = this.actors.get("coordinator");
    const late = Date.now() - report.at > 45000;
    if (report.said ? !a || (!a.say && !a.errand) || late : late) {
      this.reports.shift();
      return true;
    }
    if (report.said || !a || a.street || a.state === "walk" || boss?.state === "walk") return false;
    const beside = this.hallRooms?.nodes.find((n) => n.name === report.name)?.visiting;
    // Idle is not there yet: in by the door they stand for a tick. At the map both speak from their own places.
    const there = (x, name) => { const pl = this.hallRooms?.placements.get(name); return !pl || (x?.col === pl.col && x?.row === pl.row); };
    if (beside && !(there(a, report.name) && there(boss, "coordinator"))) return false;
    // Beside the map already, it says it there; one that was in the hall walks over.
    report.said = Boolean((!beside && !this.reduceMotion && startErrand(this.actors, report.name, ["coordinator"], report.text)) || sayAtDesk(this.actors, report.name, ["coordinator"], report.text));
    return report.said;
  }

  swarmBin() {
    return `${appHome()}/bin/herdr-swarm`;
  }

  tick(cx) {
    const want = shared("swarm.focus");
    if (want?.swarmId && want.at !== this._lastFocusAt) {
      // The note is shared by every panel: only the panel beside the chat that wrote it obeys.
      const mine = String(this.context().terminal || "").split(",");
      if (want.terminal && mine.includes(want.terminal)) {
        this.pinSwarm(want.swarmId);
        this.filter = "all";
        this.focusedMember = null;
        // "Read plan" in the bar under the chat. An older press has been obeyed, or its panel never came.
        if (want.view === "plan" && Date.now() - want.at < NOTE_MS) this.openWaiting(cx, want.swarmId);
      }
      this._lastFocusAt = want.at;
      this.refresh(cx);
      return;
    }
    if (this.watchFor && !this.watchLive && Date.now() >= (this.watchRetryAt || 0)) this.startWatch(cx);
    const c = this.context();
    const ctxChanged = `${c.terminal || ""}|${c.cwd || ""}` !== this.ctxKey;
    if (ctxChanged || Date.now() - (this.lastRefreshAt || 0) >= STALE_MS) this.refresh(cx);
  }

  /** Watches the selected swarm's data folder: board, members and plan changes refresh the panel at once. */
  watchSwarm(swarmId, cx) {
    if (checking() || swarmId === this.watchFor || (swarmId && swarmId === this.watchGone)) return;
    this.stopWatch();
    if (swarmId) this.watchGone = null;
    this.watchFor = swarmId;
    this.watchRetryAt = 0;
    this.startWatch(cx);
  }

  /** One loop per generation; a cancelled, replaced or closed generation exits without touching the new one. */
  startWatch(cx) {
    const swarmId = this.watchFor;
    if (!swarmId || checking() || this.watchLive) return;
    const gen = this.watchGen;
    const dir = `${appHome()}/data/herdr-swarm/${swarmId}`;
    // Up before the loop starts: however the loop ends, at once included, its finally has the last word.
    this.watchLive = true;
    cx.spawn(async (cx) => {
      try {
        while (this.watchGen === gen) {
          // Down while the loop does its own work: a cut there ends it without its finally, and the tick starts it again.
          this.watchLive = false;
          const w = watchFolder(dir);
          this.watch = w;
          if (this.kickOnArm) { this.kick(cx); this.kickOnArm = false; }
          this.watchLive = true;
          let paths;
          try { paths = await w; } catch (e) {
            // The Quest was deleted: nothing to watch, and no error. The poll goes on and shows what is left.
            const gone = (await readTextFile(`${dir}/plan.json`).catch(() => null)) === null;
            if (this.watchGen !== gen) return;
            if (gone) { this.stopWatch(); this.watchGone = swarmId; return; }
            this.watch = null;
            this.watchRetryAt = Date.now() + WATCH_RETRY_MS;
            if (!this.watchFailLogged) { this.watchFailLogged = true; log.error("watch", e); }
            return;
          }
          if (this.watchGen !== gen) return;
          this.watchLive = false;
          if (!paths || !paths.length) { // not our cancel: back off a moment before re-arming
            this.watch = null;
            this.watchRetryAt = Date.now() + WATCH_EMPTY_MS;
            this.kickOnArm = true; // changes made while the watch was down
            return;
          }
          if (paths.every((p) => watchNoise(p, dir))) continue;
          this.kick(cx);
        }
      } finally {
        if (this.watchGen === gen) this.watchLive = false;
      }
    });
  }

  stopWatch() {
    this.watchGen = (this.watchGen || 0) + 1;
    this.watchFor = null;
    this.watchLive = false;
    const w = this.watch;
    this.watch = null;
    try { w?.cancel?.(); } catch {}
  }

  /** At most one refresh per WATCH_COALESCE_MS; a change during a poll or inside the window is picked up after it. */
  kick(cx) {
    if (this.pollBusy() || Date.now() - (this.lastRefreshAt || 0) < WATCH_COALESCE_MS) { this.dirty = true; return; }
    this.dirty = false;
    this.refresh(cx);
  }

  async close() {
    this.closed = true;
    this.pollTask?.cancel();
    this.walkTask?.cancel();
    this.stopWatch();
  }

  /** The chat this panel is beside: every terminal in the focused tab, and the folder it works in. */
  context() {
    let terminals_ = [];
    let cwd = null;
    try {
      const f = focused();
      terminals_ = (agents() ?? []).filter((a) => a.tab === f?.tab).map((a) => a.address);
      const mine = (terminals() ?? []).find((t) => terminals_.includes(t.address));
      cwd = mine?.cwd || f?.cwd || null;
    } catch {}
    return { terminal: terminals_.length ? terminals_.join(",") : null, cwd };
  }

  /** True when the node is the chat the person is in (its terminal is in the focused tab). */
  isThisChat(n) {
    const mine = String(this.context().terminal || "").split(",");
    return Boolean(n?.terminal && mine.includes(n.terminal));
  }

  /** "Claude", "Codex", "Antigravity" beside the name, so the agent type is readable at a glance. */
  agentLabel(n) {
    return n.isCoordinator
      ? `Coordinator · ${n.providerMeta.label}${this.isThisChat(n) ? " (this chat)" : ""}`
      : `${n.displayName} · ${n.providerMeta.label}`;
  }

  /** The person picked a swarm: it stays for this chat only, not for every chat. */
  pinSwarm(id) {
    const c = this.context();
    this.selectedSwarmId = id;
    this.pinned = { id, key: `${c.terminal || ""}|${c.cwd || ""}` };
  }

  /** A poll is under way. One that was cut off never says so, so none counts for longer than hc could take. */
  pollBusy() {
    return this.polling && Date.now() - (this.lastRefreshAt || 0) < POLL_GONE_MS;
  }

  refresh(cx) {
    if (this.pollBusy() || checking()) return;
    const c = this.context();
    const key = `${c.terminal || ""}|${c.cwd || ""}`;
    const prevKey = this.ctxKey;
    if (key !== this.ctxKey) {
      if (prevKey) log("context", { from: prevKey, to: key });
      this.selectedSwarmId = this.pinned?.key === key ? this.pinned.id : this.knownSwarmFor(c.terminal);
      this.filter = "all";
      this.focusedMember = null;
      this.confirmKill = null;
      this.feedKey = "";
      this.ctxKey = key;
    }
    this.polling = true;
    this.lastRefreshAt = Date.now();
    const args = ["studio", this.selectedSwarmId || "-", c.cwd || "-", c.terminal || "-"];
    try { this.spawnRefresh(cx, args, key); } catch (e) {
      // spawn refused (render context): hand the change back to the tick.
      this.polling = false;
      this.ctxKey = prevKey;
      throw e;
    }
  }

  /** The Quest this chat coordinates, when the last snapshot's swarm list already says so. */
  knownSwarmFor(terminal) {
    const mine = String(terminal || "").split(",").filter(Boolean);
    const hit = (this.snapshot?.swarms || []).find((s) => s.coordinatorTerminal && mine.includes(s.coordinatorTerminal));
    return hit?.swarmId || null;
  }

  /** Render noticed another chat: one refresh per change (ctxKey and polling are set before the spawn). */
  syncContext(cx) {
    if (this.pollBusy() || checking()) return;
    const c = this.context();
    if (`${c.terminal || ""}|${c.cwd || ""}` === this.ctxKey) return;
    try { this.refresh(cx); } catch (e) { log.error("context-refresh", e); }
  }

  /** Publishes this chat's quest for the quest pill; setShared re-renders every mod, so only when it changed. */
  publishQuest(key, selected, liveIds = []) {
    try {
      const chat = key.split("|")[0].split(",").filter(Boolean);
      const summary = selected ? questSummary(selected, assignBays(selected).workers, chat) : null;
      // The first publish of a session replaces what an earlier session left in the persisted map.
      const base = this.questPublished ? shared("swarm.quest") : {};
      const cur = base?.[key];
      this.wrote ??= {};
      const live = new Set(liveIds);
      // Another panel copy owns this key's live entry (different quest): leave it, or the two would flip it every poll.
      if (summary && cur && cur.swarmId !== summary.swarmId && live.has(cur.swarmId) && this.wrote[key] !== cur.swarmId) return;
      const next = nextQuestMap(base, key, summary, live);
      if (next) setShared("swarm.quest", next);
      this.questPublished = true;
      if (summary) this.wrote[key] = summary.swarmId; else delete this.wrote[key];
    } catch (e) { log.error("publish-quest", e); }
  }

  // Dev log (off unless switched on): stage and step-status changes, and each agent's Hall room. Ids and labels only.
  logSteps(sel) {
    try {
      if (!sel?.swarmId || sel.readOnly) return;
      const prev = this.lastSteps?.swarmId === sel.swarmId ? this.lastSteps : { swarmId: sel.swarmId, stage: null, council: null, status: {} };
      const stage = sel.plan?.stage ?? null, council = sel.plan?.council?.state ?? null;
      if (prev.stage !== stage || prev.council !== council) log("stage", { swarmId: sel.swarmId, from: prev.stage, to: stage, council });
      const status = {};
      for (const [name, m] of Object.entries(sel.members ?? {})) {
        status[name] = `${m?.status ?? ""}/${m?.liveState ?? ""}`;
        if (prev.status[name] !== status[name]) log("step", { swarmId: sel.swarmId, name, from: prev.status[name] ?? null, to: status[name] });
      }
      this.lastSteps = { swarmId: sel.swarmId, stage, council, status };
    } catch { /* a log must not break a refresh */ }
  }

  logHallRooms(swarmId) {
    try {
      const rooms = {};
      for (const [name, p] of this.hallRooms?.placements ?? []) rooms[name] = p.card;
      const json = JSON.stringify(rooms);
      if (this.lastHallRooms?.swarmId === swarmId && this.lastHallRooms.json === json) return;
      this.lastHallRooms = { swarmId, json };
      if (Object.keys(rooms).length) log("hall-rooms", { swarmId, rooms });
    } catch { /* ignore */ }
  }

  spawnRefresh(cx, args, key) {
    cx.spawn(async (cx) => {
      try {
        const res = await exec(this.swarmBin(), args, { timeout: 8000 });
        // Down before the work on the answer: a cut there runs no finally.
        this.polling = false;
        this.lastRefreshAt = Date.now();
        if (res.code === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          this.keepLive(parsed);
          this.addStepFacts(parsed?.selected);
          this.snapshot = parsed;
          this.syncPlanFile(parsed?.selected?.plan, cx); // first: Approve waits for it
          this.logSteps(parsed?.selected);
          const publish = (selected) => this.publishQuest(key, selected, (parsed?.swarms || []).map((x) => x.swarmId));
          publish(parsed?.selected);
          this.syncStepFacts(parsed?.selected, publish, cx);
          this.followFeed();
          this.syncHallFile(parsed?.selected?.swarmId, cx);
          this.syncDesigns(parsed?.selected?.swarmId, cx);
          // Antigravity's own teams have no folder here: the poll alone (STALE_MS) keeps them fresh.
          this.watchSwarm(parsed?.selected?.source === "agy-native" ? null : parsed?.selected?.swarmId || null, cx);

          this.lastError = null;
          if (this.refreshFails > 1) log("refresh recovered", { failures: this.refreshFails, forMs: Date.now() - this.refreshFailedAt });
          this.refreshFails = 0;
        } else if (res.stderr) {
          this.lastError = res.stderr.trim().split("\n")[0];
        }
      } catch (e) {
        const msg = e?.message || "Could not load swarm status";
        // Not every poll: the count is written once it works again.
        this.refreshFails = (this.refreshFails || 0) + 1;
        if (this.refreshFails === 1) this.refreshFailedAt = Date.now();
        if (msg !== this.lastError) log.error("refresh", e);
        this.lastError = msg;
      } finally {
        this.polling = false;
        this.lastRefreshAt = Date.now();
        this.paint(cx);
      }
    });
  }

  /** hc answering nothing says nothing about anybody: the first such poll keeps what was known, the next shows what it has. */
  keepLive(next) {
    const members = next?.selected?.members, ran = Object.values(members ?? {}).filter((m) => m.terminal && m.status !== "killed");
    const silent = ran.length > 0 && ran.every((m) => !m.live), last = this.snapshot?.selected;
    if (silent && !this.silent && last?.swarmId === next.selected.swarmId) for (const [name, m] of Object.entries(members)) m.live ??= last.members?.[name]?.live;
    this.silent = silent;
  }

  runSwarmCall(tool, payload, label, cx, onDone = null, onFail = null) {
    this.runSwarmArgs(["call", tool, JSON.stringify(payload)], label, cx, onDone, onFail);
  }

  /** The call is over. A press did nothing while it ran, and an impatient one just after it does nothing either: every button that decides rests again. */
  callOver() {
    this.busyAction = null;
    this.onScreen = {};
  }

  runSwarmArgs(args, label, cx, onDone = null, onFail = null) {
    if (this.busyAction || checking()) return;
    log("press", { label, cmd: args[0], tool: args[0] === "call" ? args[1] : undefined, swarmId: args[0] === "call" ? undefined : args[1] });
    this.busyAction = label;
    cx.notify();
    cx.spawn(async (cx) => {
      let answered = false;
      try {
        const res = await exec(this.swarmBin(), args, { timeout: 65000 });
        answered = true;
        this.callOver(); // before the work on the answer, as for the poll
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        if (res.code !== 0 || parsed?.ok === false) {
          const msg = parsed?.error || res.stderr?.trim() || `exit ${res.code}`;
          this.lastError = msg;
          // true: onFail has put the words on screen itself
          if (onFail?.(msg, parsed, cx) === true) this.lastError = null;
          else notify({ title: `Quest: ${label} failed`, body: msg, level: "warning" });
        } else {
          this.lastError = null;
          if (onDone) onDone(parsed?.data ?? parsed);
        }
      } catch (e) {
        log.error(`action:${label}`, e);
        if (!answered) onFail?.(e?.message || String(e), null, cx);
        notify({ title: `Quest: ${label} failed`, body: e?.message || String(e), level: "warning" });
      } finally {
        if (!answered) this.callOver(); // else it may be a call that onFail started
        cx.notify();
        this.refresh(cx);
      }
    });
  }

  /** A native agy member has no terminal: the CLI starts a chat host on its conversation, then we show it. */
  openNativeChat(member, cx) {
    const st = this.viewState();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(this.swarmBin(), ["open-native-chat", st.swarmId, member.name], { timeout: 25000 });
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        if (res.code !== 0 || !parsed?.ok) throw new Error(parsed?.error || res.stderr?.trim() || `exit ${res.code}`);
        try { run("agent.focus", { terminal: parsed.data.terminal }); } catch {}
      } catch (e) {
        log.error("open-chat", e);
        notify({ title: "Quest: Open Chat failed", body: e?.message || String(e), level: "warning" });
      }
    });
  }

  openMemberChat(member, cx) {
    if (!member?.terminal) {
      if (member?.conversationId && cx) this.openNativeChat(member, cx);
      return;
    }
    const list = terminals();
    const term = list.find((t) => t.address === member.terminal);
    const chatId = term?.labels?.["herdr-chat.chat"] || member.chatId;
    if (chatId) {
      run("overlay.close", { id: "terminal-peek" });
      if (this.shownPeek) closeOverlay(this.shownPeek);
      const provider = term?.labels?.["herdr-chat.provider"] || member.provider;
      this.shownPeek = openOverlay({
        mod: "chat",
        kind: "dialog",
        width: 0.8,
        height: 0.8,
        props: { chat: chatId, peek: member.terminal, ...(provider ? { provider } : {}) },
      });
      return;
    }
    run("agent.focus", { terminal: member.terminal });
  }

  /** Hidden and the fade is over: the list takes no space (it fades for 200 ms first). */
  chatFolded(swarmId) {
    return isHidden(this.chatBoxes, swarmId) && this.folding !== swarmId;
  }

  snapshotNodes() {
    return this.viewState().allNodes || [];
  }

  /** A picked @ chip: sets who the post wakes and filters the list to that agent (@all and no chip show everyone). */
  pickChip(name, cx) {
    this.chip = name;
    this.filter = chipFilter(name);
    this.focusedMember = this.filter === "all" ? null : this.filter;
    this.composerInput.set_value(withoutMention(this.composerInput.value()));
    this.mentionQ = null;
    this.paint(cx);
  }

  /** Every filter change goes through here: the chip and the list go together (a different filter drops the chip). */
  setFilter(name) {
    this.filter = name;
    this.focusedMember = name === "all" ? null : name;
    if (this.chip && chipFilter(this.chip) !== name) this.chip = null;
  }

  /** The chip, unless its agent is not in this quest. */
  liveChip(st) {
    return this.chip === "all" || st.allNodes.some((n) => n.name === this.chip) ? this.chip : null;
  }

  clearChip(cx) {
    this.chip = null;
    this.filter = "all";
    this.focusedMember = null;
    this.paint(cx);
  }

  /** Remembered per quest: read once, written when the fold changes (outside render). */
  loadChatBoxes(cx) {
    if (this.chatBoxesLoaded) return;
    const file = `${appHome()}/data/herdr-swarm/chat-ui.json`;
    readTextFile(file).then((txt) => {
      this.chatDisk = txt ?? null;
      try { if (txt) this.chatBoxes = { ...JSON.parse(txt), ...this.chatBoxes }; } catch {}
      cx.notify();
    }).catch(() => {});
    this.chatBoxesLoaded = true;
  }

  saveChatBoxes() {
    const file = `${appHome()}/data/herdr-swarm/chat-ui.json`;
    const json = JSON.stringify(this.chatBoxes);
    writeTextFile(file, json, this.chatDisk ?? null).then(() => { this.chatDisk = json; }).catch(() => {
      readTextFile(file).then((t) => { this.chatDisk = t ?? null; }).catch(() => {});
    });
  }

  toggleChat(st, cx) {
    log("press", { label: isHidden(this.chatBoxes, st.swarmId) ? "Show chat" : "Hide chat", swarmId: st.swarmId });
    if (isHidden(this.chatBoxes, st.swarmId)) {
      const { boxes, restore } = showChat(this.chatBoxes, st.swarmId);
      this.chatBoxes = boxes;
      const last = st.posts[st.posts.length - 1];
      this.feedKey = `${st.swarmId}|${this.filter}|${last ? last.seq : 0}`; // the follow must not jump past the restored place
      if (st.posts.length) { try { this.feedScroll.scroll_to_item(restoreIndex(restore, st.posts.length)); } catch {} }
    } else {
      let mark = { atEnd: true, index: 0 };
      try {
        const o = this.feedScroll.offset(), c = this.feedScroll.content_size(), v = this.feedScroll.viewport_size();
        mark = scrollMark(o.y, c.height, v.height, st.posts.length);
      } catch {}
      this.chatBoxes = hideStage(hideChat(this.chatBoxes, st.swarmId, this.snapshot?.selected?.posts, mark), st.swarmId, false);
      if (!this.reduceMotion) {
        // Fade out for 200 ms (native opacity transition), then give the space to the Hall: one timer, once.
        this.folding = st.swarmId;
        this.foldTask = cx.timer.after(220, (cx2) => { if (this.folding === st.swarmId) { this.folding = null; this.hallSnap = null; cx2.notify(); } });
      }
    }
    if (isHidden(this.chatBoxes, st.swarmId) === false) this.folding = null;
    this.saveChatBoxes();
    cx.notify();
  }

  /** Studio, Plan or Tabs shown or put away; the chat has all the space then. */
  showStage(on, cx, id = this.snapshot?.selected?.swarmId) {
    if (id && stageHidden(this.chatBoxes, id) === on) {
      this.chatBoxes = hideStage(this.chatBoxes, id, !on);
      this.saveChatBoxes();
    }
    this.paint(cx);
  }

  /** The line above the chat goes to this height. `last`: that is where it stays (saved once, not at every move). */
  moveLine(height, last, cx) {
    const chat = this.feedScroll.viewport_size().height, now = this.drag ?? { h: this.stagePt || stageHeight(this.chatBoxes), chat };
    const fit = stageFit(height, now.h, now.chat);
    if (fit !== stageHeight(this.chatBoxes)) this.chatBoxes = setStageHeight(this.chatBoxes, fit);
    if (last) this.saveChatBoxes();
    cx.notify();
  }

  /** Sends what is in the box, with the parts of the plan it is about. `only`: this part alone, to have it explained; the box stays as it is. */
  sendBoardPost(cx, only = null) {
    const st = this.viewState(), id = st.swarmId;
    if (st.empty || !st.canPost || this.busyAction) return; // something else runs: the words wait in the box
    const raw = only ? "" : this.composerInput.value().trim(), quotes = only ? [only] : this.quotesOf(st);
    if (!raw && !quotes.length) return;
    this.unsent = null; // what they were asked was about the words before this
    if (!only) { this.composerInput.set_value(""); this.quotes.delete(id); }
    // Not sent: back in the box. When they wrote on, or picked another quest, it waits above the box of its own quest.
    const back = () => {
      const here = this.viewState().swarmId === id && (!this.selectedSwarmId || this.selectedSwarmId === id);
      if (here && !this.composerInput.value().trim() && !this.quotes.get(id)?.length) this.fillBox(id, { text: raw, quotes });
      else this.notSent.set(id, joined(this.notSent.get(id), { text: raw, quotes }));
    };
    if (st.readOnly) this.runSwarmArgs(["post-native", id, postText(raw, this.liveChip(st), st.allNodes.map((n) => n.name))], "Post", cx, null, back);
    // About a part of the plan: named for the coordinator, so that no name in it, quoted or typed, wakes anybody else.
    else if (quotes.length) this.runSwarmArgs(["post-person", id, "--to", "coordinator", quoteText(quotes, raw)], "Post", cx, null, back);
    else this.runSwarmArgs(["post-person", id, postText(raw, this.liveChip(st), st.allNodes.map((n) => n.name))], "Post", cx, null, back); // as the person: wakes the coordinator too
  }

  fillBox(id, { text, quotes }) {
    if (text) this.composerInput.set_value(text);
    if (quotes.length) this.quotes.set(id, quotes);
  }

  /** Their own press: what could not be sent stands in front of what is in the box now. */
  putBack(id, cx) {
    const held = this.notSent.get(id); // none on the second press of a double press
    this.notSent.delete(id);
    if (held) this.fillBox(id, joined(held, { text: this.composerInput.value(), quotes: this.quotes.get(id) ?? [] }));
    this.composerInput.focus(); // the press took the keyboard from it
    cx.notify();
  }

  /** What the person has written for this quest and nobody has got: "box", "held" (it could not be sent), or null. */
  unsentIn(st) {
    if (this.composerInput.value().trim() || this.quotesOf(st).length) return "box";
    return this.notSent.has(st.swarmId) ? "held" : null;
  }

  // ---- Asking about a part of the plan ----

  /** Can words be marked in the plan: its text is here, there is room for the two choices, and Herdr tells what is marked. */
  canMark(st) {
    this.tellsMarks ??= typeof TextView.markdown("marks", "").on_selection_change === "function";
    return this.tellsMarks && this.canAsk(st) && this.planText != null && this.widthPt >= MARK_PT;
  }

  canAsk(st) { return Boolean(st.canPost && !st.readOnly); }
  quotesOf(st) { return this.canAsk(st) ? this.quotes.get(st.swarmId) ?? [] : []; }

  /** A document cut in parts (designs-view.js), once for each text. */
  partsIn(id, text) {
    if (this.docParts[id]?.text !== text) {
      this.docParts[id] = { text, parts: partsOf(text) };
      if (id === "plan-md") this.unmark(); // the places are of the old text
    }
    return this.docParts[id].parts;
  }

  unmark() { this.marks.clear(); this.markMenu = null; }

  /** The kit says what is marked in one view, the one that begins at `at`; a marking over several is said by each. null: nothing any more. */
  marked(at, s, cx) {
    if (s?.range && s.text?.trim()) this.marks.set(at, { from: at + s.range.start, to: at + s.range.end, words: s.text });
    else this.marks.delete(at);
    const all = [...this.marks.values()].sort((a, b) => a.from - b.from), zoom = settings()?.zoom || 1;
    if (!all.length) { if (!this.menuDown) this.markMenu = null; } // a press on the menu may end the marking before it counts
    else {
      const where = s?.position ? { x: s.position.x / zoom - this.stageAt.x, y: s.position.y / zoom - this.stageAt.y } : this.markMenu ?? { x: 0, y: 60 };
      this.markMenu = { from: all[0].from, to: all.at(-1).to, words: all.map((m) => m.words).join("\n"), x: where.x, y: where.y };
    }
    cx.notify();
  }

  /** Puts a part of the plan above the message box. */
  addQuote(st, quote, cx) {
    const now = this.quotesOf(st);
    if (!now.some((q) => q.src === quote.src && q.head === quote.head)) this.quotes.set(st.swarmId, [...now, quote]);
    this.composerInput.focus();
    cx.notify();
  }

  /** The quotes of this quest, each with where it stands in the plan now (`at`, null: its words changed); looked for once for each text. */
  quotesNow(st) {
    const quotes = this.quotesOf(st), doc = this.docParts["plan-md"], was = this.placed;
    if (was?.quotes === quotes && was.text === doc?.text) return was.list;
    const list = quotes.map((q) => ({ ...q, at: doc ? findQuote(doc.text, doc.parts, q) : null }));
    this.placed = { quotes, text: doc?.text, list };
    return list;
  }

  submitSpawn(cx) {
    const st = this.viewState();
    if (st.empty || st.readOnly) return;
    const name = this.spawnNameInput.value().trim().toLowerCase().replace(/^@+/, "");
    const brief = this.spawnBriefInput.value().trim();
    if (!name || !brief) {
      notify({ title: "Enter worker name and brief", level: "warning" });
      return;
    }
    this.runSwarmCall(
      "swarm_add",
      {
        swarm_id: st.swarmId,
        name,
        provider: this.spawnProvider || "auto",
        workspace: this.spawnWorkspace || "worktree",
        brief,
      },
      `Spawn @${name}`,
      cx,
      () => {
        this.spawnNameInput.set_value("");
        this.spawnBriefInput.set_value("");
        this.spawnOpen = false;
        this.focusedMember = name;
        notify({ title: `Spawned @${name}`, level: "success" });
      },
    );
  }

  submitNewSwarm(cx) {
    const title = this.newTitleInput.value().trim();
    const goal = this.newGoalInput.value().trim();
    if (!title) {
      notify({ title: "Enter a quest title", level: "warning" });
      return;
    }
    const cwd = activeSpaceCwd();
    const coord = activeCoordinatorInfo();
    this.runSwarmCall(
      "swarm_plan",
      {
        title,
        ...(goal ? { goal } : {}),
        ...(cwd ? { cwd } : {}),
        ...(coord.terminal ? { coordinator_terminal: coord.terminal } : {}),
        ...(coord.provider ? { coordinator_provider: coord.provider } : {}),
      },
      "Create quest",
      cx,
      (data) => {
        this.newTitleInput.set_value("");
        this.newGoalInput.set_value("");
        this.newSwarmOpen = false;
        if (data?.swarmId) this.pinSwarm(data.swarmId);
        this.spawnOpen = true;
        notify({ title: `Created quest "${title}"`, level: "success" });
      },
    );
  }

  switchWorker(swarmId, name, targetProvider, cx) {
    this.runSwarmCall(
      "swarm_switch",
      { swarm_id: swarmId, name, provider: targetProvider || "auto", reason: "Switched from Quest Studio" },
      `Switch @${name}`,
      cx,
      () => notify({ title: `Switched @${name} to ${providerMeta(targetProvider).label}`, level: "success" }),
    );
  }

  /**
   * Stop one agent. The engine refuses when that would lose work; only a yes to its own words sends `force`, after
   * asking once more without it: `agreed` is the refusal the person said yes to. Other words mean they are asked again.
   */
  killWorker(swarmId, name, cx, agreed = null) {
    const send = (force, cx, onFail) => this.runSwarmCall(
      "swarm_kill",
      { swarm_id: swarmId, name, ...(force ? { force: true } : {}) },
      `Kill @${name}`,
      cx,
      () => {
        if (this.confirmKill === name) { this.confirmKill = null; this.actionsMenuOpen = false; }
        if (this.focusedMember === name) this.focusedMember = null;
        if (this.filter === name) this.filter = "all";
        notify({ title: `Stopped @${name}`, level: "info" });
      },
      onFail,
    );
    send(false, cx, (msg, _parsed, cx) => {
      // Still looking at this agent's question: menu not closed, no other agent picked.
      const looking = this.actionsMenuOpen && this.confirmKill === name && this.filter === name;
      if (!looking || !msg.startsWith(`@${name} was not stopped: it has `)) return false;
      if (msg === agreed) send(true, cx);
      else this.stopAsk = { swarmId, name, msg };
      return true;
    });
  }

  uiOpts() {
    return {
      mode: this.replayMode,
      filter: this.filter,
      focusedMember: this.focusedMember,
    };
  }

  /** The view state for the current snapshot and filter, worked out once: every draw and every step of the walk asks. */
  viewState() {
    const key = `${this.replayMode}|${this.filter}|${this.focusedMember}`;
    if (this.stSnap !== this.snapshot || this.stKey !== key) {
      this.st = buildStudioViewState(this.snapshot, this.uiOpts());
      this.stSnap = this.snapshot;
      this.stKey = key;
    }
    return this.st;
  }

  palette(t) {
    const bg = t.background ?? "#111218";
    const surface = t.popover ?? t.surface ?? bg;
    const raised = t.raised ?? t.hover ?? surface;
    const border = t.border ?? t.input ?? "#2a2d3a";
    const fg = t.foreground ?? "#f4f4f5";
    const muted = t.muted ?? "#a1a1aa";
    const dim = t.dim ?? muted;
    const accent = t.accent ?? "#60a5fa";
    const card = t.surface ?? bg;
    const solid = t.solid ?? fg;
    const solidFg = t.solid_foreground ?? bg;
    return { bg, surface, raised, border, fg, muted, dim, accent, card, solid, solidFg, edge: t.input ?? border, blocked: t.blocked ?? "#f0705f", soft: hexAlpha(fg, 0.72), bad: t.ansi9 ?? "#ff9b8e" };
  }

  pill(id, label, active, p, onClick, { color = null, small = false } = {}) {
    const c = color || p.accent;
    return h_flex().id(id).h(small ? 21 : 24).px(small ? 7 : 9).gap(4).items_center().rounded(6).cursor_pointer()
      .border_1().border_color(active ? hexAlpha(c, 0.55) : hexAlpha(p.border, 0.85))
      .bg(active ? hexAlpha(c, 0.16) : p.surface)
      .text_size(small ? 10.5 : 11).font_medium()
      .text_color(active ? (color ? c : p.fg) : p.muted)
      .hover((st) => st.bg(active ? hexAlpha(c, 0.22) : p.raised).text_color(p.fg))
      .on_click((_e, cx) => onClick(cx))
      .child(label);
  }

  renderHeader(st, p) {
    const canCycle = st.swarms.length > 1;
    const pickSwarm = (id) => (cx) => {
      this.swarmMenuOpen = false;
      if (id !== st.swarmId) {
        this.pinSwarm(id);
        this.filter = "all";
        this.focusedMember = null;
        this.confirmKill = null;
        this.refresh(cx);
      }
      cx.notify();
    };

    const wide = this.widthPt >= HEAD_WIDE, makers = st.stats.providers;
    const icon = (name) => svg(`mods/swarm/assets/icons/${name}.svg`).size(14).flex_none();
    const refresh = quietButton({ div }, "hdr-refresh", base.Button.new("hdr-refresh").tab_index(0).accessibility_label("Refresh").tooltip("Refresh")
      .flex().w(28).h(28).items_center().justify_center().rounded(6).border_1().border_color(NONE).focus((s) => s.border_color(p.accent))
      .text_color(p.muted).hover((s) => s.bg(p.raised).text_color(p.fg))
      .child(icon("refresh").when(Boolean(this.busyAction), (el) => el.spin(900))), (cx) => this.refresh(cx)).flex_none();
    const top = h_flex().id("head-top").w_full().h(36).pl(10).pr(8).gap(6).items_center()
      .child(this.renderSwarmSwitcher(st, p, canCycle, pickSwarm))
      .when(st.readOnly && !st.canPost, (el) => el.child(h_flex().flex_none().h(20).px(7).items_center().rounded(5).bg(hexAlpha(p.accent, 0.14))
        .text_size(11).font_medium().text_color(p.accent).child("Read-only")))
      .when(wide && makers.length > 0, (el) => el.child(h_flex().id("hdr-makers").flex_none().gap(3).role("image").accessibility_label(`${makers.map((m) => m.label).join(" and ")} agents`)
        .children(makers.map((m) => div().w(16).h(16).rounded_full().flex().items_center().justify_center()
          .bg(hexAlpha(m.color, 0.2)).border_1().border_color(hexAlpha(m.color, 0.7)).text_size(9).font_semibold().text_color(m.color).child(m.short)))))
      .child(refresh);

    // The three views and Add agent in one pill; the thin line keeps the action apart from the views.
    const inUse = tabCount(st.swarmId, st.allNodes), sign = (color) => div().w(6).h(6).flex_none().rounded_full().bg(color);
    const part = (id, says, look, press) => quietButton({ div }, id, look(base.Button.new(id).tab_index(0).accessibility_label(says)
      .flex().h(26).gap(6).items_center().rounded(99).border_1().border_color(NONE).focus((s) => s.border_color(p.accent)).text_size(12).font_medium()), press).flex_none();
    const view = (mode, label, says, more, press) => part(`view-${mode}`, says, (b) => b.selected(this.viewMode === mode).px(11)
      .bg(this.viewMode === mode ? hexAlpha(p.fg, 0.16) : NONE).text_color(this.viewMode === mode ? p.fg : p.muted)
      .when(this.viewMode !== mode, (e) => e.hover((s) => s.text_color(p.fg))).child(label).children(more), (cx) => { this.viewMode = mode; press?.(); this.showStage(true, cx); });
    const views = h_flex().id("head-views").w_full().h(42).px(10).pb(10).items_center().border_b(1).border_color(p.border)
      .child(h_flex().id("head-pill").h(32).p(2).items_center().rounded(99).border_1().border_color(p.edge).bg(hexAlpha(p.fg, 0.03))
        .child(h_flex().gap(2)
          .child(view("studio", "Studio", "Studio", []))
          .child(view("plan", "Plan", st.waits ? "Plan, waits for you" : "Plan", st.waits ? [sign(p.blocked).id("plan-dot")] : [], () => { this.planNote = false; }))
          .child(view("tabs", "Tabs", inUse ? `Tabs, agents use ${inUse}` : "Tabs", inUse ? [h_flex().id("tabs-in-use").gap(4).items_center().text_size(11).text_color(p.accent).child(sign(p.accent)).child(String(inUse))] : [])))
        .when(!st.readOnly, (el) => el.child(div().id("hdr-cut").w(1).h(16).mx(3).flex_none().bg(hexAlpha(p.fg, 0.24)))
          .child(part("hdr-spawn", "Add an agent", (b) => (wide ? b.pl(8).pr(10) : b.w(32).justify_center().tooltip("Add an agent")).text_color(this.spawnOpen ? p.fg : p.muted)
            .bg(this.spawnOpen ? hexAlpha(p.fg, 0.16) : NONE).hover((s) => s.bg(p.raised).text_color(p.fg)).child(icon("user-plus")).children(wide ? ["Add agent"] : []),
          (cx) => { this.spawnOpen = !this.spawnOpen; this.newSwarmOpen = false; cx.notify(); }))));
    return v_flex().id("swarm-header").w_full().flex_none().bg(p.bg).child(top).children(st.empty ? [] : [views]);
  }

  renderSwarmSwitcher(st, p, canCycle, pickSwarm) {
    const label = h_flex().id("swarm-switcher").min_w(0).h(28).px(6).ml(-6).gap(6).items_center().rounded(8)
      .when(canCycle, (el) => el.cursor_pointer().hover((s) => s.bg(p.raised)))
      .child(svg("mods/swarm/swarm.svg").size(14).flex_none().text_color(p.accent))
      .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(p.fg).child(st.title))
      .when(canCycle, (el) => el.child(div().flex_none().text_size(11.5).text_color(p.muted).child(`(${st.swarms.length})`))
        .child(svg("mods/swarm/chevron-down.svg").size(12).flex_none().text_color(p.muted)));
    if (!canCycle) return div().flex_1().min_w(0).child(label);
    const row = (s) => {
      const active = s.swarmId === st.swarmId;
      return h_flex().id(`swarm-pick-${s.swarmId}`).w_full().h(30).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .bg(active ? p.raised : p.surface).text_size(12).text_color(active ? p.fg : p.muted)
        .hover((h) => h.bg(p.raised).text_color(p.fg))
        .on_click((_e, cx) => pickSwarm(s.swarmId)(cx))
        .child(svg("mods/swarm/swarm.svg").size(12).flex_none().text_color(active ? p.accent : p.dim))
        .child(div().flex_1().min_w(0).truncate().child(s.title || s.swarmId))
        .child(div().w(12).text_color(p.accent).child(active ? "\u2713" : ""));
    };
    // Only today's work and running swarms are listed; older ones sit behind "Show older" so the list stays short.
    const now = Date.now();
    const isRecent = (s) => s.swarmId === st.swarmId || (s.source === "herdr-swarm" && s.activeCount > 0) || (typeof s.updatedAt === "number" && now - s.updatedAt < 86_400_000);
    const recent = st.swarms.filter(isRecent);
    const older = st.swarms.filter((s) => !isRecent(s));
    const shown = this.showOlderSwarms ? st.swarms : recent;
    const finishedHerdr = st.swarms.filter((s) => s.source === "herdr-swarm" && s.activeCount === 0 && s.totalCount > 0 && s.swarmId !== st.swarmId).length;
    const act = (id, label, onClick) => h_flex().id(id).w_full().h(28).px(8).items_center().rounded(6).cursor_pointer()
      .text_size(11.5).text_color(p.muted).hover((h) => h.bg(p.raised).text_color(p.fg))
      .on_click((_e, cx) => onClick(cx)).child(label);
    const menu = v_flex().id("swarm-menu").w(290).p(4).gap(1).rounded(8).bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .children(shown.map(row))
      .when(older.length > 0, (el) => el.child(act("swarm-older", this.showOlderSwarms ? "Hide older" : `Show ${older.length} older`, (cx) => { this.showOlderSwarms = !this.showOlderSwarms; cx.notify(); })))
      .when(finishedHerdr > 0, (el) => el.child(act("swarm-archive", `Clear ${finishedHerdr} finished (archived, not deleted)`, (cx) => {
        this.runSwarmArgs(["archive-finished"], "Clear finished quests", cx, () => notify({ title: "Finished quests archived", level: "success" }));
        this.swarmMenuOpen = false; cx.notify();
      })))
      .child(act("swarm-prune", "Close idle agent chats", (cx) => {
        this.runSwarmArgs(["prune-subsessions"], "Close idle agent chats", cx, () => notify({ title: "Idle agent chats closed", level: "success" }));
        this.swarmMenuOpen = false; cx.notify();
      }));
    return div().flex_1().min_w(0).child(
      Popover.new("swarm-popover").anchor("top_left").open(this.swarmMenuOpen)
        .on_open_change((open, cx) => { this.swarmMenuOpen = open; cx.notify(); })
        .trigger(label).content(menu));
  }

  /** Which document is open on the Plan tab: "plan", "design" or "report" for the one that waits, or an approved design's slug. The one that waits is first. */
  openDoc(st) {
    if (this.designSel === "#plan") return "plan";
    if (this.designSel === "#who" && this.whoRows()) return "who";
    return this.designSel && this.designs.some((d) => d.slug === this.designSel) ? this.designSel : st.waits?.kind ?? "plan";
  }

  /** The engine's table of who does what: { rows } or { error }. None for a quest that is only read here, or from an older engine. */
  whoRows() { return this.snapshot?.selected?.whoDoesWhat ?? null; }

  /**
   * The line about what waits for the person, and `face`: what a press on its buttons would do now, and where they stand, as
   * text. `of`: what it is about while it can be read, for the question about words that are not sent. Null when nothing waits.
   */
  waitNow(st) {
    const w = st.waits, id = st.swarmId;
    if (!w) return null;
    const failed = w.kind === "report" ? this.closeFailed(id) : null;
    const said = failed?.text ?? { plan: this.approveError?.of === id ? this.approveError.text : null, design: this.designError?.of === `${id}|${w.design?.question}` ? this.designError.text : null }[w.kind];
    const there = this.viewMode === "plan" && this.openDoc(st) === w.kind, hidden = there && stageHidden(this.chatBoxes, id);
    const about = w.kind === "plan" ? this.planSeen : w.design?.question ?? "", of = there && !hidden ? [w.kind, id, about, w.report ?? "", failed?.text ?? ""].join("|") : null;
    const unsent = this.unsent && this.unsent.of === of && this.unsentIn(st);
    const words = waitWords(w, {
      open: there && !hidden, hidden, mark: w.kind === "plan" && this.canMark(st),
      busy: this.busyAction === { plan: "Approve plan", design: "Approve design", report: "Wrap up" }[w.kind], error: said, unsaved: Boolean(failed) && failed.noRecord !== false,
      loading: this.planLoading(), unread: this.planUnread(), changed: this.planNote, sent: w.kind === "design" && this.designSent === `${id}|${w.design.question}`,
      unsent, sure: Boolean(of) && this.sure === of,
    });
    // The notice over the line moves it when it comes or goes.
    return { ...words, kind: w.kind, of, face: words.buttons.length ? [w.kind, id, words.state, unsent || "", said ?? "", about, Boolean(st.alert || this.lastError)].join("|") : null };
  }

  /**
   * A press on the line's button that decides. Nothing while it rests or means something else than what was drawn, and not
   * over words of theirs that are not sent (`anyway`: they chose that). One press at a time (busyAction). `extra`: see closeQuest.
   * Complete quest ends every agent, so it asks first, as the pill does. Only "without saving" and "without it" don't: they are answers already.
   */
  decide(st, cx, anyway = false, extra = {}) {
    const line = this.mayDecide(st);
    if (!line) return;
    if (line.kind === "report" && line.state !== "sure" && !anyway && !extra.withoutRecord && !this.unsentIn(st)) {
      this.sure = line.of;
      return cx.notify();
    }
    if (line.kind === "report") return this.closeQuest(st.swarmId, extra, cx, { where: "report", anyway });
    if (!anyway && this.unsentIn(st)) {
      this.unsent = { of: line.of };
      cx.notify();
      return;
    }
    if (line.kind === "plan") this.approvePlan(st, cx);
    else this.approveDesign(st, cx);
    this.unsent = null;
  }

  /** The line as it is now, when a press on its buttons counts: it has rested, and it means what was drawn. */
  mayDecide(st) {
    const line = this.waitNow(st);
    return !this.busyAction && line?.buttons.some((b) => b.go && !b.off) && !rests(this.onScreen.wait, line.face, Date.now()) ? line : null;
  }

  /**
   * Approval is CLI only: `herdr-swarm approve <id> --sha <sha256 of the plan text on screen>` (not `call`); the engine
   * refuses when another plan was proposed since. Only what the person could read is approved, after its second (mayDecide).
   */
  approvePlan(st, cx) {
    if (!this.mayDecide(st)) return;
    // No text here: a quest without a plan file, which the engine lets no plan wait for approval from (swarm_propose).
    const sha = this.planText != null ? createHash("sha256").update(this.planText).digest("hex") : this.snapshot?.selected?.plan?.council?.planSha;
    this.approveError = null;
    this.planNote = false;
    this.runSwarmArgs(["approve", st.swarmId, ...(sha ? ["--sha", sha] : [])], "Approve plan", cx, () => notify({ title: "Plan approved", body: "The coordinator is starting the writers.", level: "success" }),
      (msg) => { this.approveError = { of: st.swarmId, text: String(msg).split("\n")[0] }; });
  }

  /** The person's own yes to the question about this design: the coordinator then saves exactly what they were shown. */
  approveDesign(st, cx) {
    const { question } = st.waits.design, of = `${st.swarmId}|${question}`;
    this.designError = null;
    this.runSwarmArgs(["post-person", st.swarmId, "--to", "coordinator", `#${question} yes`], "Approve design", cx, () => { this.designSent = of; },
      (msg) => { this.designError = { of, text: String(msg).split("\n")[0] }; });
  }

  /** Opens what waits on the Plan tab. */
  openWaiting(cx, id) {
    this.viewMode = "plan";
    this.designSel = null;
    this.planNote = false;
    this.showStage(true, cx, id);
  }

  /** A pill-shaped button that Tab reaches. `rests`: it is there, and a press does nothing yet. */
  goPill(p, { id, label, plain = false, off = false }, rests, press) {
    const button = base.Button.new(id).tab_index(0).accessibility_label(label.replace("…", "")).flex().h(28).px(plain ? 13 : 14).items_center().justify_center().rounded(99)
      .border_1().border_color(plain ? p.edge : NONE).focus((s) => s.border_color(p.accent)).text_size(12).bg(plain ? NONE : p.solid).text_color(plain ? p.fg : p.solidFg);
    const dim = off || rests;
    return quietButton({ div }, id, (plain ? button.font_medium() : button.font_semibold()).opacity(dim ? 0.45 : 1).when(!dim, (b) => b.hover((s) => (plain ? s.bg(p.raised) : s.opacity(0.9)))).child(label), press).flex_none();
  }

  /** What waits for the person: a plan, a design or the report, on every tab. Only where it can be read is there a button that decides. */
  renderWaiting(st, p) {
    if (!st.awaitingApproval) { if (this.approveError?.of === st.swarmId) this.approveError = null; this.planNote = false; }
    const line = this.waitNow(st);
    if (!line) return null;
    const look = line.state === "look";
    if (!look) this.nextFaces.wait = line.face;
    const resting = !look && (Boolean(this.busyAction) || rests(this.onScreen.wait, line.face, Date.now()));
    const press = { "wait-look": (cx) => this.openWaiting(cx), "plan-again": (cx) => this.retryPlan(cx), "wait-anyway": (cx) => this.decide(st, cx, true, this.unsent?.extra),
      "wait-send": (cx) => { if (this.mayDecide(st)) this.sendBoardPost(cx); }, "wait-back": (cx) => { if (this.mayDecide(st)) this.putBack(st.swarmId, cx); },
      "close-without-saving": (cx) => this.decide(st, cx, false, { withoutRecord: true }),
      "complete-not-yet": (cx) => { if (this.mayDecide(st)) { this.sure = null; cx.notify(); } } };
    // A new plan says so in every state: as the title, or under it.
    const news = (el, words) => el.id("plan-updated").role("status").accessibility_label(words), inTitle = line.state === "changed", below = this.planNote && !inTitle;
    const newest = st.waits.version ? `Version ${st.waits.version} is here` : "The plan was updated";
    const title = div().text_size(12).font_semibold().text_color(line.bad ? p.bad : p.fg).child(line.title), sub = div().text_size(11.5).text_color(p.soft).child(line.sub);
    return h_flex().id(line.kind === "plan" ? "plan-approval" : "wait-line").w_full().flex_none().flex_wrap().items_center().px(10).py(8).gap_x(10).gap_y(8)
      .bg(p.surface).border_b(1).border_color(p.edge)
      .child(h_flex().flex_1().flex_basis(190).min_w(0).gap(10).items_start()
        .child(div().w(7).h(7).mt(6).rounded_full().flex_none().bg(p.blocked))
        .child(v_flex().flex_1().min_w(0)
          .child(inTitle ? news(title, line.title) : title)
          .children(below ? [news(div().text_size(11.5).font_semibold().text_color(p.fg), newest).child(newest)] : [])
          .child(line.state === "error" ? sub.id("approve-error").role("alert").accessibility_label(line.sub) : sub)))
      .when(line.buttons.length > 0, (el) => el.child(h_flex().flex_none().flex_wrap().gap(6)
        .children(line.buttons.map((b) => this.goPill(p, b, resting && b.id !== "plan-again", press[b.id] ?? ((cx) => this.decide(st, cx)))))));
  }

  renderAlert(st, p) {
    if (!st.alert && !this.lastError) return null;
    const isErr = Boolean(!st.alert && this.lastError);
    const color = isErr || st.alert?.kind === "rate_limit" ? "#f87171" : "#fbbf24";
    const text = st.alert ? st.alert.text : this.lastError;
    return h_flex().id("swarm-alert").w_full().px(10).py(6).gap(8).items_center()
      .bg(hexAlpha(color, 0.12)).border_b(1).border_color(hexAlpha(color, 0.35))
      .child(div().w(6).h(6).rounded_full().flex_none().bg(color))
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(p.fg).truncate().child(text))
      .when(Boolean(st.alert?.actionLabel && st.alert?.actionTarget), (el) =>
        el.child(this.pill("alert-action", st.alert.actionLabel, true, p, (cx) => {
          const tgt = st.alert.actionTarget;
          if (tgt.nudge) {
            this.runSwarmCall("swarm_post", { swarm_id: st.swarmId, from: "coordinator", text: "@all Status check: please post progress or blockers on the board." }, "Nudge @all", cx);
          } else if (tgt.name && tgt.provider) {
            this.switchWorker(st.swarmId, tgt.name, tgt.provider, cx);
          }
        }, { color, small: true })));
  }

  /**
   * Where each placed agent is drawn, in house art px: in a hallway, or on its tile (a settled agent takes its slot's
   * nudge; a sleeper lies in the bed). `card` is null in a hallway; z orders back to front.
   */
  whoIsWhere(st, hall) {
    const L = hall.layout, byName = new Map(hall.nodes.map((n) => [n.name, n])), who = [];
    for (const [name, pl] of hearthPlacements(this.hearth, hall.placements)) {
      const n = byName.get(name);
      if (!n) continue;
      const a = this.actors.get(name) || null;
      if (a?.street) {
        if (!a.street.d && !a.sx && !a.sy) continue; // not on its route yet
        who.push({ n, a, pl, card: null, hx: a.sx, hy: a.sy, z: a.sy, seated: false, pose: poseOf(a) });
        continue;
      }
      const card = a?.card || pl.card, c = L.cards[card];
      if (!c) continue;
      const d = roomData(card), oy = c.y + c.head;
      const settled = !a || (a.state !== "walk" && a.card === pl.card && a.col === pl.col && a.row === pl.row);
      const pose = a ? poseOf(a) : { dir: pl.dir || "d", frame: pl.mode === "stand" ? 1 : 7, sleep: pl.mode === "sleep" };
      const t = a ? { x: d.ox + a.x, y: d.oy + a.y } : tileXY(card, pl.col, pl.row);
      let x = t.x + (settled ? pl.nx || 0 : 0), y = t.y + (settled ? pl.ny || 0 : 0);
      if (pose.sleep && d.life.sleep) { x = d.life.sleep[0] + 16; y = d.life.sleep[1] + 16; }
      const seated = !pose.sleep && (a ? isSeated(a) : pl.mode !== "stand");
      who.push({ n, a, pl, card, settled, hx: c.x + x, hy: oy + y, z: oy + (pose.sleep ? 1 : y + TILE / 2 + CHAR_ZY_OFFSET), seated, pose });
    }
    return who;
  }

  /** What the still house shows for who is where: { rooms: { card: lights, screen and sign }, key (changes when any of it does) }. */
  houseFacts(st, hall, who) {
    const L = hall.layout, byName = new Map(hall.nodes.map((n) => [n.name, n])), rooms = {};
    const desk = hall.nodes.find((n) => n.desk); // a side house's Keep is its coordinator's
    const planRoom = hall.planReady ? (st.smallJob ? "keep" : "council") : null;
    for (const id of Object.keys(L.cards)) {
      const here = who.filter((w) => w.card === id), owner = kindOf(id) === "keep" ? byName.get("coordinator") ?? desk : byName.get(ownerOf(id));
      const home = here.find((w) => w.n === owner), asleep = Boolean(home?.pose.sleep);
      rooms[id] = {
        lit: here.length > 0,
        code: home?.a?.state === "type" ? owner.providerMeta.color : null,
        stopped: owner?.trouble || null,
        dot: ownerOf(id) ? owner?.providerMeta.color || null : null,
        sign: signOf(id, {
          widthPt: Math.round(L.cards[id].w * L.scale), here: here.length, ownerHome: Boolean(home), asleep, done: owner?.status === "done",
          wakes: asleep ? wakesAt(owner.rateLimit) : null,
          need: id === planRoom ? "plan ready, needs you" : hall.needs.has(id) ? "needs you" : owner?.trouble || null,
        }),
      };
    }
    if (rooms.orchestrator) rooms.orchestrator.map = this.mapArt();
    return { rooms, key: JSON.stringify(rooms) };
  }

  /** The castles on the map and what the large screens show; they move only while the orchestrator sits at its desk. */
  mapArt() {
    const view = this.snapshot?.selected?.hallView, a = this.actors.get("coordinator"), desk = slotOf("orchestrator", "keep-1");
    const seated = Boolean(a) && a.card === "orchestrator" && !a.street && a.state !== "walk" && a.col === desk.col && a.row === desk.row;
    const { asking, crashed } = this.hallRooms ?? {};
    const { graph, bars } = screens(view, { seated, reduced: this.reduceMotion, asking, crashed });
    return { castles: sideView(view, { asking, crashed }).castles, graph, bars };
  }

  /** The people in the house: sprites, names, what they say, and a click area on each. Drawn by their own view (HousePeople). */
  renderPeople() {
    const layer = div().id("house-people").absolute().left(0).top(0).size_full();
    const st = this.viewState();
    this.peopleSt = null;
    if (st.empty) { this.peopleSt = st; this.peopleCut = false; return layer; }
    this.peopleWait = waitAfter(this.peopleCut, this.peopleWait);
    this.peopleCut = true;
    this.peopleAt = Date.now();
    const hall = this.hallState(st), L = hall.layout, who = this.whoIsWhere(st, hall);
    const picked = this.focusedMember || (this.filter !== "all" ? this.filter : null); // nobody until the person picks somebody
    const names = who.filter((w) => w.n.name === picked || !(w.pose.sleep || (w.n.status === "done" && w.card === "hearth"))).map((w) => {
      const { n, a, pl, card } = w, visitor = Boolean(card) && (card !== pl.card || Boolean(n.visiting)), still = !a || a.state !== "walk";
      const word = doing(n, card, { ring: pl.ring });
      return {
        name: n.title ?? (n.isCoordinator || n.desk ? "Coordinator" : n.name), key: n.name, color: n.providerMeta.color, card, slot: pl.slot, visitor, settled: still, focused: n.name === picked,
        // Somebody on the way, or visiting, shows the name alone, unless they need somebody.
        status: NEED[word] || (w.settled && card && !n.visiting) ? word : "", dir: w.settled ? pl.dir : w.pose.dir, hx: w.hx, hy: w.hy + (w.seated ? 6 : 0),
      };
    });
    // A new bubble is drawn unseen first and fades in with the next step.
    const said = (w, talk) => `${w.n.name}|${talk.label}|${talk.text}`, seen = this.said;
    const says = who.map((w) => ({ w, talk: bubbleOf(w.a) })).filter((x) => x.talk).map((x) => ({ ...x, fresh: !this.reduceMotion && !seen.has(said(x.w, x.talk)) }));
    const summon = this.summon && L.cards.keep ? { fx: summonAt(this.hallClock - this.summon.at, { reduced: this.reduceMotion }), name: this.summon.name } : null;
    const clicks = who.map((w) => ({ name: w.n.name, r: spriteRect(w.hx, w.hy, w.seated), press: (cx) => this.pressPerson(w.n, cx) }));
    const drawn = layer.children(peopleEls(L, { who, guests: this.hearth.guests, tags: labelRects(L, names), says, summon, clicks, reduced: this.reduceMotion }));
    this.said = new Set(says.map((x) => said(x.w, x.talk)));
    this.peopleSt = says.some((x) => x.fresh) ? null : st; // only now are they on screen
    this.peopleCut = false;
    return drawn;
  }

  /** The first click picks an agent (and turns them to you), the second opens their chat. */
  pressPerson(n, cx) {
    const again = this.focusedMember === n.name && this.filter === n.name;
    this.setFilter(n.name);
    this.confirmKill = null;
    lookAtViewer(this.actors, n.name);
    if (again && (n.terminal || n.conversationId)) this.openMemberChat(n, cx);
    cx.notify();
    this.wakePanel?.();
  }

  /**
   * The guild house (approved board GuildHouse) under a bar (Plan, + Spawn, +N more): the still house first, then the
   * people, back to front, then their names and what they say.
   */
  renderStudioStage(st, p) {
    const hall = this.hallState(st);
    const L = hall.layout;
    const stageW = Math.round(L.width * L.scale);
    const { rooms, key } = this.houseFacts(st, hall, this.whoIsWhere(st, hall));
    this.nextKey = key;

    const view = this.snapshot?.selected?.hallView, sides = sideView(view, { asking: hall.asking, crashed: hall.crashed, groups: st.list.groups });
    const pause = this.pauseParts(st, view, sides);

    // "+ Spawn" is a button in the bar (every smith gets its own room, so there is no free desk to put it on).
    const openSpawn = (_e, cx) => { this.spawnOpen = true; cx.notify(); };

    const barPill = (id, label, onClick) => h_flex().id(id).h(28).px(11).flex_none().items_center().rounded(99).cursor_pointer()
      .border_1().border_color("#384152").text_size(12).font_medium().text_color("#cbd5e1")
      .hover((h) => h.border_color(p.accent).text_color("#ffffff"))
      .on_click(onClick).child(label);
    const bar = h_flex().id("hall-bar").w_full().h(40).flex_none().pl(14).pr(10).gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color("#8892a8")
        .child(st.now ?? ""))
      .when(hall.overflow.length > 0, (el) => el.child(div().id("hall-overflow").h(16).px(6).flex().items_center().rounded(5)
        .bg("#0d1018dd").border_1().border_color(p.border).text_size(9.5).text_color("#cbd5e1").child(`+${hall.overflow.length} more`)))
      .when(Boolean(pause.bar), (el) => el.child(pause.bar))
      .when(!st.readOnly && this.widthPt >= HEAD_WIDE, (el) => el.child(barPill("hall-spawn", "+ Spawn", openSpawn)))
      .child(div().flex_none().w(this.widthPt < HEAD_WIDE ? 104 : 150).child(this.renderPlanPopover(st, p)));

    const hallEl = div().id("studio-stage").relative().w(stageW).h(hall.hallH).flex_none().overflow_hidden().bg("#1c120b")
      .children(houseEls(L, { rooms, writing: this.writing, reduced: this.reduceMotion }))
      .children(mapScreens(L, rooms.orchestrator?.map))
      .child(this.people || this.renderPeople());
    return v_flex().id("studio-stage-wrap").w_full().flex_1().min_h(0).bg("#0a0c12")
      .child(bar)
      .children(sides.show ? [tabRow(sides, this.house, (id, cx) => { this.enterHouse(id); this.paint(cx); this.wakePanel?.(); }, this.widthPt)] : [])
      .children(pause.line ? [pause.line] : [])
      .child(h_flex().w_full().flex_1().min_h(0).items_center().justify_center()
        .child(div().id("hall-scroll").w(stageW).h_full().max_h(hall.hallH).overflow_y_scroll().child(hallEl)));
  }

  /**
   * Pause and Resume: the whole quest's button for the bar, and the line under the tabs with the words and, in a side
   * quest's house, that side quest's button. Only the person presses these (the command refuses an agent's terminal).
   */
  pauseParts(st, view, sides) {
    const id = st.swarmId, live = !st.readOnly && !st.ended, whole = pauseControl(view?.paused);
    const control = (key, button, name, args) => {
      if (!live || !button) return null;
      const label = `${button} ${name}`.trim(), busy = this.busyAction === label;
      return lineButton(key, busy ? (button === "Pause" ? "Pausing…" : "Resuming…") : label, busy, (cx) => this.pauseQuest(args, label, cx));
    };
    const bar = control("hall-pause", whole.button, sides.show ? "all" : "",
      whole.button === "Pause" ? ["pause", id] : ["resume", id, "--seen", view?.paused?.by]);
    const tab = this.house === "main" ? null : sides.tabs.find((t) => t.id === this.house);
    const words = tab ? [tab.reason, view?.paused && tab.pause.button === null && tab.pause.state !== "over" ? whole.words : tab.pause.words] : [view?.error, whole.words];
    const own = tab && control("side-pause", tab.pause.button, tab.label, [tab.pause.button === "Pause" ? "pause" : "resume", id, tab.id]);
    return { bar, line: pauseLine({ words, control: own, error: this.pauseError?.swarmId === id ? this.pauseError.text : null }) };
  }

  pauseQuest(args, label, cx) {
    this.pauseError = null;
    this.runSwarmArgs(args, label, cx, null, (msg) => {
      this.pauseError = { swarmId: args[1], text: String(msg) };
      this.lastError = null; // said in full under the button, not a second time in the alert
    });
  }

  /**
   * Stop everyone and remove the quest; its records are copied first. When that copy fails nobody is stopped, the words
   * are kept for a card, and only then can the person close without the copy (`extra.withoutRecord`).
   * Every button that closes comes here, and none closes over words of theirs that are not sent: `where` it was pressed ("report",
   * the line at the top, or "card") then asks, and its "without it" comes back with `anyway` and the same `extra`.
   */
  closeQuest(swarmId, extra, cx, { where = "card", anyway = false } = {}) {
    if (this.busyAction) return;
    const st = { ...this.viewState(), swarmId }, unsent = !anyway && this.unsentIn(st);
    this.unsent = unsent ? { of: (where === "report" ? this.waitNow(st) : this.closeNow(st))?.of, extra } : null;
    if (unsent) return cx.notify();
    this.runSwarmCall("swarm_kill", { swarm_id: swarmId, name: "all", ...extra }, "Wrap up", cx, (data) => {
      this.forgetNotClosed(swarmId);
      const said = data?.notSaved ? `Not saved: ${data.notSaved}` : data?.record?.dir ? `Records saved in ${data.record.dir}${data.record.note ? ` (${data.record.note})` : ""}` : null;
      notify({ title: "Quest wrapped up", level: "success", ...(said ? { body: said } : {}) });
    }, (msg, parsed) => {
      // A card that is up stays, with the newest reason; Close without saving only while the copy is what failed.
      const up = this.notClosed?.swarmId === swarmId || shared(NOT_CLOSED)?.swarmId === swarmId, noRecord = parsed?.noRecord === true;
      this.forgetNotClosed(swarmId);
      if (noRecord || up || this.viewState().waits?.kind === "report") this.notClosed = { swarmId, text: String(msg), noRecord };
    });
  }

  /** A close of this quest that was refused, from this panel or the pill: { text, noRecord }, or undefined. */
  closeFailed(swarmId) {
    return [this.notClosed, shared(NOT_CLOSED)].find((x) => x?.swarmId === swarmId && typeof x.text === "string");
  }

  forgetNotClosed(swarmId) {
    if (this.notClosed?.swarmId === swarmId) this.notClosed = null;
    if (shared(NOT_CLOSED)?.swarmId === swarmId) setShared(NOT_CLOSED, null);
  }

  /**
   * The card about closing this quest as it is now: over a close that was refused (`failed`), when everyone is done (`lines`, what
   * each left), or in place of either when they pressed its button over words that are not sent (`unsent`, see unsentIn). Null: none.
   * `of`: which quest and which of the two, with its words; `face`: that, and what is asked now.
   */
  closeNow(st) {
    if (st.waits?.kind === "report") return null; // the line at the top says it, and has the button
    const failed = this.closeFailed(st.swarmId), all = wrapUpLines(this.snapshot?.selected, st.workers);
    const lines = all && !wrapUpHidden((shared(WRAP_HIDDEN) ?? {})[st.swarmId], all) ? all : null;
    if (!failed && !lines) return null;
    const of = [st.swarmId, ...(failed ? ["failed", failed.noRecord !== false, failed.text] : ["done", lines.every((l) => l.ok)])].join("|");
    const unsent = this.unsent?.of === of && this.unsentIn(st);
    return { failed, lines, of, unsent, face: `${of}|${unsent || ""}` };
  }

  /**
   * The buttons of these cards, all of them: one takes the place of another after a press, so each rests when its card comes or
   * changes, and a press counts only when the card is still what was drawn.
   */
  closeChoice(p, face) {
    const resting = Boolean(this.busyAction) || rests(this.onScreen.close, face, Date.now());
    this.nextFaces.close = face;
    return (id, label, active, press) => this.pill(id, label, active, p, (cx) => {
      if (!this.busyAction && !rests(this.onScreen.close, this.closeNow(this.viewState())?.face ?? null, Date.now())) press(cx);
    }, active ? { color: "#34d399" } : {}).opacity(resting ? 0.45 : 1);
  }

  /** The question about words that are not sent goes with the words, and with the line or the card they pressed; "Close all agents?" with its line. */
  forgetAsked(st) {
    if (this.sure && (st.empty || this.waitNow(st)?.state !== "sure")) this.sure = null;
    if (this.unsent && (st.empty || !this.unsentIn(st) || !this.unsent.of || ![this.waitNow(st)?.of, this.closeNow(st)?.of].includes(this.unsent.of))) this.unsent = null;
  }

  /** The failed copy, from this panel or from the quest pill. "Close without saving" is never the first button. */
  renderNotClosed(st, p, failed, choice) {
    return div().id("not-closed").w_full().flex_none().px(10).pt(6).child(
      v_flex().w_full().px(10).py(8).gap(6).rounded(12).bg(p.card).border_1().border_color(hexAlpha("#f87171", 0.5)).shadow_sm()
        .child(h_flex().gap(7).items_center()
          .child(div().flex_1().text_size(12.5).font_semibold().text_color(p.fg).child("Not closed"))
          .child(h_flex().id("not-closed-hide").size(21).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
            .border_1().border_color(hexAlpha(p.border, 0.85)).bg(p.surface).text_color(p.muted)
            .hover((h) => h.bg(p.raised).text_color(p.fg)).accessibility_label("Hide").tooltip("Hide")
            .on_click((_e, cx) => { this.forgetNotClosed(st.swarmId); cx.notify(); }).child(svg("mods/swarm/assets/icons/close.svg").size(12).flex_none())))
        .child(div().id("not-closed-words").role("alert").accessibility_label(failed.text).text_size(11.5).text_color(p.fg).child(failed.text))
        .child(h_flex().gap(6).justify_end()
          .child(choice("close-again", "Try again", true, (cx) => this.closeQuest(st.swarmId, {}, cx)))
          .when(failed.noRecord !== false, (row) => row.child(choice("close-without-saving", "Close without saving", false, (cx) => this.closeQuest(st.swarmId, { withoutRecord: true }, cx))))));
  }

  /** In place of the card whose button would close the quest over words of theirs that are not sent: `kind`, see unsentIn. */
  renderCloseUnsent(st, p, kind, choice) {
    return div().id("close-unsent").w_full().flex_none().px(10).pt(6).child(
      v_flex().w_full().px(10).py(8).gap(6).rounded(12).bg(p.card).border_1().border_color(hexAlpha("#f87171", 0.5)).shadow_sm()
        .child(div().text_size(12.5).font_semibold().text_color(p.fg).child("Your message is not sent yet"))
        .child(div().role("alert").text_size(11.5).text_color(p.fg).child("Send it first, or the quest ends without it."))
        .child(h_flex().gap(6).justify_end()
          .child(choice("close-anyway", "Close without it", false, (cx) => this.closeQuest(st.swarmId, this.unsent?.extra, cx, { anyway: true })))
          .child(kind === "held" ? choice("close-back", "Put back", true, (cx) => this.putBack(st.swarmId, cx)) : choice("close-send", "Send it", true, (cx) => this.sendBoardPost(cx)))));
  }

  /** The Plan tab's document picker (design: QuestPlanDocs.dc.html): file icon, open doc, chevron, and "plan.md · N designs approved". */
  renderDocPicker(st, p, model, waits, asks) {
    const cur = model.current;
    const bar = (ch) => div().min_w(0).truncate().text_size(11.5).text_color(p.muted).child(ch);
    const file = (c) => div().flex_none().text_size(12).text_color(c).child("\u25a4");
    const trigger = h_flex().id("doc-picker").h(28).pl(9).pr(10).gap(7).items_center().rounded(9).cursor_pointer()
      .bg(this.docMenuOpen ? hexAlpha(p.accent, 0.1) : p.surface).border_1().border_color(this.docMenuOpen ? hexAlpha(p.accent, 0.55) : p.border)
      .text_size(12.5).font_medium().text_color(p.fg).hover((h) => h.bg(p.raised))
      .child(file(p.muted)).child(div().max_w(180).truncate().child({ plan: "Plan", report: "Report", who: "Who does what" }[cur.kind] ?? cur.name))
      .child(div().text_size(10).text_color(p.dim).child(this.docMenuOpen ? "\u25b4" : "\u25be"));
    const pickDoc = (slug) => (cx) => { this.designSel = slug; this.docMenuOpen = false; cx.notify(); };
    const item = (id, active, icon, title, sub, right, onClick) =>
      h_flex().id(id).w_full().px(8).py(6).gap(10).items_center().rounded(8).cursor_pointer()
        .bg(active ? hexAlpha(p.accent, 0.12) : p.surface).hover((h) => h.bg(p.raised))
        .on_click((_e, cx) => onClick(cx))
        .child(icon)
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).text_color(p.fg).truncate().child(title))
          .child(div().text_size(11).text_color(p.muted).truncate().child(sub)))
        .child(right);
    const box = (child) => div().w(44).h(30).flex_none().rounded(5).overflow_hidden().flex().items_center().justify_center()
      .bg(p.bg).border_1().border_color(p.border).child(child);
    const sec = (text) => div().px(8).pt(8).pb(4).text_size(10.5).font_semibold().text_color(p.dim).child(text);
    const menu = v_flex().id("doc-menu").w(330).p(6).gap(1).rounded(12).bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .when(waits !== null, (el) => el.child(sec("Waits for you"))
        .child(item("doc-waits", cur.waits === true, box(file(p.muted)), waits.kind === "report" ? "Report" : waits.design.title, waits.kind === "report" ? "What was built and checked" : "A design to approve",
          div().text_size(12).text_color(p.accent).child(cur.waits ? "\u2713" : ""), pickDoc(null)))
        .child(div().h(1).mx(4).my(4).bg(p.border)))
      .child(sec("Plan"))
      .child(item("doc-plan", cur.kind === "plan", box(file(p.muted)), "Plan", `${model.planName}${model.planUpdated ? ` \u00b7 updated ${model.planUpdated}` : ""}`,
        div().text_size(12).text_color(p.accent).child(cur.kind === "plan" ? "\u2713" : ""), pickDoc(waits ? "#plan" : null)))
      .when(Boolean(this.whoRows()), (el) => el.child(item("doc-who", cur.kind === "who", box(file(p.muted)), "Who does what", "Which agent does each step",
        div().text_size(12).text_color(p.accent).child(cur.kind === "who" ? "\u2713" : ""), pickDoc("#who"))))
      .when(model.designs.length > 0, (el) => el
        .child(div().h(1).mx(4).my(4).bg(p.border))
        .child(sec(model.designs.some((d) => d.late) ? "Designs" : "Approved designs"))
        .children(model.designs.map((d) => item(`doc-${d.slug}`, cur.kind === "design" && cur.design.slug === d.slug,
          box(d.thumb ? image(d.thumb).w(44).h(30) : div().text_size(10).text_color(p.dim).child("\u25a2")),
          d.title, `Atelier \u00b7 ${d.board.replace(/\.dc\.html$/, "")}`,
          div().text_size(10.5).text_color(d.late ? p.muted : "#34d399").child(d.day), pickDoc(d.slug)))));
    const picker = Popover.new("doc-menu-popover").anchor("top_left").open(this.docMenuOpen)
      .on_open_change((open, cx) => { this.docMenuOpen = open; cx.notify(); })
      .trigger(trigger).content(menu);
    return h_flex().w_full().flex_none().h(44).px(14).gap(8).items_center()
      .child(div().flex_none().child(picker))
      .child(h_flex().flex_1().min_w(0).justify_end().child(bar(this.widthPt < HEAD_WIDE && (asks.length || cur.kind === "who") ? "" : model.summary)))
      .children(asks.length ? [this.renderAskAbout(st, p, asks)] : [])
      .children(cur.kind === "who" ? [quietButton({ div }, "open-diagram", base.Button.new("open-diagram").tab_index(0).accessibility_label("Show the diagram").h(28).px(6).flex().items_center().rounded(8)
        .border_1().border_color(NONE).focus((s) => s.border_color(p.accent)).text_size(12).font_medium().text_color(p.muted).opacity(this.drawing ? 0.45 : 1)
        .hover((h) => h.bg(p.raised).text_color(p.fg)).child(this.drawing ? "Drawing…" : "Diagram"), (cx) => this.openDiagram(st, cx)).flex_none()] : []);
  }

  /** "Ask about": the parts of the plan as a list, for who cannot or will not mark words. */
  renderAskAbout(st, p, asks) {
    const trigger = h_flex().id("ask-about").h(28).px(6).gap(5).items_center().rounded(8).cursor_pointer().text_size(12).font_medium().text_color(p.muted)
      .hover((h) => h.bg(p.raised).text_color(p.fg)).child("Ask about").child(div().text_size(10).child(this.askOpen ? "\u25b4" : "\u25be"));
    const { text, parts } = this.docParts["plan-md"];
    const menu = v_flex().id("ask-menu").w(230).max_h(300).overflow_y_scroll().p(4).rounded(10).bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .children(asks.map((s, i) => div().id(`ask-about-${i}`).w_full().h(30).px(10).flex().items_center().rounded(6).cursor_pointer().text_size(12).text_color(p.fg).hover((h) => h.bg(p.raised))
        .on_click((_e, cx) => { this.askOpen = false; this.addQuote(st, quoteOf(text, parts, s), cx); })
        .child(div().min_w(0).truncate().child(s.head))));
    return div().flex_none().child(Popover.new("ask-popover").anchor("top_right").open(this.askOpen)
      .on_open_change((open, cx) => { this.askOpen = open; this.markMenu = null; cx.notify(); }).trigger(trigger).content(menu));
  }

  /** The two choices for the marked words, near where the marking ended and inside the tab. */
  renderMarkMenu(st, p) {
    const m = this.markMenu, { text, parts } = this.docParts["plan-md"] ?? {};
    if (!m || !parts || !this.canAsk(st)) return [];
    const room = this.stagePt || stageHeight(this.chatBoxes), x = Math.max(8, Math.min(this.widthPt - MARK_PT, m.x - 20)), y = m.y + 52 < room ? m.y + 14 : m.y - 52;
    const choice = (id, label, off, press) => div().id(id).h(28).px(10).flex().items_center().rounded(6).text_size(12).font_medium().text_color(p.fg).opacity(off ? 0.45 : 1)
      .when(!off, (el) => el.cursor_pointer().hover((h) => h.bg(p.raised)))
      .on_click((_e, cx) => {
        if (off) return;
        this.markMenu = null;
        press(quoteOf(text, parts, m), cx);
        cx.notify();
      }).child(label);
    return [h_flex().id("mark-menu").absolute().left(x).top(Math.max(4, y)).gap(2).p(4).rounded(10).bg(p.surface).border_1().border_color(p.edge).shadow_lg()
      .on_mouse_down("left", (_e, cx) => { this.menuDown = true; cx.stop_propagation?.(); })
      .child(choice("mark-explain", EXPLAIN, Boolean(this.busyAction), (q, cx) => this.sendBoardPost(cx, q)))
      .child(choice("mark-add", "Add to message", false, (q, cx) => this.addQuote(st, q, cx)))];
  }

  /**
   * The plan or the report in small text: a view for each part, since the kit draws a view in one size. `st`: words in it can be
   * asked about, on a Herdr that tells what is marked.
   */
  renderDoc(id, text, p, st = null) {
    const lit = st ? this.quotesNow(st).flatMap((q) => (q.at ? [q.at] : [])) : [];
    return v_flex().id(id).w_full().pt(2).pb(20).text_size(DOC_PT).line_height(1.55).text_color(hexAlpha(p.fg, 0.86))
      .children(this.partsIn(id, text).filter((part) => part.text.trim()).map((part, i) => {
        let view = TextView.markdown(`${id}-${part.at}`, part.text).selectable();
        if (st && typeof view.on_selection_change === "function") view = view.on_selection_change((s, cx) => this.marked(part.at, s, cx));
        const end = part.at + part.text.length;
        if (typeof view.highlight_range === "function") for (const q of lit) if (q.from < end && q.to > part.at) view = view.highlight_range(Math.max(q.from, part.at) - part.at, Math.min(q.to, end) - part.at, hexAlpha(QUOTED, 0.24));
        if (!part.level) return div().w_full().pb(8).child(view);
        return div().w_full().text_size(HEAD_PT[part.level] ?? DOC_PT).font_semibold().text_color(p.fg).pt(i ? (part.level < 3 ? 14 : 12) - 8 : 0).pb(part.level < 3 ? 4 : 2).child(view);
      }));
  }

  /** Who builds and who checks each step, from the engine: the same facts and words as the drawing. */
  renderWho(p) {
    const { rows = [], error } = this.whoRows();
    const say = (words) => div().px(14).text_size(12).text_color(p.soft).child(words);
    if (error) return div().id("who-table").child(say(`The plan could not be read now: ${error}`).role("alert").text_color(p.bad));
    if (!rows.length) return div().id("who-table").child(say("The plan doesn't say who does what yet."));
    const cell = (c) => v_flex().w_full().min_w(0).id(`who-${c.names.join("-")}`).accessibility_label(`${c.names.map((n) => `@${n}`).join(", ")}: ${providerMeta(c.maker).label}, ${c.model}${c.effort ? `, ${c.effort}` : ""}`)
      .child(h_flex().w_full().gap(4).items_start()
        .child(image(`mods/swarm/assets/icons/${providerMeta(c.maker).id}.svg`).size(14).mt(1).flex_none())
        .child(div().flex_1().min_w(0).font_medium().text_color(p.fg).child(c.model)))
      .children(c.effort ? [div().pl(18).text_size(11.5).text_color(p.soft).child(c.effort)] : []);
    const side = (cells) => v_flex().w(75).flex_none().gap(6).children(cells.length ? cells.map(cell) : [div().text_color(p.soft).child("\u2013")]);
    const line = (id) => h_flex().id(id).w_full().gap(8).items_start();
    // A switch that waits is a whole sentence: it stands under its row, with the column it is about.
    const waits = (r) => [["Builds it", r.builds], ["Checks it", r.checks]].flatMap(([column, cells]) => cells.flatMap((c) => c.waits.map((w) => h_flex().w_full().pl(18).pt(3).gap(8).items_start().text_size(11.5)
      .child(div().flex_none().text_color(p.muted).child(column)).child(div().flex_1().min_w(0).text_color("#ffc9a3").child(w)))));
    return v_flex().id("who-table").w_full().px(14).pt(2).pb(18).text_size(12).line_height("17px")
      .child(div().pb(8).text_color(p.soft).child("Which agent does each step, its model, and how hard it thinks."))
      .child(line("who-head").pt(4).pb(6).border_b(1).border_color(p.edge).text_size(11.5).text_color(p.soft).child(div().flex_1().min_w(0).child("Step")).children(["Builds it", "Checks it"].map((t) => div().w(75).flex_none().child(t))))
      .children(rows.map((r, i) => (r.group
        ? div().id(`who-group-${i}`).pt(12).pb(2).text_size(11.5).font_medium().text_color(p.soft).child(r.group)
        : v_flex().id(`who-row-${i}`).w_full().py(7).border_b(1).border_color(p.border).child(line(`who-line-${i}`)
          .child(h_flex().flex_1().min_w(0).items_start().children(r.id === null ? [] : [div().w(18).flex_none().text_color(p.muted).child(r.id)]).child(div().flex_1().min_w(0).text_color(p.fg).child(r.name)))
          .child(side(r.builds)).child(side(r.checks))).children(waits(r)))));
  }

  /** A design in the stage, approved or asked about: its frozen snapshot (or a plain placeholder), the day, board and version, Open in Atelier. */
  renderDesignDoc(st, p, cur) {
    const d = cur.design, sign = cur.waits ? p.blocked : d.late ? p.muted : "#34d399";
    const preview = cur.preview
      ? image(cur.preview).w_full()
      : div().id("design-placeholder").w_full().h(160).flex().items_center().justify_center().text_size(12).text_color(p.muted).child("No snapshot saved for this design");
    return v_flex().id("design-doc").w_full().gap(10)
      .child(div().mx(14).rounded(10).overflow_hidden().bg(p.bg).border_1().border_color(p.border).child(preview))
      .child(h_flex().px(14).gap_x(8).gap_y(6).flex_wrap().items_center()
        .child(div().h(20).flex_none().px(7).flex().items_center().rounded_full().bg(hexAlpha(sign, 0.12)).text_size(10.5).font_semibold().text_color(sign).child(cur.badge))
        .children(cur.waits ? [] : [div().flex_none().text_size(11.5).text_color(p.dim).child(`version ${String(d.sha ?? "").slice(0, 7) || "unknown"}`)])
        // A canvas can hold many boards: which one this is stands beside the button at every width, on a line of its own when it is narrow.
        .child(h_flex().id("design-open").flex_1().flex_basis(230).min_w(0).gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(p.fg).child(d.board.replace(/\.dc\.html$/, "")))
          .child(this.pill("open-atelier", "Open in Atelier", false, p, (cx) => this.openCanvas(d.canvas, cx), { small: true }).flex_none())));
  }

  /** Studio, Plan or Tabs at the height of the line. It gives way before the chat when the panel is low, and has all the space without it. */
  renderStage(st, p) {
    const alone = this.chatFolded(st.swarmId), zoom = settings()?.zoom || 1;
    return v_flex().id("stage").w_full().overflow_hidden().min_h(96).flex_basis(stageHeight(this.chatBoxes)).flex_grow(alone ? 1 : 0).flex_shrink(1000)
      .on_size_change((size) => { this.stagePt = size.height / zoom; })
      .child(this.viewMode === "plan" ? this.renderPlanStage(st, p) : this.viewMode === "tabs" ? renderTabs(st.swarmId, p, st.allNodes).flex_1().min_h(0) : this.renderStudioStage(st, p));
  }

  /**
   * The line above the chat: 13 points to take hold of, over the edge between the two. The kit's own resizable parts would
   * break on a panel that is stopped halfway, so the drag is followed here, in the whole window and only while it lasts.
   */
  renderLine(st, p) {
    if (isHidden(this.chatBoxes, st.swarmId) || stageHidden(this.chatBoxes, st.swarmId)) return [];
    const color = this.drag || this.lineHot ? p.accent : null, y = (e) => e.position.y / (settings()?.zoom || 1);
    const drop = (cx) => {
      const { moved } = this.drag ?? {};
      if (moved) this.moveLine(stageHeight(this.chatBoxes), true, cx);
      this.drag = null;
      cx.notify();
    };
    const step = { up: -20, down: 20 };
    return [div().absolute().left(0).top(-6).w_full().h(13)
      .child(base.Button.new("stage-line").tab_index(0).role("splitter").accessibility_label("Line above the chat. Press Up or Down to move it").size_full()
        .border_1().border_color(NONE).focus((s) => s.border_color(p.accent))
        .on_key_down((e, cx) => { if (step[e.key]) { cx.stop_propagation?.(); this.moveLine((this.stagePt || stageHeight(this.chatBoxes)) + step[e.key], true, cx); } }))
      .child(div().id("stage-line-press").absolute().inset_0().cursor_row_resize()
        .on_hover((hot, cx) => { this.lineHot = hot; cx.notify(); })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation?.();
          this.drag = { y: y(e), h: this.stagePt || stageHeight(this.chatBoxes), chat: this.feedScroll.viewport_size().height, moved: false };
          cx.notify();
        })
        .when(Boolean(this.drag), (el) => el
          .on_window_mouse_move((e, cx) => {
            if (!this.drag) return;
            if (e.pressed_button !== "left") return drop(cx); // it was let go of outside the window
            const by = y(e) - this.drag.y;
            if (!this.drag.moved && Math.abs(by) < 3) return;
            this.drag.moved = true;
            this.moveLine(this.drag.h + by, false, cx);
          })
          .on_window_mouse_up("left", (_e, cx) => { if (this.drag) drop(cx); }))
        .child(div().absolute().left(0).right(0).top(6).h(1).bg(color ?? p.edge))
        .child(h_flex().absolute().left(0).right(0).top(4).justify_center().child(div().w(36).h(5).rounded(3).bg(color ?? "#7b7d82"))))];
  }

  renderPlanStage(st, p) {
    if (this.markedIn !== st.swarmId) { this.markedIn = st.swarmId; this.unmark(); } // marked in another quest's plan
    const brief = this.planText == null ? planBriefMarkdown(st.goal, st.tasks) : "";
    const note = this.planPath && this.planText == null ? `*Could not read ${this.planPath}${brief ? "; showing the quest brief" : ""}.*\n\n` : "";
    const text = this.planLoading() ? null : this.planText ?? ((note + brief) || null);
    const body = this.planLoading() ? div().id("plan-loading").text_size(12).text_color(p.muted).child("Loading the plan…") : text !== null
      ? this.renderDoc("plan-md", text, p, this.canAsk(st) ? st : null)
      : div().id("plan-empty").text_size(12).text_color(p.muted).child("No plan yet.");
    const planName = this.planPath ? this.planPath.split("/").pop() : "plan.md";
    const model = pickerModel({ planName, designs: this.designs, dir: `data/herdr-swarm/${st.swarmId}`, selected: this.designSel });
    const open = this.openDoc(st), waits = st.waits && st.waits.kind !== "plan" ? st.waits : null;
    if (waits && open === waits.kind) {
      const d = waits.design, home = `${appHome()}/`; // a picture is found from the app's folder
      model.current = d ? { kind: "design", waits: true, name: d.title, design: d, preview: d.picture ? (d.picture.startsWith(home) ? d.picture.slice(home.length) : d.picture) : null, badge: "Waits for you" } : { kind: "report", waits: true };
    }
    if (open === "who") model.current = { kind: "who" };
    const plan = model.current.kind === "plan";
    if (!plan) this.markMenu = null;
    const asks = plan && text !== null && this.canAsk(st) ? sectionsOf(text, this.partsIn("plan-md", text)) : [];
    const content = model.current.kind === "design" ? this.renderDesignDoc(st, p, model.current) : model.current.kind === "who" ? this.renderWho(p) : div().px(16)
      .child(model.current.kind !== "report" ? body : waits.report != null ? this.renderDoc("report-md", waits.report, p) : div().id("report-far").text_size(12).text_color(p.muted).child("The report is further up in the chat."));
    return v_flex().id("plan-stage-wrap").w_full().flex_1().min_h(0).bg("#0c0e14")
      .on_window_mouse_up("left", (e, cx) => { // before the kit says what was marked: it knows places in the window only
        const zoom = settings()?.zoom || 1, at = e.local_position;
        if (at) this.stageAt = { x: (e.position.x - at.x) / zoom, y: (e.position.y - at.y) / zoom };
        // After the click that this release may be: a choice has counted by then, and beside both the menu goes with its marking.
        if (this.menuDown) cx.timer.after(0, (cx) => { this.menuDown = false; if (!this.marks.size) this.markMenu = null; cx.notify(); });
      })
      .on_key_down((e, cx) => { if (e.key === "escape" && this.markMenu) { this.markMenu = null; cx.notify(); } })
      .child(this.renderDocPicker(st, p, model, waits, asks))
      .child(div().id("plan-scroll").w_full().flex_1().min_h(0).overflow_y_scroll().py(4)
        .on_scroll_wheel((_e, cx) => { if (this.planNote || this.markMenu) { this.planNote = false; this.markMenu = null; cx.notify(); } }).child(content))
      .children(this.renderMarkMenu(st, p));
  }

  /** The button for an action of the step list (bar, pause or side quest). */
  stepAction(st, action) {
    if (action.kind === "resume") {
      const label = `Resume ${action.name ?? ""}`.trim(), off = this.busyAction === label;
      return { label: off ? "Resuming…" : action.many ? label : "Resume", says: label, off, press: (cx) => this.pauseQuest(["resume", st.swarmId, ...(action.quest ? [action.quest] : []), "--seen", action.by], label, cx) };
    }
    const press = (cx) => {
      this.stepsOpen = false;
      // A question of the quest is answered at its post, which the feed keeps for as long as it waits.
      if (action.kind === "question") {
        this.setFilter("all");
        this.expandedPosts.add(action.seq);
        if (isHidden(this.chatBoxes, st.swarmId)) this.toggleChat(st, cx);
        const { posts } = this.viewState(), at = feedRows(posts).findIndex((p) => p.seq === action.seq);
        this.feedKey = `${st.swarmId}|${this.filter}|${posts.at(-1)?.seq ?? 0}`; // the follow must not jump past it to the end
        if (at >= 0) { try { this.feedScroll.scroll_to_item(at); } catch {} }
      } else this.openMemberChat(action, cx);
      this.paint(cx);
    };
    return { label: "Answer", says: action.kind === "chat" ? `Answer ${action.name} in its chat` : "Answer the question in the feed", off: false, press };
  }

  renderPlanPopover(st, p) {
    const { list } = st, marks = list.groups.flatMap((g) => g.rows).map((r) => r.mark);
    const allDone = list.total > 0 && list.done === list.total;
    // A one-line board in the hall bar: click opens the step list as a popover anchored to it.
    const trigger = h_flex().id("back-wall-board").w_full().h(16).px(6).gap(5).items_center().rounded(5).cursor_pointer()
      .bg("#12151fee").border_1().border_color(this.stepsOpen ? p.accent : "#384152")
      .hover((h) => h.border_color(p.accent))
      .child(div().flex_none().text_size(9.5).font_semibold().text_color("#cbd5e1").child("PLAN \u25be"))
      .child(h_flex().flex_1().h(4).gap(marks.length > 20 ? 0 : 1)
        .children((marks.length ? marks : ["todo"]).map((mark, i) => div().id(`seg-${i}`).flex_1().h_full().rounded(marks.length > 20 ? 0 : 2).bg(stepColor(mark)))))
      .when(Boolean(list.total), (el) => el.child(div().flex_none().text_size(9.5).font_semibold().text_color(allDone ? "#34d399" : "#cbd5e1").child(`${list.done}/${list.total}`)));
    return Popover.new("plan-popover").anchor("top_right").open(this.stepsOpen)
      .on_open_change((open, cx) => { this.stepsOpen = open; cx.notify(); })
      .trigger(trigger).content(this.stepsOpen ? this.renderStepList(st, p) : div());
  }

  /** The open step list. Made only while it is open: a long one costs time in every draw. */
  renderStepList(st, p) {
    const t = theme();
    return div().id("steps-drawer").w(Math.min(340, Math.round(this.widthPt) - 16)).rounded(8).overflow_hidden().bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(drawSteps({ div, h_flex, v_flex, svg, Button: base.Button, Scrollbar: base.Scrollbar }, {
        t: { background: p.bg, popover: p.surface, raised: p.raised, border: p.border, foreground: p.fg, muted: p.muted, dim: p.dim, accent: p.accent, solid: p.solid, solid_foreground: p.solidFg, done: t.done ?? "#34d399", blocked: t.blocked ?? "#f87171" },
        icons: "mods/swarm", list: st.list, title: null, now: Date.now(), maxH: Math.max(160, Math.min(680, windowHeight() - 240)),
        folds: (this.stepFolds[st.swarmId] ??= {}), redraw: (cx) => cx.notify(),
        actionOf: (action) => this.stepAction(st, action), error: this.pauseError?.swarmId === st.swarmId ? this.pauseError.text : null,
      }));
  }

  renderSpawnDrawer(st, p) {
    if (!this.spawnOpen || st.readOnly) return null;
    const provChoices = ["auto", ...st.availableProviders];
    const wsChoices = ["worktree", "split", "reviewer"];
    return v_flex().id("spawn-drawer").w_full().p(10).gap(8).bg(p.surface).border_b(1).border_color(p.border)
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(12).font_semibold().text_color(p.fg).child("Spawn Worker Bay"))
        .child(this.pill("spawn-cancel", "Close", false, p, (cx) => { this.spawnOpen = false; cx.notify(); }, { small: true })))
      .child(Input.new(this.spawnNameInput).h(28).px(8).rounded(6).border_1().border_color(p.border).bg(p.bg).text_size(12))
      .child(Input.new(this.spawnBriefInput).h(28).px(8).rounded(6).border_1().border_color(p.border).bg(p.bg).text_size(12))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().text_size(10.5).text_color(p.muted).child("Provider:"))
        .children(provChoices.map((pr) =>
          this.pill(`sp-prov-${pr}`, pr === "auto" ? "Auto" : providerMeta(pr).label, this.spawnProvider === pr, p, (cx) => { this.spawnProvider = pr; cx.notify(); }, {
            color: pr === "auto" ? p.accent : providerMeta(pr).color,
            small: true,
          }))))
      .child(h_flex().gap(6).items_center().justify_between()
        .child(h_flex().gap(4).items_center()
          .child(div().text_size(10.5).text_color(p.muted).child("Mode:"))
          .children(wsChoices.map((ws) =>
            this.pill(`sp-ws-${ws}`, ws, this.spawnWorkspace === ws, p, (cx) => { this.spawnWorkspace = ws; cx.notify(); }, { small: true }))))
        .child(this.pill("sp-submit", this.busyAction ? "Spawning…" : "Spawn Worker", true, p, (cx) => this.submitSpawn(cx), { color: "#34d399" })));
  }

  // Two rows with two looks: round chips only FILTER the feed; square buttons ACT on the focused agent.
  renderFilterBar(st, p) {
    const narrow = this.widthPt < 368, away = stageHidden(this.chatBoxes, st.swarmId), { done, total } = st.list;
    const chip = (id, label, active, color, onClick) => {
      const c = color || p.accent;
      return h_flex().id(id).h(22).px(9).items_center().rounded_full().cursor_pointer()
        .border_1().border_color(active ? hexAlpha(c, 0.6) : p.bg)
        .bg(active ? hexAlpha(c, 0.16) : p.bg)
        .text_size(11).font_medium().text_color(active ? c : p.muted)
        .hover((h) => h.bg(active ? hexAlpha(c, 0.22) : p.raised).text_color(p.fg))
        .on_click((_e, cx) => onClick(cx)).child(label);
    };
    const btn = (id, label, color, onClick, solid = false) =>
      h_flex().id(id).h(24).px(10).items_center().rounded(5).cursor_pointer()
        .border_1().border_color(hexAlpha(color, solid ? 0.7 : 0.4))
        .bg(solid ? hexAlpha(color, 0.2) : p.surface)
        .text_size(11).font_medium().text_color(color)
        .hover((h) => h.bg(hexAlpha(color, 0.28)))
        .on_click((_e, cx) => onClick(cx)).child(label);

    const iconOf = (n) => image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(14).flex_none();
    const sel = st.allNodes.find((n) => n.name === this.filter) || null;
    const close = (cx) => { this.agentMenuOpen = false; cx.notify(); };
    const pick = (name) => (cx) => {
      this.setFilter(name);
      this.confirmKill = null;
      close(cx);
    };
    const option = (id, active, icon, label, sub, onClick) =>
      h_flex().id(id).w_full().h(28).px(8).gap(8).items_center().rounded(5).cursor_pointer()
        .bg(active ? hexAlpha(p.accent, 0.14) : p.surface).text_size(12).text_color(active ? p.fg : p.muted)
        .hover((h) => h.bg(p.raised).text_color(p.fg))
        .on_click((_e, cx) => onClick(cx))
        .child(icon)
        .child(div().flex_1().min_w(0).truncate().child(label))
        .child(div().text_size(10.5).text_color(p.dim).child(sub));
    const everyoneIcon = () => svg("mods/swarm/swarm.svg").size(14).flex_none().text_color(p.muted);
    const trigger = h_flex().id("agent-menu-trigger").h_full().px(10).gap(7).items_center().cursor_pointer()
      .bg(p.surface).text_size(12).font_medium().text_color(sel ? sel.providerMeta.color : p.fg)
      .hover((h) => h.bg(p.raised))
      .child(sel ? iconOf(sel) : everyoneIcon())
      .child(sel ? sel.displayName : narrow ? "Everyone" : `Everyone (${st.posts.length})`)
      .child(div().text_size(10).text_color(p.dim).child("▾"));
    const menu = v_flex().id("agent-menu").w(260).p(4).gap(1).rounded(8).bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .child(option("flt-all", this.filter === "all", everyoneIcon(), "Everyone", `${st.posts.length} posts`, pick("all")))
      .children(st.allNodes.map((n) =>
        option(`flt-${n.name}`, this.filter === n.name, iconOf(n), this.agentLabel(n), n.status, pick(n.name))));
    const picker = Popover.new("agent-menu-popover").anchor("top_left").open(this.agentMenuOpen)
      .on_open_change((open, cx) => { this.agentMenuOpen = open; cx.notify(); })
      .trigger(trigger).content(menu);
    // The step list hangs from the house's own bar; where that isn't shown, from this button.
    const flip = (cx) => { this.stepsOpen = !this.stepsOpen; cx.notify(); }, inHouse = this.viewMode === "studio" && !away;
    const stepsChip = chip("toggle-steps", !total ? "Plan" : narrow ? `${done}/${total}` : `Plan ${done}/${total} steps`, this.stepsOpen, "#34d399", inHouse ? flip : () => {})
      .role("button").accessibility_label(total ? `Plan, ${done} of ${total} steps done` : "Plan");
    const planChip = inHouse ? stepsChip : Popover.new("steps-popover").anchor("top_right").open(this.stepsOpen)
      .on_open_change((open, cx) => { this.stepsOpen = open; cx.notify(); }).trigger(stepsChip).content(this.stepsOpen ? this.renderStepList(st, p) : div());
    const foldText = `${away ? "Show" : "Hide"} ${this.viewMode}`;
    const foldChip = isHidden(this.chatBoxes, st.swarmId) ? null : quietButton({ div }, "stage-fold", base.Button.new("stage-fold").tab_index(0).accessibility_label(foldText).flex().h(28).px(8).items_center().rounded(8)
      .border_1().border_color(NONE).focus((s) => s.border_color(p.accent)).text_size(11.5).font_medium().text_color(p.muted).hover((s) => s.text_color(p.fg)).child(foldText), (cx) => this.showStage(away, cx)).flex_none();
    const talkTint = st.allNodes.find((n) => n.name === this.chip)?.providerMeta.color || p.accent;
    const talkChip = h_flex().id("talking-with").h(24).pl(9).pr(6).gap(5).items_center().rounded(12).cursor_pointer()
      .bg(hexAlpha(talkTint, 0.14)).border_1().border_color(hexAlpha(talkTint, 0.4)).text_size(11).font_medium().text_color(talkTint)
      .hover((h) => h.bg(hexAlpha(talkTint, 0.24)))
      .on_click((_e, cx) => this.clearChip(cx))
      .child(`Talking with @${this.chip}`).child(div().text_size(12).text_color(p.dim).child("×"));
    const vdiv = () => div().w(1).h_full().flex_none().bg(p.border);
    // One control: pick who (Everyone or an agent), and the same pill carries that agent's status, model and actions.
    const barOf = (segments) => v_flex().w_full().flex_none().bg(p.bg).border_b(1).border_color(p.border)
      .child(h_flex().id("swarm-filter-bar").w_full().flex_none().px(10).py(8).gap(6).items_center().flex_wrap()
        .child(h_flex().id("swarm-actions-pill").h(28).rounded(8).border_1().border_color(p.border).bg(p.surface).items_center().overflow_hidden().children(segments))
        .child(div().flex_1())
        .when(Boolean(this.liveChip(st)) && this.chip !== "all", (el) => el.child(talkChip))
        .child(planChip).children(foldChip ? [foldChip] : []));

    const f = this.filter !== "all" ? st.focused : null;
    if (!f) return barOf([picker]);
    const isConfirming = this.confirmKill === f.name;
    // One split pill: who it is, then an Actions menu (open chat, hand over to any agent, stop).
    const closeMenu = (cx) => { this.actionsMenuOpen = false; this.confirmKill = null; cx.notify(); };
    const mrow = (id, icon, label, right, color, onClick, active = false) =>
      h_flex().id(id).w_full().h(30).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .bg(active ? p.raised : p.surface).text_size(12.5).text_color(color)
        .hover((h) => h.bg(p.raised))
        .on_click((_e, cx) => onClick(cx))
        .child(icon || div().w(14).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(label))
        .child(div().text_size(11).text_color(p.dim).child(right));
    const msep = () => div().h(1).w_full().my(3).bg(p.border);
    const mlabel = (t) => div().px(8).pt(4).pb(2).text_size(10.5).text_color(p.dim).child(t);
    const providerRows = f.canSwitch ? [...new Set([f.provider, ...st.availableProviders])].map((id) => {
      const pm = providerMeta(id);
      const here = id === f.provider;
      return mrow(`hand-${id}`, image(`mods/swarm/assets/icons/${pm.id}.svg`).size(14).flex_none(), pm.label, here ? "✓" : "", here ? p.dim : p.fg,
        (cx) => { if (!here) { this.switchWorker(st.swarmId, f.name, id, cx); } closeMenu(cx); }, here);
    }) : [];
    const refused = isConfirming && this.stopAsk?.swarmId === st.swarmId && this.stopAsk.name === f.name ? this.stopAsk.msg : null;
    const mtext = (t, color) => div().w_full().px(8).py(2).text_size(11.5).text_color(color).child(t);
    const keep = (id, label) => mrow(id, null, label, "", p.muted, (cx) => { this.confirmKill = null; cx.notify(); });
    const stopRows = !f.canKill ? [] : refused
      ? [mtext(refused, p.fg),
         mtext("If you stop it, all its uncommitted changes and every commit that is not merged are lost.", p.fg),
         keep("act-kill-keep", "Keep the agent"),
         mrow("act-kill-lose", null, "Stop it and lose that work", "", "#f87171", (cx) => {
           if (this.busyAction) return;
           this.stopAsk = null;
           this.killWorker(st.swarmId, f.name, cx, refused);
         })]
      : isConfirming
      ? [mlabel(`Stop ${f.displayName}?`),
         mrow("act-kill-confirm", null, this.busyAction === `Kill @${f.name}` ? "Stopping…" : "Yes, stop it", "", "#f87171", (cx) => this.killWorker(st.swarmId, f.name, cx)),
         keep("act-kill-cancel", "Cancel")]
      : [mrow("act-kill", null, "Stop agent", "", "#f87171", (cx) => { this.stopAsk = null; this.confirmKill = f.name; cx.notify(); })];
    const actionsMenu = v_flex().id("actions-menu").w(250).p(4).gap(1).rounded(8).bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .children(f.canFocusChat ? [mrow("act-chat", null, "Open chat", "", p.fg, (cx) => { this.openMemberChat(f, cx); closeMenu(cx); })] : [])
      .children(f.status === "done" && !f.isCoordinator ? [
        mrow("act-newtask", null, "Give it a new task", "", p.fg, (cx) => { this.pickChip(f.name, cx); closeMenu(cx); }),
        ...(f.landing && f.landing.ahead > 0 && !f.landing.merged && !f.landing.dirty
          ? [mrow("act-merge", null, `Merge its work (${f.landing.ahead} commit${f.landing.ahead === 1 ? "" : "s"})`, "", "#34d399",
              (cx) => { this.runSwarmArgs(["merge-worker", st.swarmId, f.name], `Merge @${f.name}`, cx, () => notify({ title: `Merged ${f.landing.branch || f.name}`, level: "success" })); closeMenu(cx); })]
          : []),
      ] : [])
      .children(providerRows.length ? [msep(), mlabel("Hand over to"), ...providerRows] : [])
      .children(stopRows.length ? [msep(), ...stopRows] : []);
    const actionsTrigger = h_flex().id("actions-trigger").h_full().px(10).gap(6).items_center().cursor_pointer()
      .bg(p.surface).text_size(11.5).font_medium().text_color(p.fg)
      .hover((h) => h.bg(p.raised))
      .child("Actions").child(div().text_size(9).text_color(p.dim).child("▾"));
    const actions = Popover.new("actions-popover").anchor("top_left").open(this.actionsMenuOpen)
      .on_open_change((open, cx) => { this.actionsMenuOpen = open; if (!open) this.confirmKill = null; cx.notify(); })
      .trigger(actionsTrigger).content(actionsMenu);
    const statusSeg = h_flex().h_full().px(10).gap(6).items_center().bg(p.bg)
      .child(div().w(6).h(6).rounded_full().flex_none().bg(f.statusColor))
      .child(div().text_size(11).text_color(p.muted).child(f.status));
    const modelSeg = h_flex().h_full().px(10).gap(6).items_center().bg(p.surface).text_size(11.5).text_color(p.muted)
      .child(div().child(f.model && f.model !== "default" ? f.model : `${f.providerMeta.label} · default`))
      .when(Boolean(f.effort), (el) => el.child(div().px(6).py(1).rounded(4).bg(p.raised).text_size(10.5).text_color(p.fg).child(f.effort)));
    return barOf([picker, vdiv(), statusSeg, vdiv(), modelSeg, vdiv(), actions]);
  }

  /** Who waits for the person's answer, a permission first, then a question for its own chat, then who is out of quota. */
  asksNow(st) {
    const of = (n) => {
      if (n.status === "rate_limited" && !n.isCoordinator) return { n, order: 2, face: `quota|${n.name}|${n.provider}` };
      if (n.status !== "blocked") return null;
      const d = n.dialog, kinds = (k) => (d?.choices ?? []).filter((c) => c.kind === k), denies = kinds("deny");
      const [allow] = kinds("allow"), [always] = kinds("allow_always"), can = Boolean(d && d.method === "permission" && n.chatId && (allow || always));
      return { n, d, can, allow, always, deny: denies[0], stop: denies.length > 1 ? denies.at(-1) : null, order: can ? 0 : 1, face: `ask|${n.name}|${d?.id ?? ""}|${d?.title ?? ""}|${d?.detail ?? ""}` };
    };
    return st.allNodes.map(of).filter(Boolean).sort((a, b) => a.order - b.order);
  }

  /** One question at a time, right above the message box; it stays when the chat is hidden. Its buttons rest when it comes or changes. */
  renderAsk(st, p) {
    const asks = this.asksNow(st), a = asks[0];
    if (!a) return [];
    const { n, d } = a, id = n.name, face = `${st.swarmId}|${a.face}`, sent = this.answered === face;
    this.nextFaces.ask = face;
    const resting = sent || Boolean(this.busyAction) || rests(this.onScreen.ask, face, Date.now());
    // A press answers this card, once: not while it rests, and not when another one has come since it was drawn.
    const when = (act) => (cx) => {
      if (this.busyAction || this.answered === face || rests(this.onScreen.ask, `${st.swarmId}|${this.asksNow(this.viewState())[0]?.face}`, Date.now()) || this.onScreen.ask.face !== face) return;
      act(cx);
    };
    const send = (choice) => when((cx) => {
      this.answered = face;
      this.runSwarmArgs(["answer-dialog", n.chatId, d.id, choice.id], `Answer @${id}`, cx, null, () => { this.answered = null; });
    });
    const pill = (key, label, press, more = {}) => this.goPill(p, { id: `${key}-${id}`, label, ...more }, resting, press);
    const session = this.approvalScope === "session" && Boolean(a.always);
    const scope = (key, label, on) => quietButton({ div }, `${key}-${id}`, base.Button.new(`${key}-${id}`).tab_index(0).accessibility_label(label).selected(on)
      .flex().h(26).px(7).items_center().rounded(6).border_1().border_color(NONE).focus((s) => s.border_color(p.accent)).text_size(11.5).bg(on ? hexAlpha(p.fg, 0.16) : NONE).text_color(on ? p.fg : p.muted).child(label),
    (cx) => { this.approvalScope = label.toLowerCase(); cx.notify(); }).flex_none();
    const small = (key, label, color, press, dim) => quietButton({ div }, `${key}-${id}`, base.Button.new(`${key}-${id}`).tab_index(0).accessibility_label(label).flex().h(28).px(6).items_center().rounded(6)
      .border_1().border_color(NONE).focus((s) => s.border_color(p.accent)).text_size(11.5).font_medium().text_color(color).opacity(dim ? 0.45 : 1).when(!dim, (e) => e.hover((s) => s.opacity(0.8))).child(label), press).flex_none();
    const title = a.order === 2 ? `${n.displayName} is out of quota` : d?.title || "Waiting for you", back = a.order === 2 ? wakesAt(n.rateLimit) : null;
    const beside = a.order === 2 ? (back ? `Back at ${back}` : n.limitMessage || "") : n.displayName;
    const words = (text) => div().text_size(11.5).text_color(p.soft).child(text), row = () => h_flex().w_full().flex_wrap().gap(6).items_center();
    const options = a.order === 2 ? [...new Set(["claude", "agy", "codex", ...st.availableProviders])].filter((x) => x !== n.provider && st.availableProviders.includes(x)) : [];
    return [div().id(`${a.order === 2 ? "quota" : "needs"}-${id}`).w_full().flex_none().px(10).pt(8).child(
      v_flex().w_full().px(11).py(9).gap(7).rounded(12).bg(p.surface).border_1().border_color(p.edge)
        .child(h_flex().w_full().gap(7).items_center()
          .child(div().flex_shrink_0().max_w_full().text_size(12.5).font_semibold().text_color(p.fg).child(title))
          .child(words(beside).flex_1().min_w(0).truncate())
          .when(a.can === true, (el) => el.child(small("needs-open", "Open chat", p.muted, (cx) => this.openMemberChat(n, cx))))
          .when(asks.length > 1, (el) => el.child(words(`1 of ${asks.length}`).flex_none())))
        .when(Boolean(d?.detail), (el) => el.child(div().w_full().px(8).py(4).rounded(6).bg(hexAlpha("#000000", 0.25)).font_family(settings()?.font_family ?? "Geist Mono").text_size(11.5).text_color(p.fg).truncate().child(d.detail)))
        .child(a.order === 2
          ? row().child(words("Continue with")).children(options.map((x) => pill(`quota`, providerMeta(x).label, when((cx) => this.switchWorker(st.swarmId, id, x, cx)), { id: `quota-${id}-${x}` })))
            .when(options.length === 0, (el) => el.child(words("No other agent is installed.")))
          : a.can
            ? row().when(Boolean(a.allow && a.always), (el) => el.child(h_flex().flex_none().p(2).gap(2).rounded(8).bg(p.bg).child(scope("scope-once", "Once", !session)).child(scope("scope-session", "Session", session))))
              .child(h_flex().flex_1().justify_end().gap(4).items_center()
                .when(Boolean(a.stop), (el) => el.child(small("ans-stop", "Deny and stop", p.bad, send(a.stop), resting)))
                .when(Boolean(a.deny), (el) => el.child(pill("ans-deny", "Deny", send(a.deny), { plain: true })))
                .child(pill("ans-allow", "Allow", send(session ? a.always : a.allow || a.always))))
            : row().child(words("The answer goes in the agent's own chat.").flex_1().min_w(160)).child(pill("needs-open", "Answer in chat", when((cx) => this.openMemberChat(n, cx))))))];
  }

  renderNeedsYou(st, p) {
    const cards = this.renderAsk(st, p);
    // Everyone is done: list what is left and stop them all in one click (the swarm refuses if work is unmerged).
    // The person can hide it for this quest (shared state, so a reload keeps it) until a member joins or work turns unmerged.
    const card = this.closeNow(st);
    if (!card) return cards;
    const { failed, lines, unsent } = card, choice = this.closeChoice(p, card.face);
    if (unsent) cards.push(this.renderCloseUnsent(st, p, unsent, choice));
    else if (failed) cards.push(this.renderNotClosed(st, p, failed, choice));
    else {
      const clean = lines.every((x) => x.ok);
      const hide = () => setShared(WRAP_HIDDEN, { ...(shared(WRAP_HIDDEN) ?? {}), [st.swarmId]: wrapUpSeen(lines) });
      cards.push(div().id("wrap-up").w_full().flex_none().px(10).pt(6).child(
        v_flex().w_full().px(10).py(8).gap(6).rounded(12).bg(p.card).border_1().border_color(hexAlpha("#34d399", 0.4)).shadow_sm()
          .child(h_flex().gap(7).items_center()
            .child(div().text_size(12.5).font_semibold().text_color(p.fg).child("Everyone is done"))
            .child(div().flex_1().text_size(11.5).text_color(p.dim).child(clean ? "All work is merged" : "Some work is not merged yet"))
            .child(h_flex().id("wrapup-hide").size(21).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
              .border_1().border_color(hexAlpha(p.border, 0.85)).bg(p.surface).text_color(p.muted)
              .hover((h) => h.bg(p.raised).text_color(p.fg)).accessibility_label("Hide").tooltip("Hide")
              .on_click(() => hide()).child(svg("mods/swarm/assets/icons/close.svg").size(12).flex_none())))
          .children(lines.map((n) => h_flex().gap(7).items_center()
            .child(image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(13).flex_none())
            .child(div().text_size(11.5).text_color(p.fg).child(n.displayName))
            .child(div().flex_1())
            .child(div().text_size(11.5).text_color(n.ok ? "#34d399" : "#fbbf24").child(n.state))))
          .child(h_flex().gap(6).justify_end()
            .child(choice("wrapup-stop", clean ? "Stop everyone and clean up" : "Stop everyone", true, (cx) => this.closeQuest(st.swarmId, {}, cx))))));
    }
    return cards;
  }

  renderFocusedBar(st, p) {
    const f = st.focused;
    if (!f) return null;
    const isConfirming = this.confirmKill === f.name;
    const where = [f.terminal, f.branch].filter(Boolean).join(" · ");
    const text = `${f.displayName} · ${f.model ? `${f.providerMeta.label} · ${f.model}` : f.providerMeta.label}${where ? ` · ${where}` : ""}`;
    return h_flex().id("focused-worker-bar").w_full().h(30).px(12).gap(6).items_center()
      .bg("#131620").border_b(1).border_color(p.border)
      .child(div().w(6).h(6).rounded_full().flex_none().bg(f.statusColor))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(p.muted).child(text))
      .when(Boolean(f.proof), (el) => el.child(div().flex_none().text_size(10).text_color(p.dim)
        .child([f.proof.pr && f.proof.pr.replace(/^https?:\/\/github\.com\//, ""), f.proof.sha].filter(Boolean).join(" · "))))
      .when(f.canFocusChat, (el) =>
        el.child(this.pill("act-chat", "Open Chat", false, p, (cx) => this.openMemberChat(f, cx), { small: true })))
      .when(f.canSwitch, (el) =>
        el.child(this.pill("act-switch", `Switch → ${providerMeta(f.fallbackProvider).label}`, true, p, (cx) => this.switchWorker(st.swarmId, f.name, f.fallbackProvider, cx), {
          color: providerMeta(f.fallbackProvider).color,
          small: true,
        })))
      .when(f.canKill && !isConfirming, (el) =>
        el.child(this.pill("act-kill", "Kill", false, p, (cx) => { this.confirmKill = f.name; cx.notify(); }, { color: "#f87171", small: true })))
      .when(f.canKill && isConfirming, (el) =>
        el.child(h_flex().gap(4)
          .child(this.pill("act-kill-confirm", "Confirm Kill", true, p, (cx) => this.killWorker(st.swarmId, f.name, cx), { color: "#f87171", small: true }))
          .child(this.pill("act-kill-cancel", "Cancel", false, p, (cx) => { this.confirmKill = null; cx.notify(); }, { small: true }))));
  }

  renderBoardFeed(st, p) {
    const newest = st.posts[st.posts.length - 1];
    const rows = feedRows(st.posts);
    const CLIP = 320;
    const items = rows.length
      ? rows.map((post, i) => {
          const prev = rows[i - 1];
          const next = rows[i + 1];
          const first = !prev || prev.from !== post.from;       // a run of posts from one sender is one group
          const lastOfRun = !next || next.from !== post.from;
          const sender = st.allNodes.find((n) => n.name === post.from);
          const sColor = sender?.providerMeta?.color || p.fg;
          const hi = post === newest && Boolean(post.diff || post.tag === "done");
          const long = post.summary.length > CLIP;
          const open = this.expandedPosts.has(post.seq);
          const body = long && !open ? `${post.summary.slice(0, CLIP).trimEnd()}…` : post.summary;
          const mine = post.from === "user";
          const avatar = lastOfRun
            ? div().w(28).h(28).flex_none().rounded_full().flex().items_center().justify_center()
                .bg(hexAlpha(sColor, 0.16)).border_1().border_color(hexAlpha(sColor, 0.35))
                .child(sender
                  ? image(`mods/swarm/assets/icons/${sender.providerMeta.id}.svg`).size(15).flex_none()
                  : div().text_size(11.5).font_semibold().text_color(sColor).child(post.from.slice(0, 1).toUpperCase()))
            : div().w(28).h(1).flex_none();
          const showHead = first || post.to.length > 0;
          const bubble = v_flex().max_w(560).min_w(0).px(12).py(8).gap(3).rounded(16)
            .when(mine, (el) => el.rounded_br(first && lastOfRun ? 16 : 5))
            .when(!mine, (el) => el.rounded_bl(lastOfRun ? 5 : 16))
            .bg(mine ? hexAlpha(p.accent, 0.2) : hexAlpha(sColor, hi ? 0.13 : 0.07))
            .border_1().border_color(mine ? hexAlpha(p.accent, 0.4) : hexAlpha(sColor, 0.22))
            .when(showHead, (el) => el.child(h_flex().gap(6).items_center().flex_wrap()
              .when(first, (e2) => e2.child(div().text_size(12).font_semibold().text_color(sColor).child(`@${post.from}`)))
              .when(post.to.length > 0, (e2) => e2
                .child(div().text_size(11).text_color(p.dim).child(first ? "to" : "→"))
                .children(post.to.slice(0, 3).map((t, ti) => {
                  const tn = st.allNodes.find((n) => n.name === t);
                  const tc = tn?.providerMeta?.color || "#8fb4ff";
                  return div().id(`post-${post.seq}-to-${ti}`).px(6).py(1).rounded(5).cursor_pointer()
                    .bg(hexAlpha(tc, 0.16)).text_size(11).text_color(tc)
                    .on_click((_e, cx) => { this.setFilter(t); this.paint(cx); })
                    .child(`@${t}`);
                })))))
            .child(div().text_size(13).text_color(hexAlpha(p.fg, 0.92)).child(body))
            .child(h_flex().gap(8).items_center()
              .when(long, (el) => el.child(div().id(`post-more-${post.seq}`).cursor_pointer().text_size(11.5).font_medium().text_color(sColor)
                .hover((h) => h.opacity(0.8))
                .on_click((_e, cx) => {
                  if (open) this.expandedPosts.delete(post.seq); else this.expandedPosts.add(post.seq);
                  cx.notify();
                })
                .child(open ? "Show less" : "Show more")))
              .child(div().flex_1())
              .child(div().text_size(10.5).text_color(p.dim).child(post.age)));
          return h_flex().id(`post-${post.seq}`).w_full().px(12).pt(first ? 10 : 2).pb(2).gap(8).items_end()
            .when(mine, (el) => el.justify_end().child(bubble))
            .when(!mine, (el) => el.child(avatar).child(bubble));
        })
      : [div().w_full().py(24).flex().justify_center().text_size(12).text_color(p.muted).child("No board posts yet. Mention @worker below or spawn a bay.")];

    // Hide chat: the list fades out (200 ms ease-out, opacity only; the kit has no transform), then takes no space and the
    // Hall grows into it. The list stays mounted so its scroll position is kept.
    const hidden = isHidden(this.chatBoxes, st.swarmId);
    const folded = this.chatFolded(st.swarmId), scroll = this.feedScroll, at = scroll.offset?.().y, atEnd = at + scroll.viewport_size?.().height >= scroll.content_size?.().height - 1; // the last layout's
    return v_flex().id("swarm-board-feed").min_h(0).w_full()
      .when(folded, (el) => el.flex_none().h(0))
      .when(!folded, (el) => el.flex_grow(1).flex_shrink(1).flex_basis(120))
      .opacity(hidden ? 0 : 1)
      .when(!this.reduceMotion, (el) => el.transition("opacity", { duration: 200, easing: "ease-out" }))
      .overflow_y_scrollbar().track_scroll(this.feedScroll)
      // The line, a question or the studio takes room from the chat, or the panel gets narrower and the words wrap: who reads
      // the newest post keeps seeing it.
      .on_size_change((size) => {
        const now = size.height / (settings()?.zoom || 1), was = this.feedPt, y = this.feedScroll.offset().y, wide = this.feedWide;
        this.feedPt = now;
        this.feedWide = size.width;
        if (rows.length && !folded && ((now < was && y + was >= this.feedScroll.content_size().height - 1) || (size.width < wide && atEnd && y === at))) this.feedScroll.scroll_to_item(rows.length - 1);
      })
      .children(items);
  }

  renderComposer(st, p) {
    if (!st.canPost) return null;
    const nodeOf = (name) => st.allNodes.find((n) => n.name === name) || null;
    const iconFor = (name) => {
      const n = nodeOf(name);
      return n
        ? image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(14).flex_none()
        : svg("mods/swarm/swarm.svg").size(14).flex_none().text_color(p.muted);
    };
    const chip = this.liveChip(st), quotes = this.quotesNow(st);
    const target = wakeTarget(chip);
    const tint = nodeOf(chip)?.providerMeta.color || p.accent;
    // Typing @ opens the agent list (name, provider, @all); a pick becomes the chip.
    const options = this.mentionQ != null && !quotes.length ? mentionOptions(this.mentionQ, st.allNodes) : [];
    const mentionList = options.length
      ? v_flex().id("mention-list").w_full().p(4).gap(1).rounded(10).bg(p.surface).border_1().border_color(p.border).shadow_lg()
          .child(div().px(8).pt(4).pb(2).text_size(10.5).text_color(p.dim).child("Mention to send and filter"))
          .children(options.map((o) => h_flex().id(`mention-${o.name}`).w_full().h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
            .text_size(12).text_color(p.muted).hover((h) => h.bg(p.raised).text_color(p.fg))
            .on_click((_e, cx) => this.pickChip(o.name, cx))
            .child(iconFor(o.name))
            .child(div().flex_1().min_w(0).truncate().child(o.label))
            .child(div().text_size(10.5).text_color(p.dim).child(o.sub))))
      : null;
    const chipEl = chip && !quotes.length // about a part of the plan it goes to the coordinator, whoever was chosen
      ? h_flex().id("comp-chip").h(22).pl(8).pr(5).gap(5).items_center().rounded(11).cursor_pointer()
          .bg(hexAlpha(tint, 0.14)).border_1().border_color(hexAlpha(tint, 0.4)).text_size(11.5).font_medium().text_color(tint)
          .hover((h) => h.bg(hexAlpha(tint, 0.24)))
          .on_click((_e, cx) => this.clearChip(cx))
          .child(`@${chip}`).child(div().text_size(12).text_color(p.dim).child("×"))
      : null;
    const hidden = isHidden(this.chatBoxes, st.swarmId);
    const unread = unreadCount(this.chatBoxes, st.swarmId, this.snapshot?.selected?.posts);
    // Hide chat: a plain button in the bottom row, left of the hint and Send. Hidden, it reads Show chat with a red count.
    const hideBtn = h_flex().id("chat-fold").h(26).px(9).gap(6).items_center().rounded(8).cursor_pointer().flex_none()
      .bg(hexAlpha(p.fg, 0.06)).text_size(11.5).font_medium().text_color(p.muted)
      .hover((h) => h.bg(p.raised).text_color(p.fg))
      .on_click((_e, cx) => this.toggleChat(st, cx))
      .child(hidden ? "Show chat" : "Hide chat")
      .when(hidden && unread > 0, (el) => el.child(div().h(16).px(6).flex().items_center().rounded_full().bg("#ef4444")
        .text_size(10).font_semibold().text_color("#ffffff").child(`${unread} new`)));
    const newest = hidden ? st.posts[st.posts.length - 1] : null;
    const preview = previewOf(newest);
    const newestNode = newest ? nodeOf(newest.from) : null;
    const hasText = (this.composerInput.value().trim().length > 0 || quotes.length > 0) && !this.busyAction;
    const notSent = this.notSent.get(st.swarmId), version = st.waits?.version ?? this.snapshot?.selected?.planNow?.version?.n;
    // These rows stand between the cards and the message box: when one comes or goes the cards move, so their buttons rest again.
    const rows = [options.length, Boolean(chipEl), quotes.length, Boolean(notSent), Boolean(preview)].join("|");
    if (rows !== this.boxRows) { this.boxRows = rows; delete this.onScreen.close; delete this.onScreen.ask; }
    // What the message is about: the part, and its words as they were read.
    const quoteEl = (q, i) => h_flex().id(`quote-${i}`).w_full().flex_none().pl(10).pr(4).py(5).gap(8).items_center().rounded(10).bg(hexAlpha(QUOTED, 0.12)).text_size(11.5).line_height("16px")
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().font_semibold().text_color(p.fg).child(q.head))
        .child(div().truncate().text_color(q.at ? p.soft : "#ffc9a3").child(q.at ? q.text.replace(/\s+/g, " ").trim() : version ? `Changed in version ${version}` : "Changed in the plan")))
      .child(quietButton({ div }, `quote-off-${i}`, base.Button.new(`quote-off-${i}`).tab_index(0).accessibility_label(`Take away the part from ${q.head}`).w(28).h(28).flex().items_center().justify_center().rounded(7)
        .border_1().border_color(NONE).focus((s) => s.border_color(p.accent)).text_color(p.muted).hover((h) => h.bg(p.raised).text_color(p.fg)).child(svg("mods/swarm/assets/icons/close.svg").size(13)),
      (cx) => { this.quotes.set(st.swarmId, this.quotesOf(st).filter((_q, n) => n !== i)); this.composerInput.focus(); cx.notify(); }).flex_none());
    // Same anatomy as the chat's composer: rounded 20 card, input on top, one 34px footer row,
    // a 32px rounded-10 send button that turns solid once there is text.
    const sendBtn = h_flex().id("comp-send").flex_none().w(32).h(32).rounded(10).items_center().justify_center()
      .bg(hasText ? p.solid : hexAlpha(p.fg, 0.08)).text_color(hasText ? p.solidFg : p.dim)
      .when(hasText, (el) => el.cursor_pointer().hover((h) => h.opacity(0.88)))
      .on_click((_e, cx) => this.sendBoardPost(cx))
      .child(this.busyAction ? div().text_size(13).child("…") : svg("mods/swarm/assets/icons/arrow-up.svg").size(15).flex_none());
    return div().id("swarm-composer").w_full().flex_none().px(10).pt(8).pb(10).bg(p.bg)
      .child(v_flex().w_full().gap(6)
        .children(mentionList ? [mentionList] : [])
        .children(preview ? [h_flex().id("chat-preview").w_full().h(22).px(10).gap(6).items_center().text_size(11.5)
          .children(newestNode ? [image(`mods/swarm/assets/icons/${newestNode.providerMeta.id}.svg`).size(13).flex_none()] : [])
          .child(div().flex_none().font_semibold().text_color(newestNode?.providerMeta.color || p.muted).child(preview.head))
          .child(div().flex_1().min_w(0).truncate().text_color(p.dim).child(preview.text))
          .child(div().flex_none().text_size(10.5).text_color(p.dim).child(preview.age))] : [])
        .child(v_flex().w_full().rounded(20).px(10).pt(12).pb(10).gap(6).border_1().border_color(hexAlpha(p.border, 0.9)).bg(p.card).shadow_sm()
          .children(chipEl ? [h_flex().w_full().gap(6).items_center().child(chipEl)] : [])
          .children(quotes.length ? [v_flex().id("quotes").w_full().max_h(94).overflow_y_scroll().gap(6).children(quotes.map(quoteEl))] : [])
          .children(notSent ? [h_flex().id("not-sent").w_full().px(4).gap(8).items_center().text_size(12)
            .child(div().flex_none().font_semibold().text_color(p.bad).child("Not sent"))
            .child(div().flex_1().min_w(0).truncate().text_color(p.muted).child(notSent.text || EXPLAIN))
            .child(this.goPill(p, { id: "not-sent-back", label: "Put back", plain: true }, false, (cx) => this.putBack(st.swarmId, cx)))] : [])
          .child(Input.new(this.composerInput).w_full().h(30).px(4).text_size(13.5))
          .child(h_flex().w_full().h(34).gap(8).items_center()
            .child(hideBtn)
            .child(div().id("comp-wakes").flex_1().min_w(0).truncate().text_size(11).text_color(p.dim)
              .child(quotes.length ? "Goes to @coordinator" : target === "all" ? "Wakes everyone" : `Wakes @${target}`))
            .child(sendBtn))));
  }

  renderEmpty(st, p) {
    const avail = st.availableProviders.length ? st.availableProviders.map((id) => providerMeta(id).label).join(", ") : "Detecting providers…";
    return v_flex().id("swarm-empty").flex_1().min_h(0).w_full().p(16).gap(12).items_center().justify_center()
      .child(div().w(44).h(44).rounded(12).bg(hexAlpha(p.accent, 0.14)).border_1().border_color(hexAlpha(p.accent, 0.3))
        .flex().items_center().justify_center()
        .child(svg("mods/swarm/swarm.svg").size(22).text_color(p.accent)))
      .child(div().text_size(14).font_semibold().text_color(p.fg).child("No active quest in this workspace"))
      .child(div().max_w(320).text_size(12).text_color(p.muted).child(`Start a cross-provider quest with /quest in any chat, or create one right here. Installed: ${avail}.`))
      .when(!this.newSwarmOpen, (el) =>
        el.child(this.pill("empty-new-swarm", "+ New Quest Here", true, p, (cx) => { this.newSwarmOpen = true; cx.notify(); }, { color: "#34d399" })))
      .when(this.newSwarmOpen, (el) =>
        el.child(v_flex().w_full().max_w(360).p(12).gap(8).rounded(10).bg(p.surface).border_1().border_color(p.border)
          .child(Input.new(this.newTitleInput).h(30).px(8).rounded(6).border_1().border_color(p.border).bg(p.bg).text_size(12))
          .child(Input.new(this.newGoalInput).h(30).px(8).rounded(6).border_1().border_color(p.border).bg(p.bg).text_size(12))
          .child(h_flex().gap(6).justify_end()
            .child(this.pill("new-cancel", "Cancel", false, p, (cx) => { this.newSwarmOpen = false; cx.notify(); }, { small: true }))
            .child(this.pill("new-create", "Create Quest", true, p, (cx) => this.submitNewSwarm(cx), { color: "#34d399", small: true })))));
  }

  render(cx) {
    this.syncContext(cx);
    // A press in the bar under the chat: at once, not at the next tick. Not here, a draw changes nothing.
    const want = shared("swarm.focus");
    if (want?.swarmId && want.at !== this._lastFocusAt && !checking()) this.noteTask ??= cx.timer.after(0, (cx) => { this.noteTask = null; this.tick(cx); });
    this.drawWait = waitAfter(this.stillKey === null, this.drawWait);
    this.stillKey = null;
    this.nextKey = "";
    this.nextFaces = {};
    this.drawAt = Date.now();
    const t = theme();
    const p = this.palette(t);
    const st = this.viewState();
    this.forgetAsked(st);
    const alert = this.renderAlert(st, p);
    const waiting = !st.empty ? this.renderWaiting(st, p) : null;
    const spawnDrawer = !st.empty ? this.renderSpawnDrawer(st, p) : null;
    const composer = !st.empty ? this.renderComposer(st, p) : null;

    const putBack = this.snapshot?.selected?.plan?.putBack?.text;
    const panel = v_flex().id("swarm-studio").size_full().min_h(0).bg(p.bg).text_color(p.fg)
      .on_size_change((size, cx) => {
        // Herdr reports window pixels; everything here is drawn in points, which the zoom scales.
        const zoom = settings()?.zoom || 1, sz = { width: size.width / zoom, height: size.height / zoom };
        if (Math.abs(sz.width - this.widthPt) > 2 || Math.abs(sz.height - (this.heightPt || 0)) > 2) {
          this.widthPt = sz.width;
          this.heightPt = sz.height;
          this.paint(cx);
        }
      })
      .child(this.renderHeader(st, p))
      .children(alert ? [alert] : [])
      .children(waiting ? [waiting] : [])
      .when(!st.empty && Boolean(putBack), (el) => el.child(div().id("plan-put-back").w_full().flex_none().px(10).py(4).role("status").accessibility_label(putBack || "")
        .text_size(11).font_semibold().text_color(p.fg).child(putBack)))
      .when(st.empty, (el) => el.child(this.renderEmpty(st, p)))
      .when(!st.empty, (el) => el
        .children(stageHidden(this.chatBoxes, st.swarmId) ? [] : [this.renderStage(st, p)])
        .children(spawnDrawer ? [spawnDrawer] : [])
        .child(div().relative().w_full().flex_none().child(this.renderFilterBar(st, p)).children(this.renderLine(st, p)))
        .child(this.renderBoardFeed(st, p))
        .children(this.renderNeedsYou(st, p))
        .children(composer ? [composer] : []));
    this.stillKey = this.nextKey; // only now is it on screen
    const shownAt = Date.now();
    this.onScreen = Object.fromEntries(Object.entries(this.nextFaces).map(([place, face]) => [place, restOn(this.onScreen[place], face, shownAt)]));
    this.restDrawn = Math.max(0, ...Object.values(this.onScreen).map((x) => (x && shownAt - x.at < REST_MS ? x.at + REST_MS : 0)));
    return panel;
  }
}
