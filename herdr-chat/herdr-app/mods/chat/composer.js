// The composer: a growing Textarea, its key bindings, the slash and @file
// menus, image chips and prompt history. The view owns what Enter, Esc and
// the menus do (main.js `actions`); this keeps the text state and the keys.
//
// Keys (spike d): the Textarea takes Up/Down/Enter before any on_key_down,
// but bindings in a context of ours *around* it ("HerdrChatMenu > Input") win,
// so the wrapper's key_context says which keys we want right now:
//   HerdrChatMenu     a menu is open: ↑ ↓ Enter Tab Esc drive it
//   HerdrChatEmpty    nothing typed (or a recalled prompt): ↑ ↓ walk history
//   HerdrChatComposer text typed: Enter sends (steers while working), Alt+Enter
//                  queues a follow-up, Shift+Enter is a newline
//   HerdrChatAsk      a permission card is open and nothing is typed: 1–9
//                  choose, ↑ ↓ move, Enter answers, Esc denies
//   HerdrChatQuestions the same for a questions card, and Space ticks
// Esc is ours in all of them.

import { Background, PathBuilder, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { alpha, baseName, fileChip, icon, spinner, thumbnail } from "./util.js";
import { applyShiftEnter, exportMessage, findLineStartMarkers, fitsRows, hasLeadingIndent, indentLines, quoteBarRanges } from "./markdown.js";
import { follow, mentionBadge } from "./menus.js";
import { keyHint } from "./shortcuts.js";
import { PLATFORM } from "./platform.js";

export let MARKDOWN_TOKENS = true;
export function setMarkdownTokensDefault(on) { MARKDOWN_TOKENS = Boolean(on); }

const CONTEXTS = ["HerdrChatMenu", "HerdrChatEmpty", "HerdrChatComposer", "HerdrChatAsk", "HerdrChatQuestions"];
const CARDS = ["HerdrChatAsk", "HerdrChatQuestions"];
const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
export const ACTIONS = ["herdrchat_enter", "herdrchat_shift_enter", "herdrchat_up", "herdrchat_down", "herdrchat_tab", "herdrchat_shift_tab", "herdrchat_escape", "herdrchat_space", ...DIGITS.map((d) => `herdrchat_digit_${d}`)];

// The composer's bindings in the app's keymap (keymap.js says when).
export function bindComposerKeys(cx) {
  const b = [];
  for (const ctx of CONTEXTS) {
    // Sending (Enter steers, Alt+Enter queues a follow-up) is the `steer` and `followUp` shortcuts
    // (shortcuts.js), so the person can rebind them; in a menu and on an approval card Enter stays ours.
    if (ctx === "HerdrChatMenu" || CARDS.includes(ctx)) b.push({ keystroke: "enter", action: "herdrchat_enter", context: `${ctx} > Input` });
    b.push({ keystroke: "escape", action: "herdrchat_escape", context: ctx });
    // An Input's own Esc (a picker's filter field) would win over the context around it.
    b.push({ keystroke: "escape", action: "herdrchat_escape", context: `${ctx} > Input` });
  }
  for (const ctx of CARDS) for (const d of DIGITS) b.push({ keystroke: d, action: `herdrchat_digit_${d}`, context: `${ctx} > Input` });
  // Handled by the composer (pasteKey) and the picker's search field (menus.js), the two fields in these contexts.
  for (const ctx of CONTEXTS) for (const k of PLATFORM.pasteChords) b.push({ keystroke: k, action: "herdrchat_paste", context: `${ctx} > Input` });
  b.push({ keystroke: "space", action: "herdrchat_space", context: "HerdrChatQuestions > Input" });
  for (const ctx of ["HerdrChatMenu", "HerdrChatEmpty", ...CARDS]) {
    b.push({ keystroke: "up", action: "herdrchat_up", context: `${ctx} > Input` });
    b.push({ keystroke: "down", action: "herdrchat_down", context: `${ctx} > Input` });
  }
  b.push({ keystroke: "tab", action: "herdrchat_tab", context: "HerdrChatMenu" });
  b.push({ keystroke: "tab", action: "herdrchat_tab", context: "HerdrChatMenu > Input" });
  // Composer-only Tab indent / Shift+Tab outdent / Shift+Enter list continuation: never bound in HerdrChatMenu.
  for (const ctx of ["HerdrChatEmpty > Input", "HerdrChatComposer > Input"]) {
    b.push({ keystroke: "tab", action: "herdrchat_tab", context: ctx });
    b.push({ keystroke: "shift-tab", action: "herdrchat_shift_tab", context: ctx });
    b.push({ keystroke: "shift-enter", action: "herdrchat_shift_enter", context: ctx });
  }
  // The dialog card: Enter submits an input; Esc cancels (an editor keeps Enter).
  b.push({ keystroke: "enter", action: "herdrchat_dialog_enter", context: "HerdrChatDialog > Input" });
  b.push({ keystroke: "escape", action: "herdrchat_dialog_escape", context: "HerdrChatDialog" });
  b.push({ keystroke: "escape", action: "herdrchat_dialog_escape", context: "HerdrChatEditor" });
  b.push({ keystroke: PLATFORM.submitChord, action: "herdrchat_dialog_enter", context: "HerdrChatEditor > Input" });
  cx.bind_keys(b);
}

// Fuzzy-ish rank: prefix > word start > substring > subsequence.
export function rank(name, q) {
  if (!q) return 1;
  const n = name.toLowerCase();
  q = q.toLowerCase();
  if (n.startsWith(q)) return 4 - n.length / 1000;
  if (n.split(/[-:_/ ]/).some((w) => w.startsWith(q))) return 3 - n.length / 1000;
  if (n.includes(q)) return 2 - n.length / 1000;
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length ? 1 - n.length / 1000 : 0;
}

// A skill in the text is a pill (an inline token): its text is the command
// (`/skill:diagnose`), so the value reads as typed; the pill shows its name.
export const skillToken = (s) => ({ id: `skill:${s.command}`, text: `/${s.command}`, label: s.name });

/** Inline Mention Deck pill token metadata for an @image, @attachment, @terminal/agent, or @file selection. */
export function mentionToken(itemOrText) {
  if (itemOrText && typeof itemOrText === "object" && itemOrText.kind === "image") {
    const idx = Math.max(1, Number(itemOrText.index) || 1);
    const detail = String(itemOrText.detail ?? "").replace(/:/g, " ");
    return {
      id: `mention:img:${idx}:${detail}`,
      text: `[Image ${idx}]`,
      label: `Image ${idx}`,
    };
  }
  if (itemOrText && typeof itemOrText === "object" && itemOrText.kind === "attachment") {
    const idx = Math.max(1, Number(itemOrText.index) || 1);
    const imgIdx = itemOrText.imageIndex ? Math.max(1, Number(itemOrText.imageIndex)) : null;
    const rawTitle = String(itemOrText.title ?? `Attachment ${idx}`).replace(/\s+/g, " ").trim();
    const short = rawTitle.length > 26 ? `${rawTitle.slice(0, 25)}…` : rawTitle;
    const src = String(itemOrText.source ?? "browser").replace(/:/g, "");
    const refText = imgIdx ? `[Image ${imgIdx}: ${short}]` : `[Element ${idx}: ${short}]`;
    return {
      id: `mention:att:${src}:${idx}:${short}`,
      text: refText,
      label: `${imgIdx ?? idx} · ${short}`,
    };
  }
  if (itemOrText && typeof itemOrText === "object" && itemOrText.kind === "hc") {
    const addr = String(itemOrText.address ?? "");
    const label = itemOrText.name ? `${addr} · ${itemOrText.name}` : addr;
    return {
      id: `mention:hc:${itemOrText.provider ?? ""}:${itemOrText.status ?? ""}:${addr}`,
      text: addr,
      label,
    };
  }
  const raw = String(itemOrText ?? "");
  if (raw.startsWith("@")) {
    const path = raw.slice(1);
    return { id: `mention:file:${path}`, text: raw, label: baseName(path) || path };
  }
  return { id: `mention:hc:::${raw}`, text: raw, label: raw };
}

/** Parses `mention:...` inline token ids back into badge metadata. */
export function parseMentionTokenId(id) {
  if (typeof id !== "string") return null;
  if (id.startsWith("mention:img:")) {
    const parts = id.split(":");
    return { kind: "image", index: Number(parts[2]) || 1, detail: parts.slice(3).join(":") };
  }
  if (id.startsWith("mention:att:")) {
    const parts = id.split(":");
    return { kind: "attachment", source: parts[2] || "browser", index: Number(parts[3]) || 1, title: parts.slice(4).join(":") };
  }
  if (id.startsWith("mention:file:")) return { kind: "file", path: id.slice(13) };
  if (id.startsWith("mention:hc:")) {
    const parts = id.split(":");
    return { kind: "hc", provider: parts[2] || null, status: parts[3] || "", address: parts.slice(4).join(":") };
  }
  return null;
}

// An image chip's thumbnail: a fixed box, so the composer keeps its height while the image loads.
const THUMB = { w: 64, h: 48 };

const SPARK_HEX = "#905bff";
const SPARK_DEEP = "#6d3bff";

/**
 * Pure descriptor for the static, zero-lag max-effort violet glow inside the composer.
 * Uses smooth Metal GPU oklab gradients (`paint_path`) when available so there are zero
 * horizontal step seams and zero background re-renders.
 */
export function maxEffortGlowSpec() {
  return {
    height: 76,
    baseStops: [
      { color: alpha(SPARK_HEX, 0.22), at: 0 },
      { color: alpha(SPARK_HEX, 0), at: 0.92 },
    ],
    coreStops: [
      { color: alpha(SPARK_DEEP, 0.18), at: 0 },
      { color: alpha(SPARK_HEX, 0), at: 0.42 },
    ],
  };
}

function maxEffortGlow(cx, active) {
  if (!active) return null;
  const spec = maxEffortGlowSpec();
  const canPaint = Boolean(cx?.paint_path && PathBuilder?.fill && Background?.linear_gradient && Background?.stop);
  const layer = div().id("composer-max-glow").absolute().left(0).right(0).bottom(0).h(spec.height).rounded_b(19).overflow_hidden();

  if (canPaint) {
    const rect = () => PathBuilder.fill()
      .move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const baseGrad = Background.linear_gradient(
      0,
      Background.stop(spec.baseStops[0].color, spec.baseStops[0].at),
      Background.stop(spec.baseStops[1].color, spec.baseStops[1].at),
    ).color_space("oklab");
    const coreGrad = Background.linear_gradient(
      0,
      Background.stop(spec.coreStops[0].color, spec.coreStops[0].at),
      Background.stop(spec.coreStops[1].color, spec.coreStops[1].at),
    ).color_space("oklab");
    return layer
      .child(cx.paint_path(rect(), baseGrad).absolute().inset(0))
      .child(cx.paint_path(rect(), coreGrad).absolute().inset(0));
  }

  // Soft 12-step fallback when paint_path isn't present in headless test stubs
  const steps = Array.from({ length: 12 }, (_, i) => {
    const frac = (i + 1) / 12;
    return { h: Math.round(spec.height * frac), a: Number((0.014 * (1 - frac * 0.45)).toFixed(4)) };
  });
  return layer
    .children(steps.map((b, i) => div().id(`composer-glow-${i}`).absolute().left(0).right(0).bottom(0).h(b.h).rounded_b(19).bg(alpha(SPARK_HEX, b.a))));
}

/** The field grows to this many rows, then scrolls. */
const MAX_ROWS = 10;

export class Composer {
  // `skills()`: the chat's skill commands, [{command, name}] (main.js).
  // `onRemoveChip(chip)`: an image chip's ✕.
  constructor(cx, { onChange, onPasteOther, onRemoveChip, placeholder, skills, markdownTokens } = {}) {
    this.skills = skills ?? (() => []);
    this.onRemoveChip = onRemoveChip;
    this.onChange = onChange;
    this.onPasteOther = onPasteOther;
    this.markdownTokens = markdownTokens ?? MARKDOWN_TOKENS;
    this.value = "";
    this.cursor = 0; // where the last edit ended: fallback when selected_range is unavailable
    this.chips = []; // {path (null: a paste still being saved), size, label, pending}: `size` as the host reads it (protocol.md v3.7), else null
    this.attachments = []; // {id, title, subtitle, text, source, chips}: annotation/element cards above the composer
    this.drawn = []; // debug only: what each chip was last drawn as ("spinner", "thumbnail", "file"): the dump's chipsDrawn
    this.menu = null; // {kind: "slash"|"files", query, items, sel, start}
    this.history = null; // {list, i, text}
    this.focused = false;
    this._syncing = false;
    this._taMetrics = null;
    this.initTextarea(placeholder ?? "Message…");
  }

  initTextarea(placeholder) {
    this.placeholder = placeholder ?? "Message…";
    this.ta = TextareaState.new({ placeholder: this.placeholder });
    this.ta.set_auto_grow(1, MAX_ROWS);
    this.ta.on("change", (_e, cx) => {
      if (this._syncing) return;
      const before = this.value;
      this.value = this.ta.value();
      this.cursor = this.selectedRange(editEnd(before, this.value)).end;
      if (this.history && this.value !== this.history.text) this.history = null;
      this.pillTyped(before);
      this.syncMarkdownTokens(before);
      this.onChange?.(cx);
    });
    this.ta.on("focus", (_e, cx) => { this.focused = true; cx?.notify?.(); });
    this.ta.on("blur", (_e, cx) => { this.focused = false; cx?.notify?.(); });
    this.ta.on("paste_other", (_e, cx) => this.onPasteOther?.(cx));
  }

  withSyncing(fn) {
    const prev = this._syncing;
    this._syncing = true;
    try {
      return fn();
    } finally {
      this._syncing = prev;
    }
  }

  /** Updates the composer placeholder cleanly when the active provider changes. */
  setPlaceholder(next) {
    const target = next ?? "Message…";
    if (target === this.placeholder) return;
    this.placeholder = target;
    if (typeof this.ta?.set_placeholder === "function") {
      this.ta.set_placeholder(target);
      return;
    }
    const content = this.ta?.content?.() ?? this.value;
    const sel = this.selectedRange();
    const wasFocused = this.focused;
    this.ta?.release?.();
    this.initTextarea(target);
    if (this.value || (typeof content === "object" && content?.text)) {
      this.withSyncing(() => {
        this.ta.set_value(content);
        this.ta.set_selected_range?.(sel);
      });
    }
    if (wasFocused) this.ta.focus();
  }

  /** Toggle Option #2 inline line-start markdown tokens (`•` / `|`) at runtime. */
  setMarkdownTokens(on) {
    this.markdownTokens = Boolean(on);
    this.set(exportMessage(this.value, this.tokens()), this.selectedRange());
  }

  selectedRange(fallbackEnd = this.cursor) {
    const len = this.value.length;
    try {
      const r = this.ta?.selected_range?.();
      if (r && typeof r.start === "number" && typeof r.end === "number") {
        const start = Math.max(0, Math.min(len, r.start));
        const end = Math.max(start, Math.min(len, r.end));
        return { start, end };
      }
    } catch {}
    const pos = Math.max(0, Math.min(len, fallbackEnd ?? len));
    return { start: pos, end: pos };
  }

  // One of PLATFORM.pasteChords: the clipboard's text where the cursor is, as Ctrl+V puts it (the
  // field's change event follows), else what a paste of no text does (an image).
  pasteKey(cx) {
    const text = cx.read_from_clipboard();
    if (text) this.ta.replace(text);
    else this.onPasteOther?.(cx);
  }

  focus() {
    this.ta.focus();
  }

  // The text, with its skill commands, @mention pills, and Option #2 markdown markers as inline tokens.
  set(text, range = null) {
    const skills = this.skillSpans(text);
    const mentions = this.tokens().filter((t) =>
      t?.token?.id?.startsWith("mention:") &&
      t.range && t.range.start >= 0 && t.range.end <= text.length &&
      text.slice(t.range.start, t.range.end) === t.token.text &&
      !skills.some((s) => s.range.start < t.range.end && s.range.end > t.range.start));
    const taken = [...skills, ...mentions];
    const md = this.markdownTokens
      ? findLineStartMarkers(text).filter((m) => !taken.some((s) => s.range.start < m.range.end && s.range.end > m.range.start))
      : [];
    const tokens = [...taken, ...md].sort((a, b) => a.range.start - b.range.start);
    this.withSyncing(() => {
      this.ta.set_value(tokens.length ? { text, tokens } : text);
      this.value = text;
      const target = range ?? { start: text.length, end: text.length };
      this.cursor = target.end;
      this.ta.set_selected_range(target);
    });
  }

  // Where `/command` of a known skill stands as a word in `text`.
  skillSpans(text) {
    const out = [];
    for (const s of this.skills()) {
      const word = `/${s.command}`;
      const re = new RegExp(`(^|\\s)${escapeRe(word)}(?=\\s|$)`, "g");
      for (const m of text.matchAll(re)) out.push({ range: { start: m.index + m[1].length, end: m.index + m[1].length + word.length }, token: skillToken(s) });
    }
    return out.sort((a, b) => a.range.start - b.range.start);
  }

  tokens() {
    return this.ta.tokens?.() ?? [];
  }

  // What to send: attachment payloads (if any) + text (line-start markdown tokens -> raw `- ` / `> `,
  // skill pills -> leading `/command`s in order).
  message() {
    const pills = this.skillPills();
    const attTexts = this.attachments.map((a) => a.text.trim()).filter(Boolean);
    if (!pills.length) {
      const body = exportMessage(this.value, this.tokens()).trim();
      return [...attTexts, body].filter(Boolean).join("\n\n");
    }
    const text = this.value;
    const mdTokens = this.tokens().filter((t) => t?.token?.id?.startsWith("md:"));
    const sliceExport = (from, to) => {
      const sub = text.slice(from, to);
      const local = mdTokens
        .filter((m) => m.range && m.range.start >= from && m.range.end <= to)
        .map((m) => ({ ...m, range: { start: m.range.start - from, end: m.range.end - from } }));
      return exportMessage(sub, local);
    };
    let rest = "";
    let at = 0;
    for (const { range, token } of pills) {
      if (range.start < at || range.end > text.length) continue;
      rest += sliceExport(at, range.start);
      if (rest.trim()) rest += token.label ?? token.text.slice(1);
      at = range.end;
    }
    rest = (rest + sliceExport(at, text.length)).trim();
    const body = [...attTexts, rest].filter(Boolean).join("\n\n");
    const lead = [...new Set(pills.map((p) => p.token.text))].join(" ");
    return `${lead}${body ? ` ${body}` : ""}`;
  }

  // The skill pills in the text, in order.
  skillPills() {
    const len = this.value.length;
    return this.tokens()
      .filter((t) => t?.token?.id?.startsWith("skill:") && t.range && t.range.start >= 0 && t.range.end <= len && t.range.start <= t.range.end)
      .sort((a, b) => a.range.start - b.range.start);
  }

  // Smart Shift+Enter markdown continuation (or plain newline when not in a list/quote).
  shiftEnter() {
    const sel = this.selectedRange();
    const res = applyShiftEnter(this.value, sel);
    if (!res) {
      this.withSyncing(() => {
        this.ta.replace("\n");
        this.value = this.ta.value();
        this.cursor = this.selectedRange().end;
      });
      this.syncMarkdownTokens("");
      return true;
    }
    this.set(res.text, res.range);
    return true;
  }

  // Tab / Shift+Tab line indentation (2 spaces). Returns false if nothing changed.
  indent(outdent = false) {
    const sel = this.selectedRange();
    const res = indentLines(this.value, sel, outdent);
    if (!res.changed) return false;
    this.set(res.text, res.range);
    return true;
  }

  canOutdent() {
    return hasLeadingIndent(this.value, this.selectedRange());
  }

  // Option #2: convert newly typed line-start `- ` / `* ` / `> ` markers into inline tokens.
  // Safely handles Backspace / mid-token value mutations without throwing.
  syncMarkdownTokens(before = "") {
    if (!this.markdownTokens || typeof this.ta?.replace_range_with_token !== "function" || typeof this.ta?.selected_range !== "function") return;
    const text = this.value;
    const sel = this.selectedRange();
    const deleting = before.length > text.length;
    this.withSyncing(() => {
      try {
        const existing = this.tokens();
        const markers = findLineStartMarkers(text);
        const isValidSpan = (r) => Boolean(r && r.start >= 0 && r.end <= text.length && r.start < r.end);
        const isValidMd = (t) =>
          isValidSpan(t?.range) &&
          markers.some((m) => m.range.start === t.range.start && m.range.end === t.range.end && m.token.id === t.token.id && m.token.text === t.token.text);
        // Drop any stale md: tokens whose range is out of bounds or no longer a valid line-start marker.
        if (existing.some((t) => t?.token?.id?.startsWith("md:") && !isValidMd(t))) {
          const clean = existing.filter((t) => (t?.token?.id?.startsWith("md:") ? isValidMd(t) : isValidSpan(t?.range)));
          this.ta.set_value(clean.length ? { text, tokens: clean } : text);
          this.ta.set_selected_range(sel);
          return;
        }

        let converted = false;
        for (const { range, token } of markers) {
          if (!isValidSpan(range)) continue;
          if (existing.some((t) => t.range && t.range.start < range.end && t.range.end > range.start)) continue;
          if (sel.start > range.start && sel.start < range.end) continue;
          if (deleting && sel.start === sel.end && sel.start >= range.start && sel.start <= range.end) continue;
          this.ta.replace_range_with_token(range, token);
          converted = true;
        }
        if (converted) {
          this.value = this.ta.value();
          const clamped = {
            start: Math.min(sel.start, this.value.length),
            end: Math.min(sel.end, this.value.length),
          };
          this.ta.set_selected_range(clamped);
          this.cursor = clamped.end;
        }
      } catch {
        this.markdownTokens = false;
      }
    });
  }

  // A skill command typed out in full, then a space or newline: a pill.
  pillTyped(before) {
    if (this.value.length !== before.length + 1 || !/\s/.test(this.value[this.cursor - 1] ?? "")) return;
    const head = this.value.slice(0, this.cursor - 1);
    const m = /(^|\s)\/(\S+)$/.exec(head);
    const s = m && this.skills().find((x) => x.command === m[2] || x.name === m[2]);
    if (!s) return;
    const start = head.length - m[2].length - 1;
    if (this.tokens().some((t) => t.range.start < head.length && t.range.end > start)) return;
    this.withSyncing(() => {
      this.ta.set_selected_range({ start, end: head.length });
      this.ta.replace_with_token(skillToken(s));
      this.ta.set_selected_range({ start: this.cursor, end: this.cursor });
      this.value = this.ta.value();
    });
  }

  // A skill picked from the Mention Deck: a pill in place of the "/query" being typed.
  insertSkill(s) {
    const tok = skillToken(s);
    const m = this.menu;
    const cur = this.selectedRange().end;
    const start = m?.start ?? cur;
    const end = m ? Math.min(this.value.length, start + 1 + (m.query?.length ?? 0)) : cur;
    const tail = this.value.slice(end);
    const padAfter = tail && /^\s/.test(tail) ? "" : " ";
    if (typeof this.ta?.replace_with_token === "function") {
      this.withSyncing(() => {
        this.ta.set_selected_range({ start, end });
        this.ta.replace_with_token(tok);
        if (padAfter) this.ta.replace(padAfter);
        this.value = this.ta.value();
        this.cursor = start + tok.text.length + padAfter.length;
        this.ta.set_selected_range({ start: this.cursor, end: this.cursor });
      });
    } else {
      const v = `${this.value.slice(0, start)}${tok.text}${padAfter}${tail}`;
      const pos = start + tok.text.length + padAfter.length;
      this.set(v, { start: pos, end: pos });
    }
    this.menu = null;
  }

  // `pending`: an image the host is still saving (main.js attachImage, pasteImage); it gets the thumbnail's
  // box with a spinner. A pasted one has no file yet (`path` null) until the host answers.
  addChip(path, { pending = false, size = null, label = null } = {}) {
    const chip = { path, size, label: label ?? baseName(path), pending };
    this.chips.push(chip);
    return chip;
  }

  removeChip(i) {
    const [ch] = this.chips.splice(i, 1);
    if (ch) this.onRemoveChip?.(ch);
  }

  addAttachment({ id = null, title, subtitle = "Attachment", text = "", source = null, chips = [] }) {
    const att = {
      id,
      title: String(title || "Attachment"),
      subtitle: String(subtitle || "Attachment"),
      text: String(text || ""),
      source,
      chips: [...chips],
    };
    this.attachments.push(att);
    return att;
  }

  removeAttachment(i) {
    const [att] = this.attachments.splice(i, 1);
    if (!att) return;
    for (const ch of att.chips ?? []) {
      const idx = this.chips.indexOf(ch);
      if (idx >= 0) this.removeChip(idx);
    }
  }

  clear() {
    this.set("");
    this.chips = [];
    this.attachments = [];
    this.menu = null;
    this.history = null;
  }

  context() {
    // A menu, or a select/confirm dialog while nothing is typed: ↑ ↓ Enter choose.
    if (this.menu?.items?.length || (this.dialogKeys && !this.value.trim())) return "HerdrChatMenu";
    if (this.askCard && !this.value.trim()) return this.askCard === "questions" ? "HerdrChatQuestions" : "HerdrChatAsk";
    if ((!this.value.trim() && !this.attachments.length) || (this.history && this.value === this.history.text)) return "HerdrChatEmpty";
    return "HerdrChatComposer";
  }

  // Up/Down through the prompts sent before (newest first).
  recall(list, dir) {
    if (!list.length) return false;
    if (!this.history) {
      if (dir > 0) return false;
      this.history = { list, i: -1, draft: this.value };
    }
    const i = this.history.i - dir; // up = older = higher index
    if (i < 0) {
      const draft = this.history.draft ?? "";
      this.history = null;
      this.set(draft);
      return true;
    }
    if (i >= this.history.list.length) return false;
    this.history.i = i;
    this.history.text = this.history.list[i];
    this.set(this.history.text);
    return true;
  }

  // What the text asks for: "/cmd" alone (every command), "/name" being
  // typed anywhere else (skills only: the rest need the whole message), or
  // "@query" at the end.
  wanted() {
    const v = this.value;
    const inPill = (at) => this.tokens().some((t) => t.range.start <= at && t.range.end > at);
    const slash = /^\/([^\s]*)$/.exec(v);
    if (slash && !inPill(0)) return { kind: "slash", query: slash[1], start: 0 };
    const head = v.slice(0, this.selectedRange().end);
    const mid = /(^|\s)\/([^\s/]*)$/.exec(head);
    if (mid) {
      const start = head.length - mid[2].length - 1;
      if (!inPill(start)) return { kind: "slash", query: mid[2], start, skillsOnly: true };
    }
    const at = /(^|\s)@([^\s@]*)$/.exec(head);
    if (at) {
      const start = head.length - at[2].length - 1;
      if (!inPill(start)) return { kind: "files", query: at[2], start };
    }
    return null;
  }

  moveSel(d) {
    const m = this.menu;
    if (!m?.items?.length) return;
    m.sel = (m.sel + d + m.items.length) % m.items.length;
    follow(m);
  }

  // Replace "@query" at the end with "@path " and a Mention Deck inline pill.
  insertFile(path) {
    this.insertMention(`@${path}`);
  }

  // Replace "@query" at the cursor with an @mention inline pill (literal text preserved in value).
  insertMention(itemOrText) {
    const tok = mentionToken(itemOrText);
    const cur = this.selectedRange().end;
    const head = this.value.slice(0, cur);
    const m = /(^|\s)@([^\s@]*)$/.exec(head);
    if (m && typeof this.ta?.replace_with_token === "function") {
      const start = m.index + m[1].length;
      const end = cur;
      const tail = this.value.slice(end);
      const padAfter = tail && /^\s/.test(tail) ? "" : " ";
      this.withSyncing(() => {
        this.ta.set_selected_range({ start, end });
        this.ta.replace_with_token(tok);
        if (padAfter) this.ta.replace(padAfter);
        this.value = this.ta.value();
        this.cursor = start + tok.text.length + padAfter.length;
        this.ta.set_selected_range({ start: this.cursor, end: this.cursor });
      });
    } else if (m) {
      const start = m.index + m[1].length;
      const v = `${this.value.slice(0, start)}${tok.text} ${this.value.slice(cur)}`;
      this.set(v, { start: start + tok.text.length + 1, end: start + tok.text.length + 1 });
    } else {
      this.insertInlineRef(itemOrText);
    }
    this.menu = null;
  }

  /** Inserts an inline Mention Deck pill (e.g. [Image 1]) directly at the current cursor position. */
  insertInlineRef(itemOrText) {
    const tok = mentionToken(itemOrText);
    const sel = this.selectedRange();
    const beforeChar = sel.start > 0 ? this.value[sel.start - 1] : "";
    const afterChar = sel.end < this.value.length ? this.value[sel.end] : "";
    const padBefore = beforeChar && !/\s/.test(beforeChar) ? " " : "";
    const padAfter = afterChar && /\s/.test(afterChar) ? "" : " ";
    if (typeof this.ta?.replace_with_token === "function") {
      this.withSyncing(() => {
        this.ta.set_selected_range(sel);
        if (padBefore) this.ta.replace(padBefore);
        this.ta.replace_with_token(tok);
        if (padAfter) this.ta.replace(padAfter);
        this.value = this.ta.value();
        this.cursor = sel.start + padBefore.length + tok.text.length + padAfter.length;
        this.ta.set_selected_range({ start: this.cursor, end: this.cursor });
      });
    } else {
      const next = `${this.value.slice(0, sel.start)}${padBefore}${tok.text}${padAfter}${this.value.slice(sel.end)}`;
      const pos = sel.start + padBefore.length + tok.text.length + padAfter.length;
      this.set(next, { start: pos, end: pos });
    }
    this.menu = null;
  }

  /** Removes a clicked Mention Deck or skill pill and shifts subsequent inline tokens cleanly. */
  handleTokenClick(ev, cx) {
    const id = ev?.token?.id;
    if (!id || (!id.startsWith("mention:") && !id.startsWith("skill:"))) return false;
    const r = ev.range;
    if (!r || r.start < 0 || r.end > this.value.length || r.start >= r.end) return false;
    const delEnd = this.value[r.end] === " " ? r.end + 1 : r.end;
    const delta = delEnd - r.start;
    const nextText = this.value.slice(0, r.start) + this.value.slice(delEnd);
    const nextTokens = [];
    for (const t of this.tokens()) {
      if (!t?.range) continue;
      if (t.range.start < delEnd && t.range.end > r.start) continue;
      nextTokens.push(t.range.start >= delEnd ? { range: { start: t.range.start - delta, end: t.range.end - delta }, token: t.token } : t);
    }
    this.withSyncing(() => {
      this.ta.set_value(nextTokens.length ? { text: nextText, tokens: nextTokens } : nextText);
      this.value = nextText;
      this.cursor = r.start;
      this.ta.set_selected_range?.({ start: r.start, end: r.start });
    });
    this.onChange?.(cx);
    cx?.notify?.();
    return true;
  }

  // The composer card (visual-v2.md §1): the text, image chips, then the
  // footer row `c.footer` (model, thinking, context; statuses, ⋯) and the
  // send / stop button. `c` is the view's render context (cards.js).
  view(t, c) {
    this.drawn = [];
    const linkedChips = new Set(this.attachments.flatMap((a) => a.chips ?? []));
    const attCards = this.attachments.map((att, i) => {
      const loading = (att.chips ?? []).some((ch) => ch.pending);
      const firstChip = (att.chips ?? []).find((ch) => this.chips.includes(ch));
      const imageIndex = firstChip ? this.chips.indexOf(firstChip) + 1 : null;
      const refItem = { kind: "attachment", index: i + 1, imageIndex, title: att.title, subtitle: att.subtitle, source: att.source || "browser" };
      const badge = h_flex().id(`att-ref-${i}`).w(34).h(34).flex_none().rounded(6).border_1().border_color(t.border).bg(t.surface)
        .items_center().justify_center().cursor_pointer()
        .tooltip(`Click to reference ${mentionToken(refItem).text} at cursor`)
        .on_click((_e, cx) => { cx.stop_propagation(); this.insertInlineRef(refItem); this.focus(); this.onChange?.(cx); cx.notify(); })
        .child(loading
          ? spinner(14, t.muted)
          : h_flex().w(20).h(20).rounded_full().bg(t.accent).text_color(t.solid_foreground)
            .items_center().justify_center().text_size(11).font_semibold().child(String(imageIndex ?? i + 1)));
      const rm = div().id(`att-x-${i}`).absolute().top(5).right(5).p(2).rounded(4).cursor_pointer()
        .text_color(t.muted).hover((s) => s.text_color(t.foreground).bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.removeAttachment(i); cx.notify(); })
        .child(icon("x", 11));
      return h_flex().id(`att-${i}`).relative().flex_none().max_w(280).p(6).pr(26).gap(10).items_center()
        .rounded(10).border_1().border_color(t.border).bg(t.raised)
        .child(badge)
        .child(v_flex().min_w(0).gap(1)
          .child(div().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(att.title))
          .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(att.subtitle)))
        .child(rm);
    });
    const chips = this.chips.flatMap((ch, i) => {
      if (linkedChips.has(ch)) return [];
      const refItem = { kind: "image", index: i + 1, label: `Image ${i + 1}`, detail: ch.label || "Attached image" };
      const refBadge = h_flex().id(`chip-ref-${i}`).absolute().top(4).left(4).h(18).min_w(18).px(4).rounded(5)
        .items_center().justify_center().cursor_pointer()
        .bg(alpha(t.background, 0.82)).border_1().border_color(alpha(t.border, 0.9))
        .text_size(10.5).font_semibold().text_color(t.foreground)
        .hover((s) => s.bg(t.accent ?? t.foreground).text_color(t.solid_foreground ?? t.background))
        .tooltip(`Click to insert [Image ${i + 1}] at cursor (or type @${i + 1})`)
        .on_click((_e, cx) => { cx.stop_propagation(); this.insertInlineRef(refItem); this.focus(); this.onChange?.(cx); cx.notify(); })
        .child(String(i + 1));
      const x = div().id(`chip-x-${i}`).cursor_pointer().rounded(4).hover((s) => s.text_color(t.foreground).bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.removeChip(i); cx.notify(); }).child(icon("x", 11));
      const thumb = ch.pending
        ? h_flex().id(`chip-${i}`).flex_none().rounded(10).border_1().border_color(t.border)
          .child(h_flex().w(THUMB.w).h(THUMB.h).items_center().justify_center().child(spinner(16, t.muted)))
        : thumbnail(`chip-${i}`, ch, THUMB.w, THUMB.h, c);
      this.drawn.push(ch.pending ? "spinner" : thumb ? "thumbnail" : "file");
      if (thumb) {
        return [div().relative().flex_none().child(thumb.tooltip(ch.pending ? "Attaching…" : `${ch.label} · click #${i + 1} to mention inline`))
          .child(refBadge)
          .child(x.absolute().top(4).right(4).p(1).bg(t.raised).border_1().border_color(t.border).text_color(t.muted))];
      }
      return [fileChip(`chip-${i}`, ch.label, t).pr(6).bg(t.raised).child(x)];
    });
    const colW = c.colW ?? null;
    let contentWidth = Math.max(120, (colW ?? 752) - 56);
    if (this._taMetrics?.availableWidth > 0) {
      const delta = colW && this._taMetrics.colW ? colW - this._taMetrics.colW : 0;
      contentWidth = Math.max(120, this._taMetrics.availableWidth + delta);
    }
    const lineHeight = this._taMetrics?.lineHeight > 0 ? this._taMetrics.lineHeight : 21.5;
    const quoteBars = quoteBarRanges(this.value, contentWidth, lineHeight, { markdownTokens: this.markdownTokens });
    const hasQuotes = quoteBars.length > 0;
    // The bars lie behind the field and can't follow its scroll (Herdr doesn't tell it): once it may scroll,
    // each quote's own marker draws its bar, in the text.
    const rail = hasQuotes && fitsRows(this.value, contentWidth, MAX_ROWS);

    let wrap = div().id("composer-box").relative().w_full().min_w(0).key_context(this.context());
    for (const a of ACTIONS) wrap = wrap.on_action(a, (_e, cx) => c.action(a, cx));
    if (PLATFORM.pasteChords.length) wrap = wrap.on_action("herdrchat_paste", (_e, cx) => this.pasteKey(cx));
    if (rail) {
      const barColor = t.muted ?? t.dim ?? t.foreground;
      wrap = wrap.child(
        div().id("composer-quote-bars").absolute().inset(0).overflow_hidden()
          .children(quoteBars.map((b, idx) =>
            div().id(`composer-quote-bar-${idx}`).absolute()
              .left(5 + Math.min(24, b.indent * 4))
              .top(b.top)
              .w(2.5)
              .h(b.height)
              .rounded(1.5)
              .bg(barColor),
          )),
      );
    }
    wrap = wrap.child(Textarea.new(this.ta).w_full().pl(hasQuotes ? 14 : 6).pr(6).pt(2).pb(8).text_size(14.5).text_color(t.foreground).bg(alpha(t.background, 0))
      .token((tok, _cx) => {
        if (tok.line_height > 0 && tok.available_width > 0) {
          this._taMetrics = { lineHeight: tok.line_height, availableWidth: tok.available_width, colW };
        }
        return inlineTokenEl(tok, t, { hasQuoteGutter: rail });
      })
      .on_token_click((ev, cx) => this.handleTokenClick(ev, cx)));
    const working = c.working;
    const maxEffort = Boolean(c.maxEffort);
    const typed = Boolean(this.value.trim() || this.chips.length || this.attachments.length);
    const stop = working && !typed;
    const mentionOpen = this.menu?.kind === "files";
    const plusBtn = h_flex().id("composer-plus").flex_none().w(32).h(32).rounded(10).items_center().justify_center().cursor_pointer()
      .bg(alpha(t.foreground, mentionOpen ? 0.12 : 0.06))
      .text_color(mentionOpen ? t.foreground : t.muted)
      .hover((s) => s.bg(alpha(t.foreground, 0.12)).text_color(t.foreground))
      .tooltip(mentionOpen ? "Close mentions (Esc)" : "Add context (@ mentions & files)")
      .on_click((_e, cx) => c.action("herdrchat_open_mentions", cx))
      .child(icon("plus", 16));
    // The composer has the keyboard here: a stop key the field keeps (Ctrl+C off macOS) wouldn't stop.
    const stopKey = keyHint("stop", { inFields: true });
    const btn = h_flex().id(stop ? "stop" : "send").flex_none().w(32).h(32).rounded(10).items_center().justify_center().cursor_pointer()
      .bg(stop ? t.foreground : typed ? t.solid : alpha(t.foreground, 0.08))
      .text_color(stop ? t.background : typed ? t.solid_foreground : t.dim)
      .when(stop || typed, (e) => e.hover((s) => s.opacity(0.88)))
      .tooltip(stop ? `Stop (Esc${stopKey ? ` · ${stopKey}` : ""})` : working ? "Steer (Enter)" : "Send (Enter)")
      .on_click((_e, cx) => c.action(stop ? "herdrchat_stop" : "herdrchat_enter", cx))
      .child(icon(stop ? "square" : "arrow-up", stop ? 11 : 15));
    const glow = maxEffortGlow(c.cx, maxEffort);
    const borderCol = maxEffort
      ? alpha(SPARK_HEX, this.focused ? 0.58 : 0.40)
      : this.focused ? alpha(t.foreground, 0.22) : alpha(t.border ?? t.input, 0.9);
    return v_flex().relative().overflow_hidden().w_full().rounded(20).px(10).pt(12).pb(10).border_1().border_color(borderCol).bg(t.surface)
      .when(this.focused, (e) => e.shadow_md())
      .when(!this.focused, (e) => e.shadow_sm())
      .when(Boolean(glow), (e) => e.child(glow))
      .when(attCards.length > 0, (e) => e.child(h_flex().pb(8).gap(8).flex_wrap().children(attCards)))
      .child(wrap)
      .when(chips.length > 0, (e) => e.child(h_flex().px(4).pb(8).gap(6).flex_wrap().children(chips)))
      .child(h_flex().h(34).gap(6).items_center()
        .child(plusBtn)
        .child(h_flex().flex_1().min_w(0).gap(2).items_center().overflow_hidden().child(c.footer ?? div())) // clips, never under the button
        .child(btn));
  }
}

// Renders inline composer tokens: skill pills, @mention Deck pills, and Option #2 markdown markers (`•` / `|`).
function inlineTokenEl(tok, t, { hasQuoteGutter = false } = {}) {
  if (tok.token.id.startsWith("skill:")) return skillPillEl(tok, t);
  if (tok.token.id.startsWith("mention:")) return mentionPillEl(tok, t);
  if (tok.token.id.startsWith("md:bullet")) {
    const h = Math.max(18, Math.min(22, Math.round(tok.line_height) - 2));
    return h_flex().h(h).px(3).items_center().justify_center().text_size(14).font_semibold()
      .text_color(tok.selected ? t.foreground : t.accent)
      .when(tok.selected, (e) => e.rounded(4).bg(alpha(t.accent, 0.25)))
      .child("•");
  }
  if (tok.token.id.startsWith("md:quote")) {
    const h = Math.max(18, Math.min(22, Math.round(tok.line_height) - 2));
    if (hasQuoteGutter) {
      return div().w(tok.selected ? 3 : 1).h(h)
        .when(tok.selected, (e) => e.rounded(2).bg(alpha(t.accent ?? t.foreground, 0.3)));
    }
    return h_flex().h(h).px(4).items_center().justify_center()
      .when(tok.selected, (e) => e.rounded(3).bg(alpha(t.accent, 0.2)))
      .child(div().w(2.5).h(Math.max(12, h - 4)).rounded(1.5).bg(tok.selected ? t.foreground : t.muted));
  }
  return null;
}

// Inline skill pill sharing the Mention Deck pill visual language (click to remove).
function skillPillEl(tok, t) {
  if (!tok.token.id.startsWith("skill:")) return null;
  const h = Math.max(20, Math.min(24, Math.round(tok.line_height) + 1));
  return h_flex().h(h).pl(3).pr(6).gap(5).items_center().rounded(7).border_1()
    .border_color(tok.selected ? alpha(t.accent, 0.55) : alpha(t.accent, 0.32))
    .bg(alpha(t.accent, tok.selected ? 0.28 : 0.14))
    .text_size(12.5).font_medium().text_color(t.accent).cursor_pointer()
    .child(mentionBadge({ kind: "skill" }, t, true))
    .child(div().max_w(160).truncate().child(tok.token.label ?? tok.token.text))
    .child(icon("x", 10).text_color(t.dim));
}

// Compact Mention Deck pill rendered inside the composer for @terminal/@file mentions (click to remove).
function mentionPillEl(tok, t) {
  const meta = parseMentionTokenId(tok.token.id);
  if (!meta) return null;
  const h = Math.max(20, Math.min(24, Math.round(tok.line_height) + 1));
  return h_flex().h(h).pl(3).pr(6).gap(5).items_center().rounded(7).border_1()
    .border_color(tok.selected ? alpha(t.accent, 0.5) : alpha(t.border, 0.7))
    .bg(tok.selected ? alpha(t.accent, 0.24) : alpha(t.foreground, 0.08))
    .text_size(12.5).font_medium().text_color(t.foreground).cursor_pointer()
    .child(mentionBadge(meta, t, true))
    .child(div().max_w(160).truncate().child(tok.token.label ?? tok.token.text))
    .child(icon("x", 10).text_color(t.dim));
}

// Where an edit from `a` to `b` ends in `b`: after what was typed or pasted.
function editEnd(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return b.length - s;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
