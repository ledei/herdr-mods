// The Quest panel's Tabs view (design: QuestTabs.dc.html, state 2): the per-quest switch for agents driving your tabs,
// who uses which tab (mode, since when) with Take back per row, and earlier drives. Rows come from owners.js tabRows
// over shared "panel.owners" (written only by panel-header); presses go back as "panel.ask" ops that panel-header applies.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import { tabRows, ownRows, memberNames } from "./owners.js";

const PROVIDER = { claude: "#d97757", agy: "#5b9cf6", codex: "#34c78b" };
const initials = (name) => String(name ?? "?").split(/[-_ ]/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

// The agent browser tabs that exist now (shared browser.tabs agents: the agents in the herdr tab the person looks at)
// whose terminal is one of this quest's members (`nodes`: the Quest panel's allNodes) are "own tab" rows with Open.
const rowsOf = (quest, nodes) => tabRows(shared("panel.owners") ?? {}, quest, Date.now(), ownRows(shared("browser.tabs")?.agents, memberNames([{ members: nodes ?? [] }])));

/** How many tabs this quest's agents use now (the count on the Tabs pill). */
export const tabCount = (quest, nodes) => (quest ? rowsOf(quest, nodes).inUse.length : 0);

const ask = (op) => setShared("panel.ask", { ...op, at: Date.now() });

export function renderTabs(quest, p, nodes) {
  const rows = rowsOf(quest, nodes);
  const sec = (text) => div().px(14).pt(14).pb(6).text_size(11.5).font_semibold().text_color(p.muted).child(text);
  const avatar = (r) => div().size(22).flex_none().rounded(11).flex().items_center().justify_center().bg(PROVIDER[r.provider] ?? p.accent)
    .text_size(10).font_bold().text_color("#111316").child(initials(r.agent));
  const row = (r, i, right) => h_flex().id(`tab-row-${i}-${r.id}`).px(14).py(10).gap(10).items_center().border_t(1).border_color(p.border)
    .child(avatar(r))
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(12.5).text_color(r.note ? p.muted : p.fg).truncate().child(r.label))
      .child(div().text_size(11.5).text_color(p.muted).truncate().child(r.note ? `${r.agent} · ${r.note}` : r.since ? `${r.agent} · since ${r.since}` : `${r.agent} · ${r.mode}`)))
    .children(right);
  const chip = (text) => div().px(6).py(2).rounded(4).bg(p.raised).text_size(11).text_color(p.fg).flex_none().child(text);
  const button = (id, text, onClick) => div().id(id).h(26).px(10).flex().items_center().rounded(6).flex_none().cursor_pointer()
    .bg(p.raised).border_1().border_color(p.border).text_size(12).font_medium().text_color(p.fg).hover((st) => st.bg(p.surface))
    .on_click((_e, cx) => { onClick(); cx.notify(); }).child(text);
  const sw = div().id("tabs-allow").w(28).h(16).flex_none().rounded(8).cursor_pointer().relative().bg(rows.allow ? "#3fb978" : p.raised)
    .on_click((_e, cx) => { ask({ op: "allow", quest, allow: !rows.allow }); cx.notify(); })
    .child(div().absolute().top(2).size(12).rounded(6).bg("#ffffff").when(rows.allow, (el) => el.right(2)).when(!rows.allow, (el) => el.left(2)));
  return v_flex().id("tabs-scroll").w_full().overflow_y_scroll()
    .child(h_flex().px(14).pt(14).pb(10).gap(12).items_center()
      .child(v_flex().flex_1().gap(2)
        .child(div().text_size(13).font_semibold().text_color(p.fg).child("Agents may drive your tabs"))
        .child(div().text_size(11.5).text_color(p.muted).child("This quest only. Off: agents work in their own tabs.")))
      .child(sw))
    .child(sec("In use now"))
    .children(rows.inUse.length
      ? rows.inUse.map((r, i) => row(r, i, [chip(r.mode),
        ...(r.canTakeBack ? [button(`takeback-${i}`, "Take back", () => ask({ op: "takeback", id: r.id }))] : []),
        ...(r.canOpen ? [button(`open-${i}`, "Open", () => ask({ op: "select", id: r.id }))] : [])]))
      : [div().px(14).py(10).text_size(12).text_color(p.muted).child("No agent is using a panel tab.")])
    .when(rows.earlier.length > 0, (el) => el.child(sec("Earlier")).children(rows.earlier.map((r, i) => row(r, i, []))));
}
