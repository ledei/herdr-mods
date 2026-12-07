// The herdr-mods layout's top bar (from tabs-browser): the terminal tabs and one button that shows or hides the shared
// side panel. It is always shown, so it also keeps the panel's state for every space (state.js), answers the panel
// mods' asks ("panel.ask") and the panel keys (<mod>.browser, .atelier), and gives Atelier the room (sizes.js).
// Shared: "panel.tabs" (per space {open, active, shown}), "panel.offered" (what the header, + menu and empty state list).
import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, setShared, layout, settings, nextCommand, checking, exec, appHome, keys } from "herdr";
import { PANELS, offered, menu, sync, ask, hint } from "./state.js";
import { sizeCmds, withSizes } from "./sizes.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The key bound to an action, for the menus' hints ("" when the person has none).
const keyOf = (action) => hint(keys().find((k) => k.action === action)?.keys);
const toggleKey = () => keyOf("herdr-mods-tabs.panel") || keyOf("layout.toggle:panel"); // an older install kept its binding

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    const tabs = shared("panel.tabs");
    this.mem = { tabs: tabs && typeof tabs === "object" && !Array.isArray(tabs) ? tabs : {} };
    this.asked = shared("panel.ask")?.at; // an ask from before this copy started is not news
    try { this.sizes = JSON.parse(localStorage.getItem("sizes") ?? "{}") ?? {}; } catch { this.sizes = {}; }
    this.sizeSent = { key: "", at: 0 };
    if (checking()) return;
    // <mod>.browser, .atelier (keys.json): show that panel, or hide the panel when it already shows it.
    cx.spawn(async (cx) => { for (;;) { const id = await nextCommand(); this.request({ op: "toggle", id }); cx.notify(); } });
    // Which panel mods are installed. exec, not readTextFile: herdr's fs refuses a test home outside the person's home.
    cx.spawn(async (cx) => {
      const mods = PANELS.filter((p) => p.mod).map((p) => p.mod);
      const found = await Promise.all(mods.map((m) => exec("/bin/test", ["-d", `${appHome()}/mods/${m}`]).then((r) => r.code === 0, () => false)));
      this.installed = mods.filter((_, i) => found[i]);
      cx.notify();
    });
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // What the layout shows now, as state.js reads it.
  look() {
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    const ids = offered(root, this.installed ?? [], shared("workspace.panels") ?? undefined).map((p) => p.id);
    return { root, panel, seen: { space: spaces().find((p) => p.active)?.id, shown: Boolean(panel && !panel.hidden), active: body?.active, ids, now: Date.now() } };
  }

  apply({ mem, cmds, closed }) {
    // The person hid the panel: its hidden mods (browser, atelier) end their processes.
    if (closed) setShared("panel.closed", Date.now());
    if (mem.tabs !== this.mem.tabs) setShared("panel.tabs", mem.tabs);
    this.mem = mem;
    // The widths go in the same batch: resized from the next render, the panel drew a frame at the old width.
    const batch = withSizes(layout(), cmds, this.sizes);
    if (batch.resize.length) this.sizeSent = { key: JSON.stringify(batch.resize), at: Date.now() };
    for (const [name, args] of batch.cmds) run(name, args);
  }

  request(a) {
    if (this.installed !== undefined) this.apply(ask(this.mem, a, this.look().seen));
  }

  // What the header, + menu and empty state list, with the keys the person has for them.
  publish(ids) {
    const list = PANELS.filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, label: p.label, icon: p.icon, mod: p.mod, keys: keyOf(`herdr-mods-tabs.${p.id}`) }));
    const value = { list, menu: menu(list), toggle: toggleKey() }, key = JSON.stringify(value);
    // Compared with what this copy last wrote, not a read back: setShared redraws every mod, this bar included.
    if (key !== this.offeredKey) { this.offeredKey = key; setShared("panel.offered", value); }
  }

  // Files and Changes stay top bar pills, drawn as tabs-browser draws them: a click opens that panel (a tab in the
  // panel), or hides the panel when it already shows it.
  pill(t, p, on) {
    return h_flex().id(`panel-${p.id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => this.request({ op: "toggle", id: p.id })).child(svg(p.icon).size(14)).child(p.label);
  }

  // From tabs-atelier: Atelier shown, the chat narrows to a column and the canvas takes the rest; any other panel, or
  // none: the chat fills. The same resizes are not asked again for 1 s, so a tree that hasn't caught up doesn't repeat them.
  syncSizes(root) {
    const { cmds, mem } = sizeCmds(root, this.sizes);
    if (JSON.stringify(mem) !== JSON.stringify(this.sizes)) { this.sizes = mem; localStorage.setItem("sizes", JSON.stringify(mem)); }
    const key = JSON.stringify(cmds), now = Date.now();
    if (!cmds.length || (key === this.sizeSent.key && now - this.sizeSent.at < 1000)) return;
    this.sizeSent = { key, at: now };
    for (const [name, args] of cmds) run(name, args);
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const { panel, seen } = this.look();
    if (this.installed !== undefined) { // a stored Browser or Atelier tab waits for the check
      const a = shared("panel.ask");
      if (a && a.at !== this.asked) { this.asked = a.at; this.apply(ask(this.mem, a, seen)); }
      this.apply(sync(this.mem, seen));
      this.publish(seen.ids);
    }
    if (!checking()) this.syncSizes(root);
    const on = Boolean(panel && !panel.hidden), toggle = toggleKey();
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .children(PANELS.filter((p) => !p.mod && seen.ids.includes(p.id)).map((p) => this.pill(t, p, on && seen.active === p.id)))
      .child(div().id("panel-toggle").size(26).flex_none().flex().items_center().justify_center().rounded(6)
        .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover))
        .tooltip(`${on ? "Hide" : "Show"} panel${toggle ? ` (${toggle})` : ""}`)
        .on_mouse_down("left", stop).on_click(() => this.request({ op: "toggle", id: "panel" }))
        .child(svg("mods/herdr-mods-tabs/panel-right.svg").size(15)))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/herdr-mods-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/herdr-mods-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/herdr-mods-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
