// Browse view: search input, scope chips (My PRs / Involved / Repo), state chips, and Link/Linked toggle.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { btn, colors, filterChip, icon, prStateVisual, timeAgo } from "./ui.js";
import { prFullRef, prShortRef } from "./handoff.js";
import { renderGhError } from "./session.js";

const SCOPES = [
  ["my", "My PRs"],
  ["involved", "Involved"],
  ["repo", "Repo"],
];

const STATES = [
  ["open", "Open"],
  ["draft", "Draft"],
  ["merged", "Merged"],
  ["all", "All"],
];

export function renderBrowseView(panel) {
  const c = colors();
  const s = panel.state;
  const linkedSet = new Set((s.prs ?? []).map(prFullRef));

  const controls = v_flex()
    .flex_none()
    .px(12)
    .py(8)
    .gap(7)
    .border_b_1()
    .border_color(c.border)
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .h(28)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(
              Input.new(panel.browseInput)
                .h_full()
                .px(9)
                .rounded(6)
                .border_1()
                .border_color(c.ctrlBorder)
                .bg(c.win)
                .text_size(12)
                .text_color(c.fg),
            ),
        ),
    )
    .child(
      h_flex()
        .gap(5)
        .flex_wrap()
        .items_center()
        .children(
          SCOPES.map(([key, label]) =>
            filterChip(`scope-${key}`, label, s.browseScope === key, (_e, cx) => panel.setBrowseScope(key, cx), { c }),
          ),
        )
        .when(Boolean(s.browseRepo), (el) =>
          el.child(
            div()
              .ml_auto()
              .truncate()
              .font_family(c.monoFont)
              .text_size(10.5)
              .text_color(c.dim)
              .child(s.browseRepo),
          ),
        ),
    )
    .child(
      h_flex()
        .gap(5)
        .flex_wrap()
        .items_center()
        .children(
          STATES.map(([key, label]) =>
            filterChip(`state-${key}`, label, s.browseState === key, (_e, cx) => panel.setBrowseState(key, cx), { c }),
          ),
        ),
    );

  if (s.browseError && (s.browseError.code === "GH_MISSING" || s.browseError.code === "GH_UNAUTH")) {
    return v_flex()
      .flex_1()
      .min_h(0)
      .child(controls)
      .child(renderGhError(s.browseError, (_e, cx) => panel.loadBrowse(cx), c));
  }

  const rows = s.browsePrs ?? [];
  let list;
  if (s.browseLoading && rows.length === 0) {
    list = v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .p(24)
      .child(div().text_size(12).text_color(c.muted).child("Searching pull requests…"));
  } else if (s.browseError) {
    list = v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .p(24)
      .gap(10)
      .child(div().text_size(12).text_color(c.err).text_center().child(s.browseError.message || "Failed to load pull requests"))
      .child(btn("browse-retry", "Try again", (_e, cx) => panel.loadBrowse(cx), { c, variant: "secondary", size: "sm" }));
  } else if (rows.length === 0) {
    list = v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .p(24)
      .child(div().text_size(12).text_color(c.muted).child("No pull requests match this filter."));
  } else {
    list = v_flex()
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .children(
        rows.map((pr) => {
          const ref = prFullRef(pr);
          const vis = prStateVisual(pr, c);
          const linked = linkedSet.has(ref);
          const meta = [
            prShortRef(pr),
            pr.author ? `@${pr.author}` : null,
            timeAgo(pr.updatedAt),
          ]
            .filter(Boolean)
            .join(" · ");

          return h_flex()
            .id(`browse-row-${ref}`)
            .px(12)
            .py(10)
            .gap(8)
            .items_center()
            .border_b_1()
            .border_color(c.border)
            .cursor_pointer()
            .hover((s) => s.bg(c.raised))
            .on_click((_e, cx) => panel.openDetail(pr, cx))
            .child(icon(vis.iconName, 13, vis.color))
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(2)
                .child(div().truncate().text_size(12.5).font_medium().text_color(c.fg).child(pr.title || ref))
                .child(div().truncate().font_family(c.monoFont).text_size(11).text_color(c.muted).child(meta)),
            )
            .child(
              btn(
                `browse-toggle-${ref}`,
                linked ? "Linked" : "Link",
                (_e, cx) => (linked ? panel.unlinkPr(ref, cx) : panel.linkPr(ref, cx)),
                {
                  c,
                  variant: linked ? "accent" : "secondary",
                  size: "sm",
                  icon: linked ? "check" : "plus",
                  iconSize: 11,
                },
              ),
            );
        }),
      );
  }

  return v_flex().flex_1().min_h(0).child(controls).child(list);
}
