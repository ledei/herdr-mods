// The line above a side-panel tab's page (design: QuestTabs.dc.html). panel-header works out what it says for the tab
// the panel shows (owners.js panelLine) and shares it as "panel.drive"; the Browser, Atelier and Simulator panels draw it
// at the top of their block, above their toolbar, and start their native page view below it (driveHeight).
//   drive: 40 px bar, provider dot, "<agent> is driving this tab", "Quest: <title> · <why>", Take back.
//   own:   34 px quiet line, "<agent>'s own tab. Your tabs are untouched."
//   back:  34 px line after Take back, "Yours again. <agent> carries on in its own tab.", fading out.
// The same file is copied into browser/mod, atelier/mod and ios-sim/mod (a mod cannot import another's files);
// panel/test/drivebar.test.mjs keeps the copies equal.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, settings } from "herdr";

const PROVIDER = { claude: "#d97757", agy: "#5b9cf6", codex: "#34c78b" };
export const DRIVE_H = 40, LINE_H = 34;

/** The line for a panel of this kind now, or null. */
export function driveLine(kind) {
  const d = shared("panel.drive");
  return d && d.kind === kind ? d : null;
}

/** Its height in window px (0 when none): where the native page view starts below the line. */
export function driveHeight(d) {
  if (!d) return 0;
  return (d.mode === "drive" ? DRIVE_H : LINE_H) * (Number(settings()?.zoom) || 1);
}

const dot = (color) => div().size(6).flex_none().rounded(3).bg(color);

/** The element, or null. check: this mod's check.svg path (the "Yours again" tick). */
export function driveBar(d, t, { check } = {}) {
  if (!d) return null;
  const color = PROVIDER[d.provider] ?? t.accent;
  if (d.mode === "drive") {
    return h_flex().id("panel-drive").relative().w_full().h(DRIVE_H).flex_none().pl(12).pr(6).gap(8).items_center()
      .bg(t.raised).border_b_1().border_color(t.border)
      .child(div().absolute().left(0).top(0).bottom(0).w(2).bg(color))
      .child(dot(color))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12).font_semibold().text_color(t.foreground).truncate().child(d.text))
        .child(div().text_size(11).text_color(t.muted).truncate().child(d.sub ?? "")))
      .child(div().id("panel-drive-takeback").h(24).px(10).flex_none().flex().items_center().rounded(6).cursor_pointer()
        .bg(t.solid ?? t.foreground).text_color(t.solid_foreground ?? t.background).text_size(12).font_semibold()
        .hover((st) => st.bg(t.muted)).tooltip("End the drive now; the agent carries on in its own tab")
        .on_click((_e, cx) => { setShared("panel.ask", { op: "takeback", id: d.tab, at: Date.now() }); cx.notify(); })
        .child("Take back"));
  }
  const line = h_flex().id(`panel-line-${d.mode}`).w_full().h(LINE_H).flex_none().px(12).gap(8).items_center()
    .border_b_1().border_color(t.border).text_size(12).text_color(t.muted);
  if (d.mode === "own") return line.child(dot(color)).child(div().min_w(0).truncate().child(d.text));
  // Fades as it goes (panel-header sets `fading` shortly before it ends): opacity only, so reduced motion is the same.
  return line.opacity(d.fading ? 0 : 1).transition("opacity", { duration: 500, easing: "ease-out" })
    .when(Boolean(check), (el) => el.child(svg(check).size(13).flex_none().text_color(t.done ?? t.accent)))
    .child(div().flex_none().text_color(t.foreground).child(d.text))
    .child(div().min_w(0).truncate().child(d.sub ?? ""));
}
