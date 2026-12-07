// The shared side panel's list of mod panels (Files and Changes are the top bar's pills): the + menu (a popup from
// panel-header) and, with props {empty: true}, the empty state the panel shows when no tab is open. A pick asks the top bar (herdr-mods-tabs) to open it ("panel.ask").
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, theme, shared, setShared, props, closeOverlay } from "herdr";

export default class PanelMenu extends View {
  render() {
    const t = theme();
    const { menu: list = [], toggle = "" } = shared("panel.offered") ?? {};
    const open = shared("panel.tabs")?.[spaces().find((p) => p.active)?.id]?.open ?? [];
    const overlay = props()?.overlay, empty = props()?.empty === true;
    const row = (p) => h_flex().id(`panel-pick-${p.id}`).h(30).px(9).gap(9).flex_none().items_center().rounded(6).text_size(13)
      .hover((s) => s.bg(t.selected))
      .on_click(() => { if (overlay) closeOverlay(overlay); setShared("panel.ask", { op: "open", id: p.id, at: Date.now() }); })
      .child(svg(p.icon).size(14).flex_none().text_color(t.muted))
      .child(div().child(p.label))
      .when(!empty && open.includes(p.id), (el) => el.child(div().text_size(12).text_color(t.dim).child("open")))
      .child(div().flex_1())
      .child(div().text_size(12).text_color(t.dim).child(p.keys));
    const rows = list.length ? v_flex().gap(2).children(list.map(row))
      : v_flex().px(9).py(4).gap(2).child(div().text_size(13).child("No panels installed yet"))
        .child(div().text_size(12).text_color(t.dim).child("Add one with herdr-mods' install.sh, e.g. ./install.sh browser."));
    if (!empty) return v_flex().id("panel-menu").size_full().p(5).bg(t.popover).text_color(t.foreground).child(rows);
    return v_flex().id("panel-empty").size_full().items_center().justify_center().bg(t.background).text_color(t.foreground)
      .child(v_flex().w(280).max_w_full().px(12)
        .when(list.length > 0, (el) => el.child(div().text_size(14).font_semibold().mb(4).child("Open a panel"))
          .child(div().text_size(12).text_color(t.dim).mb(12).child("Pick one, or press its keys.")))
        .child(rows)
        .when(Boolean(toggle), (el) => el.child(div().text_size(12).text_color(t.dim).mt(14).child(`${toggle} hides or shows this panel.`))));
  }
}
