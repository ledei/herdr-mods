// The side panel's header (install.sh sets it as the header of your layout's panel-body stack): a tab for each panel open
// in this space (including multiple Browser and Atelier instances, plus active-tab agent browser tabs), a + menu to add
// one, and a button that hides the panel. It also keeps the panel's state from a timer, publishes "panel.active" for
// Browser and Atelier, answers "panel.ask", gives Atelier its widths (sizes.js), and adds the panels to "workspace.panels".
// state.js and sizes.js are copied in by install.sh (panel/lib).
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, openOverlay, theme, shared, setShared, layout, keys, run, checking, notify, readTextFile, writeTextFile, appHome, window, exec, watchFolder } from "herdr";
import { PANELS, seen, record, ask, resolveTarget, offer, hint, migrateMem, panelOf, isAgentTab, activePayload, tabFor } from "./state.js";
import { emptyOwners, applyOp, openPlan, release, freshAsks, memberOf, memberNames, panelLine, FILE_OWNER_OPS } from "./owners.js";
import { questLog } from "./qlog.js";
import { sizeCmds, withSizes } from "./sizes.js";
import { devlog } from "./devlog.js";
const log = devlog("panel-header");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload

const PROVIDER = { claude: "#d97757", agy: "#5b9cf6", codex: "#34c78b" };
const OWNER_OPS = new Set(["take", "release", "takeback", "allow"]);
const TYPING_MS = 3000;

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
    this.mirror = { busy: false, dirty: false };
    this.sizeSent = { key: "", at: 0 };
    this.lastPublished = "";
    this.hoverTab = null;
    this.names = {}; // terminal -> {name, provider} over the quests' members, for the own-tab line
    this.namesTicks = 0;
    this.lastDrive = "";
    if (checking()) return;
    log("init", { loaded: LOADED });
    log.watchGaps(cx);
    cx.timer.every(50, (cx) => this.tick(cx));
    this.setOwners(this.owners);
    cx.spawn((cx) => this.watchAsks(cx));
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
      for (const name of freshAsks(r.stdout.split("\n"), this.seenAsks, this.askStart)) {
        this.seenAsks.add(name);
        try {
          const req = await this.trusted(JSON.parse((await readTextFile(`${dir}/${name}`)) ?? ""));
          if (req) this.queue.push(req);
        } catch (e) { log.error("ask-file", e); }
      }
    } catch (e) { log.error("scan-asks", e); }
    this.scanning = false;
  }

  // A request file is anyone's: it may ask for a panel, take or release, never allow or takeback (the person's own
  // buttons). Name, role and provider are read from the quest's members.json for a terminal that is in that quest, so a
  // file cannot claim another role or quest. It can still name another terminal: the map is for clarity and consent, not
  // security (same-user processes can claim any terminal, as with the browser's groups).
  async trusted(req) {
    if (!req || typeof req.op !== "string") return null;
    if (!["open", "new", "select", "close", ...FILE_OWNER_OPS].includes(req.op)) return null;
    const claims = FILE_OWNER_OPS.has(req.op) || (req.op === "open" && (req.url || req.canvas) && req.quest);
    if (!claims) return req;
    const quest = String(req.quest ?? "");
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(quest)) return null;
    let members = null;
    try { members = JSON.parse((await readTextFile(`${appHome()}/data/herdr-swarm/${quest}/members.json`)) ?? ""); } catch { return null; }
    const who = memberOf(members, req.terminal);
    if (!who) return null;
    let questTitle = null; // the banner's "Quest: <title>"
    try { questTitle = JSON.parse((await readTextFile(`${appHome()}/data/herdr-swarm/${quest}/plan.json`)) ?? "")?.title ?? null; } catch {}
    return { op: req.op, id: req.id, at: req.at, terminal: req.terminal, ...(req.url ? { url: req.url } : {}), ...(req.canvas ? { canvas: req.canvas } : {}), ...(req.why ? { why: String(req.why).slice(0, 200) } : {}), ...(typeof questTitle === "string" ? { questTitle: questTitle.slice(0, 120) } : {}), ...who, quest };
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

  async writeMirror() {
    if (this.mirror.busy) { this.mirror.dirty = true; return; }
    this.mirror.busy = true;
    try {
      const file = `${appHome()}/data/panel/owners.json`;
      await exec("/bin/mkdir", ["-p", `${appHome()}/data/panel`]);
      await writeTextFile(file, JSON.stringify({ ...this.owners, at: Date.now() }), await readTextFile(file));
    } catch (e) { log.error("mirror", e); }
    this.mirror.busy = false;
    if (this.mirror.dirty) { this.mirror.dirty = false; void this.writeMirror(); }
  }

  // take / release / takeback / allow. A refused take changes nothing (the CLI and the MCP gate already told the agent).
  ownerOp(req, s) {
    if (!OWNER_OPS.has(req.op)) return false;
    const t = req.terminal ? resolveTarget(req, spaces(), panes()) : { targetSpace: s.space, targetSession: s.session, invalid: false };
    if (t.invalid) return true;
    const titles = { ...(shared("browser.tabs")?.titles ?? {}), ...(shared("atelier.tabs")?.titles ?? {}) };
    const ctx = {
      tabOf: (kind) => tabFor(this.mem, kind, t.targetSpace ?? s.space, t.targetSession ?? s.session),
      labelOf: (id) => titles[id] || PANELS.find((p) => p.id === panelOf(id))?.label || id,
      now: Date.now(),
    };
    const r = applyOp(this.owners, req, ctx);
    if (!r) return false;
    if (r.refused) { log("take-refused", { by: req.by, id: req.id, why: r.refused }); return true; }
    if (r.events.length) { this.setOwners(r.owners); this.logEvents(r.events); }
    return true;
  }

  // A closed tab ends its drive: no banner for a tab that is gone.
  dropGone() {
    const open = new Set(Object.values(this.mem.tabs ?? {}).flatMap((e) => e?.open ?? []));
    let o = this.owners, events = [];
    for (const [id, e] of Object.entries(this.owners.tabs ?? {})) {
      if (e.mode !== "driving-yours" || !id.includes(":") || isAgentTab(id) || open.has(id)) continue;
      const r = release(o, id, e.driver, Date.now());
      o = r.owners; events = events.concat(r.events);
    }
    if (events.length) { this.setOwners(o); this.logEvents(events); }
  }

  // Take and release events: the dev log, the quest-log hook (a no-op until step 4's logger sets it), and a local file the
  // logger can read: data/panel/events.jsonl (tab ids, agent names, quest ids; no page content).
  logEvents(events) {
    for (const ev of events) {
      log("owner", ev);
      questLog(ev);
      exec("/bin/sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "sh", JSON.stringify(ev), `${appHome()}/data/panel/events.jsonl`]).catch(() => {});
    }
  }

  // An agent's open --url / --canvas acts on the person's tab: record it as a take, or send it to a tab of its own.
  driveOfOpen(req, target, s) {
    if (req.op !== "open" || !(req.url || req.canvas)) return req;
    const titles = { ...(shared("browser.tabs")?.titles ?? {}), ...(shared("atelier.tabs")?.titles ?? {}) };
    const space = target.targetSpace ?? s.space, session = target.targetSession ?? s.session;
    const plan = openPlan(this.owners, req, { tabOf: (k) => tabFor(this.mem, k, space, session), labelOf: (id) => titles[id] || id, now: Date.now() });
    if (plan.events.length) { this.setOwners(plan.owners); this.logEvents(plan.events); }
    if (plan.refused) log("open-own-tab", { by: req.by, why: plan.refused });
    return plan.req;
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
    const payload = activePayload(this.mem, space, agents, session);
    const key = JSON.stringify(payload);
    if (key !== this.lastPublished) {
      this.lastPublished = key;
      setShared("panel.active", payload);
    }
  }

  tick(cx) {
    const { tree, s } = this.look();
    if (!s.ok) return;
    const agents = shared("browser.tabs")?.agents ?? [];
    const was = this.mem.tabs, wasActive = this.mem.tabs?.[s.space]?.active;
    const r = record(this.mem, s);
    if (r.closed) setShared("panel.closed", Date.now());
    this.keep(r.mem);
    let acted = false;
    if (r.cmds?.length) {
      acted = true;
      this.publish(s.space, agents, s.session);
      this.apply(tree, r.cmds);
    }
    const applyAsk = (req) => {
      if (this.ownerOp(req, s)) return;
      const target = resolveTarget(req, spaces(), panes());
      if (target.invalid) return;
      req = this.driveOfOpen(req, target, s);
      const scoped = target.targetSpace ? { ...req, targetSpace: target.targetSpace, targetSession: target.targetSession } : req;
      const q = ask(this.mem, scoped, { ...s, now: Date.now(), typing: this.typing() });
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
    if (++this.scanTicks % 40 === 0 && window()?.visible !== false) void this.scanAsks();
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
    if (wantShown && !r.switched && !this.mem.expect && curActive && isAgentTab(curActive) && !agents.some((x) => x.tabId === curActive)) {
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
    if (Object.keys(this.owners.tabs ?? {}).length) this.dropGone();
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
    const d = panelLine(this.owners, shown, { agents, names: this.names, now });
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
    } catch (e) { log.error("names", e); }
    this.readingNames = false;
  }

  // Atelier shown, the chat narrows to a column and the canvas takes the rest; any other panel, or none, the chat fills.
  // Also after the tab bar hid the panel or showed Files. The same resizes are not asked again for 1 s.
  syncSizes(tree) {
    const { cmds, mem } = sizeCmds(tree, shared("panel.sizes") ?? {});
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
    return h_flex().id("panel-header").size_full().min_w(0).px(6).gap(2).items_center().bg(t.background).border_b(1).border_color(t.border)
      .child(h_flex().id("panel-tabs").min_w(0).gap(2).items_center().overflow_x_scrollbar().children(open.map(tab)))
      // The + menu opens under the button (a click event has no position: the press has its bounds).
      .when(menu.length > 0, (el) => el.child(button("panel-add", "mods/panel-header/plus.svg", "Add panel", (e) => {
        const b = e.bounds;
        openOverlay({ mod: "panel-menu", kind: "popup", width: 236, height: 8 + 32 * Math.max(2, menu.length), props: { menu, open: open.map((p) => p.kind) }, ...(b ? { at: { x: b.x, y: b.y + b.height + 4 } } : {}) });
      })))
      .child(div().flex_1());
  }
}
