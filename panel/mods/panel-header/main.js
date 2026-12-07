// The side panel's header (install.sh sets it as the header of your layout's panel-body stack): a tab for each panel open
// in this space, a + menu to add one, and a button that hides the panel. It also keeps the panel's state, from a timer:
// the header starts with the panel's first show and stays alive while hidden, and its timers keep running then. So it
// records the open tabs per space, says "panel.closed" when the person hides the panel (the hidden panel mods end their
// processes), answers "panel.ask" (the + menu and the Simulator's Close), gives Atelier its widths (sizes.js), and adds
// the panels to "workspace.panels" so the layout's tab bar restores them per space.
// state.js and sizes.js are copied in by install.sh (panel/lib).
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, openOverlay, theme, shared, setShared, layout, keys, run, checking } from "herdr";
import { PANELS, seen, record, ask, offer, select, toggle, hint, SHOW } from "./state.js";
import { sizeCmds, withSizes } from "./sizes.js";

const keyOf = (id) => hint(keys().find((k) => k.action === `mod.open:panel-${id}`)?.keys);

export default class PanelHeader extends View {
  init(_props, cx) {
    try { this.mem = JSON.parse(localStorage.getItem("tabs") ?? "{}") ?? {}; } catch { this.mem = {}; }
    this.mem = { tabs: this.mem.tabs ?? {} };
    this.asked = shared("panel.ask")?.at; // an ask from before this copy started is not news
    this.sizeSent = { key: "", at: 0 };
    if (checking()) return;
    cx.timer.every(100, (cx) => this.tick(cx));
  }

  look() {
    const tree = layout();
    return { tree, s: { ...seen(tree), space: spaces().find((p) => p.active)?.id, now: Date.now() } };
  }

  // The commands with Atelier's widths in the same batch: resized from the next tick, the panel drew a frame at the old width.
  apply(tree, cmds) {
    const batch = withSizes(tree, cmds, shared("panel.sizes") ?? {});
    if (batch.resize.length) this.sizeSent = { key: JSON.stringify(batch.resize), at: Date.now() };
    for (const [name, args] of batch.cmds) run(name, args);
  }

  keep(mem) {
    if (mem.tabs !== this.mem.tabs) localStorage.setItem("tabs", JSON.stringify({ tabs: mem.tabs }));
    this.mem = mem;
  }

  tick(cx) {
    const { tree, s } = this.look();
    if (!s.ok) return;
    const was = this.mem.tabs, r = record(this.mem, s);
    if (r.closed) setShared("panel.closed", Date.now());
    this.keep(r.mem);
    const a = shared("panel.ask");
    if (a && a.at !== this.asked) {
      this.asked = a.at;
      const q = ask(this.mem, a, s);
      this.keep(q.mem);
      this.apply(tree, q.cmds);
    }
    const panels = offer(shared("workspace.panels"), s.ids);
    if (panels) setShared("workspace.panels", panels);
    this.syncSizes(tree);
    if (this.mem.tabs !== was) cx.notify();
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

  close_(id) {
    const { tree, s } = this.look();
    const q = ask(this.mem, { op: "close", id }, s);
    this.keep(q.mem);
    this.apply(tree, q.cmds);
  }

  render(cx) {
    const t = theme();
    const { s } = this.look();
    const list = PANELS.filter((p) => s.ids.includes(p.id));
    const open = (this.mem.tabs?.[s.space]?.open ?? []).map((id) => list.find((p) => p.id === id)).filter(Boolean);
    const menu = list.filter((p) => p.mod).map((p) => ({ id: p.id, label: p.label, icon: p.icon, keys: keyOf(p.id) }));
    const hideKey = keyOf("toggle");
    const tab = (p) => {
      const on = p.id === s.active;
      return h_flex().id(`panel-tab-${p.id}`).h(26).px(8).gap(6).flex_none().items_center().rounded(6).text_size(12)
        .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted).hover((st) => st.bg(on ? t.selected : t.hover))
        .on_click(() => this.apply(layout(), [select(p.id), SHOW]))
        .child(svg(p.icon).size(13)).child(div().truncate().child(p.label))
        .when(on, (el) => el.child(div().id(`panel-close-${p.id}`).text_color(t.dim).hover((st) => st.text_color(t.foreground)).tooltip(`Close ${p.label}`)
          .on_click((_e, cx) => { cx.stop_propagation(); this.close_(p.id); cx.notify(); })
          .child(svg("mods/pane/close.svg").size(11))));
    };
    const button = (id, icon, tip, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(tip).child(svg(icon).size(14)).on_mouse_down("left", action);
    return h_flex().id("panel-header").size_full().min_w(0).px(6).gap(2).items_center().bg(t.background).border_b(1).border_color(t.border)
      .child(h_flex().id("panel-tabs").min_w(0).gap(2).items_center().overflow_x_scrollbar().children(open.map(tab)))
      // The + menu opens under the button (a click event has no position: the press has its bounds).
      .when(menu.length > 0, (el) => el.child(button("panel-add", "mods/panel-header/plus.svg", "Add panel", (e) => {
        const b = e.bounds;
        openOverlay({ mod: "panel-menu", kind: "popup", width: 236, height: 8 + 32 * Math.max(2, menu.length), props: { menu, open: open.map((p) => p.id) }, ...(b ? { at: { x: b.x, y: b.y + b.height + 4 } } : {}) });
      })))
      .child(div().flex_1())
      .child(button("panel-hide", "mods/panel-header/panel-right.svg", `Hide panel${hideKey ? ` (${hideKey})` : ""}`, () => this.apply(layout(), toggle(layout(), "panel") ?? [])));
  }
}
