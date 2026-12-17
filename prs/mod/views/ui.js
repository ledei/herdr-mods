// Shared GPUI primitives, theme tokens, and formatting helpers for the PRs panel.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, settings } from "herdr";

export function withAlpha(hex, alphaHex) {
  if (typeof hex !== "string" || !hex.startsWith("#")) return "#00000000";
  let body = hex.slice(1);
  if (body.length === 3) {
    body = body[0] + body[0] + body[1] + body[1] + body[2] + body[2];
  }
  if (body.length < 6) return hex;
  return `#${body.slice(0, 6)}${alphaHex}`;
}

export function colors() {
  const t = theme();
  const light = settings()?.dark === false;
  const done = t.done ?? t.ansi2 ?? (light ? "#187943" : "#3fb978");
  const warn = t.blocked ?? t.ansi3 ?? (light ? "#8f5200" : "#e5a04d");
  const err = t.ansi1 ?? (light ? "#c73636" : "#e56767");
  const purple = t.ansi5 ?? (light ? "#7c3aed" : "#b388ff");
  const accent = t.accent ?? (light ? "#2563eb" : "#96b2d7");

  return {
    light,
    bg: t.surface,
    win: t.background,
    pop: t.popover ?? t.surface,
    raised: t.raised,
    sel: t.selected,
    hover: t.hover,
    border: t.border,
    ctrlBorder: t.input ?? t.border,
    fg: t.foreground,
    muted: t.muted,
    dim: t.dim,
    solid: t.solid,
    solidFg: t.solid_foreground,
    accent,
    done,
    warn,
    err,
    purple,
    tintWarn: withAlpha(warn, light ? "17" : "1c"),
    tintErr: withAlpha(err, light ? "14" : "1c"),
    tintDone: withAlpha(done, light ? "17" : "1f"),
    tintPurple: withAlpha(purple, light ? "17" : "1f"),
    tintAccent: withAlpha(accent, light ? "1a" : "24"),
    monoFont: settings()?.font_family ?? "JetBrains Mono",
  };
}

export function icon(name, size = 14, color = null) {
  return svg(`mods/prs/icons/${name}.svg`)
    .size(size)
    .flex_none()
    .when(Boolean(color), (el) => el.text_color(color));
}

/**
 * Centered button with >=24px hit height, visible border, and explicit hierarchy tiers:
 * primary (batch/safe), accent (single-item send), secondary, ghost, danger-outline.
 */
export function btn(id, label, onClick, opts = {}) {
  const c = opts.c ?? colors();
  const variant = opts.variant ?? "secondary";
  const size = opts.size ?? "sm";
  const disabled = Boolean(opts.disabled);

  const height = size === "input" ? 28 : size === "md" ? 26 : 24;
  const px = size === "sm" ? 8 : 10;
  const fontSize = size === "md" ? 12 : 11.5;

  let bg = c.raised;
  let hoverBg = c.sel;
  let fg = c.fg;
  let border = c.ctrlBorder;
  let semibold = false;

  if (variant === "primary") {
    bg = c.solid;
    hoverBg = withAlpha(c.solid, "e6");
    fg = c.solidFg;
    border = null;
    semibold = true;
  } else if (variant === "accent") {
    bg = c.tintAccent;
    hoverBg = c.sel;
    fg = c.accent;
    border = c.ctrlBorder;
    semibold = true;
  } else if (variant === "ghost") {
    bg = "#00000000";
    hoverBg = c.raised;
    fg = c.fg;
    border = c.ctrlBorder;
  } else if (variant === "danger-outline") {
    bg = c.tintErr;
    hoverBg = withAlpha(c.err, "30");
    fg = c.err;
    border = c.err;
    semibold = true;
  }

  return h_flex()
    .id(id)
    .h(height)
    .px(px)
    .gap(5)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .bg(bg)
    .text_color(fg)
    .text_size(fontSize)
    .text_center()
    .whitespace_nowrap()
    .when(semibold, (el) => el.font_semibold())
    .when(!semibold, (el) => el.font_medium())
    .when(Boolean(border), (el) => el.border_1().border_color(border))
    .when(disabled, (el) => el.opacity(0.5))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(hoverBg)))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((e, cx) => {
      cx.stop_propagation();
      if (!disabled && onClick) onClick(e, cx);
    })
    .when(Boolean(opts.icon), (el) => el.child(icon(opts.icon, opts.iconSize ?? 12, fg)))
    .child(label)
    .when(Boolean(opts.rightIcon), (el) => el.child(icon(opts.rightIcon, opts.rightIconSize ?? 11, fg)));
}

export function iconBtn(id, iconName, label, onClick, opts = {}) {
  const c = opts.c ?? colors();
  const size = Math.max(24, opts.size ?? 24);
  const iconSize = opts.iconSize ?? 13;
  const active = Boolean(opts.active);
  const fg = opts.color ?? (active ? c.fg : c.muted);

  return h_flex()
    .id(id)
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .when(active, (el) => el.bg(c.sel))
    .text_color(fg)
    .cursor_pointer()
    .tooltip(label)
    .accessibility_label(label)
    .hover((s) => s.bg(c.sel).text_color(c.fg))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((e, cx) => {
      cx.stop_propagation();
      if (onClick) onClick(e, cx);
    })
    .child(icon(iconName, iconSize));
}

export function countPill(count, c) {
  return h_flex()
    .px(5)
    .py(2)
    .rounded(4)
    .bg(c.raised)
    .text_color(c.muted)
    .font_family(c.monoFont)
    .text_size(11)
    .font_semibold()
    .items_center()
    .justify_center()
    .child(String(count));
}

export function pillTab(id, label, active, onClick, count = null, c = colors()) {
  return h_flex()
    .id(id)
    .h(26)
    .px(9)
    .gap(6)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .text_size(12)
    .font_medium()
    .text_center()
    .whitespace_nowrap()
    .cursor_pointer()
    .bg(active ? c.sel : "#00000000")
    .text_color(active ? c.fg : c.muted)
    .when(!active, (el) => el.hover((s) => s.bg(c.raised).text_color(c.fg)))
    .on_click(onClick)
    .child(label)
    .when(count !== null && count !== undefined, (el) => el.child(countPill(count, c)));
}

export function subTab(id, label, active, onClick, count = null, c = colors()) {
  return h_flex()
    .id(id)
    .h(32)
    .px(10)
    .gap(5)
    .flex_none()
    .items_center()
    .justify_center()
    .border_b_2()
    .border_color(active ? c.accent : "#00000000")
    .text_size(12)
    .font_medium()
    .text_center()
    .whitespace_nowrap()
    .cursor_pointer()
    .text_color(active ? c.fg : c.muted)
    .when(!active, (el) => el.hover((s) => s.text_color(c.fg)))
    .on_click(onClick)
    .child(label)
    .when(count !== null && count !== undefined && count > 0, (el) =>
      el.child(div().text_size(11).text_color(active ? c.muted : c.dim).font_family(c.monoFont).child(String(count))),
    );
}

export function filterChip(id, label, active, onClick, opts = {}) {
  const c = opts.c ?? colors();
  return h_flex()
    .id(id)
    .h(24)
    .px(8)
    .gap(4)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .border_1()
    .border_color(active ? c.accent : c.ctrlBorder)
    .bg(active ? c.sel : "#00000000")
    .text_color(active ? c.fg : c.muted)
    .text_size(11.5)
    .font_medium()
    .text_center()
    .whitespace_nowrap()
    .cursor_pointer()
    .when(!active, (el) => el.hover((s) => s.bg(c.raised).text_color(c.fg)))
    .on_click(onClick)
    .child(label)
    .when(Boolean(opts.rightIcon), (el) => el.child(icon(opts.rightIcon, 11)));
}

export function badge(label, bg, fg, iconName = null) {
  return h_flex()
    .px(6)
    .py(2)
    .gap(4)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(5)
    .bg(bg)
    .text_color(fg)
    .text_size(10.5)
    .font_semibold()
    .whitespace_nowrap()
    .when(Boolean(iconName), (el) => el.child(icon(iconName, 10, fg)))
    .child(label);
}

export function prStateVisual(pr, c) {
  const state = String(pr?.state ?? "OPEN").toUpperCase();
  if (state === "MERGED") return { iconName: "pr-merged", color: c.purple };
  if (state === "CLOSED") return { iconName: "pr-closed", color: c.err };
  if (pr?.isDraft) return { iconName: "pr-draft", color: c.dim };
  return { iconName: "pull-request", color: c.done };
}

export function issueStateVisual(issue, c) {
  const state = String(issue?.state ?? "OPEN").toUpperCase();
  if (state === "CLOSED") return { iconName: "issue-closed", color: c.purple };
  return { iconName: "issue-open", color: c.done };
}

export function checksColor(checks, c) {
  if (!checks || !checks.total) return c.dim;
  if (checks.failed > 0) return c.err;
  if (checks.pending > 0) return c.warn;
  if (checks.passed >= checks.total) return c.done;
  return c.muted;
}

export function mergeBadgeColor(mergeBadge, c) {
  switch (String(mergeBadge ?? "")) {
    case "Ready":
      return c.done;
    case "Merged":
      return c.purple;
    case "Closed":
    case "Conflicts":
      return c.err;
    case "Blocked":
    case "Behind":
      return c.warn;
    case "Auto":
      return c.accent;
    case "Stale":
      return c.warn;
    default:
      return c.muted;
  }
}

export function timeAgo(input, now = Date.now()) {
  if (!input) return "";
  const ms = typeof input === "number" ? input : Date.parse(input);
  if (!Number.isFinite(ms)) return "";
  const diff = Math.max(0, Math.floor((now - ms) / 1000));
  if (diff < 60) return "just now";
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
}

export function formatDuration(sec) {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "";
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

export function truncateText(str, max = 80) {
  const s = String(str ?? "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
