// Swarm Studio: native GPUI Lo-fi pixel office and live multi-agent board for herdr-swarm.
// Pure render(cx): all background refreshes run on timers or click handlers, never inside render.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import {
  agents, appHome, checking, closeOverlay, exec, focused, nextCommand,
  notify, openOverlay, run, shared, spaces, terminals, theme,
} from "herdr";
import {
  STAGE_W, STAGE_H, buildStudioViewState, providerMeta,
} from "./view-state.js";
import { stepActors, poseOf, spritePath, TILE, SITTING_OFFSET_PX } from "./motion.js";

const POLL_MS = 1800;
const WALK_MS = 50;
const SHOW_WIRES = false;

function hexAlpha(hex, a) {
  if (typeof hex !== "string" || !hex.startsWith("#")) return hex;
  const h = hex.slice(1);
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
  const aa = Math.max(0, Math.min(255, Math.round(a * 255))).toString(16).padStart(2, "0");
  return `#${full}${aa}`;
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

    this.composerInput = InputState.new({ placeholder: "Message the board (@worker wakes them)..." });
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
    if (stepActors(this.actors, this.walkNodes, dt)) cx.notify();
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
    return { bg, surface, raised, border, fg, muted, dim, accent };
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
    const nextSwarm = (cx) => {
      if (!canCycle) return;
      const idx = st.swarms.findIndex((s) => s.swarmId === st.swarmId);
      const next = st.swarms[(idx + 1) % st.swarms.length];
      if (!next) return;
      this.pinSwarm(next.swarmId);
      this.filter = "all";
      this.focusedMember = null;
      this.confirmKill = null;
      cx.notify();
      this.refresh(cx);
    };

    const dots = st.stats.providers.map((pr, i) =>
      div().id(`hdr-prov-${pr.id}-${i}`).w(16).h(16).rounded_full().flex().items_center().justify_center()
        .bg(hexAlpha(pr.color, 0.2)).border_1().border_color(hexAlpha(pr.color, 0.7))
        .text_size(9).font_semibold().text_color(pr.color).child(pr.short));

    return h_flex().id("swarm-header").w_full().h(38).px(10).gap(6).items_center()
      .bg(p.bg).border_b(1).border_color(p.border)
      .child(h_flex().id("swarm-switcher").flex_1().min_w(0).gap(6).items_center()
        .when(canCycle, (el) => el.cursor_pointer().rounded(6).px(4).py(2).hover((s) => s.bg(p.raised)).on_click((_e, cx) => nextSwarm(cx)))
        .child(svg("mods/swarm/swarm.svg").size(13).flex_none().text_color(p.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(p.fg).child(st.title))
        .when(canCycle, (el) => el.child(div().flex_none().text_size(10).text_color(p.dim).child(`(${st.swarms.length})`))))
      .when(dots.length > 0, (el) => el.child(h_flex().gap(3).items_center().children(dots)))
      .when(st.readOnly && !st.canPost, (el) => el.child(div().px(6).py(2).rounded(5).bg(hexAlpha("#4d9cf6", 0.14)).border_1().border_color(hexAlpha("#4d9cf6", 0.4))
        .text_size(10).text_color("#4d9cf6").child("Read-only")))
      .when(!st.empty, (el) => el.child(h_flex().gap(2).p(2).rounded(7).bg(p.surface).border_1().border_color(p.border)
        .child(this.pill("view-studio", "Studio", this.viewMode === "studio", p, (cx) => { this.viewMode = "studio"; cx.notify(); }, { small: true }))
        .child(this.pill("view-graph", "Graph", this.viewMode === "graph", p, (cx) => { this.viewMode = "graph"; cx.notify(); }, { small: true }))))
      .when(!st.empty && !st.readOnly, (el) => el.child(this.pill("hdr-spawn", "+ Bay", this.spawnOpen, p, (cx) => { this.spawnOpen = !this.spawnOpen; this.newSwarmOpen = false; cx.notify(); }, { small: true })))
      .child(this.pill("hdr-refresh", this.busyAction ? "…" : "↻", false, p, (cx) => this.refresh(cx), { small: true }));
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

    const agentEls = nodes.map((n) => {
      const sel = focusedName === n.name;
      const act = this.actors.get(n.name);
      // Pixel Agents sprite frame: 16x32 art on a 24.5 stage-unit tile, so 1.53 units per art pixel.
      const k = (TILE / 16) * scale;
      const charW = Math.round(16 * k);
      const charH = Math.round(32 * k);
      const pose = act ? poseOf(act) : { dir: "d", frame: 1 };
      const sitting = act?.state === "type" ? SITTING_OFFSET_PX * k : 0;
      const charIdx = /char-(\d)/.exec(n.bay.sprite)?.[1] ?? "0";
      const bx = Math.round(act ? act.x * scale : sx(n.bay.x));
      // Feet sit at the tile's centre (PA anchors the sprite 24 art px above it).
      const spriteTop = Math.round((act ? act.y * scale : sx(n.bay.y)) - 24 * k + sitting);
      const walking = act?.state === "walk";
      const wrapW = 110;
      return div().id(`bay-${n.name}`).absolute().left(bx - wrapW / 2).top(spriteTop - 20 - oy).w(wrapW).cursor_pointer()
        .on_click((_e, cx) => {
          const again = this.focusedMember === n.name;
          this.focusedMember = n.name;
          this.confirmKill = null;
          if (again && (n.terminal || n.conversationId)) this.openMemberChat(n, cx);
          cx.notify();
        })
        .child(v_flex().items_center().gap(2)
          // Paper bubble (Atelier Variant E): cream paper, walnut border; fixed 16 high so the sprite lines up under it
          .child(h_flex().h(16).px(6).gap(4).items_center()
            .bg("#f6ead0").border_1().border_color(sel ? n.providerMeta.color : "#6e4a2f")
            .child(div().w(5).h(5).rounded_full().bg(n.statusColor))
            .child(div().text_size(9.5).font_semibold().text_color("#3f2a1e").child(walking ? "walking" : (n.status === "working" || !n.lastAge ? n.bubble : `${n.bubble} · ${n.lastAge}`)))
            .child(div().text_size(8).font_semibold().text_color(n.providerMeta.color).child(n.providerMeta.short)))
          // Animated Pixel Agents frame (walk / type / seated), no ring box
          .child(image(spritePath(charIdx, pose.dir, pose.frame)).w(charW).h(charH))
          // Name tag
          .child(v_flex().items_center().px(5).py(1).rounded(4).bg(sel ? n.providerMeta.color : "#0d1018dd")
            .text_size(9.5).font_semibold().text_color(sel ? "#090b10" : "#e4e4e7")
            .child(n.isCoordinator ? "Coordinator" : n.displayName)
            .child(div().text_size(8.5).text_color(sel ? "#090b10" : n.providerMeta.color).child(n.providerMeta.label))));
    });

    const emptySlot = !st.readOnly ? st.emptyBays[0] : null;
    const progress = st.progress;

    return div().id("studio-stage-wrap").w_full().flex().justify_center().bg("#0a0c12").border_b(1).border_color(p.border)
      .child(div().id("studio-stage").relative().w(stageW).h(stageH).overflow_hidden()
        .child(image("mods/swarm/assets/swarm-studio-dusk.png").absolute().left(0).top(-oy).w(stageW).h(fullH))
        // Back-Wall Progress Board
        .child(div().id("back-wall-board").absolute().left(sx(144)).top(sx(10)).w(sx(202)).px(8).py(5).rounded(6).cursor_pointer()
          .bg("#12151fee").border_1().border_color(this.stepsOpen ? p.accent : "#384152")
          .hover((s) => s.border_color(p.accent))
          .on_click((_e, cx) => { this.stepsOpen = !this.stepsOpen; cx.notify(); })
          .child(v_flex().gap(3)
            .child(h_flex().items_center().justify_between()
              .child(div().text_size(9.5).font_semibold().text_color("#cbd5e1").child("PROGRESS BOARD"))
              .child(div().text_size(9.5).font_semibold().text_color("#34d399").child(`${progress.doneCount}/${progress.totalCount} · ${progress.pct}%`)))
            .child(div().w_full().h(4).rounded(2).bg("#1e2433").overflow_hidden()
              .child(div().h_full().w(Math.max(4, Math.round(((sx(184)) * progress.pct) / 100))).bg("#34d399").rounded(2)))))
        // Routing wires are anchored to the old fixed bays; agents now walk between seats, so they stay hidden.
        .children(SHOW_WIRES ? wireEls : [])
        // Placed agent sprites
        .children(agentEls)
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

  renderStepsDrawer(st, p) {
    if (!this.stepsOpen) return null;
    const rows = st.progress.steps.length
      ? st.progress.steps.map((step) => {
          const col = step.status === "done" ? "#34d399" : step.status === "working" ? "#60a5fa" : step.status === "blocked" ? "#fbbf24" : p.dim;
          const glyph = step.status === "done" ? "✓" : step.status === "working" ? "●" : step.status === "blocked" ? "!" : "○";
          return h_flex().id(`step-${step.id}`).px(8).py(4).gap(8).items_center().rounded(6).bg(p.bg)
            .child(div().w(14).text_size(11).font_semibold().text_color(col).child(glyph))
            .child(div().flex_1().min_w(0).text_size(11.5).text_color(p.fg).truncate().child(step.title))
            .when(Boolean(step.owner), (el) => el.child(div().text_size(10.5).text_color(p.muted).child(`@${step.owner}`)));
        })
      : [div().px(8).py(6).text_size(11.5).text_color(p.muted).child("No steps recorded yet. Spawn workers or post a plan to track progress.")];
    return v_flex().id("steps-drawer").w_full().p(8).gap(4).bg(p.surface).border_b(1).border_color(p.border)
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(11).font_semibold().text_color(p.muted).child(`PROGRESS STEPS (${st.progress.doneCount}/${st.progress.totalCount})`))
        .child(this.pill("steps-close", "Hide", false, p, (cx) => { this.stepsOpen = false; cx.notify(); }, { small: true })))
      .children(rows);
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

  renderFilterBar(st, p) {
    const chips = [
      this.pill("flt-all", `All (${st.posts.length})`, this.filter === "all", p, (cx) => { this.filter = "all"; cx.notify(); }, { small: true }),
      ...st.allNodes.map((n) =>
        this.pill(`flt-${n.name}`, this.agentLabel(n), this.focusedMember === n.name || this.filter === n.name, p, (cx) => {
          this.filter = this.filter === n.name ? "all" : n.name;
          this.focusedMember = n.name;
          this.confirmKill = null;
          cx.notify();
        }, { color: n.providerMeta.color, small: true })),
    ];
    // The focused member's actions sit at the end of the same row (no separate bar).
    const f = st.focused;
    const isConfirming = f && this.confirmKill === f.name;
    const actions = f ? [
      ...(f.canFocusChat ? [this.pill("act-chat", `Chat ${f.displayName}`, false, p, (cx) => this.openMemberChat(f, cx), { small: true })] : []),
      ...(f.canSwitch ? [this.pill("act-switch", `Switch → ${providerMeta(f.fallbackProvider).label}`, true, p, (cx) => this.switchWorker(st.swarmId, f.name, f.fallbackProvider, cx), { color: providerMeta(f.fallbackProvider).color, small: true })] : []),
      ...(f.canKill && !isConfirming ? [this.pill("act-kill", "Kill", false, p, (cx) => { this.confirmKill = f.name; cx.notify(); }, { color: "#f87171", small: true })] : []),
      ...(f.canKill && isConfirming ? [
        this.pill("act-kill-confirm", "Confirm Kill", true, p, (cx) => this.killWorker(st.swarmId, f.name, cx), { color: "#f87171", small: true }),
        this.pill("act-kill-cancel", "Cancel", false, p, (cx) => { this.confirmKill = null; cx.notify(); }, { small: true }),
      ] : []),
    ] : [];
    return h_flex().id("swarm-filter-bar").w_full().flex_none().px(10).py(6).gap(4).items_center().flex_wrap()
      .bg(p.bg).border_b(1).border_color(p.border)
      .children(chips)
      .child(div().flex_1())
      .children(actions)
      .child(this.pill("toggle-steps", `Steps ${st.progress.doneCount}/${st.progress.totalCount}`, this.stepsOpen, p, (cx) => { this.stepsOpen = !this.stepsOpen; cx.notify(); }, { color: "#34d399", small: true }));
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
    const items = st.posts.length
      ? st.posts.map((post, i) => {
          const sender = st.allNodes.find((n) => n.name === post.from);
          const sColor = sender?.providerMeta?.color || p.fg;
          const hi = i === last && Boolean(post.diff || post.tag === "done");
          return v_flex().id(`post-${post.seq}`).w_full().px(14).py(11).gap(5).cursor_pointer()
            .bg(hi ? hexAlpha("#5b9cf6", 0.07) : p.bg).border_b(1).border_color(p.border)
            .on_click((_e, cx) => {
              if (sender) this.focusedMember = sender.name;
              cx.notify();
            })
            .child(h_flex().gap(7).items_center()
              .child(div().text_size(10.5).text_color(p.dim).child(`#${post.seq}`))
              .child(div().text_size(12.5).font_semibold().text_color(sColor).child(`@${post.from}`))
              .when(post.to.length > 0, (el) => el
                .child(div().text_size(11).text_color(p.dim).child("→"))
                .children(post.to.slice(0, 3).map((t, ti) => {
                  const tn = st.allNodes.find((n) => n.name === t);
                  const tc = tn?.providerMeta?.color || "#8fb4ff";
                  return div().id(`post-${post.seq}-to-${ti}`).px(6).py(1).rounded(5).cursor_pointer()
                    .bg(hexAlpha(tc, 0.14)).text_size(11).text_color(tc)
                    .on_click((_e, cx) => { this.filter = t; this.focusedMember = t; cx.notify(); })
                    .child(`@${t}`);
                })))
              .child(div().flex_1())
              .child(div().text_size(11).text_color(p.dim).child(post.age)))
            .child(div().text_size(12.5).text_color(hi ? p.fg : p.muted).child(post.summary));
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
    const cycleTarget = (cx) => {
      const idx = targets.indexOf(curTarget);
      this.composerTarget = targets[(idx + 1) % targets.length] || "all";
      cx.notify();
    };
    return h_flex().id("swarm-composer").w_full().px(12).py(8).gap(8).items_center()
      .bg("#101218").border_t(1).border_color(p.border)
      .child(this.pill("comp-target", `To: @${curTarget}`, false, p, cycleTarget))
      .child(div().flex_1().min_w(0)
        .child(Input.new(this.composerInput).h(28).px(8).rounded(6).border_1().border_color(p.border).bg(p.surface).text_size(12)))
      .child(this.pill("comp-send", this.busyAction ? "…" : "Send", true, p, (cx) => this.sendBoardPost(cx), { color: p.accent }));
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
    const stepsDrawer = !st.empty ? this.renderStepsDrawer(st, p) : null;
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
        .children(stepsDrawer ? [stepsDrawer] : [])
        .children(spawnDrawer ? [spawnDrawer] : [])
        .child(this.renderFilterBar(st, p))
        .child(this.renderBoardFeed(st, p))
        .children(composer ? [composer] : []));
  }
}
