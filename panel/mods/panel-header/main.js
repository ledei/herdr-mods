// The side panel's header (install.sh sets it as the header of your layout's panel-body stack): a tab for each panel open
// in this space (including multiple Browser and Atelier instances, plus active-tab agent browser tabs), a + menu to add
// one, and a button that hides the panel. It also keeps the panel's state from a timer, publishes "panel.active" for
// Browser and Atelier, answers "panel.ask", gives Atelier its widths (sizes.js), and adds the panels to "workspace.panels".
// state.js and sizes.js are copied in by install.sh (panel/lib).
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, openOverlay, theme, shared, setShared, layout, keys, run, checking, notify, readTextFile, appHome, window } from "herdr";
import { PANELS, seen, record, ask, resolveTarget, offer, hint, migrateMem, panelOf, isAgentTab, activePayload } from "./state.js";
import { sizeCmds, withSizes } from "./sizes.js";
import { devlog } from "./devlog.js";
const log = devlog("panel-header");
const LOADED = new Date().toISOString(); // module code runs once per source version: a new value means a reload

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
    this.sizeSent = { key: "", at: 0 };
    this.lastPublished = "";
    this.hoverTab = null;
    if (checking()) return;
    log("init", { loaded: LOADED });
    log.watchGaps(cx);
    cx.timer.every(50, (cx) => this.tick(cx));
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
      const target = resolveTarget(req, spaces(), panes());
      if (target.invalid) return;
      const scoped = target.targetSpace ? { ...req, targetSpace: target.targetSpace, targetSession: target.targetSession } : req;
      const q = ask(this.mem, scoped, { ...s, now: Date.now() });
      if (q.error) notify({ title: q.error, level: "warning" });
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
          this.pendingFileAsk = parsed;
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
    const panels = offer(shared("workspace.panels"), s.ids);
    if (panels) setShared("workspace.panels", panels);
    if (!acted) this.syncSizes(tree);
    if (this.mem.tabs !== was || this.mem.tabs?.[s.space]?.active !== wasActive || r.switched) cx.notify();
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
      open.push({ id: tabId, kind, label, tooltip: label, icon: p.icon, on, agent: false });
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
