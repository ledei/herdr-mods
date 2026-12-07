// The shared side panel's tab strip (herdr-mods layout): the panels open in this space and a + menu to add one (the
// top bar's button hides the panel). It only draws and asks: the top bar (herdr-mods-tabs) keeps the state
// ("panel.tabs", "panel.offered") and answers "panel.ask".
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, openOverlay, theme, shared, setShared, layout } from "herdr";

const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const ask = (op, id) => setShared("panel.ask", { op, id, at: Date.now() });

export default class PanelHeader extends View {
  render() {
    const t = theme();
    const space = spaces().find((p) => p.active)?.id;
    const { list = [], menu = [] } = shared("panel.offered") ?? {};
    const active = find(layout(), "panel-body")?.active;
    const open = (shared("panel.tabs")?.[space]?.open ?? []).map((id) => list.find((p) => p.id === id)).filter(Boolean);
    const tab = (p) => {
      const on = p.id === active;
      return h_flex().id(`panel-tab-${p.id}`).h(26).px(8).gap(6).flex_none().items_center().rounded(6).text_size(12)
        .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(on ? t.selected : t.hover))
        .on_click(() => ask("open", p.id))
        .child(svg(p.icon).size(13)).child(div().truncate().child(p.label))
        .when(on, (el) => el.child(div().id(`panel-close-${p.id}`).text_color(t.dim).hover((s) => s.text_color(t.foreground)).tooltip(`Close ${p.label}`)
          .on_click((_e, cx) => { cx.stop_propagation(); ask("close", p.id); })
          .child(svg("mods/pane/close.svg").size(11))));
    };
    return h_flex().id("panel-header").size_full().min_w(0).px(6).gap(2).items_center().bg(t.background).border_b(1).border_color(t.border)
      .child(h_flex().id("panel-tabs").min_w(0).gap(2).items_center().overflow_x_scrollbar().children(open.map(tab)))
      // The + menu opens under the button (a click event has no position: the press has its bounds).
      .child(div().id("panel-add").size(26).ml(2).flex_none().flex().items_center().justify_center().rounded(6)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Add panel")
        .on_mouse_down("left", (e) => {
          const b = e.bounds;
          openOverlay({ mod: "panel-menu", kind: "popup", width: 236, height: 8 + 32 * Math.max(2, menu.length), ...(b ? { at: { x: b.x, y: b.y + b.height + 4 } } : {}) });
        })
        .child(svg("mods/herdr-mods-tabs/plus.svg").size(14)));
  }
}
