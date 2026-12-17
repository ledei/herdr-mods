// Session [n] view: quick-link bar, multi-PR blockers banner, cross-repo PR cards,
// detected-on-branch suggestions, empty state, gh error recovery, and stale-offline fallback.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import {
  btn,
  checksColor,
  colors,
  icon,
  iconBtn,
  issueStateVisual,
  mergeBadgeColor,
  prStateVisual,
  timeAgo,
} from "./ui.js";
import { prFullRef, prShortRef, shortRepo } from "./handoff.js";

function issuePillLabel(issue, prRepo) {
  const verb = issue?.relation || "Refs";
  const sameRepo = !issue?.repo || issue.repo === prRepo;
  return sameRepo ? `${verb} #${issue.number}` : `${verb} ${shortRepo(issue.repo)}#${issue.number}`;
}

function renderIssuePill(issue, prRepo, c) {
  const vis = issueStateVisual(issue, c);
  return h_flex()
    .px(6)
    .py(1)
    .gap(4)
    .flex_none()
    .items_center()
    .rounded(5)
    .bg(c.raised)
    .border_1()
    .border_color(c.border)
    .font_family(c.monoFont)
    .text_size(10.5)
    .text_color(c.fg)
    .child(icon(vis.iconName, 10, vis.color))
    .child(issuePillLabel(issue, prRepo));
}

export function renderGhError(err, onRetry, c) {
  const missing = err?.code === "GH_MISSING";
  const cmd = missing ? "brew install gh" : "gh auth login";
  const heading = missing ? "GitHub CLI is not installed" : "GitHub CLI is not logged in";
  const body = missing
    ? "herdr-prs needs the GitHub CLI (gh) to read and act on pull requests across repositories. Install it once in a terminal:"
    : "herdr-prs uses your local gh login to read and act on PRs across repos. Authenticate once in a terminal:";

  return v_flex()
    .flex_1()
    .min_h(0)
    .px(16)
    .py(20)
    .gap(11)
    .justify_center()
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(icon("circle-x", 16, c.err))
        .child(div().text_size(13.5).font_semibold().text_color(c.fg).child(heading)),
    )
    .child(div().text_size(12).text_color(c.muted).child(body))
    .child(
      h_flex()
        .px(10)
        .py(7)
        .gap(8)
        .items_center()
        .rounded(7)
        .bg(c.win)
        .border_1()
        .border_color(c.ctrlBorder)
        .child(div().flex_1().min_w(0).font_family(c.monoFont).text_size(12).text_color(c.fg).child(cmd))
        .child(
          btn(
            "gh-err-copy",
            "Copy",
            (_e, cx) => cx.write_to_clipboard(cmd),
            { c, variant: "secondary", size: "sm", icon: "copy", iconSize: 11 },
          ),
        ),
    )
    .child(
      h_flex()
        .gap(10)
        .items_center()
        .flex_wrap()
        .child(btn("gh-err-retry", "Try again", onRetry, { c, variant: "primary", size: "md" }))
        .when(!missing, (el) =>
          el.child(
            div()
              .text_size(11)
              .text_color(c.dim)
              .child("Missing gh? Run brew install gh"),
          ),
        ),
    );
}

function renderPrCard(pr, panel, c, staleAt) {
  const ref = prFullRef(pr);
  const vis = prStateVisual(pr, c);
  const chk = pr.checks ?? { passed: 0, total: 0, failed: 0, pending: 0 };
  const rev = pr.reviews ?? { approved: 0, requested: 0 };
  const revTotal = Math.max((rev.approved ?? 0) + (rev.requested ?? 0), 1);
  const threads = pr.unresolvedThreads ?? 0;
  const issues = Array.isArray(pr.linkedIssues) ? pr.linkedIssues : [];
  const multiIssues = issues.length > 1;
  const stale = Boolean(staleAt);
  const mergeLabel = stale && String(pr.state).toUpperCase() === "OPEN" ? "Stale" : (pr.mergeBadge || "Open");
  const mergeCol = mergeBadgeColor(mergeLabel, c);

  const branchRow = h_flex()
    .pl(20)
    .gap(6)
    .items_center()
    .when(issues.length === 1, (el) => el.child(renderIssuePill(issues[0], pr.repo, c)))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .font_family(c.monoFont)
        .text_size(11)
        .text_color(c.dim)
        .child(`${pr.headRef ?? ""} → ${pr.baseRef ?? ""}`),
    )
    .child(
      div()
        .flex_none()
        .text_size(11)
        .text_color(c.dim)
        .child(timeAgo(pr.updatedAt)),
    );

  return v_flex()
    .id(`pr-card-${ref}`)
    .px(12)
    .py(10)
    .gap(5)
    .border_b_1()
    .border_color(c.border)
    .cursor_pointer()
    .hover((s) => s.bg(c.raised))
    .on_click((_e, cx) => panel.openDetail(pr, cx))
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(icon(vis.iconName, 14, vis.color))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(c.fg).child(pr.title || ref))
        .child(div().flex_none().font_family(c.monoFont).text_size(11).text_color(c.muted).child(prShortRef(pr)))
        .child(
          iconBtn(`unlink-${ref}`, "x", "Unlink from session", (_e, cx) => panel.unlinkPr(ref, cx), {
            c,
            size: 24,
            iconSize: 11,
          }),
        ),
    )
    .child(
      h_flex()
        .pl(20)
        .gap(6)
        .items_center()
        .text_size(11.5)
        .when(stale, (el) =>
          el
            .child(div().text_color(c.muted).child(`Cached ${timeAgo(staleAt)} ago`))
            .child(div().text_color(c.dim).child("·"))
            .child(div().text_color(checksColor(chk, c)).child(`Checks ${chk.passed}/${chk.total}`)),
        )
        .when(!stale, (el) =>
          el
            .child(div().text_color(checksColor(chk, c)).child(`Checks ${chk.passed}/${chk.total}`))
            .child(div().text_color(c.dim).child("·"))
            .child(div().text_color(rev.approved > 0 && rev.approved >= revTotal ? c.done : c.muted).child(`Rev ${rev.approved}/${revTotal}`))
            .child(div().text_color(c.dim).child("·"))
            .child(div().text_color(threads > 0 ? c.warn : c.dim).child(`${threads} ${threads === 1 ? "thread" : "threads"}`)),
        )
        .child(div().ml_auto().flex_none().font_semibold().text_color(mergeCol).child(mergeLabel)),
    )
    .when(multiIssues, (el) =>
      el.child(
        h_flex()
          .pl(20)
          .gap(5)
          .flex_wrap()
          .children(issues.slice(0, 4).map((iss) => renderIssuePill(iss, pr.repo, c))),
      ),
    )
    .child(branchRow);
}

function renderDetectedStrip(detected, linkedSet, panel, c) {
  const candidates = (detected?.prs ?? []).filter((p) => !linkedSet.has(prFullRef(p)));
  if (!candidates.length) return null;

  return v_flex()
    .flex_none()
    .border_t_1()
    .border_color(c.border)
    .bg(c.win)
    .px(12)
    .py(8)
    .gap(6)
    .child(
      h_flex()
        .justify_between()
        .items_center()
        .gap(6)
        .child(div().text_size(11).font_semibold().text_color(c.muted).child("Detected on active branch"))
        .when(Boolean(detected?.branch), (el) =>
          el.child(div().truncate().font_family(c.monoFont).text_size(10.5).text_color(c.dim).child(detected.branch)),
        ),
    )
    .children(
      candidates.slice(0, 3).map((pr) => {
        const ref = prFullRef(pr);
        const vis = prStateVisual(pr, c);
        return h_flex()
          .id(`det-${ref}`)
          .px(9)
          .py(7)
          .gap(8)
          .items_center()
          .rounded(7)
          .bg(c.bg)
          .border_1()
          .border_color(c.border)
          .child(icon(vis.iconName, 13, vis.color))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(1)
              .child(div().truncate().text_size(12).font_medium().text_color(c.fg).child(pr.title || ref))
              .child(div().truncate().font_family(c.monoFont).text_size(11).text_color(c.muted).child(ref)),
          )
          .child(
            btn(`det-link-${ref}`, "Link", (_e, cx) => panel.linkPr(ref, cx), {
              c,
              variant: "secondary",
              size: "sm",
              icon: "plus",
              iconSize: 11,
            }),
          );
      }),
    );
}

export function renderSessionView(panel) {
  const c = colors();
  const s = panel.state;
  const prs = s.prs ?? [];
  const linkedSet = new Set(prs.map(prFullRef));
  const detectedCandidates = (s.detected?.prs ?? []).filter((p) => !linkedSet.has(prFullRef(p)));

  const quickLinkBar = h_flex()
    .flex_none()
    .px(12)
    .py(8)
    .gap(6)
    .items_center()
    .border_b_1()
    .border_color(c.border)
    .child(
      div()
        .flex_1()
        .min_w(0)
        .h(28)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(
          Input.new(panel.linkInput)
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
      btn("quick-link-btn", "Link PR", (_e, cx) => panel.submitQuickLink(cx), {
        c,
        variant: "secondary",
        size: "input",
        icon: "plus",
        iconSize: 12,
        disabled: Boolean(s.busy),
      }),
    );

  if (s.error && (s.error.code === "GH_MISSING" || s.error.code === "GH_UNAUTH") && prs.length === 0) {
    return v_flex()
      .flex_1()
      .min_h(0)
      .child(renderGhError(s.error, (_e, cx) => panel.refresh(cx, { force: true }), c));
  }

  const blockedPrs = prs.filter(
    (pr) =>
      String(pr.state).toUpperCase() === "OPEN" &&
      ((pr.blockers && pr.blockers.length > 0) || (pr.checks?.failed ?? 0) > 0 || (pr.unresolvedThreads ?? 0) > 0),
  );
  const showBatchBar = !s.stale && blockedPrs.length >= 2;
  const totalFailed = blockedPrs.reduce((sum, p) => sum + (p.checks?.failed ?? 0), 0);
  const totalThreads = blockedPrs.reduce((sum, p) => sum + (p.unresolvedThreads ?? 0), 0);
  const batchSummary = [
    totalFailed > 0 ? `${totalFailed} failing` : null,
    totalThreads > 0 ? `${totalThreads} ${totalThreads === 1 ? "thread" : "threads"}` : null,
  ]
    .filter(Boolean)
    .join(" · ") || `Blockers across ${blockedPrs.length} PRs`;

  const staleBanner = s.stale
    ? h_flex()
        .flex_none()
        .px(12)
        .py(8)
        .gap(8)
        .items_center()
        .bg(c.tintWarn)
        .border_b_1()
        .border_color(c.border)
        .child(icon("alert-triangle", 14, c.warn))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .text_size(11.5)
            .font_medium()
            .text_color(c.warn)
            .child("PR data may be stale · GitHub unreachable"),
        )
        .child(
          btn("stale-retry", "Retry", (_e, cx) => panel.refresh(cx, { force: true }), {
            c,
            variant: "secondary",
            size: "sm",
          }),
        )
    : null;

  const batchBar = showBatchBar
    ? h_flex()
        .flex_none()
        .px(12)
        .py(8)
        .gap(8)
        .items_center()
        .bg(c.tintWarn)
        .border_b_1()
        .border_color(c.border)
        .child(icon("alert-triangle", 14, c.warn))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(11.5)
            .font_medium()
            .text_color(c.fg)
            .child(`${batchSummary} across ${blockedPrs.length} PRs`),
        )
        .child(
          btn("send-all-blockers", "Send blockers to chat", (_e, cx) => panel.sendBlockersToChat(blockedPrs, cx), {
            c,
            variant: "primary",
            size: "sm",
          }),
        )
    : null;

  const partialErrorBar =
    !s.stale && s.error && prs.length > 0
      ? h_flex()
          .flex_none()
          .px(12)
          .py(6)
          .gap(8)
          .items_center()
          .bg(c.tintErr)
          .border_b_1()
          .border_color(c.border)
          .child(icon("alert-triangle", 13, c.err))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(c.err).child(s.error.message || "Some PRs failed to refresh"))
          .child(btn("err-retry", "Retry", (_e, cx) => panel.refresh(cx, { force: true }), { c, variant: "secondary", size: "sm" }))
      : null;

  let body;
  if (prs.length === 0) {
    const firstDet = detectedCandidates[0] ?? null;
    body = v_flex()
      .flex_1()
      .min_h(0)
      .px(24)
      .py(32)
      .gap(12)
      .items_center()
      .justify_center()
      .child(
        h_flex()
          .size(40)
          .rounded(10)
          .bg(c.raised)
          .border_1()
          .border_color(c.ctrlBorder)
          .items_center()
          .justify_center()
          .child(icon("pull-request", 20, c.muted)),
      )
      .child(div().text_size(14).font_semibold().text_color(c.fg).text_center().child(s.loading ? "Loading session PRs…" : "No PRs linked to this session"))
      .child(
        div()
          .max_w(300)
          .text_size(12)
          .text_color(c.muted)
          .text_center()
          .child("Paste any GitHub PR URL above, pick from Browse, or let agents link PRs with prs_link."),
      )
      .when(!s.loading, (el) =>
        el.child(
          h_flex()
            .gap(8)
            .pt(4)
            .flex_wrap()
            .justify_center()
            .child(btn("empty-browse", "Browse PRs", (_e, cx) => panel.setTopTab("browse", cx), { c, variant: "primary", size: "md" }))
            .when(Boolean(firstDet), (row) =>
              row.child(
                btn(
                  "empty-link-det",
                  `Link detected (#${firstDet.number})`,
                  (_e, cx) => panel.linkPr(prFullRef(firstDet), cx),
                  { c, variant: "secondary", size: "md" },
                ),
              ),
            ),
        ),
      );
  } else {
    body = v_flex()
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .children(prs.map((pr) => renderPrCard(pr, panel, c, s.stale ? s.staleAt : null)));
  }

  const detectedStrip = renderDetectedStrip(s.detected, linkedSet, panel, c);

  return v_flex()
    .flex_1()
    .min_h(0)
    .child(quickLinkBar)
    .when(Boolean(staleBanner), (el) => el.child(staleBanner))
    .when(Boolean(batchBar), (el) => el.child(batchBar))
    .when(Boolean(partialErrorBar), (el) => el.child(partialErrorBar))
    .child(body)
    .when(Boolean(detectedStrip), (el) => el.child(detectedStrip));
}
