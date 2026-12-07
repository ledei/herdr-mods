// The side panel's + menu, a popup from panel-header: the mod panels your layout has (props {menu: [{id, label, icon,
// keys}], open: [ids]}). A pick asks the header to open it ("panel.ask").
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, setShared, props, closeOverlay } from "herdr";

export default class PanelMenu extends View {
  render() {
    const t = theme();
    const { menu = [], open = [], overlay } = props() ?? {};
    const row = (p) => h_flex().id(`panel-pick-${p.id}`).h(30).px(9).gap(9).flex_none().items_center().rounded(6).text_size(13)
      .hover((s) => s.bg(t.selected))
      .on_click(() => { if (overlay) closeOverlay(overlay); setShared("panel.ask", { op: "open", id: p.id, at: Date.now() }); })
      .child(svg(p.icon).size(14).flex_none().text_color(t.muted))
      .child(div().child(p.label))
      .when(open.includes(p.id), (el) => el.child(div().text_size(12).text_color(t.dim).child("open")))
      .child(div().flex_1())
      .child(div().text_size(12).text_color(t.dim).child(p.keys ?? ""));
    return v_flex().id("panel-menu").size_full().p(5).gap(2).bg(t.popover).text_color(t.foreground).children(menu.map(row));
  }
}
