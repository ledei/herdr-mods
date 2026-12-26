// The side halls in the panel: the tabs of the approved SideQuests board, the large screens of the orchestrator's room, and
// Pause and Resume. side-view.js says what there is; this draws it.
import { div, image } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { boxAt } from "./house.js";
import { TAB_COLORS } from "./side-view.js";

const FOCUS = "#7aa2f7", EDGE = "#384152", NONE = "#00000000";

/** A button that Tab reaches and Enter or Space presses, and that shows where the keyboard is. */
export const button = (id, label, onClick) =>
  Button.new(id).tab_index(0).cursor_pointer().border_1().focus((s) => s.border_color(FOCUS)).accessibility_label(label).on_click((_e, cx) => onClick(cx));

/** A tab's small line. With a `tail` ("needs you") the words before it are what gets cut. */
const said = ({ words, tail }) => (tail
  ? h_flex().flex_1().min_w(0).gap(3).child(div().min_w(0).truncate().child(words.slice(0, -tail.length - 1))).child(div().flex_none().child(tail))
  : div().flex_1().min_w(0).truncate().child(words));

/** One tab for the main hall and one per side quest (sideView's `main` and `tabs`). `pick(id, cx)` walks into a house. */
export function tabRow({ main, tabs }, picked, pick, width = 0) {
  // "5 side quests, 2 run from here" is long: its tab has room for that while the others still have 100 each.
  const roomy = !main.ask && main.words.length > 24 && width - 24 - 196 >= tabs.length * 100;
  const tab = (id, name, t) => {
    const on = id === picked, says = [t.words, t.cause].filter(Boolean).join(". ");
    return button(`side-tab-${id}`, `${t.name}, ${says}`, (cx) => pick(id, cx)).selected(on).tooltip(`${t.name}: ${says}`)
      .flex().flex_col().flex_1().min_w(0).max_w(230).min_h(44).px(10).py(6).gap(2).items_start().justify_center().rounded(8)
      .border_color(on ? EDGE : NONE).bg(on ? TAB_COLORS.picked : NONE).when(!on, (e) => e.hover((s) => s.bg(TAB_COLORS.hover)))
      // Where the tabs are narrow, "needs you" takes room from the others before a name is cut.
      .when(Boolean(t.tail), (e) => e.min_w(150)).when(roomy && t === main, (e) => e.flex_none().w(196))
      .child(div().w_full().truncate().text_size(12.5).font_semibold().text_color(on ? TAB_COLORS.pickedName : TAB_COLORS.name).child(name))
      .child(h_flex().w_full().min_w(0).gap(5).items_center()
        .child(div().flex_none().w(6).h(6).rounded_full().bg(t.dot))
        .child(said(t).text_size(11).text_color(t.ask ? TAB_COLORS.ask : TAB_COLORS.words).when(t.ask, (e) => e.font_semibold())));
  };
  return h_flex().id("side-tabs").w_full().flex_none().gap(4).p(6).bg(TAB_COLORS.bg).border_b(1).border_color(TAB_COLORS.picked)
    .child(tab("main", main.name, main))
    .children(tabs.map((t) => tab(t.id, t.label, t)));
}

/** Pause or Resume, in the hall bar and in the line under the tabs. `busy`: the command is running. */
export const lineButton = (id, label, busy, onClick) =>
  button(id, label, onClick).flex().flex_none().h(28).px(13).items_center().rounded(99).border_color(EDGE)
    .text_size(12).font_medium().text_color(busy ? TAB_COLORS.words : "#e2e8f0").hover((s) => s.bg(TAB_COLORS.hover)).child(label);

/**
 * The line under the bar or the tabs: why something stands still and what is still finishing, in words, with its Pause or
 * Resume button, and the command's own error text below. Null when there is nothing to say and nothing to press.
 */
export function pauseLine({ words = [], control = null, error = null }) {
  const said = words.filter(Boolean).map((w) => (/[.!?…]$/.test(w) ? w : `${w}.`)); // each its own sentence
  if (!said.length && !control && !error) return null;
  return div().id("pause-line").flex().flex_col().w_full().flex_none().px(8).py(5).gap(3).bg(TAB_COLORS.bg).border_b(1).border_color(TAB_COLORS.picked)
    .when(Boolean(said.length || control), (line) => line.child(h_flex().w_full().gap(8).items_center()
      .child(div().id("pause-words").flex_1().min_w(0).role("status").accessibility_label(said.join(" ")).text_size(11).text_color(TAB_COLORS.name).child(said.join(" ")))
      .when(Boolean(control), (e) => e.child(control))))
    .when(Boolean(error), (e) => e.child(div().id("pause-error").role("alert").accessibility_label(error || "").text_size(11).text_color("#f87171").child(error)));
}

/**
 * What the orchestrator's room shows of the side quests: their castles on the map table and, on the screens behind the desk,
 * a branch and a row each. `art`: { castles, graph, bars } (side-view.js). A `blink` block is the step in progress: it
 * fades slowly and back (the board blinks it in steps, which a native loop cannot).
 */
export function mapScreens(L, art) {
  const c = L.cards.orchestrator;
  if (!c || !art) return [];
  const at = (b) => boxAt(L.scale, c.x + b.x, c.y + c.head + b.y, b.w, b.h);
  const placed = (el, b) => el.absolute().left(b.left).top(b.top).w(Math.max(1, b.width)).h(Math.max(1, b.height));
  const rect = (kind) => (b, i) => {
    const el = placed(div().id(`map-${kind}-${i}`), at(b)).bg(b.bg);
    return b.blink ? el.loop("opacity", { from: 1, to: 0.25, period: 2000, easing: "ease-in-out" }) : el;
  };
  return [
    ...art.graph.map(rect("graph")), ...art.bars.map(rect("bar")),
    ...art.castles.filter(Boolean).map((b) => placed(image(`mods/swarm/assets/hall/orchestrator/${b.file}`), at(b))),
  ];
}
