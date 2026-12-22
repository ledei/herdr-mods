// The Pinned card (board "herdr-chat: Pinned poster", ChatPinboard.dc.html): a
// 30 px tab on the timeline's right edge, joined to a rounded card with the
// chat's Markdown poster and its pinned messages. The host keeps them (host/pins.ts,
// state.pins); this draws them and sends the person's edits (pin_* ops).
// Rules without GPUI (when the tab shows, the marks) are in pinview.js.

import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, TextareaState, Textarea } from "gpui-base";
import { alpha, icon } from "./util.js";
import { ago, markedLines, posterLine, tabShown, unseenCount } from "./pinview.js";

const CARD_W = 340;
const EDGE = 12; // the card's inset from the timeline's right and top edges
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
const scrolls = (id, maxH, inner) => div().relative()
  .child(div().id(id).max_h(maxH).overflow_y_scroll().child(inner))
  .child(Scrollbar.vertical(id).absolute().inset_0());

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
    this.ta = null; // the poster's editor while editing
    this.base = 0; // the rev the editor's text started from
    this.sent = null; // the last text sent
    this.saving = false;
    this.dirty = false;
    this.h = 0; // the timeline's size (layout px)
    this.w = 0;
  }

  get pins() {
    return this.v.store.state.pins ?? null;
  }

  // ⌘⌥P and a click on the tab. A key opens at once (no motion on a keyboard action).
  toggle(cx, { key = false } = {}) {
    if (!this.pins) return this.v.flash("Pinned needs a newer chat host: restart this chat", cx);
    if (this.open) return this.close(cx);
    this.open = true;
    if (key) this.keyed = true;
    this.marks = this.pins.marks ?? [];
    if (this.pins.unseen || this.pins.marks?.length) this.v.req("pin_seen", {}, cx).catch(() => {});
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

  close(cx) {
    if (this.ta) this.done(cx);
    this.open = false;
    this.marks = [];
    cx.notify();
  }

  edit(cx) {
    if (this.ta) return;
    this.ta = TextareaState.new({ value: this.pins.poster, placeholder: "## Goal\n…\n## Next\n- [ ] …" });
    this.ta.set_auto_grow(6, 16);
    this.base = this.pins.rev;
    this.sent = this.pins.poster;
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
    if (this.saving || !this.ta) return;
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
          // The host merged a line in (the agent's, after you paused): show it, unless you typed since.
          if (this.ta && r.poster !== text && !this.dirty && this.ta.value() === text) this.setEditor(r.poster);
          await cx.sleep(SAVE_MS);
        }
      } catch (e) {
        this.v.flash(`Pinned: ${e?.message ?? e}`, cx);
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
    const count = unseenCount(p);
    const cardTop = EDGE;
    const closedTop = Math.max(EDGE, Math.min(Math.round(this.h * 0.32), this.h - 120));
    const tab = v_flex().id("pins-tab").absolute().w(TAB_W).pt(10).pb(8).gap(8).items_center()
      .bg(t.surface).border_1().border_r_0().border_color(t.border).rounded_l(14).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(this.open ? "Close (Esc)" : count ? `Pinned: ${count} new from ${agent}` : "Pinned")
      .on_click((_e, cx) => this.toggle(cx))
      .child(icon("pin", 14).text_color(t.foreground))
      .child(this.open ? icon("x", 12).text_color(t.muted)
        : count ? div().w(16).h(16).rounded_full().bg(t.blocked).flex().items_center().justify_center()
          .text_size(9.5).font_bold().text_color(t.background).child(String(Math.min(count, 99)))
          : div().h(0));
    if (!this.open) return [tab.right(0).top(closedTop)];
    const tabTop = Math.min(cardTop + TAB_DROP, Math.max(cardTop, this.h - 140));
    const enter = this.entering;
    // Out of the tab: it slides in 8 px from the edge and fades (left: GPUI animates left, not right).
    const x = Math.max(TAB_W, this.w - EDGE - CARD_W);
    const card = v_flex().id("pins-card").key_context("HerdrChatPins").absolute().top(cardTop)
      .left(enter ? x + 8 : x).w(CARD_W).max_h(Math.max(160, this.h - 2 * EDGE))
      .p(16).gap(12).bg(t.surface).border_1().border_color(t.border).rounded(18).shadow_lg()
      .opacity(enter ? 0 : 1)
      .transition("opacity", { duration: OPEN_MS, easing: "ease-out" })
      .transition("left", { duration: OPEN_MS, easing: "ease-out" })
      .child(v_flex().gap(2)
        .child(div().text_size(14).font_semibold().child("Pinned"))
        .child(div().text_size(11.5).text_color(t.muted).child(`You and ${agent} both edit this. ${agent} reads it before each turn.`)))
      .child(this.segments(t, p))
      .child(this.tab === "poster" ? this.posterPane(t, p, agent) : this.messagesPane(t, p, agent));
    const joined = tab.left(x - TAB_W + 1).top(tabTop).opacity(enter ? 0 : 1).transition("opacity", { duration: OPEN_MS, easing: "ease-out" });
    return [card, joined];
  }

  segments(t, p) {
    const seg = (id, label, extra) => {
      const on = this.tab === id;
      return h_flex().id(`pins-seg-${id}`).flex_1().h(26).gap(6).rounded(8).items_center().justify_center().text_size(12)
        .when(on, (e) => e.bg(t.raised).font_semibold().text_color(t.foreground).border_1().border_color(t.border))
        .when(!on, (e) => e.text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { if (this.ta) this.done(cx); this.tab = id; cx.notify(); }))
        .child(label).children(extra ? [div().text_size(11).text_color(t.dim).child(extra)] : []);
    };
    return h_flex().p(3).gap(3).rounded(11).bg(t.background).border_1().border_color(t.border)
      .child(seg("poster", "Poster")).child(seg("messages", "Messages", p.pins.length ? String(p.pins.length) : null));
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
    const lines = p.poster.replace(/\n+$/, "").split("\n");
    const body = p.poster.trim()
      ? v_flex().gap(1).children(lines.map((l, i) => this.line(t, posterLine(l), marked[i], i)))
      : div().text_color(t.dim).child("Nothing here yet. Click to write the goal, what was decided and what comes next.");
    const poster = div().id("pins-poster").rounded(12).bg(t.background).border_1().border_color(t.border).overflow_hidden()
      .text_size(12.5).line_height("19px").cursor_text().tooltip("Click to edit").on_click((_e, cx) => this.edit(cx))
      .child(scrolls("pins-poster-scroll", Math.max(120, this.h - 260), div().px(12).py(10).child(body)));
    return v_flex().gap(12).child(poster).children([this.posterFoot(t, p, agent)].filter(Boolean));
  }

  line(t, l, marked, i) {
    const row = h_flex().id(`pins-l-${i}`).gap(6).items_center().rounded(4).px(4).mx(-4).when(marked, (e) => e.bg(alpha(t.blocked, 0.14)));
    if (l.kind === "heading") return row.pt(i ? 6 : 0).text_size(11).font_semibold().text_color(t.muted).child(l.text);
    if (l.kind === "check") {
      const box = div().w(11).h(11).flex_none().rounded(3).border_1().border_color(l.done ? t.done : t.dim).when(l.done, (e) => e.bg(t.done));
      return row.child(box).child(div().min_w(0).text_color(l.done ? t.muted : t.foreground).child(l.text));
    }
    if (l.kind === "item") return row.child(div().w(4).h(4).flex_none().rounded_full().bg(t.muted)).child(div().min_w(0).child(l.text));
    if (l.kind === "blank") return row.h(6);
    return row.child(div().min_w(0).child(l.text));
  }

  posterFoot(t, p, agent) {
    const e = p.edited;
    if (p.waiting) return div().text_size(11.5).text_color(t.muted).child(`${agent}'s edit waits until you stop typing, then merges line by line.`);
    if (!e) return null;
    const byAgent = e.by === "agent";
    const who = byAgent ? agent : "You";
    const what = byAgent ? `${who} edited ${e.lines} line${e.lines === 1 ? "" : "s"}` : `${who} edited`;
    return h_flex().gap(8).items_center().text_size(11.5).text_color(t.muted)
      .child(this.avatar(t, who, byAgent))
      .child(div().flex_1().min_w(0).truncate().child(`${what} · ${ago(e.at, this.v.now ?? Date.now())}`))
      .when(byAgent && p.undo, (x) => x.child(h_flex().id("pins-undo").h(26).px(10).rounded(8).items_center().bg(t.raised)
        .border_1().border_color(t.border).text_size(12).font_semibold().text_color(t.foreground).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(`Take back ${agent}'s last edit`)
        .on_click((_e, cx) => this.v.req("pin_undo", {}, cx).catch((err) => this.v.flash(`Undo: ${err?.message ?? err}`, cx)))
        .child("Undo")));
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
    })));
    return v_flex().gap(10).child(list).child(div().text_size(11.5).text_color(t.dim).child("A click on a pin scrolls the chat to that message."));
  }
}
