// Atelier v2: the herdr panel that hosts the Atelier shell page in a native WebKit view (atelier-web).
// Supports multiple Atelier tabs inside panel-header (each tab holds its own canvas in atelier-web, keyed by tab id
// from shared "panel.active"). herdr draws only the strip on top (canvas, the agent the context goes to, full screen,
// pop out); every canvas control lives in the page. The panel copy owns the sessions: it starts atelierd (shared,
// leaves when no page or agent uses it) and atelier-web (quits when the person closes the panel, or with herdr).
// Shared keys: panel.marks and panel.clearMarks (what agents drew, publishMarks), atelier.popped, atelier.full, atelier.dialog, herdr-browser.dialog, panel.closed, panel.active, atelier.tabs, swarm.drawing and swarm.drawingAck (what a quest's drawing sends, and the Quest panel's answer).
import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { exec, appHome, checking, theme, settings, shared, setShared, layout, run, closeOverlay, props, pickFolder, nextCommand, terminals } from "herdr";
import net from "net";
import { readFile } from "fs/promises";
import { log } from "./log.js";
import { devlog } from "./devlog.js";
import { readSettings, updateSettings } from "./settings.js";
import { palette, icon, iconButton } from "./theme.js";
import * as agent from "./agent.js";
import * as N from "./native.js";
import { driveLine, driveHeight, driveBar } from "./drivebar.js";

const BUILD = new Date().toISOString(); // module code runs once per source version: this stamps the reload
const dlog = devlog("atelier"); // dev log, off unless data/devlog/on exists (devlog/README.md)
const STRIP = 36;
const MAX_PENDING_WRITES = 200;
let inflight = 0; // status polls started and not settled; a climbing number is the leak behind the host task limit
const INIT_REF = "shell-init"; // the jsAsync that hands the token to the shell
const MODE_REF = "shell-mode"; // the jsAsync that tells the shell its view
const AGENT_REF = "shell-agent"; // the jsAsync that tells the shell the picked agent (T12)
const DIALOGS = ["herdr-browser.dialog", "atelier.dialog", "usage-limits.open"];
const CLOSED = "panel.closed";
const MAX_RECENT = 8;

const wait = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));
const utf8 = (bytes) => decodeURIComponent(Array.from(bytes, (b) => "%" + b.toString(16).padStart(2, "0")).join(""));
const base = (p) => p.replace(/\/+$/, "").split("/").pop() || p;
// A canvas folder holds canvas.json; a Claude Design export keeps it in project/, so show the folder above that.
const canvasName = (p) => (base(p) === "project" ? base(p.replace(/\/project\/?$/, "")) : base(p));
const stop = (_e, cx) => cx.stop_propagation();

export function formatAtelierStage(items, canvasPath) {
  const images = [];
  const lines = [canvasPath ? `Atelier: ${canvasName(canvasPath)}` : "Atelier"];
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    if (!a || typeof a !== "object") continue;
    const otherFiles = [];
    for (const f of Array.isArray(a.files) ? a.files : []) {
      if (typeof f?.path !== "string") continue;
      const isPng = f.role === "png" || f.role === "filmstrip" || /\.png$/i.test(f.path);
      if (isPng) {
        if (!images.includes(f.path)) images.push(f.path);
      } else {
        otherFiles.push(f.path);
      }
    }
    let kind = "Markup";
    if (a.kind === "rec") kind = `Recording (${a.seconds ?? "?"}s, ${a.frames ?? "?"} frames)`;
    else if (a.kind === "el") kind = "Element";
    else if (a.kind === "board") kind = "Board";
    lines.push(`${i + 1}. ${kind}${a.board ? ` on ${a.board}` : ""}`);
    const anchors = (Array.isArray(a.anchors) ? a.anchors : []).map((x) => (x?.label ? `${x.id} (${x.label})` : x?.id)).filter(Boolean);
    if (anchors.length) lines.push(`   anchors: ${anchors.join(", ")}`);
    if (otherFiles.length) lines.push(`   files: ${otherFiles.join(", ")}`);
  }
  return { text: lines.join("\n"), images };
}

/** The quest whose drawing this canvas is, <root>/<quest id>/drawing, both real paths; null for any other folder. root: where the quests are. */
export function questOf(dir, root) {
  const [id, name, ...more] = root && dir?.startsWith(`${root}/`) ? dir.slice(root.length + 1).split("/") : [];
  return id && name === "drawing" && !more.length && id !== "archive" && !id.startsWith(".") ? id : null; // a closed quest is moved there, or renamed
}

async function readText(path) {
  try { return String(await readFile(path, "utf8")); } catch { return null; }
}

/** One request to atelierd over a raw socket; {status, json} or null when it can't connect. */
async function http(d, method, path, body) {
  let s;
  try { s = await net.connect("127.0.0.1", d.port); } catch { return null; }
  try {
    await s.write(N.httpRequest({ port: d.port, method, path, token: d.token, body }));
    const bytes = [];
    for (let b; (b = await s.read()) !== null && b !== undefined;) for (const x of b) bytes.push(x);
    return N.parseHttp(utf8(bytes));
  } catch (e) { log(`atelierd request failed: ${e?.message ?? e}`); return null; } finally { try { s.close(); } catch {} }
}

export default class Atelier extends View {
  init(_props, cx) {
    if (!checking()) dlog("reload", { build: BUILD, copy: props()?.overlay ? "overlay" : "panel" });
    if (!checking()) dlog.watchGaps(cx);
    // The old float window (before T3c) may come back from a saved state: it must not start a second session.
    if (props()?.overlay) { this.stale = true; if (!checking()) closeOverlay(props().overlay); return; }
    this.folder = InputState.new({ placeholder: "/path/to/canvas folder" });
    this.folder.on("submit", (_e, cx) => this.openFolder(this.folder.value(), cx));
    this.handle = cx.focus_handle();
    this.menu = null; // "canvas" | "agent": drawn over the page area, so the page hides while one is open
    this.settings = { recent: [] };
    this.tabs = new Map();
    this.activeTabId = N.resolveActiveTab(shared("panel.active"));
    this.lastCloseAt = 0;
    this.lastClearAt = shared("panel.clearMarks")?.at ?? 0; // Clear marks, pressed before this copy, is not news
    this.lastOpenCanvasAt = 0;
    this.lastPublishedTabs = "";
    this.selectedHelperTab = null;
    this.shotTabs = new Map();
    this.sends = new Map(); // ref → tab id: changes the Quest panel has not answered yet
    try { this.savedCanvases = JSON.parse(localStorage.getItem("atelier.canvases") ?? "{}") ?? {}; } catch { this.savedCanvases = {}; }
    this.note = null; // a short line in the strip ("Updating…")
    this.sync = N.initialSync();
    this.size = null;
    this.rendered = false;
    this.checks = 0;
    this.hidingLogged = new Set(); // overlay names already logged as hiding the page
    this.lastDialogOpen = false;
    this.chatModInstalled = false;
    this.mode = N.initialMode(null, null);
    // Nothing starts until this copy is drawn (a reload or a restart can come with the panel closed). A popped-out
    // window is on screen without it, so a reload during one reconnects.
    this.stopped = !shared("atelier.popped");
    this.closedSeen = shared(CLOSED); // an earlier close is not news
    agent.setup(this);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.handle.focus();
        else if (c === "front") this.send_({ op: "front" }); // the pill, while popped: that window comes forward
        else if (c === "refresh") this.reload(cx);
        cx.notify();
      }
    });
    if (checking()) return;
    cx.spawn(async (cx) => {
      this.chatModInstalled = Boolean(await readText(`${appHome()}/mods/chat/mod.json`));
      this.settings = { recent: [], ...(await readSettings().catch(() => ({}))) };
      this.tellAgent();
      cx.notify();
      this.run(cx);
    });
    // Shared values persist across restarts (layout clicks too): a full screen holds only while the layout still shows
    // it, a pop-out never (atelier-web exits with herdr), and a dialog left open by a crash must not hide the page.
    this.mode = N.initialMode(shared("atelier.full"), layout());
    if (shared("atelier.full") && !this.mode.full) setShared("atelier.full", null);
    if (shared("atelier.popped")) setShared("atelier.popped", false);
    if (N.dialogOpen(shared("atelier.dialog"))) setShared("atelier.dialog", "closed");
    cx.timer.every(250, (cx) => this.tick(cx));
    this.poll = N.initialPoll();
    cx.timer.every(50, (cx) => this.pollOverlays(cx)); // finer than the poll, so a late tick doesn't skip one
    // A hidden copy doesn't draw, so only a timer sees the panel switch away: hide the page within a frame, not at the
    // next tick (until then it stayed over the new panel). Nothing to do while the page is hidden.
    cx.timer.every(16, () => { if (this.sync.shown && this.offScreen()) this.place(); });
  }

  getTab(id = this.activeTabId) {
    if (!id) return null;
    let t = this.tabs.get(id);
    if (!t) {
      t = { id, canvas: null, shellLoad: true, refreshSeen: null, sentAgent: undefined, status: null, created: false, opening: false, openAttempts: 0, retryAt: 0, openGen: 0, wantPath: null, marks: [] }; // marks: the terminals whose marks are on it (shell/marks.js tells)
      this.tabs.set(id, t);
    }
    return t;
  }

  cur() {
    return this.activeTabId ? this.getTab(this.activeTabId) : null;
  }

  saveCanvases() {
    try { localStorage.setItem("atelier.canvases", JSON.stringify(this.savedCanvases)); } catch {}
  }

  // atelier.tabs {titles, keys}: the header's tab names, and which canvas each tab shows (its pause key, panel/lib/owners.js).
  // Only a connected copy knows; another copy of this mod would overwrite it with nothing.
  publishTitles() {
    if (!this.sock) return;
    const titles = {}, keys = {};
    for (const [id, p] of Object.entries(this.savedCanvases)) if (p) titles[id] = canvasName(p);
    for (const [id, t] of this.tabs) if (t.canvas?.path) titles[id] = canvasName(t.canvas.path);
    for (const [id, t] of this.tabs) if (t.canvas?.id) keys[id] = `atelier:${t.canvas.id}`;
    const next = { titles, keys };
    const key = JSON.stringify(next);
    if (key !== this.lastPublishedTabs) {
      this.lastPublishedTabs = key;
      setShared("atelier.tabs", next);
    }
  }

  // panel.marks: the pause keys of the canvases with an agent's marks on them, for the drive line's Clear marks.
  // Only a connected copy knows, as with publishTitles.
  publishMarks() {
    if (!this.sock) return;
    const was = shared("panel.marks") ?? {}, next = N.marksOf(was, [...this.tabs.values()]);
    if (Object.keys(next).sort().join() !== Object.keys(was).sort().join()) setShared("panel.marks", next);
  }

  // Clear marks: each press once, on every tab that shows that canvas.
  clearedMarks() {
    const c = shared("panel.clearMarks");
    if (!(c?.at > this.lastClearAt)) return;
    this.lastClearAt = c.at;
    const id = this.tabs.get(c.tab)?.canvas?.id;
    if (id) for (const t of this.tabs.values()) if (t.canvas?.id === id) this.send_(N.clearMarks(t.id));
  }

  endedMarks() {
    for (const t of this.tabs.values()) {
      const gone = t.marks?.length ? N.ended(t.marks, terminals()) : [];
      if (!gone.length) continue;
      t.marks = t.marks.filter((a) => !gone.includes(a));
      this.send_(N.clearMarks(t.id, gone));
    }
    this.publishMarks();
  }

  // ---- atelier-web (the browser mod's native session, with this helper's `op` events) ----

  async run(cx) {
    // $PPID is herdr; its binary answers `status` for the overlay poll (herdr-app may not be on a Dock app's PATH).
    try {
      const [pid, bin = ""] = (await exec("/bin/sh", ["-c", "echo $PPID; ps -o comm= -p $PPID"])).stdout.split("\n").map((l) => l.trim());
      this.hpid = parseInt(pid, 10) || 0;
      this.herdrBin = bin.startsWith("/") ? bin : null;
    } catch { this.hpid = 0; }
    if (!this.herdrBin) log("herdr's binary not found: the page won't hide under herdr's dialogs");
    this.bin = `${appHome()}/bin/atelier-web`;
    this.webDir = `${appHome()}/data/atelier-web`;
    log(`start panel herdr=${this.hpid}`);
    while (!this.closed) {
      if (this.stopped) { await wait(cx, 250); continue; }
      try { await this.session(cx); } catch (e) { dlog.error("session", e); this.setStatus(`Atelier error: ${e?.message ?? e}`, cx); }
      if (this.closed) return;
      await wait(cx, 1000);
    }
  }

  async helperOpen() {
    const pf = N.parseHelperPort(await readText(`${this.webDir}/port-${this.hpid}`));
    if (!pf) return null;
    try {
      const s = await net.connect("127.0.0.1", pf.port);
      await s.write(JSON.stringify({ op: "hello", token: pf.token }) + "\n");
      return s;
    } catch { return null; }
  }

  async session(cx) {
    let s = await this.helperOpen();
    if (!s) {
      this.setStatus("Starting the page view…", cx);
      const pf = `${this.webDir}/port-${this.hpid}`;
      // $PPID is herdr: the helper follows that pid's largest window and exits with it.
      await exec("/bin/sh", ["-c", 'mkdir -p "$1" && chmod 700 "$1" && rm -f "$2" && (nohup "$3" --herdr-pid $PPID --port-file "$2" >"$1/helper-$PPID.log" 2>&1 &)', "sh", this.webDir, pf, this.bin]);
      for (let i = 0; i < 50 && !s && !this.closed; i++) { await wait(cx, 100); s = await this.helperOpen(); }
      if (!s) { this.setStatus("The page view didn't start", cx); return; }
    }
    this.sock = s;
    this.q = Promise.resolve();
    this.pending = 0;
    this.sync = N.initialSync();
    this.sentBg = theme().background; // before the tab: its blank page takes this colour
    if (this.sentBg) this.send_({ op: "theme", bg: this.sentBg });
    for (const t of this.tabs.values()) {
      t.created = false;
      t.canvas = null;
      t.shellLoad = true;
      t.sentAgent = undefined;
      t.marks = [];
      t.opening = false;
      t.openAttempts = 0;
      t.retryAt = 0;
    }
    this.selectedHelperTab = null;
    log("page view connected");
    let why = "the helper closed it";
    const ended = new Promise((resolve) => { this.end = (reason) => { if (reason) why = reason; resolve(); }; });
    this.lastPublishedTabs = ""; // another copy may have published meanwhile
    this.publishTitles();
    this.publishMarks();
    this.syncPanelTabs(cx);
    (async () => {
      let buf = [];
      for (;;) {
        let b;
        try { b = await s.read(); } catch (e) { why = `read failed: ${e?.message ?? e}`; break; }
        if (b === null || b === undefined) break;
        for (const byte of b) {
          if (byte !== 10) { buf.push(byte); continue; }
          let m = null;
          try { m = JSON.parse(utf8(buf)); } catch {}
          buf = [];
          if (m) { try { this.event(m, cx); } catch {} }
        }
      }
      this.end?.();
    })();
    await ended;
    for (const t of this.tabs.values()) t.marks = [];
    if (this.sock === s) { this.publishMarks(); this.sock = null; }
    try { s.close(); } catch {}
    log(`page view disconnected: ${why}`);
    dlog("page view disconnected", { why });
    cx.notify();
  }

  send_(m) {
    const s = this.sock;
    if (!s) return;
    // The host allows 1024 outstanding tasks per mod: a stalled helper must not pile writes up behind it.
    if (this.pending >= MAX_PENDING_WRITES) { dlog("write backlog", { pending: this.pending }); this.end?.("write backlog: the page view stopped reading"); return; }
    this.pending++;
    this.q = this.q.then(() => s.write(JSON.stringify(m) + "\n")).finally(() => { this.pending--; }).catch((e) => this.end?.(`write failed: ${e?.message ?? e}`));
  }

  // Synchronizes atelier-web tabs with panel-header's active Atelier tab ("panel.active").
  syncPanelTabs(cx) {
    const act = shared("panel.active");
    let dirty = false;
    for (const c of act?.closed ?? []) {
      if (c.kind !== "atelier" || !(c.at > this.lastCloseAt)) continue;
      this.lastCloseAt = c.at;
      if (this.sock) this.send_({ op: "close", id: c.id });
      this.tabs.delete(c.id);
      if (this.selectedHelperTab === c.id) this.selectedHelperTab = null;
      if (this.savedCanvases[c.id]) { delete this.savedCanvases[c.id]; dirty = true; }
    }
    if (dirty) { this.saveCanvases(); this.publishTitles(); }
    this.publishMarks();

    let changed = dirty;
    const wantId = N.resolveActiveTab(act);
    if (!wantId) {
      if (this.activeTabId !== null) {
        this.activeTabId = null;
        this.menu = null;
        changed = true;
      }
      return changed;
    }
    if (wantId !== this.activeTabId) {
      this.activeTabId = wantId;
      this.menu = null;
      changed = true;
    }
    if (!this.sock) return changed;

    const t = this.getTab(this.activeTabId);
    const oc = act?.atelier?.openCanvas;
    const wantOpenCanvas = Boolean(oc && oc.tab === t.id && typeof oc.path === "string" && oc.path.startsWith("/") && oc.at > this.lastOpenCanvasAt);
    const saved = this.savedCanvases[t.id];
    if (!t.created) {
      t.created = true;
      this.send_({ op: "tab", id: t.id, url: "about:blank" });
      this.selectedHelperTab = t.id;
      changed = true;
      if (wantOpenCanvas) {
        this.lastOpenCanvasAt = oc.at;
        this.menu = null;
        t.openAttempts = 0;
        t.retryAt = 0;
        cx.spawn((cx) => this.openCanvas(oc.path, cx, t.id));
      } else if (saved) {
        cx.spawn((cx) => this.openCanvas(saved, cx, t.id));
      } else if (Object.keys(this.savedCanvases).length === 0 && this.tabs.size === 1 && this.settings.canvas) {
        cx.spawn((cx) => this.openCanvas(this.settings.canvas, cx, t.id));
      } else {
        t.status = null;
        this.menu = "canvas";
      }
    } else {
      if (this.selectedHelperTab !== t.id) {
        this.send_({ op: "select", id: t.id });
        this.selectedHelperTab = t.id;
        changed = true;
      }
      const retryPath = saved || t.wantPath;
      if (wantOpenCanvas) {
        this.lastOpenCanvasAt = oc.at;
        this.menu = null;
        t.openAttempts = 0;
        t.retryAt = 0;
        cx.spawn((cx) => this.openCanvas(oc.path, cx, t.id));
        changed = true;
      } else if (N.shouldRetryCanvas(t, retryPath, Date.now())) {
        this.menu = null;
        cx.spawn((cx) => this.openCanvas(retryPath, cx, t.id));
        changed = true;
      }
    }
    return changed;
  }

  // Never log a URL, a shell payload or a jsAsync reply's text, only their type.
  event(m, cx) {
    if (m.op === "tab" && typeof m.id === "string") return this.shellLoaded(this.getTab(m.id), m);
    if (m.op === "js" && typeof m.ref === "string" && m.ref.startsWith(`${AGENT_REF}:`)) {
      const tabId = m.ref.slice(AGENT_REF.length + 1);
      if (m.result !== true) this.getTab(tabId).sentAgent = undefined;
      return;
    }
    if (m.op === "js" && m.ref === INIT_REF) return log(`shell init ${m.result === false ? "found no __atelierInit" : m.error !== undefined ? "failed" : "done"}`);
    if (m.op === "mode") { this.keepFrame(m.frame, cx); return this.view({ type: "helper", popped: m.popped === true }, cx); }
    if (m.op === "snapshot") {
      const tabId = this.shotTabs.get(m.ref) ?? this.activeTabId;
      if (!tabId) return;
      this.shotTabs.delete(m.ref);
      const done = N.shotDone(tabId, m);
      if (done) this.send_(done);
      return log(`live shot ${m.error !== undefined ? "failed" : "done"}`);
    }
    if (m.op !== "shell" || typeof m.id !== "string") return;
    const d = m.data;
    if (d?.type === "esc") this.view({ type: "esc" }, cx); // Esc the shell did not use (no selection to clear)
    else if (d?.type === "full") this.view({ type: "full" }, cx); // the shell's Play full screen: the chat hidden too
    else if (d?.type === "marks" && Array.isArray(d.by)) { this.getTab(m.id).marks = d.by.filter((a) => typeof a === "string").slice(0, 20); this.publishMarks(); }
    else if (d?.type === "dock") log("shell dock"); // atelier-web docks itself; its mode event follows
    else if (d?.type === "kopia" && typeof d.path === "string" && d.path.startsWith("/")) this.remember(d.path, false).catch((e) => log(`settings write failed: ${e?.message ?? e}`)); // the Versions panel's copy: in Recent
    else if (d?.type === "open" && typeof d.path === "string") this.openFolder(d.path, cx, m.id);
    else if (d?.type === "snapshot") {
      const op = N.shotOp(this.webDir, d);
      if (op) { this.shotTabs.set(op.ref, m.id); this.send_(op); } else log("shell snapshot request malformed");
    }
    else if (d?.type === "send-context") this.sendContextToChat(d, m.id, cx);
    else if (d?.type === "quest-send") cx.spawn(() => this.sendToQuest(d, m.id));
    else log(`shell event type=${typeof d?.type === "string" ? d.type.replace(/[^\w.-]/g, "").slice(0, 32) : typeof d?.type}`);
  }

  // The token reaches the shell only here, as a jsAsync argument once each load of the shell page ends (a canvas
  // opened, Cmd-R, a reconnect): never in a URL. The shell deletes __atelierInit once it has it.
  shellLoaded(t, m) {
    const { pending, init } = N.shellLoadStep(t.shellLoad, m, t.canvas);
    t.shellLoad = pending;
    if (!init) return;
    this.send_(N.shellInit(t.id, INIT_REF, t.canvas.token));
    this.send_(N.shellMode(t.id, MODE_REF, N.modeOf(this.mode)));
    t.sentAgent = undefined; // a new page: tell it the agent again
    this.tellAgent(t);
  }

  // The picked agent, to the shell: its tray says "Goes to <name>", and its address goes into view-state targetSession,
  // which atelier-hook compares with the HC_TERMINAL_ID herdr gives each terminal. Sent when it changes.
  tellAgent(t = this.cur()) {
    if (!t?.canvas) return;
    const all = this.agent.list();
    const target = this.agent.target();
    const hasChatMod = Boolean(
      this.chatModInstalled ||
      target?.isChat ||
      all.some((a) => a.isChat) ||
      Object.keys(shared("herdr-chat.panes") ?? {}).length > 0,
    );
    const agentObj = target
      ? {
          name: target.name,
          session: target.address,
          isChat: Boolean(target.isChat),
          hasChatMod,
          ...(target.pane ? { pane: target.pane } : {}),
          ...(target.chat ? { chat: target.chat } : {}),
        }
      : hasChatMod
        ? { name: null, session: null, isChat: false, hasChatMod: true }
        : null;
    const key = JSON.stringify(agentObj);
    if (key === t.sentAgent) return;
    t.sentAgent = key;
    this.send_({ op: "jsAsync", id: t.id, ref: `${AGENT_REF}:${t.id}`, code: "for (let i = 0; i < 150 && !window.__atelierAgent; i++) await new Promise((r) => setTimeout(r, 100)); return window.__atelierAgent ? (window.__atelierAgent(agent), true) : false", args: { agent: agentObj } });
  }

  sendContextToChat(d, tabId, cx) {
    const items = Array.isArray(d?.items) ? d.items.filter((x) => x && typeof x === "object") : [];
    if (!items.length) return;
    const list = this.agent.list();
    const picked =
      list.find((a) => (d.target?.pane && a.pane === d.target.pane) || (d.target?.session && a.address === d.target.session)) ??
      this.agent.target();
    const fallbackChat = d?.preferChat
      ? (list.find((a) => a.isChat && a.focused) ?? list.find((a) => a.isChat) ?? null)
      : null;
    const target = picked?.isChat ? picked : fallbackChat ?? picked;
    if (!target?.isChat) {
      this.flash(target ? `${target.name} will get these on your next prompt` : "Open or pick a chat in the strip first", cx);
      return;
    }
    const tab = this.getTab(tabId);
    const { text, images } = formatAtelierStage(items, tab?.canvas?.path);
    const prev = shared("herdr-chat.stage");
    const now = Date.now();
    const pending = (Array.isArray(prev) ? prev : prev && typeof prev === "object" ? [prev] : [])
      .filter((x) => x && typeof x === "object" && !x.consumed && (!x.at || now - x.at < 10 * 60 * 1000));
    const singleEl = items.length === 1 && items[0].kind === "el" ? items[0] : null;
    const board = items.find((a) => typeof a?.board === "string" && a.board)?.board || (tab?.canvas?.path ? canvasName(tab.canvas.path) : "");
    const title = singleEl?.name || singleEl?.anchors?.[0]?.label || (board ? (items.length > 1 ? `${board} (${items.length})` : board) : `${items.length} canvas ${items.length === 1 ? "item" : "items"}`);
    const shouldFocus = d.focus !== false;
    setShared("herdr-chat.stage", [
      ...pending.slice(-15),
      {
        id: `atelier-${now}-${Math.random().toString(36).slice(2, 8)}`,
        pane: target.pane,
        chat: target.chat ?? null,
        source: "atelier",
        title,
        subtitle: "Atelier canvas",
        text,
        images,
        focus: shouldFocus,
        at: now,
      },
    ]);
    if (shouldFocus) run("pane.focus", { pane: target.pane });
    this.flash(`Added to ${target.name}`, cx);
    const ids = items.map((x) => x?.id).filter((id) => typeof id === "string" && id.length > 0);
    const canvasId = typeof d.canvas === "string" && d.canvas ? d.canvas : tab?.canvas?.id;
    if (ids.length && canvasId) {
      cx.spawn(async (cx) => {
        try {
          const srv = await this.atelierd(cx);
          await http(srv, "POST", "/__agent/context/taken", { canvas: canvasId, ids });
        } catch (e) {
          log(`context/taken failed: ${e?.message ?? e}`);
        }
      });
    }
  }

  // ---- what the person chose in a quest's drawing, to the Quest panel ----

  // Only what shell/board-send.js checked gets here. The quest is the folder the canvas lies in, whatever the board says.
  // The page says which canvas it is (canvas): the tab may have another one by now, before the old page is gone.
  async sendToQuest({ ref, canvas, v, changes, at }, tabId) {
    this.sends.set(ref, tabId);
    const dir = () => { const c = this.tabs.get(tabId)?.canvas; return c && c.id === canvas ? c.dir : null; };
    const other = () => this.sent(ref, false, "Atelier could not confirm that this drawing is in the canvas that is open. Load the canvas again, then send again");
    try {
      const root = (await exec("/bin/realpath", [`${appHome()}/data/herdr-swarm`])).stdout.trim();
      if (!dir()) return other();
      const swarmId = questOf(dir(), root);
      if (!swarmId) return this.sent(ref, false, "This canvas is not a quest's drawing");
      if ((await readText(`${root}/${swarmId}/plan.json`)) === null) return this.sent(ref, false, "This quest is closed");
      if (!dir()) return other(); // reading took a moment
      setShared("swarm.drawing", { ref, swarmId, v, changes, at });
      const r = await exec(`${appHome()}/bin/herdr-panel`, ["open", "quest", "--active"], { timeout: 4000 });
      if (r.code) throw new Error(r.stderr);
    } catch (e) {
      log(`quest panel didn't open: ${String(e?.message ?? e).split("\n")[0]}`);
      if (shared("swarm.drawing")?.ref === ref) setShared("swarm.drawing", null); // no card after a no
      this.sent(ref, false, "The Quest panel could not be opened");
    }
  }

  // The answer, to the page that asked. A tab that is gone gets none: the helper would give it to the page that shows now.
  sent(ref, ok, why) {
    const id = this.sends.get(ref);
    this.sends.delete(ref);
    if (this.tabs.has(id)) this.send_({ op: "jsAsync", id, ref: "quest-sent", code: "return window.__atelierSent ? window.__atelierSent(ref, ok, why) : false", args: { ref, ok, why } });
  }

  // ---- views: panel, popped (atelier-web's own window), full (the panel alone in herdr's window) ----

  view(a, cx) {
    const was = N.modeOf(this.mode), wasPopped = this.mode.popped;
    const r = N.modeStep(this.mode, a, layout());
    this.mode = r.state;
    for (const op of r.ops) this.send_(op);
    for (const [name, args] of r.cmds) run(name, args);
    if (JSON.stringify(r.state.full) !== JSON.stringify(shared("atelier.full") ?? null)) setShared("atelier.full", r.state.full);
    if (r.state.popped !== wasPopped) { setShared("atelier.popped", r.state.popped); this.sync = N.initialSync(); } // attached: send the rect again
    const now = N.modeOf(r.state);
    if (now === was) return;
    log(`view ${now}`);
    const cur = this.cur();
    if (cur?.canvas) this.send_(N.shellMode(cur.id, MODE_REF, now));
    cx.notify();
  }

  // Where the popped window was last: kept in settings (popFrame) for the next pop-out, written 1 s after it settles.
  keepFrame(f, cx) {
    if (!f || ["x", "y", "w", "h"].some((k) => !Number.isFinite(f[k]))) return;
    const frame = { x: f.x, y: f.y, w: f.w, h: f.h };
    if (JSON.stringify(frame) === JSON.stringify(this.settings.popFrame)) return;
    this.settings = { ...this.settings, popFrame: frame };
    this.frameTimer?.cancel?.();
    this.frameTimer = cx.timer.after(1000, () => { updateSettings({ popFrame: frame }).then((s) => { this.settings = s; }).catch((e) => log(`settings write failed: ${e?.message ?? e}`)); });
  }

  // ---- atelierd ----

  /** atelierd's port file, if that atelierd answers its ping; else starts one and waits for it. */
  async atelierd(cx) {
    const home = `${appHome()}/data/atelier`;
    const alive = async () => {
      const d = N.parseAtelierd(await readText(`${home}/run/atelierd.json`));
      const r = d && (await http(d, "GET", "/__atelier/ping"));
      return r?.status === 200 && r.json?.app === "atelierd" ? d : null;
    };
    let d = await alive();
    if (d) return d;
    if (Date.now() - (this.launched ?? 0) > 5000) {
      this.launched = Date.now();
      // Detached and shared between herdr windows: it exits on its own once idle. The pid file is for stopping it by hand.
      await exec("/bin/sh", ["-c", 'mkdir -p "$1/run" && cd / && { ATELIER_HOME="$1" nohup node "$2" >>"$1/atelierd.log" 2>&1 & echo $! > "$1/run/atelierd.pid"; }', "sh", home, `${appHome()}/atelier/server/atelierd.mjs`]);
      log("atelierd started");
    }
    for (let i = 0; i < 50 && !this.closed; i++) {
      await wait(cx, 100);
      if ((d = await alive())) return d;
    }
    throw new Error("atelierd didn't start");
  }

  async openCanvas(path, cx, tabId = this.activeTabId) {
    if (!tabId) return;
    const t = this.getTab(tabId);
    const gen = (t.openGen = (t.openGen || 0) + 1);
    t.opening = true;
    t.wantPath = path;
    t.retryAt = 0;
    this.setStatus(`Opening ${canvasName(path)}…`, cx, t);
    try {
      const d = await this.atelierd(cx);
      if (t.openGen !== gen) return;
      const r = await http(d, "POST", "/__atelier/open", { path });
      if (t.openGen !== gen) return;
      if (r?.status !== 200 || !r.json?.id) throw new Error(r?.json?.error ?? "atelierd didn't answer");
      t.marks = [];
      t.canvas = { path, dir: r.json.path || path, id: r.json.id, ui: d.ui, token: d.token }; // dir: the real path atelierd writes under
      t.refreshSeen = await readText(`${t.canvas.dir}/.atelier/refresh`); // a request already there is not a new one
      if (t.openGen !== gen) return;
      this.savedCanvases[t.id] = path;
      this.saveCanvases();
      this.publishTitles();
      // A new document each time (shellUrl's load): the shell loads with this canvas and gets this token.
      this.send_({ op: "go", id: t.id, url: N.shellUrl(d.ui, r.json.id, path === this.settings.canvas ? this.settings.board : undefined, Date.now()) });
      log(`open canvas id=${r.json.id} tab=${t.id}`);
      await this.remember(path, true);
      if (t.openGen !== gen) return;
      t.openAttempts = 0;
      t.retryAt = 0;
      this.setStatus(null, cx, t);
      this.place();
    } catch (e) {
      if (t.openGen === gen) {
        t.canvas = null;
        t.openAttempts = (t.openAttempts || 0) + 1;
        t.retryAt = Date.now() + 2000 * t.openAttempts;
        log(`open canvas failed: ${e?.message ?? e}`);
        dlog.error("open canvas", e);
        this.setStatus(`Couldn't open ${canvasName(path)}: ${e?.message ?? e}`, cx, t);
      }
    } finally {
      if (t.openGen === gen) t.opening = false;
    }
  }

  // The update button, the "refresh" key command and a changed <canvas>/.atelier/refresh (an agent touches it after it
  // adds or changes a board) all load the page again: the same canvas and board, new boards and files included.
  reload(cx, t = this.cur()) {
    if (!t?.canvas || this.reloading) return;
    this.reloading = true;
    this.flash("Updating…", cx);
    cx.spawn(async (cx) => {
      try { await this.openCanvas(t.canvas.path, cx, t.id); } finally { this.reloading = false; }
    });
  }

  checkRefresh(cx, t = this.cur()) {
    const dir = t?.canvas?.dir;
    if (!dir || this.checkingRefresh) return;
    this.checkingRefresh = true;
    readText(`${dir}/.atelier/refresh`).then((txt) => {
      if (txt === null || txt === t.refreshSeen || t.canvas?.dir !== dir) return;
      t.refreshSeen = txt;
      log("refresh requested");
      this.reload(cx, t);
    }).finally(() => { this.checkingRefresh = false; });
  }

  /** path first in Recent; open: also the canvas to open next time. Written only when that changes something. */
  async remember(path, open) {
    const canvas = open ? path : this.settings.canvas;
    const recent = [path, ...(this.settings.recent ?? []).filter((p) => p !== path)].slice(0, MAX_RECENT);
    if (this.settings.canvas === canvas && recent.join("\n") === (this.settings.recent ?? []).join("\n")) return;
    this.settings = await updateSettings({ canvas, recent, ...(this.settings.canvas !== canvas ? { board: null } : {}) });
  }

  openFolder(text, cx, tabId = this.activeTabId) {
    const path = String(text ?? "").trim().replace(/\/+$/, "");
    const id = tabId ?? N.resolveActiveTab(shared("panel.active")) ?? "atelier:1";
    if (!this.activeTabId) this.activeTabId = id;
    const t = this.getTab(id);
    if (!path.startsWith("/")) return this.setStatus("Type an absolute folder path", cx, t);
    this.menu = null;
    this.folder.set_value("");
    t.openAttempts = 0;
    t.retryAt = 0;
    cx.spawn((cx) => this.openCanvas(path, cx, id));
  }

  async browse(cx) {
    const tabId = this.activeTabId;
    this.menu = null;
    setShared("atelier.dialog", String(Date.now())); // the system picker is under the native view otherwise
    try {
      const picked = await pickFolder({ prompt: "Open canvas" });
      if (picked) this.openFolder(picked, cx, tabId);
    } finally { setShared("atelier.dialog", "closed"); }
  }

  // ---- each tick: theme, a restarted atelierd, and where the page is ----

  tick(cx) {
    const closed = shared(CLOSED);
    // Popped out, the canvas is its own window and stays: the close waits, and counts if it docks into a closed panel.
    if (closed !== this.closedSeen && !this.mode.popped) {
      this.closedSeen = closed;
      this.stopped = true;
    }
    // Repeated until the socket ends: a close that came while the helper was still starting reaches it too.
    if (this.stopped) { this.send_({ op: "quit" }); this.rendered = false; return; }
    if (!this.sock) { this.rendered = false; return; }
    const bg = theme().background;
    if (bg && bg !== this.sentBg) { this.sentBg = bg; this.send_({ op: "theme", bg }); }
    this.syncPanelTabs(cx);
    const t = this.cur();
    if (t?.canvas && ++this.checks % 8 === 0) this.checkAtelierd(cx, t);
    if (t?.canvas && this.checks % 2 === 0) this.checkRefresh(cx, t);
    this.endedMarks();
    if (t) this.tellAgent(t); // a pick, or the agents in the space changed
    if (this.mode.full) this.view({ type: "layout" }, cx); // the panel closed or another picked: the chat comes back
    this.place();
    this.rendered = false;
    if (this.lastPlace?.shown) cx.notify(); // a shown panel draws again, which the next tick checks
  }

  // A restarted atelierd has a new token, which the open page no longer has.
  checkAtelierd(cx, t = this.cur()) {
    if (!t?.canvas || this.checking_) return;
    this.checking_ = true;
    readText(`${appHome()}/data/atelier/run/atelierd.json`).then((txt) => {
      const d = N.parseAtelierd(txt);
      // No port file while the panel shows: atelierd left (idle, its page's stream gone), so open again.
      const gone = txt === null && this.lastPlace?.shown;
      if (t.canvas && (gone || (d && d.token !== t.canvas.token))) { log(gone ? "atelierd left: reopening" : "atelierd restarted: reopening"); cx.spawn((cx) => this.openCanvas(t.canvas.path, cx, t.id)); }
    }).finally(() => { this.checking_ = false; });
  }

  // herdr draws its own dialogs, popups and menus under the native view: ask which overlays are open, off the UI
  // thread (exec), and hide or show the page as soon as that changes, not at the next tick.
  pollOverlays(cx) {
    const ack = shared("swarm.drawingAck"); // also while the Quest panel has Atelier's place
    if (this.sends.has(ack?.ref)) this.sent(ack.ref, ack.ok === true, typeof ack.why === "string" ? ack.why : "");
    if (!this.stopped && this.sock) {
      let changed = this.syncPanelTabs(cx);
      this.clearedMarks();
      const dialogOpen = DIALOGS.some((k) => N.dialogOpen(shared(k)));
      if (dialogOpen !== this.lastDialogOpen) {
        this.lastDialogOpen = dialogOpen;
        changed = true;
      }
      if (changed) {
        this.place();
        cx.notify();
      }
    }
    const now = Date.now();
    const fast = Boolean(this.cur()?.canvas && this.lastPlace?.shown && !this.mode.popped);
    // A hidden panel asks nothing: each ask runs a process.
    if (this.stopped || !this.sock || !this.herdrBin || this.lastPlace?.shown === false || !N.pollDue(this.poll, now, fast)) return;
    this.poll = N.pollStart(this.poll, now);
    cx.spawn(async (cx) => {
      let out = null; // an error reply or a failed run reads as no answer
      inflight++;
      if (inflight > 8 && inflight % 8 === 1) { log(`host calls in flight: ${inflight} (status polls that never settled)`); dlog("host calls in flight", { inflight }); }
      try { out = (await exec("/usr/bin/env", [`HERDR_APP_HOME=${appHome()}`, this.herdrBin, "status"], { timeout: 2000 })).stdout; this.pollFailed = false; } catch (e) { if (!this.pollFailed) dlog.error("overlay poll (herdr status), logged once per failure streak", e); this.pollFailed = true; } finally { inflight--; }
      const was = this.poll.open;
      const ignore = [...N.ignoredOverlays(this.settings.ignoreOverlays), ...N.ignoredOverlays(settings()["atelier.ignoreOverlays"])];
      this.poll = N.pollEnd(this.poll, out, ignore);
      for (const n of this.poll.hiding) {
        if (this.hidingLogged.has(n)) continue;
        this.hidingLogged.add(n);
        dlog("overlay hides the page", { name: n });
        log(`herdr overlay ${JSON.stringify(n)} hides the page (a window that stays open? add it to ignoreOverlays in data/atelier/settings.json)`);
      }
      if (this.poll.open === was) return;
      log(`herdr overlay ${this.poll.open ? "open" : "closed"}`);
      dlog("herdr overlay", { open: this.poll.open });
      this.place();
      cx.notify();
    });
  }

  // The layout shows another child of the panel's stack, or hides the panel: the page must go.
  offScreen() {
    const tree = layout();
    return N.placement(tree, N.blockOf(tree, "atelier") ?? "atelier")?.shown === false;
  }

  place() {
    if (!this.sock) return;
    const tree = layout();
    const place = N.placement(tree, N.blockOf(tree, "atelier") ?? "atelier");
    this.lastPlace = place;
    let vp = null;
    try { vp = globalThis.window.viewport_size(); } catch {}
    const zoom = Number(settings().zoom) || 1; // layout px and the strip are zoomed; the block size and viewport are not
    const want = N.wanted({
      connected: Boolean(this.cur()?.canvas), rendered: this.rendered, place, menu: Boolean(this.menu),
      popped: this.mode.popped, dialog: this.poll.open || DIALOGS.some((k) => N.dialogOpen(shared(k))),
      rect: N.pageRect({ place, size: this.size, vp, zoom, strip: STRIP + driveHeight(driveLine("atelier")) / zoom }), // the drive line sits above the strip
    });
    const { ops, state } = N.step(this.sync, want);
    this.sync = state;
    for (const op of ops) this.send_(op);
  }

  flash(text, cx) {
    this.note = text;
    this.noteTimer?.cancel?.();
    this.noteTimer = cx.timer.after(3000, (cx) => { this.note = null; cx.notify(); });
    cx.notify();
  }

  setStatus(text, cx, t = this.cur()) {
    if (!t || t.status === text) return;
    t.status = text;
    try { cx?.notify?.(); } catch {}
  }

  async close() {
    this.closed = true;
    if (shared("atelier.popped")) setShared("atelier.popped", false); // its window goes with the helper
    if (this.stale) return;
    if (this.sock) { this.send_({ op: "quit" }); await this.q; this.end?.("the panel closed"); }
  }

  // ---- drawing ----

  render(cx) {
    if (this.stale) return div();
    this.rendered = true;
    this.stopped = false; // drawn again: the run loop starts the processes
    this.closedSeen = shared(CLOSED); // an open panel has used up any earlier close
    const c = palette(), t = theme();
    return v_flex().id("atelier-root").size_full().bg(t.background).text_color(c.text)
      .track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.keystroke === "escape" && this.mode.full) this.view({ type: "esc" }, cx); }) // herdr has the keys
      .on_size_change((size, cx) => { this.size = size; this.place(); })
      .children([driveBar(driveLine("atelier"), t, { check: "mods/atelier/check.svg" })].filter(Boolean))
      .child(this.strip(c, t, cx))
      .child(this.body(c, t, cx));
  }

  strip(c, t, cx) {
    const cur = this.cur();
    const curPath = cur ? (cur.canvas?.path ?? this.savedCanvases[cur.id]) : null;
    // Narrow panels: the pills truncate; the view buttons always stay.
    const pill = (id, label, open, action) => h_flex().id(id).h(26).max_w(150).min_w(44).px(8).gap(4).items_center().rounded(6)
      .text_size(12).bg(open ? t.selected : t.background).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", stop).on_click(action)
      .child(div().truncate().min_w(0).child(label)).child(icon("chevron-down", 12));
    const toggle = (name) => (_e, cx) => { this.menu = this.menu === name ? null : name; cx.notify(); };
    const target = this.agent.target();
    // A label whose button is gone (a click swapped it) no longer shows: its pointer exit may never come.
    const labels = [], buttons = this.viewButtons(labels), hint = labels.includes(this.hint) ? this.hint : null;
    return h_flex().id("strip").h(STRIP).flex_none().px(6).gap(4).items_center().border_b_1().border_color(t.border)
      .child(pill("canvas-pick", curPath ? canvasName(curPath) : "Open a canvas", this.menu === "canvas", toggle("canvas")))
      .child(pill("agent-pick", target ? target.name : "No agent", this.menu === "agent", toggle("agent")))
      .child(div().flex_1())
      .when(Boolean(this.note || hint), (el) => el.child(div().max_w(220).min_w(0).truncate().text_size(11).text_color(t.muted).child(this.note || hint)))
      .children(buttons);
  }

  // The view buttons' labels show in the strip beside them (see iconButton), so this.hint is the hovered one's label.
  viewButtons(labels) {
    const go = (a) => (_e, cx) => { this.menu = null; this.handle.focus(); this.view(a, cx); }; // focus: Esc reaches on_key_down
    const iconButton_ = (id, name, label, action) => {
      labels.push(label);
      return iconButton(id, name, label, action, {
        onHover: (on, cx) => { const h = on ? label : this.hint === label ? null : this.hint; if (h !== this.hint) { this.hint = h; cx.notify(); } },
      });
    };
    const mode = N.modeOf(this.mode);
    if (mode === "popped") return [iconButton_("bring-back", "dock", "Bring Atelier back", go({ type: "panel" }))];
    return [
      iconButton_("refresh", "refresh", "Update the board", (_e, cx) => { this.menu = null; this.reload(cx); }),
      mode === "full" ? iconButton_("full", "collapse", "Show the chat (Esc)", go({ type: "panel" })) : iconButton_("full", "expand", "Full screen", go({ type: "full" })),
      iconButton_("pop-out", "popout", "Pop out into its own window", go({ type: "popOut", frame: this.settings.popFrame })),
    ];
  }

  body(c, t, cx) {
    const cur = this.cur();
    const area = div().id("page").relative().flex_1().min_h(0).overflow_hidden().bg(t.background);
    if (this.menu === "canvas") return area.child(this.canvasMenu(c, t));
    if (this.menu === "agent") return area.child(this.agentMenu(c, t));
    if (this.mode.popped) {
      return area.child(div().absolute().inset_0().flex().items_center().justify_center().p(16)
        .child(h_flex().px(12).py(6).gap(6).items_center().rounded(8).bg(t.popover).border_1().border_color(t.border).text_size(12)
          .child(div().text_color(t.muted).child("Atelier is in its own window ·"))
          .child(div().id("bring-back-note").text_color(c.accent).hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => this.view({ type: "panel" }, cx)).child("Bring back"))));
    }
    const msg = !cur ? "Open a canvas"
      : !this.savedCanvases[cur.id] && !cur.canvas && !cur.status ? "Open a canvas"
      : cur.status;
    return area.when(Boolean(msg), (el) => el.child(div().absolute().inset_0().flex().items_center().justify_center().p(16)
      .child(div().px(12).py(6).rounded(8).bg(t.popover).border_1().border_color(t.border).text_size(12).text_color(t.muted).child(msg))));
  }

  canvasMenu(c, t) {
    const row = (id, title, sub, action) => v_flex().id(id).px(10).py(6).rounded(6).hover((s) => s.bg(t.hover)).on_click(action)
      .child(div().text_size(12.5).text_color(t.foreground).truncate().child(title))
      .child(div().text_size(11).text_color(t.muted).truncate().child(sub));
    const recent = this.settings.recent ?? [];
    return v_flex().p(8).gap(2)
      .child(div().px(10).py(4).text_size(11).text_color(t.muted).child(recent.length ? "Recent canvases" : "No recent canvases"))
      .children(recent.map((p, i) => row(`recent-${i}`, canvasName(p), p, (_e, cx) => this.openFolder(p, cx))))
      .child(div().px(10).pt(10).pb(4).text_size(11).text_color(t.muted).child("Open folder…"))
      .child(h_flex().px(6).gap(6).items_center()
        .child(div().id("folder").flex_1().min_w(0).h(28).on_mouse_down("left", stop)
          .child(Input.new(this.folder).h_full().px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5)))
        .child(h_flex().id("folder-open").h(28).px(10).items_center().rounded(6).text_size(12).bg(t.raised).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.openFolder(this.folder.value(), cx)).child("Open"))
        .child(h_flex().id("folder-browse").h(28).px(10).items_center().rounded(6).text_size(12).bg(t.raised).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.spawn((cx) => this.browse(cx)); }).child("Browse…")));
  }

  agentMenu(c, t) {
    const all = this.agent.list(), cur = this.agent.target();
    return v_flex().p(8).gap(2)
      .child(div().px(10).py(4).text_size(11).text_color(t.muted).child(all.length ? "Context goes to" : "No agent in this space"))
      .children(all.map((a) => h_flex().id(`agent-${a.key}`).px(10).py(6).gap(8).items_center().rounded(6)
        .bg(a.key === cur?.key ? t.selected : t.background).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.menu = null; cx.spawn((cx) => this.agent.pick(a.key, cx)); cx.notify(); })
        .child(div().flex_1().text_size(12.5).child(a.name)).child(div().text_size(11).text_color(t.muted).child(a.status))));
  }
}
