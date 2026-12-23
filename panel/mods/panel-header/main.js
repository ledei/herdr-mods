// The side panel's header (install.sh sets it as the header of your layout's panel-body stack): a tab for each panel open
// in this space (including multiple Browser and Atelier instances, plus active-tab agent browser tabs), a + menu to add
// one, and a button that hides the panel. It also keeps the panel's state from a timer, publishes "panel.active" for
// Browser and Atelier, answers "panel.ask", gives Atelier its widths (sizes.js), and adds the panels to "workspace.panels".
// state.js and sizes.js are copied in by install.sh (panel/lib).
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, openOverlay, theme, shared, setShared, layout, keys, run, checking, notify, settings, readTextFile, writeTextFile, appHome, window, exec, watchFolder, terminals, hc } from "herdr";
import * as herdr from "herdr"; // layoutOptions: an older Herdr has none
import { PANELS, seen, record, ask, resolveTarget, offer, hint, migrateMem, panelOf, isAgentTab, activePayload, lateAgentTab, tabFor } from "./state.js";
import { emptyOwners, applyOp, openPlan, take, release, freshAsks, memberNames, panelLine, trustedAsk, whoAmong, validOwners, PAUSE_OPS, SIZE_OPS, DENY, check, isPaused, sweep, ended, follow, agentAt, agentsIn, resume, closesPaused } from "./owners.js";
import { questLog, eventsCommand } from "./qlog.js";
import { sizeCmds, withSizes, PANEL_PX } from "./sizes.js";
import { panelRect } from "./place.js";
import { emptyWidth, validWidth, fromFile, mustKeep, pxOf, step, remember, isBarred, stop, busy, claim, unclaim, putBack, plan, saidWidth, drawnWidth, LAND_MS, DRAG_MS } from "./width.js";
import { devlog } from "./devlog.js";
const log = devlog("panel-header");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload

const PROVIDER = { claude: "#d97757", agy: "#5b9cf6", codex: "#34c78b" };
const OWNER_OPS = new Set(["take", "release", "takeback", "allow"]);
const TYPING_MS = 3000;
const WAKE_MS = 120000; // Continue while a chat's host restarts: its new terminal is woken when it comes, this long
const HOLD_MS = 10000; // a width request waits this long for the person to stop typing or dragging
const SEEN_MS = 500; // a drag is seen up to this much later than it was made
const DRAGGED = "The person dragged the side panel's edge at the same moment, so their width stays. Ask the person before you change it.";
const PAUSE_GRACE_MS = 60000; // a pause filed while the header was reloading still counts

const keyOf = (id) => hint(keys().find((k) => k.action === `mod.open:panel-${id}`)?.keys);

export default class PanelHeader extends View {
  init(_props, cx) {
    try { this.mem = JSON.parse(localStorage.getItem("tabs") ?? "{}") ?? {}; } catch { this.mem = {}; }
    this.mem = migrateMem({ tabs: this.mem.tabs ?? {}, seq: this.mem.seq });
    this.asked = shared("panel.ask")?.at; // an ask from before this copy started is not news
    this.fileAsked = Date.now(); // stale data/panel/ask.json from before startup is ignored
    this.fileTicks = 0;
    this.readingAsk = false;
    this.pendingFileAsk = null;
    try { this.owners = { ...emptyOwners(), ...JSON.parse(localStorage.getItem("owners") ?? "{}") }; } catch { this.owners = emptyOwners(); }
    this.askStart = Date.now(); // request files from before startup are ignored
    this.seenAsks = new Set();
    this.scanTicks = 0;
    this.queue = []; // asks read from data/panel/ask/, applied in order
    this.held = []; // window commands an agent's ask wanted while the person was typing
    this.mirror = { busy: false, dirty: false, text: null, checking: false, ticks: 0 };
    this.sizeSent = { key: "", at: 0 };
    this.lastPublished = "";
    this.hoverTab = null;
    this.names = {}; // terminal -> {name, provider} over the quests' members, for the own-tab line
    this.namesTicks = 0;
    this.lastDrive = "";
    this.keys = {}; // panel tab -> the device or canvas it shows (owners.js, "the pause")
    this.wasOpen = null; // the open tabs at the last look: null until the first, so a restart closes nothing
    this.missing = {};
    this.killed = new Set(); // terminals and chat ids of agents their quest stopped
    this.wakes = [];
    this.goneTicks = 0;
    this.sizeAsks = []; // `herdr-panel size`, in order
    this.sizeJob = null; // the one being carried out
    this.widthKept = null; // what this copy knows to be in width.json (mustKeep): null until it was read
    this.widthTry = 0;
    if (checking()) return;
    const { helper: _h, own: _o, ...web } = shared("browser.tabs") ?? {};
    if (_h) setShared("browser.tabs", web); // kept from before a restart: that helper is gone, or the browser mod names it again at its next change
    log("init", { loaded: LOADED });
    log.watchGaps(cx);
    cx.timer.every(50, (cx) => this.tick(cx));
    this.setOwners(this.owners);
    cx.spawn((cx) => this.watchAsks(cx));
    cx.spawn(() => this.loadWidth());
  }

  // One file per request in data/panel/ask/. The folder watch is armed before each scan, so a file landing during the scan
  // wakes the next one; tick() scans every 2 s as well, in case the watch was lost.
  async watchAsks(_cx) {
    const dir = `${appHome()}/data/panel/ask`;
    try {
      await exec("/bin/mkdir", ["-p", dir]);
      for (;;) {
        const w = watchFolder(dir);
        await this.scanAsks();
        await w;
      }
    } catch (e) { log.error("watch-asks", e); }
  }

  async scanAsks() {
    if (this.scanning) return;
    this.scanning = true;
    const dir = `${appHome()}/data/panel/ask`;
    try {
      const r = await exec("/bin/ls", ["-1", dir]);
      for (const name of freshAsks(r.stdout.split("\n"), this.seenAsks, this.askStart - PAUSE_GRACE_MS)) {
        try {
          const text = await readTextFile(`${dir}/${name}`); // a failed read throws: not seen, so the next scan reads it again
          this.seenAsks.add(name);
          const raw = JSON.parse(text ?? "");
          if (raw?.op === "place") { await this.answerPlace(raw.ref); continue; }
          const req = await this.trusted(raw);
          if (SIZE_OPS.has(req?.op)) { if (Number(name.slice(0, 14)) >= this.askStart) await this.takeSize(req); continue; }
          if (req && (PAUSE_OPS.has(req.op) || Number(name.slice(0, 14)) >= this.askStart)) this.queue.push(req);
        } catch (e) { log.error("ask-file", e); }
      }
    } catch (e) { log.error("scan-asks", e); }
    this.scanning = false;
  }

  // `herdr-panel shot` asks where the panel is and what it shows now: answered in data/panel/place/<ref>.json, which it
  // deletes. No page's title or address is in it. `titled`: the Browser tabs whose title the header draws. `rows`: those the
  // Quest panel's Tabs view can name. `changed`: when any of this was last different.
  async answerPlace(ref) {
    if (!/^[0-9a-f]{16}$/.test(ref ?? "")) return;
    const herdr = Number((await exec("/bin/sh", ["-c", "echo $PPID"])).stdout) || null;
    const dir = `${appHome()}/data/panel/place`;
    await exec("/bin/mkdir", ["-p", "-m", "700", dir]);
    const now = this.notePlace();
    this.shareChanged();
    await writeTextFile(`${dir}/${ref}.json`, JSON.stringify({ ...now, herdr, changed: this.lastChanged() }), null);
  }

  // Also run by each render and tick, so that a tab shown for a moment between two answers is noticed.
  notePlace() {
    const { tree, s } = this.look(), entry = this.mem.tabs?.[s.space], web = shared("browser.tabs") ?? {}, agents = web.agents ?? [];
    const active = (s.session && entry?.sessions?.[s.session]?.active) || entry?.active;
    let vp = null;
    try { vp = globalThis.window.viewport_size(); } catch {}
    const isBrowser = (id) => panelOf(id) === "browser";
    const now = {
      shown: Boolean(s.ok && s.shown), panel: s.active ?? null, tab: active && panelOf(active) === s.active ? active : s.active ?? null,
      rect: panelRect(tree, this.width, vp, settings().zoom ?? 1), header: this.height, vw: vp?.width, vh: vp?.height,
      titled: s.ids?.includes("browser") ? [...(entry?.open ?? []).filter((id) => web.titles?.[id] && web.titles[id] !== "Browser"), ...agents.map((a) => a.tabId)].filter(isBrowser) : [],
      rows: [...Object.keys(this.owners?.tabs ?? {}), ...(this.owners?.earlier ?? []).map((e) => e.tab), ...agents.map((a) => a.tabId)].filter(isBrowser),
    };
    const { rect, header, vw, vh, ...what } = now, size = JSON.stringify([rect, header, vw, vh]), key = JSON.stringify([s.space, s.session, what]);
    if (key !== this.placeKey || size !== this.placeSize) {
      this.resizing = key === this.placeKey ? Date.now() : 0;
      this.placeKey = key; this.placeSize = size; this.placeChanged = Math.max(Date.now(), this.lastChanged() + 1);
    }
    return now;
  }

  // One time for every copy of this mod: each raises it only when what it saw itself changed. Written from tick, not render,
  // and for a resize when it is over: a write redraws every mod.
  lastChanged() { return Math.max(this.placeChanged ?? 0, shared("panel.changed") ?? 0); }
  shareChanged() { if (Date.now() - (this.resizing ?? 0) > 200 && this.placeChanged > (shared("panel.changed") ?? 0)) setShared("panel.changed", this.placeChanged); }

  // A request file is anyone's: it may ask for a panel, take or release, never allow or takeback (the person's own
  // buttons). Who it is (name, role, every quest it is in) is read from the quests' members.json for its terminal
  // (owners.js whoAmong); the file's own by/quest/role/name are ignored, so a quest of the agent's own cannot hide it from
  // the person's Off switch or Take back. It can still name another terminal: the map is for clarity and consent, not
  // security (same-user processes can claim any terminal, as with the browser's groups).
  async trusted(req) {
    if (!req || typeof req !== "object") return null;
    const terminal = typeof req.terminal === "string" ? req.terminal : null;
    const who = terminal ? whoAmong(await this.memberships(), terminal) : null;
    let questTitle = null; // the banner's "Quest: <title>"
    if (who) try { questTitle = JSON.parse((await readTextFile(`${appHome()}/data/herdr-swarm/${who.quest}/plan.json`)) ?? "")?.title ?? null; } catch {}
    return trustedAsk(req, who, questTitle);
  }

  // [{quest, members}] over every quest folder in data/herdr-swarm (read fresh: a request is judged by who it is now).
  async memberships() {
    const root = `${appHome()}/data/herdr-swarm`;
    const out = [];
    try {
      const r = await exec("/bin/ls", ["-1", root]);
      for (const quest of r.stdout.split("\n").filter((x) => /^[a-z0-9][a-z0-9._-]*$/i.test(x))) {
        try { out.push({ quest, members: JSON.parse((await readTextFile(`${root}/${quest}/members.json`)) ?? "") }); } catch {}
      }
    } catch (e) { log.error("members", e); }
    return out;
  }

  // ---- `herdr-panel size` (width.js has the rules). shared "panel.width" is what every copy of this mod works from; it is
  // saved in the background, so data/panel/width.json has it on disk before an agent changes anything. Only this mod writes it.
  get widthFile() { return `${appHome()}/data/panel/width.json`; }
  width_() { const w = shared("panel.width"); return validWidth(w) ? w : emptyWidth(); }

  // At the start the newer of the two counts. Neither can be read, and there was one: nobody knows whose width this is.
  // A file that cannot be read is tried again, and then what is shared counts, so that every request gets its answer.
  async loadWidth() {
    let text;
    try { text = await readTextFile(this.widthFile); } catch (e) {
      if (!this.widthFails) log.error("width", e);
      this.widthFails = (this.widthFails ?? 0) + 1;
      if (this.widthFails === 3) {
        if (!validWidth(shared("panel.width"))) setShared("panel.width", { ...emptyWidth(), lost: true });
        this.widthKept = ""; // nothing is known to be on disk
      }
      return; // tried again by widthTick
    }
    this.widthFails = 0;
    let raw = null;
    try { raw = JSON.parse(text ?? "null"); } catch {}
    const live = shared("panel.width"), ok = validWidth(live), file = fromFile(raw, live, Date.now());
    if (file && !(ok && !live.lost && live.n >= file.w.n)) {
      setShared("panel.width", file.w);
      if (Object.keys(file.sizes).length) setShared("panel.sizes", { ...shared("panel.sizes"), ...file.sizes });
    } else if (text !== null && !file && !ok) setShared("panel.width", { ...emptyWidth(), lost: true });
    this.widthKept = file ? mustKeep({ ...emptyWidth(), ...raw }) : mustKeep(text === null ? emptyWidth() : { ...emptyWidth(), lost: true });
  }

  // Compare and swap: another copy may write too, so what goes in is read right before. Throws when it cannot be written.
  // A file that is broken, or cannot be read, is kept beside it.
  async saveWidth() {
    await exec("/bin/mkdir", ["-p", `${appHome()}/data/panel`]);
    const aside = () => this.widthFile.replace(/json$/, `broken-${Date.now()}.json`);
    for (let left = 5; ; left--) {
      let text;
      try { text = await readTextFile(this.widthFile); } catch (e) {
        this.widthFails = (this.widthFails ?? 0) + 1;
        if (!left || this.widthFails < 3) throw e;
        await exec("/bin/mv", [this.widthFile, aside()]);
        text = await readTextFile(this.widthFile);
      }
      let ok = text === null;
      try { ok ||= fromFile(JSON.parse(text), null, 0) !== null; } catch {}
      const w = this.width_(), next = JSON.stringify({ ...w, sizes: shared("panel.sizes") ?? {} });
      try {
        if (!ok) await writeTextFile(aside(), text, null);
        if (next !== text) await writeTextFile(this.widthFile, next, text);
        this.widthFails = 0;
        this.widthKept = mustKeep(w);
        return;
      } catch (e) { if (!left) throw e; }
    }
  }

  setWidth(w) { if (w !== shared("panel.width")) setShared("panel.width", w); }

  widthTick(tree, s) {
    const layoutName = shared("layout") ?? "", settled = layoutName === this.widthLayout, now = Date.now();
    this.widthLayout = layoutName; // the name and the tree may not change in the same moment
    const moves = this.edgeMoves(tree, s); // from the very first look: the hand may be on the edge when this code starts
    if (!settled) this.widthFirst = { px: pxOf(tree), sizes: shared("panel.sizes") ?? {}, fresh: true };
    if (this.widthKept === null || (this.widthFails && this.width_().lost)) {
      if (now - this.widthTry > 1000) { this.widthTry = now; void this.loadWidth(); }
      if (this.widthKept === null) return;
    }
    if (!settled) return;
    const w = this.stepWidth(tree, this.typing() || moves);
    if (mustKeep(w) !== this.widthKept && !w.lost && !this.sizeJob && now - this.widthTry > 1000) { this.widthTry = now; void this.saveWidth().catch((e) => log.error("width", e)); }
    this.serveSizes(tree, s);
  }

  // What changed since the last look, and what has to be put back now. hold: nothing.
  stepWidth(tree, hold) {
    const { w, put } = step(this.width_(), { layout: shared("layout") ?? "", px: pxOf(tree), sizes: shared("panel.sizes"), now: Date.now(), hold, first: this.widthFirst });
    if (this.widthFirst) this.widthFirst.fresh = false;
    this.setWidth(w);
    for (const [id, px] of put) run("layout.resize", { id, px });
    return w;
  }

  async answerSize(req, answer) {
    const file = `${appHome()}/data/panel/size/${req.ref}.json`;
    try {
      const was = await readTextFile(file);
      if (!was?.includes('"ok"')) await writeTextFile(file, JSON.stringify(answer), was); // several copies answer: the first counts
    } catch { /* another copy answered */ }
  }

  async takeSize(req) {
    await exec("/bin/mkdir", ["-p", "-m", "700", `${appHome()}/data/panel/size`]);
    await this.answerSize(req, { waiting: true });
    this.sizeAsks.push({ ...req, until: Math.min(Date.now(), req.at ?? 0) + HOLD_MS });
  }

  panelNow(tree, s) { return s.shown ? drawnWidth(tree, this.width, settings().zoom ?? 1) : null; }

  // The window's width in points, NaN when it cannot be told.
  windowWidth() { try { return globalThis.window.viewport_size().width / (settings().zoom ?? 1); } catch { return NaN; } }

  // A drag shows on the screen up to half a second before layout() says so. So: the drawn width just changed, and it is not
  // what the layout says. Other things do that too (the window, zoom, a limit), so it only makes a request wait, and it ends by itself.
  edgeMoves(tree, s) {
    const now = Date.now(), was = this.drawn ?? null, d = this.drawn = this.panelNow(tree, s);
    const said = d === null ? null : saidWidth(tree, herdr.layoutOptions?.(), this.windowWidth());
    if (said === null || !(Math.abs(d - said) > 1)) this.movedAt = 0;
    else if (was !== null && d !== was) this.movedAt = now;
    return now - (this.movedAt ?? 0) < DRAG_MS;
  }

  // One request: {no: reason}, {wait: reason}, or what to set (width.js plan). Asked again right before the width changes.
  judgeSize(req, tree, s) {
    const w = this.width_(), layoutName = shared("layout") ?? "", now = Date.now(), back = req.width === "back";
    if (w.lost) return { no: "It is not known which width is the person's own (data/panel/width.json is damaged or cannot be read), so the width was left alone. Ask the person to drag the side panel's edge to where they want it: after that this works again." };
    if (!back) {
      const to = resolveTarget({ terminal: req.terminal }, spaces(), panes()), quest = Boolean(req.quest), o = this.owners;
      if (to.invalid) return { no: "You have no tab of your own in Herdr, so you cannot set the side panel's width. Ask the agent whose tab it is." };
      if (to.targetSpace !== s.space || to.targetSession !== s.session) return { no: "The person does not have your chat open now, so the width was left alone." };
      if (!s.shown) return { no: "The side panel is hidden, so there is no width to set. Open a panel first (herdr-panel open <panel>)." };
      const c = quest ? check(o, { ...req, by: req.terminal, kind: undefined }) : { ok: true };
      if (!c.ok) return { no: { [DENY.off]: "The person turned off agent drives for this quest, so you cannot set the side panel's width.",
        [DENY.takenBack]: "The person took a tab back from you in this quest, so you cannot set the side panel's width." }[c.reason] ?? c.reason };
      const tab = this.shownTab(s), held = Object.values(o?.paused ?? {}).some((p) => p?.held?.some((h) => h.by === req.terminal));
      if (held || !isPaused(o, this.keys[tab] ?? tab).ok) return { no: "Paused: the person stepped in. The width was left alone. End your turn and wait until the person presses Continue." };
      if (w.dragAt > (req.at ?? 0) + SEEN_MS) return { stop: true, no: "The person dragged the side panel's edge after you asked, so their width stays. Ask the person before you change it." };
      if (!quest && !req.asked && isBarred(w, this.whoIs(req.terminal))) return { no: "The person dragged the side panel's edge after you had changed it or asked to, so the width is theirs now. Ask the person before you change it again." };
    }
    if (this.typing()) return { wait: "The person is typing in a chat" };
    if (now - w.dragAt < DRAG_MS) return { wait: "The person is dragging the side panel's edge" };
    if (this.edgeMoves(tree, s) && !(back && now > req.until - HOLD_MS + DRAG_MS)) return { wait: "The side panel's edge is moving on the person's screen" }; // back is never refused for this
    if (back) return { back: true };
    if (busy(w, layoutName, now, req.ref) || now - this.sizeSent.at < 300) return { wait: "Another change of the width is on its way" };
    return plan(tree, herdr.layoutOptions?.(), this.windowWidth(), req.width) ?? { wait: "The side panel is in the middle of a switch" };
  }

  whoIs(terminal) { const chat = terminals().find((t) => t.address === terminal)?.labels?.["herdr-chat.chat"]; return { terminal, ...(chat ? { chat } : {}) }; }
  shownTab(s) { const e = this.mem.tabs?.[s.space], id = (s.session && e?.sessions?.[s.session]?.active) || e?.active; return id && panelOf(id) === s.active ? id : s.active; }

  // One at a time. `done` in the shared record says which requests another copy of this mod has taken.
  serveSizes(tree, s) {
    if (this.sizeJob) { this.followSize(tree, s); return; }
    this.sizeAsks = this.sizeAsks.filter((q) => !this.width_().done.includes(q.ref));
    for (const req of [...this.sizeAsks]) if (this.serveSize(req, tree, s)) return; // one that waits holds up nobody's reading or refusal
  }

  /** True when it changes something now: the others wait for it. */
  serveSize(req, tree, s) {
    const gone = () => { this.sizeAsks = this.sizeAsks.filter((q) => q !== req); }, end = (answer) => { gone(); void this.answerSize(req, answer); };
    if (req.width === undefined) {
      const width = this.panelNow(tree, s);
      return end({ ok: true, shown: Boolean(s.shown), ...(width === null ? {} : { width }), saved: shared("panel.sizes")?.panel ?? pxOf(tree).panel ?? PANEL_PX });
    }
    const j = this.judgeSize(req, tree, s), w = this.width_(), now = Date.now(), layoutName = shared("layout") ?? "";
    if (j.stop) this.setWidth(stop(w, this.whoIs(req.terminal))); // the next one is refused too
    if (j.no) return end({ ok: false, reason: j.no });
    if (now > req.until) return end({ ok: false, reason: `${j.wait ?? "This request is too old"}, so the width was left alone. Try again later.` });
    if (j.wait) return;
    if (j.back) {
      const px = pxOf(tree), some = Object.entries(w.owed[layoutName] ?? {}).some(([side, e]) => px[side] !== null && px[side] !== e.own); // also what an earlier back could not do
      const r = putBack(w, shared("panel.sizes") ?? {}, layoutName, now), later = Object.keys(r.w.owed).filter((l) => l !== layoutName).length;
      gone();
      this.setWidth({ ...r.w, done: [...w.done, req.ref].slice(-50) });
      if (r.count) setShared("panel.sizes", r.sizes);
      this.stepWidth(tree, false); // sent now: by the next look the person may have the edge in hand
      this.sizeJob = { req, back: true, at: now, layout: layoutName, note: later ? `${later === 1 ? "Another layout gets" : `${later} other layouts get`} the person's width back when next shown.` : r.count || some ? undefined : "There was nothing to put back: the width is the person's own." };
      return true;
    }
    if (j.v === j.px) { const width = this.panelNow(tree, s); return end({ ok: true, shown: true, ...(width === null ? {} : { width }), ...(j.note ? { note: j.note } : {}) }); }
    gone();
    void this.startSize(req, { ...j, layout: layoutName, ref: req.ref });
    return true;
  }

  // The person's width is on disk, everything is checked again, and only then the width changes.
  async startSize(req, j) {
    const was = this.width_().owed[j.layout]?.[j.side], drop = () => { this.sizeJob = null; this.setWidth(unclaim(this.width_(), j, was)); };
    const from = Date.now(), who = this.whoIs(req.terminal);
    this.sizeJob = { req, j };
    this.setWidth(claim(this.width_(), { ...j, who, now: from }));
    let again;
    try {
      await this.saveWidth();
      again = await this.trusted(req); // who it is now
    } catch (e) {
      log.error("width", e);
      drop();
      await this.answerSize(req, { ok: false, reason: "The person's own width could not be saved first, so the width was left alone." });
      return;
    }
    const { tree, s } = this.look(), now = this.judgeSize(again, tree, s), e = this.width_().owed[j.layout]?.[j.side];
    if (now.side === j.side && now.px === j.px && now.v === j.v && e?.ref === req.ref && e.want === "agent" && (shared("layout") ?? "") === j.layout) {
      this.sizeJob.at = Date.now();
      run("layout.resize", { id: j.side === "chat" ? "main" : "panel", px: j.px });
      return;
    }
    drop();
    if (this.width_().dragAt >= from) { // while it was being saved: that drag is its stop
      this.setWidth(stop(this.width_(), who));
      await this.answerSize(req, { ok: false, reason: DRAGGED });
      return;
    }
    this.sizeAsks.unshift({ ...again, until: req.until }); // the next look decides again, or refuses
  }

  // Until the change shows: what Herdr drew is the answer, never what was asked for.
  followSize(tree, s) {
    const { req, j, back, at, layout: name, note } = this.sizeJob, now = Date.now(), w = this.width_();
    if (!at) return; // still being saved
    const end = (answer) => { this.sizeJob = null; void this.answerSize(req, answer); };
    const width = this.panelNow(tree, s), drawn = { shown: Boolean(s.shown), ...(width === null ? {} : { width }) }, elsewhere = (shared("layout") ?? "") !== (name ?? j?.layout);
    if (back) {
      const px = pxOf(tree), left = Object.entries(w.owed[name] ?? {}).some(([side, e]) => px[side] !== null && px[side] !== e.own);
      if (left && now - at < LAND_MS) return;
      if (!this.sizeJob.shownAt) this.sizeJob.shownAt = now;
      if (!left && now - this.sizeJob.shownAt < 200) return; // drawn a moment after it is set
      const saved = left ? { note: "The width on screen did not change: a layout option in Settings > Look or a limit in the layout may hold it. The person's own width is still saved. Run herdr-panel size back again later." } : note ? { note } : {};
      this.saveWidth().catch((e) => log.error("width", e)).then(() => end({ ok: true, ...drawn, ...saved }));
      this.sizeJob.at = 0;
      return;
    }
    const e = w.owed[j.layout]?.[j.side];
    const moved = "The panel or the layout on screen changed at the same moment. Run herdr-panel size to see the width now.";
    if (e?.ref !== req.ref || e.want === "own") { end({ ok: false, reason: w.dragAt >= at ? DRAGGED : moved }); return; }
    if (e.from !== undefined) {
      if (now - at >= LAND_MS) end({ ok: false, reason: elsewhere || pxOf(tree)[j.side] === null || pxOf(tree)[j.side] !== j.v ? moved : "The width did not change: a layout option in Settings > Look or a limit in the layout may set it." });
      return;
    }
    this.sizeJob.shownAt ??= now;
    if (!s.shown) end({ ok: true, ...drawn, note: "The side panel was hidden before the new width was drawn, so there is no width on screen to give." });
    else if (width === null) { if (now - this.sizeJob.shownAt > 2000) end({ ok: true, ...drawn, note: "The width is set, but the side panel has not said how wide it is drawn." }); }
    else if (Math.abs(width - j.want) <= 1) end({ ok: true, ...drawn, ...(j.note ? { note: j.note } : {}) });
    else if (now - this.sizeJob.shownAt > 2000) end({ ok: true, ...drawn, note: `It is drawn ${width} px wide, not ${j.want}: a limit in the layout or the window's size stops it.` });
  }

  typing() {
    const at = shared("panel.typing"); // ms timestamp, set by whatever sees the person's keys (the chat)
    return typeof at === "number" && Date.now() - at < TYPING_MS;
  }

  // The single writer of panel.owners and its file mirror (data/panel/owners.json, read by the CLI and the MCP gates).
  setOwners(next) {
    this.owners = next;
    try { localStorage.setItem("owners", JSON.stringify(next)); } catch {}
    setShared("panel.owners", next);
    void this.writeMirror();
  }

  // A failed write is tried again on the next check; a mirror that differs from what this header wrote last (an agent
  // wrote it, or the write was lost) is written again within ~1 s, so a drive filed by hand never outlives a check.
  async writeMirror() {
    if (this.mirror.busy) { this.mirror.dirty = true; return; }
    this.mirror.busy = true;
    const text = JSON.stringify({ ...this.owners, at: Date.now() });
    try {
      const file = `${appHome()}/data/panel/owners.json`;
      await exec("/bin/mkdir", ["-p", `${appHome()}/data/panel`]);
      await writeTextFile(file, text, await readTextFile(file));
      this.mirror.text = text;
    } catch (e) { this.mirror.text = null; log.error("mirror", e); }
    this.mirror.busy = false;
    if (this.mirror.dirty) { this.mirror.dirty = false; void this.writeMirror(); }
  }

  async checkMirror() {
    if (this.mirror.checking || this.mirror.busy) return;
    this.mirror.checking = true;
    try {
      const now = await readTextFile(`${appHome()}/data/panel/owners.json`);
      if (this.mirror.text === null || now !== this.mirror.text) {
        if (this.mirror.text !== null) log("mirror-changed", { by: "not this header", size: now?.length ?? 0 });
        await this.writeMirror();
      }
    } catch (e) { log.error("mirror-check", e); }
    this.mirror.checking = false;
  }

  // take / release / takeback / allow. A refused take changes nothing (the CLI and the MCP gate already told the agent).
  // pause / used / refused come from a helper or a tool door: no quest, no pane and maybe no terminal is needed.
  ownerOp(req, s) {
    if (PAUSE_OPS.has(req.op)) {
      const name = req.name ?? (req.by ? terminals().find((x) => x.address === req.by)?.program?.name : undefined);
      const r = applyOp(this.owners, { ...req, name }, { keys: this.keys, now: Date.now(), helper: shared("browser.tabs")?.helper });
      if (r.owners !== this.owners) { this.setOwners(follow(r.owners, terminals())); this.logEvents(r.events); }
      return true;
    }
    if (!OWNER_OPS.has(req.op)) return false;
    const t = req.terminal ? resolveTarget(req, spaces(), panes()) : { targetSpace: s.space, targetSession: s.session, invalid: false };
    if (t.invalid) return true;
    const titles = { ...(shared("browser.tabs")?.titles ?? {}), ...(shared("atelier.tabs")?.titles ?? {}) };
    const ctx = {
      tabOf: (kind) => tabFor(this.mem, kind, t.targetSpace ?? s.space, t.targetSession ?? s.session),
      labelOf: (id) => titles[id] || PANELS.find((p) => p.id === panelOf(id))?.label || id,
      now: Date.now(), keys: this.keys,
    };
    const r = applyOp(this.owners, req, ctx);
    if (!r) return false;
    if (r.refused) { log("take-refused", { by: req.by, id: req.id, why: r.refused }); return true; }
    if (r.events.length) { this.setOwners(r.owners); this.logEvents(r.events); }
    return true;
  }

  // Continue, pressed in the bar (drivebar.js), in process only. An agent that was refused has ended its turn: wake it.
  applyContinue() {
    const pressed = shared("panel.continue");
    if (!pressed) return;
    setShared("panel.continue", null);
    const r = resume(this.owners, pressed, Date.now());
    if (r.owners === this.owners) return;
    const chats = this.owners.chats ?? {};
    this.setOwners(r.owners); this.logEvents(r.events);
    for (const w of r.wake) this.wake({ ...w, chat: chats[w.by], until: Date.now() + WAKE_MS });
  }

  // Only a terminal known to run an agent: hc send types and presses Enter, which a plain shell would run.
  wake(w) {
    const to = agentAt(terminals(), w.by, w.chat)?.address;
    if (!to && w.chat && Date.now() < w.until) { this.wakes.push(w); return; }
    if (!to) { log("wake-skipped", { by: w.by }); return; }
    hc(["send", to, w.text]).then((x) => { if (x.code) log("wake-failed", { by: to, code: x.code }); }).catch((e) => log.error("wake", e));
  }

  isOpen(id) { return Object.values(this.mem.tabs ?? {}).some((e) => e?.open?.includes(id)); }

  // A closed tab ends its drive (no banner for a tab that is gone), and an agent's own panel tab that closed is forgotten.
  // Both end a pause there, as do an ended agent and a new browser helper (owners.js sweep).
  dropGone() {
    const open = new Set(Object.values(this.mem.tabs ?? {}).flatMap((e) => e?.open ?? []));
    let o = this.owners, events = [];
    for (const [id, e] of Object.entries(this.owners.tabs ?? {})) {
      if (!["driving-yours", "own"].includes(e.mode) || !id.includes(":") || isAgentTab(id) || open.has(id)) continue;
      const r = release(o, id, e.driver, Date.now());
      o = r.owners; events = events.concat(r.events);
    }
    const now = Date.now(), web = shared("browser.tabs") ?? {};
    let gone = [];
    if (this.goneTicks++ % 20 === 0) {
      for (const w of this.wakes.splice(0)) this.wake(w);
      o = follow(o, terminals());
      ({ gone, missing: this.missing } = ended(agentsIn(o), terminals(), this.missing, now, { chats: o.chats, killed: this.killed }));
    }
    const r = sweep(o, { open, closed: [...(this.wasOpen ?? [])].filter((id) => !open.has(id)), keys: this.keys, helper: web.helper, agentTabs: web.own, gone }, now);
    this.wasOpen = open;
    o = r.owners; events = events.concat(r.events);
    if (o !== this.owners) { this.setOwners(o); this.logEvents(events); }
  }

  // Take and release events: the dev log, the quest-log hook (a no-op until step 4's logger sets it), and a local file the
  // logger can read: data/panel/events.jsonl (tab ids, agent names, quest ids; no page content). That file is written only
  // while the dev log is on, 0600, rotated at 5 MB (qlog.js eventsCommand).
  logEvents(events) {
    for (const ev of events) {
      log("owner", ev);
      questLog(ev);
      exec(...eventsCommand(appHome(), ev)).catch(() => {});
    }
  }

  // An agent's open --url / --canvas (a request file) navigates the person's tab only as an allowed take (recorded);
  // anything else opens in a tab of the agent's own (owners.js openPlan). Returns {req, own}.
  driveOfOpen(req, target, s) {
    if (!(req.fromFile || req.by) || !(req.url || req.canvas)) return { req, own: false };
    const titles = { ...(shared("browser.tabs")?.titles ?? {}), ...(shared("atelier.tabs")?.titles ?? {}) };
    const space = target.targetSpace ?? s.space, session = target.targetSession ?? s.session;
    const plan = openPlan(this.owners, req, { tabOf: (k) => tabFor(this.mem, k, space, session), labelOf: (id) => titles[id] || id, now: Date.now(), keys: this.keys, isOpen: (id) => Boolean(this.mem.tabs?.[space]?.open?.includes(id)) });
    if (plan.owners !== this.owners) { this.setOwners(plan.owners); this.logEvents(plan.events); }
    if (plan.refused) log("open-own-tab", { by: req.by, why: plan.refused });
    return { req: plan.req, own: Boolean(plan.own) };
  }

  // The tab a `new` just made for an agent is its own: the panel says so and a take never turns it into the person's.
  recordOwn(req, mem) {
    const tab = req.id === "browser" ? mem.openUrl?.tab : mem.openCanvas?.tab;
    if (!tab || this.isOpen(tab) || this.owners.tabs?.[tab]) return; // only a tab this ask made (this.mem is still the old state)
    const r = take(validOwners(this.owners) ? this.owners : emptyOwners(), { ...req, tabId: tab, kind: req.id, label: req.id === "browser" ? "Agent tab" : "Agent canvas", own: true }, Date.now());
    if (!r.refused) { this.setOwners(r.owners); this.logEvents(r.events); }
  }

  takeBack(id) {
    this.ownerOp({ op: "takeback", id, at: Date.now() }, this.look().s);
  }

  look() {
    const tree = layout();
    const sp = spaces().find((p) => p.active);
    const session = sp?.tabs?.find((t) => t.active)?.id ?? null;
    const liveSessions = sp?.tabs?.map((t) => t.id) ?? null;
    return { tree, s: { ...seen(tree), space: sp?.id, session, liveSessions, now: Date.now() } };
  }

  // The commands with Atelier's widths in the same batch: resized from the next tick, the panel drew a frame at the old width.
  apply(tree, cmds) {
    const batch = withSizes(tree, cmds, shared("panel.sizes") ?? {});
    if (batch.resize.length) this.sizeSent = { key: JSON.stringify(batch.resize), at: Date.now() };
    for (const [name, args] of batch.cmds) run(name, args);
  }

  keep(mem) {
    if (mem.tabs !== this.mem.tabs || mem.seq !== this.mem.seq) {
      localStorage.setItem("tabs", JSON.stringify({ tabs: mem.tabs, seq: mem.seq }));
    }
    this.mem = mem;
  }

  publish(space, agents, session = null) {
    const own = shared("browser.tabs")?.own ?? [];
    // Which chat it is for: the Browser panel waits for the pick of the chat it is in.
    const payload = { ...activePayload(this.mem, space, agents, session, own), space, session };
    const pick = `${space} ${session} ${payload.browser?.tab ?? null}`;
    if (pick !== this.lastPick) { this.lastPick = pick; log("pick", { tab: payload.browser?.tab ?? null, space, session, listed: agents.length, open: own.length }); }
    const key = JSON.stringify(payload);
    if (key !== this.lastPublished) {
      this.lastPublished = key;
      setShared("panel.active", payload);
    }
  }

  tick(cx) {
    this.notePlace();
    this.shareChanged();
    const { tree, s } = this.look();
    if (!s.ok) return;
    // Before anything of ours changes a width: what it finds changed is the person's. Whatever goes wrong with a width, the
    // rest goes on: the person's Off switch, Take back and pause are below.
    try { this.widthTick(tree, s); } catch (e) { if (this.widthBad !== e.message) { this.widthBad = e.message; log.error("width", e); } }
    const agents = shared("browser.tabs")?.agents ?? [];
    const was = this.mem.tabs, wasActive = this.mem.tabs?.[s.space]?.active;
    const r = record(this.mem, s);
    if (r.closed) setShared("panel.closed", Date.now());
    this.keys = { ...this.keys, ...shared("simulator.tabs")?.keys, ...shared("atelier.tabs")?.keys };
    this.keep(r.mem);
    let acted = false;
    if (r.cmds?.length) {
      acted = true;
      this.publish(s.space, agents, s.session);
      this.apply(tree, r.cmds);
    }
    const applyAsk = (req) => {
      if (this.ownerOp(req, s)) return;
      if (req.fromFile && req.op === "close" && closesPaused(this.owners, req.id, this.keys)) { log("close-refused", { by: req.by, id: req.id, why: "paused" }); return; }
      const target = resolveTarget(req, spaces(), panes());
      if (target.invalid) return;
      const plan = this.driveOfOpen(req, target, s);
      req = plan.req;
      if (!req) return; // the tab it would navigate is paused
      const scoped = target.targetSpace ? { ...req, targetSpace: target.targetSpace, targetSession: target.targetSession } : req;
      const q = ask(this.mem, scoped, { ...s, now: Date.now(), typing: this.typing() });
      if (plan.own && q.mem !== this.mem) this.recordOwn(req, q.mem);
      if (q.error) notify({ title: q.error, level: "warning" });
      if (q.held?.length) this.held = [...this.held, ...q.held];
      this.keep(q.mem);
      if (q.cmds.length) {
        acted = true;
        this.publish(s.space, agents, s.session);
        this.apply(tree, q.cmds);
      }
    };
    const a = shared("panel.ask");
    if (a && a.at !== this.asked) {
      this.asked = a.at;
      applyAsk(a);
    }
    while (this.queue.length) applyAsk(this.queue.shift());
    this.applyContinue();
    if (++this.scanTicks % 40 === 0 && window()?.visible !== false) void this.scanAsks();
    if (++this.mirror.ticks % 20 === 0) void this.checkMirror();
    if (this.held.length && !this.typing()) {
      const cmds = this.held;
      this.held = [];
      acted = true;
      this.publish(s.space, agents, s.session);
      this.apply(tree, cmds);
    }
    if (this.pendingFileAsk) {
      const fa = this.pendingFileAsk;
      this.pendingFileAsk = null;
      applyAsk(fa);
    }
    if (!this.readingAsk && ++this.fileTicks % 4 === 0 && window()?.visible !== false) {
      this.readingAsk = true;
      readTextFile(`${appHome()}/data/panel/ask.json`).then((txt) => {
        if (!txt) return;
        let parsed = null;
        try { parsed = JSON.parse(txt); } catch { return; }
        if (parsed && typeof parsed.at === "number" && parsed.at > this.fileAsked) {
          this.fileAsked = parsed.at;
          return this.trusted(parsed).then((req) => { this.pendingFileAsk = req; });
        }
      }).catch((e) => log.error("ask", e)).finally(() => { this.readingAsk = false; });
    }
    const curEntry = this.mem.tabs?.[s.space];
    const curSession = s.session ? curEntry?.sessions?.[s.session] : null;
    const curActive = curSession?.active ?? curEntry?.active;
    const wantShown = curSession ? Boolean(curSession.shown) : s.shown;
    if (wantShown && !r.switched && !this.mem.expect && curActive && isAgentTab(curActive) && !agents.some((x) => x.tabId === curActive) && !lateAgentTab(curEntry, s.session, shared("browser.tabs")?.own)) {
      const fallback = (curEntry.last?.browser && curEntry.open.includes(curEntry.last.browser) ? curEntry.last.browser : null)
        ?? curEntry.open[curEntry.open.length - 1] ?? null;
      if (fallback) {
        const q = ask(this.mem, { op: "select", id: fallback }, s);
        this.keep(q.mem);
        if (q.cmds.length) {
          acted = true;
          this.publish(s.space, agents, s.session);
          this.apply(tree, q.cmds);
        }
      }
    }
    this.publish(s.space, agents, s.session);
    this.dropGone();
    this.publishDrive(s, agents);
    if (++this.namesTicks % 200 === 1 && window()?.visible !== false) void this.readNames();
    const panels = offer(shared("workspace.panels"), s.ids);
    if (panels) setShared("workspace.panels", panels);
    if (!acted) this.syncSizes(tree);
    if (this.mem.tabs !== was || this.mem.tabs?.[s.space]?.active !== wasActive || r.switched) cx.notify();
  }

  // The line above the tab the panel shows (owners.js panelLine), drawn by the Browser, Atelier and Simulator panels
  // (drivebar.js): who drives it with Take back, an agent's own tab, or "Yours again" after Take back.
  publishDrive(s, agents) {
    const entry = this.mem.tabs?.[s.space];
    const activeId = (s.session && entry?.sessions?.[s.session]?.active) || entry?.active;
    const shown = !s.shown ? null : activeId && panelOf(activeId) === s.active ? activeId : s.active;
    const now = Date.now();
    const d = panelLine(this.owners, shown, { agents, names: this.names, now, keys: this.keys, marks: shared("panel.marks") ?? {} });
    const next = d ? { ...d, kind: panelOf(d.tab), fading: Boolean(d.until && now > d.until - 600) } : null;
    const key = JSON.stringify(next);
    if (key !== this.lastDrive) { this.lastDrive = key; setShared("panel.drive", next); }
  }

  // Every quest's members (data/herdr-swarm/*/members.json): who an agent tab's terminal is. Every 10 s, gently.
  async readNames() {
    if (this.readingNames) return;
    this.readingNames = true;
    try {
      const root = `${appHome()}/data/herdr-swarm`;
      const r = await exec("/bin/ls", ["-1", root]);
      const list = [];
      for (const q of r.stdout.split("\n").filter((x) => /^[a-z0-9][a-z0-9._-]*$/i.test(x))) {
        try { list.push(JSON.parse((await readTextFile(`${root}/${q}/members.json`)) ?? "")); } catch {}
      }
      this.names = memberNames(list);
      this.killed = new Set(list.flatMap((m) => Object.values(m?.members ?? {})).filter((x) => x?.status === "killed").flatMap((x) => [x.terminal, x.chatId]).filter(Boolean));
    } catch (e) { log.error("names", e); }
    this.readingNames = false;
  }

  // Atelier shown, the chat narrows to a column and the canvas takes the rest; any other panel, or none, the chat fills.
  // Also after the tab bar hid the panel or showed Files. The same resizes are not asked again for 1 s.
  syncSizes(tree) {
    const { cmds, mem: m } = sizeCmds(tree, shared("panel.sizes") ?? {}), mem = remember(this.width_(), shared("layout") ?? "", pxOf(tree), m);
    if (JSON.stringify(mem) !== JSON.stringify(shared("panel.sizes") ?? {})) setShared("panel.sizes", mem);
    const key = JSON.stringify(cmds), now = Date.now();
    if (!cmds.length || (key === this.sizeSent.key && now - this.sizeSent.at < 1000)) return;
    this.sizeSent = { key, at: now };
    for (const [name, args] of cmds) run(name, args);
  }

  select_(id) {
    const { tree, s } = this.look();
    const q = ask(this.mem, { op: "select", id }, s);
    this.keep(q.mem);
    this.publish(s.space, shared("browser.tabs")?.agents ?? [], s.session);
    this.apply(tree, q.cmds);
  }

  close_(id) {
    const { tree, s } = this.look();
    const q = ask(this.mem, { op: "close", id, at: Date.now() }, s);
    this.keep(q.mem);
    this.publish(s.space, shared("browser.tabs")?.agents ?? [], s.session);
    this.apply(tree, q.cmds);
  }

  render(cx) {
    this.notePlace();
    const t = theme();
    const { s } = this.look();
    const list = PANELS.filter((p) => s.ids.includes(p.id));
    const spaceEntry = this.mem.tabs?.[s.space];
    const activeId = (s.session && spaceEntry?.sessions?.[s.session]?.active) || spaceEntry?.active;
    const browserMeta = shared("browser.tabs") ?? {};
    const atelierMeta = shared("atelier.tabs") ?? {};

    const open = [];
    for (const tabId of spaceEntry?.open ?? []) {
      const kind = panelOf(tabId), p = list.find((x) => x.id === kind);
      if (!p) continue;
      const label = kind === "browser" ? (browserMeta.titles?.[tabId] || p.label)
        : kind === "atelier" ? (atelierMeta.titles?.[tabId] || p.label)
        : p.label;
      const on = Boolean(s.shown && (activeId === tabId || (!activeId && s.active === kind)));
      const drive = this.owners.tabs?.[tabId];
      const driven = drive?.mode === "driving-yours" ? drive : null;
      open.push({ id: tabId, kind, label, tooltip: driven ? `${label}: ${driven.agent?.name ?? "an agent"} is driving` : label, icon: p.icon, on, agent: false, driven });
    }
    if (s.ids.includes("browser")) {
      for (const a of browserMeta.agents ?? []) {
        const on = Boolean(s.shown && s.active === "browser" && activeId === a.tabId);
        const tip = `${a.agent || "Agent"}${a.terminal ? ` (${a.terminal})` : ""}: ${a.label || "tab"}`;
        open.push({ id: a.tabId, kind: "browser", label: a.label || a.agent || "Agent", tooltip: tip, icon: "mods/browser/agent.svg", on, agent: true });
      }
    }

    const counts = {};
    for (const tabId of spaceEntry?.open ?? []) {
      const k = panelOf(tabId);
      counts[k] = (counts[k] ?? 0) + 1;
    }
    const menu = list.filter((p) => p.mod).map((p) => ({
      id: p.id, label: p.label, icon: p.icon, keys: keyOf(p.id), multi: Boolean(p.multi), count: counts[p.id] ?? 0,
    }));
    const tab = (item) => {
      const showClose = item.on || this.hoverTab === item.id;
      return h_flex().id(`panel-tab-${item.id}`).h(26).max_w(168).min_w(0).px(8).gap(6).flex_shrink_1().items_center().rounded(6).text_size(12)
        .bg(item.on ? t.selected : t.background).text_color(item.on ? t.foreground : t.muted).hover((st) => st.bg(item.on ? t.selected : t.hover))
        .tooltip(item.tooltip)
        .on_hover((hovered, cx) => {
          const next = hovered ? item.id : this.hoverTab === item.id ? null : this.hoverTab;
          if (next !== this.hoverTab) { this.hoverTab = next; cx.notify(); }
        })
        .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); this.close_(item.id); cx.notify(); })
        .on_click((_e, cx) => { this.select_(item.id); cx.notify(); })
        .child(svg(item.icon).size(13).flex_none().when(item.agent && !item.on, (el) => el.text_color(t.accent)))
        .when(item.driven, (el) => el.child(div().size(6).flex_none().rounded(3).bg(PROVIDER[item.driven.agent?.provider] ?? t.accent)))
        .child(div().flex_1().min_w(0).truncate().child(item.label))
        .when(showClose, (el) => el.child(div().id(`panel-close-${item.id}`).flex_none().text_color(t.dim).hover((st) => st.text_color(t.foreground)).tooltip(`Close ${item.label}`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.close_(item.id); cx.notify(); })
          .child(svg("mods/pane/close.svg").size(11))));
    };
    const button = (id, icon, tip, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(tip).child(svg(icon).size(14)).on_mouse_down("left", action);
    return h_flex().id("panel-header").on_size_change((size) => { this.width = size.width; this.height = size.height; }).size_full().min_w(0).px(6).gap(2).items_center().bg(t.background).border_b(1).border_color(t.border)
      .child(h_flex().id("panel-tabs").min_w(0).gap(2).items_center().overflow_x_scrollbar().children(open.map(tab)))
      // The + menu opens under the button (a click event has no position: the press has its bounds).
      .when(menu.length > 0, (el) => el.child(button("panel-add", "mods/panel-header/plus.svg", "Add panel", (e) => {
        const b = e.bounds;
        openOverlay({ mod: "panel-menu", kind: "popup", width: 236, height: 8 + 32 * Math.max(2, menu.length), props: { menu, open: open.map((p) => p.kind) }, ...(b ? { at: { x: b.x, y: b.y + b.height + 4 } } : {}) });
      })))
      .child(div().flex_1());
  }
}
