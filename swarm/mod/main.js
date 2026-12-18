// Swarm Studio: native GPUI Lo-fi pixel office and live multi-agent board for herdr-swarm.
// Pure render(cx): all background refreshes run on timers or click handlers, never inside render.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle, Popover } from "gpui-base";
import {
  agents, appHome, checking, closeOverlay, exec, focused, nextCommand,
  notify, openOverlay, run, shared, spaces, terminals, theme,
} from "herdr";
import {
  STAGE_W, STAGE_H, buildStudioViewState, providerMeta,
} from "./view-state.js";
import { OFFICE } from "./office-data.js";
import { stepActors, poseOf, spritePath, startErrand, lookAtViewer, TILE, SITTING_OFFSET_PX } from "./motion.js";

const POLL_MS = 1800;
const WALK_MS = 50;
const SHOW_WIRES = false;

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
/** One line for the wall board: what is happening now, else what comes next. */
function currentStepText(progress) {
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
    this.viewMode = "studio"; // "studio" | "graph"
    this.replayMode = "live"; // "live" | "brief" | "talk"
    this.filter = "all";
    this.focusedMember = null;
    this.stepsOpen = false;
    this.agentMenuOpen = false;
    this.swarmMenuOpen = false;
    this.showOlderSwarms = false;
    this.targetMenuOpen = false;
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
    this.composerTarget = "all";
    this.confirmKill = null;
    this.busyAction = null;
    this.lastError = null;
    this.widthPt = STAGE_W;
    this.polling = false;
    this.shownPeek = null;
    this.feedScroll = ScrollHandle.new();
    this.actors = new Map();
    this.pinned = null;
    this.ctxKey = "";
    this.heightPt = 0;
    this.feedKey = "";
    this.lastWalk = Date.now();

    this.composerInput = InputState.new({ placeholder: "Message the team…" });
    this.composerInput.on("submit", (_e, cx) => this.sendBoardPost(cx));
    this.spawnNameInput = InputState.new({ placeholder: "worker name (e.g. api, ui, verifier)" });
    this.spawnBriefInput = InputState.new({ placeholder: "Assignment brief and done criteria..." });
    this.spawnBriefInput.on("submit", (_e, cx) => this.submitSpawn(cx));
    this.newTitleInput = InputState.new({ placeholder: "Swarm title (e.g. Auth refactor)" });
    this.newGoalInput = InputState.new({ placeholder: "Goal / acceptance criteria..." });
    this.newGoalInput.on("submit", (_e, cx) => this.submitNewSwarm(cx));

    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(POLL_MS, (cx) => this.tick(cx));
    cx.timer.every(WALK_MS, (cx) => this.walk(cx));
  }

  /** Scrolls the feed to its newest post when one arrives or the swarm/filter changes (oldest-first feed). */
  followFeed() {
    try {
      const st = buildStudioViewState(this.snapshot, this.uiOpts());
      const last = st.posts[st.posts.length - 1];
      const key = `${st.swarmId}|${this.filter}|${last ? last.seq : 0}`;
      if (key !== this.feedKey) {
        this.feedKey = key;
        if (st.posts.length) this.feedScroll.scroll_to_item(st.posts.length - 1);
      }
    } catch {}
  }

  /** Moves the pixel-office agents; only repaints when someone actually moved. */
  walk(cx) {
    const now = Date.now();
    const dt = Math.min(0.5, (now - this.lastWalk) / 1000);
    this.lastWalk = now;
    if (this.viewMode !== "studio" || !this.snapshot || checking()) return;
    if (this.walkSnap !== this.snapshot) {
      this.walkSnap = this.snapshot;
      this.walkNodes = buildStudioViewState(this.snapshot, this.uiOpts()).allNodes;
    }
    this.queueErrands();
    this.runErrands();
    if (stepActors(this.actors, this.walkNodes, dt)) cx.notify();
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
      if (post.from === "user" || post.kind === "brief") continue;
      if (now - (post.ts || now) > 90000) continue;
      const to = Array.isArray(post.to) ? post.to : [];
      const target = to.includes("all") ? "all" : to.find((t) => t !== post.from && this.actors.has(t));
      if (target) this.errandQueue.push({ from: post.from, to: target, at: now });
    }
    this.seenSeq = Math.max(this.seenSeq, top);
    if (this.errandQueue.length > 6) this.errandQueue.splice(0, this.errandQueue.length - 6);
  }

  runErrands() {
    if (!this.errandQueue?.length) return;
    const now = Date.now();
    this.errandQueue = this.errandQueue.filter((e) => {
      if (now - e.at > 15000 || !this.actors.has(e.from)) return false;
      return !startErrand(this.actors, e.from, e.to);
    });
  }

  swarmBin() {
    return `${appHome()}/bin/herdr-swarm`;
  }

  tick(cx) {
    const cmd = nextCommand();
    if (cmd) {
      if (cmd.startsWith("select:")) {
        this.pinSwarm(cmd.slice(7).trim() || null);
        this.filter = "all";
        this.focusedMember = null;
        this.confirmKill = null;
      }
      this.refresh(cx);
      return;
    }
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
    this.refresh(cx);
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
    if (key !== this.ctxKey) {
      this.ctxKey = key;
      this.selectedSwarmId = this.pinned?.key === key ? this.pinned.id : null;
      this.filter = "all";
      this.focusedMember = null;
      this.confirmKill = null;
      this.feedKey = "";
    }
    this.polling = true;
    const args = ["studio", this.selectedSwarmId || "-", c.cwd || "-", c.terminal || "-"];
    cx.spawn(async (cx) => {
      try {
        const res = await exec(this.swarmBin(), args, { timeout: 8000 });
        if (res.code === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          this.snapshot = parsed;
          this.followFeed();

          this.lastError = null;
        } else if (res.stderr) {
          this.lastError = res.stderr.trim().split("\n")[0];
        }
      } catch (e) {
        this.lastError = e?.message || "Could not load swarm status";
      } finally {
        this.polling = false;
        cx.notify();
      }
    });
  }

  runSwarmCall(tool, payload, label, cx, onDone = null) {
    this.runSwarmArgs(["call", tool, JSON.stringify(payload)], label, cx, onDone);
  }

  runSwarmArgs(args, label, cx, onDone = null) {
    if (this.busyAction || checking()) return;
    this.busyAction = label;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(this.swarmBin(), args, { timeout: 65000 });
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        if (res.code !== 0 || parsed?.ok === false) {
          const msg = parsed?.error || res.stderr?.trim() || `exit ${res.code}`;
          notify({ title: `Swarm: ${label} failed`, body: msg, level: "warning" });
          this.lastError = msg;
        } else {
          this.lastError = null;
          if (onDone) onDone(parsed?.data ?? parsed);
        }
      } catch (e) {
        notify({ title: `Swarm: ${label} failed`, body: e?.message || String(e), level: "warning" });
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
        notify({ title: "Swarm: Open Chat failed", body: e?.message || String(e), level: "warning" });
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

  sendBoardPost(cx) {
    const raw = this.composerInput.value().trim();
    const st = buildStudioViewState(this.snapshot, this.uiOpts());
    if (!raw || st.empty || !st.canPost) return;
    const prefix = this.composerTarget && this.composerTarget !== "all" && !raw.includes(`@${this.composerTarget}`)
      ? `@${this.composerTarget} `
      : this.composerTarget === "all" && !/@[a-z0-9]/i.test(raw)
        ? "@all "
        : "";
    const text = `${prefix}${raw}`;
    this.composerInput.set_value("");
    if (st.readOnly) this.runSwarmArgs(["post-native", st.swarmId, text], "Post", cx);
    else this.runSwarmCall("swarm_post", { swarm_id: st.swarmId, from: "coordinator", text }, "Post", cx);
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
      notify({ title: "Enter a swarm title", level: "warning" });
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
      "Create swarm",
      cx,
      (data) => {
        this.newTitleInput.set_value("");
        this.newGoalInput.set_value("");
        this.newSwarmOpen = false;
        if (data?.swarmId) this.pinSwarm(data.swarmId);
        this.spawnOpen = true;
        notify({ title: `Created swarm "${title}"`, level: "success" });
      },
    );
  }

  switchWorker(swarmId, name, targetProvider, cx) {
    this.runSwarmCall(
      "swarm_switch",
      { swarm_id: swarmId, name, provider: targetProvider || "auto", reason: "Switched from Swarm Studio" },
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
        .child(this.pill("view-graph", "Graph", this.viewMode === "graph", p, (cx) => { this.viewMode = "graph"; cx.notify(); }, { small: true }))))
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
        this.runSwarmArgs(["archive-finished"], "Clear finished swarms", cx, () => notify({ title: "Finished swarms archived", level: "success" }));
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

  renderStudioStage(st, p) {
    // Fill the width; when that would be taller than ~42% of the panel, crop up to 12% off the room
    // (more top than bottom) and, only if still too tall, shrink.
    const CROP = 0.88;
    let scale = Math.max(300, Math.min(STAGE_W * 3, Math.round(this.widthPt))) / STAGE_W;
    const maxH = this.heightPt ? Math.max(260, Math.round(this.heightPt * 0.42)) : Infinity;
    if (STAGE_H * scale * CROP > maxH) scale = Math.max(300 / STAGE_W, maxH / (STAGE_H * CROP));
    const stageW = Math.round(STAGE_W * scale);
    const fullH = Math.round(STAGE_H * scale);
    const stageH = Math.min(fullH, Math.max(maxH, Math.round(fullH * CROP)));
    const oy = Math.round((fullH - stageH) * 0.6);
    const sx = (v) => Math.round(v * scale);

    const nodes = st.allNodes.filter((n) => n.bay);
    const focusedName = st.focused?.name;

    const wireEls = [];
    for (const w of st.wires) {
      w.segments.forEach((seg, si) => {
        wireEls.push(
          div().id(`${w.id}-s${si}`).absolute()
            .left(sx(seg.left)).top(sx(seg.top))
            .w(Math.max(2, sx(seg.width))).h(Math.max(2, sx(seg.height)))
            .bg(hexAlpha(w.color, 0.85)).rounded(1),
        );
      });
      wireEls.push(
        div().id(`${w.id}-badge`).absolute()
          .left(sx(w.badge.left)).top(sx(w.badge.top))
          .px(4).py(1).rounded(4)
          .bg("#0e1017ee").border_1().border_color(hexAlpha(w.color, 0.8))
          .text_size(9).font_semibold().text_color(w.color)
          .child(w.badge.text),
      );
    }

    // Pixel Agents depth sort: furniture and agents are drawables ordered by zY, so a chair back or a desk
    // edge hides the lower body of whoever sits behind it. Bubbles and name tags float above everything.
    const k = (TILE / 16) * scale; // stage px per art pixel (the room is 16 px per tile)
    const unitToArt = 16 / TILE;
    const drawables = OFFICE.furniture.map((f, i) => ({
      z: f.zY,
      el: image(`mods/swarm/assets/office/${f.file}`).absolute().left(Math.round(f.x * k)).top(Math.round(f.y * k) - oy).w(Math.round(f.w * k)).h(Math.round(f.h * k)),
    }));
    const labelEls = [];
    for (const n of nodes) {
      const sel = focusedName === n.name;
      const act = this.actors.get(n.name);
      const charW = Math.round(16 * k);
      const charH = Math.round(32 * k);
      const pose = act ? poseOf(act) : { dir: "d", frame: 1 };
      const sit = act?.state === "type" ? OFFICE.sittingOffsetPx : 0;
      const charIdx = /char-(\d)/.exec(n.bay.sprite)?.[1] ?? "0";
      const axArt = act ? act.x * unitToArt : n.bay.x * unitToArt;
      const ayArt = act ? act.y * unitToArt : n.bay.y * unitToArt;
      const bx = Math.round(axArt * k);
      // PA: anchored at the bottom centre of the tile centre (plus the sitting offset); depth = tile bottom.
      const spriteTop = Math.round((ayArt + sit) * k) - charH;
      const walking = act?.state === "walk";
      const er = act?.errand;
      const bubbleText = er
        ? (er.phase === "talk" ? `→ ${er.label}` : er.phase === "go" ? `to ${er.label}` : "back to desk")
        : walking ? (n.status === "done" ? "done" : "walking")
        : (n.status === "working" || !n.lastAge ? n.bubble : `${n.bubble} · ${n.lastAge}`);
      drawables.push({
        z: ayArt + 8 + OFFICE.charZYOffset,
        el: div().id(`spr-${n.name}`).absolute().left(bx - Math.round(charW / 2)).top(spriteTop - oy).w(charW).h(charH)
          .when(n.status === "done", (el) => el.opacity(0.72))
          .child(image(spritePath(charIdx, pose.dir, pose.frame)).w(charW).h(charH)),
      });
      const wrapW = 110;
      labelEls.push(div().id(`bay-${n.name}`).absolute().left(bx - wrapW / 2).top(spriteTop - 20 - oy).w(wrapW).cursor_pointer()
        .on_click((_e, cx) => {
          const again = this.focusedMember === n.name && this.filter === n.name;
          this.focusedMember = n.name;
          this.filter = n.name;
          this.confirmKill = null;
          lookAtViewer(this.actors, n.name);
          if (again && (n.terminal || n.conversationId)) this.openMemberChat(n, cx);
          cx.notify();
        })
        .when(n.status === "done", (el) => el.opacity(0.72))
        .child(v_flex().items_center().gap(2)
          // Paper bubble (Atelier Variant E): cream paper, walnut border; fixed 16 high so the sprite lines up under it
          .child(h_flex().h(16).px(6).gap(4).items_center()
            .bg("#f6ead0").border_1().border_color(sel ? n.providerMeta.color : "#6e4a2f")
            .child(div().w(5).h(5).rounded_full().bg(n.statusColor))
            .child(div().text_size(9.5).font_semibold().text_color("#3f2a1e").child(bubbleText))
            .child(div().text_size(8).font_semibold().text_color(n.providerMeta.color).child(n.providerMeta.short)))
          // The sprite itself is a depth-sorted drawable; this spacer keeps the name tag under it
          .child(div().w(charW).h(charH))
          // Name tag
          .child(h_flex().gap(4).items_center().px(5).py(2).rounded(4).bg(sel ? n.providerMeta.color : "#0d1018dd")
            .text_size(9.5).font_semibold().text_color(sel ? "#090b10" : "#e4e4e7")
            .child(image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(11).flex_none())
            .child(n.isCoordinator ? "Coordinator" : n.displayName))));
    }
    drawables.sort((a, b) => a.z - b.z);
    const sortedEls = drawables.map((d) => d.el);

    const emptySlot = !st.readOnly ? st.emptyBays[0] : null;
    const progress = st.progress;

    return div().id("studio-stage-wrap").w_full().flex().justify_center().bg("#0a0c12").border_b(1).border_color(p.border)
      .child(div().id("studio-stage").relative().w(stageW).h(stageH).overflow_hidden()
        .child(image("mods/swarm/assets/office/base.png").absolute().left(0).top(-oy).w(stageW).h(fullH))
        // Back-Wall Progress Board
        // Back-Wall Progress Board: click opens the full plan as a popover anchored to the board.
        .child(div().absolute().left(sx(160)).top(sx(10)).w(sx(190)).child(this.renderPlanPopover(st, p, progress)))
        // Routing wires are anchored to the old fixed bays; agents now walk between seats, so they stay hidden.
        .children(SHOW_WIRES ? wireEls : [])
        // Placed agent sprites
        .children(sortedEls)
        // Lofi lighting: warm lamp pools, window glow and a vignette, above the agents and below the labels.
        .when(Boolean(OFFICE.light), (el) => el.child(image(`mods/swarm/assets/office/${OFFICE.light}`).absolute().left(0).top(-oy).w(stageW).h(fullH)))
        .children(labelEls)
        // First open bay "+ Spawn" affordance
        .when(Boolean(emptySlot), (el) =>
          el.child(div().id("empty-bay-spawn").absolute().left(sx(emptySlot.x)).top(sx(emptySlot.y + 8) - oy)
            .px(7).py(4).rounded(6).cursor_pointer()
            .bg("#0d1018cc").border_1().border_color("#3f475a")
            .text_size(10).font_medium().text_color("#cbd5e1")
            .hover((s) => s.border_color(p.accent).text_color("#ffffff"))
            .on_click((_e, cx) => { this.spawnOpen = true; cx.notify(); })
            .child("+ Spawn Bay")))
        // Overflow badge if > 5 workers
        .when(st.overflowCount > 0, (el) =>
          el.child(div().absolute().right(8).top(8).px(6).py(2).rounded(5).bg("#0d1018dd").border_1().border_color(p.border)
            .text_size(10).text_color("#cbd5e1").child(`+${st.overflowCount} more`)))
    );
  }

  renderGraphStage(st, p) {
    const stageW = Math.max(300, Math.min(STAGE_W * 3, Math.round(this.widthPt)));
    const scale = stageW / STAGE_W;
    const stageH = Math.round(STAGE_H * scale);
    const sx = (v) => Math.round(v * scale);
    const focusedName = st.focused?.name;

    const links = st.workers.map((w, i) => {
      const c = st.coordinator.graphPos;
      const x1 = sx(c.x + 26);
      const y1 = sx(c.y);
      const x2 = sx(w.graphPos.x - 26);
      const y2 = sx(w.graphPos.y);
      const midX = Math.round((x1 + x2) / 2);
      return [
        div().id(`glink-a-${i}`).absolute().left(Math.min(x1, midX)).top(y1).w(Math.max(2, Math.abs(midX - x1))).h(2).bg(hexAlpha(w.providerMeta.color, 0.45)),
        div().id(`glink-b-${i}`).absolute().left(midX).top(Math.min(y1, y2)).w(2).h(Math.max(2, Math.abs(y2 - y1))).bg(hexAlpha(w.providerMeta.color, 0.45)),
        div().id(`glink-c-${i}`).absolute().left(Math.min(midX, x2)).top(y2).w(Math.max(2, Math.abs(x2 - midX))).h(2).bg(hexAlpha(w.providerMeta.color, 0.45)),
      ];
    }).flat();

    const cards = st.allNodes.map((n) => {
      const sel = focusedName === n.name;
      return div().id(`gnode-${n.name}`).absolute()
        .left(sx(n.graphPos.x) - 52).top(sx(n.graphPos.y) - 22)
        .w(104).px(7).py(5).rounded(8).cursor_pointer()
        .bg(sel ? hexAlpha(n.providerMeta.color, 0.18) : "#131620ee")
        .border_1().border_color(sel ? n.providerMeta.color : hexAlpha(n.providerMeta.color, 0.45))
        .on_click((_e, cx) => { this.focusedMember = n.name; this.confirmKill = null; cx.notify(); })
        .child(v_flex().gap(2)
          .child(h_flex().gap(4).items_center()
            .child(div().w(6).h(6).rounded_full().bg(n.statusColor))
            .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color("#f4f4f5").child(n.displayName))
            .child(div().text_size(9).font_semibold().text_color(n.providerMeta.color).child(n.providerMeta.short)))
          .child(div().text_size(9.5).text_color("#94a3b8").truncate().child(`${n.role} · ${n.bubble}`)));
    });

    return div().id("graph-stage-wrap").w_full().flex().justify_center().bg("#0c0e14").border_b(1).border_color(p.border)
      .child(div().id("graph-stage").relative().w(stageW).h(stageH).overflow_hidden()
        .children(links)
        .children(cards));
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
    const trigger = div().id("back-wall-board").w_full().px(8).py(5).rounded(6).cursor_pointer()
      .bg("#12151fee").border_1().border_color(this.stepsOpen ? p.accent : "#384152")
      .hover((h) => h.border_color(p.accent))
      .child(v_flex().gap(4)
        .child(h_flex().items_center().justify_between()
          .child(div().text_size(9.5).font_semibold().text_color("#cbd5e1").child("PLAN \u25be"))
          .child(div().text_size(9.5).font_semibold().text_color(allDone ? "#34d399" : "#cbd5e1").child(pr.totalCount ? `${pr.doneCount} of ${pr.totalCount} done` : "no steps yet")))
        .child(h_flex().w_full().h(5).gap(2)
          .children((pr.steps.length ? pr.steps : [{ status: "pending" }]).map((stp, i) =>
            div().id(`seg-${i}`).flex_1().h_full().rounded(2).bg(stepColor(stp.status, p)))))
        .child(div().text_size(9.5).text_color("#94a3b8").truncate().child(currentStepText(pr))));
    const card = v_flex().id("steps-drawer").w(300).p(10).gap(8).rounded(12).bg(p.surface).border_1().border_color(hexAlpha(p.border, 0.9)).shadow_lg()
      .child(h_flex().items_center().gap(8)
        .child(div().text_size(13).font_semibold().text_color(p.fg).child("Plan"))
        .child(div().text_size(11.5).text_color(p.dim).child(pr.totalCount ? `${pr.doneCount} of ${pr.totalCount} done \u00b7 ${pr.pct}%` : "no steps yet")))
      .child(h_flex().w_full().h(5).gap(2)
        .children((pr.steps.length ? pr.steps : [{ status: "pending" }]).map((stp, i) => div().id(`dseg-${i}`).flex_1().h_full().rounded(2).bg(stepColor(stp.status, p)))))
      .children(rows);
    return Popover.new("plan-popover").anchor("top_left").open(this.stepsOpen)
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
      this.filter = name;
      this.focusedMember = name === "all" ? null : name;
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
    const vdiv = () => div().w(1).h_full().flex_none().bg(p.border);
    // One control: pick who (Everyone or an agent), and the same pill carries that agent's status, model and actions.
    const barOf = (segments) => v_flex().w_full().flex_none().bg(p.bg).border_b(1).border_color(p.border)
      .child(h_flex().id("swarm-filter-bar").w_full().flex_none().px(10).py(8).gap(6).items_center().flex_wrap()
        .child(h_flex().id("swarm-actions-pill").h(28).rounded(8).border_1().border_color(p.border).bg(p.surface).items_center().overflow_hidden().children(segments))
        .child(div().flex_1())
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
        mrow("act-newtask", null, "Give it a new task", "", p.fg, (cx) => { this.composerTarget = f.name; closeMenu(cx); }),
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
      .child(div().child(f.model || f.providerMeta.label))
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
    const crew = st.allNodes.filter((n) => !n.isCoordinator);
    if (crew.length && crew.every((n) => n.status === "done") && !st.readOnly) {
      const lines = crew.map((n) => {
        const l = n.landing;
        const state = !l ? "no worktree" : l.dirty ? "uncommitted changes" : l.ahead > 0 && !l.merged ? `${l.ahead} unmerged commit${l.ahead === 1 ? "" : "s"}` : "merged";
        return { n, state, ok: !l || (!l.dirty && (l.ahead === 0 || l.merged)) };
      });
      const clean = lines.every((x) => x.ok);
      cards.push(div().id("wrap-up").w_full().flex_none().px(10).pt(6).child(
        v_flex().w_full().px(10).py(8).gap(6).rounded(12).bg(p.card).border_1().border_color(hexAlpha("#34d399", 0.4)).shadow_sm()
          .child(h_flex().gap(7).items_center()
            .child(div().text_size(12.5).font_semibold().text_color(p.fg).child("Everyone is done"))
            .child(div().flex_1().text_size(11.5).text_color(p.dim).child(clean ? "All work is merged" : "Some work is not merged yet")))
          .children(lines.map(({ n, state, ok }) => h_flex().gap(7).items_center()
            .child(image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(13).flex_none())
            .child(div().text_size(11.5).text_color(p.fg).child(n.displayName))
            .child(div().flex_1())
            .child(div().text_size(11.5).text_color(ok ? "#34d399" : "#fbbf24").child(state))))
          .child(h_flex().gap(6).justify_end()
            .child(this.pill("wrapup-stop", clean ? "Stop everyone and clean up" : "Stop everyone", true, p,
              (cx) => this.runSwarmCall("swarm_kill", { swarm_id: st.swarmId, name: "all" }, "Wrap up", cx, () => notify({ title: "Swarm wrapped up", level: "success" })), { color: "#34d399" })))));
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
                    .on_click((_e, cx) => { this.filter = t; this.focusedMember = t; cx.notify(); })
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

    return v_flex().id("swarm-board-feed").flex_1().min_h(0).w_full()
      .overflow_y_scrollbar().track_scroll(this.feedScroll)
      .children(items);
  }

  renderComposer(st, p) {
    if (!st.canPost) return null;
    const targets = ["all", ...st.workers.map((w) => w.name)];
    const curTarget = targets.includes(this.composerTarget) ? this.composerTarget : "all";
    const nodeOf = (name) => st.allNodes.find((n) => n.name === name) || null;
    const iconFor = (name) => {
      const n = nodeOf(name);
      return n
        ? image(`mods/swarm/assets/icons/${n.providerMeta.id}.svg`).size(14).flex_none()
        : svg("mods/swarm/swarm.svg").size(14).flex_none().text_color(p.muted);
    };
    const choose = (name) => (cx) => { this.composerTarget = name; this.targetMenuOpen = false; cx.notify(); };
    const row = (name) => {
      const active = name === curTarget;
      const n = nodeOf(name);
      return h_flex().id(`to-${name}`).w_full().h(30).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .bg(active ? p.raised : p.surface).text_size(12).text_color(active ? p.fg : p.muted)
        .hover((h) => h.bg(p.raised).text_color(p.fg))
        .on_click((_e, cx) => choose(name)(cx))
        .child(iconFor(name))
        .child(div().flex_1().min_w(0).truncate().child(name === "all" ? "Everyone" : `@${name}`))
        .child(div().text_size(10.5).text_color(p.dim).child(n ? n.providerMeta.label : "wakes all"))
        .child(div().w(12).text_color(p.accent).child(active ? "✓" : ""));
    };
    const tint = nodeOf(curTarget)?.providerMeta.color || null;
    const trigger = h_flex().id("comp-target").h(26).px(9).gap(6).items_center().cursor_pointer()
      .bg(tint ? hexAlpha(tint, 0.12) : p.card)
      .text_size(12).font_medium().text_color(tint || p.fg)
      .hover((h) => h.bg(tint ? hexAlpha(tint, 0.2) : p.raised))
      .child(iconFor(curTarget))
      .child(curTarget === "all" ? "Everyone" : `@${curTarget}`)
      .child(div().text_size(9).text_color(p.dim).child("▾"));
    const menu = v_flex().id("to-menu").w(250).p(4).gap(1).rounded(8).bg(p.surface).border_1().border_color(p.border).shadow_lg()
      .children(targets.map(row));
    const picker = Popover.new("to-popover").anchor("bottom_left").open(this.targetMenuOpen)
      .on_open_change((open, cx) => { this.targetMenuOpen = open; cx.notify(); })
      .trigger(trigger).content(menu);
    // Split pill: a fixed "To" segment and the recipient segment that opens the menu.
    const splitPill = h_flex().h(28).rounded(10).border_1().border_color(hexAlpha(p.border, 0.9)).bg(p.card).items_center().overflow_hidden()
      .child(div().h_full().px(9).flex().items_center().bg(hexAlpha(p.fg, 0.05)).text_size(11.5).text_color(p.dim).child("To"))
      .child(div().w(1).h_full().bg(p.border))
      .child(picker);
    const hasText = this.composerInput.value().trim().length > 0 && !this.busyAction;
    // Same anatomy as the chat's composer: rounded 20 card, input on top, one 34px footer row,
    // a 32px rounded-10 send button that turns solid once there is text.
    const sendBtn = h_flex().id("comp-send").flex_none().w(32).h(32).rounded(10).items_center().justify_center()
      .bg(hasText ? p.solid : hexAlpha(p.fg, 0.08)).text_color(hasText ? p.solidFg : p.dim)
      .when(hasText, (el) => el.cursor_pointer().hover((h) => h.opacity(0.88)))
      .on_click((_e, cx) => this.sendBoardPost(cx))
      .child(this.busyAction ? div().text_size(13).child("…") : svg("mods/swarm/assets/icons/arrow-up.svg").size(15).flex_none());
    return div().id("swarm-composer").w_full().flex_none().px(10).pt(8).pb(10).bg(p.bg)
      .child(v_flex().w_full().rounded(20).px(10).pt(12).pb(10).gap(6).border_1().border_color(hexAlpha(p.border, 0.9)).bg(p.card).shadow_sm()
        .child(Input.new(this.composerInput).w_full().h(30).px(4).text_size(13.5))
        .child(h_flex().w_full().h(34).gap(8).items_center()
          .child(splitPill)
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(p.dim)
            .child(curTarget === "all" ? "Wakes everyone" : `Wakes @${curTarget}`))
          .child(sendBtn)));
  }

  renderEmpty(st, p) {
    const avail = st.availableProviders.length ? st.availableProviders.map((id) => providerMeta(id).label).join(", ") : "Detecting providers…";
    return v_flex().id("swarm-empty").flex_1().min_h(0).w_full().p(16).gap(12).items_center().justify_center()
      .child(div().w(44).h(44).rounded(12).bg(hexAlpha(p.accent, 0.14)).border_1().border_color(hexAlpha(p.accent, 0.3))
        .flex().items_center().justify_center()
        .child(svg("mods/swarm/swarm.svg").size(22).text_color(p.accent)))
      .child(div().text_size(14).font_semibold().text_color(p.fg).child("No active swarm in this workspace"))
      .child(div().max_w(320).text_size(12).text_color(p.muted).child(`Start a cross-provider team with /team in any chat, or create one right here. Installed: ${avail}.`))
      .when(!this.newSwarmOpen, (el) =>
        el.child(this.pill("empty-new-swarm", "+ New Swarm Here", true, p, (cx) => { this.newSwarmOpen = true; cx.notify(); }, { color: "#34d399" })))
      .when(this.newSwarmOpen, (el) =>
        el.child(v_flex().w_full().max_w(360).p(12).gap(8).rounded(10).bg(p.surface).border_1().border_color(p.border)
          .child(Input.new(this.newTitleInput).h(30).px(8).rounded(6).border_1().border_color(p.border).bg(p.bg).text_size(12))
          .child(Input.new(this.newGoalInput).h(30).px(8).rounded(6).border_1().border_color(p.border).bg(p.bg).text_size(12))
          .child(h_flex().gap(6).justify_end()
            .child(this.pill("new-cancel", "Cancel", false, p, (cx) => { this.newSwarmOpen = false; cx.notify(); }, { small: true }))
            .child(this.pill("new-create", "Create Swarm", true, p, (cx) => this.submitNewSwarm(cx), { color: "#34d399", small: true })))));
  }

  render(_cx) {
    const t = theme();
    const p = this.palette(t);
    const st = buildStudioViewState(this.snapshot, this.uiOpts());
    const alert = this.renderAlert(st, p);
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
      .when(st.empty, (el) => el.child(this.renderEmpty(st, p)))
      .when(!st.empty, (el) => el
        .child(this.viewMode === "graph" ? this.renderGraphStage(st, p) : this.renderStudioStage(st, p))
        .children(spawnDrawer ? [spawnDrawer] : [])
        .child(this.renderFilterBar(st, p))
        .child(this.renderBoardFeed(st, p))
        .children(this.renderNeedsYou(st, p))
        .children(composer ? [composer] : []));
  }
}
