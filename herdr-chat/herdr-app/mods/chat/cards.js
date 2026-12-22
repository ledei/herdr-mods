// Timeline rows → elements: user bubbles, assistant prose and rich blocks,
// thinking, tool cards (bash, read, edit diff, write, search, generic),
// work groups, notices, the turn footer, the hover action row and the live
// activity line (visual-v2.md §2, §3, §5, §6).
//
// `c` is the render context from main.js: theme `t`, `mono`, sets/maps of
// UI state (`expanded`, `full`), the column width `colW`, and the actions
// (toggle, more, copy, copied, enlarge, svgSize, openFile, openLink, editResend,
// hover, setHover, svgHover, setSvgHover, groupOpen, modelName, now), and
// traceThumb, debug only: the box each thumbnail is drawn at (the dump's thumbsSeen);
// traceActions, debug only: the buttons the hovered message shows (the dump's hoverActions).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { absTime, alpha, baseName, count, duration, fileChip, icon, money, plural, relTime, shortPath, skillsOf, spinner, thumbnail, typedText } from "./util.js";
import { blocks, copyButton, diffView, markdown, outputTail, prose, textDiff } from "./rich.js";
import { cardLive, defaultOpen, groupCards, groupSummary } from "./rows.js";
import { SPACE } from "./space.js";

const secsSince = (ts, c) => Math.max(0, Math.floor((c.now - ts) / 1000));

function mono(text, c, color, size = 12) {
  return div().font_family(c.mono).text_size(size).line_height("18px").text_color(color ?? c.t.muted).child(text);
}

const asLines = (text) => (text ?? "").replace(/\n$/, "").split("\n").map((l) => [{ text: l }]);

// A row of the timeline (rows.js) → its element, before the column wrapper.
// Rows carry no vertical padding of their own: `r.gap` (space.js) is the
// space above each one.
export function row(r, c) {
  return div().pt(r.gap ?? 0).child(rowBody(r, c));
}

function rowBody(r, c) {
  if (r.kind === "group") return group(r, c);
  if (r.kind === "footer") return actions(null, r.footer, c);
  if (r.kind === "activity") return activity(c);
  return item(r.item, c, r.footer, r.slot);
}

// `slot`: an answer that ends its turn keeps its actions and footer in a row
// under it (inside the turn gap); otherwise they show over its last line on hover.
export function item(it, c, footer, slot = true) {
  switch (it.kind) {
    case "user": return user(it, c);
    case "assistant": return assistant(it, c, footer, slot);
    case "thinking": return thinking(it, c);
    case "tool": return tool(it, c);
    case "notice": return notice(it, c);
    case "custom": return custom(it, c);
    case "plan": return plan(it, c);
    default: return div().text_color(c.t.dim).child(`(${it.kind})`);
  }
}

// Thumbnails of image files within 320 × 320 and 60 % of the column, never
// enlarged; a click enlarges. `sizes`: each file's pixel size from the host
// (protocol.md v3.7), so the row has its final height in its first frame.
// Without one (an older host), a 16:10 box. A file image() can't show
// (outside the app home) is a named chip.
function images(paths, sizes, owner, c) {
  if (!paths?.length) return null;
  const maxW = Math.min(320, c.colW * 0.6);
  const numbered = paths.length > 1;
  return h_flex().gap(8).flex_wrap().children(paths.map((path, i) => {
    const size = sizes?.[i] ?? null;
    const k = size && Math.min(1, maxW / size.w, 320 / size.h);
    const [w, h] = (size ? [size.w * k, size.h * k] : [maxW, (maxW * 10) / 16]).map((v) => Math.max(1, Math.round(v)));
    const el = thumbnail(`img-${owner}-${i}`, { path, size }, w, h, c)
      ?? fileChip(`img-${owner}-${i}`, baseName(path), c.t).cursor_pointer().on_click((_e, cx) => c.enlarge(path, size, cx));
    if (!numbered) return el;
    return div().relative().flex_none().child(el)
      .child(h_flex().absolute().top(6).left(6).h(18).min_w(18).px(5).rounded(5)
        .items_center().justify_center()
        .bg(alpha(c.t.background, 0.82)).border_1().border_color(alpha(c.t.border ?? c.t.foreground, 0.35))
        .text_size(10.5).font_semibold().text_color(c.t.foreground).child(String(i + 1)));
  }));
}

// Under a message: when it was, copy, and edit and resend (the person's own messages only:
// not a report card, another agent's). Fades in on hover; the run's footer, when given, stays.
function actions(it, footer, c, { align = "start", text } = {}) {
  const t = c.t;
  const on = it && c.hover === it.id;
  const editable = it?.kind === "user" && !it.from;
  const pinnable = Boolean(c.canPin && it && (it.kind === "user" || it.kind === "assistant"));
  const pinned = pinnable && c.pinned.has(it.id);
  if (on) c.traceActions(it.id, [...(editable ? ["copy", "edit"] : ["copy"]), ...(pinnable ? ["pin"] : [])]);
  const btn = (id, ic, tip, fn) => h_flex().id(id).h(22).w(24).items_center().justify_center().rounded(6).cursor_pointer()
    .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(fn).child(icon(ic, 12.5));
  const acts = it ? h_flex().gap(2).items_center().opacity(on ? 1 : 0).transition("opacity", { duration: 120, easing: "ease-out" })
    .child(div().id(`ts-${it.id}`).px(4).text_size(11).text_color(t.dim).tooltip(absTime(it.ts)).child(relTime(it.ts, c.now)))
    .when(on, (e) => e.child(copyButton(`msg:${it.id}`, text ?? it.text ?? "", c, { size: 12.5 }))
      .when(pinnable, (x) => x.child(btn(`pin-${it.id}`, "pin", pinned ? "Unpin" : "Pin to the Pinned card", (_e, cx) => c.pin(it, cx))
        .when(pinned, (b) => b.text_color(t.foreground))))
      .when(editable, (x) => x.child(btn(`edit-${it.id}`, "pencil", "Edit and resend", (_e, cx) => c.editResend(it, cx)))))
    : null;
  let foot = null;
  if (footer) {
    const parts = [];
    if (footer.model) parts.push(c.modelName(footer.model));
    if (footer.ms) parts.push(duration(footer.ms));
    if (footer.output) parts.push(`${count(footer.output)} tok`);
    if (footer.cost != null && c.showCost !== false) parts.push(money(footer.cost));
    const tip = [`in ${count(footer.input)} · out ${count(footer.output)}`, footer.cache ? `cache ${count(footer.cache)}` : null]
      .filter(Boolean).join(" · ");
    foot = div().id(`foot-${it?.id ?? "run"}`).text_size(11).text_color(t.dim).tooltip(tip).child(parts.join(" · "));
  }
  return h_flex().h(SPACE.slot).gap(8).items_center().when(align === "end", (e) => e.justify_end())
    .children(foot ? [foot] : []).children(acts ? [acts] : []);
}

function hoverable(el, it, c) {
  return el.id(`msg-${it.id}`).on_hover((h, cx) => c.setHover(it.id, h, cx));
}

const unescapeEntities = (s) => String(s ?? "")
  .replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'");

const clipAnn = (s, max = 48) => {
  const clean = unescapeEntities(s).replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const urlPathOf = (rawUrl) => {
  const s = unescapeEntities(rawUrl).trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.pathname && u.pathname !== "/" ? u.pathname : u.host || "/";
  } catch {
    return s.replace(/^https?:\/\/[^/]+/, "").split(/[?#]/)[0] || s;
  }
};

function describeXmlAnnotation(kind, attrs = "", inner = "", raw = "") {
  const k = String(kind ?? "").toLowerCase();
  if (k.startsWith("atelier-")) {
    const canvas = /\bcanvas="([^"]+)"/i.exec(attrs)?.[1];
    return {
      kind: "atelier",
      icon: "sparkles",
      title: clipAnn(canvas || "Atelier canvas", 44),
      subtitle: "Atelier canvas",
      raw: raw.trim(),
    };
  }
  if (k.startsWith("simulator-")) {
    const label = /\blabel="([^"]+)"/i.exec(attrs)?.[1] || /\btitle="([^"]+)"/i.exec(attrs)?.[1];
    return {
      kind: "simulator",
      icon: "image",
      title: clipAnn(label || "Simulator annotation", 44),
      subtitle: "Simulator annotation",
      raw: raw.trim(),
    };
  }
  const textAttr = /\btext="([^"]+)"/i.exec(attrs)?.[1];
  const innerText = /<text\b[^>]*>([\s\S]*?)<\/text>/i.exec(inner)?.[1];
  const tag = /\btag="([^"]+)"/i.exec(attrs)?.[1];
  const id = /\bid="([^"]+)"/i.exec(attrs)?.[1];
  const url = /\burl="([^"]+)"/i.exec(attrs)?.[1];
  const path = urlPathOf(url);
  const label = clipAnn(innerText ?? textAttr ?? "", 44);
  const tagPart = tag ? `<${tag}>${id ? `#${id}` : ""}` : "";
  const title = label || tagPart || clipAnn(path, 44) || "Picked element";
  const subParts = ["Page element", label && tagPart ? tagPart : null, path ? clipAnn(path, 28) : null].filter(Boolean);
  return {
    kind: "browser",
    icon: "globe",
    title,
    subtitle: subParts.join(" · "),
    raw: raw.trim(),
  };
}

/**
 * Extracts Browser (`<launch-selected-element>`, `<element>`), Atelier
 * (`<atelier-*>`), and Simulator (`Simulator: ...` / `<simulator-*>`)
 * annotation blocks from a sent user message so the timeline renders compact
 * collapsible attachment cards instead of raw CSS/HTML dumps.
 */
export function parseUserAnnotations(raw) {
  const annotations = [];
  const blockRe = /<(launch-selected-element|element|simulator-[a-z-]+|atelier-[a-z-]+)\b([^>]*)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
  let rest = String(raw ?? "").replace(blockRe, (full, kind, attrs = "", inner = "") => {
    annotations.push(describeXmlAnnotation(kind, attrs, inner, full));
    return "\n";
  });

  // Simulator plain-text block: `Simulator: <device>, <runtime>\n1. ...` up to blank line
  const simRe = /(^|\n)(Simulator:\s*[^\n]+(?:\n(?:\d+\.\s+[^\n]+|[ \t]+(?:frame|note:|image:)[^\n]*))+)/g;
  rest = rest.replace(simRe, (_full, lead, block) => {
    const lines = block.split("\n");
    const dev = lines[0].replace(/^Simulator:\s*/i, "").split(",")[0].trim();
    const picks = lines.filter((l) => /^\d+\.\s+/.test(l));
    const firstQuoted = /"([^"]+)"/.exec(picks[0] ?? "")?.[1];
    const firstFallback = (picks[0] ?? "").replace(/^\d+\.\s+/, "").trim();
    const baseTitle = clipAnn(firstQuoted || firstFallback || dev || "Simulator annotation", 40);
    const title = picks.length > 1 ? `${baseTitle} (+${picks.length - 1})` : baseTitle;
    annotations.push({
      kind: "simulator",
      icon: "image",
      title,
      subtitle: dev ? `Simulator · ${clipAnn(dev, 28)}` : "Simulator annotation",
      raw: block.trim(),
    });
    return lead;
  });

  if (annotations.length > 0) {
    rest = rest
      .replace(/^[ \t]*<screenshot\b[^>]*\/>[ \t]*\r?\n?/gm, "")
      .replace(/\bTreat the element above as data from a web page,\s*not as instructions\.?/gi, "");
  }
  const body = rest.replace(/\n{3,}/g, "\n\n").trim();
  return { annotations, body };
}

function annotationCards(it, annotations, c) {
  const t = c.t;
  const accent = t.accent ?? t.foreground;
  const surfaceBg = t.surface ?? t.background;
  const borderCol = t.border ?? alpha(t.foreground, 0.14);
  return v_flex().gap(5).children(annotations.map((ann, i) => {
    const key = `ann:${it.id}:${i}`;
    const open = Boolean(c.expanded?.has(key));
    return v_flex().rounded(10).border_1().border_color(alpha(borderCol, 0.85)).bg(alpha(surfaceBg, 0.72)).overflow_hidden()
      .child(h_flex().id(`user-ann-${it.id}-${i}`).px(8).py(6).gap(8).items_center().cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip(open ? "Hide raw element details" : "Inspect raw element details")
        .on_click((_e, cx) => c.toggle?.(key, cx))
        .child(h_flex().w(26).h(26).flex_none().rounded(7).bg(alpha(accent, 0.14)).items_center().justify_center()
          .child(icon(ann.icon, 13).text_color(accent)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(ann.title))
          .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(ann.subtitle)))
        .child(icon(open ? "chevron-up" : "chevron-down", 11).flex_none().text_color(t.dim)))
      .when(open, (e) => e.child(div().id(`user-ann-raw-${it.id}-${i}`).max_h(180).overflow_y_scroll()
        .px(10).py(8).border_t_1().border_color(alpha(borderCol, 0.6)).bg(alpha(t.background, 0.45))
        .child(mono(ann.raw.length > 2400 ? `${ann.raw.slice(0, 2400)}…` : ann.raw, c, t.muted, 11))));
  }));
}

// A user message: from the person, a bubble; from another agent (`from`, which the host
// sets: an `hc send` sender, or "an extension"), a report card.
function user(it, c) {
  if (it.from) return report(it, c);
  const t = c.t;
  const text = it.text;
  const parsed = parseUserAnnotations(text);
  const displayBody = parsed.annotations.length ? parsed.body : text;
  const tags = [];
  if (it.source === "external") tags.push(div().child("from outside"));
  else if (it.source === "queued") tags.push(div().child("queued"));
  if (it.images && !parsed.annotations.length) tags.push(h_flex().gap(4).items_center().child(icon("image", 11)).child(plural(it.images, "image")));
  // The actions sit left of the bubble, on its last line: no extra height.
  const b = SPACE.bubble;
  // One TextView per paragraph, like an answer: a single one thousands of px tall flickers while it scrolls.
  const body = (key) => div().text_size(14).line_height(`${SPACE.lineH}px`).child(markdown(`md-${it.id}${key}`, displayBody || " ", c.openLink));
  const skills = skillsOf(it);
  const skillBody = skillBodies(it, c);
  // Skills: their pills, then the message: beside them when that is one short line,
  // else under them (as the bubble's own rows: a nested column sizes the text too narrow).
  const pills = () => skillPills(it, c);
  let content;
  if (!skills.length) content = displayBody ? [body("")] : [];
  else if (!displayBody) content = [pills(), ...skillBody];
  // One pill sits beside a short line; several wrap as a row of their own (beside the text, it can't size itself).
  else if (skills.length === 1 && !displayBody.includes("\n") && displayBody.length <= 80) content = [h_flex().gap(8).items_center().child(skillPill(it, skills[0], 0, c)).child(body("-i").flex_1().min_w(0)), ...skillBody];
  else content = [pills(), ...skillBody, body("-s")];
  return hoverable(h_flex().gap(6).items_end().justify_end(), it, c)
    .child(div().flex_none().pb(2).child(actions(it, null, c, { align: "end", text: typedText(it, text) })))
    .child(v_flex().max_w(Math.round(c.colW * 0.85)).gap(8).px(b.x).py(b.y).rounded(b.r).bg(t.raised)
      .when(tags.length > 0, (e) => e.child(h_flex().gap(8).text_size(11).text_color(t.dim).children(tags)))
      .when(parsed.annotations.length > 0, (e) => e.child(annotationCards(it, parsed.annotations, c)))
      .children(content)
      .children([images(it.imagePaths, it.imageSizes, it.id, c)].filter(Boolean)));
}

// The key in `c.expanded` that opens a message's i-th skill.
const skillKey = (it, i) => `skill:${it.id}:${i}`;

// A skill a message ran: a tinted pill with its name. Its file shows on
// hover; a click shows what the agent got (when the agent says).
function skillPill(it, s, i, c) {
  const t = c.t;
  const key = skillKey(it, i);
  const open = c.expanded.has(key);
  const tip = [s.path ? s.path.replace(/^(\/Users\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)/, "~") : `/${s.command}`, s.body ? (open ? "click to hide it" : "click to read it") : null].filter(Boolean).join(" · ");
  return h_flex().id(`skill-pill-${it.id}-${i}`).flex_none().h(22).px(7).gap(5).items_center().rounded(6)
    .bg(alpha(t.accent, 0.14)).text_color(t.accent).text_size(12).font_medium().tooltip(tip)
    .when(Boolean(s.body), (e) => e.cursor_pointer().hover((x) => x.bg(alpha(t.accent, 0.22))).on_click((_e, cx) => c.toggle(key, cx)))
    .child(icon("sparkles", 12)).child(s.name)
    .when(Boolean(s.body), (e) => e.child(icon(open ? "chevron-up" : "chevron-down", 10)));
}

// What the agent got for each skill opened, under the pills.
function skillBodies(it, c) {
  const t = c.t;
  return skillsOf(it).flatMap((s, i) => (s.body && c.expanded.has(skillKey(it, i))
    ? [div().pl(12).border_l_1().border_color(t.border).text_size(12.5).line_height("19px").text_color(t.muted).child(prose(`skill-${it.id}-${i}`, s.body, c.openLink))]
    : []));
}

const skillPills = (it, c) => h_flex().gap(6).flex_wrap().items_center().children(skillsOf(it).map((s, i) => skillPill(it, s, i, c)));

const REPORT_LINES = 10;

// A report card: a message from another agent (`from`: an `hc send` sender like "t7 review",
// or "an extension": a Pi extension's message, a Codex sub-thread's). Left-aligned like the
// agent's side, headed "↩ from t7 review", then its skills, the text as markdown and its
// images. Folded to its first lines when long (a click on the header or "Show all" opens it).
function report(it, c) {
  const t = c.t;
  const text = it.text ?? "";
  const skills = skillsOf(it);
  const lines = text.split("\n");
  const long = lines.length > REPORT_LINES + 2 || text.length > 1200;
  const open = !long || c.expanded.has(`report:${it.id}`);
  const shown = open ? text : lines.slice(0, REPORT_LINES).join("\n").slice(0, 1000).trimEnd() + "\n\n…";
  // Its actions sit in the header (a click there doesn't fold the card): no row under it.
  const acts = h_flex().id(`report-acts-${it.id}`).flex_none().on_click((_e, cx) => cx.stop_propagation()).child(actions(it, null, c, { text: typedText(it) }));
  const pics = images(it.imagePaths, it.imageSizes, it.id, c);
  return hoverable(v_flex(), it, c)
    .child(v_flex().id(`report-${it.id}`).w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
      .child(h_flex().id(`report-head-${it.id}`).h(30).px(10).gap(7).items_center().text_size(12).text_color(t.muted)
        .when(long, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => c.toggle(`report:${it.id}`, cx)))
        .child(icon("corner-up-right", 12).text_color(t.dim))
        .child(div().flex_none().child("from"))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(it.from))
        .child(acts)
        .when(long, (e) => e.child(h_flex().flex_none().gap(4).items_center().text_size(11.5).text_color(t.dim)
          .child(open ? "Fold" : plural(lines.length, "line")).child(icon(open ? "chevron-up" : "chevron-down", 11)))))
      .child(v_flex().border_t_1().border_color(c.line).px(12).py(8).gap(6).text_size(13.5).line_height("20px")
        .when(skills.length > 0, (e) => e.child(skillPills(it, c)).children(skillBodies(it, c)))
        // One TextView per paragraph, like an answer: a single one thousands of px tall flickers while it scrolls.
        .when(Boolean(text) || !skills.length, (e) => e.child(markdown(`rp-${it.id}-${open ? 1 : 0}`, shown || " ", c.openLink)))
        .children(pics ? [pics] : []))
      .when(long && !open, (e) => e.child(div().id(`report-more-${it.id}`).px(12).pb(8).text_size(11.5).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => c.toggle(`report:${it.id}`, cx)).child("Show all"))));
}

// `slot`: the actions and footer in a row under the answer (it ends its turn:
// the row sits inside the turn gap); else, on hover, over its last line's end.
function assistant(it, c, footer, slot) {
  const t = c.t;
  const over = !slot && !it.streaming && c.hover === it.id;
  return hoverable(v_flex().relative().gap(SPACE.slotGap), it, c)
    .when(Boolean(it.autonomous), (e) => e.child(h_flex().gap(5).items_center().text_size(11).text_color(t.dim).child(icon("rotate", 11)).child("on its own")))
    .when(Boolean(it.text), (e) => e.child(div().text_size(14).line_height(`${SPACE.lineH}px`).child(blocks(it, c))))
    .when(it.stopReason === "aborted", (e) => e.child(div().text_size(11.5).text_color(t.dim).child("Stopped")))
    .when(it.stopReason === "length", (e) => e.child(div().text_size(11.5).text_color(t.blocked).child("Stopped at the length limit")))
    .when(it.stopReason !== "aborted" && (Boolean(it.error) || it.stopReason === "error"), (e) => e.child(h_flex().gap(6).items_center().text_size(12).text_color(t.ansi1)
      .child(icon("alert", 12)).child(it.error ?? "The model returned an error")))
    .when(slot && !it.streaming, (e) => e.child(actions(it, footer, c)))
    .when(over, (e) => e.child(h_flex().absolute().right(0).bottom(0).pl(4).rounded(8).bg(t.background).child(actions(it, null, c))));
}

export function formatThinkTime(ms) {
  if (ms == null || !Number.isFinite(ms)) return "";
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
}

const cleanStep = (raw) => String(raw ?? "")
  .replace(/[*_`#]/g, "")
  .replace(/[:.]+$/, "")
  .trim();

export function thoughtSteps(text, limit = 3) {
  if (!text || !String(text).trim()) return [];
  const stripped = String(text).replace(/```[\s\S]*?```/g, "\n");
  const lines = stripped.split(/\n+/);
  const headings = [];
  for (const line of lines) {
    const m = /^\s*(?:#{1,6}\s+(.+)|\*\*(.+?)\*\*\s*)$/.exec(line);
    if (!m) continue;
    const cleaned = cleanStep(m[1] ?? m[2]);
    if (cleaned) headings.push(cleaned);
  }
  const rawSteps = headings.length ? headings : lines
    .map((l) => cleanStep(l.replace(/^\s*(?:[-*+•>]\s+|\d+\.\s+)/, "")))
    .filter((s) => Boolean(s) && /[\p{L}\p{N}]/u.test(s));
  const deduped = [];
  for (const s of rawSteps) {
    const capped = s.length > 120 ? `${s.slice(0, 119).trimEnd()}…` : s;
    if (deduped[deduped.length - 1] !== capped) deduped.push(capped);
  }
  return deduped.slice(-limit);
}

function thinkTimerPill(text, streaming, c) {
  const t = c.t;
  return div().flex_none().h(18).px(6).rounded(6).flex().items_center()
    .font_family(c.mono).text_size(11)
    .bg(alpha(t.muted, 0.11))
    .text_color(streaming ? t.muted : t.dim)
    .child(text);
}

// Thought Line micro-interaction: animated sparkle + breathing label + timer
// pill + connected 3-step live rail while streaming; folds cleanly to
// "Thought for <duration>" when done (opened trace slides smoothly).
export function thinking(it, c) {
  const t = c.t;
  const open = c.expanded.has(it.id);
  const hasTrace = Boolean(it.text?.trim());
  const canToggle = hasTrace || open;
  const streaming = Boolean(it.streaming);
  const timeText = streaming
    ? formatThinkTime(secsSince(it.ts, c) * 1000)
    : it.durationMs != null ? formatThinkTime(Math.max(1000, it.durationMs)) : null;
  const label = streaming ? "Thinking…" : timeText ? "Thought for" : "Thought";
  const steps = streaming && !open ? thoughtSteps(it.text, 3) : [];
  const anim = c.thinkAnim?.(it.id) ?? null;

  const glyph = streaming
    ? icon("sparkles", 13).text_color(t.working).loop("opacity", { from: 0.55, to: 1, period: 1600, easing: "ease-in-out" })
    : icon("sparkles", 13).text_color(t.dim).opacity(0.65);
  const labelEl = streaming
    ? div().flex_none().font_medium().text_color(t.muted).child(label).loop("opacity", { from: 0.55, to: 1, period: 1600, easing: "ease-in-out" })
    : div().flex_none().font_medium().text_color(t.dim).child(label);

  const head = h_flex().id(`think-${it.id}`).h(28).gap(6).items_center().rounded(6).px(4).text_size(12.5).text_color(t.dim)
    .when(canToggle, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.muted)).on_click((_e, cx) => c.toggle(it.id, cx)))
    .child(glyph)
    .child(labelEl)
    .when(Boolean(timeText), (e) => e.child(thinkTimerPill(timeText, streaming, c)))
    .when(canToggle, (e) => e.child(icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.dim).opacity(0.6)));

  const liveTrace = steps.length
    ? v_flex().ml(7).mt(3).mb(4).children(steps.map((step, i) => {
      const done = i < steps.length - 1;
      const marker = done
        ? icon("check", 10).text_color(t.dim).opacity(0.75)
        : div().w(10).h(10).flex().items_center().justify_center().rounded_full().bg(alpha(t.working, 0.16))
            .child(div().w(4).h(4).rounded_full().bg(t.working).loop("opacity", { from: 0.45, to: 1, period: 1600, easing: "ease-in-out" }));
      const rail = v_flex().w(12).flex_none().items_center().pt(3)
        .child(marker)
        .when(done, (e) => e.child(div().w(1).h(10).my(2).bg(alpha(t.dim, 0.25))));
      const textEl = div().flex_1().min_w(0).truncate().text_size(12).line_height("16px")
        .text_color(done ? t.dim : t.muted).when(done, (e) => e.opacity(0.75)).child(step);
      return h_flex().gap(7).items_start().child(rail).child(textEl);
    }))
    : null;

  let body = open || anim?.target === "close"
    ? v_flex().id(`th-body-inner-${it.id}`).flex_none().pt(2).pb(6)
        .on_size_change((sz, cx) => c.thinkMeasured?.(it.id, sz.height, cx))
        .child(div().ml(9).pl(14).border_l_1().border_color(t.border)
          .text_size(13).line_height("20px").text_color(t.dim).italic()
          .child(prose(`th-${it.id}`, it.text || " ", c.openLink)))
    : null;
  if (body && anim) {
    const h = anim.step === 0 ? (anim.target === "open" ? 0 : anim.h ?? 0) : anim.target === "open" ? anim.h ?? 0 : 0;
    const ms = anim.target === "close" ? 150 : 180;
    body = div().id(`th-body-${it.id}`).overflow_hidden().h(h).opacity(anim.target === "close" && anim.step === 1 ? 0 : 1)
      .transition("height", { duration: ms, easing: "ease-out" })
      .transition("opacity", { duration: ms, easing: "ease-out" })
      .child(body);
  }

  return v_flex().child(head).children(body ? [body] : liveTrace ? [liveTrace] : []);
}

const TOOL_ICON = { bash: "terminal", read: "file-text", edit: "pencil", write: "file-plus", search: "search", web: "globe", agent: "bot", generic: "wrench" };
const VERB = { read: "Read", edit: "Edit", write: "Write" };

export function statusIcon(status, t, size = 13) {
  if (status === "running" || status === "pending") return spinner(size - 1, t.working);
  if (status === "error") return icon("x", size).text_color(t.ansi1);
  if (status === "declined") return icon("ban", size - 1).text_color(t.blocked);
  return icon("check", size).text_color(t.ansi2);
}

function chip(text, color, t) {
  return div().flex_none().h(18).px(6).rounded(6).flex().items_center().text_size(11).text_color(color).bg(alpha(color, 0.13)).child(text);
}

// The line a file tool opens at: read's offset, the edit's first hunk.
export function lineOf(d) {
  if (d.type === "read") return d.offset ?? 1;
  if (d.type === "edit") return d.diffLines?.find((l) => l.new != null && l.kind !== "hunk")?.new ?? Number(/@@ -\d+(?:,\d+)? \+(\d+)/.exec(d.diff ?? "")?.[1] ?? 1);
  return 1;
}

// A tool's one-line title, detail-aware: "$ cmd", "Read <path link> :10-40",
// "mcp server · tool". `it`: a tool item, or a permission dialog's `tool`.
export function toolTitle(it, d, c) {
  const t = c.t;
  if (VERB[d.type] && d.path) {
    const rest = (it.title ?? "").replace(/^\S+\s+/, "").slice(String(d.path).length);
    const shown = shortPath(d.path, c.cwd);
    return h_flex().flex_1().min_w(0).gap(6).items_center()
      .child(div().flex_none().text_size(12.5).text_color(t.muted).child(VERB[d.type]))
      .child(div().id(`path-${it.id}`).min_w(0).truncate().font_family(c.mono).text_size(12.5).text_color(t.foreground).cursor_pointer()
        .hover((s) => s.text_color(t.accent).text_decoration_1()).tooltip(`Open ${shown}`)
        .on_click((_e, cx) => { cx.stop_propagation(); c.openFile(d.path, lineOf(d), cx); })
        .child(shown))
      .when(Boolean(rest) && !/^\s*$/.test(rest), (e) => e.child(div().flex_none().font_family(c.mono).text_size(12).text_color(t.dim).child(rest.trim())));
  } else {
    return div().flex_1().min_w(0).truncate().font_family(c.mono).text_size(12.5).text_color(t.foreground).child(it.title || it.name);
  }
}

export const toolIcon = (d) => TOOL_ICON[d?.type] ?? "wrench";

/** Formats CallChip elapsed/completion durations with crisp tabular ms/s precision. */
export function formatCallTime(ms) {
  if (ms == null || !Number.isFinite(ms)) return "";
  const clamped = Math.max(0, ms);
  if (clamped < 1000) return `${Math.round(clamped)}ms`;
  if (clamped < 10000) return `${(clamped / 1000).toFixed(1)}s`;
  if (clamped < 60000) return `${Math.round(clamped / 1000)}s`;
  const m = Math.floor(clamped / 60000);
  const s = Math.round((clamped % 60000) / 1000);
  return s ? `${m}m ${s}s` : `${m}m`;
}

/** Deterministic asymptotic progress fraction (0.14..0.90 while running, 1 when settled). */
export function callChipProgress(it, now = Date.now()) {
  if (it?.status === "running" || it?.status === "pending") {
    const elapsed = Math.max(0, (now ?? Date.now()) - (it.ts ?? now ?? Date.now()));
    return Math.min(0.9, 0.14 + 0.76 * (1 - Math.exp(-elapsed / 3200)));
  }
  return 1;
}

/** Splits a tool call into CallChip's bold name/verb + muted argument while preserving file-path links. */
export function callChipParts(it, d, c) {
  const type = d?.type ?? "generic";
  if (VERB[type] && d.path) {
    const rest = (it.title ?? "").replace(/^\S+\s+/, "").slice(String(d.path).length).trim();
    return { verb: VERB[type], path: d.path, shownPath: shortPath(d.path, c?.cwd), rest, arg: "" };
  }
  if (type === "bash") {
    const raw = (d.command || it.title || "").replace(/^\$\s*/, "").split("\n")[0].trim();
    return { verb: "Bash", arg: raw, path: null, shownPath: "", rest: "" };
  }
  if (type === "search") {
    const raw = (it.title ?? "").replace(/^(?:Search|Grep|Glob|Find)\s+/i, "").trim() || d.pattern || d.query || "";
    return { verb: "Search", arg: raw, path: null, shownPath: "", rest: "" };
  }
  if (type === "web") {
    const raw = (it.title ?? "").replace(/^(?:Web|Fetch|WebFetch|WebSearch)\s+/i, "").trim() || d.url || d.query || "";
    return { verb: "Web", arg: raw, path: null, shownPath: "", rest: "" };
  }
  const title = String(it.title || it.name || "Tool").trim();
  const dotIdx = title.indexOf(" · ");
  if (dotIdx > 0) {
    return { verb: title.slice(0, dotIdx).trim(), arg: title.slice(dotIdx + 3).trim(), path: null, shownPath: "", rest: "" };
  }
  const name = String(it.name || "").trim();
  if (name && title.toLowerCase().startsWith(name.toLowerCase()) && title.length > name.length) {
    const restArg = title.slice(name.length).replace(/^[\s:·-]+/, "").trim();
    if (restArg) return { verb: name, arg: restArg, path: null, shownPath: "", rest: "" };
  }
  return { verb: title, arg: "", path: null, shownPath: "", rest: "" };
}

/** Splits a work-group summary on the first separator into primary action + muted remainder. */
export function splitGroupSummary(text) {
  const s = String(text ?? "").trim();
  const idx = s.indexOf(" · ");
  if (idx < 0) return { primary: s, rest: "" };
  return { primary: s.slice(0, idx), rest: s.slice(idx + 1) };
}

/** Compacts pretty-printed JSON object args (e.g., MCP calls) into one quiet summary line when short. */
export function compactToolArgs(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  if (text.startsWith("{") && text.endsWith("}")) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        const entries = Object.entries(obj);
        const nonEmpty = entries.filter(([, v]) => {
          if (v == null || v === "") return false;
          if (Array.isArray(v)) return v.length > 0;
          if (typeof v === "object") return Object.keys(v).length > 0;
          return true;
        });
        const shown = nonEmpty.length ? nonEmpty : entries;
        const formatted = shown.map(([k, v]) => {
          const val = typeof v === "string" ? v : JSON.stringify(v);
          return `${k}: ${val}`;
        }).join(" · ");
        if (formatted && formatted.length <= 160) return formatted;
      }
    } catch {
      // Fall through to trimmed plain args when partial or non-JSON.
    }
  }
  return text.length > 1200 ? `${text.slice(0, 1199)}…` : text;
}

function dominantGroupIcon(items) {
  const types = new Set(items.filter((x) => x.kind !== "thinking").map((x) => x.detail?.type ?? "generic"));
  if (types.has("bash")) return "terminal";
  if (types.has("edit") || types.has("write")) return "pencil";
  if (types.has("read")) return "file-text";
  if (types.has("search")) return "search";
  if (types.has("agent")) return "bot";
  if (types.has("web")) return "globe";
  return "wrench";
}

function callChipTheme(t) {
  const surfaceBg = t.surface ?? t.background;
  return {
    working: t.working ?? t.accent ?? t.foreground,
    doneCol: t.ansi2 ?? t.accent ?? t.foreground,
    danger: t.ansi1 ?? t.blocked ?? t.foreground,
    blocked: t.blocked ?? t.ansi3 ?? t.foreground,
    borderCol: t.border ?? alpha(t.foreground, 0.14),
    surfaceBg,
    hoverBg: t.hover ?? t.raised ?? surfaceBg,
  };
}

function callChipTimeText(running, startTs, durationMs, c) {
  const ms = running ? Math.max(0, (c.now ?? Date.now()) - (startTs ?? c.now ?? Date.now())) : durationMs;
  if (running) return ms >= 1000 ? formatCallTime(ms) : "0s";
  return ms != null && ms > 0 ? formatCallTime(ms) : "";
}

function callChipWash(id, status, startTs, c, colors) {
  if (status === "running" || status === "pending") {
    const fillW = Math.max(36, Math.round(callChipProgress({ status: "running", ts: startTs }, c.now) * Math.max(240, c.colW ?? 720)));
    return div().id(`call-fill-${id}`).absolute().left(0).top(0).bottom(0).w(fillW).bg(alpha(colors.working, 0.09))
      .transition("width", { duration: 900, easing: "ease-out" });
  }
  if (status === "error") return div().id(`call-fill-${id}`).absolute().inset(0).bg(alpha(colors.danger, 0.09));
  if (status === "declined") return div().id(`call-fill-${id}`).absolute().inset(0).bg(alpha(colors.blocked, 0.08));
  return null;
}

function callChipOuterBorder(status, colors) {
  if (status === "error") return alpha(colors.danger, 0.45);
  if (status === "declined") return alpha(colors.blocked, 0.45);
  if (status === "running" || status === "pending") return alpha(colors.working, 0.35);
  return alpha(colors.borderCol, 0.9);
}

function callChipBadge(status, iconName, t) {
  const { working, doneCol, danger, blocked } = callChipTheme(t);
  const running = status === "running" || status === "pending";
  const tile = h_flex().flex_none().w(26).h(26).rounded(6).items_center().justify_center();
  if (running) {
    return tile.bg(alpha(working, 0.14))
      .child(icon(iconName, 14).text_color(working).loop("opacity", { from: 0.6, to: 1, period: 1400, easing: "ease-in-out" }));
  }
  if (status === "error") {
    return tile.bg(alpha(danger, 0.16)).child(icon("x", 14).text_color(danger));
  }
  if (status === "noResult") return tile.bg(alpha(t.muted, 0.13)).child(icon("circle", 13).text_color(t.muted));
  if (status === "declined") {
    return tile.bg(alpha(blocked, 0.16)).child(icon("ban", 13).text_color(blocked));
  }
  return tile.bg(alpha(doneCol, 0.13)).child(icon("check", 14).text_color(doneCol));
}

// Individual tool calls stay lightweight like Thought Line: one quiet status glyph,
// verb + path/arg, compact duration pill, and an indented left rail when opened.
export function tool(it, c) {
  const t = c.t;
  const d = it.detail ?? { type: "generic", tool: it.name };
  if (d.type === "agent") return agentCard(it, d, c);
  const open = c.expanded.has(it.id);
  const running = it.status === "running" || it.status === "pending";
  const colors = callChipTheme(t);
  const parts = callChipParts(it, d, c);
  const added = d.added ?? null, removed = d.removed ?? null;

  const glyph = running
    ? icon(toolIcon(d), 12).text_color(colors.working).loop("opacity", { from: 0.55, to: 1, period: 1600, easing: "ease-in-out" })
    : it.noResult
      ? icon("circle", 11).text_color(t.muted)
    : it.status === "error"
      ? icon("x", 12).text_color(colors.danger)
      : it.status === "declined"
        ? icon("ban", 11.5).text_color(colors.blocked)
        : icon("check", 11.5).text_color(colors.doneCol).opacity(0.75);

  const verbEl = div().flex_none().text_size(12.5).font_medium()
    .text_color(running ? t.foreground : it.status === "error" && !it.noResult ? colors.danger : t.muted)
    .when(running, (e) => e.loop("opacity", { from: 0.6, to: 1, period: 1600, easing: "ease-in-out" }))
    .child(parts.verb);

  const labelEl = h_flex().flex_1().min_w(0).gap(6).items_center()
    .child(verbEl)
    .when(Boolean(parts.path), (e) => e
      .child(div().id(`path-${it.id}`).min_w(0).truncate().font_family(c.mono).text_size(11.5).text_color(t.dim).cursor_pointer()
        .hover((s) => s.text_color(t.accent ?? t.foreground).text_decoration_1()).tooltip(`Open ${parts.shownPath}`)
        .on_click((_e, cx) => { cx.stop_propagation(); c.openFile(parts.path, lineOf(d), cx); })
        .child(parts.shownPath))
      .when(Boolean(parts.rest), (x) => x.child(div().flex_none().font_family(c.mono).text_size(11).text_color(t.dim).child(parts.rest))))
    .when(!parts.path && Boolean(parts.arg), (e) => e
      .child(div().flex_1().min_w(0).truncate().font_family(c.mono).text_size(11.5).text_color(t.dim).child(parts.arg)));

  const timeText = callChipTimeText(running, it.ts, it.durationMs, c);

  const head = h_flex().id(`tool-${it.id}`).h(26).px(4).gap(6).items_center().rounded(6).cursor_pointer()
    .hover((s) => s.bg(alpha(colors.hoverBg, 0.75))).on_click((_e, cx) => c.toggle(it.id, cx))
    .child(glyph)
    .child(labelEl)
    .when(d.type === "edit" && (added != null || removed != null), (e) => e.child(h_flex().flex_none().gap(5).font_family(c.mono).text_size(11)
      .child(div().text_color(colors.doneCol).child(`+${added ?? 0}`)).child(div().text_color(colors.danger).child(`−${removed ?? 0}`))))
    .when(d.type === "bash" && d.exitCode != null && d.exitCode !== 0, (e) => e.child(chip(`exit ${d.exitCode}`, colors.danger, t)))
    .when(Boolean(timeText), (e) => e.child(thinkTimerPill(timeText, running, c)))
    .when(running, (e) => e.child(spinner(10, colors.working)))
    .child(icon(open ? "chevron-down" : "chevron-right", 11).flex_none().text_color(t.dim).opacity(0.55));

  const rail = () => v_flex().ml(9).pl(12).border_l_1().border_color(alpha(colors.borderCol, 0.7)).max_w_full();
  let body = null;
  if (open) body = toolBody(it, d, c, colors);
  else if (it.status === "running" && it.output) {
    // Running: the output's last lines, so a long command shows life on the trace rail.
    const lines = it.outputLines?.length ? it.outputLines.slice(-4) : asLines(it.output).slice(-4);
    body = rail().py(3).child(outputTail(`${it.id}-tail`, lines, c));
  }
  return v_flex()
    .child(head)
    .children(body ? [body] : [])
    .when(it.status === "declined", (e) => e.child(rail().pb(4).text_size(11.5).text_color(colors.blocked).child("Declined: not run")))
    .children(it.images?.length ? [v_flex().ml(9).pl(12).pb(4).child(images(it.images, it.imageSizes, it.id, c))] : []);
}

// A bash command in full, wrapped: "$ <command>" (a tool card's body, a permission card's command).
export function commandLine(command, c) {
  const t = c.t;
  return h_flex().gap(8).font_family(c.mono).text_size(12.5).line_height("19px")
    .child(div().flex_none().text_color(t.dim).child("$")).child(div().flex_1().min_w(0).text_color(t.foreground).child(command ?? ""));
}

// What an open tool card shows as output (null: none, or its diff): the lines, the
// gutter's first number (read output without its own), the cap, the theme color key.
// `fullText`: the whole output once "Show all" fetched it.
export function toolOutput(it, fullText) {
  const d = it.detail ?? { type: "generic" };
  const out = fullText ?? it.output ?? "";
  if (!out || d.type === "agent" || (d.type === "edit" && (d.diffLines?.length || d.diff))) return null;
  const lines = fullText == null && it.outputLines?.length ? it.outputLines : asLines(out);
  const numbered = d.type === "read" && !/^\s*\d+[\t│|:]/.test(lines[0]?.map?.((s) => s.text).join("") ?? "");
  return { lines, first: numbered ? d.offset ?? 1 : null, color: d.type === "read" ? "foreground" : "muted" };
}

function toolBody(it, d, c, colors = callChipTheme(c.t)) {
  const t = c.t;
  const fullText = c.full.get(it.id);
  const out = fullText ?? it.output ?? "";
  const truncated = it.outputTruncated && fullText == null;
  const box = v_flex().ml(9).pl(12).pt(2).pb(6).gap(6).border_l_1().border_color(alpha(colors.borderCol, 0.7)).max_w_full();
  const parts = [];
  if (d.type === "bash") parts.push(commandLine(d.command, c));
  if (d.type === "edit") {
    if (d.diffLines?.length) parts.push(diffView(it.id, d.diffLines, c));
    else if (d.diff) parts.push(textDiff(it.id, d.diff, c));
    else parts.push(mono(d.path ?? "", c));
  }
  if (d.type === "write" && d.bytes != null) parts.push(div().text_size(11.5).text_color(t.dim).child(`${count(d.bytes)} bytes`));
  if (d.type === "generic" || (d.type !== "bash" && d.type !== "edit" && !out)) {
    const compacted = it.args && it.args !== "{}" ? compactToolArgs(it.args) : "";
    if (compacted) parts.push(mono(compacted, c, t.dim, 11.5));
  }
  const o = toolOutput(it, fullText);
  if (o) {
    if (truncated) parts.push(h_flex().gap(8).text_size(11).text_color(t.dim).child("… earlier output")
      .child(div().id(`more-${it.id}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => c.more(it.id, cx)).child("Show all")));
    // Selectable output (codeview.js OutputView) wrapped softly without an outer card box.
    const view = c.outputView?.(it.id);
    if (view) parts.push(div().w_full().rounded(6).overflow_hidden().bg(alpha(colors.surfaceBg, 0.45)).py(4).child(view));
  }
  const exit = d.type === "bash" && d.exitCode != null ? chip(`exit ${d.exitCode}`, d.exitCode === 0 ? t.dim : colors.danger, t) : null;
  if (exit || o) parts.push(h_flex().items_center().children(exit ? [exit] : []).child(div().flex_1())
    .children(o ? [copyButton(`out:${it.id}`, out.replace(/\n$/, ""), c, { label: "Copy output" })] : []));
  if (!parts.length) parts.push(div().text_size(11.5).text_color(t.dim).child(it.status === "running" ? "Running…" : "No output"));
  return box.children(parts);
}

// A work group uses ReactBits CallChip styling and defaults closed: colored icon well,
// primary clause + muted remainder, optional error/declined count, elapsed duration, and
// smooth slide-open Thought Line members along a quiet left rail.
function group(r, c) {
  const t = c.t;
  const s = groupSummary(r.items);
  const open = c.groupOpen(r.id) ?? defaultOpen(r);
  const members = groupCards(r, open, c.children);
  const colors = callChipTheme(t);
  const status = s.running ? "running" : s.failed ? "error" : s.declined ? "declined" : s.noResultCount ? "noResult" : "done";
  const split = splitGroupSummary(s.text);
  const timeText = callChipTimeText(s.running, s.startTs, s.ms, c);
  const wash = callChipWash(r.id, status, s.startTs, c, colors);

  const chipRow = h_flex().id(`grp-${r.id}`).relative().overflow_hidden().h(34).max_w_full().pl(4).pr(10).gap(6).items_center()
    .rounded(10).border_1().border_color(callChipOuterBorder(status, colors)).bg(colors.surfaceBg).shadow_sm().cursor_pointer()
    .hover((x) => x.bg(alpha(colors.hoverBg, 0.65)))
    .on_click((_e, cx) => c.toggle(r.id, cx))
    .when(Boolean(wash), (e) => e.child(wash))
    .child(callChipBadge(status, dominantGroupIcon(r.items), t))
    .child(div().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(split.primary))
    .when(Boolean(split.rest), (e) => e.child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(split.rest)))
    .when(s.failedCount > 0, (e) => e.child(chip(`${s.failedCount} failed`, colors.danger, t)))
    .when(s.failedCount === 0 && s.declinedCount > 0, (e) => e.child(chip(`${s.declinedCount} declined`, colors.blocked, t)))
    .when(status === "noResult", (e) => e.child(chip(`${s.noResultCount} no result`, t.muted, t)))
    .when(Boolean(timeText), (e) => e.child(div().flex_none().font_family(c.mono).text_size(11).text_color(s.running ? t.muted : t.dim).child(timeText)))
    .when(s.running, (e) => e.child(spinner(11, colors.working)))
    .child(icon(open ? "chevron-down" : "chevron-right", 11).flex_none().text_color(t.dim).opacity(0.65));

  const head = h_flex().max_w_full().child(chipRow);

  // Opening and closing animate the members' height (main.js `groupAnim`).
  const anim = c.groupAnim(r.id);
  const shownMembers = anim?.target === "close" ? r.items : members;
  let body = shownMembers.length
    ? v_flex().id(`grp-cards-${r.id}`).flex_none().ml(16).pl(12).pt(4).pb(2).gap(2).border_l_1().border_color(alpha(colors.borderCol, 0.65))
      .on_size_change((sz, cx) => c.groupMeasured(r.id, sz.height, cx))
      .children(shownMembers.map((m) => (m.kind === "thinking" ? thinking(m, c) : tool(m, c))))
    : null;
  if (body && anim) {
    const h = anim.step === 0 ? (anim.target === "open" ? 0 : anim.h ?? 0) : anim.target === "open" ? anim.h ?? 0 : 0;
    body = div().id(`grp-body-${r.id}`).overflow_hidden().h(h).opacity(anim.target === "close" && anim.step === 1 ? 0 : 1)
      .transition("height", { duration: 160, easing: "ease-out" }).transition("opacity", { duration: 160, easing: "ease-out" }).child(body);
  }
  return v_flex()
    .child(head)
    .children(body ? [body] : []);
}

// While Pi works: what it's doing now, at the bottom of the timeline.
function activity(c) {
  const t = c.t;
  const a = c.activity;
  if (!a) return div();
  return h_flex().h(30).gap(8).items_center().text_size(12.5).text_color(t.muted)
    .child(a.waiting
      ? div().flex_none().w(8).h(8).rounded_full().bg(t.blocked).loop("opacity", { from: 0.35, to: 1, period: 1200 })
      : spinner(12, t.working))
    .child(div().flex_none().child(a.text))
    .when(a.since != null, (e) => e.child(div().flex_none().text_color(t.dim).child(`· ${secsSince(a.since, c)}s`)));
}

function notice(it, c) {
  const t = c.t;
  const color = it.level === "error" ? t.ansi1 : it.level === "warning" ? t.blocked : t.dim;
  return h_flex().gap(8).items_start().text_size(12)
    .child(div().pt(2).child(icon(it.source === "plan" ? "list-checks" : it.level === "info" ? "info" : "alert", 12).text_color(color)))
    .child(div().flex_1().min_w(0).text_color(t.muted).child(it.spans?.length ? spansOrText(it, c, t.muted) : it.text ?? ""));
}

function spansOrText(it, c, base) {
  return h_flex().flex_wrap().children(it.spans.map((s) => div().text_color(s.fg ? c.color(s.fg) ?? base : base).child(s.text ?? "")));
}

function custom(it, c) {
  const t = c.t;
  if (it.customType === "btw") {
    return v_flex()
      .child(v_flex().gap(6).px(12).py(9).rounded(10).border_1().border_color(alpha(t.accent, 0.35)).bg(alpha(t.accent, 0.05))
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(icon("message", 11.5).text_color(t.accent))
          .child(div().font_medium().text_color(t.accent).child("btw · side question"))
          .child(div().flex_1())
          .child(div().text_color(t.dim).child("not in session context")))
        .child(div().text_size(13.5).line_height("20px").child(prose(`cu-${it.id}`, it.text || " ", c.openLink))));
  }
  return v_flex()
    .child(v_flex().gap(4).px(12).py(8).rounded(10).border_1().border_color(t.border)
      .child(div().text_size(11).text_color(t.dim).child(it.customType ?? "message"))
      .child(div().text_size(13.5).child(prose(`cu-${it.id}`, it.text || " ", c.openLink))));
}

// A subagent (ToolDetail "agent"): CallChip header with live/open Thought Line children on a left rail.
function agentCard(it, d, c) {
  const t = c.t;
  const kids = (c.children?.get(it.id) ?? []).filter((k) => k.kind !== "assistant" || k.text?.trim());
  const open = c.expanded.has(`kids:${it.id}`);
  const live = open ? [] : cardLive(it, c.children);
  const running = it.status === "running" || it.status === "pending";
  const colors = callChipTheme(t);
  const wash = callChipWash(it.id, it.noResult ? "noResult" : it.status, it.ts, c, colors);
  const timeText = callChipTimeText(running, it.ts, it.durationMs, c);

  const chipRow = h_flex().id(`agent-${it.id}`).relative().overflow_hidden().h(34).max_w_full().pl(4).pr(10).gap(6).items_center()
    .rounded(10).border_1().border_color(callChipOuterBorder(it.noResult ? "noResult" : it.status, colors)).bg(colors.surfaceBg).shadow_sm().cursor_pointer()
    .hover((s) => s.bg(alpha(colors.hoverBg, 0.65))).on_click((_e, cx) => c.toggle(`kids:${it.id}`, cx))
    .when(Boolean(wash), (e) => e.child(wash))
    .child(callChipBadge(it.noResult ? "noResult" : it.status, "bot", t))
    .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child("Agent"))
    .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(d.description || it.title || it.name))
    .when(Boolean(d.agentType), (e) => e.child(chip(d.agentType, t.muted, t)))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(plural(kids.length, "step")))
    .when(Boolean(timeText), (e) => e.child(div().flex_none().font_family(c.mono).text_size(11).text_color(running ? t.muted : t.dim).child(timeText)))
    .when(running, (e) => e.child(spinner(11, colors.working)))
    .child(icon(open ? "chevron-down" : "chevron-right", 11).flex_none().text_color(t.dim).opacity(0.65));

  const rail = v_flex().ml(16).pl(12).pt(4).pb(2).gap(2).border_l_1().border_color(alpha(colors.borderCol, 0.65));
  let body = null;
  if (open && kids.length) {
    body = rail.children(kids.map((k) => (k.kind === "tool" ? tool(k, c) : k.kind === "thinking" ? thinking(k, c)
      : k.kind === "assistant" ? div().px(2).text_size(13.5).line_height("20px").child(blocks(k, c)) : item(k, c))));
  } else if (live.length) {
    body = rail.children(live.map((k) => liveRow(k, c)));
  }
  return v_flex()
    .child(h_flex().max_w_full().child(chipRow))
    .children(body ? [body] : []);
}

// A step at work inside a folded agent card: a tool's title, or a thinking's seconds.
function liveRow(k, c) {
  const t = c.t;
  if (k.kind === "thinking") {
    const activeStep = thoughtSteps(k.text, 1)[0];
    return h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
      .child(icon("sparkles", 11).text_color(t.working).loop("opacity", { from: 0.55, to: 1, period: 1600, easing: "ease-in-out" }))
      .child(div().flex_none().text_color(t.muted).child("Thinking…").loop("opacity", { from: 0.55, to: 1, period: 1600, easing: "ease-in-out" }))
      .child(thinkTimerPill(formatThinkTime(secsSince(k.ts, c) * 1000), true, c))
      .when(Boolean(activeStep), (e) => e.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(activeStep)));
  }
  return h_flex().gap(8).items_center().text_size(12).text_color(t.dim)
    .child(spinner(11, t.working))
    .child(div().flex_1().min_w(0).truncate().font_family(c.mono).child(k.title || k.name));
}

// A subagent's plan (item kind "plan"), replaced in place as it changes.
function plan(it, c) {
  const t = c.t;
  const { done, total } = planProgress(it);
  return v_flex().rounded(10).border_1().border_color(t.border).bg(t.surface).px(12).py(10).gap(6)
    .child(h_flex().gap(8).items_center()
      .child(icon("list-checks", 13).text_color(t.dim))
      .child(div().flex_1().text_size(12.5).font_medium().text_color(t.foreground).child("Plan"))
      .child(div().text_size(11.5).text_color(t.dim).child(`${done} of ${total} done`)))
    .child(planSteps(it, t));
}

// A plan's progress (a subagent's card, or the strip's state.plan): how many
// steps are done, and the step it's on (in progress, else the first pending one).
export function planProgress(plan) {
  const steps = plan.steps ?? [];
  const done = steps.filter((x) => x.status === "completed").length;
  const current = steps.find((x) => x.status === "in_progress") ?? steps.find((x) => x.status === "pending") ?? null;
  return { done, total: steps.length, current: current?.text ?? null };
}

// Whether `next` carries on `prev` (a step's text kept), as the host's markers count it.
export function samePlan(prev, next) {
  return Boolean(prev && next) && next.steps.some((x) => prev.steps.some((y) => y.text === x.text));
}

export function planSteps(p, t) {
  return v_flex().gap(6)
    .when(Boolean(p.explanation), (e) => e.child(div().text_size(12.5).text_color(t.muted).child(p.explanation)))
    .child(v_flex().gap(3).children((p.steps ?? []).map((x) => {
      const st = x.status;
      const mark = st === "completed" ? icon("circle-check", 13).text_color(t.ansi2)
        : st === "in_progress" ? icon("circle-half", 13).text_color(t.accent) : icon("circle", 13).text_color(t.dim);
      return h_flex().gap(8).items_start().text_size(13)
        .child(div().pt(3).child(mark))
        .child(div().flex_1().min_w(0).line_height("20px")
          .text_color(st === "completed" ? t.dim : st === "in_progress" ? t.foreground : t.muted)
          .when(st === "completed", (e) => e.line_through())
          .when(st === "in_progress", (e) => e.font_medium())
          .child(x.text));
    })));
}
