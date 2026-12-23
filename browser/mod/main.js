// A single-tab browser pane. The herdr-web helper (bin/herdr-web, source in helpers/web) owns every WebKit tab,
// the user's and each agent's; panel-header displays all open Browser and agent tabs in its unified strip and tells
// this mod which tab is active via shared "panel.active". This mod renders only the single toolbar + page area.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { exec, appHome, checking, notify, nextCommand, theme, settings, spaces, panes, shared, setShared, openOverlay, layout, window, run, focused, terminals } from "herdr";
import { devlog } from "./devlog.js";
const log = devlog("browser");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload
import net from "net";
import { readFile, exists } from "fs/promises";
import { driveLine, driveHeight, driveBar } from "./drivebar.js";
import { DEVICE_PRESETS, DEFAULT_PRESET_ID, deviceFromPreset, customDevice, effectiveSize, fitScale, viewportOp, sanitizeSavedDevice } from "./devices.js";

const BAR = 36;
const DEVICE_BAR = 32;
const DIALOGS = ["herdr-browser.dialog", "usage-limits.open"]; // set while an overlay over the page is open
// Set by the side panel's header (panel-header) when the person hides the panel. A hidden copy stays alive and gets no close(), so this is
// what ends the helper (every tab, agents’ too); drawing again, or an agent’s next tool call, starts it.
const CLOSED = "panel.closed";
// Herdr binds cmd-t/cmd-w to its own tabs. Deeper key contexts win, so these reach the panel first.
const BINDINGS = [
  { keystroke: "cmd-t", action: "herdr_browser::new_tab", context: "HerdrBrowser" },
  { keystroke: "cmd-w", action: "herdr_browser::close_tab", context: "HerdrBrowser" },
];
const KEYS_ID = JSON.stringify(BINDINGS); // part of the signature: a hot reload that changes BINDINGS binds anew
// Herdr can apply a keys.json change up to ~10 s late (its poll fallback when a file event is missed), and
// that apply clears our bindings again: keep rebinding this long after the file changes.
const KEYS_SETTLE = 12000;
const MARKS = "panel.marks"; // {pause key: true} while an agent's marks are on that tab; every panel writes its own keys
const CLEAR_MARKS = "panel.clearMarks"; // {tab: pause key, at}: the person pressed Clear marks in the bar
const OPEN = "herdr-browser.open"; // {url, at}: a localhost link from a terminal (see link.js)

const findNode = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => findNode(c, id)).find(Boolean));
// The docked panel is open on the browser: true even when Herdr skips a frame (it can stall about every 30 s), which
// "did this copy draw since the last tick" alone reads as closed, hiding the page until the pointer moves over it.
const panelOpen = () => {
  const root = layout(), panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  return Boolean(panel && !panel.hidden && body?.active === "browser" && window()?.visible !== false);
};
// The docked panel shows another of its panels, or is hidden: the page is surely off screen (elsewhere, a float or
// another layout, the ticks decide).
const panelLeft = () => {
  const root = layout(), body = findNode(root, "panel-body");
  return Boolean(body?.children?.some((c) => c.id === "browser") && (body.active !== "browser" || findNode(root, "panel")?.hidden));
};

// Each layout docks the panel with its own margins: remember the last measured ones per layout, so a panel opened from
// a key or a link shows the page before the pointer has crossed it.
const gapsKey = () => `gaps:${shared("layout") ?? "?"}`;

const STAGE_KEY = "herdr-chat.stage";
const PANES_KEY = "herdr-chat.panes";

// A picked element is page text: paste it by itself only where an agent reads it. A shell without bracketed paste
// would run its lines.
const agentFocused = () => {
  const f = focused();
  return Boolean(f && (f.agent || panes().find((p) => p.terminal === f.terminal)?.program?.agent));
};

const chatFocused = () => {
  const f = focused();
  const cp = f?.pane ? shared(PANES_KEY)?.[f.pane] : null;
  return cp ? { pane: f.pane, ...cp } : null;
};

const stageToChat = (item) => {
  const prev = shared(STAGE_KEY);
  const now = Date.now();
  const list = (Array.isArray(prev) ? prev : prev && typeof prev === "object" ? [prev] : [])
    .filter((x) => x && typeof x === "object" && !x.consumed && (!x.at || now - x.at < 10 * 60 * 1000));
  setShared(STAGE_KEY, [...list.slice(-15), item]);
};

const utf8 = (bytes) => decodeURIComponent(Array.from(bytes, (b) => "%" + b.toString(16).padStart(2, "0")).join(""));

// Herdr's socket read gives up after about 30 s without data though the socket is fine: read on. Taken for a lost
// connection, it made herdr-web show the person's own tab until the panel was back a second later: that page flashed.
const quietRead = (e) => /temporarily unavailable|os error 35|WouldBlock|timed out/i.test(String(e?.message ?? e));

const wait = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));
// The host of an http(s) URL, lowercased; "" for anything else (about:blank, data:).
const host = (url) => (/^https?:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/i.exec(url ?? "")?.[1] ?? "").toLowerCase();

// The shown group's tabs and the selected tab's live fields, from the helper's last `groups` event and `tab` events.
function groupView(groups, shown, live, webId) {
  const tabs = (groups?.find((g) => g.id === shown)?.tabs ?? []).map((x) => ({ id: x.id, url: x.url ?? "", title: x.title ?? "", active: Boolean(x.active) }));
  const a = (webId ? tabs.find((x) => x.id === webId) : null) ?? tabs.find((x) => x.active), l = (a && live.get(a.id)) || {};
  return { tabs, url: a?.url ?? "", loading: Boolean(l.loading), canBack: Boolean(l.canBack), canForward: Boolean(l.canForward) };
}

// A `tab` event's url, title and active flag, applied to the groups event it belongs to. A tab that event doesn't
// list yet waits for the next `groups`.
function patchTab(groups, m) {
  for (const g of groups ?? []) {
    const t = g.tabs?.find((x) => x.id === m.id);
    if (!t) continue;
    t.url = m.url ?? t.url;
    t.title = m.title ?? t.title;
    if (m.active) for (const x of g.tabs) x.active = x === t;
    return;
  }
}

// pkill -f matches this regex against whole command lines: it names one port file and nothing longer (port-12, not port-123).
const stopPattern = (pf) => `--port-file ${pf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`;

export default class Browser extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Search or enter address" });
    this.input.on("submit", (_e, cx) => this.navigate(this.input.value(), cx));
    this.input.on("focus", () => { this.editing = true; });
    // Leaving the URL bar shows the page's address again, as browsers do.
    this.input.on("blur", () => { this.editing = false; if (this.state.url && this.state.url !== "about:blank") this.input.set_value(this.state.url); });
    this.state = { connected: null, url: "", loading: false, canBack: false, canForward: false, selecting: false };
    this.status = "Starting browser…";
    this.nq = Promise.resolve();
    this.live = new Map(); // tab id -> { loading, canBack, canForward }, from `tab` events
    try { this.savedUrls = JSON.parse(localStorage.getItem("browser.urls") ?? "{}") ?? {}; } catch { this.savedUrls = {}; }
    this.lastCloseAt = 0;
    this.createdAt = new Map();
    this.lastPublishedTabs = "";
    this.openedUrlAt = 0;
    this.activePanelTab = { tab: "browser:1", group: "user", webId: "browser:1" };
    this.customW = InputState.new({ placeholder: "412" });
    this.customH = InputState.new({ placeholder: "924" });
    this.customW.on("submit", (_e, cx) => this.applyCustomDevice(cx));
    this.customH.on("submit", (_e, cx) => this.applyCustomDevice(cx));
    this.deviceMenuOpen = false;
    this.syncedViewports = new Map();
    try { this.lastDevicePreset = sanitizeSavedDevice(JSON.parse(localStorage.getItem("browser.devicePreset") ?? "null")) ?? deviceFromPreset(DEFAULT_PRESET_ID); } catch { this.lastDevicePreset = deviceFromPreset(DEFAULT_PRESET_ID); }
    this.tabDevices = {};
    try {
      const rawTabs = JSON.parse(localStorage.getItem("browser.tabDevices") ?? "{}") ?? {};
      if (rawTabs && typeof rawTabs === "object") {
        for (const [id, v] of Object.entries(rawTabs)) {
          const d = sanitizeSavedDevice(v);
          if (d) this.tabDevices[id] = d;
        }
      }
    } catch {}
    this.stopped = true; // no helper until this copy is drawn: a reload or a restart can come with the panel closed
    this.closedSeen = shared(CLOSED); // an earlier close is not news
    this.clearedAt = shared(CLEAR_MARKS)?.at ?? 0;
    this.bindKeys(undefined, cx);
    if (checking()) return;
    log("init", { loaded: LOADED });
    log.watchGaps(cx);
    cx.timer.every(3000, (cx) => this.watchKeys(cx));
    cx.timer.every(250, (cx) => this.nativeTick(cx));
    // A hidden copy doesn't draw (or an overlay opened above the native view): hide the page within a frame, not at the
    // next ticks (until then it stayed over the new panel). Nothing to do while the page is hidden.
    cx.timer.every(16, () => {
      if (this.shown && (panelLeft() || this.dialogOpen())) {
        this.nraw({ op: "hide" }); this.shown = false; this.lastRect = ""; this.rendered = false;
      } else if (!this.shown && this.lateSince && this.nsock && !this.stopped && panelOpen() && !this.pickLate(shared("panel.active"))) this.nativeSync();
    });
    cx.timer.every(50, (cx) => {
      const open = this.dialogOpen();
      if (open !== this.lastDialogOpen) {
        this.lastDialogOpen = open;
        if (!open && !this.stopped && this.nsock && panelOpen()) { this.nativeSync(); cx.notify(); }
      }
      if (!this.stopped && this.nsock) this.openRequested();
    });
    cx.spawn(async (cx) => {
      for (;;) { if ((await nextCommand()) === "focus") this.handle.focus(); cx.notify(); }
    });
    cx.spawn(async (cx) => this.run(cx));
  }

  saveUrls() {
    try { localStorage.setItem("browser.urls", JSON.stringify(this.savedUrls)); } catch {}
  }

  saveDevices() {
    try {
      localStorage.setItem("browser.devicePreset", JSON.stringify(this.lastDevicePreset));
      localStorage.setItem("browser.tabDevices", JSON.stringify(this.tabDevices));
    } catch {}
  }

  activeWebId() {
    return this.activePanelTab?.webId ?? this.state.tabs?.find((t) => t.active)?.id ?? "browser:1";
  }

  activeDevice() {
    if ((this.activePanelTab?.group ?? "user") !== "user") return null;
    return this.tabDevices[this.activeWebId()] ?? null;
  }

  chromeHeight() {
    const zoom = Number(settings()?.zoom) || 1;
    return (BAR + (this.activeDevice() ? DEVICE_BAR : 0)) * zoom + driveHeight(driveLine("browser")); // the drive line sits above the bar
  }

  syncViewportFor(webId, force = false) {
    if (!this.nsock || !webId) return;
    const dev = this.tabDevices[webId] ?? null;
    const op = viewportOp(dev, webId);
    const key = JSON.stringify(op);
    if (!force && this.syncedViewports.get(webId) === key) return;
    this.syncedViewports.set(webId, key);
    this.nraw(op);
  }

  applyDevice(dev, cx) {
    const id = this.activeWebId();
    if (dev) {
      this.tabDevices[id] = dev;
      this.lastDevicePreset = dev;
    } else {
      delete this.tabDevices[id];
    }
    this.deviceMenuOpen = false;
    this.saveDevices();
    this.syncViewportFor(id, true);
    this.nativeSync();
    cx?.notify();
  }

  toggleDevice(cx) {
    if ((this.activePanelTab?.group ?? "user") !== "user") return;
    if (this.activeDevice()) return this.applyDevice(null, cx);
    return this.applyDevice(this.lastDevicePreset ?? deviceFromPreset(DEFAULT_PRESET_ID), cx);
  }

  selectPreset(presetId, cx) {
    const fit = this.activeDevice()?.fit ?? this.lastDevicePreset?.fit ?? true;
    this.applyDevice(deviceFromPreset(presetId, { rotated: false, fit }), cx);
  }

  rotateDevice(cx) {
    const dev = this.activeDevice();
    if (!dev) return;
    this.applyDevice({ ...dev, rotated: !dev.rotated }, cx);
  }

  toggleFit(cx) {
    const dev = this.activeDevice();
    if (!dev) return;
    this.applyDevice({ ...dev, fit: dev.fit === false }, cx);
  }

  openDeviceMenu(cx) {
    if ((this.activePanelTab?.group ?? "user") !== "user") return;
    this.deviceMenuOpen = !this.deviceMenuOpen;
    if (this.deviceMenuOpen) {
      const ref = this.activeDevice() ?? this.lastDevicePreset ?? deviceFromPreset(DEFAULT_PRESET_ID);
      const { width, height } = effectiveSize(ref);
      this.customW.set_value(String(width));
      this.customH.set_value(String(height));
      if (this.shown) { this.nraw({ op: "hide" }); this.shown = false; this.lastRect = ""; }
    } else {
      this.nativeSync();
    }
    cx?.notify();
  }

  applyCustomDevice(cx) {
    const fit = this.activeDevice()?.fit ?? this.lastDevicePreset?.fit ?? true;
    const base = this.activeDevice() ?? this.lastDevicePreset;
    const dev = customDevice(this.customW.value(), this.customH.value(), {
      platform: base?.platform || "Mobile",
      ua: base?.ua,
      fit,
    });
    this.applyDevice(dev, cx);
  }

  // Herdr reinstalls its keys, clearing ours, whenever keys.json's mtime changes (a save without edits too) or
  // the file is missing (then on every poll). So track the same signal: the mtime, read with stat.
  watchKeys(cx) {
    if (this.statting || this.stopped) return;
    this.statting = true;
    cx.spawn(async (cx) => {
      let mtime = null;
      try {
        const r = await exec("/usr/bin/stat", ["-f", "%Fm", `${appHome()}/keys.json`], { timeout: 5000 });
        if (r.code === 0) mtime = r.stdout.trim() || null;
      } catch {}
      this.statting = false;
      if (!this.closed) this.bindKeys(mtime, cx);
    });
  }

  // Bindings are the app's, shared by every copy. `mtime` is keys.json's ("<s>.<ns>"), null when it is
  // missing, undefined from init (not read yet). Bind when these BINDINGS aren't in yet, on a new mtime (an
  // older one too: a restored file), on every tick until KEYS_SETTLE past the mtime (herdr may apply it late),
  // and on every tick while the file is missing. The signature is only recorded once bound, so a skipped tick
  // tries again. bind_keys appends: a rebind herdr didn't clear leaves a harmless duplicate until its next reload.
  bindKeys(mtime, cx) {
    const k = (globalThis.__herdrBrowserKeyState ??= {}); // not __herdrBrowserKeys: older copies kept a string there
    const now = Date.now(), fresh = `${KEYS_ID}\n`;
    let sig;
    if (mtime === undefined) {
      if (k.sig?.startsWith(fresh)) return; // a copy with these BINDINGS bound them; the stat ticks keep them in
      sig = fresh;
    } else {
      sig = `${fresh}${mtime ?? "missing"}`;
      const was = k.sig;
      const due = mtime === null || (was !== fresh && was !== sig) || (k.bound ?? 0) < Number(mtime) * 1000 + KEYS_SETTLE;
      if (!due) { k.sig = sig; return; } // bound, and nothing herdr did since
    }
    if (now - (k.bound ?? 0) < 2000 && k.sig === sig) return; // another copy of the panel just did it
    try { cx.bind_keys(BINDINGS); k.bound = now; k.sig = sig; } catch (e) { console.log(`herdr-browser keys: ${e?.message ?? e}`); }
  }

  // One connection at a time; any read or write failure ends it and the next try starts a second later.
  async run(cx) {
    this.webBin = `${appHome()}/bin/herdr-web`;
    try { this.hpid = parseInt((await exec("/bin/sh", ["-c", "echo $PPID"])).stdout, 10) || 0; } catch { this.hpid = 0; }
    try { this.appBin = String((await exec("/bin/ps", ["-o", "comm=", "-p", String(this.hpid)])).stdout).trim(); } catch {}
    while (!this.closed) {
      if (this.stopped) { await wait(cx, 250); continue; }
      try {
        await this.nativeSession(cx);
      } catch (e) {
        log.error("session", e);
        this.setStatus(`Browser error: ${e?.message ?? e}`, cx);
      }
      if (this.closed) return;
      await wait(cx, 1000);
    }
  }

  nativeDir() { return `${appHome()}/data/herdr-web`; }

  async nativeOpen() {
    let text;
    try { text = String(await readFile(`${this.nativeDir()}/port-${this.hpid}`, "utf8")); } catch { return null; }
    const [port, token] = text.trim().split("\n");
    if (!port || !token) return null;
    try {
      const s = await net.connect("127.0.0.1", Number(port));
      await s.write(JSON.stringify({ op: "hello", token, v: 2, role: "panel" }) + "\n");
      return s;
    } catch { return null; }
  }

  async nativeSession(cx) {
    let s = await this.nativeOpen();
    if (!s) {
      if (!(await exists(this.webBin))) return this.setStatus("Browser helper not installed", cx);
      const dir = this.nativeDir(), pf = `${dir}/port-${this.hpid}`;
      // $PPID is Herdr: the helper follows that pid's window and exits with it.
      await exec("/bin/sh", ["-c", 'mkdir -p "$1" && chmod 700 "$1" && rm -f "$2" && (nohup "$3" --herdr-pid $PPID --port-file "$2" >>"$1/helper-$PPID.log" 2>&1 &)', "sh", dir, pf, this.webBin]);
      for (let i = 0; i < 50 && !s && !this.closed; i++) { await wait(cx, 100); s = await this.nativeOpen(); }
      if (!s) { this.setStatus("The native view didn't start", cx); await wait(cx, 1000); return; }
    }
    this.nsock = s;
    this.themeSock = s;
    this.sentBg = null;
    this.nq = Promise.resolve();
    this.groups = undefined; // the helper's groups event, with `tab` events patched in
    this.shownGroup = "user";
    this.shownSent = null; // a new helper shows "user" until told otherwise
    this.createdAt.clear();
    this.syncedViewports.clear();
    this.live.clear();
    this.stale = false;
    this.shown = false;
    this.lastRect = "";
    this.nativeState();
    const ended = new Promise((resolve) => { this.nend = resolve; });
    const since = Date.now();
    let why = "the panel ended it", quiet = 0;
    log("link-up");
    cx.notify();
    (async () => {
      let buf = [];
      for (;;) {
        let b;
        try { b = await s.read(); } catch (e) {
          if (this.nsock === s && quietRead(e)) { if (!quiet++) log("link-quiet", { why: String(e?.message ?? e) }); continue; }
          why = `read failed: ${e?.message ?? e}`;
          break;
        }
        if (b === null || b === undefined) { why = "the helper closed it"; break; }
        for (const byte of b) {
          if (byte !== 10) { buf.push(byte); continue; }
          let m = null;
          try { m = JSON.parse(utf8(buf)); } catch {}
          buf = [];
          if (m) { try { this.nativeEvent(m, cx); } catch {} }
        }
      }
      if (this.nsock === s) this.nsock = null;
      this.nend?.();
    })();
    await ended;
    log("link-down", { why, ms: Date.now() - since, quiet });
    if (this.nsock === s) this.nsock = null;
    try { await s.close?.(); } catch {}
    this.forgetHelper();
    this.shown = false;
    if (this.stale) {
      // A helper whose hello has no `v` is an older build that can't show groups. Stop that one only (found by
      // its port file, never by name: other Herdr windows have their own); the next try starts the current one.
      this.setStatus("Updating the browser helper…", cx);
      try { await exec("/usr/bin/pkill", ["-f", "--", stopPattern(`${this.nativeDir()}/port-${this.hpid}`)]); } catch {}
      this.stale = false;
    }
    cx.notify();
  }

  nraw(m) {
    const s = this.nsock;
    if (!s) return;
    this.nq = this.nq.then(() => s.write(JSON.stringify(m) + "\n")).catch(() => {});
  }

  nativeEvent(m, cx) {
    if (m.ev === "hello") {
      if (!(m.v >= 2)) { this.stale = true; this.nend?.(); }
    } else if (m.ev === "key") return this.nativeKey(m, cx);
    else if (m.ev === "groups") {
      this.groups = Array.isArray(m.groups) ? m.groups : [];
      this.helper = m.helper;
      const was = this.shownGroup;
      this.shownGroup = typeof m.shown === "string" ? m.shown : "user";
      // Whose tab is on screen, and what was asked for: a page that flashes shows here as two lines close together.
      if (this.shownGroup !== was) log("shown", { group: this.shownGroup, was, asked: this.shownSent, picked: this.activePanelTab?.tab ?? null });
      this.view = m.view?.on ? m.view : null; // agents see the shown tab until view.until (a pick started it)
      const ids = new Set(this.groups.flatMap((g) => (g.tabs ?? []).map((t) => t.id)));
      for (const id of this.live.keys()) if (!ids.has(id)) this.live.delete(id);
      this.publishTabs();
      this.syncMarks();
      this.syncPanelTabs(cx);
    } else if (m.ev === "tab") {
      if (typeof m.id !== "string") return;
      this.live.set(m.id, { loading: Boolean(m.loading), canBack: Boolean(m.canBack), canForward: Boolean(m.canForward) });
      patchTab(this.groups, m);
      this.publishTabs();
      this.nativeState();
    } else if (m.ev === "viewport") {
      if (typeof m.id !== "string" || !(Number(m.width) > 0) || !(Number(m.height) > 0)) return;
      const base = this.tabDevices[m.id] ?? this.lastDevicePreset;
      const dev = customDevice(m.width, m.height, { platform: base?.platform || "Mobile", ua: base?.ua, fit: base?.fit !== false });
      this.tabDevices[m.id] = dev;
      this.lastDevicePreset = dev;
      this.syncedViewports.set(m.id, JSON.stringify(viewportOp(dev, m.id)));
      if (m.final) this.saveDevices();
    } else if (m.ev === "selecting") {
      this.state = { ...this.state, selecting: Boolean(m.on), pickAgent: m.on ? m.agent ?? null : null };
    } else if (m.ev === "picked") {
      this.state = { ...this.state, selecting: false, pickAgent: null };
      if (m.cancel || m.agent) this.multiPick = false;
      if (!m.cancel) {
        const targetChat = !m.agent ? chatFocused() : null;
        if (m.agent) notify({ title: `Element sent to ${m.agent}`, body: m.summary ?? "Element", level: "success" });
        else if (targetChat) {
          stageToChat({
            id: `browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            pane: targetChat.pane,
            chat: targetChat.chat ?? null,
            source: "browser",
            title: m.summary || "",
            subtitle: "Page element",
            text: m.xml || m.summary || "",
            images: m.shot ? [m.shot] : [],
            focus: !this.multiPick,
            at: Date.now(),
          });
          const label = m.summary ?? "Element";
          if (this.multiPick) {
            this.state = { ...this.state, selecting: true };
            this.tabOp("pick", { on: true });
          }
          notify({
            title: `Element added to ${targetChat.name || targetChat.provider || "chat"}`,
            body: this.multiPick ? `${label} — pick another, or Esc to stop` : label,
            level: "success",
          });
        } else if (this.multiPick && agentFocused()) {
          // The helper put the XML on the clipboard: paste it into the focused agent (no Enter), then pick again,
          // so several elements gather in the agent's prompt before the person writes and sends it. Esc or Select stops.
          run("terminal.paste");
          this.state = { ...this.state, selecting: true };
          this.tabOp("pick", { on: true });
          notify({ title: "Element added to the terminal", body: `${m.summary ?? "Element"} — pick another, or Esc to stop`, level: "success" });
        } else notify({ title: "Element copied", body: `${m.summary ?? "Element"} — XML copied to clipboard; paste it into the chat`, level: "success" });
      }
    } else if (m.ev === "error") return this.showError(String(m.message ?? "Browser error"), cx);
    else return;
    cx.notify();
  }

  // Shortcuts pressed while the page has the keyboard (the helper took them; Herdr was not the key window).
  // Every panel copy gets them: only the one showing the page acts, or each copy would open its own tab.
  nativeKey(m, cx) {
    if (!this.shown) return;
    if (m.name === "newtab") this.newTab();
    else if (m.name === "closetab") this.closeTab();
    else if (m.name === "toggledevice") this.toggleDevice(cx);
    else if (m.name === "focusurl") { this.editing = true; this.input.focus(); this.input.select_all?.(); }
    cx.notify();
  }

  nativeState() {
    const group = this.activePanelTab?.group ?? this.shownGroup;
    const webId = this.activePanelTab?.webId;
    const v = groupView(this.groups, group, this.live, webId);
    this.state = { ...this.state, connected: true, ...v, group, groups: this.groups, view: this.view };
    const shownUrl = v.url && v.url !== "about:blank" ? v.url : "";
    if (!this.editing && this.input.value() !== shownUrl) this.input.set_value(shownUrl);
  }

  // Publishes user tab titles and active-tab agent browser tabs for panel-header.
  // Only while connected: an old helper's id would tell panel-header that a live pause is of an earlier run, and end it.
  publishTabs() {
    if (!this.nsock || !Array.isArray(this.groups)) return;
    const titles = {};
    let urlsDirty = false;
    for (const tab of this.groups.find((g) => g.id === "user")?.tabs ?? []) {
      titles[tab.id] = tab.title || host(tab.url) || (tab.url && tab.url !== "about:blank" ? tab.url : "") || "Browser";
      if (tab.url && tab.url !== "about:blank" && this.savedUrls[tab.id] !== tab.url) {
        this.savedUrls[tab.id] = tab.url;
        urlsDirty = true;
      }
    }
    if (urlsDirty) this.saveUrls();

    const agents = [];
    const activeTab = spaces().find((s) => s.active)?.tabs.find((t) => t.active);
    if (activeTab) {
      const here = new Set(panes().filter((p) => p.tab === activeTab.id && p.terminal).map((p) => p.terminal));
      for (const g of this.groups) {
        if (g.owner === "user" || !g.terminal || !here.has(g.terminal)) continue;
        for (const tab of g.tabs ?? []) {
          agents.push({
            tabId: `browser-agent:${g.id}:${tab.id}`,
            group: g.id,
            webId: tab.id,
            label: tab.title || host(tab.url) || g.name || "Agent",
            agent: g.name || "agent",
            terminal: g.terminal || "",
          });
        }
      }
    }
    // For the pause (panel/lib/owners.js): which helper run this is, and every agent's tabs, in all chats.
    const own = this.groups.filter((g) => g.owner !== "user").flatMap((g) => (g.tabs ?? []).map((tab) => `browser-agent:${g.id}:${tab.id}`));
    const next = { titles, agents, helper: this.helper, own };
    const key = JSON.stringify(next);
    if (key !== this.lastPublishedTabs) {
      this.lastPublishedTabs = key;
      setShared("browser.tabs", next);
    }
  }

  // The marks agents drew (browser_mark): tells the bar which tabs have some, and passes its Clear marks on.
  syncMarks() {
    const c = shared(CLEAR_MARKS), own = {};
    const press = c?.at > this.clearedAt ? c.tab : null;
    if (press) this.clearedAt = c.at;
    if (!this.nsock || !Array.isArray(this.groups)) return;
    const all = this.groups.some((g) => g.tabs?.some((t) => t.marks)) ? terminals() : [];
    for (const g of this.groups) {
      const ended = g.owner !== "user" && g.terminal && all.length > 0 && !all.some((t) => t.address === g.terminal && t.state !== "finished");
      for (const tab of g.tabs ?? []) {
        const key = g.owner === "user" ? tab.id : `browser-agent:${g.id}:${tab.id}`;
        if (key === press || (ended && tab.marks)) this.nraw({ op: "clearMarks", id: tab.id });
        if (tab.marks) own[key] = true;
      }
    }
    this.publishMarks(own);
  }
  publishMarks(own) {
    const was = shared(MARKS) ?? {};
    const next = { ...Object.fromEntries(Object.entries(was).filter(([k]) => !k.startsWith("browser"))), ...own };
    if (Object.keys(next).sort().join() !== Object.keys(was).sort().join()) setShared(MARKS, next);
  }

  // Its helper is gone. An agent may start the next one while this panel is hidden: the old id would make panel-header drop
  // that one's pauses unanswered. Not known is fine: it takes them, and ends none.
  forgetHelper() {
    const { helper, own, ...rest } = shared("browser.tabs") ?? {};
    if (!helper || helper !== this.helper) return; // another copy is connected to the next one
    this.lastPublishedTabs = "";
    setShared("browser.tabs", rest);
    this.publishMarks({});
  }

  // The pick in "panel.active" is not this chat's yet (panel-header follows a switch a moment later), or it has no
  // Browser tab: wait, for a second at most while the panel is open, or the wrong page shows for a moment.
  pickLate(act) {
    const sp = spaces()?.find((p) => p.active);
    const here = !sp || act?.space === undefined || (act.space === sp.id && (act.session ?? null) === (sp.tabs?.find((t) => t.active)?.id ?? null));
    if (!act || (here && act.browser)) {
      if (this.lateSince) log("pick-in", { ms: Date.now() - this.lateSince, tab: act?.browser?.tab ?? null, shown: Boolean(this.shown) });
      this.lateSince = 0;
      return false;
    }
    if (!panelOpen()) { this.lateSince = 0; return true; }
    if (!this.lateSince) { this.lateSince = Date.now(); log("pick-late", { why: here ? "no Browser tab here" : "still the last chat's", tab: act.browser?.tab ?? null, shown: Boolean(this.shown) }); }
    return Date.now() - this.lateSince < 1000;
  }

  // Keeps herdr-web synchronized with the single tab selected in panel-header ("panel.active").
  syncPanelTabs(cx) {
    if (!this.nsock || !this.groups) return;
    const act = shared("panel.active");
    let urlsDirty = false;
    for (const c of act?.closed ?? []) {
      if (c.kind !== "browser" || !(c.at > this.lastCloseAt)) continue;
      this.lastCloseAt = c.at;
      const closedId = c.webId || c.id;
      this.nraw({ op: "close", id: closedId });
      this.syncedViewports.delete(closedId);
      if (this.tabDevices[closedId]) {
        delete this.tabDevices[closedId];
        this.saveDevices();
      }
      if (c.id && this.savedUrls[c.id]) {
        delete this.savedUrls[c.id];
        urlsDirty = true;
      }
    }
    if (urlsDirty) this.saveUrls();
    if (this.pickLate(act)) return;

    const b = act?.browser ?? { tab: "browser:1", group: "user", webId: "browser:1" };
    this.activePanelTab = b;
    const grp = this.groups.find((g) => g.id === b.group);
    const existing = grp?.tabs?.find((t) => t.id === b.webId);

    if (b.group === "user") {
      if (!existing) {
        const now = Date.now();
        if (now - (this.createdAt.get(b.webId) ?? 0) > 1500) {
          this.createdAt.set(b.webId, now);
          const reqUrl = b.openUrl?.tab === b.tab && b.openUrl.at > this.openedUrlAt ? b.openUrl.url : null;
          if (reqUrl) this.openedUrlAt = b.openUrl.at;
          let initUrl = reqUrl || this.savedUrls[b.tab];
          if (!initUrl) {
            const pending = shared(OPEN);
            if (pending?.url && pending.at > (this.openedAt ?? 0) && now - pending.at <= 15000) {
              this.openedAt = pending.at;
              initUrl = pending.url;
            }
          }
          initUrl ||= "about:blank";
          this.nraw({ op: "tab", id: b.webId, group: "user", url: initUrl });
          this.syncViewportFor(b.webId, true);
          if (initUrl === "about:blank" && cx) {
            this.editing = true;
            this.input.set_value("");
            this.input.focus();
          }
        }
      } else {
        if (this.shownSent !== "user") {
          this.shownSent = "user";
          this.nraw({ op: "show", group: "user" });
        }
        if (!existing.active) this.nraw({ op: "select", id: b.webId });
        this.syncViewportFor(b.webId);
        if (b.openUrl?.tab === b.tab && b.openUrl.at > this.openedUrlAt) {
          this.openedUrlAt = b.openUrl.at;
          this.nraw({ op: "go", id: b.webId, url: b.openUrl.url });
        }
      }
    } else if (existing) {
      if (this.deviceMenuOpen) this.deviceMenuOpen = false;
      if (this.shownSent !== b.group) {
        this.shownSent = b.group;
        this.nraw({ op: "show", group: b.group });
      }
      if (!existing.active) this.nraw({ op: "select", id: b.webId });
    }
    this.nativeState();
  }

  // A link from link.js or chat: open it in the active empty user tab, else open a new Browser panel tab.
  openRequested() {
    const o = shared(OPEN);
    if ((!this.rendered && !panelOpen()) || !this.groups || !o?.url || !(o.at > (this.openedAt ?? 0)) || Date.now() - o.at > 15000) return;
    this.openedAt = o.at;
    const isUserTab = (this.activePanelTab?.group ?? "user") === "user";
    const activeId = this.activeWebId();
    const curUrl = (this.state.url && this.state.url !== "about:blank") ? this.state.url : (this.savedUrls[activeId] || "");
    if (isUserTab && (!curUrl || curUrl === "about:blank")) this.tabOp("go", { url: o.url });
    else if (shared("panel.active")) setShared("panel.ask", { op: "new", id: "browser", url: o.url, at: Date.now() });
    else this.tabOp("go", { url: o.url });
  }

  // An op on the currently selected Browser panel tab; the helper reads the tab's string id.
  tabOp(op, extra) {
    const id = this.activePanelTab?.webId ?? this.state.tabs?.find((t) => t.active)?.id;
    this.nraw({ op, ...(id ? { id } : {}), ...extra });
  }

  // The person's own press in the toolbar, the address bar or a shortcut here: it pauses an agent that uses the tab. A page
  // opened from a link or for an agent goes through tabOp or nraw, without the mark.
  personOp(op, extra) { this.tabOp(op, { ...extra, person: true }); }

  // Where the page area is, in window units. Mouse events carry the panel's bounds; between them the panel is
  // assumed flush with the window's right and bottom edges (as the layout docks it), so a resize follows.
  trackBounds(e) {
    const b = e.bounds;
    if (!b || !(b.width > 0)) return;
    let vp;
    try { vp = globalThis.window.viewport_size(); } catch { return; }
    this.gapR = vp.width - (b.x + b.width);
    this.gapB = vp.height - (b.y + b.height);
    try { localStorage.setItem(gapsKey(), JSON.stringify([this.gapR, this.gapB])); } catch {}
    this.nativeSync();
  }

  pageRect() {
    if (this.gapR == null) { try { [this.gapR, this.gapB] = JSON.parse(localStorage.getItem(gapsKey()) ?? "[null,null]"); } catch {} }
    if (this.gapR == null || !this.size) return null;
    let vp;
    try { vp = globalThis.window.viewport_size(); } catch { return null; }
    const chrome = this.chromeHeight();
    const w = this.size.width, h = this.size.height - chrome;
    if (w < 8 || h < 8) return null;
    return { x: Math.round(vp.width - this.gapR - w), y: Math.round(vp.height - this.gapB - this.size.height + chrome), w: Math.round(w), h: Math.round(h), vw: Math.round(vp.width), vh: Math.round(vp.height) };
  }

  nativeSync() {
    if (!this.nsock || this.dialogOpen()) return;
    const r = this.pageRect();
    if (!r) return;
    if (!this.shown) { // the right tab first, then the window; a page on screen stays until the next one is picked
      if (this.pickLate(shared("panel.active"))) return;
      this.syncPanelTabs();
    }
    const key = JSON.stringify(r);
    if (key !== this.lastRect) { this.lastRect = key; this.nraw({ op: "rect", ...r }); } else this.nraw({ op: "lease" });
    this.shown = true;
  }

  // Each tick: renew the lease if this copy drew since the last one (a hidden panel doesn't draw), else hide.
  // The page window sits above Herdr, so a Herdr dialog over the page area would be hidden behind it.
  dialogOpen() {
    if (this.covered || this.deviceMenuOpen) return true;
    return DIALOGS.some((k) => {
      const v = shared(k);
      return typeof v === "string" && v !== "closed" && Date.now() - Number(v) < 30 * 60 * 1000;
    });
  }

  // Herdr's own overlays (palette, Settings, menus) set no dialog key and no mod API lists them: ask the app while
  // the panel is open. Notifications don't count: they come often and leave on their own.
  watchOverlays(cx) {
    if (this.asking || !this.appBin || !(this.rendered || panelOpen())) return;
    this.asking = true;
    cx.spawn(async () => {
      try {
        const { overlays } = JSON.parse((await exec(this.appBin, ["status"])).stdout);
        this.covered = overlays.some((name) => name !== (layout()?.toast ?? "toast"));
      } catch { this.covered = false; }
      this.asking = false;
    });
  }

  nativeTick(cx) {
    const closed = shared(CLOSED);
    if (closed !== this.closedSeen) { this.closedSeen = closed; this.stopped = true; }
    // Repeated until the socket ends: a close that came while the helper was still starting reaches it too.
    if (this.stopped) { this.nraw({ op: "quit" }); this.shown = false; this.lastRect = ""; this.rendered = false; return; }
    if (!this.nsock) { this.rendered = false; return; }
    const bg = theme().background; // before opening tabs: an empty tab and the window show this until a page paints
    if (bg && bg !== this.sentBg && this.nsock === this.themeSock) { this.sentBg = bg; this.nraw({ op: "theme", bg }); }
    this.syncMarks();
    this.syncPanelTabs(cx);
    this.openRequested();
    this.watchOverlays(cx);
    if (this.dialogOpen()) {
      if (this.shown) { this.nraw({ op: "hide" }); this.shown = false; this.lastRect = ""; }
      this.rendered = false;
      return;
    }
    const open = panelOpen();
    if (this.rendered || open) this.nativeSync();
    else if (this.shown) { this.nraw({ op: "hide" }); this.shown = false; this.lastRect = ""; }
    this.rendered = false;
    if (this.shown || open) cx.notify(); // draws again only if shown: that is what the next lease checks
  }

  showError(text, cx) {
    this.error = text;
    this.errorTimer?.cancel();
    this.errorTimer = cx.timer.after(5000, (cx) => { this.error = null; cx.notify(); });
    cx.notify();
  }

  setStatus(text, cx) {
    if (this.status === text) return;
    this.status = text;
    cx.notify();
  }

  resized(size, cx) {
    this.size = size;
    this.nativeSync();
    cx.notify();
  }

  // The helper turns typed text into a URL or a search; one set of rules, there.
  navigate(text, cx) {
    const url = text.trim();
    if (!url) return;
    this.personOp("go", { url });
    this.handle.focus();
    cx.notify();
  }

  setSelect(on, cx) {
    this.multiPick = on;
    this.state = { ...this.state, selecting: on, pickAgent: null };
    this.tabOp("pick", { on });
    cx.notify();
  }

  // Only the shortcuts the helper doesn't take itself; typing and the mouse go straight to its view.
  key(e, cx) {
    if (e.key?.toLowerCase() === "escape" && this.deviceMenuOpen) {
      this.deviceMenuOpen = false;
      this.nativeSync();
      cx.notify();
      cx.stop_propagation();
      return;
    }
    // Keys bubble up from the URL bar too: those are the Input's.
    if (!this.handle.is_focused()) return;
    const k = e.keystroke;
    if (k === "cmd-l") this.input.focus();
    else if (k === "cmd-shift-r") this.personOp("reloadHard");
    else if (k === "cmd-r") this.personOp("reload");
    else if (k === "cmd-shift-s") this.setSelect(!this.state.selecting, cx);
    else if (k === "cmd-shift-m") this.toggleDevice(cx);
    else if (e.key?.toLowerCase() === "escape" && this.state.selecting) this.setSelect(false, cx);
    else return;
    cx.stop_propagation();
  }

  newTab() {
    setShared("panel.ask", { op: "new", id: "browser", at: Date.now() });
  }

  closeTab() {
    setShared("panel.ask", { op: "close", id: this.activePanelTab?.tab ?? "browser:1", at: Date.now() });
  }

  openImport() {
    const hosts = new Set();
    for (const g of this.state.groups ?? [{ tabs: this.state.tabs ?? [] }]) {
      for (const tab of g.tabs ?? []) {
        const h = host(tab.url);
        if (h) hosts.add(h);
      }
    }
    openOverlay({ mod: "browser-import", kind: "dialog", width: 420, height: 520, props: { open: [...hosts], native: true } });
  }

  async close() {
    this.closed = true;
    log("close");
    void log.flush(true);
    if (this.nsock) { this.nraw({ op: "quit" }); await this.nq; this.nend?.(); }
  }

  message() {
    if (this.error) return this.error;
    return !this.nsock ? this.status ?? "Starting browser…" : this.gapR == null ? "Move the pointer over the page" : null;
  }

  // Drawn: the run loop starts the helper, and an open panel has used up any earlier close.
  render(cx) { this.rendered = true; this.stopped = false; this.closedSeen = shared(CLOSED); return this.renderReal(cx); }
  renderReal(cx) {
    const t = theme(), s = this.state;
    this.publishTabs();
    this.syncMarks();
    this.syncPanelTabs(cx);
    const btn = (id, icon, enabled, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.dim).when(!enabled, (el) => el.opacity(0.4))
      .when(enabled, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)).on_click(action))
      .child(svg(`mods/browser/${icon}.svg`).size(14));
    const pill = (id, icon, label, on, enabled, action) => h_flex().id(id).h(26).px(8).gap(5).flex_none().items_center().rounded(6).text_size(12)
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
      .when(enabled, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click(action))
      .child(svg(`mods/browser/${icon}.svg`).size(14)).child(label);
    const live = Boolean(this.nsock);
    const dev = this.activeDevice();
    const canDevice = live && (this.activePanelTab?.group ?? "user") === "user";
    const deviceBtn = div().id("device-toggle").size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .bg(dev ? t.selected : t.background).text_color(dev ? t.foreground : t.dim)
      .when(!canDevice, (el) => el.opacity(0.4))
      .when(canDevice, (el) => el.cursor_pointer().hover((st) => st.bg(dev ? t.selected : t.hover).text_color(t.foreground)).on_click((_e, cx) => this.toggleDevice(cx)))
      .tooltip("Mobile view (⌘⇧M)")
      .child(svg("mods/browser/smartphone.svg").size(14));
    // An agent asked for the pick: say whose it is, so a click on the page isn't taken for the user's own.
    const pick = s.selecting && s.pickAgent ? `For ${s.pickAgent.length > 14 ? `${s.pickAgent.slice(0, 13)}…` : s.pickAgent}` : "Select";
    const bar = h_flex().h(BAR).flex_none().px(6).gap(2).items_center().border_b_1().border_color(t.border)
      .child(btn("back", "back", live && s.canBack, () => this.personOp("back")))
      .child(btn("fwd", "forward", live && s.canForward, () => this.personOp("forward")))
      .child(btn("reload", "reload", live, () => this.personOp("reload")))
      .child(div().id("url").relative().flex_1().min_w(0).h(26).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.input).h_full().px(8).when(Boolean(live && s.view), (el) => el.pr(140)).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5))
        .when(Boolean(live && s.view), (el) => el.child(this.viewChip(t, s.view))))
      .child(deviceBtn)
      .child(pill("select", "select", pick, s.selecting, live, (_e, cx) => this.setSelect(!s.selecting, cx)))
      .child(pill("signins", "key", "Sign-ins", false, true, () => this.openImport()))
      .child(div().w(12).flex_none().flex().items_center().justify_center()
        .when(live && Boolean(s.loading), (el) => el.child(div().size(6).rounded(3).bg(t.accent).loop("opacity", { from: 0.25, to: 1, period: 900 }))));
    const dbar = dev ? this.deviceBar(t, dev) : null;
    const msg = this.message();
    // The helper's own window covers this area once it is placed; what shows here is the picker or message before that.
    const page = div().id("page").relative().flex_1().min_h(0).overflow_hidden().bg(t.background)
      .key_context("HerdrBrowserPage").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .when(this.deviceMenuOpen, (el) => el.child(this.deviceMenu(t, dev)))
      .when(!this.deviceMenuOpen && Boolean(msg), (el) => el.child(div().absolute().inset_0().flex().items_center().justify_center()
        .child(div().px(12).py(6).rounded(8).bg(t.popover).border_1().border_color(t.border).text_size(12).text_color(t.muted).child(msg))));
    return v_flex().id("browser-root").size_full().key_context("HerdrBrowser")
      .on_action("herdr_browser::new_tab", () => this.newTab())
      .on_action("herdr_browser::close_tab", () => this.closeTab())
      .on_size_change((size, cx) => this.resized(size, cx))
      .on_mouse_move((e) => this.trackBounds(e))
      .bg(t.background).text_color(t.foreground).children([driveBar(driveLine("browser"), t, { check: "mods/browser/check.svg" })].filter(Boolean))
      .child(bar).when(Boolean(dbar), (el) => el.child(dbar)).child(page);
  }

  deviceBar(t, dev) {
    const { width: ew, height: eh } = effectiveSize(dev);
    const zoom = Number(settings()?.zoom) || 1;
    const availW = this.size ? this.size.width / zoom : 0;
    const availH = this.size ? Math.max(0, this.size.height / zoom - (BAR + DEVICE_BAR)) : 0;
    const pct = Math.round(fitScale(availW, availH, ew, eh, { fit: dev.fit !== false }) * 100);
    const scaleLabel = dev.fit !== false && pct < 100 ? `Fit ${pct}%` : "100%";
    return h_flex().id("device-bar").h(DEVICE_BAR).flex_none().px(6).gap(4).items_center().border_b_1().border_color(t.border).bg(t.background)
      .child(h_flex().id("device-preset").h(24).px(8).gap(4).items_center().rounded(6).text_size(12)
        .bg(this.deviceMenuOpen ? t.selected : t.background).text_color(t.foreground).cursor_pointer().hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => this.openDeviceMenu(cx))
        .child(div().truncate().max_w(130).child(dev.name))
        .child(svg("mods/browser/chevron-down.svg").size(12)))
      .child(h_flex().id("device-dims").h(24).px(6).items_center().rounded(5).text_size(11.5).text_color(t.muted)
        .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.openDeviceMenu(cx))
        .child(`${ew} × ${eh}`))
      .child(div().id("device-rotate").size(24).flex_none().flex().items_center().justify_center().rounded(5)
        .text_color(t.dim).cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.rotateDevice(cx))
        .tooltip("Rotate orientation")
        .child(svg("mods/browser/rotate.svg").size(13)))
      .child(h_flex().id("device-scale").h(24).px(7).items_center().rounded(5).text_size(11.5)
        .bg(dev.fit === false ? t.selected : t.background).text_color(dev.fit === false ? t.foreground : t.muted)
        .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.toggleFit(cx))
        .tooltip(dev.fit === false ? "100% scale (click to fit panel)" : "Fit to panel (click for 100%)")
        .child(scaleLabel))
      .child(div().flex_1())
      .child(div().id("device-close").size(24).flex_none().flex().items_center().justify_center().rounded(5)
        .text_color(t.dim).cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.applyDevice(null, cx))
        .tooltip("Exit mobile view (⌘⇧M)")
        .child(svg("mods/browser/close.svg").size(13)));
  }

  deviceMenu(t, dev) {
    return v_flex().id("device-menu").size_full().p(10).gap(2).bg(t.background)
      .child(h_flex().px(8).py(4).items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.muted).child("Device viewport"))
        .child(div().id("device-menu-close").size(22).flex().items_center().justify_center().rounded(5)
          .text_color(t.dim).cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.openDeviceMenu(cx))
          .child(svg("mods/browser/close.svg").size(13))))
      .children(DEVICE_PRESETS.map((p) => {
        const active = dev?.id === p.id;
        return h_flex().id(`device-preset-${p.id}`).px(10).py(6).gap(8).items_center().rounded(6)
          .bg(active ? t.selected : t.background).cursor_pointer().hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => this.selectPreset(p.id, cx))
          .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).truncate().child(p.name))
          .child(div().text_size(11.5).text_color(t.muted).child(`${p.width} × ${p.height}`))
          .child(div().px(6).py(1).rounded(4).bg(t.raised).text_size(10.5).text_color(t.dim).child(p.platform));
      }))
      .child(div().px(8).pt(8).pb(2).text_size(11).text_color(t.muted).child("Custom size"))
      .child(h_flex().px(6).gap(6).items_center()
        .child(div().id("device-w-wrap").w(72).h(28).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.customW).h_full().px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12)))
        .child(div().text_size(12).text_color(t.dim).child("×"))
        .child(div().id("device-h-wrap").w(72).h(28).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.customH).h_full().px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12)))
        .child(h_flex().id("device-custom-apply").h(28).px(10).items_center().rounded(6).text_size(12)
          .bg(t.raised).text_color(t.foreground).cursor_pointer().hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => this.applyCustomDevice(cx)).child("Apply")))
      .child(div().pt(6)
        .child(h_flex().id("device-desktop").px(10).py(6).items_center().rounded(6).text_size(12)
          .text_color(t.muted).cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.applyDevice(null, cx))
          .child("Desktop (Full width)")));
  }

  // Agents can see this tab (the user picked something in it): until the session ends, or a click stops it.
  viewChip(t, view) {
    const mins = Math.max(1, Math.ceil((Number(view.until) - Date.now()) / 60000));
    const faint = /^#[0-9a-f]{6}$/i.test(t.accent) ? `${t.accent}24` : t.selected;
    return h_flex().id("view-chip").absolute().right(3).top(3).h(20).px(6).gap(4).items_center().rounded(5)
      .bg(faint).text_color(t.accent).text_size(11).cursor_pointer()
      .tooltip(`Agents can see this tab for ${mins} more minute${mins === 1 ? "" : "s"}, or until it goes to another site. Click to stop now.`)
      .on_click((_e, cx) => { this.tabOp("viewEnd"); cx.notify(); })
      .child(svg("mods/browser/eye.svg").size(12)).child("Agents see this tab");
  }
}
