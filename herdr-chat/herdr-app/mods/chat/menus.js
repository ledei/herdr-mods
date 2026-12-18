// The composer's menus (slash commands, @files) and the pickers (model,
// thinking level, permission mode, sessions). Menus filter by what's typed
// in the composer; a picker has its own filter field and takes the keyboard
// while open. Both are drawn as an overlay above the composer (main.js puts
// the card in a Popup anchored to it), never in the layout's flow: a
// window of rows that ↑↓ and the mouse wheel move, Esc or a press outside
// closes it.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { alpha, icon, plural, providerIcon, uiScale } from "./util.js";
import { rank } from "./composer.js";
import { PLATFORM } from "./platform.js";

export const ROWS = 8;
export const MENTION_ROWS = 6;
const ROW_H = 28;
const MENTION_ROW_H = 40;
export function isMentionDeck(m) {
  if (!m) return false;
  if (m.kind === "files") return true;
  if (m.kind !== "slash") return false;
  if (m.skillsOnly) return true;
  return Array.isArray(m.items) && m.items.length > 0 && m.items.every((x) => x && typeof x === "object" && x.source === "skill");
}
const menuRows = (m) => (isMentionDeck(m) ? MENTION_ROWS : ROWS);
const menuRowH = (m) => (isMentionDeck(m) ? MENTION_ROW_H : ROW_H);

// The rows on screen: `m.top` is the first, kept around the selection by the
// keys (follow) and moved on its own by the wheel (scroll).
function windowOf(items, m, rows) {
  const n = items.length;
  m.top = Math.max(0, Math.min(m.top ?? 0, Math.max(0, n - rows)));
  return { start: m.top, list: items.slice(m.top, m.top + rows) };
}

// After ↑↓: the selection on screen.
export function follow(m, rows = menuRows(m)) {
  if (m.top == null) m.top = Math.max(0, m.sel - Math.floor(rows / 2));
  if (m.sel < m.top) m.top = m.sel;
  if (m.sel >= m.top + rows) m.top = m.sel - rows + 1;
}

// The wheel: layout px (positive = up) → whole rows.
export function wheel(m, dy, n, rows = menuRows(m), rowH = menuRowH(m)) {
  m.acc = (m.acc ?? 0) + dy;
  const steps = Math.trunc(m.acc / rowH);
  if (!steps) return false;
  m.acc -= steps * rowH;
  const before = m.top ?? 0;
  m.top = Math.max(0, Math.min(before - steps, Math.max(0, n - rows)));
  return m.top !== before;
}

export function slashItems(commands, query) {
  return (commands ?? [])
    .map((c, i) => ({ c, r: Math.max(rank(c.name, query), rank(c.name.replace(/^skill:/, ""), query)), i }))
    .filter((x) => x.r > 0)
    .sort((a, b) => b.r - a.r || a.i - b.i)
    .map((x) => x.c);
}

const SOURCE = { builtin: "", extension: "ext", prompt: "prompt", skill: "skill" };

const HC_PROVIDERS = { pi: "pi", claude: "claude", "claude-code": "claude", codex: "codex", agy: "agy", antigravity: "agy", omp: "omp", "oh-my-pi": "omp", devin: "devin" };

/** Live Herdr (`hc`) terminals formatted and ranked for `@` mentions in the composer menu. */
export function hcMentionItems(terms, query, { excludeAddress = null, labelFor = null } = {}) {
  const out = [];
  for (const t of terms ?? []) {
    if (!t || t.state !== "live" || !t.address || t.address === excludeAddress) continue;
    const rawAgent = String(t.agent || t.program?.key || t.status?.app || "");
    const provider = HC_PROVIDERS[rawAgent.toLowerCase()] ?? null;
    const item = {
      kind: "hc",
      address: t.address,
      // The name the sidebar shows (the agent's name, else its tab), not the raw terminal title.
      name: labelFor?.(t)?.name || t.name || t.title || "",
      agent: rawAgent,
      provider,
      status: typeof t.status === "string" ? t.status : (t.status?.state ?? ""),
      where: labelFor?.(t)?.where || t.labels?.where || "",
    };
    if (!query) {
      out.push({ item, score: 1, index: out.length });
      continue;
    }
    const score = Math.max(
      rank(item.address, query) * 2,
      rank(item.name, query),
      rank(item.where, query),
      rank(item.agent, query),
      rank("hc", query) > 0 ? 1 : 0,
    );
    if (score > 0) out.push({ item, score, index: out.length });
  }
  if (!query) return out.map((x) => x.item);
  return out.sort((a, b) => b.score - a.score || a.index - b.index).map((x) => x.item);
}

/** Attached images and staged annotations ranked for `@` Mention Deck inline insertion. */
export function attachmentMentionItems(attachments, chips, query) {
  const q = String(query ?? "").trim();
  const linked = new Set((attachments ?? []).flatMap((a) => a?.chips ?? []));
  const raw = [];

  (chips ?? []).forEach((ch, idx) => {
    if (!ch || linked.has(ch)) return;
    raw.push({
      kind: "image",
      index: idx + 1,
      sortKey: idx + 1,
      label: `Image ${idx + 1}`,
      detail: String(ch.label || "Attached image"),
    });
  });

  (attachments ?? []).forEach((att, idx) => {
    if (!att) return;
    const firstChip = (att.chips ?? []).find((ch) => (chips ?? []).includes(ch));
    const imageIndex = firstChip ? (chips ?? []).indexOf(firstChip) + 1 : null;
    raw.push({
      kind: "attachment",
      index: idx + 1,
      imageIndex,
      sortKey: imageIndex ?? ((chips ?? []).length + idx + 1),
      title: String(att.title || `Attachment ${idx + 1}`),
      subtitle: String(att.subtitle || "Attachment"),
      source: att.source || "browser",
    });
  });

  raw.sort((a, b) => a.sortKey - b.sortKey);
  if (!q) return raw;
  const ranked = [];
  for (let i = 0; i < raw.length; i++) {
    const it = raw[i];
    const num = it.kind === "image" ? it.index : (it.imageIndex ?? it.index);
    const score = it.kind === "image"
      ? Math.max(
        rank(String(num), q) * 2,
        rank(`img${num}`, q) * 2,
        rank(`image ${num}`, q) * 2,
        rank("image", q),
        rank("img", q),
        rank(it.detail, q),
      )
      : Math.max(
        rank(String(num), q) * 2,
        rank(`img${num}`, q) * 2,
        rank(it.title, q) * 1.5,
        rank(it.subtitle, q),
        rank("image", q),
        rank("img", q),
        rank("element", q),
      );
    if (score > 0) ranked.push({ it, score, i });
  }
  return ranked.sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.it);
}

/** Tinted rounded-square Mention Deck badge shared by @ menu rows and composer pills. */
export function mentionBadge(meta, t, compact = false) {
  const size = compact ? 18 : 28;
  const rad = compact ? 4 : 7;
  const icSize = compact ? 11 : 15;
  if (meta?.kind === "image") {
    const tint = t.ansi2 ?? t.accent ?? t.foreground;
    return h_flex().w(size).h(size).flex_none().rounded(rad).bg(alpha(tint, 0.16)).items_center().justify_center()
      .child(icon("image", icSize).text_color(tint));
  }
  if (meta?.kind === "attachment") {
    const tint = t.accent ?? t.foreground;
    const glyph = meta.source === "atelier" ? "sparkles" : meta.source === "ios-sim" ? "image" : "globe";
    return h_flex().w(size).h(size).flex_none().rounded(rad).bg(alpha(tint, 0.16)).items_center().justify_center()
      .child(icon(glyph, icSize).text_color(tint));
  }
  if (meta?.kind === "hc") {
    const tint = meta.status === "error" || meta.status === "blocked" ? t.blocked : (meta.provider ? t.accent : t.muted);
    const glyph = meta.provider ? providerIcon(meta.provider, icSize) : icon("terminal", Math.max(10, icSize - 1)).text_color(tint);
    return h_flex().w(size).h(size).flex_none().rounded(rad).bg(alpha(tint, 0.16)).items_center().justify_center().child(glyph);
  }
  if (meta?.kind === "skill") {
    const tint = t.accent ?? t.foreground;
    return h_flex().w(size).h(size).flex_none().rounded(rad).bg(alpha(tint, 0.16)).items_center().justify_center()
      .child(icon("sparkles", icSize).text_color(tint));
  }
  const tint = t.ansi4 ?? t.accent;
  return h_flex().w(size).h(size).flex_none().rounded(rad).bg(alpha(tint, 0.16)).items_center().justify_center()
    .child(icon("file-text", icSize).text_color(tint));
}

// The card every menu and picker sits in. `o`: {id, pad?, radius?, onWheel(dy, cx), onOutside(cx)}; dy in layout px.
function card(t, o) {
  let el = v_flex().id(o.id).p(o.pad ?? 4).rounded(o.radius ?? 10).border_1().border_color(t.border).bg(t.popover).shadow_md();
  if (o.onWheel) el = el.on_scroll_wheel((e, cx) => { cx.stop_propagation(); o.onWheel(e.delta.y / uiScale(), cx); }); // window pt → layout px
  if (o.onOutside) el = el.on_mouse_down_out((_e, cx) => o.onOutside(cx));
  return el;
}

// menu: {kind, query, items, sel, top}; o: {onPick(index, cx), onWheel, onOutside, keys(name) → "⇧⌘M"|null}
export function menuView(menu, t, o) {
  const isDeck = isMentionDeck(menu);
  if (!menu?.items?.length) {
    if (menu?.kind === "files" && menu.loading) {
      return card(t, { id: "menu-card", pad: 6, radius: 14, onOutside: o.onOutside })
        .child(div().px(10).py(8).text_size(12).text_color(t.dim).child("Searching mentions…"));
    }
    return null;
  }
  const limit = isDeck ? MENTION_ROWS : ROWS;
  const { start, list } = windowOf(menu.items, menu, limit);
  const rows = list.map((it, k) => {
    const i = start + k;
    const sel = i === menu.sel;
    if (!isDeck) {
      let row = h_flex().id(`menu-${i}`).h(ROW_H).px(10).gap(10).items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); o.onPick(i, cx); });
      if (sel) row = row.bg(t.selected);
      const key = o.keys?.(it.name);
      return row.child(div().flex_none().text_size(12.5).text_color(t.foreground).child(`/${it.name}`))
        .when(Boolean(it.args), (e) => e.child(div().flex_none().text_size(11.5).text_color(t.dim).child(it.args)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(it.description ?? ""))
        .when(Boolean(key), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(key)))
        .when(Boolean(SOURCE[it.source]), (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(SOURCE[it.source])));
    }
    let row = h_flex().id(`menu-${i}`).h(MENTION_ROW_H).pl(8).pr(10).gap(10).items_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); o.onPick(i, cx); });
    if (sel) row = row.bg(t.selected);
    if (menu.kind === "slash") {
      const label = it.name.replace(/^skill:/, "");
      const tagText = SOURCE[it.source] === "skill" ? "Skill" : "Command";
      return row.child(mentionBadge({ kind: "skill" }, t, false))
        .child(v_flex().flex_1().min_w(0)
          .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(`/${label}`))
          .when(Boolean(it.description), (e) => e.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(it.description))))
        .child(div().flex_none().text_size(11.5).text_color(t.accent).child(tagText))
        .when(sel, (e) => e.child(icon("corner-down-left", 13).text_color(t.muted)));
    }
    if (it && typeof it === "object" && (it.kind === "image" || it.kind === "attachment")) {
      const primary = it.kind === "image" ? it.label : it.title;
      const secondary = it.kind === "image" ? it.detail : it.subtitle;
      const tagText = it.kind === "image" ? `Image #${it.index}` : (it.imageIndex ? `Image #${it.imageIndex}` : `Pick #${it.index}`);
      const tagColor = it.kind === "image" ? (t.ansi2 ?? t.accent ?? t.foreground) : (t.accent ?? t.foreground);
      return row.child(mentionBadge(it, t, false))
        .child(v_flex().flex_1().min_w(0)
          .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(primary))
          .when(Boolean(secondary), (e) => e.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(secondary))))
        .child(div().flex_none().text_size(11.5).text_color(tagColor).child(tagText))
        .when(sel, (e) => e.child(icon("corner-down-left", 13).text_color(t.muted)));
    }
    if (it && typeof it === "object" && it.kind === "hc") {
      const primary = it.name || it.address;
      const secondary = [it.name ? it.address : null, it.where || it.agent].filter(Boolean).join(" · ");
      const tagText = it.status === "working" || it.status === "error" || it.status === "blocked" ? it.status : (it.provider ? "Agent" : "Terminal");
      const tagColor = it.status === "error" || it.status === "blocked" ? t.blocked : it.status === "working" ? t.accent : t.dim;
      return row.child(mentionBadge(it, t, false))
        .child(v_flex().flex_1().min_w(0)
          .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(primary))
          .when(Boolean(secondary), (e) => e.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(secondary))))
        .child(div().flex_none().text_size(11.5).text_color(tagColor).child(tagText))
        .when(sel, (e) => e.child(icon("corner-down-left", 13).text_color(t.muted)));
    }
    const slash = it.lastIndexOf("/");
    const name = slash >= 0 ? it.slice(slash + 1) : it;
    const dir = slash >= 0 ? it.slice(0, slash) : "";
    return row.child(mentionBadge({ kind: "file", path: it }, t, false))
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(name))
        .when(Boolean(dir), (e) => e.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dir))))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child("File"))
      .when(sel, (e) => e.child(icon("corner-down-left", 13).text_color(t.muted)));
  });
  const more = menu.items.length > limit ? ` · ${start + 1}–${start + list.length} of ${menu.items.length}` : "";
  const isMentions = menu.kind === "files";
  const isSkillDeck = isDeck && menu.kind === "slash";
  const hcCount = isMentions ? menu.items.filter((x) => x && typeof x === "object" && x.kind === "hc").length : 0;
  const fileCount = isMentions ? menu.items.length - hcCount : menu.items.length;
  const countLabel = isMentions
    ? (hcCount > 0 ? `${plural(hcCount, "terminal")}${fileCount ? ` · ${plural(fileCount, "file")}` : ""}` : plural(menu.items.length, "file"))
    : plural(menu.items.length, isSkillDeck ? "skill" : "command");
  const footer = h_flex().px(isDeck ? 8 : 10).pt(isDeck ? 6 : 4).gap(10).text_size(10.5).text_color(t.dim)
    .child(div().flex_1().child(`${countLabel}${more}`))
    .child("↑↓ choose · " + (isSkillDeck ? "Enter / Tab insert" : "Enter " + (menu.kind === "slash" ? "run" : "insert") + " · Tab complete") + " · Esc close");
  return card(t, { id: "menu-card", pad: isDeck ? 6 : 4, radius: isDeck ? 14 : 10, onWheel: (dy, cx) => o.onWheel(dy, cx), onOutside: o.onOutside })
    .child(v_flex().gap(isDeck ? 2 : 1).children(rows)).child(footer);
}

// A list to choose from, with its own filter field.
// items: [{value, label, detail?, meta?, current?}]: a row is the label (one line, cut
// to fit), the detail after it (cut first), the meta at the end (never cut: counts, times).
// hint: its shortcut ("⇧⌘M"), shown by the title. scopes: {labels, index, onChange(index, cx)}:
// lists of the same things the title row switches between (Tab too).
// onQuery(cx): the list is searched elsewhere (the host: /resume); the picker shows
// what setItems() gives it, as given, and calls this when the filter changes.
// loading: no list yet (one is on its way: setItems).
export class Picker {
  constructor(kind, title, items, onChoose, { hint = null, scopes = null, empty = "Nothing matches", onQuery = null, loading = false } = {}) {
    this.kind = kind;
    this.title = title;
    this.hint = hint;
    this.scopes = scopes;
    this.empty = empty;
    this.onQuery = onQuery;
    this.progress = null; // {done, total} while the list is still being read (total 0: not known yet)
    this.onChoose = onChoose;
    this.input = InputState.new({ placeholder: "Filter…" });
    this.query = "";
    this.all = [];
    this.setItems(items);
    this.loading = loading;
    // The list shown doesn't answer the filter or scope yet (onQuery's reply is on its way):
    // Enter waits for it, and its first row is selected.
    this.stale = loading;
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.sel = 0;
      this.top = 0;
      if (this.onQuery) {
        this.stale = true;
        this.onQuery(cx);
      }
      cx.notify();
    });
  }

  // A new list. The selected row stays selected if it's still there (a list that
  // grows while it's read), else the current item's, else the first. An Enter
  // that waited for it picks now (cx).
  setItems(items, { progress = null } = {}, cx = null) {
    const was = this.all[this.sel]?.value;
    const keep = was !== undefined && !this.stale ? items.findIndex((x) => x.value === was) : -1;
    this.stale = false;
    this.all = items;
    this.progress = progress;
    this.loading = false;
    if (keep >= 0) this.sel = keep;
    else {
      this.sel = this.query ? 0 : Math.max(0, items.findIndex((x) => x.current));
      this.top = null;
    }
    follow(this, 10);
    if (this.enterWaits && cx) {
      this.enterWaits = false;
      this.choose(null, cx);
    }
  }

  // Tab: the next scope when there are scopes, else the pick (as Enter).
  tab(cx) {
    if (!this.scopes) return this.choose(null, cx);
    this.scope((this.scopes.index + 1) % this.scopes.labels.length, cx);
  }

  scope(i, cx) {
    if (!this.scopes || i === this.scopes.index || !this.scopes.labels[i]) return;
    this.scopes.index = i;
    this.loading = true;
    this.stale = true;
    this.scopes.onChange(i, cx);
    cx.notify();
  }

  items() {
    if (!this.query || this.onQuery) return this.all;
    return this.all
      .map((x) => ({ x, r: Math.max(rank(x.label, this.query), rank(x.value, this.query), rank(x.detail ?? "", this.query) * 0.5, rank(x.meta ?? "", this.query) * 0.5) }))
      .filter((y) => y.r > 0).sort((a, b) => b.r - a.r).map((y) => y.x);
  }

  move(d) {
    const n = this.items().length;
    if (n) this.sel = (this.sel + d + n) % n;
    follow(this, 10);
  }

  wheel(dy) {
    return wheel(this, dy, this.items().length, 10);
  }

  // i: a row (a click on what's shown); null: the selection (Enter), which waits for a list on its way.
  choose(i, cx) {
    if (i == null && this.stale) {
      this.enterWaits = true;
      return;
    }
    const it = this.items()[i ?? this.sel];
    if (it) this.onChoose(it, cx);
  }

  focus() {
    this.input.focus();
  }

  // On their own row under the title, wrapping: an agent's list of scopes has no
  // bound (a model picker has a tab per provider), and the title row keeps the ✕.
  scopeTabs(t) {
    const sc = this.scopes;
    return h_flex().px(4).gap(2).flex_wrap().children(sc.labels.map((l, i) => {
      const on = i === sc.index;
      let el = div().id(`picker-scope-${i}`).px(7).py(1).rounded(5).text_size(11).cursor_pointer()
        .text_color(on ? t.foreground : t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.scope(i, cx); });
      if (on) el = el.bg(t.selected);
      return el.child(l);
    }));
  }

  // actions(a, cx): the view's key handler; o: {onOutside(cx)}
  view(t, actions, o = {}) {
    const items = this.items();
    const { start, list } = windowOf(items, this, 10);
    let wrap = div().id("picker-input").key_context("HerdrChatMenu");
    for (const a of ["herdrchat_enter", "herdrchat_up", "herdrchat_down", "herdrchat_tab", "herdrchat_escape"]) wrap = wrap.on_action(a, (_e, cx) => actions(a, cx));
    // The composer's extra paste keys (composer.js) bind in this context too: the filter takes the clipboard's text.
    if (PLATFORM.pasteChords.length) wrap = wrap.on_action("herdrchat_paste", (_e, cx) => { const text = cx.read_from_clipboard(); if (text) this.input.replace(text); });
    wrap = wrap.child(Input.new(this.input).h(30).px(8).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5));
    const more = items.length > 10 ? ` · ${start + 1}–${start + list.length} of ${items.length}` : "";
    const p = this.progress;
    const reading = p ? (p.total ? ` · reading ${p.done}/${p.total}…` : " · reading…") : "";
    const keys = `↑↓ choose · Enter pick${this.scopes ? " · Tab " + this.scopes.labels[(this.scopes.index + 1) % this.scopes.labels.length].toLowerCase() : ""} · Esc close`;
    return card(t, { id: "picker-card", onWheel: (dy, cx) => { if (this.wheel(dy)) cx.notify(); }, onOutside: o.onOutside }).w_full().gap(4)
      .child(h_flex().px(6).pt(2).gap(8).items_center().child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(this.title))
        .when(Boolean(this.hint), (e) => e.child(div().text_size(11).text_color(t.dim).child(this.hint)))
        .child(div().id("picker-close").flex_none().cursor_pointer().text_color(t.dim).on_click((_e, cx) => { cx.stop_propagation(); actions("herdrchat_escape", cx); }).child(icon("x", 12))))
      .when(Boolean(this.scopes), (e) => e.child(this.scopeTabs(t)))
      .child(wrap)
      .when(!this.loading, (e) => e.child(v_flex().gap(1).children(list.map((it, k) => {
        const i = start + k;
        let row = h_flex().id(`pick-${i}`).h(ROW_H).px(8).gap(10).items_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.choose(i, cx); })
          .child(div().w(12).flex_none().child(it.current ? icon("check", 12).text_color(t.accent) : div()))
          .when(Boolean(it.icon), (e) => e.child(typeof it.icon === "function" ? it.icon(t) : it.icon))
          .child(div().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(it.label))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(it.detail ?? ""))
          .when(Boolean(it.meta), (e) => e.child(div().flex_none().text_size(11.5).text_color(t.dim).child(it.meta)));
        if (i === this.sel) row = row.bg(t.selected);
        return row;
      }))))
      .when(this.loading || items.length === 0, (e) => e.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(this.loading ? "Loading…" : this.progress ? "Reading sessions…" : this.query ? "Nothing matches" : this.empty)))
      .child(div().px(8).text_size(10.5).text_color(t.dim).child(`${items.length}${more}${reading} · ${keys}`));
  }
}
