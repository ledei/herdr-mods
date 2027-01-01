// The Pinned card (board "herdr-chat: Pinned poster", ChatPinboard.dc.html): a
// 30 px tab on the timeline's right edge, joined to a rounded card with the
// chat's Markdown poster and its pinned messages. The host keeps them (host/pins.ts,
// state.pins); this draws them and sends the person's edits (pin_* ops).
// Rules without GPUI (when the tab shows, the marks) are in pinview.js.

import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, TextareaState, Textarea } from "gpui-base";
import { alpha, icon } from "./util.js";
import { ago, lineMarkdown, markedLines, posterRows, questionWaits, tabShown, unseenCount } from "./pinview.js";
import { PinQuestions } from "./questions.js";
import { prose } from "./rich.js";

const CARD_W = 340;
const EDGE = 12; // the card's inset from the timeline's right and top edges
const CARD_P = 16, CARD_GAP = 12; // inside the card
const TAB_W = 30;
const TAB_DROP = 104; // the joined tab sits this far below the card's top (the board's 150 - 46)
const SAVE_MS = 250; // saves as you type, at most this often
const OPEN_MS = 180;

// The card's own Esc (the poster's editor is an input of its own).
export function bindPinKeys(cx) {
  cx.bind_keys([
    { keystroke: "escape", action: "herdrchat_pins_escape", context: "HerdrChatPins" },
    { keystroke: "escape", action: "herdrchat_pins_escape", context: "HerdrChatPins > Input" },
  ]);
}

// A list capped at `maxH` that scrolls, its bar beside it. Not overflow_y_scrollbar(): with only a
// max height it takes its content's height, so it clips and never scrolls.
// `shrinks`: it also gives way when the card has less room than `maxH` (a dialog card under the chat).
// `gutter`: room for the bar beside what scrolls, taken from the card's padding, so a field's edge is not under it.
const scrolls = (id, maxH, inner, shrinks, gutter = 0) => div().relative().when(shrinks, (e) => e.flex().flex_col().min_h(0).flex_shrink_1())
  .when(gutter > 0, (e) => e.mr(-gutter))
  .child(div().id(id).max_h(maxH).when(shrinks, (e) => e.min_h(0).flex_shrink_1()).when(gutter > 0, (e) => e.pr(gutter)).overflow_y_scroll().child(inner))
  .child(Scrollbar.vertical(id).absolute().inset_0());

// The card and its tab lie over the chat: the wheel and a press on them stay with them, or the chat under
// them scrolls and its rows open. With `release`, the press goes on and `release` stops the button coming up:
// Herdr 0.1.21 starts no marking after a stopped press, and a row under the card opens only on the release.
const keeps = (el, onPress, onMove, release) => {
  const kept = el.on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .on_mouse_down("left", (e, cx) => { if (!release) cx.stop_propagation(); onPress?.(e, cx); })
    .on_mouse_move(onMove);
  return release ? kept.on_mouse_up("left", release) : kept;
};

const hhmm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export class PinCard {
  constructor(v) {
    this.v = v; // the chat view: store, req, providerName, revealMessage, flash
    this.open = false;
    this.keyed = false; // a key opened it: the tab stays for this chat even with nothing pinned
    this.tab = "poster";
    this.marks = []; // the agent's marked lines, taken when the card opened
    this.entering = false;
    this.under = false; // this move of the pointer is over the card or its tab (moved)
    this.over = false; // the pointer is on one of them
    this.down = null; // where the button is down: "card" or "chat"
    this.chatOut = false; // the chat's text can't be marked (moved, markIn)
    this.cardOut = false; // nor the card's
    this.chatMarks = new Set(); // the chat's text views with something marked (chatMark)
    this.pressed = false; // the last press was on the card
    this.presses = new Map(); // a box (pinview.js `key`) → {done, at, shown}: the last press the card's poster doesn't show yet
    this.last = Promise.resolve(); // the latest press: the next one goes after it
    this.ta = null; // the poster's editor while editing
    this.base = 0; // the rev the editor's text started from
    this.sent = null; // the last text sent
    this.final = null; // the text Done closed the editor with
    this.saving = false;
    this.dirty = false;
    this.h = 0; // the timeline's size (layout px)
    this.w = 0;
    this.questions = new PinQuestions(v);
  }

  get pins() {
    return this.v.store.state.pins ?? null;
  }

  // The open questions.
  count() {
    return this.questions.count();
  }

  // The person writes in the card: the poster, or an answer. `not`: a question whose words don't count.
  typing(not) {
    return this.open && (this.ta !== null || (this.tab === "questions" && this.questions.typing(not)));
  }

  // ⌘⌥P and a click on the tab. A key opens at once (no motion on a keyboard action).
  toggle(cx, { key = false } = {}) {
    if (!this.pins) return this.v.flash("Pinned needs a newer chat host: restart this chat", cx);
    if (this.open) return this.close(cx);
    this.open = true;
    if (key) this.keyed = true;
    // Opened, it shows what waits for an answer; a question that comes while it is open switches nothing.
    this.tab = this.count() ? "questions" : this.tab === "questions" ? "poster" : this.tab;
    if (this.tab === "poster") this.seePoster(cx);
    if (!key) {
      this.entering = true;
      cx.spawn(async (cx) => {
        await cx.sleep(16);
        this.entering = false;
        cx.notify();
      });
    }
    cx.notify();
  }

  // The poster is on screen: what the agent changed is seen now, and marked. Until then the dot stays.
  seePoster(cx) {
    if (!this.pins.unseen && !this.pins.marks?.length) return;
    this.marks = this.pins.marks ?? [];
    this.v.req("pin_seen", {}, cx).catch(() => {});
  }

  headMeasured(height, cx) {
    const h = height / this.v.timeline.scale(); // window px, kept in layout px
    if (Math.abs(h - (this.headH ?? -1)) < 0.5) return;
    this.headH = h;
    cx.notify();
  }

  close(cx) {
    if (this.ta) this.done(cx);
    this.questions.closed();
    this.open = false;
    this.marks = [];
    this.under = this.over = false; // no move is seen over a card that is gone
    this.down = null;
    this.marking(false, false, cx);
    cx.notify();
  }

  // The kit's selection spans every selectable view on screen, and a view joins a marking when it could be
  // marked as the button went down. So the chat is out before a press on the card: while the pointer is on it.
  // A drag from the chat takes the card out from the press until the pointer comes onto it again.
  // The card and its tab see a move first, the chat's root after them (main.js). Not on_hover: after a drag
  // in the card it can miss that the pointer left, and the next drag in the chat marks nothing.
  moved(cx) {
    const on = this.under;
    this.under = false;
    if (on === this.over) return;
    this.over = on;
    if (!this.down) this.marking(on, on ? false : this.cardOut, cx); // a drag keeps what it started with
  }

  // The press is the open card's, and the lines under it (codeview.js) leave it alone. The card hears a
  // press first; one that misses it is heard by its on_mouse_down_out before anything else.
  get takesPress() {
    return this.open && this.pressed;
  }

  markIn(side, cx, e) {
    this.pressed = side === "card";
    // A press on the card clears what was marked in the chat. A view that is gone by now never says so.
    if (side === "card") this.chatMarks.clear();
    this.down = side;
    this.from = e?.position;
    this.marking(side === "card" ? true : this.chatOut, side === "chat", cx);
  }

  // The button came up. A click outside the card left no marking: the card can be marked again.
  release(cx, e) {
    if (!this.down) return;
    const [from, to] = [this.from, e?.position];
    const marked = e?.click_count > 1 || Boolean(from && to && Math.hypot(to.x - from.x, to.y - from.y) > 4);
    const side = this.down;
    this.down = null;
    if (side === "chat") this.marking(marked ? false : this.over, marked, cx);
    else this.marking(this.over, false, cx);
  }

  // A chat text view (rich.js prose) with a marking settled in it, or null when that is cleared.
  chatMark = (id, selection) => {
    if (selection) this.chatMarks.add(id);
    else this.chatMarks.delete(id);
  };

  // Herdr 0.1.16 marks across every view on screen, so one side is kept out of the other's marking. Newer
  // apps keep them apart, except that a press on the card goes to chat text lying at the same spot (beside
  // the card's lines) unless that is out already. A marking in the chat is lost there when its text is taken
  // out, so a marked chat stays in until the press: only that drag copies nothing.
  get spans() {
    this.spanning ??= Boolean(this.v.spanningMarking?.());
    return this.spanning;
  }

  marking(chatOut, cardOut, cx) {
    if (!this.spans && this.down !== "card" && (this.down === "chat" || this.chatMarks.size)) chatOut = false;
    if (chatOut === this.chatOut && cardOut === this.cardOut) return;
    const chatChanged = chatOut !== this.chatOut;
    this.chatOut = chatOut;
    this.cardOut = cardOut;
    if (chatChanged) this.v.redrawText?.(cx); // the chat's cached text views (main.js)
    cx.notify();
  }

  // The chat's own text is out of the marking (main.js, codeview.js: rich.js holdChatText).
  get holds() {
    return this.chatOut;
  }

  // And a marking made in it is hidden with it: only in an app that loses none that way (spans).
  get hides() {
    return this.chatOut && this.spans;
  }

  edit(cx) {
    if (this.ta) return;
    // What Done closed with is not in the poster here yet (on its way, or its save failed): go on from that.
    const left = this.final !== null && (this.final !== this.sent || (this.saving && this.pins.rev < this.base));
    this.ta = TextareaState.new({ value: left ? this.final : this.pins.poster, placeholder: "## Goal\n…\n## Next\n- [ ] …" });
    this.ta.set_auto_grow(6, 16);
    if (!left) {
      this.base = this.pins.rev;
      this.sent = this.pins.poster;
    }
    this.final = null;
    this.ta.on("change", (_e, cx) => {
      if (this.syncing) return; // the host's merged text, set below: not the person's edit
      this.v.markTyping?.();
      this.dirty = true;
      this.save(cx);
    });
    this.ta.focus();
    cx.notify();
  }

  // Saves as you type: one request in flight, the newest text after it.
  save(cx) {
    if (this.saving) return;
    this.saving = true;
    cx.spawn(async (cx) => {
      try {
        // After Done the editor is gone: its last text (`final`) still goes.
        while (this.dirty) {
          this.dirty = false;
          const text = this.ta ? this.ta.value() : this.final;
          const r = await this.v.req("pin_poster", { text, rev: this.base }, cx);
          this.base = r.rev;
          this.sent = text;
          if (!this.ta && !this.dirty) this.final = this.sent = r.poster;
          // The host merged a line in (the agent's, after you paused): show it, unless you typed since.
          if (this.ta && r.poster !== text && !this.dirty && this.ta.value() === text) this.setEditor(r.poster);
          await cx.sleep(SAVE_MS);
        }
      } catch (e) {
        this.v.flash(`${this.ta ? "Pinned" : "Not saved. Press Edit for your words"}: ${e?.message ?? e}`, cx);
      } finally {
        this.saving = false;
        cx.notify();
      }
    });
  }

  setEditor(text) {
    this.syncing = true;
    try {
      this.ta.set_value(text);
    } finally {
      this.syncing = false;
    }
    this.sent = text;
  }

  done(cx) {
    if (!this.ta) return;
    const ta = this.ta;
    this.final = ta.value();
    this.ta = null;
    if (this.final !== this.sent) {
      this.dirty = true;
      this.save(cx);
    }
    ta.blur();
    cx.spawn(async (cx) => {
      while (this.saving) await cx.sleep(20);
      ta.release();
    });
    cx.notify();
  }

  // The agent's edit came in while the editor was open and idle: take it.
  syncEditor() {
    const p = this.pins;
    if (!this.ta || !p || p.rev === this.base || this.saving || this.dirty) return;
    if (this.ta.value() !== this.sent) return;
    this.setEditor(p.poster);
    this.base = p.rev;
  }

  // The last press on the box named `key` that the poster in the card doesn't show yet: on its way, or answered
  // with the new poster still to come (the host sends that after its answer).
  pending(key) {
    const p = this.presses.get(key);
    if (!p?.shown || p.shown === this.pins) return p;
    this.presses.delete(key);
    return undefined;
  }

  // A press on a box: its own message with the line, the poster it was seen in and the wanted state, so the
  // host can tell it from typing (pin_check). One at a time: the next press on a box starts from where the last
  // one left the line, so it isn't refused for the person's own change. `drawn` and `rev`: the box and the poster as they
  // were on the screen. A newer poster can be in and not drawn yet, and the line's number is about the drawn one.
  press(cx, { line, key }, drawn, rev) {
    const prev = this.presses.get(key); // as drawn: the draw has dropped what its poster already shows (pending)
    const press = { done: !(prev?.done ?? drawn), at: null, shown: null };
    const before = this.last;
    this.presses.set(key, press);
    press.at = this.last = new Promise((settled) => cx.spawn(async (cx) => {
      let at = null;
      try {
        await before;
        const from = prev ? await prev.at : { line, rev };
        if (from) {
          const r = await this.v.req("pin_check", { line: from.line, rev: from.rev, done: press.done }, cx);
          if (r.line != null) at = { line: r.line, rev: r.rev };
          else this.v.flash("Not checked: that line changed. Here it is now.", cx);
        }
      } catch (e) {
        const why = String(e?.message ?? e);
        this.v.flash(/Unknown op/.test(why) ? "Checking a box needs a newer chat host: restart this chat" : `Pinned: ${why}`, cx);
      } finally {
        if (this.presses.get(key) === press) {
          if (at) press.shown = this.pins;
          else this.presses.delete(key);
        }
        settled(at);
        cx.notify();
      }
    }));
    cx.notify();
  }

  // The hover bar's Pin: pins the message, or unpins it when it is pinned.
  pinItem(it, cx) {
    const p = this.pins;
    if (!p) return;
    const pinned = p.pins.find((x) => x.item === it.id);
    const op = pinned ? this.v.req("pin_remove", { pin: pinned.id }, cx) : this.v.req("pin_message", { item: it.id }, cx);
    op.catch((e) => this.v.flash(`Pin: ${e?.message ?? e}`, cx));
  }

  pinnedIds() {
    return new Set((this.pins?.pins ?? []).map((p) => p.item).filter(Boolean));
  }

  // The tab and, when open, the card: absolute children of the timeline's box.
  view(t, cx) {
    const p = this.pins;
    if (!tabShown(p, this.keyed || this.open)) return [];
    this.syncEditor();
    const agent = this.v.providerName();
    const count = this.count();
    const unseen = unseenCount(p);
    const cardTop = EDGE;
    const closedTop = Math.max(EDGE, Math.min(Math.round(this.h * 0.32), this.h - 120));
    const tip = count ? `Pinned, ${count} open question${count === 1 ? "" : "s"}` : unseen ? `Pinned: new from ${agent}` : "Pinned";
    const tab = keeps(v_flex().id("pins-tab"), null, () => { this.under = true; }).absolute().w(TAB_W).pt(10).pb(8).gap(8).items_center()
      .bg(t.surface).border_1().border_r_0().border_color(t.border).rounded_l(14).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(this.open ? "Close (Esc)" : tip)
      .on_click((_e, cx) => this.toggle(cx))
      .child(div().relative().child(icon("pin", 14).text_color(t.foreground))
        // The agent changed the poster or a pin since the card was last open.
        .children(unseen && !this.open ? [div().id("pins-dot").absolute().top(-3).right(-4).w(7).h(7).rounded_full().bg(t.accent)] : []))
      .child(this.open ? icon("x", 12).text_color(t.muted)
        : count ? div().id("pins-count").w(16).h(16).rounded_full().bg(questionWaits(p) ? t.blocked : t.accent).flex().items_center().justify_center()
          .text_size(9.5).font_bold().text_color(t.background).child(String(Math.min(count, 99)))
          : div().h(0));
    if (!this.open) return [tab.right(0).top(closedTop)];
    const tabTop = Math.min(cardTop + TAB_DROP, Math.max(cardTop, this.h - 140));
    const enter = this.entering;
    // Out of the tab: it slides in 8 px from the edge and fades (left: GPUI animates left, not right).
    const x = Math.max(TAB_W, this.w - EDGE - CARD_W);
    // A press on the card ends on it: no click reaches what lies under. A drag from the chat ends as ever.
    const ends = (e, cx) => {
      if (!this.pressed) return;
      this.release(cx, e);
      cx.stop_propagation();
    };
    const card = keeps(v_flex().id("pins-card"), (e, cx) => this.markIn("card", cx, e), () => { this.under = true; }, this.spans ? null : ends)
      .on_mouse_down_out((e, cx) => this.markIn("chat", cx, e))
      .key_context("HerdrChatPins").absolute().top(cardTop)
      .left(enter ? x + 8 : x).w(CARD_W).max_h(Math.max(160, this.h - 2 * EDGE))
      .p(CARD_P).gap(CARD_GAP).bg(t.surface).border_1().border_color(t.border).rounded(18).shadow_lg()
      .opacity(enter ? 0 : 1)
      .transition("opacity", { duration: OPEN_MS, easing: "ease-out" })
      .transition("left", { duration: OPEN_MS, easing: "ease-out" })
      // Under everything, an empty text view that takes no part in a marking: a press beside the lines lands
      // in it, and Herdr 0.1.21 copies only when the press was in a text view. Not under the editor.
      .children(this.ta ? [] : [div().absolute().inset_0().child(prose("pins-blank", "", null, false).size_full())])
      .child(v_flex().id("pins-head").flex_none().gap(CARD_GAP).on_size_change((size, cx) => this.headMeasured(size.height, cx))
        .child(v_flex().gap(2)
          .child(div().text_size(14).font_semibold().child("Pinned"))
          .child(div().text_size(11.5).text_color(t.muted).child(this.tab === "questions" ? "Answer when you like. What the agent waits for comes first."
            : this.tab === "messages" ? `Messages you or ${agent} pinned.` : `You and ${agent} both edit this. ${agent} reads it before each turn.`)))
        .child(this.segments(t, p)))
      .child(this.tab === "questions" ? this.questionsPane(t) : this.tab === "poster" ? this.posterPane(t, p, agent) : this.messagesPane(t, p, agent));
    const joined = tab.left(x - TAB_W + 1).top(tabTop).opacity(enter ? 0 : 1).transition("opacity", { duration: OPEN_MS, easing: "ease-out" });
    return [card, joined];
  }

  // Poster and Messages, and Questions while one is open (it stays until another is pressed).
  segments(t, p) {
    const seg = (id, label, extra, red) => {
      const on = this.tab === id;
      return h_flex().id(`pins-seg-${id}`).flex_none().h(28).px(12).gap(6).rounded(8).items_center().justify_center().text_size(12)
        .when(on, (e) => e.bg(t.raised).font_semibold().text_color(t.foreground).border_1().border_color(t.border))
        .when(!on, (e) => e.text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { if (this.ta) this.done(cx); this.tab = id; if (id === "poster") this.seePoster(cx); cx.notify(); }))
        .child(label).children(extra ? [div().min_w(16).h(16).px(4).rounded(8).flex().items_center().justify_center()
          .bg(red ? t.blocked : t.selected ?? t.hover).text_color(red ? t.background : t.foreground).text_size(10).font_semibold().child(extra)] : []);
    };
    const count = this.count();
    return h_flex().p(3).gap(3).items_center().rounded(11).bg(t.background).border_1().border_color(t.border)
      .child(seg("poster", "Poster")).child(seg("messages", "Messages", p.pins.length ? String(p.pins.length) : null))
      .children(count || this.tab === "questions" ? [div().flex_1(), div().w(1).h(16).mr(2).bg(t.border),
        seg("questions", "Questions", count ? String(count) : null, questionWaits(p))] : []);
  }

  questionsPane(t) {
    // What the card has for the pane: inside its inset, its padding and border, under its head.
    const room = this.headH == null ? null : this.h - 2 * EDGE - 2 * (CARD_P + 1) - this.headH - CARD_GAP;
    const [list, footer] = this.questions.view(t, { agent: this.v.providerName(), md: (id, text) => this.md(id, { above: 0, below: 0 }, text), room });
    // The list gives way, so the button under it stays in the card.
    return v_flex().gap(12).min_h(0).flex_shrink_1().child(scrolls("pins-questions", Math.max(120, this.h - 270), list, true, 12)).children(footer);
  }

  posterPane(t, p, agent) {
    if (this.ta) {
      return v_flex().gap(12)
        .child(div().rounded(12).bg(t.background).border_1().border_color(t.input).px(8).py(6).text_size(12.5)
          .child(Textarea.new(this.ta)))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().text_size(11.5).text_color(t.muted).child("Markdown · saves as you type"))
          .child(h_flex().id("pins-done").h(30).px(12).rounded(9).items_center().bg(t.solid).text_color(t.solid_foreground)
            .text_size(12).font_semibold().cursor_pointer().hover((s) => s.opacity(0.9)).on_click((_e, cx) => this.done(cx)).child("Done")));
    }
    const marked = markedLines(p.poster, this.marks);
    const rows = posterRows(p.poster);
    // What a press can hit of each line's text reaches over the space above it (and the poster's padding, above
    // the first line and under the last), so a drag that starts there copies too. See md.
    let space = 10;
    for (const r of rows) {
      if (r.kind === "blank") { space += 7; continue; } // its 6 px and the gap after it
      const own = r.kind === "check" ? 2 : 0; // the row's my (line)
      r.above = space + own + (r.kind === "heading" && r.line ? 6 : 0);
      r.below = r === rows.at(-1) ? 10 : 0;
      space = 1 + own;
    }
    const body = p.poster.trim()
      ? v_flex().gap(1).children(rows.map((r) => this.line(t, r, marked.slice(r.line, r.last + 1).some(Boolean))))
      : div().text_color(t.dim).child("Nothing here yet. Press Edit to write the goal, what was decided and what comes next.");
    const poster = div().id("pins-poster").flex().flex_col().min_h(0).flex_shrink_1().rounded(12).bg(t.background).border_1().border_color(t.border).overflow_hidden()
      .text_size(12.5).line_height("19px")
      .child(scrolls("pins-poster-scroll", Math.max(120, this.h - 260), div().px(12).py(10).child(body), true));
    return v_flex().gap(12).min_h(0).flex_shrink_1().child(poster).child(this.posterFoot(t, p, agent));
  }

  // One row's Markdown, markable unless a drag started in the chat. No raw HTML: lineMarkdown escapes it in a
  // line (a fenced block shows it anyway); apps with the switch get that too. Its padding over `above` and
  // `below` is taken back as margin: a press there is the text's, and nothing moves.
  md(id, { above, below }, text, color) {
    let view = prose(id, text, (url, cx) => this.v.openLink(url, cx), !this.cardOut);
    if (view.raw_html) view = view.raw_html(false);
    view = view.pt(above).mt(-above).pb(below).mb(-below);
    return div().flex_1().min_w(0).when(color, (e) => e.text_color(color)).child(color ? view.text_color(color) : view);
  }

  line(t, l, marked) {
    const i = l.line;
    const row = h_flex().id(`pins-l-${i}`).gap(6).items_start().rounded(4).px(4).mx(-4).when(marked, (e) => e.bg(alpha(t.blocked, 0.14)));
    if (l.kind === "blank") return row.h(6);
    if (l.kind === "code") return row.child(this.md(`pins-t-${i}`, l, l.text));
    const text = lineMarkdown(l.text);
    if (l.kind === "heading") return row.pt(i ? 6 : 0).text_size(11).font_semibold().text_color(t.muted).child(this.md(`pins-t-${i}`, l, text, t.muted));
    // my: two boxes in a row each keep a 24 px target.
    if (l.kind === "check") return row.my(2).child(this.box(t, l)).child(this.md(`pins-t-${i}`, l, text, l.done ? t.muted : t.foreground));
    if (l.kind === "item") return row.child(div().w(4).h(4).mt(7).flex_none().rounded_full().bg(t.muted)).child(this.md(`pins-t-${i}`, l, text));
    return row.child(this.md(`pins-t-${i}`, l, text));
  }

  // A checkbox: 13 px drawn, 24 px to press, on the text's first line.
  box(t, l) {
    const done = this.pending(l.key)?.done ?? l.done, { rev } = this.pins;
    return div().id(`pins-box-${l.line}`).w(24).h(24).ml(-6).my(-2.5).flex_none().flex().items_center().justify_center()
      .rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.press(cx, l, done, rev))
      .child(div().w(13).h(13).rounded(4).border_1().border_color(done ? t.accent : t.dim).flex().items_center().justify_center()
        .when(done, (e) => e.bg(t.accent).child(icon("check", 10).text_color(t.background))));
  }

  // Under the poster: the last edit (or the agent's waiting one), Undo, and the way into the editor.
  posterFoot(t, p, agent) {
    const e = p.waiting ? null : p.edited;
    const byAgent = e?.by === "agent";
    const who = byAgent ? agent : "You";
    const what = !e ? "" : `${byAgent ? `${who} edited ${e.lines} line${e.lines === 1 ? "" : "s"}` : `${who} edited`} · ${ago(e.at, this.v.now ?? Date.now())}`;
    const note = p.waiting ? div().flex_1().min_w(0).child(`${agent}'s edit waits until you stop typing, then merges line by line.`)
      : what ? div().id("pins-note").flex_1().min_w(0).truncate().tooltip(what).child(what) : div().flex_1();
    const button = (id, label, tip, onPress) => h_flex().id(id).h(26).px(10).flex_none().rounded(8).items_center().bg(t.raised)
      .border_1().border_color(t.border).text_size(12).font_semibold().text_color(t.foreground).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(tip).on_click((_e, cx) => onPress(cx)).child(label);
    return h_flex().gap(8).items_center().text_size(11.5).text_color(t.muted)
      .children(e ? [this.avatar(t, who, byAgent)] : [])
      .child(note)
      .children(byAgent && p.undo ? [button("pins-undo", "Undo", `Take back ${agent}'s last edit`,
        (cx) => this.v.req("pin_undo", {}, cx).catch((err) => this.v.flash(`Undo: ${err?.message ?? err}`, cx)))] : [])
      .child(button("pins-edit", "Edit", "Edit the poster's text", (cx) => this.edit(cx)));
  }

  avatar(t, who, agent) {
    return div().w(16).h(16).flex_none().rounded_full().flex().items_center().justify_center()
      .bg(agent ? t.blocked : t.accent).text_size(8.5).font_bold().text_color(t.background).child((who[0] ?? "?").toUpperCase());
  }

  messagesPane(t, p, agent) {
    if (!p.pins.length) return div().px(2).text_size(12).text_color(t.dim).child("Nothing pinned yet. Pin a message from its hover bar.");
    const list = scrolls("pins-list", Math.max(120, this.h - 230), v_flex().gap(8).children(p.pins.map((pin) => {
      const byYou = pin.by === "you";
      const head = `${pin.author} · pinned by ${byYou ? "you" : agent}${pin.at ? ` · ${hhmm(pin.at)}` : ""}`;
      return v_flex().px(11).py(9).gap(4).rounded(12).bg(t.background).border_1().border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(this.avatar(t, pin.author, pin.author !== "You"))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(head))
          .child(div().id(`pins-unpin-${pin.id}`).px(6).h(22).flex().items_center().rounded(6).text_size(11.5).text_color(t.dim)
            .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.v.req("pin_remove", { pin: pin.id }, cx).catch((err) => this.v.flash(`Unpin: ${err?.message ?? err}`, cx)))
            .child("Unpin")))
        .child(div().id(`pins-go-${pin.id}`).text_size(12.5).line_height("19px").cursor_pointer().hover((s) => s.text_color(t.foreground))
          .tooltip("Scroll to this message").on_click((_e, cx) => this.v.revealMessage(pin, cx))
          .child(pin.text.length > 280 ? `${pin.text.slice(0, 279).trimEnd()}…` : pin.text));
    })), true);
    return v_flex().gap(10).min_h(0).flex_shrink_1().child(list).child(div().text_size(11.5).text_color(t.dim).child("A click on a pin scrolls the chat to that message."));
  }
}
