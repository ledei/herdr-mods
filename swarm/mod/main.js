// Swarm Studio: native GPUI Lo-fi pixel office and live multi-agent board for herdr-swarm.
// Pure render(cx): all background refreshes run on timers or click handlers, never inside render.
import { View, div, image, svg } from "gpui-kit";
import { devlog } from "./devlog.js";
import { renderTabs, tabCount } from "./tabs-view.js";
import { pickerModel, withExistingSnapshots } from "./designs-view.js";
import { h_flex, v_flex, InputState, Input, ScrollHandle, Popover, TextView } from "gpui-base";
import {
  agents, appHome, checking, closeOverlay, exec, focused, home, nextCommand,
  notify, openOverlay, readTextFile, run, setShared, shared, spaces, terminals, theme, watchFolder, window, writeTextFile,
} from "herdr";
import {
  STAGE_W, STAGE_H, assignBays, planBriefMarkdown, planFileOf, buildStudioViewState, nextQuestMap, providerMeta, questSummary, wrapUpHidden, wrapUpLines, wrapUpSeen,
} from "./view-state.js";
import { newHallMemo, memoToJson, mergeMemo, assignRooms, fitStage, roomOf, roomData, cardTitle, ownerOf, tileXY, summonAt, wakesAt, SUMMON_SEC, TILE, HEAD_PT, BAR_PT } from "./hall.js";
import { stepActors, poseOf, spritePath, sleepPath, spriteRect, startErrand, sayAtDesk, errandBlocked, lookAtViewer, isSeated, CHAR_ZY_OFFSET } from "./motion.js";
import {
  hideChat, showChat, isHidden, unreadCount, scrollMark, restoreIndex, previewOf, mentionQuery, mentionOptions, withoutMention,
  wakeTarget, chipFilter, postText, bubbleOf, letterTargets,
} from "./chat-state.js";

const log = devlog("swarm");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload
const POLL_MS = 1800;
const WRAP_HIDDEN = "swarm.wrapUpHidden"; // swarm id -> what a Hide of the "Everyone is done" card saw
// Board changes arrive through a folder watch; the poll only refreshes when nothing has for this long.
const STALE_MS = 5000;
const WATCH_COALESCE_MS = 300;
const WATCH_RETRY_MS = 5000;
const WATCH_EMPTY_MS = 1000;
// worktrees/ (big), logs/ and hall.json change all the time and say nothing the panel shows.
const watchNoise = (p, dir) => {
  const rel = String(p).startsWith(dir) ? String(p).slice(dir.length) : String(p);
  return rel.includes("/worktrees/") || rel.includes("/logs/") || /^\/(worktrees|logs)$/.test(rel) || rel === "/hall.json";
};
// The hall walk steps at WALK_MS while someone moves, slows when the hall is still and stops while the window is hidden.
const WALK_MS = 50;
const WALK_IDLE_MS = 250;
const WALK_HIDDEN_MS = 1000;

function hexAlpha(hex, a) {
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{3,8}$/.test(hex)) return hex;
  const h = hex.slice(1);
  const full = h.length <= 4 ? h.slice(0, 3).split("").map((c) => c + c).join("") : h.slice(0, 6);
  // A theme color can carry its own alpha (#rrggbbaa): scale it, never replace it.
  const own = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
  const aa = Math.max(0, Math.min(255, Math.round(a * own * 255))).toString(16).padStart(2, "0");
  return `#${full}${aa}`;
}

const STEP_COLORS = { done: "#34d399", working: "#60a5fa", blocked: "#fbbf24" };
function stepColor(status, p) { return STEP_COLORS[status] || "#2a3042"; }
/** One line for the hall bar: what is happening now, else what comes next. */
function currentStepText(progress, ended) {
  if (ended) return "Quest ended";
  const now = progress.steps.find((x) => x.status === "working") || progress.steps.find((x) => x.status === "blocked");
  if (now) return `${now.status === "blocked" ? "Stuck" : "Now"}: ${now.title}`;
  const next = progress.steps.find((x) => x.status === "pending");
  if (next) return `Next: ${next.title}`;
  return progress.totalCount ? "All steps done" : "Spawn workers or post a plan";
}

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

export default class SwarmStudio extends View {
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
    this.replayMode = "live"; // "live" | "brief" | "talk"
    this.filter = "all";
    this.focusedMember = null;
    this.stepsOpen = false;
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
    this.busyAction = null;
    this.approveError = null;
    this.lastError = null;
    this.widthPt = STAGE_W;
    this.polling = false;
    this.shownPeek = null;
    this.feedScroll = ScrollHandle.new();
    this.actors = new Map();
    this.hallMemo = newHallMemo();
    this.hallSnap = null;
    this.hallRooms = null;
    this.hallFitKey = "";
    this.hallFit = null;
    this.hallWarm = false;
    // The Hall's clock (seconds) times the Keep's summon, played once per joining worker; other room life loops natively.
    this.hallClock = 0;
    this.summon = null;
    this.reduceMotion = false;
    this.pinned = null;
    this.ctxKey = "";
    this.heightPt = 0;
    this.feedKey = "";
    this.lastWalk = Date.now();

    this.composerInput = InputState.new({ placeholder: "Message the team…" });
    this.composerInput.on("submit", (_e, cx) => {
      // Enter with the @ list open picks its first agent instead of posting.
      const first = this.mentionQ != null ? mentionOptions(this.mentionQ, this.snapshotNodes())[0] : null;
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
      while (!this.closed) {
        let cmd;
        try { cmd = await nextCommand(); } catch { return; }
        if (this.closed) return;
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
      }
    });
  }

  /** One walk timer at a time, re-armed after each step; close() cancels it so a rebuilt view leaves no timer behind. */
  scheduleWalk(cx, ms) {
    if (this.closed) return;
    this.walkTask = cx.timer.after(ms, (cx) => {
      let next = WALK_IDLE_MS;
      try { next = this.walk(cx); } catch (e) { log.error("walk", e); }
      this.scheduleWalk(cx, next);
    });
  }

  /** Scrolls the feed to its newest post when one arrives or the swarm/filter changes (oldest-first feed). */
  followFeed() {
    try {
      const st = buildStudioViewState(this.snapshot, this.uiOpts());
      if (isHidden(this.chatBoxes, st.swarmId)) return; // a folded list keeps where it was
      const last = st.posts[st.posts.length - 1];
      const key = `${st.swarmId}|${this.filter}|${last ? last.seq : 0}`;
      if (key !== this.feedKey) {
        this.feedKey = key;
        if (st.posts.length) this.feedScroll.scroll_to_item(st.posts.length - 1);
      }
    } catch {}
  }

  /**
   * The guild hall for the current snapshot and panel size: rooms and seats (once per snapshot, build order kept in
   * hallMemo until the swarm changes) and the packed layout (once per built rooms and panel size).
   */
  hallState(st) {
    const swarmId = st.swarmId || null;
    if (this.hallMemo.swarmId !== swarmId) {
      this.hallMemo = newHallMemo(swarmId);
      this.actors.clear();
      this.hallSnap = null;
      this.hallWarm = false;
      this.errandQueue = [];
      this.chip = null; // a chip belongs to its quest
    }
    if (this.hallPending && this.hallPending.swarmId === swarmId) {
      mergeMemo(this.hallMemo, this.hallPending.data);
      this.hallPending = null;
      this.hallRooms = null;
    }
    if (this.hallSnap !== this.snapshot || !this.hallRooms) {
      this.hallSnap = this.snapshot;
      this.hallRooms = assignRooms(st.allNodes, this.hallMemo, { boardEmpty: !this.snapshot?.selected?.posts?.length, stage: st.readOnly ? null : this.snapshot?.selected?.plan?.stage || null, awaitingApproval: st.awaitingApproval });
    }
    this.logHallRooms(swarmId);
    // Chat folded away: the Hall takes the space (the stage may use about 70% of the panel instead of 42%).
    const folded = this.chatFolded(swarmId);
    const key = `${this.hallMemo.built.join(",")}|${Math.round(this.widthPt)}|${Math.round(this.heightPt || 0)}|${folded ? 1 : 0}`;
    if (key !== this.hallFitKey) {
      this.hallFitKey = key;
      this.hallFit = fitStage(this.hallMemo.built, this.widthPt, folded && this.heightPt ? this.heightPt * (0.7 / 0.42) : this.heightPt);
    }
    return { ...this.hallRooms, ...this.hallFit };
  }

  /**
   * The built rooms and seats survive a reload: read once per swarm, written when they change (one write per new
   * room or seat change). Runs from the poll, never from render.
   */
  syncHallFile(swarmId, cx) {
    if (!swarmId || checking()) return;
    const file = `${appHome()}/data/herdr-swarm/${swarmId}/hall.json`;
    if (this.hallFileFor !== swarmId) {
      this.hallFileFor = swarmId;
      this.hallLoaded = null;
      this.hallSaved = null;
      readTextFile(file).then((txt) => {
        if (this.hallFileFor !== swarmId) return;
        this.hallDisk = txt ?? null; // writeTextFile only replaces what it last saw
        try { if (txt) this.hallPending = { swarmId, data: JSON.parse(txt) }; } catch {}
        this.hallLoaded = swarmId;
        this.hallSnap = null;
        cx.notify();
      }).catch(() => { if (this.hallFileFor === swarmId) this.hallLoaded = swarmId; });
      return;
    }
    if (this.hallLoaded !== swarmId || this.hallMemo.swarmId !== swarmId || !this.hallMemo.built.length) return;
    const json = JSON.stringify(memoToJson(this.hallMemo));
    if (json === this.hallSaved) return;
    this.hallSaved = json;
    writeTextFile(file, json, this.hallDisk).then(() => { this.hallDisk = json; }).catch(() => {
      this.hallSaved = null;
      readTextFile(file).then((t) => { this.hallDisk = t ?? null; }).catch(() => {});
    });
  }

  /** Reads the plan's markdown file for the Plan tab; runs from the poll, never from render, and repaints only on a change. */
  syncPlanFile(plan, cx) {
    const raw = planFileOf(plan);
    const path = raw && (raw.startsWith("~/") ? home() + raw.slice(1) : raw);
    if (!path) {
      if (this.planPath) { this.planPath = this.planText = null; cx.notify(); }
      return;
    }
    readTextFile(path).then((txt) => {
      if (path === this.planPath && txt === this.planText) return;
      this.planPath = path;
      this.planText = txt;
      cx.notify();
    }).catch(() => {});
  }

  /** Reads the quest's designs.json for the Plan tab picker; from the poll, repaints only on a change. */
  syncDesigns(swarmId, cx) {
    if (!swarmId) return;
    if (this.designsFor !== swarmId) { this.designsFor = swarmId; this.designs = []; this.designSel = null; this.docMenuOpen = false; }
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

  /** Opens an approved design's live canvas in the Atelier panel of the tab in front (panel's own open command). */
  openInAtelier(design) {
    exec(`${appHome()}/bin/herdr-panel`, ["open", "atelier", "--active", "--canvas", design.canvas], { timeout: 8000 })
      .catch((e) => { this.lastError = `Could not open Atelier: ${String(e?.message ?? e).split("\n")[0]}`; });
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
    if (this.viewMode !== "studio" || !this.snapshot || checking()) return WALK_IDLE_MS;
    const st = this.walkSnap === this.snapshot ? this.walkSt : buildStudioViewState(this.snapshot, this.uiOpts());
    this.walkSnap = this.snapshot;
    this.walkSt = st;
    if (st.empty) return WALK_IDLE_MS;
    const hall = this.hallState(st);
    this.queueErrands();
    const started = this.runErrands();
    // The first step after a swarm (re)loads places everyone; agents that join later walk in from the street.
    const onJoin = (name) => { if (name !== "coordinator") this.summon = { name, at: this.hallClock }; };
    const moved = stepActors(this.actors, hall.placements, dt, { layout: hall.layout, walkIn: this.hallWarm, onJoin, instant: this.reduceMotion });
    this.hallWarm = true;
    // The Keep's summon is drawn from the hall clock: repaint while it plays and once more when it ends.
    const summoning = Boolean(this.summon) && this.hallClock - this.summon.at < SUMMON_SEC;
    const ended = Boolean(this.summon) && !summoning;
    if (ended) this.summon = null;
    if (moved || started || (summoning && !this.reduceMotion) || ended) cx.notify();
    // A talk (bubble) is timed by this loop: keep the fast step while one is open or waiting.
    const talking = this.errandQueue.length > 0 || [...this.actors.values()].some((x) => x.errand || x.say);
    return moved || talking || (summoning && !this.reduceMotion) ? WALK_MS : WALK_IDLE_MS;
  }

  /** New board posts become walks: the author goes over to the one they @mentioned (or to the table for @all). */
  queueErrands() {
    const sel = this.snapshot?.selected;
    if (!sel) return;
    const posts = Array.isArray(sel.posts) ? sel.posts : [];
    const top = posts.reduce((m, x) => Math.max(m, x.seq || 0), 0);
    if (this.seenFor !== sel.swarmId) { this.seenFor = sel.swarmId; this.seenSeq = top; this.errandQueue = []; return; }
    const now = Date.now();
    for (const post of posts) {
      if ((post.seq || 0) <= this.seenSeq) continue;
      if (post.from === "user" || post.as_person || post.kind === "brief") continue;
      if (now - (post.ts || now) > 90000) continue;
      const to = Array.isArray(post.to) ? post.to : [];
      const target = to.includes("all") ? "all" : to.find((t) => t !== post.from && this.actors.has(t));
      if (target) this.errandQueue.push({ from: post.from, to: target, text: String(post.text || ""), at: now });
    }
    this.seenSeq = Math.max(this.seenSeq, top);
    if (this.errandQueue.length > 6) this.errandQueue.splice(0, this.errandQueue.length - 6);
  }

  /** Starts the queued errands whose sender is free; returns true when one started (its bubble or walk needs a repaint). */
  runErrands() {
    if (!this.errandQueue?.length) return false;
    const now = Date.now();
    let started = false;
    this.errandQueue = this.errandQueue.filter((e) => {
      if (now - e.at > 15000 || !this.actors.has(e.from)) return false;
      if (errandBlocked(this.actors, e.from)) return true; // one talk at a time per sender: this post waits its turn
      // Reduce motion skips the walk: the bubble shows at the sender's desk, no letter. So does a walk that cannot happen.
      if (this.reduceMotion || !startErrand(this.actors, e.from, e.to, e.text)) sayAtDesk(this.actors, e.from, e.to, e.text);
      started = true;
      return false;
    });
    return started;
  }

  swarmBin() {
    return `${appHome()}/bin/herdr-swarm`;
  }

  tick(cx) {
    const want = shared("swarm.focus");
    if (want?.swarmId && want.at !== this._lastFocusAt) {
      this._lastFocusAt = want.at;
      // The note is shared by every panel: only the panel beside the chat that wrote it obeys.
      const mine = String(this.context().terminal || "").split(",");
      if (!want.terminal || !mine.includes(want.terminal)) { this.refresh(cx); return; }
      this.pinSwarm(want.swarmId);
      this.filter = "all";
      this.focusedMember = null;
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
    this.watchLive = true;
    cx.spawn(async (cx) => {
      try {
        while (this.watchGen === gen) {
          const w = watchFolder(dir);
          this.watch = w;
          if (this.kickOnArm) { this.kickOnArm = false; this.kick(cx); }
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
    if (this.polling || Date.now() - (this.lastRefreshAt || 0) < WATCH_COALESCE_MS) { this.dirty = true; return; }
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

  refresh(cx) {
    if (this.polling || checking()) return;
    const c = this.context();
    const key = `${c.terminal || ""}|${c.cwd || ""}`;
    const prevKey = this.ctxKey;
    if (key !== this.ctxKey) {
      if (prevKey) log("context", { from: prevKey, to: key });
      this.ctxKey = key;
      this.selectedSwarmId = this.pinned?.key === key ? this.pinned.id : this.knownSwarmFor(c.terminal);
      this.filter = "all";
      this.focusedMember = null;
      this.confirmKill = null;
      this.feedKey = "";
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
    if (this.polling || checking()) return;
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
      this.questPublished = true;
      if (summary) this.wrote[key] = summary.swarmId; else delete this.wrote[key];
      if (next) setShared("swarm.quest", next);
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
        if (res.code === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          this.snapshot = parsed;
          this.logSteps(parsed?.selected);
          this.publishQuest(key, parsed?.selected, (parsed?.swarms || []).map((x) => x.swarmId));
          this.followFeed();
          this.syncHallFile(parsed?.selected?.swarmId, cx);
          this.syncPlanFile(parsed?.selected?.plan, cx);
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
        cx.notify();
      }
    });
  }

  runSwarmCall(tool, payload, label, cx, onDone = null) {
    this.runSwarmArgs(["call", tool, JSON.stringify(payload)], label, cx, onDone);
  }

  runSwarmArgs(args, label, cx, onDone = null, onFail = null) {
    if (this.busyAction || checking()) return;
    log("press", { label, cmd: args[0], tool: args[0] === "call" ? args[1] : undefined, swarmId: args[0] === "call" ? undefined : args[1] });
    this.busyAction = label;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(this.swarmBin(), args, { timeout: 65000 });
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        if (res.code !== 0 || parsed?.ok === false) {
          const msg = parsed?.error || res.stderr?.trim() || `exit ${res.code}`;
          notify({ title: `Quest: ${label} failed`, body: msg, level: "warning" });
          this.lastError = msg;
          if (onFail) onFail(msg);
        } else {
          this.lastError = null;
          if (onDone) onDone(parsed?.data ?? parsed);
        }
      } catch (e) {
        log.error(`action:${label}`, e);
        notify({ title: `Quest: ${label} failed`, body: e?.message || String(e), level: "warning" });
      } finally {
        this.busyAction = null;
        cx.notify();
        this.refresh(cx);
      }
    });
  }

  /** A native agy member has no terminal: the CLI starts a chat host on its conversation, then we show it. */
  openNativeChat(member, cx) {
    const st = buildStudioViewState(this.snapshot, this.uiOpts());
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
    return buildStudioViewState(this.snapshot, this.uiOpts()).allNodes || [];
  }

  /** A picked @ chip: sets who the post wakes and filters the list to that agent (@all and no chip show everyone). */
  pickChip(name, cx) {
    this.chip = name;
    this.filter = chipFilter(name);
    this.focusedMember = this.filter === "all" ? null : this.filter;
    this.composerInput.set_value(withoutMention(this.composerInput.value()));
    this.mentionQ = null;
    cx.notify();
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
    cx.notify();
  }

  /** Remembered per quest: read once, written when the fold changes (outside render). */
  loadChatBoxes(cx) {
    if (this.chatBoxesLoaded) return;
    this.chatBoxesLoaded = true;
    const file = `${appHome()}/data/herdr-swarm/chat-ui.json`;
    readTextFile(file).then((txt) => {
      this.chatDisk = txt ?? null;
      try { if (txt) this.chatBoxes = { ...JSON.parse(txt), ...this.chatBoxes }; } catch {}
      cx.notify();
    }).catch(() => {});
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
      this.chatBoxes = hideChat(this.chatBoxes, st.swarmId, this.snapshot?.selected?.posts, mark);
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

  sendBoardPost(cx) {
    const raw = this.composerInput.value().trim();
    const st = buildStudioViewState(this.snapshot, this.uiOpts());
    if (!raw || st.empty || !st.canPost) return;
    const text = postText(raw, this.liveChip(st), st.allNodes.map((n) => n.name));
    this.composerInput.set_value("");
    if (st.readOnly) this.runSwarmArgs(["post-native", st.swarmId, text], "Post", cx);
    else this.runSwarmArgs(["post-person", st.swarmId, text], "Post", cx); // as the person: wakes the coordinator too
  }

  submitSpawn(cx) {
    const st = buildStudioViewState(this.snapshot, this.uiOpts());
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

  killWorker(swarmId, name, cx) {
    this.runSwarmCall(
      "swarm_kill",
      { swarm_id: swarmId, name, force: true },
      `Kill @${name}`,
      cx,
      () => {
        this.confirmKill = null;
        if (this.focusedMember === name) this.focusedMember = null;
        if (this.filter === name) this.filter = "all";
        notify({ title: `Stopped @${name}`, level: "info" });
      },
    );
  }

  uiOpts() {
    return {
      mode: this.replayMode,
      filter: this.filter,
      focusedMember: this.focusedMember,
    };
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
    return { bg, surface, raised, border, fg, muted, dim, accent, card, solid, solidFg };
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

    const dots = st.stats.providers.map((pr, i) =>
      div().id(`hdr-prov-${pr.id}-${i}`).w(16).h(16).rounded_full().flex().items_center().justify_center()
        .bg(hexAlpha(pr.color, 0.2)).border_1().border_color(hexAlpha(pr.color, 0.7))
        .text_size(9).font_semibold().text_color(pr.color).child(pr.short));

    return h_flex().id("swarm-header").w_full().h(38).px(10).gap(6).items_center()
      .bg(p.bg).border_b(1).border_color(p.border)
      .child(this.renderSwarmSwitcher(st, p, canCycle, pickSwarm))
      .when(dots.length > 0, (el) => el.child(h_flex().gap(3).items_center().children(dots)))
      .when(st.readOnly && !st.canPost, (el) => el.child(div().px(6).py(2).rounded(5).bg(hexAlpha("#4d9cf6", 0.14)).border_1().border_color(hexAlpha("#4d9cf6", 0.4))
        .text_size(10).text_color("#4d9cf6").child("Read-only")))
      .when(!st.empty, (el) => el.child(h_flex().gap(2).p(2).rounded(7).bg(p.surface).border_1().border_color(p.border)
        .child(this.pill("view-studio", "Studio", this.viewMode === "studio", p, (cx) => { this.viewMode = "studio"; cx.notify(); }, { small: true }))
        .child(this.pill("view-plan", "Plan", this.viewMode === "plan", p, (cx) => { this.viewMode = "plan"; cx.notify(); }, { small: true }))
        .child(this.pill("view-tabs", tabCount(st.swarmId, st.allNodes) ? `Tabs ${tabCount(st.swarmId, st.allNodes)}` : "Tabs", this.viewMode === "tabs", p, (cx) => { this.viewMode = "tabs"; cx.notify(); }, { small: true }))))
      .when(!st.empty && !st.readOnly, (el) => el.child(this.pill("hdr-spawn", "+ Bay", this.spawnOpen, p, (cx) => { this.spawnOpen = !this.spawnOpen; this.newSwarmOpen = false; cx.notify(); }, { small: true })))
      .child(this.pill("hdr-refresh", this.busyAction ? "…" : "↻", false, p, (cx) => this.refresh(cx), { small: true }));
  }

  renderSwarmSwitcher(st, p, canCycle, pickSwarm) {
    const label = h_flex().id("swarm-switcher").min_w(0).h(28).px(6).gap(6).items_center().rounded(8)
      .when(canCycle, (el) => el.cursor_pointer().hover((s) => s.bg(p.raised)))
      .child(svg("mods/swarm/swarm.svg").size(13).flex_none().text_color(p.accent))
      .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(p.fg).child(st.title))
      .when(canCycle, (el) => el.child(div().flex_none().text_size(10).text_color(p.dim).child(`(${st.swarms.length})`))
        .child(div().flex_none().text_size(9).text_color(p.dim).child("\u25be")));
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

  /** Approval is CLI only: `herdr-swarm approve <id>` (not `call`). One press at a time (busyAction), the error stays in the banner. */
  approvePlan(st, cx) {
    if (this.busyAction || !st.awaitingApproval) return;
    this.approveError = null;
    this.runSwarmArgs(["approve", st.swarmId], "Approve plan", cx, () => notify({ title: "Plan approved", body: "The coordinator is starting the writers.", level: "success" }),
      (msg) => { this.approveError = String(msg).split("\n")[0]; });
  }

  /** The plan waits at the Council: approve here, ask for changes in the message box. Shown in the Studio and the Plan tab. */
  renderApprovalBanner(st, p) {
    if (!st.awaitingApproval) { this.approveError = null; return null; }
    const busy = this.busyAction === "Approve plan";
    const c = "#f5b86a";
    return v_flex().id("plan-approval").w_full().flex_none().px(10).py(7).gap(4)
      .bg(hexAlpha(c, 0.1)).border_b(1).border_color(hexAlpha(c, 0.4))
      .child(h_flex().w_full().gap(8).items_center()
        .child(div().w(6).h(6).rounded_full().flex_none().bg(c))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(12).font_semibold().text_color(p.fg).child("Plan ready for your approval"))
          .child(div().text_size(11).text_color(p.muted).child("Want something changed? Write it in the message box below and the Council will revise the plan.")))
        .child(this.pill("approve-run", busy ? "Approving…" : "Approve and run", !busy, p, (cx) => this.approvePlan(st, cx), { color: "#34d399" })))
      .when(Boolean(this.approveError), (el) => el.child(div().id("approve-error").text_size(11).text_color("#f87171").child(this.approveError)));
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
   * The guild hall bento in the old office slot: a bar (Plan, + Spawn, +N more) over room cards packed in build
   * order, joined by streets. Cards draw base, furniture and agents depth-sorted by zY (Pixel Agents), then light.
   * Agents on a street, bubbles and name tags are drawn at hall level so a card never clips them.
   */
  renderStudioStage(st, p) {
    const hall = this.hallState(st);
    const L = hall.layout;
    const s = L.scale;
    const px = (v) => Math.round(v * s);
    const stageW = px(L.width);
    const byName = new Map(st.allNodes.map((n) => [n.name, n]));
    const focusedName = st.focused?.name;
    const perCard = new Map();
    for (const [name, pl] of hall.placements) perCard.set(pl.card, [...(perCard.get(pl.card) || []), name]);

    // Where each placed agent is drawn: on a street (hall art px) or in a card (card art px: the room's tile grid
    // starts at its ox, oy; a settled agent takes its slot's nudge; a sleeper lies in the bed).
    const who = [];
    for (const [name, pl] of hall.placements) {
      const n = byName.get(name);
      if (!n) continue;
      const a = this.actors.get(name) || null;
      if (a?.street) {
        if (!a.street.d && !a.sx && !a.sy) continue; // not on its route yet
        who.push({ n, a, pl, street: true, hx: a.sx, hy: a.sy, seated: false, pose: poseOf(a) });
        continue;
      }
      const card = a?.card || pl.card;
      const c = L.cards[card];
      if (!c) continue;
      const d = roomData(card);
      const settled = !a || (a.state !== "walk" && a.card === pl.card && a.col === pl.col && a.row === pl.row);
      const pose = a ? poseOf(a) : { dir: pl.dir || "d", frame: pl.mode === "stand" ? 1 : 7, sleep: pl.mode === "sleep" };
      const t = a ? { x: d.ox + a.x, y: d.oy + a.y } : tileXY(card, pl.col, pl.row);
      let lx = t.x + (settled ? pl.nx || 0 : 0), ly = t.y + (settled ? pl.ny || 0 : 0);
      if (pose.sleep && d.life.sleep) { lx = d.life.sleep[0] + 16; ly = d.life.sleep[1] + 16; }
      const seated = !pose.sleep && (a ? isSeated(a) : pl.mode !== "stand");
      who.push({ n, a, pl, card, lx, ly, hx: c.x + lx, hy: c.y + c.head + ly, seated, pose });
    }

    const reduced = this.reduceMotion;
    const clock = this.hallClock;
    const summonAge = this.summon ? clock - this.summon.at : Infinity;
    const sprite = (w, left, top) => div().id(`spr-${w.n.name}`).absolute().left(left).top(top).w(px(16)).h(px(32))
      .when(w.n.status === "done", (e) => e.opacity(0.72))
      // Idle at the Keep desk: a 1 px breath every 4 s (ForgeRooms idle); still with reduced motion.
      .when(!reduced && w.n.isCoordinator && w.a?.state === "sit", (e) => e.loop("top", { from: top, to: top - Math.max(1, px(1)), period: 4000 }))
      .child(image(spritePath(w.pl.char, w.pose.dir, w.pose.frame)).w(px(16)).h(px(32)));
    // A lamp's warm glow: flickers (HallSim), steady with reduced motion.
    const glowEl = (id, [x, y, w, h, color]) => div().id(id).absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h)).rounded_full()
      .bg(hexAlpha(color, 0.22)).opacity(0.9)
      .when(!reduced, (e) => e.loop("opacity", { from: 0.7, to: 1, period: 1700 + (id.length % 5) * 230 }));

    const cardEls = Object.entries(L.cards).map(([id, c]) => {
      const room = roomOf(id);
      const d = roomData(id);
      const life = d.life || {};
      const artW = px(d.w), artH = px(d.h);
      const here = (perCard.get(id) || []).map((nm) => hall.placements.get(nm));
      const layers = d.furn.map(([file, x, y, w, h, z]) => ({
        z, el: image(`mods/swarm/assets/hall/${room}/${file}`).absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h)),
      }));
      for (const w of who) {
        if (w.street || w.card !== id) continue;
        if (w.pose.sleep && life.sleep) {
          // Asleep: the sprite on its side under the duvet (the front layer), breathing 1 px, z's drifting up.
          const top = px(life.sleep[1]);
          layers.push({ z: 1, el: div().id(`spr-${w.n.name}`).absolute().left(px(life.sleep[0])).top(top).w(px(32)).h(px(16))
            .when(!reduced, (e) => e.loop("top", { from: top, to: top - Math.max(1, px(1)), period: 3000 }))
            .child(image(sleepPath(w.pl.char)).w(px(32)).h(px(16))) });
          continue;
        }
        const r = spriteRect(w.lx, w.ly, w.seated);
        const z = w.ly + TILE / 2 + CHAR_ZY_OFFSET;
        if (w.pl.ring) {
          layers.push({ z: z - 0.01, el: div().absolute().left(px(w.lx - 7)).top(px(r.y + r.h - 3)).w(px(14)).h(px(5)).rounded_full()
            .bg(hexAlpha("#f5b86a", 0.3)).border_1().border_color("#f5b86a") });
        }
        layers.push({ z, el: sprite(w, px(r.x), px(r.y)) });
      }
      layers.sort((a, b) => a.z - b.z);

      // Room life (HallSim), drawn over the art. The monitor scrolls code in the provider's colour while its owner
      // types; the Keep's monitor shows your message while you write, else standby with a slow pulse.
      const fx = [];
      const owner = here.find((x) => x.slot === "keep-1" || x.slot === "desk-1");
      const ownerNode = owner && [...hall.placements.entries()].find(([, v]) => v === owner)?.[0];
      const ownerActor = ownerNode && this.actors.get(ownerNode);
      if (life.screen) {
        const [sx, sy, sw, sh, bg] = life.screen;
        const typing = ownerActor?.state === "type" && ownerActor.card === id;
        const col = byName.get(ownerNode)?.providerMeta?.color || "#d9c08a";
        const screen = div().id(`screen-${id}`).absolute().left(px(sx)).top(px(sy)).w(px(sw)).h(px(sh)).overflow_hidden().bg(bg);
        if (id === "keep" && this.writing) {
          // Write: your words as tiny bubbles on the Guildmaster's monitor, typing in two frames.
          const on = reduced || Math.floor(clock / 0.4) % 2 === 0;
          fx.push(screen.child(div().absolute().left(px(3)).top(px(2)).w(px(20)).h(px(4)).rounded(px(2)).bg("#f3e6c8"))
            .child(div().absolute().left(px(26)).top(px(2)).w(px(on ? 14 : 9)).h(px(4)).rounded(px(2)).bg(hexAlpha("#f3e6c8", 0.6))));
        } else if (typing) {
          // A column of code lines that a native loop scrolls up and back (no repaints); still with reduced motion.
          const W = [16, 6, 20, 10, 6, 14, 22, 8, 18, 12, 6, 16], X = [3, 1, 6, 3, 9, 1, 6, 3, 1, 9, 3, 6];
          const lines = W.map((w, j) => div().absolute().left(px(X[j])).top(px(j * 3 + 1)).w(px(w)).h(px(2))
            .bg(j % 4 === 0 ? col : j % 3 === 0 ? "#8fbf6a" : "#d9c08a"));
          const top0 = 0, top1 = -px(36 - sh);
          fx.push(screen.child(div().id(`code-${id}`).absolute().left(0).top(top0).w(px(sw)).h(px(36)).children(lines)
            .when(!reduced, (e) => e.loop("top", { from: top0, to: top1, period: 8000 + (id.length % 4) * 700, easing: "linear" }))));
        } else {
          // Idle: standby with a soft amber dot and a slow pulse.
          fx.push(screen.child(div().id(`standby-${id}`).absolute().left(px(sw / 2 - 1)).top(px(sh / 2 - 1)).w(px(2)).h(px(2)).rounded_full().bg("#f5b86a")
            .when(!reduced, (e) => e.loop("opacity", { from: 0.35, to: 1, period: 3000 }))));
        }
      }
      if (life.glow) fx.push(glowEl(`glow-${id}`, life.glow));
      for (const [i, [x, y]] of (life.candles || []).entries()) fx.push(glowEl(`candle-${id}-${i}`, [x - 6, y - 6, 12, 12, "#ffcf70"]));
      for (const [i, [x, y]] of (life.lamps || []).entries()) fx.push(glowEl(`lamp-${id}-${i}`, [x - 9, y - 7, 18, 14, "#ffe6a8"]));
      for (const [i, [x, y, w, h]] of (life.mist || []).entries()) {
        // Mist drifting slowly across the leaded windows (LoungeCouncil, 12 s).
        const left = px(x + 2);
        fx.push(div().id(`mist-${id}-${i}`).absolute().left(left).top(px(y + h / 2)).w(px(w - 8)).h(px(6)).rounded_full()
          .bg(hexAlpha("#c8d8e8", 0.16)).when(!reduced, (e) => e.loop("left", { from: left, to: left + px(4), period: 12000 })));
      }
      if (life.scan) {
        // The Warden lab's scan bar sweeps across the wall (HallSim: 20 px wide, x 20 to 104, ease in-out).
        const [x, y, w, h, range] = life.scan;
        fx.push(div().id(`scan-${id}`).absolute().left(px(x)).top(px(y)).w(px(w)).h(Math.max(1, px(h))).bg(hexAlpha("#7ff6ff", 0.6))
          .when(!reduced, (e) => e.loop("left", { from: px(x), to: px(x + range), period: 3000 })));
      }
      const sleeper = who.find((w) => w.card === id && w.pose.sleep);
      if (life.zz && sleeper) {
        // Z's drift up and fade over the sleeper (native loops); with reduced motion they stay put.
        const top = px(life.zz[1] - 12);
        // One loop per element: the outer div drifts, the inner one fades.
        fx.push(div().id(`zz-${id}`).absolute().left(px(life.zz[0])).top(top)
          .when(!reduced, (e) => e.loop("top", { from: top, to: top - px(6), period: 2400 }))
          .child(div().id(`zz-fade-${id}`).opacity(0.85).when(!reduced, (e) => e.loop("opacity", { from: 0.9, to: 0.15, period: 2400 }))
            .text_size(Math.max(7, px(8))).font_bold().text_color("#cfd8ff").child("z z")));
      }
      const summon = id === "keep" && this.summon ? summonAt(summonAge, { reduced }) : null;
      if (summon) {
        // Summon, once per spawn (ForgeRooms): the monitor bar fills, a glow and a gold ring open around the chair,
        // sparks rise, a messenger spark leaves by the door toward the Forge, and the card names the new worker.
        const [cx0, cy0] = life.ring;
        if (life.screen) {
          const [sx, sy, sw, sh] = life.screen;
          fx.push(div().absolute().left(px(sx + 2)).top(px(sy + sh - 3)).w(px((sw - 4) * summon.bar)).h(Math.max(1, px(2))).bg("#ffd98a"));
        }
        if (summon.glow) fx.push(div().absolute().left(px(cx0 - 28)).top(px(cy0 - 22)).w(px(56)).h(px(44)).rounded_full().bg(hexAlpha("#ffd98a", 0.25 * summon.glow)));
        if (summon.ring) {
          const r = 30 * summon.ring.scale;
          fx.push(div().absolute().left(px(cx0 - r)).top(px(cy0 - r)).w(px(2 * r)).h(px(2 * r)).rounded_full()
            .border_2().border_color("#ffd98a").opacity(summon.ring.opacity));
        }
        for (const k of summon.sparks) {
          const x = cx0 - 12 + k.i * 8, y = cy0 - 8 - 26 * k.rise;
          fx.push(div().absolute().left(px(x)).top(px(y)).w(px(2)).h(px(2)).bg("#fff1c2").opacity(k.opacity));
        }
        if (summon.messenger !== null) {
          const x = cx0 + (d.doorX - cx0) * summon.messenger, y = cy0 + (d.h - 6 - cy0) * summon.messenger;
          fx.push(div().absolute().left(px(x - 2)).top(px(y - 2)).w(px(4)).h(px(4)).rounded_full().bg("#ffd98a"));
        }
        fx.push(h_flex().absolute().left(0).top(px(4)).w(artW).justify_center().opacity(summon.card)
          .child(div().px(6).py(1).rounded(4).bg("#0d1018dd").border_1().border_color(hexAlpha("#ffd98a", 0.6))
            .text_size(9.5).font_semibold().text_color("#ffd98a").child(`${this.summon.name} summoned`)));
      }
      // The door mat where the room meets the street.
      fx.push(div().absolute().left(px(d.doorX - 8)).top(px(d.h - 3)).w(px(16)).h(px(3)).bg("#6b4a2e"));

      const [title, ownerName] = cardTitle(id);
      const ownerMeta = ownerOf(id) ? byName.get(ownerOf(id))?.providerMeta : null;
      const wakes = room === "cottage" && here.some((x) => x.mode === "sleep") ? wakesAt(byName.get(ownerName)?.rateLimit) : null;
      const whoText = ownerName ? (wakes ? `${ownerName} · wakes ${wakes}` : ownerName) : here.length ? String(here.length) : "";
      const head = h_flex().w_full().h(HEAD_PT).flex_none().px(6).gap(5).items_center().overflow_hidden()
        .bg("#0e111a").border_b(1).border_color("#232a3a").text_size(10.5)
        .child(div().flex_none().font_semibold().text_color("#e6e8ee").child(title))
        .when(Boolean(ownerMeta), (el) => el.child(div().flex_none().w(6).h(6).rounded_full().bg(ownerMeta.color)))
        .child(div().min_w(0).flex_1().truncate().text_color("#9aa5bd").child(whoText))
        .when(hall.needs.has(id), (el) => el.child(div().flex_none().px(6).rounded_full().bg(hexAlpha("#f5b86a", 0.14))
          .border_1().border_color(hexAlpha("#f5b86a", 0.55)).text_size(9.5).font_semibold().text_color("#f5b86a").child(id === "council" && hall.planReady ? "plan ready, needs you" : "needs you")));
      // Magic Bento card: rounded 12, dark fill, an inset rim and a soft shadow; it slides when the hall re-packs.
      return div().id(`hall-card-${id}`).absolute().left(px(c.x)).top(px(c.y)).w(artW).h(HEAD_PT + artH)
        .when(!reduced, (e) => e.transition("left", { duration: 350, easing: "ease-out" }).transition("top", { duration: 350, easing: "ease-out" }))
        .overflow_hidden().rounded(12).bg("#16141b").border_1().border_color(hexAlpha("#ffffff", 0.07)).shadow_lg()
        .child(head)
        .child(div().relative().w(artW).h(artH).overflow_hidden()
          .child(image(`mods/swarm/assets/hall/${room}/base.png`).absolute().left(0).top(0).w(artW).h(artH))
          .children(layers.map((l) => l.el))
          .children(fx));
    });

    // Streets: the whole hall floor is cobble (8 px grid), the cards sit on it; the gate at the top right.
    const tile = px(256);
    const streetEls = [];
    for (let y = 0; y < L.height; y += 256) for (let x = 0; x < L.width; x += 256) {
      streetEls.push(image("mods/swarm/assets/street.png").absolute().left(px(x)).top(px(y)).w(tile).h(tile));
    }
    streetEls.push(div().id("hall-gate").absolute().left(px(L.gateX - 10)).top(0).w(px(20)).h(Math.max(2, px(4))).bg("#6b4a2e").border_1().border_color("#2a1a0e"));
    const walkerEls = who.filter((w) => w.street).map((w) => { const r = spriteRect(w.hx, w.hy, false); return sprite(w, px(r.x), px(r.y)); });

    // Bubble above, name tag under the feet, both decoration only; the sprite box is the click target, so two
    // neighbours never share one. Where agents sit closer than 64 pt the tag is a short name and the bubble shows
    // only for the focused, travelling or stuck agent. The focused agent's labels draw last (on top).
    const near = (w) => Math.min(Infinity, ...who.filter((o) => o !== w).map((o) => Math.hypot(o.hx - w.hx, o.hy - w.hy) * s));
    const clampX = (cx_, wrapW) => Math.max(0, Math.min(stageW - wrapW, cx_ - Math.round(wrapW / 2)));
    const labelEls = [];
    const clickEls = [];
    const letters = letterTargets(this.actors);
    const order = [...who].sort((x, y) => (x.n.name === focusedName) - (y.n.name === focusedName) || x.hy - y.hy);
    for (const w of order) {
      const { n, a } = w;
      const sel = focusedName === n.name;
      const compact = near(w) < 64;
      const r = spriteRect(w.hx, w.hy, w.seated);
      const er = a?.errand;
      const walking = a?.state === "walk";
      const bubbleText = er
        ? (er.phase === "talk" ? `→ ${er.label}` : er.phase === "go" ? `to ${er.label}` : "back to desk")
        : walking ? (n.status === "done" ? "done" : "walking")
        : (n.status === "working" || !n.lastAge ? n.bubble : `${n.bubble} · ${n.lastAge}`);
      const talk = bubbleOf(a); // an errand in its talk phase, or the desk bubble when no walk is possible
      const showBubble = !talk && (!compact || sel || Boolean(er) || n.status === "blocked" || n.status === "rate_limited");
      const name = n.isCoordinator ? (compact ? "Coord" : "Coordinator") : compact && n.name.length > 7 ? `${n.name.slice(0, 6)}…` : compact ? n.name : n.displayName;
      const wrapW = compact ? 64 : 120;
      if (talk) {
        // The speech bubble: paper over the sender, "→ @receiver" and the start of the post, for the talk time.
        labelEls.push(h_flex().id(`say-${n.name}`).absolute().left(clampX(px(w.hx), 160)).top(px(r.y) - 34).w(160).justify_center()
          .child(v_flex().max_w(160).px(6).py(3).gap(1).bg("#f6ead0").border_1().border_color(n.providerMeta.color)
            .child(h_flex().gap(4).items_center()
              .child(div().text_size(9.5).font_semibold().text_color("#3f2a1e").child(talk.label))
              .child(div().text_size(8).font_semibold().text_color(n.providerMeta.color).child(n.providerMeta.short)))
            .child(div().max_w(148).truncate().text_size(9).text_color("#5a4332").child(talk.text))));
      } else if (showBubble) {
        // Paper bubble (Atelier Variant E): cream paper, walnut border (amber when stuck)
        labelEls.push(h_flex().absolute().left(clampX(px(w.hx), 140)).top(px(r.y) - 18).w(140).justify_center()
          .when(n.status === "done", (el) => el.opacity(0.72))
          .child(h_flex().h(16).px(5).gap(4).items_center()
            .bg("#f6ead0").border_1().border_color(sel ? n.providerMeta.color : w.pl.ring ? "#b45309" : "#6e4a2f")
            .child(div().w(5).h(5).rounded_full().bg(n.statusColor))
            .child(div().text_size(9.5).font_semibold().text_color("#3f2a1e").child(bubbleText))
            .child(div().text_size(8).font_semibold().text_color(n.providerMeta.color).child(n.providerMeta.short))));
      }
      if (letters.has(n.name)) {
        // A small letter pops over the receiver while the sender talks; it bobs on a native loop (still with Reduce motion, which never gets here).
        const top0 = px(r.y) - 6;
        labelEls.push(div().id(`letter-${n.name}`).absolute().left(px(r.x + r.w) - 2).top(top0).w(14).h(10).flex().items_center().justify_center()
          .bg("#f6ead0").border_1().border_color("#6e4a2f")
          .when(!this.reduceMotion, (e) => e.loop("top", { from: top0, to: top0 - 3, period: 700 }))
          .child(div().absolute().left(0).top(2).w_full().h(1).bg("#6e4a2f")));
      }
      labelEls.push(h_flex().absolute().left(clampX(px(w.hx), wrapW)).top(px(r.y + r.h) + 1).w(wrapW).justify_center()
        .when(n.status === "done", (el) => el.opacity(0.72))
        .child(h_flex().gap(3).items_center().px(4).py(1).rounded(4).bg(sel ? n.providerMeta.color : "#0d1018dd")
          .text_size(compact ? 8.5 : 9.5).font_semibold().text_color(sel ? "#090b10" : "#e4e4e7")
          .child(image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(compact ? 9 : 11).flex_none())
          .child(name)));
      clickEls.push(div().id(`bay-${n.name}`).absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h)).cursor_pointer()
        .on_click((_e, cx) => {
          const again = this.focusedMember === n.name && this.filter === n.name;
          this.setFilter(n.name);
          this.confirmKill = null;
          lookAtViewer(this.actors, n.name);
          if (again && (n.terminal || n.conversationId)) this.openMemberChat(n, cx);
          cx.notify();
        }));
    }

    // "+ Spawn" is a button in the bar (every smith gets its own room, so there is no free desk to put it on).
    const openSpawn = (_e, cx) => { this.spawnOpen = true; cx.notify(); };

    const barPill = (id, label, onClick) => h_flex().id(id).h(16).px(6).items_center().rounded(5).cursor_pointer()
      .bg("#12151fee").border_1().border_color("#384152").text_size(9.5).font_medium().text_color("#cbd5e1")
      .hover((h) => h.border_color(p.accent).text_color("#ffffff"))
      .on_click(onClick).child(label);
    const bar = h_flex().id("hall-bar").w_full().h(BAR_PT).flex_none().px(8).gap(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(10).text_color("#8892a8")
        .child(currentStepText(st.progress, st.ended)))
      .when(hall.overflow.length > 0, (el) => el.child(div().id("hall-overflow").h(16).px(6).flex().items_center().rounded(5)
        .bg("#0d1018dd").border_1().border_color(p.border).text_size(9.5).text_color("#cbd5e1").child(`+${hall.overflow.length} more`)))
      .when(!st.readOnly, (el) => el.child(barPill("hall-spawn", "+ Spawn", openSpawn)))
      .child(div().flex_none().w(150).child(this.renderPlanPopover(st, p, st.progress)));

    const hallEl = div().id("studio-stage").relative().w(stageW).h(hall.hallH).flex_none().overflow_hidden().bg("#37312c")
      .children(streetEls)
      .children(cardEls)
      .children(walkerEls)
      .children(labelEls)
      .children(clickEls);
    const view = L.scroll
      ? div().id("hall-scroll").w(stageW).h(hall.viewH).overflow_y_scroll().child(hallEl)
      : div().id("hall-view").w(stageW).h(hall.viewH).overflow_hidden().child(hallEl);

    return v_flex().id("studio-stage-wrap").w_full().bg("#0a0c12").border_b(1).border_color(p.border)
      .child(bar)
      .child(h_flex().w_full().justify_center().child(view));
  }

  /** The Plan tab's document picker (design: QuestPlanDocs.dc.html): file icon, open doc, chevron, and "plan.md · N designs approved". */
  renderDocPicker(st, p, model) {
    const cur = model.current;
    const bar = (ch) => div().text_size(11.5).text_color(p.muted).child(ch);
    const file = (c) => div().flex_none().text_size(12).text_color(c).child("\u25a4");
    const trigger = h_flex().id("doc-picker").h(28).pl(9).pr(10).gap(7).items_center().rounded(9).cursor_pointer()
      .bg(this.docMenuOpen ? hexAlpha(p.accent, 0.1) : p.surface).border_1().border_color(this.docMenuOpen ? hexAlpha(p.accent, 0.55) : p.border)
      .text_size(12.5).font_medium().text_color(p.fg).hover((h) => h.bg(p.raised))
      .child(file(p.muted)).child(div().max_w(180).truncate().child(cur.kind === "plan" ? "Plan" : cur.name))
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
      .child(sec("Plan"))
      .child(item("doc-plan", cur.kind === "plan", box(file(p.muted)), "Plan", `${model.planName}${model.planUpdated ? ` \u00b7 updated ${model.planUpdated}` : ""}`,
        div().text_size(12).text_color(p.accent).child(cur.kind === "plan" ? "\u2713" : ""), pickDoc(null)))
      .when(model.designs.length > 0, (el) => el
        .child(div().h(1).mx(4).my(4).bg(p.border))
        .child(sec("Approved designs"))
        .children(model.designs.map((d) => item(`doc-${d.slug}`, cur.kind === "design" && cur.design.slug === d.slug,
          box(d.thumb ? image(d.thumb).w(44).h(30) : div().text_size(10).text_color(p.dim).child("\u25a2")),
          d.title, `Atelier \u00b7 ${d.board.replace(/\.dc\.html$/, "")}`,
          div().text_size(10.5).text_color("#34d399").child(d.day), pickDoc(d.slug)))));
    const picker = Popover.new("doc-menu-popover").anchor("top_left").open(this.docMenuOpen)
      .on_open_change((open, cx) => { this.docMenuOpen = open; cx.notify(); })
      .trigger(trigger).content(menu);
    return h_flex().w_full().flex_none().h(44).px(14).gap(8).items_center()
      .child(picker)
      .child(div().flex_1())
      .child(bar(model.summary));
  }

  /** An approved design in the stage: its frozen snapshot (or a plain placeholder), the day, board and version, Open in Atelier. */
  renderDesignDoc(st, p, cur) {
    const d = cur.design;
    const preview = cur.preview
      ? image(cur.preview).w_full()
      : div().id("design-placeholder").w_full().h(160).flex().items_center().justify_center().text_size(12).text_color(p.muted).child("No snapshot saved for this design");
    return v_flex().id("design-doc").w_full().gap(10)
      .child(div().mx(14).rounded(10).overflow_hidden().bg(p.bg).border_1().border_color(p.border).child(preview))
      .child(h_flex().px(14).gap(8).items_center()
        .child(div().h(20).px(7).flex().items_center().rounded_full().bg(hexAlpha("#34d399", 0.12)).text_size(10.5).font_semibold().text_color("#34d399").child(cur.badge))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(p.muted).child(`${d.board.replace(/\.dc\.html$/, "")} \u00b7 version ${String(d.sha ?? "").slice(0, 7) || "unknown"}`))
        .child(this.pill("open-atelier", "Open in Atelier", false, p, () => this.openInAtelier(d), { small: true })));
  }

  renderPlanStage(st, p) {
    const stageW = Math.max(300, Math.min(STAGE_W * 3, Math.round(this.widthPt)));
    const stageH = Math.round(STAGE_H * stageW / STAGE_W);
    const brief = this.planText == null ? planBriefMarkdown(st.goal, st.tasks) : "";
    const note = this.planPath && this.planText == null ? `*Could not read ${this.planPath}; showing the quest brief.*\n\n` : "";
    const body = this.planText != null || brief
      ? TextView.markdown("plan-md", this.planText ?? note + brief).selectable()
      : div().id("plan-empty").text_size(12).text_color(p.muted).child("No plan yet.");
    const planName = this.planPath ? this.planPath.split("/").pop() : "plan.md";
    const model = pickerModel({ planName, designs: this.designs, dir: `data/herdr-swarm/${st.swarmId}`, selected: this.designSel });
    const content = model.current.kind === "design" ? this.renderDesignDoc(st, p, model.current) : div().px(16).child(body);
    return v_flex().id("plan-stage-wrap").w_full().h(stageH).bg("#0c0e14").border_b(1).border_color(p.border)
      .child(this.renderDocPicker(st, p, model))
      .child(div().id("plan-scroll").w_full().flex_1().min_h(0).overflow_y_scroll().py(4).child(content));
  }

  renderPlanPopover(st, p, progress) {
    const pr = progress;
    const rows = pr.steps.length
      ? pr.steps.map((step, i) => {
          const col = stepColor(step.status, p);
          const owner = step.owner ? st.allNodes.find((n) => n.name === step.owner) : null;
          const label = step.status === "done" ? "Done" : step.status === "working" ? "In progress" : step.status === "blocked" ? "Needs attention" : "Waiting";
          const mark = div().w(20).h(20).flex_none().rounded_full().flex().items_center().justify_center()
            .bg(step.status === "pending" ? p.bg : hexAlpha(col, 0.18)).border_1().border_color(step.status === "pending" ? hexAlpha(p.border, 0.9) : hexAlpha(col, 0.6))
            .text_size(11).font_semibold().text_color(col)
            .child(step.status === "done" ? "✓" : step.status === "blocked" ? "!" : step.status === "working" ? "●" : String(i + 1));
          return h_flex().id(`step-${step.id}`).w_full().px(10).py(8).gap(10).items_center().rounded(10)
            .bg(step.status === "working" ? hexAlpha(col, 0.08) : p.bg).border_1().border_color(step.status === "working" ? hexAlpha(col, 0.3) : hexAlpha(p.border, 0.7))
            .child(mark)
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(div().text_size(12.5).font_medium().text_color(step.status === "done" ? p.muted : p.fg).child(step.title))
              .child(div().text_size(11).text_color(col === "#2a3042" ? p.dim : col).child(label)))
            .when(Boolean(owner), (el) => el.child(h_flex().gap(5).items_center().px(7).py(3).rounded(8).bg(hexAlpha(owner.providerMeta.color, 0.12))
              .child(image(`mods/swarm/assets/icons/${owner.providerMeta.id}.svg`).size(12).flex_none())
              .child(div().text_size(11).text_color(owner.providerMeta.color).child(owner.displayName))))
            .when(Boolean(step.owner && !owner), (el) => el.child(div().text_size(11).text_color(p.muted).child(`@${step.owner}`)));
        })
      : [div().px(8).py(6).text_size(11.5).text_color(p.muted).child("No steps recorded yet. Spawn workers or post a plan to track progress.")];
    const allDone = pr.doneCount === pr.totalCount && pr.totalCount > 0;
    // A one-line board in the hall bar: click opens the full plan as a popover anchored to it.
    const trigger = h_flex().id("back-wall-board").w_full().h(16).px(6).gap(5).items_center().rounded(5).cursor_pointer()
      .bg("#12151fee").border_1().border_color(this.stepsOpen ? p.accent : "#384152")
      .hover((h) => h.border_color(p.accent))
      .child(div().flex_none().text_size(9.5).font_semibold().text_color("#cbd5e1").child("PLAN \u25be"))
      .child(h_flex().flex_1().h(4).gap(1)
        .children((pr.steps.length ? pr.steps : [{ status: "pending" }]).map((stp, i) =>
          div().id(`seg-${i}`).flex_1().h_full().rounded(2).bg(stepColor(stp.status, p)))))
      .child(div().flex_none().text_size(9.5).font_semibold().text_color(allDone ? "#34d399" : "#cbd5e1").child(pr.totalCount ? `${pr.doneCount}/${pr.totalCount}` : "0/0"));
    const card = v_flex().id("steps-drawer").w(300).p(10).gap(8).rounded(12).bg(p.surface).border_1().border_color(hexAlpha(p.border, 0.9)).shadow_lg()
      .child(h_flex().items_center().gap(8)
        .child(div().text_size(13).font_semibold().text_color(p.fg).child("Plan"))
        .child(div().text_size(11.5).text_color(p.dim).child(pr.totalCount ? `${pr.doneCount} of ${pr.totalCount} done \u00b7 ${pr.pct}%` : "no steps yet")))
      .child(h_flex().w_full().h(5).gap(2)
        .children((pr.steps.length ? pr.steps : [{ status: "pending" }]).map((stp, i) => div().id(`dseg-${i}`).flex_1().h_full().rounded(2).bg(stepColor(stp.status, p)))))
      .children(rows);
    return Popover.new("plan-popover").anchor("top_right").open(this.stepsOpen)
      .on_open_change((open, cx) => { this.stepsOpen = open; cx.notify(); })
      .trigger(trigger).content(card);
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
      .child(sel ? sel.displayName : `Everyone (${st.posts.length})`)
      .child(div().text_size(10).text_color(p.dim).child("▾"));
    const menu = v_flex().id("agent-menu").w(260).p(4).gap(1).rounded(8).bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .child(option("flt-all", this.filter === "all", everyoneIcon(), "Everyone", `${st.posts.length} posts`, pick("all")))
      .children(st.allNodes.map((n) =>
        option(`flt-${n.name}`, this.filter === n.name, iconOf(n), this.agentLabel(n), n.status, pick(n.name))));
    const picker = Popover.new("agent-menu-popover").anchor("top_left").open(this.agentMenuOpen)
      .on_open_change((open, cx) => { this.agentMenuOpen = open; cx.notify(); })
      .trigger(trigger).content(menu);
    const planChip = chip("toggle-steps", `Plan ${st.progress.doneCount}/${st.progress.totalCount} steps`, this.stepsOpen, "#34d399", (cx) => { this.stepsOpen = !this.stepsOpen; cx.notify(); });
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
        .child(planChip));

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
    const stopRows = !f.canKill ? [] : isConfirming
      ? [mlabel(`Stop ${f.displayName}?`),
         mrow("act-kill-confirm", null, "Yes, stop it", "", "#f87171", (cx) => { this.killWorker(st.swarmId, f.name, cx); closeMenu(cx); }),
         mrow("act-kill-cancel", null, "Cancel", "", p.muted, (cx) => { this.confirmKill = null; cx.notify(); })]
      : [mrow("act-kill", null, "Stop agent", "", "#f87171", (cx) => { this.confirmKill = f.name; cx.notify(); })];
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

  // A blocked worker's approval, docked above the message box like the chat's own card:
  // title, what it will do, "Just once / This session", Deny and Allow, Deny and stop.
  renderNeedsYou(st, p) {
    const cards = [];
    for (const n of st.allNodes) {
      if (n.status === "rate_limited" && !n.isCoordinator) {
        // Out of quota: ask which agent should take over (same tab, worktree and context).
        const options = [...new Set(["claude", "agy", "codex", ...st.availableProviders])].filter((id) => id !== n.provider && st.availableProviders.includes(id));
        cards.push(div().id(`quota-${n.name}`).w_full().flex_none().px(10).pt(6).child(
          v_flex().w_full().px(10).py(8).gap(6).rounded(12).bg(p.card).border_1().border_color(hexAlpha("#f87171", 0.45)).shadow_sm()
            .child(h_flex().gap(7).items_center()
              .child(image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(15).flex_none())
              .child(div().text_size(12.5).font_semibold().text_color(p.fg).flex_none().child(`${n.displayName} is out of quota`))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(p.dim).child(n.limitMessage || "")))
            .child(h_flex().gap(6).items_center().flex_wrap()
              .child(div().text_size(11.5).text_color(p.muted).child("Continue with"))
              .children(options.map((id) => {
                const pm = providerMeta(id);
                return h_flex().id(`quota-${n.name}-${id}`).h(28).px(11).gap(6).items_center().rounded(8).cursor_pointer()
                  .bg(p.fg).text_size(12).font_medium().text_color(p.bg).hover((h) => h.opacity(0.88))
                  .on_click((_e, cx) => this.switchWorker(st.swarmId, n.name, id, cx))
                  .child(image(`mods/swarm/assets/icons/${pm.id}.svg`).size(14).flex_none())
                  .child(pm.label);
              }))
              .when(options.length === 0, (el) => el.child(div().text_size(11.5).text_color(p.dim).child("No other agent is installed."))))));
        continue;
      }
      if (n.status !== "blocked") continue;
      const d = n.dialog;
      const byKind = (k) => d?.choices?.find((c) => c.kind === k);
      const allowOnce = byKind("allow");
      const allowSession = byKind("allow_always");
      const denies = (d?.choices ?? []).filter((c) => c.kind === "deny");
      const deny = denies[0];
      const stop = denies.length > 1 ? denies[denies.length - 1] : null;
      const canAnswer = Boolean(d && d.method === "permission" && n.chatId && (allowOnce || allowSession));
      const session = this.approvalScope === "session" && Boolean(allowSession);
      const send = (c) => (cx) => this.runSwarmArgs(["answer-dialog", n.chatId, d.id, c.id], `Answer @${n.name}`, cx);
      const scopeBtn = (id, label, active, on) =>
        h_flex().id(`${id}-${n.name}`).h(24).px(9).items_center().justify_center().rounded(6).cursor_pointer()
          .bg(active ? hexAlpha(p.fg, 0.12) : p.card).text_size(11.5).text_color(active ? p.fg : p.muted)
          .hover((h) => h.bg(hexAlpha(p.fg, 0.14))).on_click((_e, cx) => { this.approvalScope = on; cx.notify(); }).child(label);
      const btn = (id, label, color, solid, onClick) =>
        h_flex().id(`${id}-${n.name}`).h(28).px(14).items_center().justify_center().rounded(8).cursor_pointer()
          .bg(solid ? p.fg : p.card).border_1().border_color(solid ? p.fg : hexAlpha(color, 0.4))
          .text_size(12).font_medium().text_color(solid ? p.bg : color)
          .hover((h) => h.opacity(0.88)).on_click((_e, cx) => onClick(cx)).child(label);
      cards.push(div().id(`needs-${n.name}`).w_full().flex_none().px(10).pt(6).child(
        v_flex().w_full().px(10).py(8).gap(6).rounded(12).bg(p.card).border_1().border_color(hexAlpha(p.border, 0.9)).shadow_sm()
          .child(h_flex().gap(7).items_center()
            .child(image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(15).flex_none())
            .child(div().text_size(12.5).font_semibold().text_color(p.fg).flex_none().child(d?.title || "Waiting for you"))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(p.dim).child(n.displayName))
            .child(div().id(`needs-open-${n.name}`).flex_none().cursor_pointer().text_size(11.5).text_color(canAnswer ? p.muted : p.accent)
              .hover((h) => h.text_color(p.fg)).on_click((_e, cx) => this.openMemberChat(n, cx)).child(canAnswer ? "Open chat" : "Answer in chat")))
          .when(Boolean(d?.detail), (el) => el.child(div().px(8).py(4).rounded(6).bg(hexAlpha("#000000", 0.25)).text_size(11.5).text_color(p.fg).truncate().child(d.detail)))
          .when(canAnswer, (el) => el.child(h_flex().gap(6).items_center()
            .when(Boolean(allowOnce && allowSession), (e2) => e2.child(h_flex().p(2).gap(2).rounded(8).bg(p.bg)
              .child(scopeBtn("scope-once", "Once", !session, "once"))
              .child(scopeBtn("scope-session", "Session", session, "session"))))
            .child(div().flex_1())
            .when(Boolean(stop), (e2) => e2.child(div().id(`ans-stop-${n.name}`).cursor_pointer().text_size(11.5).text_color("#f87171")
              .hover((h) => h.opacity(0.8)).on_click((_e, cx) => send(stop)(cx)).child("Deny and stop")))
            .when(Boolean(deny), (e2) => e2.child(btn("ans-deny", "Deny", p.fg, false, send(deny))))
            .child(btn("ans-allow", "Allow", p.fg, true, send(session ? allowSession : (allowOnce || allowSession))))))));
    }
    // Everyone is done: list what is left and stop them all in one click (the swarm refuses if work is unmerged).
    // The person can hide it for this quest (shared state, so a reload keeps it) until a member joins or work turns unmerged.
    const lines = wrapUpLines(this.snapshot?.selected, st.workers);
    const hidden = shared(WRAP_HIDDEN) ?? {};
    if (lines && !wrapUpHidden(hidden[st.swarmId], lines)) {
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
            .child(this.pill("wrapup-stop", clean ? "Stop everyone and clean up" : "Stop everyone", true, p,
              (cx) => this.runSwarmCall("swarm_kill", { swarm_id: st.swarmId, name: "all" }, "Wrap up", cx, () => notify({ title: "Quest wrapped up", level: "success" })), { color: "#34d399" })))));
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
    const last = st.posts.length - 1;
    const CLIP = 320;
    const items = st.posts.length
      ? st.posts.map((post, i) => {
          const prev = st.posts[i - 1];
          const next = st.posts[i + 1];
          const first = !prev || prev.from !== post.from;       // a run of posts from one sender is one group
          const lastOfRun = !next || next.from !== post.from;
          const sender = st.allNodes.find((n) => n.name === post.from);
          const sColor = sender?.providerMeta?.color || p.fg;
          const hi = i === last && Boolean(post.diff || post.tag === "done");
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
                    .on_click((_e, cx) => { this.setFilter(t); cx.notify(); })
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
    const folded = this.chatFolded(st.swarmId);
    return v_flex().id("swarm-board-feed").min_h(0).w_full()
      .when(folded, (el) => el.flex_none().h(0))
      .when(!folded, (el) => el.flex_1())
      .opacity(hidden ? 0 : 1)
      .when(!this.reduceMotion, (el) => el.transition("opacity", { duration: 200, easing: "ease-out" }))
      .overflow_y_scrollbar().track_scroll(this.feedScroll)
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
    const chip = this.liveChip(st);
    const target = wakeTarget(chip);
    const tint = nodeOf(chip)?.providerMeta.color || p.accent;
    // Typing @ opens the agent list (name, provider, @all); a pick becomes the chip.
    const options = this.mentionQ != null ? mentionOptions(this.mentionQ, st.allNodes) : [];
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
    const chipEl = chip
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
    const hasText = this.composerInput.value().trim().length > 0 && !this.busyAction;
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
          .child(Input.new(this.composerInput).w_full().h(30).px(4).text_size(13.5))
          .child(h_flex().w_full().h(34).gap(8).items_center()
            .child(hideBtn)
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(p.dim)
              .child(target === "all" ? "Wakes everyone" : `Wakes @${target}`))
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
    const t = theme();
    const p = this.palette(t);
    const st = buildStudioViewState(this.snapshot, this.uiOpts());
    const alert = this.renderAlert(st, p);
    const approval = !st.empty ? this.renderApprovalBanner(st, p) : null;
    const spawnDrawer = !st.empty ? this.renderSpawnDrawer(st, p) : null;
    const composer = !st.empty ? this.renderComposer(st, p) : null;

    return v_flex().id("swarm-studio").size_full().min_h(0).bg(p.bg).text_color(p.fg)
      .on_size_change((sz, cx) => {
        if (Math.abs(sz.width - this.widthPt) > 2 || Math.abs(sz.height - (this.heightPt || 0)) > 2) {
          this.widthPt = sz.width;
          this.heightPt = sz.height;
          cx.notify();
        }
      })
      .child(this.renderHeader(st, p))
      .children(alert ? [alert] : [])
      .children(approval ? [approval] : [])
      .when(st.empty, (el) => el.child(this.renderEmpty(st, p)))
      .when(!st.empty, (el) => el
        .child(this.viewMode === "plan" ? this.renderPlanStage(st, p) : this.viewMode === "tabs" ? renderTabs(st.swarmId, p, st.allNodes) : this.renderStudioStage(st, p))
        .children(spawnDrawer ? [spawnDrawer] : [])
        .child(this.renderFilterBar(st, p))
        .child(this.renderBoardFeed(st, p))
        .children(this.renderNeedsYou(st, p))
        .children(composer ? [composer] : []));
  }
}
