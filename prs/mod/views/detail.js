// PR Detail view: header + inline Actions/Merge confirm card + stats strip +
// underlined sub-tabs (Overview, Comments, Checks, Files).
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, Textarea, TextView } from "gpui-base";
import {
  badge,
  btn,
  checksColor,
  colors,
  countPill,
  filterChip,
  formatDuration,
  icon,
  iconBtn,
  issueStateVisual,
  mergeBadgeColor,
  prStateVisual,
  subTab,
  timeAgo,
} from "./ui.js";
import { prFullRef, shortRepo } from "./handoff.js";

function safeWebUrl(url) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function sectionHeader(id, title, open, count, onToggle, c, rightEl = null) {
  return h_flex()
    .id(id)
    .px(12)
    .py(9)
    .gap(6)
    .flex_none()
    .items_center()
    .border_b_1()
    .border_color(c.border)
    .cursor_pointer()
    .hover((s) => s.bg(c.raised))
    .on_click(onToggle)
    .child(icon(open ? "chevron-down" : "chevron-right", 12, c.muted))
    .child(div().text_size(11.5).font_semibold().text_color(c.fg).child(title))
    .when(count !== null && count !== undefined, (el) => el.child(countPill(count, c)))
    .when(Boolean(rightEl), (el) => el.child(div().ml_auto().child(rightEl)));
}

function renderActionsCard(pr, panel, c) {
  const s = panel.state;
  const isOpen = String(pr.state ?? "OPEN").toUpperCase() === "OPEN";
  const blockers = Array.isArray(pr.blockers) ? pr.blockers : [];
  const hasBlockers = blockers.length > 0 || pr.isDraft;
  const methods = (Array.isArray(pr.allowedMergeMethods) && pr.allowedMergeMethods.length > 0
    ? pr.allowedMergeMethods
    : ["squash", "merge", "rebase"]).map((m) => String(m).toLowerCase());
  const method = methods.includes(s.mergeMethod) ? s.mergeMethod : methods[0];
  const methodTitle = method === "squash" ? "Squash and merge" : method === "rebase" ? "Rebase and merge" : "Merge";
  const shortSha = pr.headOid ? String(pr.headOid).slice(0, 7) : "unknown";
  const busy = Boolean(s.actionBusy);

  return v_flex()
    .mt(4)
    .p(8)
    .gap(8)
    .rounded(14)
    .border_1()
    .border_color(hasBlockers ? c.warn : c.ctrlBorder)
    .bg(c.win)
    .child(
      h_flex()
        .px(2)
        .justify_between()
        .items_center()
        .gap(6)
        .child(div().text_size(12.5).font_semibold().text_color(c.fg).child(isOpen ? `${methodTitle} #${pr.number}?` : `PR #${pr.number} actions`))
        .when(Boolean(pr.headOid), (el) =>
          el.child(div().font_family(c.monoFont).text_size(11).text_color(c.dim).child(`sha ${shortSha}`)),
        ),
    )
    .when(isOpen && methods.length > 1, (el) =>
      el.child(
        h_flex()
          .gap(5)
          .flex_wrap()
          .children(
            methods.map((m) =>
              filterChip(
                `merge-method-${m}`,
                m === "squash" ? "Squash" : m === "rebase" ? "Rebase" : "Merge",
                method === m,
                (_e, cx) => panel.setMergeMethod(m, cx),
                { c },
              ),
            ),
          ),
      ),
    )
    .when(isOpen && blockers.length > 0, (el) =>
      el.child(
        v_flex()
          .px(9)
          .py(8)
          .gap(4)
          .rounded(5)
          .bg(c.tintWarn)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .text_size(11.5)
              .font_semibold()
              .text_color(c.warn)
              .child(icon("alert-triangle", 13, c.warn))
              .child("Still in the way"),
          )
          .children(blockers.map((b) => div().text_size(11.5).text_color(c.fg).child(`· ${b}`))),
      ),
    )
    .when(isOpen && method !== "rebase", (el) =>
      el.child(
        v_flex()
          .gap(4)
          .child(div().text_size(11).text_color(c.muted).child("Commit message"))
          .child(
            div()
              .h(28)
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(
                Input.new(panel.mergeSubjectInput)
                  .h_full()
                  .px(9)
                  .rounded(5)
                  .border_1()
                  .border_color(c.ctrlBorder)
                  .bg(c.bg)
                  .text_size(11.5)
                  .text_color(c.fg),
              ),
          )
          .child(
            div()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(
                Textarea.new(panel.mergeBodyInput)
                  .h(52)
                  .px(9)
                  .py(6)
                  .rounded(5)
                  .border_1()
                  .border_color(c.ctrlBorder)
                  .bg(c.bg)
                  .text_size(11.5)
                  .text_color(c.fg),
              ),
          ),
      ),
    )
    .when(isOpen, (el) =>
      el.child(
        div()
          .text_size(11)
          .text_color(c.dim)
          .child(`Passes --match-head-commit ${shortSha} so newer pushes are refused.`),
      ),
    )
    .when(isOpen, (el) =>
      el.child(
        h_flex()
          .gap(6)
          .justify_end()
          .flex_wrap()
          .child(btn("act-cancel", "Cancel", (_e, cx) => panel.toggleActions(cx, false), { c, variant: "secondary", size: "sm" }))
          .when(hasBlockers, (row) =>
            row
              .child(
                btn(
                  "act-merge-anyway",
                  "Merge anyway",
                  (_e, cx) => panel.mergeCurrentPr(method, cx),
                  { c, variant: "danger-outline", size: "sm", disabled: busy || !pr.headOid },
                ),
              )
              .child(
                pr.autoMergeEnabled
                  ? btn(
                      "act-cancel-auto",
                      "Cancel auto-merge",
                      (_e, cx) => panel.cancelAutoMerge(cx),
                      { c, variant: "secondary", size: "sm", disabled: busy },
                    )
                  : btn(
                      "act-merge-ready",
                      "Merge when ready",
                      (_e, cx) => panel.enableAutoMerge(method, cx),
                      { c, variant: "primary", size: "sm", disabled: busy || !pr.headOid || pr.viewerCanEnableAutoMerge === false },
                    ),
              ),
          )
          .when(!hasBlockers, (row) =>
            row.child(
              btn(
                "act-merge-now",
                methodTitle,
                (_e, cx) => panel.mergeCurrentPr(method, cx),
                { c, variant: "primary", size: "sm", disabled: busy || !pr.headOid },
              ),
            ),
          ),
      ),
    )
    .child(
      v_flex()
        .pt(6)
        .gap(6)
        .border_t_1()
        .border_color(c.border)
        .when(isOpen, (el) =>
          el.child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .h(26)
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .child(
                    Input.new(panel.reviewerInput)
                      .h_full()
                      .px(8)
                      .rounded(5)
                      .border_1()
                      .border_color(c.ctrlBorder)
                      .bg(c.bg)
                      .text_size(11.5)
                      .text_color(c.fg),
                  ),
              )
              .child(
                btn("act-req-review", "Request review", (_e, cx) => panel.requestReviewer(cx), {
                  c,
                  variant: "secondary",
                  size: "sm",
                  disabled: busy,
                }),
              ),
          ),
        )
        .child(
          h_flex()
            .gap(6)
            .justify_between()
            .items_center()
            .child(
              isOpen
                ? btn("act-close-pr", "Close PR", (_e, cx) => panel.closeOrReopenPr("close", cx), {
                    c,
                    variant: "ghost",
                    size: "sm",
                    disabled: busy,
                  })
                : String(pr.state).toUpperCase() === "CLOSED"
                  ? btn("act-reopen-pr", "Reopen PR", (_e, cx) => panel.closeOrReopenPr("reopen", cx), {
                      c,
                      variant: "secondary",
                      size: "sm",
                      disabled: busy,
                    })
                  : div().text_size(11).text_color(c.dim).child("PR is merged"),
            )
            .when(!isOpen, (row) =>
              row.child(btn("act-close-panel", "Cancel", (_e, cx) => panel.toggleActions(cx, false), { c, variant: "secondary", size: "sm" })),
            ),
        ),
    );
}

function renderOverviewTab(pr, panel, c) {
  const s = panel.state;
  const issues = Array.isArray(pr.linkedIssues) ? pr.linkedIssues : [];
  const reviewers = Array.isArray(pr.reviewers) ? pr.reviewers : [];
  const hasBody = Boolean(pr.body && String(pr.body).trim());
  const prUrl = safeWebUrl(pr.url);
  const refKey = prFullRef(pr).replace(/[^a-zA-Z0-9_-]/g, "_");

  const reviewerIcon = (state) => {
    const st = String(state ?? "").toUpperCase();
    if (st === "APPROVED") return { name: "check", color: c.done, label: "Approved" };
    if (st === "CHANGES_REQUESTED") return { name: "alert-triangle", color: c.err, label: "Changes requested" };
    if (st === "COMMENTED") return { name: "clock", color: c.muted, label: "Commented" };
    return { name: "clock", color: c.warn, label: "Pending" };
  };

  return v_flex()
    .flex_1()
    .min_h(0)
    .overflow_y_scrollbar()
    .when(issues.length > 0, (el) =>
      el
        .child(
          sectionHeader("sec-issues", "Linked issues", s.issuesOpen, issues.length, (_e, cx) => panel.toggleSection("issuesOpen", cx), c),
        )
        .when(s.issuesOpen, (box) =>
          box.child(
            v_flex()
              .px(12)
              .py(8)
              .gap(7)
              .bg(c.win)
              .border_b_1()
              .border_color(c.border)
              .children(
                issues.map((iss, idx) => {
                  const vis = issueStateVisual(iss, c);
                  const isClosed = String(iss.state).toUpperCase() === "CLOSED";
                  const rel = iss.relation || "Refs";
                  const issRepo = iss.repo || pr.repo;
                  const issUrl = safeWebUrl(iss.url);
                  return v_flex()
                    .id(`ov-iss-${idx}-${iss.number}`)
                    .px(9)
                    .py(8)
                    .gap(5)
                    .rounded(7)
                    .bg(c.bg)
                    .border_1()
                    .border_color(c.border)
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(icon(vis.iconName, 13, vis.color))
                        .child(
                          badge(
                            rel,
                            rel.toLowerCase() === "closes" ? c.tintDone : c.raised,
                            rel.toLowerCase() === "closes" ? c.done : c.muted,
                          ),
                        )
                        .child(
                          div()
                            .flex_1()
                            .min_w(0)
                            .truncate()
                            .font_family(c.monoFont)
                            .text_size(11)
                            .text_color(c.muted)
                            .child(`${shortRepo(issRepo)}#${iss.number}`),
                        )
                        .when(Boolean(issUrl), (row) =>
                          row.child(
                            iconBtn(`ov-iss-open-${idx}`, "external-link", "Open issue on GitHub", (_e, cx) => cx.open_url(issUrl), {
                              c,
                              size: 24,
                              iconSize: 11,
                            }),
                          ),
                        )
                        .child(
                          btn(`ov-iss-send-${idx}`, "Send to chat", (_e, cx) => panel.sendIssueToChat(pr, iss, cx), {
                            c,
                            variant: "accent",
                            size: "sm",
                          }),
                        ),
                    )
                    .child(
                      div()
                        .text_size(12)
                        .font_medium()
                        .text_color(isClosed ? c.muted : c.fg)
                        .child(iss.title || `Issue #${iss.number}`),
                    )
                    .child(
                      div()
                        .text_size(11)
                        .text_color(isClosed ? c.purple : c.dim)
                        .child(isClosed ? "Closed" : "Open"),
                    );
                }),
              ),
          ),
        ),
    )
    .when(reviewers.length > 0, (el) =>
      el
        .child(
          sectionHeader("sec-reviewers", "Reviewers", s.reviewersOpen, reviewers.length, (_e, cx) => panel.toggleSection("reviewersOpen", cx), c),
        )
        .when(s.reviewersOpen, (box) =>
          box.child(
            v_flex()
              .px(12)
              .py(8)
              .gap(6)
              .border_b_1()
              .border_color(c.border)
              .children(
                reviewers.map((r) => {
                  const rv = reviewerIcon(r.state);
                  return h_flex()
                    .gap(7)
                    .items_center()
                    .text_size(12)
                    .child(icon(rv.name, 13, rv.color))
                    .child(div().font_medium().text_color(c.fg).child(`@${r.login}`))
                    .child(div().ml_auto().text_size(11.5).text_color(rv.color === c.warn ? c.muted : rv.color).child(rv.label));
                }),
              ),
          ),
        ),
    )
    .child(
      sectionHeader(
        "sec-desc",
        "Description",
        s.descOpen,
        null,
        (_e, cx) => panel.toggleSection("descOpen", cx),
        c,
        prUrl
          ? btn("ov-open-gh", "Open on GitHub", (_e, cx) => cx.open_url(prUrl), {
              c,
              variant: "secondary",
              size: "sm",
              rightIcon: "external-link",
            })
          : null,
      ),
    )
    .when(s.descOpen, (box) =>
      hasBody
        ? box.child(
            v_flex()
              .px(12)
              .py(10)
              .gap(10)
              .child(
                TextView.markdown(`pr-desc-${refKey}`, String(pr.body))
                  .raw_html(false)
                  .selectable(true)
                  .text_size(12)
                  .text_color(c.fg),
              )
              .child(
                h_flex()
                  .pt(8)
                  .gap(8)
                  .items_center()
                  .border_t_1()
                  .border_color(c.border)
                  .child(btn("ov-send-desc", "Send description", (_e, cx) => panel.sendDescriptionToChat(pr, cx), { c, variant: "accent", size: "sm" }))
                  .when(issues.length === 0, (row) =>
                    row.child(div().ml_auto().text_size(11).text_color(c.dim).child("No issue linked")),
                  ),
              ),
          )
        : box.child(
            v_flex()
              .px(16)
              .py(22)
              .gap(10)
              .items_center()
              .justify_center()
              .child(div().text_size(12.5).text_color(c.muted).child("No description provided."))
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .when(Boolean(prUrl), (row) =>
                    row.child(btn("empty-desc-gh", "Open on GitHub", (_e, cx) => cx.open_url(prUrl), { c, variant: "secondary", size: "sm" })),
                  )
                  .child(btn("empty-desc-send", "Send PR summary", (_e, cx) => panel.sendDescriptionToChat(pr, cx), { c, variant: "accent", size: "sm" })),
              ),
          ),
    );
}

function renderDiffHunk(diffHunk, c) {
  if (!diffHunk) return null;
  const lines = String(diffHunk).split(/\r?\n/).slice(-8);
  return v_flex()
    .px(8)
    .py(6)
    .rounded(5)
    .bg(c.bg)
    .border_1()
    .border_color(c.border)
    .overflow_hidden()
    .font_family(c.monoFont)
    .text_size(11)
    .children(
      lines.map((line) => {
        const isAdd = line.startsWith("+") && !line.startsWith("+++");
        const isDel = line.startsWith("-") && !line.startsWith("---");
        return div()
          .truncate()
          .when(isAdd, (el) => el.bg(c.tintDone).text_color(c.done))
          .when(isDel, (el) => el.bg(c.tintErr).text_color(c.err))
          .when(!isAdd && !isDel, (el) => el.text_color(c.dim))
          .child(line || " ");
      }),
    );
}

function renderCommentsTab(pr, panel, c) {
  const s = panel.state;
  const threads = Array.isArray(pr.threads) ? pr.threads : [];
  const issueComments = Array.isArray(pr.issueComments) ? pr.issueComments : [];

  const authorSet = new Set();
  for (const th of threads) {
    for (const cm of th.comments ?? []) {
      if (cm.author) authorSet.add(cm.author);
    }
  }
  for (const ic of issueComments) {
    if (ic.author) authorSet.add(ic.author);
  }
  const authors = ["All", ...Array.from(authorSet).sort()];
  const activeAuthor = authors.includes(s.commentAuthor) ? s.commentAuthor : "All";

  const matchesAuthor = (th) =>
    activeAuthor === "All" || (th.comments ?? []).some((cm) => cm.author === activeAuthor);

  const authorThreads = threads.filter(matchesAuthor);
  const unresolvedThreads = authorThreads.filter((th) => !th.isResolved);
  const resolvedThreads = authorThreads.filter((th) => th.isResolved);
  const visibleThreads = s.unresolvedOnly ? unresolvedThreads : authorThreads;
  const visibleIssueComments = issueComments.filter(
    (ic) => activeAuthor === "All" || ic.author === activeAuthor,
  );

  const filterBar = h_flex()
    .flex_none()
    .px(12)
    .py(8)
    .gap(6)
    .flex_wrap()
    .items_center()
    .border_b_1()
    .border_color(c.border)
    .child(
      filterChip(
        "comm-author",
        `Author: ${activeAuthor === "All" ? "All" : `@${activeAuthor}`}`,
        activeAuthor !== "All",
        (_e, cx) => panel.cycleCommentAuthor(authors, cx),
        { c, rightIcon: "chevron-down" },
      ),
    )
    .child(
      filterChip(
        "comm-unresolved",
        "Unresolved",
        s.unresolvedOnly,
        (_e, cx) => panel.toggleUnresolvedOnly(cx),
        { c },
      ),
    )
    .when(unresolvedThreads.length > 0, (el) =>
      el.child(
        div()
          .ml_auto()
          .child(
            btn(
              "comm-send-all",
              `Send ${unresolvedThreads.length} to chat`,
              (_e, cx) => panel.sendCommentsToChat(pr, unresolvedThreads, cx),
              { c, variant: "primary", size: "sm" },
            ),
          ),
      ),
    );

  const threadCards = visibleThreads.map((th) => {
    const loc = th.path ? `${th.path}${th.line ? `:${th.line}` : ""}` : "Review thread";
    const replying = s.replyThreadId === th.id;
    const hunk = renderDiffHunk(th.diffHunk, c);

    return v_flex()
      .id(`thread-${th.id}`)
      .p(8)
      .gap(7)
      .rounded(14)
      .border_1()
      .border_color(c.border)
      .bg(c.win)
      .child(
        h_flex()
          .px(2)
          .gap(6)
          .items_center()
          .child(div().flex_1().min_w(0).truncate().font_family(c.monoFont).text_size(11).text_color(c.accent).child(loc))
          .child(
            th.isResolved
              ? badge("Resolved", c.tintDone, c.done)
              : badge("Unresolved", c.tintWarn, c.warn),
          ),
      )
      .when(Boolean(hunk), (el) => el.child(hunk))
      .children(
        (th.comments ?? []).map((cm) =>
          v_flex()
            .px(2)
            .gap(3)
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .text_size(11.5)
                .child(div().font_semibold().text_color(c.fg).child(`@${cm.author ?? "user"}`))
                .child(div().text_color(c.dim).child(timeAgo(cm.createdAt))),
            )
            .child(div().text_size(12).text_color(c.fg).child(String(cm.body ?? "").trim())),
        ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(
            btn(`th-reply-${th.id}`, "Reply", (_e, cx) => panel.openReply(th.id, cx), {
              c,
              variant: "secondary",
              size: "sm",
            }),
          )
          .child(
            btn(
              `th-resolve-${th.id}`,
              th.isResolved ? "Unresolve" : "Resolve",
              (_e, cx) => panel.toggleResolveThread(pr, th, cx),
              { c, variant: "secondary", size: "sm", disabled: Boolean(s.actionBusy) },
            ),
          )
          .child(
            div()
              .ml_auto()
              .child(
                btn(`th-send-${th.id}`, "Send to chat", (_e, cx) => panel.sendCommentsToChat(pr, [th], cx), {
                  c,
                  variant: "accent",
                  size: "sm",
                }),
              ),
          ),
      )
      .when(replying, (el) =>
        el.child(
          h_flex()
            .pt(4)
            .gap(6)
            .items_center()
            .child(
              div()
                .flex_1()
                .min_w(0)
                .h(26)
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .child(
                  Input.new(panel.replyInput)
                    .h_full()
                    .px(8)
                    .rounded(5)
                    .border_1()
                    .border_color(c.ctrlBorder)
                    .bg(c.bg)
                    .text_size(11.5)
                    .text_color(c.fg),
                ),
            )
            .child(btn(`th-reply-send-${th.id}`, "Send", (_e, cx) => panel.submitReply(pr, th.id, cx), { c, variant: "primary", size: "sm", disabled: Boolean(s.actionBusy) }))
            .child(btn(`th-reply-cancel-${th.id}`, "Cancel", (_e, cx) => panel.openReply(null, cx), { c, variant: "ghost", size: "sm" })),
        ),
      );
  });

  const generalCards = visibleIssueComments.map((ic) =>
    v_flex()
      .id(`icomment-${ic.id}`)
      .p(8)
      .gap(6)
      .rounded(12)
      .border_1()
      .border_color(c.border)
      .bg(c.win)
      .child(
        h_flex()
          .px(2)
          .gap(6)
          .items_center()
          .text_size(11.5)
          .child(div().font_semibold().text_color(c.fg).child(`@${ic.author ?? "user"}`))
          .child(div().text_color(c.dim).child(timeAgo(ic.createdAt)))
          .child(
            div()
              .ml_auto()
              .child(
                btn(
                  `ic-send-${ic.id}`,
                  "Send to chat",
                  (_e, cx) => panel.sendCommentsToChat(pr, [{ comments: [ic], isResolved: false }], cx),
                  { c, variant: "accent", size: "sm" },
                ),
              ),
          ),
      )
      .child(div().px(2).text_size(12).text_color(c.fg).child(String(ic.body ?? "").trim())),
  );

  const composer = h_flex()
    .flex_none()
    .px(12)
    .py(8)
    .gap(6)
    .items_center()
    .border_t_1()
    .border_color(c.border)
    .child(
      div()
        .flex_1()
        .min_w(0)
        .h(28)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(
          Input.new(panel.commentInput)
            .h_full()
            .px(9)
            .rounded(6)
            .border_1()
            .border_color(c.ctrlBorder)
            .bg(c.win)
            .text_size(12)
            .text_color(c.fg),
        ),
    )
    .child(
      btn("comm-post", "Post", (_e, cx) => panel.submitComment(pr, cx), {
        c,
        variant: "secondary",
        size: "input",
        disabled: Boolean(s.actionBusy),
      }),
    );

  const empty = threadCards.length === 0 && generalCards.length === 0;

  return v_flex()
    .flex_1()
    .min_h(0)
    .child(filterBar)
    .child(
      v_flex()
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .px(12)
        .py(10)
        .gap(10)
        .when(empty && !(s.unresolvedOnly && resolvedThreads.length > 0), (el) =>
          el.child(div().py(16).text_center().text_size(12).text_color(c.muted).child("No comments match this filter.")),
        )
        .children(threadCards)
        .children(generalCards)
        .when(s.unresolvedOnly && resolvedThreads.length > 0, (el) =>
          el.child(
            h_flex()
              .justify_center()
              .pt(2)
              .child(
                btn(
                  "comm-show-resolved",
                  `Show ${resolvedThreads.length} resolved ${resolvedThreads.length === 1 ? "thread" : "threads"}`,
                  (_e, cx) => panel.toggleUnresolvedOnly(cx),
                  { c, variant: "secondary", size: "sm" },
                ),
              ),
          ),
        ),
    )
    .child(composer);
}

function isFailedCheck(chk) {
  const conc = String(chk?.conclusion ?? "").toUpperCase();
  return ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(conc);
}

function isPassedCheck(chk) {
  const conc = String(chk?.conclusion ?? "").toUpperCase();
  return ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conc);
}

function renderChecksTab(pr, panel, c) {
  const checks = Array.isArray(pr.checkRuns) ? pr.checkRuns : [];
  const failed = checks.filter(isFailedCheck);
  const passed = checks.filter(isPassedCheck);
  const pending = checks.filter((chk) => !isFailedCheck(chk) && !isPassedCheck(chk));

  const summaryParts = [];
  if (failed.length > 0) summaryParts.push(`${failed.length} failed`);
  if (pending.length > 0) summaryParts.push(`${pending.length} pending`);
  summaryParts.push(`${passed.length} passed`);
  const summaryColor = failed.length > 0 ? c.err : pending.length > 0 ? c.warn : c.done;

  const headerBar = h_flex()
    .flex_none()
    .px(12)
    .py(8)
    .gap(8)
    .items_center()
    .justify_between()
    .border_b_1()
    .border_color(c.border)
    .child(div().text_size(12).font_semibold().text_color(summaryColor).child(summaryParts.join(" · ")))
    .when(failed.length > 0, (el) =>
      el.child(
        btn("chk-send-failed", "Send failed checks", (_e, cx) => panel.sendChecksToChat(pr, failed, cx), {
          c,
          variant: "primary",
          size: "sm",
        }),
      ),
    );

  const failedCards = failed.map((chk, idx) => {
    const label = chk.workflow ? `${chk.workflow} / ${chk.name}` : (chk.name || "Check");
    const metaParts = [];
    if (chk.jobId) metaParts.push(`Job #${chk.jobId}`);
    if (typeof chk.durationSec === "number") metaParts.push(formatDuration(chk.durationSec));
    const steps = Array.isArray(chk.steps) ? chk.steps : [];
    const detailsUrl = safeWebUrl(chk.detailsUrl);

    return v_flex()
      .id(`chk-fail-${idx}-${chk.name}`)
      .p(8)
      .gap(8)
      .rounded(14)
      .border_1()
      .border_color(c.err)
      .bg(c.tintErr)
      .child(
        h_flex()
          .px(2)
          .gap(7)
          .items_center()
          .child(icon("circle-x", 15, c.err))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().truncate().text_size(12.5).font_semibold().text_color(c.fg).child(label))
              .when(metaParts.length > 0, (el) =>
                el.child(div().truncate().font_family(c.monoFont).text_size(11).text_color(c.muted).child(metaParts.join(" · "))),
              ),
          )
          .when(Boolean(detailsUrl), (el) =>
            el.child(
              iconBtn(`chk-open-${idx}`, "external-link", "Open check on GitHub", (_e, cx) => cx.open_url(detailsUrl), {
                c,
                size: 24,
                iconSize: 11,
              }),
            ),
          )
          .child(
            btn(`chk-send-${idx}`, "Send check", (_e, cx) => panel.sendChecksToChat(pr, [chk], cx), {
              c,
              variant: "accent",
              size: "sm",
            }),
          ),
      )
      .when(steps.length > 0, (el) =>
        el.child(
          v_flex()
            .pt(7)
            .px(2)
            .gap(5)
            .border_t_1()
            .border_color(c.border)
            .text_size(11.5)
            .children(
              steps.map((st) => {
                const stFail = String(st.conclusion ?? "").toUpperCase() === "FAILURE";
                const stOk = String(st.conclusion ?? "").toUpperCase() === "SUCCESS";
                const stCol = stFail ? c.err : stOk ? c.done : c.muted;
                const stIcon = stFail ? "x" : stOk ? "check" : "clock";
                return h_flex()
                  .gap(7)
                  .items_center()
                  .text_color(stCol)
                  .when(stFail, (row) => row.font_semibold())
                  .child(icon(stIcon, 12, stCol))
                  .child(div().flex_1().min_w(0).truncate().child(st.name || "step"));
              }),
            ),
        ),
      )
      .when(Boolean(chk.jobId), (el) =>
        el.child(
          h_flex()
            .px(8)
            .py(6)
            .gap(6)
            .items_center()
            .rounded(5)
            .bg(c.bg)
            .border_1()
            .border_color(c.border)
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .font_family(c.monoFont)
                .text_size(11)
                .text_color(c.dim)
                .child(`gh run view --job ${chk.jobId} --log-failed`),
            )
            .child(
              iconBtn(
                `chk-copy-${idx}`,
                "copy",
                "Copy log command",
                (_e, cx) => cx.write_to_clipboard(`gh run view --job ${chk.jobId} --log-failed`),
                { c, size: 24, iconSize: 11 },
              ),
            ),
        ),
      );
  });

  const renderSimpleCheck = (chk, idx, isPending) => {
    const label = chk.workflow ? `${chk.workflow} / ${chk.name}` : (chk.name || "Check");
    const detailsUrl = safeWebUrl(chk.detailsUrl);
    return h_flex()
      .id(`chk-ok-${isPending ? "p" : "s"}-${idx}`)
      .px(10)
      .py(9)
      .gap(8)
      .items_center()
      .rounded(8)
      .border_1()
      .border_color(c.border)
      .when(Boolean(detailsUrl), (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(c.raised))
          .on_click((_e, cx) => cx.open_url(detailsUrl)),
      )
      .child(icon(isPending ? "clock" : "check", 14, isPending ? c.warn : c.done))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(c.fg).child(label))
      .when(typeof chk.durationSec === "number", (el) =>
        el.child(div().flex_none().font_family(c.monoFont).text_size(11).text_color(c.dim).child(formatDuration(chk.durationSec))),
      );
  };

  return v_flex()
    .flex_1()
    .min_h(0)
    .child(headerBar)
    .child(
      v_flex()
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .px(12)
        .py(10)
        .gap(8)
        .when(checks.length === 0, (el) =>
          el.child(div().py(16).text_center().text_size(12).text_color(c.muted).child("No checks reported yet.")),
        )
        .children(failedCards)
        .children(pending.map((chk, idx) => renderSimpleCheck(chk, idx, true)))
        .children(passed.map((chk, idx) => renderSimpleCheck(chk, idx, false))),
    );
}

function fileStatusBadge(status, c) {
  const st = String(status ?? "MODIFIED").toUpperCase();
  if (st.startsWith("ADD") || st === "A") return badge("A", c.tintDone, c.done);
  if (st.startsWith("DEL") || st.startsWith("REM") || st === "D") return badge("D", c.tintErr, c.err);
  if (st.startsWith("REN") || st === "R") return badge("R", c.tintPurple, c.purple);
  return badge("M", c.raised, c.accent);
}

function renderFilesTab(pr, c) {
  const files = Array.isArray(pr.files) ? pr.files : [];
  const totalAdd = files.reduce((s, f) => s + (f.additions ?? 0), 0);
  const totalDel = files.reduce((s, f) => s + (f.deletions ?? 0), 0);
  const prUrl = safeWebUrl(pr.url);
  const filesUrl = prUrl ? `${prUrl}/files` : null;

  return v_flex()
    .flex_1()
    .min_h(0)
    .child(
      h_flex()
        .flex_none()
        .px(12)
        .py(8)
        .gap(8)
        .items_center()
        .justify_between()
        .border_b_1()
        .border_color(c.border)
        .text_size(12)
        .child(div().text_color(c.muted).child(`${files.length} ${files.length === 1 ? "file" : "files"} changed`))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().font_family(c.monoFont).text_color(c.done).child(`+${totalAdd}`))
            .child(div().font_family(c.monoFont).text_color(c.err).child(`-${totalDel}`))
            .when(Boolean(filesUrl), (el) =>
              el.child(
                btn("files-open-gh", "Open on GitHub", (_e, cx) => cx.open_url(filesUrl), {
                  c,
                  variant: "secondary",
                  size: "sm",
                  rightIcon: "external-link",
                }),
              ),
            ),
        ),
    )
    .child(
      v_flex()
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .px(12)
        .py(6)
        .gap(2)
        .when(files.length === 0, (el) =>
          el.child(div().py(16).text_center().text_size(12).text_color(c.muted).child("No changed files.")),
        )
        .children(
          files.map((f, idx) =>
            h_flex()
              .id(`file-row-${idx}`)
              .px(4)
              .py(8)
              .gap(8)
              .items_center()
              .border_b_1()
              .border_color(c.border)
              .when(Boolean(filesUrl), (el) =>
                el
                  .cursor_pointer()
                  .hover((s) => s.bg(c.raised))
                  .on_click((_e, cx) => cx.open_url(filesUrl)),
              )
              .child(fileStatusBadge(f.status, c))
              .child(div().flex_1().min_w(0).truncate().font_family(c.monoFont).text_size(11.5).text_color(c.fg).child(f.path || ""))
              .child(
                div()
                  .w(38)
                  .flex_none()
                  .text_right()
                  .font_family(c.monoFont)
                  .text_size(11.5)
                  .text_color((f.additions ?? 0) > 0 ? c.done : c.dim)
                  .child(`+${f.additions ?? 0}`),
              )
              .child(
                div()
                  .w(32)
                  .flex_none()
                  .text_right()
                  .font_family(c.monoFont)
                  .text_size(11.5)
                  .text_color((f.deletions ?? 0) > 0 ? c.err : c.dim)
                  .child(`-${f.deletions ?? 0}`),
              ),
          ),
        ),
    )
    .when(Boolean(filesUrl), (el) =>
      el.child(
        h_flex()
          .flex_none()
          .h(28)
          .px(12)
          .items_center()
          .border_t_1()
          .border_color(c.border)
          .text_size(11)
          .text_color(c.dim)
          .child("Click a file to open its PR diff on GitHub"),
      ),
    );
}

export function renderDetailView(panel) {
  const c = colors();
  const s = panel.state;
  const pr = s.detail ?? s.selectedSummary;
  if (!pr) return div().flex_1();

  const prUrl = safeWebUrl(pr.url);
  const vis = prStateVisual(pr, c);
  const chk = pr.checks ?? { passed: 0, total: 0, failed: 0, pending: 0 };
  const rev = pr.reviews ?? { approved: 0, requested: 0 };
  const revTotal = Math.max((rev.approved ?? 0) + (rev.requested ?? 0), 1);
  const threadsCount = pr.unresolvedThreads ?? (pr.threads ? pr.threads.filter((t) => !t.isResolved).length : 0);
  const totalCommentCount =
    (Array.isArray(pr.threads) ? pr.threads.length : 0) +
    (Array.isArray(pr.issueComments) ? pr.issueComments.length : 0);
  const filesCount = Array.isArray(pr.files) ? pr.files.length : 0;
  const failedChecksCount = Array.isArray(pr.checkRuns)
    ? pr.checkRuns.filter(isFailedCheck).length
    : (chk.failed ?? 0);
  const mergeLabel = pr.mergeBadge || "Open";

  const header = v_flex()
    .flex_none()
    .px(12)
    .pt(10)
    .pb(8)
    .gap(7)
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          iconBtn("detail-back", "chevron-left", "Back to Session PRs", (_e, cx) => panel.closeDetail(cx), {
            c,
            size: 24,
            iconSize: 14,
          }),
        )
        .child(icon(vis.iconName, 14, vis.color))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(c.fg).child(pr.title || prFullRef(pr)))
        .child(div().flex_none().font_family(c.monoFont).text_size(12).text_color(c.muted).child(`#${pr.number}`))
        .when(Boolean(prUrl), (el) =>
          el.child(
            iconBtn("detail-open-gh", "external-link", "Open on GitHub", (_e, cx) => cx.open_url(prUrl), {
              c,
              size: 24,
              iconSize: 12,
            }),
          ),
        ),
    )
    .child(
      h_flex()
        .pl(30)
        .gap(8)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .font_family(c.monoFont)
            .text_size(11)
            .text_color(c.muted)
            .child(`@${pr.author ?? "?"} · ${pr.headRef ?? ""} → ${pr.baseRef ?? ""}`),
        )
        .child(
          btn("detail-actions-btn", "Actions", (_e, cx) => panel.toggleActions(cx), {
            c,
            variant: "secondary",
            size: "sm",
            rightIcon: "chevron-down",
          }),
        ),
    )
    .when(Boolean(s.actionsOpen), (el) => el.child(renderActionsCard(pr, panel, c)))
    .child(
      h_flex()
        .px(10)
        .py(6)
        .gap(8)
        .flex_wrap()
        .items_center()
        .rounded(6)
        .bg(c.raised)
        .text_size(11.5)
        .child(
          h_flex()
            .gap(4)
            .child(div().text_color(c.muted).child("Checks"))
            .child(div().font_semibold().text_color(checksColor(chk, c)).child(`${chk.passed}/${chk.total}`)),
        )
        .child(div().text_color(c.dim).child("·"))
        .child(
          h_flex()
            .gap(4)
            .child(div().text_color(c.muted).child("Reviews"))
            .child(div().font_semibold().text_color(c.fg).child(`${rev.approved}/${revTotal}`)),
        )
        .child(div().text_color(c.dim).child("·"))
        .child(
          h_flex()
            .gap(4)
            .child(div().text_color(c.muted).child("Threads"))
            .child(div().font_semibold().text_color(threadsCount > 0 ? c.warn : c.fg).child(String(threadsCount))),
        )
        .child(div().ml_auto().font_semibold().text_color(mergeBadgeColor(mergeLabel, c)).child(mergeLabel)),
    );

  const tabs = h_flex()
    .flex_none()
    .px(12)
    .gap(4)
    .border_b_1()
    .border_color(c.border)
    .child(subTab("dtab-overview", "Overview", s.detailTab === "overview", (_e, cx) => panel.setDetailTab("overview", cx), null, c))
    .child(subTab("dtab-comments", "Comments", s.detailTab === "comments", (_e, cx) => panel.setDetailTab("comments", cx), totalCommentCount || threadsCount, c))
    .child(subTab("dtab-checks", "Checks", s.detailTab === "checks", (_e, cx) => panel.setDetailTab("checks", cx), failedChecksCount, c))
    .child(subTab("dtab-files", "Files", s.detailTab === "files", (_e, cx) => panel.setDetailTab("files", cx), filesCount, c));

  let body;
  if (s.detailLoading && !s.detail) {
    body = v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .p(24)
      .child(div().text_size(12).text_color(c.muted).child("Loading PR details…"));
  } else if (s.detailError && !s.detail) {
    body = v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .p(24)
      .gap(10)
      .child(div().text_size(12).text_color(c.err).text_center().child(s.detailError.message || "Failed to load PR details"))
      .child(btn("detail-retry", "Try again", (_e, cx) => panel.loadDetail(prFullRef(pr), cx), { c, variant: "secondary", size: "sm" }));
  } else if (s.detailTab === "comments") {
    body = renderCommentsTab(pr, panel, c);
  } else if (s.detailTab === "checks") {
    body = renderChecksTab(pr, panel, c);
  } else if (s.detailTab === "files") {
    body = renderFilesTab(pr, c);
  } else {
    body = renderOverviewTab(pr, panel, c);
  }

  return v_flex().flex_1().min_h(0).child(header).child(tabs).child(body);
}
