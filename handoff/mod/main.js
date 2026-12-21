import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, hc, home, knownAgents, notify, openOverlay, panes, props, readTextFile, run, setShared, shared, spaces, terminals, theme } from "herdr";
import { devlog } from "./devlog.js";
const log = devlog("handoff");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload

const MODES = ["reviewer", "worktree", "split"];
const PARTNERS = [["codex-coworker", "Codex"], ["agy-coworker", "Antigravity"], ["claude-coworker", "Claude"]];
const CHAT_TARGETS = [["agy", "Chat → Antigravity", "agy"], ["codex", "Chat → Codex", "codex"], ["claude", "Chat → Claude", "claude"]];
const STAGE_TTL_MS = 10 * 60 * 1000;
const CHAT_PROVIDERS = new Set(["pi", "claude", "codex", "agy", "omp", "devin"]);
const TUI_AGENTS = { pi: "pi", claude: "claude", "claude-code": "claude", codex: "codex", agy: "agy", antigravity: "agy", omp: "omp", "oh-my-pi": "omp", devin: "devin" };
const hexId = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
function resolveChatProvider(term, data, chosen) {
  const override = typeof chosen === "string" ? chosen.toLowerCase() : (chosen?.key || "").toLowerCase();
  if (CHAT_PROVIDERS.has(override)) return override;
  const raw = (data?.provider || term?.agent || term?.program?.key || "").toLowerCase();
  if (CHAT_PROVIDERS.has(raw)) return raw;
  if (raw.includes("antigravity")) return "agy";
  if (raw.includes("codex")) return "codex";
  if (raw.includes("claude")) return "claude";
  return "claude";
}
const agentIcon = (a, color) => {
  if (a?.icon && !a.tint) return image(a.icon).size(13).flex_none();
  return svg(a?.icon || "icons/agent.svg").size(13).flex_none().text_color(color);
};

export default class HandoffMenu extends View {
  init(_props, cx) {
    this.agents = [];
    this.mode = "reviewer";
    this.busy = "";
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    log("init", { loaded: LOADED });
    log.watchGaps(cx);
    cx.spawn(async (cx) => {
      try { this.agents = (await knownAgents({ on: this.ctx().machine })).filter((a) => a.installed); } catch (e) { log.error("knownAgents", e); }
      try { cx.notify(); } catch {}
    });
  }

  ctx() {
    const foc = focused(), all = terminals(), space = spaces().find((s) => s.active);
    const addr = foc?.terminal || foc?.agent || foc?.shown || null;
    const term = addr ? all.find((t) => t.address === addr) ?? null : null;
    const folder = foc?.cwd || term?.cwd || space?.folder || home();
    const kids = all.filter((t) => t.state === "live" && (term ? t.parent === term.address : t.template?.endsWith("-coworker")));
    return { foc, term, folder, machine: space?.machine ?? null, kids, all };
  }

  async resolveSessionRef(term, folder) {
    const labeled = term?.labels?.["revive.transcript"] || term?.labels?.["revive.session"];
    if (labeled) return { ref: labeled, cwd: folder };
    const agentKey = [term?.program?.key, term?.app, term?.status?.app, term?.agent]
      .map((a) => TUI_AGENTS[String(a || "").toLowerCase()]).find(Boolean);
    if (term?.address && agentKey) {
      try {
        const cfgText = await readTextFile(`${appHome()}/mods/chat/config.json`);
        const cfg = JSON.parse(cfgText || "{}");
        const g = await hc(["get", term.address, "--json"]);
        if (cfg.host && g.code === 0) {
          const info = JSON.parse(g.stdout);
          const tuiCwd = info.foreground?.cwd || folder;
          const terminal = { pid: info.pid, argv: info.argv, foreground: info.foreground && { pid: info.foreground.pid, argv: info.foreground.argv } };
          const label = term.labels?.["herdr-chat.session"] || term.labels?.["revive.session"] || "";
          const args = ["tui-session", "--provider", agentKey, "--terminal", JSON.stringify(terminal), "--cwd", tuiCwd, ...(label ? ["--label", label] : [])];
          const [cmd, rest] = /\.mjs$/.test(cfg.host) ? [cfg.node || "node", [cfg.host, ...args]] : [cfg.host, args];
          const r = await exec(cmd, rest);
          if (r.code === 0) {
            const found = JSON.parse(r.stdout);
            if (found?.session) return { ref: found.session, cwd: tuiCwd };
          }
        }
      } catch {}
    }
    const ag = (term?.agent || term?.program?.key || "").toLowerCase();
    const slug = folder.replace(/[^A-Za-z0-9]/g, "-");
    let cmd = 'ls -t "$1/.claude/projects/$2"/*.jsonl 2>/dev/null | head -n 1';
    if (ag.includes("agy") || ag.includes("antigravity")) {
      cmd = 'ls -t "$1/.gemini/antigravity-cli/brain"/*/.system_generated/logs/transcript*.jsonl 2>/dev/null | head -n 1';
    } else if (ag.includes("codex")) {
      cmd = 'ls -t "$1/.codex/sessions"/*/*/*/*.jsonl "$1/.codex/sessions"/*.jsonl 2>/dev/null | head -n 1';
    }
    try {
      const r = await exec("sh", ["-c", cmd, "sh", home(), slug]);
      return { ref: r.code === 0 ? r.stdout.trim() : "", cwd: folder };
    } catch { return { ref: "", cwd: folder }; }
  }

  async findSessionRef(term, folder) {
    return (await this.resolveSessionRef(term, folder)).ref;
  }

  handoff(cx, kind, agent) {
    if (this.busy) return;
    const { foc, term, folder } = this.ctx(), overlay = props()?.overlay;
    this.busy = "Building checkpoint…";
    cx.notify();
    cx.spawn(async (cx) => {
      let closed = false;
      try {
        const { ref, cwd } = await this.resolveSessionRef(term, folder);
        if (!ref) { notify({ title: "No session transcript found", body: cwd, level: "warning" }); return; }
        const args = [ref, "--cwd", cwd, "--json", ...(term?.address ? ["--parent", term.address] : [])];
        const res = await exec(`${appHome()}/bin/herdr-handoff`, args);
        if (res.code !== 0) { notify({ title: "Handoff failed", body: res.stderr || res.stdout, level: "error" }); return; }
        const data = JSON.parse(res.stdout);
        const targetFolder = typeof data.cwd === "string" && data.cwd ? data.cwd : cwd;
        if (kind === "agent") {
          let argv = [...agent.run];
          if (agent.key === "codex" && !argv.includes("--no-daemon")) argv.push("--no-daemon");
          if ((agent.key === "agy" || agent.key === "antigravity") && !argv.includes("-i") && !argv.includes("--prompt-interactive")) argv.push("-i");
          run("tab.new", { space: foc?.space, folder: targetFolder, argv, task: data.checkpoint });
        } else if (kind === "chat") {
          cx.write_to_clipboard(data.checkpoint);
          const chat = `c-${hexId(8)}`;
          const now = Date.now();
          const prev = shared("herdr-chat.stage");
          const pending = (Array.isArray(prev) ? prev : prev && typeof prev === "object" ? (Array.isArray(prev.items) ? prev.items : [prev]) : [])
            .filter((x) => x && typeof x === "object" && !x.consumed && (!x.at || now - x.at < STAGE_TTL_MS));
          setShared("herdr-chat.stage", [
            ...pending.slice(-15),
            { id: `handoff-${now}-${hexId(6)}`, chat, source: "handoff", text: data.checkpoint, images: [], focus: true, at: now },
          ]);
          const targetProvider = resolveChatProvider(term, data, agent);
          run("tab.new", {
            ...(foc?.space ? { space: foc.space } : {}),
            name: targetProvider,
            mod: "chat",
            props: { chat, provider: targetProvider, ...(targetFolder ? { cwd: targetFolder } : {}) },
          });
          notify({ title: `Opened herdr-chat (${targetProvider}) with checkpoint`, body: data.transcriptPath, level: "success" });
        } else {
          cx.write_to_clipboard(data.checkpoint);
          notify({ title: "Checkpoint copied", body: data.transcriptPath, level: "success" });
        }
        if (overlay) { closed = true; closeOverlay(overlay); }
      } finally {
        this.busy = "";
        if (!closed) try { cx.notify(); } catch {}
      }
    });
  }

  spawnPartner(cx, partner) {
    if (this.busy) return;
    const { term, folder, all } = this.ctx();
    this.busy = `Spawning ${partner}…`;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ref = await this.findSessionRef(term, folder);
        const base = `${partner.replace(/-coworker$/, "")}-cowork`;
        const taken = new Set(all.filter((t) => t.state === "live").map((t) => t.name).filter(Boolean));
        let name = base;
        for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
        const args = [...(ref ? [ref] : []), "--brief", "--to", partner, "--mode", this.mode, "--name", name, "--cwd", folder, "--spawn", "--json", ...(term?.address ? ["--parent", term.address] : [])];
        const res = await exec(`${appHome()}/bin/herdr-handoff`, args);
        if (res.code !== 0) { notify({ title: "Co-worker spawn failed", body: res.stderr || res.stdout, level: "error" }); return; }
        const out = JSON.parse(res.stdout);
        notify({ title: `Spawned ${out.workerName}`, body: out?.spawn?.result?.address || this.mode, level: "success" });
      } finally {
        this.busy = "";
        try { cx.notify(); } catch {}
      }
    });
  }

  render() {
    const t = theme(), { term, folder, kids } = this.ctx(), overlay = props()?.overlay, paneSet = new Set(panes().map((p) => p.terminal));
    const row = (id, icon, label, hint, fn) => h_flex().id(id).h(26).px(8).gap(8).rounded(6).items_center().flex_none().cursor_pointer()
      .hover((s) => s.bg(t.selected)).on_click((_e, cx) => fn(cx))
      .child(icon).child(div().flex_1().truncate().child(label)).when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(hint)));
    const pill = (id, label, active, fn) => div().id(id).px(6).py(2).rounded(5).text_size(11).cursor_pointer()
      .bg(active ? t.selected : t.surface).text_color(active ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)).child(label);
    return v_flex().id("handoff-menu").size_full().p(6).gap(3).bg(t.popover).text_color(t.foreground).text_size(12.5).track_focus(this.handle)
      .on_key_down((e) => { if (e.key === "escape" && overlay) closeOverlay(overlay); })
      .child(h_flex().px(8).py(2).gap(6).items_center().child(div().flex_1().truncate().text_size(11).text_color(t.dim).child(this.busy || `${term ? term.name || term.program?.name || term.address : "No agent"} · ${folder.split("/").pop() || folder}`)))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .child(div().px(8).pt(2).text_size(11).text_color(t.dim).child("Hand off to…"))
        .children(this.agents.map((a) => row(`ho-${a.key}`, agentIcon(a, t.foreground), a.name, a.key === "codex" ? "--no-daemon" : "", (cx) => this.handoff(cx, "agent", a))))
        .child(row("ho-chat", svg("icons/agent.svg").size(13).text_color(t.muted), "Fresh herdr-chat tab", "send", (cx) => this.handoff(cx, "chat")))
        .children(CHAT_TARGETS.map(([id, label, hint]) => row(`ho-chat-${id}`, svg("icons/agent.svg").size(13).text_color(t.muted), label, hint, (cx) => this.handoff(cx, "chat", id))))
        .child(row("ho-copy", svg("icons/shell.svg").size(13).text_color(t.muted), "Copy checkpoint", "clip", (cx) => this.handoff(cx, "copy")))
        .child(div().h(1).mx(4).my(3).bg(t.border))
        .child(h_flex().px(8).py(2).gap(4).items_center().child(div().flex_1().text_size(11).text_color(t.dim).child("Spawn Co-Worker…")).children(MODES.map((m) => pill(`m-${m}`, m, this.mode === m, (cx) => { this.mode = m; cx.notify(); }))))
        .children(PARTNERS.map(([id, name]) => row(`sp-${id}`, svg("icons/agent.svg").size(13).text_color(t.muted), name, this.mode, (cx) => this.spawnPartner(cx, id))))
        .when(kids.length > 0, (el) => el.child(div().px(8).pt(4).text_size(11).text_color(t.dim).child("Co-workers")).children(kids.map((k) =>
          h_flex().id(`kid-${k.address}`).h(25).px(8).gap(4).items_center().flex_none().child(div().size(6).rounded(3).bg(t[k.status] ?? t.dim))
            .child(div().flex_1().truncate().text_size(12).child(k.name || k.template || k.address))
            .child(pill(`pk-${k.address}`, "Peek", false, () => { run("terminal.peek", { terminal: k.address }); if (overlay) closeOverlay(overlay); }))
            .child(pill(`kp-${k.address}`, paneSet.has(k.address) ? "Park" : "Keep", false, () => run(paneSet.has(k.address) ? "terminal.park" : "terminal.keep", { terminal: k.address })))
            .child(pill(`fl-${k.address}`, "Float", false, () => { openOverlay({ kind: "window", key: `cowork-${k.address}`, width: 480, height: 340, layout: { terminal: k.address } }); if (overlay) closeOverlay(overlay); }))))));
  }
}
