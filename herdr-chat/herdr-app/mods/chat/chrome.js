// What sits around the composer (visual-v2.md §1, §4): the footer row's
// controls (model and thinking chips, the context meter, the usage limits,
// extension status chips with their "+N" popover), the widget trays, the queue
// lanes, the plan strip, and the empty state's title.
// Extension-agnostic: statuses and widgets are shown by key, as sent.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Popover, Slider, SliderTrack, SliderIndicator, SliderThumb } from "gpui-base";
import { MOD, PROVIDERS, PROVIDER_NAMES, alpha, baseName, count, duration, icon, money, plural, providerIcon, resetTime, spans, spansText, spinner } from "./util.js";
import { withKey } from "./shortcuts.js";
import { planProgress, planSteps } from "./cards.js";
import { matchUsageWindow } from "./auto-resume.js";

const STATUS_MAX = 28;
// A text chip's width estimate (px), its text cut at `max` characters.
const chipW = (text, max = Infinity) => Math.min(max, [...text].length) * 6.3 + 18;
// How used a window is (the context, a usage limit): red past 90 %, amber past 75 %, else `base`.
const usageColor = (pct, t, base) => (pct > 90 ? t.ansi1 : pct > 75 ? t.blocked : base);

// The footer's reserve right of its left-hand chips (the gap before the send button): the limits
// and the statuses both fit inside what it leaves.
const FOOTER_RESERVE = 40;

// The usage limits that fit in `room` px: two ("5h 12% · week 57%"), the first and the most used
// one (the first two when the most used is among them, so a third window at 95 % is never hidden
// behind two calm ones), else the most used alone, else none.
// {shown, text, w} or null.
function fitLimits(limits, room) {
  if (!limits.length) return null;
  const most = limits.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const two = limits.slice(0, 2).includes(most) ? limits.slice(0, 2) : [limits[0], most];
  for (const shown of [two, [most]]) {
    const text = shown.map((l) => `${l.label} ${Math.round(l.usedPercent)}%`).join(" · ");
    const w = chipW(text);
    if (w <= room) return { shown, text, w };
  }
  return null;
}

// The limits chip's tooltip: where the numbers come from (the agent that reported them), then
// each window with how used it is and when it starts over.
//   "Usage limits from Claude Code · 5h: 12% used, resets 14:32 · week: 57% used, resets Fri 10:00"
function limitsTip(limits, agent, now) {
  const rows = limits.map((l) => `${l.label}: ${Math.round(l.usedPercent)}% used${l.resetsAt ? `, resets ${resetTime(l.resetsAt, now)}` : ""}`);
  return [`Usage limits from ${agent}`, ...rows].join(" · ");
}

function ring(pct, t) {
  const p = Math.max(0, Math.min(100, Math.round((pct ?? 0) / 5) * 5));
  return svg(`mods/${MOD}/icons/ring/${p}.svg`).size(14).flex_none().text_color(usageColor(pct, t, t.muted));
}

function chipEl(id, t, { tip, onClick, active, accent } = {}) {
  const accentColor = t.accent ?? t.foreground;
  let el = h_flex().id(id).h(32).px(9).gap(5).items_center().rounded(10).text_size(12.5).font_medium()
    .text_color(accent ? accentColor : active ? t.foreground : t.muted)
    .flex_none();
  if (onClick) el = el.cursor_pointer().hover((s) => s.bg(accent ? alpha(accentColor, 0.18) : t.hover).text_color(accent ? accentColor : t.foreground)).on_click(onClick);
  if (accent) el = el.bg(alpha(accentColor, 0.12));
  else if (active) el = el.bg(t.hover);
  if (tip) el = el.tooltip(tip);
  return el;
}

const SHORT_PROVIDER = { pi: "Pi", claude: "Claude", codex: "Codex", agy: "Antigravity", omp: "omp", devin: "Devin" };
export const shortProviderName = (id) => SHORT_PROVIDER[id] ?? PROVIDER_NAMES[id] ?? id ?? "Agent";

const FAILOVER_ORDER = {
  agy: ["claude", "codex"],
  claude: ["agy", "codex"],
  codex: ["claude", "agy"],
};

function rankFallbacks(providerId, now, opts = {}) {
  const installed = Array.isArray(opts?.installedProviders) && opts.installedProviders.length
    ? new Set(opts.installedProviders)
    : null;
  const base = [...(FAILOVER_ORDER[providerId] ?? ["claude", "agy", "codex"]), "claude", "agy", "codex"];
  const dedup = [];
  for (const p of base) {
    if (!p || p === providerId || dedup.includes(p)) continue;
    if (installed && !installed.has(p)) continue;
    dedup.push(p);
  }
  const usage = opts?.usageLimitsState;
  if (!usage || typeof usage !== "object") return dedup;
  const blocked = new Set();
  for (const p of dedup) {
    if (matchUsageWindow(p, null, usage, now).blocked) blocked.add(p);
  }
  return [...dedup.filter((p) => !blocked.has(p)), ...dedup.filter((p) => blocked.has(p))];
}

/** True when a permission mode is elevated or non-default (anything other than default/ask/untrusted/unset). */
export function isNonDefaultPermission(mode) {
  const m = String(mode ?? "").trim().toLowerCase();
  return Boolean(m && m !== "default" && m !== "ask" && m !== "untrusted");
}

/**
 * Returns banner info when `s.rateLimit` is active or (for non-agy providers) a
 * non-expired usage window reaches >= 95%, else `null`.
 */
export function rateLimitBannerState(s, providerId, now = Date.now(), opts = {}) {
  if (!s) return null;
  const name = PROVIDER_NAMES[providerId] ?? providerId ?? "The agent";
  if (s.rateLimit) {
    const fallbacks = rankFallbacks(providerId, now, opts);
    return {
      kind: "rateLimit",
      message: s.rateLimit.message || `${name} is rate limited.`,
      continueNow: true,
      fallbackProvider: fallbacks[0] ?? null,
      fallbackProviders: fallbacks,
      canSwitchAgy: fallbacks.includes("agy"),
    };
  }
  if (providerId === "agy") return null;
  const hot = (s.limits ?? []).filter((l) => (!l.resetsAt || l.resetsAt > now) && l.usedPercent >= 95);
  if (!hot.length) return null;
  const top = hot.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const fallbacks = rankFallbacks(providerId, now, opts);
  return {
    kind: "limits",
    message: `${name} ${top.label} usage is at ${Math.round(top.usedPercent)}%.`,
    continueNow: false,
    fallbackProvider: fallbacks[0] ?? null,
    fallbackProviders: fallbacks,
    canSwitchAgy: fallbacks.includes("agy"),
  };
}

/**
 * Estimates per-category context usage from the loaded timeline items scaled to
 * the host-reported `usage.contextTokens` / `contextWindow`, keeping the
 * category totals summing cleanly to `total`.
 */
export function contextBreakdown(items, usage, model) {
  const limit = usage?.contextWindow ?? model?.contextWindow ?? null;
  let total = 0;
  if (usage?.contextTokens != null) total = Math.max(0, Math.round(usage.contextTokens));
  else if (usage?.percent != null && limit) total = Math.max(0, Math.round((usage.percent / 100) * limit));
  const percent = usage?.percent != null
    ? Math.max(0, Math.round(usage.percent))
    : limit > 0 ? Math.round((total / limit) * 100) : 0;
  const over = Boolean(limit && total > limit);
  const available = limit != null ? Math.max(0, limit - total) : null;

  let convChars = 0;
  let toolChars = 0;
  let thinkChars = 0;
  for (const it of items ?? []) {
    if (!it) continue;
    if (it.kind === "user" || it.kind === "assistant") {
      convChars += String(it.text ?? "").length;
    } else if (it.kind === "thinking") {
      thinkChars += String(it.text ?? "").length;
    } else if (it.kind === "tool") {
      toolChars += String(it.name ?? "").length + String(it.title ?? "").length
        + String(it.preview ?? "").length + String(it.output ?? "").length;
      if (it.detail != null) {
        try { toolChars += Math.min(8000, JSON.stringify(it.detail).length); } catch {}
      }
    }
  }
  const convEst = convChars > 0 ? Math.ceil(convChars / 4) : 0;
  const toolEst = toolChars > 0 ? Math.ceil(toolChars / 4) : 0;
  const thinkEst = thinkChars > 0 ? Math.ceil(thinkChars / 4) : 0;
  const rawSum = convEst + toolEst + thinkEst;

  let convTok = 0;
  let toolTok = 0;
  let thinkTok = 0;
  let sysTok = 0;
  if (total > 0) {
    if (rawSum === 0) {
      sysTok = total;
    } else if (rawSum <= total) {
      convTok = convEst;
      toolTok = toolEst;
      thinkTok = thinkEst;
      sysTok = total - rawSum;
    } else {
      convTok = Math.round((convEst / rawSum) * total);
      toolTok = Math.round((toolEst / rawSum) * total);
      if (convTok + toolTok > total) {
        const overflow = convTok + toolTok - total;
        if (toolTok >= overflow) toolTok -= overflow;
        else { convTok = Math.max(0, convTok - (overflow - toolTok)); toolTok = 0; }
      }
      thinkTok = Math.max(0, total - convTok - toolTok);
    }
  }

  const categories = [
    { key: "conversation", label: "Conversation", tokens: convTok, colorKey: "ansi4" },
    { key: "tools", label: "Tool calls", tokens: toolTok, colorKey: "ansi2" },
    { key: "thinking", label: "Thinking", tokens: thinkTok, colorKey: "ansi5" },
    { key: "system", label: "System & prompt", tokens: sysTok, colorKey: "ansi3" },
  ].filter((c) => c.tokens > 0);

  return { total, limit, percent, over, available, cost: usage?.cost ?? null, categories };
}

function contextPopover(v, t) {
  const s = v.store.state;
  const bd = contextBreakdown(v.store.items, s.usage, s.model);
  const accent = t.accent ?? t.foreground;
  const palette = {
    ansi4: t.ansi4 ?? accent,
    ansi2: t.ansi2 ?? t.foreground,
    ansi5: t.ansi5 ?? accent,
    ansi3: t.ansi3 ?? t.blocked ?? t.muted,
  };
  const BAR_W = 288;
  const MINI_W = 54;
  const denom = bd.limit ? Math.max(bd.limit, bd.total, 1) : Math.max(1, bd.total);

  let usedW = 0;
  const segWidths = bd.categories.map((c, idx) => {
    const raw = Math.max(4, Math.round((c.tokens / denom) * BAR_W));
    const room = Math.max(0, BAR_W - usedW);
    const w = idx === bd.categories.length - 1 && bd.over ? room : Math.min(room, raw);
    usedW += w;
    return w;
  });

  const segments = bd.categories.map((c, i) => (segWidths[i] > 0
    ? div().h_full().w(segWidths[i]).bg(palette[c.colorKey] ?? accent)
    : null)).filter(Boolean);

  const rows = bd.categories.map((c) => {
    const color = palette[c.colorKey] ?? accent;
    const miniFill = Math.max(2, Math.min(MINI_W, Math.round((c.tokens / Math.max(1, bd.total)) * MINI_W)));
    return h_flex().id(`ctx-cat-${c.key}`).h(26).px(6).gap(8).items_center().rounded(6)
      .child(div().w(9).h(9).flex_none().rounded(3).bg(color))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(c.label))
      .child(h_flex().w(MINI_W).h(5).flex_none().rounded_full().bg(alpha(t.foreground, 0.08)).overflow_hidden()
        .child(div().h_full().w(miniFill).rounded_full().bg(color)))
      .child(div().w(44).flex_none().text_right().text_size(11.5).font_medium().text_color(t.foreground).child(count(c.tokens)));
  });

  const canCompact = Boolean(s.capabilities?.compact && !v.store.working());
  const availText = bd.over && bd.limit != null
    ? `Over by ${count(bd.total - bd.limit)}`
    : bd.available != null
      ? `Available · ${count(bd.available)}${v.costShown() && bd.cost != null ? ` · ${money(bd.cost)}` : ""}`
      : v.costShown() && bd.cost != null ? money(bd.cost) : "";

  return v_flex().id("context-meter-popover").w(308).p(8).gap(8).rounded(16).border_1().border_color(t.border)
    .bg(t.popover ?? t.surface ?? t.background).shadow_md()
    .child(h_flex().px(4).pt(2).gap(8).items_center()
      .child(ring(bd.percent, t))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Context window"))
        .child(div().text_size(11).text_color(t.dim).child(`${count(bd.total)}${bd.limit ? ` / ${count(bd.limit)}` : ""} tokens`)))
      .child(div().flex_none().text_size(13).font_semibold().text_color(usageColor(bd.percent, t, t.foreground)).child(`${bd.percent}%`)))
    .child(h_flex().w(BAR_W).h(8).rounded_full().bg(alpha(t.foreground, 0.08)).overflow_hidden().gap(1)
      .children(segments))
    .child(v_flex().rounded(10).bg(alpha(t.foreground, 0.035)).p(6).gap(2)
      .when(rows.length > 0, (e) => e.children(rows))
      .when(rows.length === 0, (e) => e.child(div().px(6).py(4).text_size(11.5).text_color(t.dim).child("No token usage yet"))))
    .when(Boolean(availText) || canCompact, (e) => e.child(h_flex().px(4).pt(2).gap(8).items_center()
      .when(bd.over, (x) => x.child(icon("alert", 12).text_color(t.ansi1)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(bd.over ? t.ansi1 : t.dim).child(availText))
      .when(canCompact, (x) => x.child(h_flex().id("context-compact").flex_none().h(24).px(8).gap(4).items_center()
        .rounded(6).cursor_pointer().bg(alpha(t.foreground, 0.08)).text_size(11.5).font_medium().text_color(t.foreground)
        .hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => v.control("context:compact", cx))
        .child(icon("rotate", 11)).child("Compact")))));
}

const SPARK = "#905bff";
const SPARK_LIGHT = "#c4a8ff";

/** Blends two hex colors into an opaque #rrggbb so overlapping slider pieces never double-composite a seam. */
function mixHex(bg, fg, ratio) {
  if (typeof bg !== "string" || typeof fg !== "string" || !/^#[0-9a-fA-F]{6}/.test(bg) || !/^#[0-9a-fA-F]{6}/.test(fg)) {
    return alpha(fg, ratio);
  }
  const ch = (hex, off) => parseInt(hex.slice(off, off + 2), 16);
  const lerp = (off) => Math.round(ch(bg, off) + (ch(fg, off) - ch(bg, off)) * ratio).toString(16).padStart(2, "0");
  return `#${lerp(1)}${lerp(3)}${lerp(5)}`;
}

function effortSliderBody(v, t, { trackW = 244, popoverBg = t.popover ?? t.surface ?? t.background ?? t.hover } = {}) {
  const levels = v.thinkingLevels();
  const cur = v.store.state.thinking ?? levels[0] ?? "default";
  const shown = v.effortDraft ?? cur;
  const idx = Math.max(0, levels.indexOf(shown));
  const maxed = levels.length > 1 && idx === levels.length - 1;
  const PILL_H = 28;
  const INSET = PILL_H / 2;
  const INNER_W = trackW - PILL_H;
  const maxVal = Math.max(1, levels.length - 1);
  const fillColor = maxed ? SPARK : mixHex(popoverBg, t.foreground, 0.28);

  // Detent dots sit inside SliderIndicator (above range fill, below SliderThumb)
  // so every stop stays crisply visible while the white thumb cleanly covers the active stop.
  const detentDots = levels.map((lvl, i) => {
    const cx = Math.round((i / maxVal) * INNER_W - 2);
    return div().id(`effort-dot-${lvl}`).absolute().left(cx).top(12).size(4).rounded_full()
      .bg(i <= idx ? alpha("#ffffff", maxed ? 0.72 : 0.62) : alpha(t.foreground, 0.28));
  });

  return v_flex().w_full().gap(8)
    .child(div().w_full().text_center().text_size(14).font_semibold()
      .text_color(maxed ? SPARK_LIGHT : t.foreground).child(shown))
    .when(Boolean(v.effortSlider && levels.length > 1), (e) => e.child(
      div().relative().w(trackW).h(32).flex().items_center()
        // Outer capsule track + full-diameter 28px opaque left cap (exact 14px radius, zero overlap seam)
        .child(div().absolute().left(0).top(2).w(trackW).h(PILL_H).rounded_full().bg(alpha(t.foreground, 0.09))
          .child(div().absolute().left(0).top(0).w(PILL_H).h(PILL_H).rounded_full().bg(fillColor)))
        .child(div().relative().w(trackW).h(32).px(INSET).flex().items_center().child(
          Slider.new(v.effortSlider).w_full().child(
            SliderTrack.new(v.effortSlider).flex().items_center().h(32).w_full().child(
              SliderIndicator.new(v.effortSlider)
                .relative().w_full().h(PILL_H).bg(alpha(t.foreground, 0))
                .range_style((fill) => fill.h(PILL_H).bg(fillColor))
                .children(detentDots)
                // 28px concentric thumb-cap completes the right end of the active fill at every position
                // and centers the 22px white knob with an exact 3px inset (r_outer 14 - gap 3 = r_inner 11).
                .child(
                  SliderThumb.new(v.effortSlider)
                    .size(PILL_H).rounded_full().bg(fillColor).ml(-INSET)
                    .flex().items_center().justify_center()
                    .child(div().size(22).rounded_full().bg("#ffffff").shadow_sm()),
                ),
            ),
          ),
        )),
    ))
    .when(levels.length > 0, (e) => e.child(h_flex().w_full().justify_between().gap(2)
      .children(levels.map((lvl) => {
        const active = lvl === shown;
        const activeBg = active ? (maxed ? alpha(SPARK, 0.22) : alpha(t.foreground, 0.14)) : alpha(t.foreground, 0);
        const activeColor = active ? (maxed ? SPARK_LIGHT : t.foreground) : t.dim;
        return h_flex().id(`effort-step-${lvl}`).h(22).px(6).items_center().justify_center().rounded(6)
          .cursor_pointer().text_size(11).font_medium().bg(activeBg).text_color(activeColor)
          .hover((st) => st.bg(t.hover ?? alpha(t.foreground, 0.08)).text_color(t.foreground))
          .on_click((_e, cx) => v.setEffortLevel(lvl, cx))
          .child(lvl);
      }))));
}

export function unifiedPickerPopover(v, t) {
  const s = v.store.state;
  const caps = s.capabilities ?? null;
  const provider = v.providerId();
  const providerShort = shortProviderName(provider);
  const levels = v.thinkingLevels ? v.thinkingLevels() : (caps?.thinkingLevels ?? []);
  const shownLevel = v.effortDraft ?? s.thinking ?? levels[0] ?? "default";
  const maxEffort = v.isMaxEffort ? v.isMaxEffort() : (shownLevel === "max" || shownLevel === "xhigh");
  const modes = caps?.permissionModes ?? [];
  const curMode = modes.find((x) => x.id === s.permissionMode);
  const permLabel = curMode?.label ?? s.permissionMode ?? "Default";
  const sub = v.unifiedSub ?? (v.effortOpen ? "effort" : null);

  const popBg = t.popover ?? t.surface ?? t.background ?? t.hover;
  const hoverBg = t.selected ?? t.hover ?? alpha(t.foreground, 0.08);
  const raisedBg = t.raised ?? alpha(t.foreground, 0.08);
  const borderCol = t.border ?? alpha(t.foreground, 0.14);
  const accentCol = t.accent ?? t.ansi4 ?? t.foreground;
  const divider = () => div().h(1).mx(8).my(4).bg(alpha(borderCol, 0.8));

  const quick = v.quickModels ? v.quickModels() : [];
  const modelRows = quick.map((m, idx) => h_flex().id(`unified-model-${idx}`).h(34).px(10).gap(8).items_center().justify_between()
    .rounded(8).cursor_pointer().bg(m.selected ? hoverBg : alpha(t.foreground, 0))
    .hover((st) => st.bg(hoverBg))
    .on_click((_e, cx) => v.selectQuickModel?.(m, cx))
    .child(h_flex().flex_1().min_w(0).gap(6).items_center()
      .child(div().min_w(0).truncate().text_size(13).text_color(t.foreground).child(m.name || m.id))
      .when(Boolean(m.isDefault), (e) => e.child(div().flex_none().h(18).px(6).rounded_full().flex().items_center()
        .bg(raisedBg).text_size(10.5).font_medium().text_color(t.muted).child("Default"))))
    .child(m.selected
      ? icon("check", 14).text_color(accentCol)
      : div().flex_none().w(16).text_right().text_size(12).text_color(t.dim).child(String(idx + 1))));

  const subRow = (id, label, value, valueColor, active, onClick) => h_flex().id(id).h(34).px(10).gap(8).items_center().justify_between()
    .rounded(8).cursor_pointer().bg(active ? hoverBg : alpha(t.foreground, 0))
    .hover((st) => st.bg(hoverBg))
    .on_click(onClick)
    .child(div().text_size(13).text_color(t.foreground).child(label))
    .child(h_flex().flex_none().gap(4).items_center()
      .when(Boolean(value), (e) => e.child(div().max_w(120).truncate().text_size(12.5).text_color(valueColor).child(value)))
      .child(icon(active ? "chevron-down" : "chevron-right", 12).text_color(t.dim)));

  const agentRows = sub === "agent" ? PROVIDERS.map((p, idx) => {
    const selected = p === provider;
    return h_flex().id(`unified-agent-${p}`).h(30).px(8).gap(8).items_center().justify_between()
      .rounded(7).cursor_pointer().bg(selected ? hoverBg : alpha(t.foreground, 0))
      .hover((st) => st.bg(hoverBg))
      .on_click((_e, cx) => {
        v.setUnifiedOpen?.(false, cx);
        if (p !== provider) v.switchProvider?.(p, { continueNow: Boolean(s.rateLimit && p === "agy") }, cx);
      })
      .child(h_flex().flex_1().min_w(0).gap(7).items_center()
        .child(providerIcon(p, 13))
        .child(div().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(shortProviderName(p))))
      .child(selected
        ? icon("check", 13).text_color(accentCol)
        : div().flex_none().w(14).text_right().text_size(11.5).text_color(t.dim).child(String(idx + 1)));
  }) : [];

  const permRows = sub === "permission" ? modes.map((m, idx) => {
    const selected = m.id === s.permissionMode;
    return h_flex().id(`unified-perm-${m.id}`).h(30).px(8).gap(8).items_center().justify_between()
      .rounded(7).cursor_pointer().bg(selected ? hoverBg : alpha(t.foreground, 0))
      .hover((st) => st.bg(hoverBg))
      .on_click((_e, cx) => {
        v.setUnifiedOpen?.(false, cx);
        if (!selected) v.fire?.("set_permission_mode", { mode: m.id }, cx);
      })
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(m.label || m.id))
      .child(selected
        ? icon("check", 13).text_color(accentCol)
        : div().flex_none().w(14).text_right().text_size(11.5).text_color(t.dim).child(String(idx + 1)));
  }) : [];

  return v_flex().id("unified-picker-menu").w(268).p(6).gap(1).rounded(14).border_1()
    .border_color(maxEffort && sub === "effort" ? alpha(SPARK, 0.42) : borderCol)
    .bg(popBg).shadow_lg()
    .when(modelRows.length > 0, (e) => e.children(modelRows).child(divider()))
    .when(levels.length > 0, (e) => e
      .child(subRow("unified-row-effort", "Effort", shownLevel, maxEffort ? SPARK_LIGHT : t.muted, sub === "effort",
        (_e, cx) => v.setUnifiedSub?.(sub === "effort" ? null : "effort", cx)))
      .when(sub === "effort", (x) => x.child(v_flex().id("unified-sub-effort").mt(2).mb(2).px(8).py(8).rounded(10)
        .bg(alpha(t.foreground, 0.04))
        .child(effortSliderBody(v, t, { trackW: 240, popoverBg: popBg })))))
    .child(subRow("unified-row-agent", "Agent", providerShort, t.muted, sub === "agent",
      (_e, cx) => (v.setUnifiedSub ? v.setUnifiedSub(sub === "agent" ? null : "agent", cx) : v.control("chip:provider", cx))))
    .when(sub === "agent", (e) => e.child(v_flex().id("unified-sub-agent").mt(2).mb(2).p(4).gap(1).rounded(10)
      .bg(alpha(t.foreground, 0.04)).children(agentRows)))
    .when(modes.length > 0, (e) => e
      .child(subRow("unified-row-permission", "Permissions", permLabel, isNonDefaultPermission(s.permissionMode) ? (t.blocked ?? accentCol) : t.muted, sub === "permission",
        (_e, cx) => (v.setUnifiedSub ? v.setUnifiedSub(sub === "permission" ? null : "permission", cx) : v.control("chip:permission", cx))))
      .when(sub === "permission", (x) => x.child(v_flex().id("unified-sub-permission").mt(2).mb(2).p(4).gap(1).rounded(10)
        .bg(alpha(t.foreground, 0.04)).children(permRows))))
    .child(divider())
    .child(subRow("unified-row-more-models", "More models", "", t.muted, false, (_e, cx) => {
      v.setUnifiedOpen?.(false, cx);
      v.control("chip:model", cx);
    }));
}

function surface(t) {
  return v_flex().p(4).gap(1).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_md();
}

// The composer footer's controls, left to right. `v` is the view (main.js).
// `width`: the room left of the send button. Narrow columns get narrower
// chips, never an overlap with the button (the row also clips):
//   xs (< 200 px, a ~240 px column): icons only (labels in the tooltips), every status in "+N";
//   sm (< 300 px): the model's short name, the level, no extra labels, every status in "+N";
//   md (< 520 px): shorter names, no cost; statuses as they fit;  full: everything.
// As the footer narrows, the usage limits go first (two windows, then the most used one, then
// none: fitLimits), then the cost (md), and the context meter last (a bare ring from sm). Extension
// statuses take what's left after all of them, the rest in "+N".
export function footerTier(width) {
  return width < 200 ? "xs" : width < 300 ? "sm" : width < 520 ? "md" : "full";
}

export function footerControls(v, t, { width }) {
  const s = v.store.state;
  const caps = s.capabilities ?? null; // what this agent can do (null until the host says)
  const tier = footerTier(width);
  v.footerTier = tier;
  const drawn = []; // the chips drawn, by name (the dump: footerChips)
  const tiny = tier === "xs";
  const left = [];
  const name = s.model?.name ?? s.model?.id ?? "Model";
  const provider = v.providerId();
  const small = tiny || tier === "sm";
  const thinkingChip = caps?.thinkingLevels?.length > 0;
  const level = s.thinking ?? "default";
  const shownLevel = v.effortDraft ?? level;
  const maxEffort = v.isMaxEffort ? v.isMaxEffort() : (shownLevel === "max" || shownLevel === "xhigh");
  const modes = caps?.permissionModes ?? [];
  const curMode = modes.find((x) => x.id === s.permissionMode);
  const permLabel = curMode?.label ?? s.permissionMode ?? "Default";
  const elevatedPerm = modes.length > 0 && isNonDefaultPermission(s.permissionMode);

  const raisedBg = t.raised ?? alpha(t.foreground, 0.07);
  const selBg = t.selected ?? t.hover ?? alpha(t.foreground, 0.12);
  const unifiedOpen = Boolean(v.unifiedOpen || v.effortOpen);
  const modelShown = small ? shortModel(name) : name;
  const unifiedTip = withKey([
    v.providerName(),
    s.model ? `${name} (${s.model.provider}/${s.model.id})` : name,
    thinkingChip ? `Effort: ${shownLevel}` : null,
    modes.length ? `Permissions: ${permLabel}` : null,
  ].filter(Boolean).join(" · "), "model");

  const unifiedTrigger = chipEl("chip-unified", t, { tip: unifiedTip, active: unifiedOpen }).cursor_pointer()
    .gap(6)
    .bg(maxEffort ? alpha(SPARK, 0.16) : unifiedOpen ? selBg : raisedBg)
    .text_color(t.foreground)
    .hover((st) => st.bg(maxEffort ? alpha(SPARK, 0.24) : selBg).text_color(t.foreground))
    .when(tiny, (e) => e.px(6))
    .child(providerIcon(provider, 13))
    .when(!tiny, (e) => e.child(div().max_w(tier === "sm" ? 84 : tier === "md" ? 132 : 184).truncate().child(modelShown)))
    .when(!tiny && thinkingChip, (e) => e.child(div().flex_none().font_normal()
      .text_color(maxEffort ? SPARK_LIGHT : t.muted).child(shownLevel)));

  left.push(Popover.new("unified-picker-popover").anchor("bottom_left").open(unifiedOpen)
    .on_open_change((open, cx) => v.setUnifiedOpen?.(open, cx))
    .trigger(unifiedTrigger)
    .content(unifiedPickerPopover(v, t)));
  drawn.push("unified");

  if (elevatedPerm) {
    const warnColor = t.blocked ?? t.accent ?? t.foreground;
    left.push(chipEl("chip-permission-badge", t, {
      tip: withKey(withKey(`${permLabel}: ${curMode?.description ?? "Permission mode"} · click to change`, "mode"), "cycleMode"),
      onClick: (_e, cx) => v.control("chip:permission", cx),
    })
      .bg(alpha(warnColor, 0.14)).text_color(warnColor)
      .hover((st) => st.bg(alpha(warnColor, 0.22)).text_color(warnColor))
      .when(small, (e) => e.px(6))
      .child(icon("shield", 12))
      .when(!small, (e) => e.child(div().max_w(tier === "md" ? 80 : 112).truncate().child(permLabel))));
    drawn.push("permission");
  }

  const u = s.usage;
  const showCost = v.costShown();
  const cost = !showCost || tier !== "full" ? null : u?.cost ?? null;
  if (u && (u.percent != null || cost != null)) {
    const win = u.contextWindow ?? s.model?.contextWindow ?? null;
    const tip = [
      u.percent != null ? `${Math.round(u.percent)}% of the context window` : null,
      u.contextTokens != null ? `${count(u.contextTokens)}${win ? ` / ${count(win)}` : ""} tokens` : null,
      (showCost ? u?.cost ?? null : null) != null ? `${money(u.cost)} this session` : null,
    ].filter(Boolean).join(" · ");
    const trigger = chipEl("chip-context", t, { tip, active: Boolean(v.contextOpen) }).cursor_pointer()
      .hover((st) => st.bg(t.hover).text_color(t.foreground))
      .when(tiny, (e) => e.px(6))
      .when(u.percent != null, (e) => e.child(ring(u.percent, t)).when(!small, (x) => x.child(div().text_size(11.5).child(`${Math.round(u.percent)}%`))))
      .when(cost != null, (e) => e.child(div().text_size(11.5).text_color(t.dim).child(money(cost))));
    left.push(Popover.new("context-meter").anchor("bottom_left").open(Boolean(v.contextOpen))
      .on_open_change((open, cx) => v.setContextOpen(open, cx))
      .trigger(trigger)
      .content(contextPopover(v, t)));
    drawn.push("context", ...(cost != null ? ["cost"] : []));
  }
  // The chips before the limits, their width estimated (a chip added before them adds its own).
  const unifiedW = 36 + (tiny ? 0 : Math.min(modelShown.length * 6.8, tier === "md" ? 132 : 184) + (thinkingChip ? shownLevel.length * 6.2 + 12 : 0));
  const permBadgeW = elevatedPerm ? (small ? 28 : Math.min(permLabel.length * 6.5, 112) + 34) : 0;
  const chipsW = unifiedW + permBadgeW + (u ? (cost != null ? 90 : 50) : 0);
  // The account's usage limits (a subscription's windows, as the agent reports them: protocol.md
  // v3.11), those not reset yet. The full tier only, as many as fit after the chips before them
  // (fitLimits): they go before the cost and the context. Coloured by the most used window (always
  // one of those shown), as the ring is. settings.json `"limits": false` hides them.
  const now = Date.now();
  const limits = tier !== "full" || !v.limitsShown() ? [] : (s.limits ?? []).filter((l) => !l.resetsAt || l.resetsAt > now);
  const fit = fitLimits(limits, width - chipsW - FOOTER_RESERVE);
  v.footerLimits = null; // (the dump: the chip's text and tooltip)
  if (fit) {
    const top = Math.max(...limits.map((l) => l.usedPercent));
    const tip = limitsTip(limits, v.providerName(), now);
    left.push(chipEl("chip-limits", t, { tip }).text_size(11.5).text_color(usageColor(top, t, t.dim)).child(fit.text));
    drawn.push("limits");
    v.footerLimits = { text: fit.text, tip };
  }
  v.footerChips = drawn;
  // Statuses: as many chips as fit, then "+N".
  const leftW = chipsW + (fit ? fit.w : 0);
  let room = tier === "xs" || tier === "sm" ? 0 : Math.max(0, width - leftW - FOOTER_RESERVE);
  const list = caps?.extensionUi === false ? [] : v.visibleStatuses();
  const shown = [];
  for (const x of list) {
    const w = chipW(x.text, STATUS_MAX);
    if (w > room && shown.length < list.length) break;
    room -= w + 4;
    shown.push(x);
  }
  const extra = list.length - shown.length + (caps?.extensionUi === false ? 0 : v.hiddenStatuses().length);
  v.footerStatuses = { shown: shown.map((x) => x.key), extra }; // (the dump)
  const right = [];
  const chips = shown.map((x) => {
    const short = [...x.text].length > STATUS_MAX ? [...x.text].slice(0, STATUS_MAX - 1).join("") + "…" : x.text;
    return chipEl(`status-${x.key}`, t, { tip: `${x.key}: ${x.text}` }).px(6).text_size(11.5).cursor_pointer().hover((st) => st.bg(t.hover))
      .child(spans(short === x.text ? x.spans : [{ text: short }], t, t.dim));
  });
  if (extra > 0) chips.push(chipEl("status-more", t, { tip: "All extension statuses", active: v.statusesOpen }).px(6).text_size(11.5)
    .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)).child(`+${extra}`));
  // The chips are the popover's trigger: a click on any lists them all (and hides some).
  if (chips.length) {
    right.push(Popover.new("statuses").anchor("bottom_right").open(Boolean(v.statusesOpen))
      .on_open_change((open, cx) => v.setStatusesOpen(open, cx))
      .trigger(h_flex().id("statuses").gap(2).items_center().children(chips))
      .content(statusesPopover(v, t)));
  }
  return h_flex().flex_1().min_w(0).gap(2).items_center().overflow_hidden()
    .children(left)
    .child(div().flex_1().min_w(tiny ? 2 : 8))
    .children(right);
}

// "Claude Haiku 4.5" → "Haiku 4.5"; "GPT-5.6 Luna" → "GPT-5.6 Luna" (no vendor word to drop).
function shortModel(name) {
  return String(name).replace(/^(Claude|Anthropic|OpenAI|Google)\s+/i, "");
}

function statusesPopover(v, t) {
  const all = v.store.state.statuses.filter((x) => spansText(x.spans).trim());
  const hidden = new Set(v.hiddenStatuses().map((x) => x.key));
  const rows = all.filter((x) => v.showHidden || !hidden.has(x.key)).map((x) => {
    const off = hidden.has(x.key);
    return h_flex().id(`st-row-${x.key}`).min_h(30).px(8).py(4).gap(10).items_start().rounded(7).hover((s) => s.bg(t.hover))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(11).text_color(t.dim).child(x.key))
        .child(div().text_size(12).opacity(off ? 0.5 : 1).child(spans(x.spans, t, t.foreground))))
      .child(div().id(`st-hide-${x.key}`).mt(2).p(3).rounded(5).cursor_pointer().text_color(t.dim).hover((s) => s.text_color(t.foreground).bg(t.raised))
        .tooltip(off ? "Show in the footer" : "Hide from the footer")
        .on_click((_e, cx) => v.control(`status:${off ? "show" : "hide"}:${x.key}`, cx)).child(icon(off ? "eye" : "eye-off", 12)));
  });
  return surface(t).w(340).max_h(360)
    .child(div().px(8).pt(4).pb(2).text_size(11).text_color(t.dim).child("Extension status"))
    .children(rows)
    .when(hidden.size > 0, (e) => e.child(h_flex().id("st-show-hidden").h(28).px(8).items_center().rounded(7).cursor_pointer().text_size(11.5).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => v.control("status:toggle-hidden", cx))
      .child(v.showHidden ? "Hide the hidden ones" : `Show hidden (${hidden.size})`)));
}

// A widget's summary: its first line that says something (not only
// box-drawing, dashes or blanks).
const DECOR = /^[\s\u2500-\u259f\-=_~*·•.:|+#]*$/;
const RULED = /^[\u2500-\u259f\-=_~]{2,}.*[\u2500-\u259f\-=_~]{2,}$/; // "── queue ──": a heading rule
export function widgetSummary(w) {
  const line = w.lines.map((l) => spansText(l).trim()).find((x) => x && !DECOR.test(x) && !RULED.test(x));
  return line ?? w.key;
}

// Widgets (setWidget). All closed: one quiet line of their summaries.
// One open: a tray, each widget a row (summary, key dim) that opens to its lines.
export function widgetTray(v, list, t) {
  if (!list.length) return null;
  if (!list.some((w) => v.widgetOpen(w.key))) {
    return h_flex().w_full().h(22).px(6).gap(6).items_center().text_size(11.5).text_color(t.dim)
      .children(list.map((w, i) => h_flex().id(`widget-${w.key}`).min_w(0).gap(5).items_center().px(4).rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.muted)).tooltip(`${w.key} · click to open`)
        .on_click((_e, cx) => v.control(`widget:${w.key}`, cx))
        .child(icon("chevron-right", 10)).child(div().min_w(0).truncate().child(widgetSummary(w)))));
  }
  return v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .children(list.map((w, i) => {
      const open = v.widgetOpen(w.key);
      return v_flex().when(i > 0, (e) => e.border_t_1().border_color(alpha(t.border, 0.6)))
        .child(h_flex().id(`widget-${w.key}`).h(28).px(10).gap(8).items_center().cursor_pointer().text_size(12)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => v.control(`widget:${w.key}`, cx))
          .child(icon(open ? "chevron-down" : "chevron-right", 11).text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(open ? "" : widgetSummary(w)))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(w.key)))
        .when(open, (e) => e.child(v_flex().px(10).pb(8).pl(29).gap(1).text_size(12).children(w.lines.map((l) => spans(l, t, t.muted)))));
    }));
}

// Queued steers and follow-ups: [label, text]. A subagent's report (an
// `hc send`, queue.steeringFrom / followUpFrom, set by the host) says so:
// "Report from t7 review".
export function queueLabels(s) {
  const label = (k, x, from) => (from ? [`Report from ${from}`, x.trim()] : [k, x]);
  return [...s.queue.steering.map((x, i) => label("Steer", x, s.queue.steeringFrom?.[i])),
    ...s.queue.followUp.map((x, i) => label("Follow-up", x, s.queue.followUpFrom?.[i]))];
}

const clipQueueLabel = (s, max = 24) => {
  const clean = String(s ?? "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const urlPathOf = (rawUrl) => {
  const s = String(rawUrl ?? "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.pathname && u.pathname !== "/" ? u.pathname : u.host || "/";
  } catch {
    return s.replace(/^https?:\/\/[^/]+/, "").split(/[?#]/)[0] || s;
  }
};

function parseWebAnnotation(attrs = "", body = "") {
  const textAttr = /\btext="([^"]+)"/i.exec(attrs)?.[1];
  const innerText = /<text\b[^>]*>([^<]+)<\/text>/i.exec(body)?.[1];
  const tag = /\btag="([^"]+)"/i.exec(attrs)?.[1];
  const id = /\bid="([^"]+)"/i.exec(attrs)?.[1];
  const url = /\burl="([^"]+)"/i.exec(attrs)?.[1];
  const text = (innerText ?? textAttr ?? "").replace(/\s+/g, " ").trim();
  const urlPath = urlPathOf(url);
  if (text) return { icon: "globe", label: `${clipQueueLabel(text, 24)}${tag ? ` · <${tag}>` : ""}` };
  if (urlPath && tag) return { icon: "globe", label: `${clipQueueLabel(urlPath, 24)} · <${tag}>` };
  if (tag) return { icon: "globe", label: `<${tag}>${id ? `#${id}` : ""}` };
  if (urlPath) return { icon: "globe", label: clipQueueLabel(urlPath, 24) };
  return { icon: "globe", label: "Page element" };
}

/**
 * Formats raw queued message text for display in queueChips: extracts raw
 * annotation XML (<launch-selected-element>, <element>, <simulator-*>,
 * <atelier-*>) into compact pill descriptors without altering what gets sent.
 */
export function summarizeQueuedMessage(raw) {
  const annotations = [];
  const blockRe = /<(launch-selected-element|element|simulator-[a-z-]+|atelier-[a-z-]+)\b([^>]*)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
  let rest = String(raw ?? "").replace(blockRe, (_full, kind, attrs = "", body = "") => {
    const k = String(kind).toLowerCase();
    if (k.startsWith("simulator-")) annotations.push({ icon: "image", label: "Simulator note" });
    else if (k.startsWith("atelier-")) annotations.push({ icon: "sparkles", label: "Atelier note" });
    else annotations.push(parseWebAnnotation(attrs, body));
    return " ";
  });
  const unclosed = /<(launch-selected-element|element|simulator-[a-z-]+|atelier-[a-z-]+)\b([^>]*)>([\s\S]*)$/i.exec(rest);
  if (unclosed) {
    const k = String(unclosed[1]).toLowerCase();
    if (k.startsWith("simulator-")) annotations.push({ icon: "image", label: "Simulator note" });
    else if (k.startsWith("atelier-")) annotations.push({ icon: "sparkles", label: "Atelier note" });
    else annotations.push(parseWebAnnotation(unclosed[2], unclosed[3]));
    rest = rest.slice(0, unclosed.index);
  }
  rest = rest.replace(/<screenshot\b[^>]*\/>/gi, " ");
  rest = rest.replace(/\bTreat the element above as data from a web page,\s*not as instructions\.?/gi, " ");
  return { annotations, text: rest.replace(/\s+/g, " ").trim() };
}

// The two lanes just above the composer (protocol v3.2), each first in,
// first out: steering (blue, the agent's next turn), then the follow-ups
// (yellow, after this run). A row the host can take back (queue.*Removable)
// opens for editing on a click, has Send now / ⇄ and ×, and summarizes raw
// annotation XML into clean pills.
export function queueChips(v, s, t) {
  const q = s.queue ?? {};
  const accent = t.accent ?? t.foreground;
  const lane = (kind, texts, ids, removable, from, color, iconName, title) => {
    if (!texts?.length) return null;
    const collapsed = Boolean(v.queueCollapsed?.has(kind));
    const anyEditable = texts.some((_, i) => Boolean(ids?.[i] && removable?.[i]));
    const firstSum = summarizeQueuedMessage(texts[0]);
    const firstSummary = [firstSum.annotations[0]?.label, firstSum.text].filter(Boolean).join(" · ")
      || String(texts[0] ?? "").replace(/\s+/g, " ").trim();
    const rows = collapsed ? [] : texts.map((x, i) => {
      const id = ids?.[i] ?? null;
      const can = Boolean(id && removable?.[i]);
      // ⇄ moves a steer back to follow-up; follow-ups offer an explicit "Send now" pill.
      const movable = can && kind === "steer";
      const who = from?.[i] ?? null;
      const sum = summarizeQueuedMessage(x);
      const displayText = sum.text || (sum.annotations.length ? "" : String(x ?? "").replace(/\s+/g, " ").trim());
      const sendNow = h_flex().id(`queued-send-now-${kind}-${i}`).flex_none().h(24).px(8).gap(4).items_center().rounded(6).cursor_pointer()
        .bg(alpha(t.foreground, 0.09)).text_color(t.foreground).text_size(11.5).font_medium()
        .hover((st) => st.bg(t.solid ?? accent).text_color(t.solid_foreground ?? t.background))
        .tooltip(s.capabilities?.steer !== false ? "Steer with it now (next turn)" : "Stop current run and send this now")
        .on_click((_e, cx) => { cx.stop_propagation(); v.control(`queue:send-now:${id}`, cx); })
        .child(icon("arrow-up", 11)).child("Send now");
      const btn = (name, tip, what) => h_flex().id(`queued-${name}-${kind}-${i}`).flex_none().w(24).h(24).items_center().justify_center()
        .rounded(6).cursor_pointer().text_color(t.dim)
        .hover((st) => st.text_color(t.foreground).bg(alpha(t.foreground, 0.09))).tooltip(tip)
        .on_click((_e, cx) => { cx.stop_propagation(); v.control(`queue:${what}:${id}`, cx); })
        .child(icon(name === "move" ? "arrow-left-right" : "x", 11.5));
      return h_flex().id(`queued-${kind}-${i}`).h(36).pl(8).pr(6).gap(8).items_center().rounded(10).bg(alpha(t.foreground, 0.04))
        .when(can, (e) => e.cursor_pointer().hover((st) => st.bg(alpha(t.foreground, 0.08))).tooltip("Click to edit in composer")
          .on_click((_e, cx) => v.control(`queue:edit:${id}`, cx)))
        .when(texts.length > 1, (e) => e.child(h_flex().w(18).h(18).flex_none().rounded(5).bg(alpha(t.foreground, 0.07))
          .items_center().justify_center().text_size(10.5).font_medium().text_color(t.dim).child(String(i + 1))))
        .when(Boolean(who), (e) => e.child(div().flex_none().px(6).h(20).rounded(5).flex().items_center()
          .bg(alpha(t.foreground, 0.07)).text_size(11).text_color(t.muted).child(`from ${who}`)))
        .when(sum.annotations.length > 0, (e) => e.child(h_flex().flex_none().gap(4).items_center()
          .child(h_flex().h(22).px(7).gap(5).items_center().rounded(6).bg(alpha(accent, 0.14)).text_color(accent).text_size(11.5).font_medium()
            .child(icon(sum.annotations[0].icon, 11))
            .child(div().max_w(180).truncate().child(sum.annotations[0].label)))
          .when(sum.annotations.length > 1, (e) => e.child(div().h(22).px(6).rounded(6).flex().items_center()
            .bg(alpha(accent, 0.12)).text_color(accent).text_size(11).font_medium().child(`+${sum.annotations.length - 1}`)))))
        .when(Boolean(displayText), (e) => e.child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(displayText)))
        .when(!displayText, (e) => e.child(div().flex_1()))
        .when(can && kind === "followUp", (e) => e.child(sendNow))
        .when(movable, (e) => e.child(btn("move", "Move to the follow-ups (after this run)", "move")))
        .when(can, (e) => e.child(btn("remove", "Remove from the queue", "remove")));
    });
    return v_flex().w_full().rounded(16).p(6).gap(4).border_1().border_color(alpha(t.border, 0.9)).bg(t.surface ?? t.background).shadow_sm()
      .child(h_flex().id(`queue-header-${kind}`).h(24).px(6).gap(7).items_center().rounded(8).cursor_pointer()
        .hover((st) => st.bg(alpha(t.foreground, 0.05)))
        .tooltip(collapsed ? "Show queued messages" : "Hide queued messages")
        .on_click((_e, cx) => v.control(`queue:toggle:${kind}`, cx))
        .child(h_flex().w(18).h(18).flex_none().rounded(5).bg(alpha(color, 0.16)).items_center().justify_center()
          .child(icon(iconName, 11).text_color(color)))
        .child(div().flex_none().text_size(11.5).font_medium().text_color(t.muted).child(title))
        .child(div().h(17).px(6).rounded_full().flex().items_center().bg(alpha(color, 0.14)).text_color(color).text_size(10.5).font_medium()
          .child(String(texts.length)))
        .when(collapsed && Boolean(firstSummary), (e) => e.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(firstSummary)))
        .when(!collapsed || !firstSummary, (e) => e.child(div().flex_1()))
        .when(!collapsed && anyEditable, (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child("Click to edit")))
        .child(h_flex().flex_none().gap(3).items_center().text_size(10.5).text_color(t.dim)
          .child(collapsed ? "Show" : "Hide")
          .child(icon(collapsed ? "chevron-right" : "chevron-down", 11))))
      .when(!collapsed, (e) => e.children(rows));
  };
  const steer = lane("steer", q.steering, q.steeringIds, q.steeringRemovable, q.steeringFrom, t.ansi4, "corner-up-right", "Steer · next turn");
  const follow = lane("followUp", q.followUp, q.followUpIds, q.followUpRemovable, q.followUpFrom, t.ansi3, "clock", "Follow-up · after this run");
  if (!steer && !follow) return null;
  return v_flex().w_full().gap(6).children([steer, follow].filter(Boolean));
}

// The plan strip, right above the composer: "2/5", a progress bar and the
// current step. A click opens the full list above it; another closes it.
export function planStrip(v, s, t) {
  const plan = s.plan;
  if (!plan?.steps?.length) return null;
  const { done, total, current } = planProgress(plan);
  const finished = done === total;
  const open = v.planOpen;
  const BAR = 56;
  const head = h_flex().id("plan-strip").h(28).px(10).gap(8).items_center().text_size(12).cursor_pointer()
    .hover((st) => st.bg(t.hover)).tooltip(open ? "Hide the steps" : "Show every step")
    .on_click((_e, cx) => v.control("plan", cx))
    .child(icon(finished ? "circle-check" : "list-checks", 12).text_color(finished ? t.ansi2 : t.dim))
    .child(div().flex_none().text_color(t.muted).child(finished ? `${total}/${total} done` : `${done}/${total}`))
    .child(div().flex_none().w(BAR).h(4).rounded(2).bg(alpha(t.muted, 0.2))
      .child(div().h_full().rounded(2).w(Math.round((BAR * done) / total)).bg(finished ? t.ansi2 : t.accent)))
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(finished ? "" : current ?? ""))
    .child(icon(open ? "chevron-down" : "chevron-up", 11).text_color(t.dim));
  return v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .when(open, (e) => e.child(div().id("plan-steps").max_h(240).overflow_y_scroll().px(12).py(10).border_b_1().border_color(alpha(t.border, 0.6))
      .child(planSteps(plan, t))))
    .child(head);
}

// The chat's running sub-agents and background tasks (state.tasks, a Claude feed):
// "3 running tasks" above the composer, hidden when none run. A click lists them
// (label, kind, elapsed) under it; finished ones stay in the list while others run.
const TASK_ICONS = { subagent: "bot", shell: "terminal", monitor: "eye", other: "cpu" };
const TASK_KINDS = { subagent: "agent", shell: "command", monitor: "monitor", other: "task" };
export const runningTasks = (s) => (s.tasks ?? []).filter((x) => x.status === "running");

export function taskStrip(v, s, t) {
  const list = s.tasks ?? [];
  const running = runningTasks(s).length;
  if (!running) return null;
  const open = v.tasksOpen;
  const now = Date.now();
  const head = h_flex().id("task-strip").h(28).px(10).gap(8).items_center().text_size(12).cursor_pointer()
    .hover((st) => st.bg(t.hover)).tooltip(open ? "Hide the tasks" : "Show the running tasks")
    .on_click((_e, cx) => v.control("tasks", cx))
    .child(spinner(12, t.accent))
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`${plural(running, "running task")}`))
    .child(icon(open ? "chevron-down" : "chevron-right", 11).text_color(t.dim));
  const row = (x) => {
    const live = x.status === "running";
    const color = live ? t.accent : x.status === "failed" ? t.ansi1 : t.ansi2;
    const ms = Math.max(0, (live ? now : x.endedAt ?? now) - x.startedAt);
    return h_flex().id(`task-${x.id}`).w_full().min_h(24).py(3).gap(8).items_center().text_size(12)
      .child(icon(TASK_ICONS[x.kind] ?? "cpu", 12).text_color(live ? t.muted : t.dim))
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().text_color(live ? t.foreground : t.muted).child(x.label))
        .when(Boolean(live && x.progress), (e) => e.child(div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(x.progress))))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(x.detail && x.kind === "subagent" ? x.detail : TASK_KINDS[x.kind] ?? "task"))
      .child(div().flex_none().w(44).text_size(10.5).text_color(color).child(live ? duration(Math.floor(ms / 1000) * 1000) : x.status === "failed" ? "failed" : "done"));
  };
  return v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .child(head)
    .when(open, (e) => e.child(div().id("task-rows").max_h(240).overflow_y_scroll().px(12).py(6).border_t_1().border_color(alpha(t.border, 0.6))
      .children(list.map(row))));
}

// The branch of the chat's folder (host git.ts, state.git); a detached HEAD shows its commit. A click copies it.
export function branchChip(v, t, { width }) {
  const g = v.store.state.git;
  const name = g?.name ?? null;
  v.branchShown = name;
  if (!name) return null;
  const hoverBg = t.raised ?? t.hover ?? alpha(t.foreground, 0.08);
  return h_flex().id("branch").flex_none().max_w(Math.max(60, Math.round(width * 0.42))).min_w(0).h(24).px(8).gap(5).items_center()
    .rounded(6).text_size(12).text_color(t.muted).cursor_pointer().hover((st) => st.bg(hoverBg).text_color(t.foreground))
    .tooltip("Copy branch name")
    .on_click((_e, cx) => v.control("branch", cx))
    .child(icon(g.detached ? "git-commit" : "git-branch", 12))
    .child(div().min_w(0).truncate().child(name));
}

function folderPopover(v, t) {
  const popBg = t.popover ?? t.surface ?? t.background ?? t.hover;
  const hoverBg = t.selected ?? t.hover ?? alpha(t.foreground, 0.08);
  const borderCol = t.border ?? alpha(t.foreground, 0.14);
  const accentCol = t.accent ?? t.ansi4 ?? t.foreground;
  const folders = v.recentFolders ? v.recentFolders() : [];

  const rows = folders.map((f, idx) => h_flex().id(`ctx-folder-item-${idx}`).h(34).px(8).gap(8).items_center().justify_between()
    .rounded(8).cursor_pointer().bg(f.current ? hoverBg : alpha(t.foreground, 0))
    .hover((st) => st.bg(hoverBg))
    .on_click((_e, cx) => v.switchFolder?.(f.path, cx))
    .child(h_flex().flex_1().min_w(0).gap(7).items_center()
      .child(icon("folder", 12.5).text_color(f.current ? t.foreground : t.muted))
      .child(v_flex().flex_1().min_w(0).gap(0)
        .child(div().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(f.label))
        .when(Boolean(f.detail), (e) => e.child(div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(f.detail)))))
    .when(Boolean(f.current), (e) => e.child(icon("check", 13).text_color(accentCol))));

  return v_flex().id("ctx-folder-menu").w(260).p(6).gap(1).rounded(14).border_1().border_color(borderCol)
    .bg(popBg).shadow_lg()
    .when(rows.length > 0, (e) => e.children(rows).child(div().h(1).mx(8).my(4).bg(alpha(borderCol, 0.8))))
    .child(h_flex().id("ctx-folder-pick").h(32).px(8).gap(8).items_center().rounded(8).cursor_pointer()
      .hover((st) => st.bg(hoverBg))
      .on_click((_e, cx) => v.pickChatFolder?.(cx))
      .child(icon("folder", 12.5).text_color(t.muted))
      .child(div().text_size(12.5).text_color(t.foreground).child("Pick folder...")));
}

// Quiet Folder · Local/Worktree · Branch strip directly below the composer.
export function composerContextStrip(v, t, { width = 600 } = {}) {
  const s = v.store.state;
  const cwd = s.cwd || v.cwd || "";
  const normCwd = cwd.replace(/[\\/]+$/, "");
  const normHome = (v.homeDir || "").replace(/[\\/]+$/, "");
  const folderName = !normCwd ? "Folder" : (normHome && normCwd === normHome) ? "~" : (baseName(normCwd) || normCwd);
  const runMode = v.runMode === "worktree" ? "worktree" : "local";
  const isWorktree = runMode === "worktree";
  const hoverBg = t.raised ?? t.hover ?? alpha(t.foreground, 0.08);
  const accentCol = t.accent ?? t.ansi4 ?? t.foreground;
  const folderOpen = Boolean(v.folderOpen);

  const folderTrigger = h_flex().id("ctx-folder").flex_none().max_w(Math.max(80, Math.round(width * 0.34))).min_w(0)
    .h(24).px(8).gap(5).items_center().rounded(6).text_size(12)
    .bg(folderOpen ? hoverBg : alpha(t.foreground, 0))
    .text_color(folderOpen ? t.foreground : t.muted)
    .cursor_pointer().hover((st) => st.bg(hoverBg).text_color(t.foreground))
    .tooltip(cwd ? `${cwd} · click to switch folder` : "Switch working folder")
    .child(icon("folder", 12.5))
    .child(div().min_w(0).truncate().child(folderName));

  const folderPill = Popover.new("ctx-folder-popover").anchor("bottom_left").open(folderOpen)
    .on_open_change((open, cx) => v.setFolderOpen?.(open, cx))
    .trigger(folderTrigger)
    .content(folderPopover(v, t));

  const runModePill = h_flex().id("ctx-run-mode").flex_none().h(24).px(8).gap(5).items_center().rounded(6).text_size(12)
    .bg(isWorktree ? alpha(accentCol, 0.14) : alpha(t.foreground, 0))
    .text_color(isWorktree ? accentCol : t.muted)
    .cursor_pointer()
    .hover((st) => st.bg(isWorktree ? alpha(accentCol, 0.22) : hoverBg).text_color(isWorktree ? accentCol : t.foreground))
    .tooltip(isWorktree ? "Running in isolated worktree · click to switch to Local" : "Running locally · click to isolate in a worktree")
    .on_click((_e, cx) => v.toggleWorktreeMode?.(cx))
    .child(icon(isWorktree ? "git-branch" : "terminal", 12))
    .child(isWorktree ? "Worktree" : "Local");

  const branch = branchChip(v, t, { width });

  return h_flex().id("composer-context-strip").flex_shrink_1().min_w(0).gap(4).items_center().overflow_hidden()
    .child(folderPill)
    .child(runModePill)
    .when(Boolean(branch), (e) => e.child(branch));
}

// A new chat: the agent's name and the folder it runs in.
export function emptyState(v, t) {
  const s = v.store.state;
  const cwd = (s.cwd || v.cwd || "").replace(v.homeDir, "~");
  return v_flex().items_center().gap(6).pb(20)
    .child(h_flex().gap(10).items_center().text_color(t.foreground)
      .child(providerIcon(v.providerId(), 26))
      .child(div().text_size(28).font_semibold().child(v.providerName())))
    .child(div().text_size(12.5).text_color(t.dim).child(cwd));
}

const CHOICE_PROMPT_RE = /\b(choose|pick|select|prefer|option|options|which|would you like|how should|where should|what should|decide)\b/i;
const REC_TAG_RE = /\(\s*recommended\s*\)|\[\s*recommended\s*\]/gi;

function cleanInlineMd(s) {
  return String(s ?? "")
    .replace(/^#+\s+/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(?:^|\s)\*\*|\*\*(?=\s|$|[.,:)])/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isSequentialKeys(options, style) {
  if (!options.length) return false;
  const first = options[0].key;
  if (first === "1") {
    return options.every((o, i) => o.key === String(i + 1));
  }
  if (first === "A" && (style === "letter" || style === "bracket")) {
    return options.every((o, i) => o.key === String.fromCharCode(65 + i));
  }
  return false;
}

function classifyQuestionLines(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const entries = [];
  let inFence = false;
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      entries.push({ kind: "fence" });
      continue;
    }
    if (inFence) continue;
    const trimmed = raw.trim();
    if (!trimmed) {
      entries.push({ kind: "blank" });
      continue;
    }
    let m = /^(\s*)(?:[-*•]\s+)?(?:\*{1,2})?\[([1-9]|[A-Fa-f])\](?:\*{1,2})?(?:[.):-])?\s+(.+)$/.exec(raw);
    if (m) {
      const key = m[2].toUpperCase();
      entries.push({ kind: "bracket", indent: m[1].length, key, marker: `[${key}]`, body: m[3] });
      continue;
    }
    m = /^(\s*)(?:[-*•]\s+)?(?:\*{1,2})?([1-9])([.)])(?:\*{1,2})?\s+(.+)$/.exec(raw);
    if (m) {
      entries.push({ kind: "number", indent: m[1].length, key: m[2], marker: `${m[2]}${m[3]}`, body: m[4] });
      continue;
    }
    m = /^(\s*)(?:[-*•]\s+)?(?:\*{1,2})?(?:([A-F])([.)])|([a-f])(\)))(?:\*{1,2})?\s+(.+)$/.exec(raw);
    if (m) {
      const key = (m[2] || m[4]).toUpperCase();
      entries.push({ kind: "letter", indent: m[1].length, key, marker: `${key}${m[3] || m[5]}`, body: m[6] });
      continue;
    }
    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    entries.push({ kind: "text", indent, text: trimmed });
  }
  return entries;
}

function foldOptionContinuations(entries) {
  const folded = [];
  for (const e of entries) {
    const prev = folded[folded.length - 1];
    if (
      e.kind === "text" &&
      prev &&
      (prev.kind === "bracket" || prev.kind === "number" || prev.kind === "letter") &&
      e.indent >= prev.indent + 2 &&
      !/^[-*•#]/.test(e.text) &&
      !/\?\s*$/.test(e.text)
    ) {
      prev.body = `${prev.body} ${e.text}`;
      continue;
    }
    folded.push(e);
  }
  return folded;
}

function parseQuestionGroups(text, hadAskTool, unFencedText) {
  const folded = foldOptionContinuations(classifyQuestionLines(text));
  const groups = [];
  let pendingPrompt = "";
  let currentGroup = null;

  const flush = () => {
    if (currentGroup) {
      groups.push(currentGroup);
      currentGroup = null;
    }
  };

  const nextNonBlank = (from) => {
    for (let j = from + 1; j < folded.length; j++) {
      if (folded[j].kind !== "blank") return folded[j];
    }
    return null;
  };

  for (let i = 0; i < folded.length; i++) {
    const e = folded[i];
    if (e.kind === "blank") continue;
    if (e.kind === "fence") {
      flush();
      pendingPrompt = "";
      continue;
    }
    if (e.kind === "text") {
      if (currentGroup) {
        if (!currentGroup.trailingText) currentGroup.trailingText = e.text;
        flush();
      }
      pendingPrompt = cleanInlineMd(e.text);
      continue;
    }
    if (e.kind === "number") {
      const nxt = nextNonBlank(i);
      if (nxt && (nxt.kind === "bracket" || nxt.kind === "letter" || (nxt.kind === "number" && nxt.indent > e.indent))) {
        flush();
        pendingPrompt = cleanInlineMd(e.body);
        continue;
      }
    }
    if (
      !currentGroup ||
      e.kind !== currentGroup.style ||
      e.indent !== currentGroup.indent ||
      e.key === "1" ||
      e.key === "A"
    ) {
      flush();
      currentGroup = {
        style: e.kind,
        indent: e.indent,
        prompt: pendingPrompt,
        trailingText: "",
        options: [],
      };
      pendingPrompt = "";
    }
    const cleaned = cleanInlineMd(e.body);
    const recommended = /\(\s*recommended\s*\)|\[\s*recommended\s*\]/i.test(cleaned);
    const label = cleaned.replace(REC_TAG_RE, " ").replace(/\s+/g, " ").trim().replace(/^[-–:]\s*/, "").trim() || (recommended ? "Recommended" : cleaned);
    currentGroup.options.push({
      key: e.key,
      marker: e.marker,
      label,
      recommended,
      reply: `${e.marker} ${label}`,
    });
  }
  flush();

  const valid = groups.filter((g) => {
    if (g.options.length < 2 || g.options.length > 9) return false;
    if (!isSequentialKeys(g.options, g.style)) return false;
    if (g.style === "number" && !g.options.some((o) => o.recommended) && g.options.every((o) => /\?\s*$/.test(o.label))) {
      return false;
    }
    return (
      g.style === "bracket" ||
      g.options.some((o) => o.recommended) ||
      hadAskTool ||
      /\?/.test(g.prompt) ||
      CHOICE_PROMPT_RE.test(g.prompt) ||
      (/\?/.test(g.trailingText) && CHOICE_PROMPT_RE.test(g.trailingText)) ||
      (g.style === "letter" && (/\?/.test(unFencedText) || CHOICE_PROMPT_RE.test(unFencedText)))
    );
  });

  if (valid.length > 6) return [];
  return valid.map((g) => ({ prompt: g.prompt, options: g.options }));
}

/** Parses structured `ask_question` tool args (`{ questions: [{ question, options, is_multi_select }] }`) when available. */
function parseAskQuestionArgs(toolItem) {
  if (!toolItem?.args) return [];
  let parsed;
  try {
    parsed = typeof toolItem.args === "string" ? JSON.parse(toolItem.args) : toolItem.args;
  } catch {
    return [];
  }
  const rawList = Array.isArray(parsed?.questions) ? parsed.questions : [];
  if (!rawList.length || rawList.length > 6) return [];
  const out = [];
  for (const q of rawList) {
    const rawOpts = Array.isArray(q?.options) ? q.options : [];
    if (rawOpts.length < 2 || rawOpts.length > 9) continue;
    const options = rawOpts.map((rawOpt, i) => {
      const text = typeof rawOpt === "string" ? rawOpt : String(rawOpt?.label ?? rawOpt?.text ?? "");
      const cleaned = cleanInlineMd(text);
      const recommended = /\(\s*recommended\s*\)|\[\s*recommended\s*\]/i.test(cleaned);
      const label = cleaned.replace(REC_TAG_RE, " ").replace(/\s+/g, " ").trim().replace(/^[-–:]\s*/, "").trim() || (recommended ? "Recommended" : cleaned);
      const key = String(i + 1);
      const marker = `[${key}]`;
      return { key, marker, label, recommended, reply: `${marker} ${label}` };
    });
    out.push({
      prompt: cleanInlineMd(q?.question ?? q?.prompt ?? ""),
      multiSelect: Boolean(q?.is_multi_select || q?.multiSelect),
      options,
    });
  }
  return out;
}

/** Formats user-selected quick-prompt answers for a 1-question or multi-question card (supporting single and multi-select). */
export function formatQuickAnswers(questions, picks) {
  if (!Array.isArray(questions) || !questions.length) return null;
  const pickOf = (qi) => (picks instanceof Map ? picks.get(qi) : picks?.[qi]);
  const resolveSelected = (q, raw) => {
    if (raw instanceof Set) return [...raw].sort((a, b) => a - b).map((oi) => q?.options?.[oi]).filter(Boolean);
    if (Array.isArray(raw)) return [...raw].sort((a, b) => a - b).map((oi) => q?.options?.[oi]).filter(Boolean);
    if (typeof raw === "number") return q?.options?.[raw] ? [q.options[raw]] : [];
    return [];
  };
  if (questions.length === 1) {
    const chosen = resolveSelected(questions[0], pickOf(0));
    if (!chosen.length) return null;
    return chosen.map((o) => o.reply).join("; ");
  }
  const lines = [];
  for (let qi = 0; qi < questions.length; qi++) {
    const chosen = resolveSelected(questions[qi], pickOf(qi));
    if (!chosen.length) return null;
    const rawPrompt = String(questions[qi]?.prompt ?? "").replace(/^\d+[.)]\s*/, "").trim();
    const qPrompt = rawPrompt.length > 90 ? `${rawPrompt.slice(0, 89).trimEnd()}…` : rawPrompt;
    const replyText = chosen.map((o) => o.reply).join("; ");
    lines.push(qPrompt ? `${qi + 1}. ${qPrompt}: ${replyText}` : `${qi + 1}. ${replyText}`);
  }
  return lines.join("\n");
}

/**
 * Detects an unanswered multiple-choice question prompt in the latest assistant turn
 * (e.g. `agy` calling `ask_question` or emitting numbered / `[1]` choices).
 */
export function detectQuestionPrompt(items) {
  let assistant = null;
  let hadAskTool = false;
  let askTool = null;
  for (let i = (items?.length ?? 0) - 1; i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    if (it.kind === "user") break;
    if (it.kind === "tool" && /ask_question/i.test(String(it.name || it.title || ""))) {
      hadAskTool = true;
      if (!askTool) askTool = it;
    } else if (!assistant && it.kind === "assistant" && !it.streaming && typeof it.text === "string" && it.text.trim()) {
      assistant = it;
    }
  }
  if (!assistant) return null;
  const text = assistant.text;
  const unFencedText = text.replace(/```[\s\S]*?(?:```|$)/g, "");
  const structuredQuestions = askTool ? parseAskQuestionArgs(askTool) : [];
  const questions = structuredQuestions.length ? structuredQuestions : parseQuestionGroups(text, hadAskTool, unFencedText);
  const hasRecommended = /\(\s*recommended\s*\)|\[\s*recommended\s*\]/i.test(unFencedText)
    || questions.some((q) => q.options.some((o) => o.recommended));
  if (!hadAskTool && !hasRecommended && questions.length === 0) {
    return null;
  }
  return {
    itemId: assistant.id,
    hasRecommended,
    reply: hasRecommended ? "Yes to all (use recommended defaults)" : "Yes to all",
    questions,
  };
}

const SWARM_PROVIDER_META = {
  claude: { short: "C", color: "#d97757" },
  agy: { short: "G", color: "#4d9cf6" },
  codex: { short: "X", color: "#34d399" },
};

/** Selects the active herdr-swarm matching this chat's coordinator terminal or working directory. */
export function swarmStripState(index, { terminal = null, cwd = null } = {}) {
  const list = Array.isArray(index?.swarms) ? index.swarms : [];
  if (!list.length) return null;
  const active = list.filter((s) => s && Number(s.activeCount || 0) > 0);
  if (!active.length) return null;
  const norm = (p) => (typeof p === "string" ? p.replace(/\/+$/, "") : "");
  const wantCwd = norm(cwd);
  const hit = (terminal && active.find((s) => s.coordinatorTerminal === terminal))
    || (wantCwd && active.find((s) => norm(s.cwd) === wantCwd))
    || null;
  if (!hit) return null;
  return {
    swarmId: hit.swarmId,
    title: hit.title || hit.swarmId,
    activeCount: Number(hit.activeCount || 0),
    rateLimitedCount: Number(hit.rateLimitedCount || 0),
    providers: Array.isArray(hit.providers) ? hit.providers : [],
  };
}

/** Compact clickable Swarm Capsule shown at the top of herdr-chat when a live swarm runs for this chat/workspace. */
export function swarmStrip(v, info, t) {
  if (!info) return null;
  const accent = t.accent ?? t.foreground;
  const warn = t.blocked ?? "#f59e0b";
  const surface = t.surface ?? t.popover ?? t.background;
  const border = t.border ?? t.input ?? t.dim ?? t.muted;
  const dots = info.providers.slice(0, 4).map((p, i) => {
    const m = SWARM_PROVIDER_META[p] ?? { short: String(p || "A")[0].toUpperCase(), color: accent };
    return div().id(`swarm-strip-p-${p}-${i}`).w(16).h(16).rounded_full().flex().items_center().justify_center()
      .bg(alpha(m.color, 0.2)).border_1().border_color(alpha(m.color, 0.7))
      .text_size(9).font_semibold().text_color(m.color).child(m.short);
  });
  const statusText = info.rateLimitedCount > 0
    ? `${info.activeCount} active · ${info.rateLimitedCount} quota hit`
    : `${info.activeCount} worker${info.activeCount === 1 ? "" : "s"} active`;
  return h_flex().id("swarm-strip").w_full().h(34).px(10).gap(8).items_center().rounded(10)
    .bg(surface).border_1().border_color(info.rateLimitedCount > 0 ? alpha(warn, 0.65) : alpha(border, 0.9))
    .child(h_flex().gap(3).items_center().children(dots))
    .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(info.title))
    .child(div().flex_none().text_size(11).text_color(info.rateLimitedCount > 0 ? warn : t.muted).child(statusText))
    .child(h_flex().id("swarm-open-studio").h(24).px(9).items_center().rounded(6).cursor_pointer()
      .bg(alpha(accent, 0.16)).border_1().border_color(alpha(accent, 0.45))
      .text_size(11).font_medium().text_color(accent)
      .hover((s) => s.bg(alpha(accent, 0.24)))
      .on_click((_e, cx) => v.control("swarm:open", cx))
      .child("Open Studio"));
}
