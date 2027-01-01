// A questions card's answers and keys (Claude AskUserQuestion, Codex
// requestUserInput, an MCP form), made by DialogCard.sync for one dialog.
//
// The cursor `cur = {q, i}` is question q, row i: its options, then its Other
// field. It is only a highlight: `picked` and the Other fields hold the answers.
// On a single-select question a pick and Other text exclude each other, so the
// card always shows what it will send.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { alpha, icon } from "./util.js";
import { prose } from "./rich.js";
import { SPACE } from "./space.js";
import { answerTexts, formParts, lineMarkdown, openQuestion, partsOf, questionCount, questionGroups } from "./pinview.js";

export class QuestionsForm {
  // `pin`: the question is one the pin keeps, so it has a second field for each text, drawn there. One field drawn
  // in both places puts the caret by the one drawn last, so each has its own and they say the same.
  constructor(questions, { onChange, focusComposer, pin = false }) {
    this.questions = questions;
    this.onChange = onChange;
    this.focusComposer = focusComposer;
    this.picked = new Map(); // question id → Set of option labels
    this.others = new Map(); // question id → InputState ("Other"), the card's
    this.pinned = new Map(); // question id → the pin's
    this.written = new Set(); // question ids whose text the person wrote
    this.kept = pin; // its card only closes in the chat (Esc)
    this.otherFocus = null; // the question id whose Other field has the keyboard
    this.pinFocus = null; // the one whose field in the pin has it
    questions.forEach((q, qi) => {
      this.picked.set(q.id, new Set());
      if (!q.allowOther) return;
      const f = this.field(q);
      f.on("focus", (_e, cx) => {
        this.otherFocus = q.id;
        this.cur = { q: qi, i: this.optionCount(q) };
        this.onChange?.(cx);
      });
      f.on("blur", (_e, cx) => {
        if (this.otherFocus === q.id) this.otherFocus = null;
        this.onChange?.(cx);
      });
      this.others.set(q.id, f);
      if (!pin) return;
      const own = this.field(q);
      own.on("focus", () => { this.pinFocus = q.id; });
      own.on("blur", () => { if (this.pinFocus === q.id) this.pinFocus = null; });
      this.pinned.set(q.id, own);
    });
    this.cur = { q: 0, i: questions.length ? this.startRow(questions[0]) : 0 };
  }

  field(q) {
    const State = q.multiline ? TextareaState : InputState;
    const f = State.new({ placeholder: q.placeholder ?? "Other…", ...(q.prefill != null ? { value: q.prefill } : {}) });
    if (q.multiline) f.set_auto_grow(3, 12);
    f.on("change", (_e, cx) => {
      if (this.sharing) return; // set below, not typed
      this.written.add(q.id);
      this.share(q, f.value(), f);
      this.otherChanged(q, cx);
      if (f === this.pinned.get(q.id)) this.follow(q);
    });
    return f;
  }

  // Both fields of a question say `text`.
  share(q, text, from = null) {
    this.sharing = true;
    try {
      for (const f of [this.others.get(q.id), this.pinned.get(q.id)]) if (f && f !== from && f.value() !== text) f.set_value(text);
    } finally {
      this.sharing = false;
    }
  }

  release() {
    this.left = this.typed(); // the fields can't be read any more
    for (const f of [...this.others.values(), ...this.pinned.values()]) f.release();
  }

  // A pick in the pin.
  choose(q, n) {
    this.setOrToggle(q, n);
    this.follow(q);
    this.onChange?.();
  }

  // The card's cursor goes to what the pin changed, so Enter in the chat sends that: to the Other row for own
  // words, and also when nothing is left chosen, where Enter picks nothing.
  follow(q) {
    const picked = (q.options ?? []).findIndex((o) => this.picked.get(q.id).has(o.label));
    const other = this.others.has(q.id) && (this.otherText(q) || picked < 0);
    this.cur = { q: this.questions.indexOf(q), i: other ? this.optionCount(q) : picked >= 0 ? picked : this.startRow(q) };
  }

  reset() {
    for (const q of this.questions) {
      this.picked.get(q.id).clear();
      this.share(q, "");
    }
    this.written.clear();
  }

  // Sets the form to a kept answer (Change), or to nothing when none is kept.
  seed(answer) {
    this.reset();
    if (!answer) return;
    for (const q of this.questions) {
      const given = "answers" in answer ? [answer.answers[q.id]].flat().filter(Boolean)
        : ["confirmed" in answer ? (answer.confirmed ? "Yes" : "No") : answer.value];
      const labels = new Set((q.options ?? []).map((o) => o.label));
      for (const x of given) if (labels.has(x)) this.picked.get(q.id).add(x);
      if (q.allowOther) this.share(q, given.filter((x) => !labels.has(x)).join(", "));
      this.written.add(q.id);
    }
  }

  snapshot() {
    return JSON.stringify(this.questions.map((q) => [[...this.picked.get(q.id)], this.others.get(q.id)?.value() ?? ""]));
  }

  // Ready to be sent from the pin. A prefilled text nobody touched is not the person's answer.
  complete() {
    return this.questions.every((q) => this.answered(q) && (q.prefill == null || this.written.has(q.id)));
  }

  // What an answer to a record of this kind carries (pin_answer).
  fields(kind) {
    if (kind === "questions") return { answers: this.answers() };
    const [q] = this.questions;
    const [picked] = this.picked.get(q.id);
    if (kind === "select") return { value: picked };
    if (kind === "confirm") return { confirmed: picked === "Yes" };
    return { value: this.others.get(q.id).value() }; // input, editor: as written
  }

  // A key on the card: "up", "down", "space", "enter" or "escape", from the
  // composer or (`inOther`: its question's index) from an Other field.
  // Returns the answers when the card is done.
  key(action, { inOther = null } = {}) {
    if (inOther != null) this.cur = { q: inOther, i: this.optionCount(this.questions[inOther]) };
    if (action === "up" || action === "down") this.move(action === "up" ? -1 : 1);
    else if (action === "space") this.space();
    else if (action === "escape") this.toComposer();
    else if (action === "enter") return this.enter(inOther != null);
    return null;
  }

  digit(n) {
    this.pick(this.cur.q, n - 1);
  }

  setOther(qi, text) {
    const q = this.questions[qi];
    if (!q || !this.others.has(q.id)) return;
    this.share(q, text);
    this.otherChanged(q);
  }

  otherChanged(q, cx) {
    if (!q.multiSelect && this.otherText(q)) this.picked.get(q.id).clear();
    this.onChange?.(cx);
  }

  debugState() {
    return {
      picked: Object.fromEntries([...this.picked].map(([k, v]) => [k, [...v]])),
      others: Object.fromEntries([...this.others].map(([k, f]) => [k, f.value()])),
      cursor: this.cur,
      otherFocus: this.otherFocus,
    };
  }

  // What Enter does now: on an empty Other field, "type" (the field takes the
  // keyboard) or, from inside it, "back" (to the composer). Else it answers
  // the question, with option `choose` when there is one, then goes to the
  // "next" unanswered question or "submit"s the card.
  enterPlan(inField) {
    const q = this.questions[this.cur.q];
    if (!q) return { then: "submit", choose: null };
    const other = this.isOther(q, this.cur.i);
    if (other && !this.otherText(q)) return { then: inField ? "back" : "type", choose: null };
    const choose = other || (q.multiSelect && this.answered(q)) ? null : this.cur.i;
    const done = this.questions.every((x, j) => j === this.cur.q || this.answered(x));
    return { then: done ? "submit" : "next", choose };
  }

  enter(inField) {
    const plan = this.enterPlan(inField);
    const q = this.questions[this.cur.q];
    if (plan.then === "type") return this.focusOther(q), null;
    if (plan.then === "back") return this.toComposer(), null;
    if (plan.choose != null) this.setOrToggle(q, plan.choose);
    if (inField) this.toComposer();
    this.onChange?.();
    if (plan.then === "submit") return this.answers();
    this.advance();
    return null;
  }

  space() {
    const q = this.questions[this.cur.q];
    if (!q?.multiSelect) return;
    if (this.isOther(q, this.cur.i)) this.focusOther(q);
    else this.pick(this.cur.q, this.cur.i);
  }

  focusOther(q) {
    this.otherFocus = q.id;
    this.others.get(q.id).focus();
  }

  toComposer() {
    this.otherFocus = null;
    this.focusComposer();
  }

  pick(qi, n) {
    const q = this.questions[qi];
    if (!q?.options?.[n]) return;
    this.setOrToggle(q, n);
    this.cur = { q: qi, i: n };
    if (!q.multiSelect) this.advance();
    this.onChange?.();
  }

  setOrToggle(q, n) {
    const label = q.options[n].label;
    const set = this.picked.get(q.id);
    if (!q.multiSelect) {
      set.clear();
      if (this.otherText(q)) this.share(q, "");
    }
    if (set.has(label)) set.delete(label); else set.add(label);
  }

  move(step) {
    const rows = this.questions.flatMap((q, qi) => Array.from({ length: this.rowCount(q) }, (_, i) => ({ q: qi, i })));
    if (!rows.length) return;
    const at = rows.findIndex((r) => r.q === this.cur.q && r.i === this.cur.i);
    this.cur = rows[(at + step + rows.length) % rows.length];
  }

  advance() {
    const qs = this.questions;
    for (let k = 1; k < qs.length; k++) {
      const qi = (this.cur.q + k) % qs.length;
      if (!this.answered(qs[qi])) {
        this.cur = { q: qi, i: this.startRow(qs[qi]) };
        return;
      }
    }
  }

  startRow(q) {
    const opts = q.options ?? [];
    const picked = opts.findIndex((o) => this.picked.get(q.id).has(o.label));
    return picked >= 0 ? picked : Math.max(0, opts.findIndex((o) => o.recommended));
  }

  optionCount(q) {
    return q.options?.length ?? 0;
  }

  rowCount(q) {
    return this.optionCount(q) + (this.others.has(q.id) ? 1 : 0);
  }

  isOther(q, i) {
    return this.others.has(q.id) && i === this.optionCount(q);
  }

  // The person wrote own words in it.
  typed() {
    return this.left ?? this.questions.some((q) => this.written.has(q.id) && Boolean(this.otherText(q)));
  }

  otherText(q) {
    return this.others.get(q.id)?.value().trim() ?? "";
  }

  answered(q) {
    return this.picked.get(q.id).size > 0 || Boolean(this.otherText(q));
  }

  // Sets every question to its recommended option (or first option fallback) and returns the answer map.
  acceptAll() {
    if (!this.questions.length || !this.questions.every((q) => (q.options?.length ?? 0) > 0)) return null;
    for (const q of this.questions) {
      const opts = q.options ?? [];
      const opt = opts.find((o) => o.recommended) ?? opts.find((o) => /\(recommended\)/i.test(String(o.label ?? ""))) ?? opts[0];
      if (!opt) return null;
      this.picked.set(q.id, new Set([opt.label]));
      this.share(q, "");
    }
    this.onChange?.();
    return this.answers();
  }

  // {questionId: label | [labels]}, or null while one is unanswered.
  answers() {
    const out = {};
    for (const q of this.questions) {
      if (!this.answered(q)) return null;
      const other = this.otherText(q);
      const set = [...this.picked.get(q.id), ...(other ? [other] : [])];
      out[q.id] = q.multiSelect ? set : set[0];
    }
    return out;
  }

  hint() {
    const q = this.questions[this.cur.q];
    const esc = this.kept ? "Esc closes" : "Esc cancels";
    if (!q) return `Enter submits · ${esc}`;
    const typing = this.otherFocus != null;
    const plan = this.enterPlan(typing);
    const enter = { type: "Enter types an answer", back: "Enter goes back", submit: "Enter submits" }[plan.then] ?? (plan.choose == null ? "Enter next" : "Enter picks");
    if (typing) return `${enter} · Esc goes back`;
    const n = Math.min(this.optionCount(q), 9);
    return ["↑↓ move", q.multiSelect && "Space ticks", enter, n > 1 ? `1–${n} choose` : n === 1 && "1 chooses", esc].filter(Boolean).join(" · ");
  }

  // `id`: the dialog's, so a new card's questions start scrolled to the top. `scroll`: the list's
  // ScrollHandle (null when rendered inline inside the timeline or before Herdr 0.1.15).
  view(t, answer, c, id, scroll, { inline = false } = {}) {
    const qs = this.questions;
    const ready = this.answers() != null;
    const accent = t.accent ?? t.foreground;
    const accentFg = t.accent_foreground ?? t.background;
    const raised = t.raised ?? t.surface ?? t.background;
    const hover = t.hover ?? raised;
    const border = t.border ?? t.input ?? t.dim ?? t.muted;
    const inputCol = t.input ?? border;
    const solid = t.solid ?? t.foreground;
    const solidFg = t.solid_foreground ?? t.background;
    const blocks = qs.map((q, qi) => {
      const set = this.picked.get(q.id);
      const current = qi === this.cur.q && qs.length > 1;
      const lit = (i) => qi === this.cur.q && i === this.cur.i;
      const optionRows = (q.options ?? []).map((o, i) => {
        const on = set.has(o.label);
        const active = lit(i);
        const mark = q.multiSelect
          ? div().flex_none().w(15).h(15).rounded(4).border_1().border_color(on ? accent : inputCol).bg(on ? accent : alpha(t.background, 0))
            .flex().items_center().justify_center().child(on ? icon("check", 10).text_color(accentFg) : div())
          : div().flex_none().w(15).h(15).rounded_full().border_1().border_color(on ? accent : inputCol)
            .flex().items_center().justify_center().child(on ? div().w(7).h(7).rounded_full().bg(accent) : div());
        return h_flex().id(`dlg-q-${q.id}-${i}`).min_h(36).px(10).py(6).gap(10).items_center().rounded(10)
          .border_1().border_color(active ? accent : on ? alpha(accent, 0.5) : alpha(t.background, 0))
          .bg(on ? raised : active ? alpha(raised, 0.72) : alpha(t.background, 0))
          .when(on, (e) => e.shadow_sm())
          .cursor_pointer()
          .hover((s) => s.bg(on ? raised : alpha(raised, 0.6)))
          .on_click((_e, cx) => { this.pick(qi, i); cx.notify(); })
          .child(mark)
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().text_size(12.5).text_color(t.foreground).when(on, (e) => e.font_medium()).child(o.label))
            .when(Boolean(o.description), (e) => e.child(div().text_size(11.5).text_color(t.dim).child(o.description))))
          .when(qi === this.cur.q, (e) => e.child(div().flex_none().text_size(10.5).text_color(on ? accent : t.dim).child(i < 9 ? String(i + 1) : "")));
      });
      return v_flex().flex_none().gap(6)
        .child(h_flex().px(6).gap(8).items_center()
          .when(Boolean(q.header), (e) => e.child(div().flex_none().h(19).px(7).rounded(6).flex().items_center().text_size(10.5).font_medium()
            .text_color(current ? accent : t.dim).bg(alpha(current ? accent : t.muted, 0.14)).child(q.header)))
          .child(div().flex_1().min_w(0).text_size(13).text_color(t.foreground).child(prose(`dlg-question-${q.id}`, q.question || " ", c?.openLink)))
          .when(q.multiSelect, (e) => e.child(div().text_size(11).text_color(t.dim).child("choose any"))))
        .child(v_flex().w_full().p(4).gap(4).rounded(14).bg(t.background)
          .children(optionRows)
          .when(this.others.has(q.id), (e) => e.child(div().id(`dlg-other-${q.id}`).key_context("HerdrChatDialog")
            .on_action("herdrchat_dialog_enter", (_e, cx) => {
              const out = this.key("enter", { inOther: qi });
              if (out) answer("answers", out, cx);
              cx.notify();
            })
            .on_action("herdrchat_dialog_escape", (_e, cx) => { this.key("escape", { inOther: qi }); cx.notify(); })
            .child(Input.new(this.others.get(q.id)).h(32).px(10).rounded(10).border_1().border_color(lit(this.optionCount(q)) ? accent : alpha(inputCol, 0.8))
              .bg(raised).text_size(12.5)))));
    });
    const canAcceptAll = qs.length > 0 && qs.every((q) => (q.options?.length ?? 0) > 0);
    const footer = v_flex().flex_none().gap(6)
      .child(h_flex().w_full().gap(6)
        .when(canAcceptAll, (e) => e.child(h_flex().id(`dlg-yes-all`).flex_1().h(40).px(14).items_center().justify_center().rounded(14).cursor_pointer()
          .border_1().border_color(alpha(border, 0.9)).bg(raised).text_color(t.foreground).text_size(13.5).font_medium()
          .hover((s) => s.bg(hover)).on_click((_e, cx) => { const a = this.acceptAll(); if (a) answer("answers", a, cx); })
          .child("Yes to all")))
        .child(h_flex().id(`dlg-submit`).flex_1().h(40).px(14).items_center().justify_center().rounded(14).cursor_pointer()
          .border_1().border_color(ready ? solid : alpha(border, 0.7))
          .bg(ready ? solid : raised).text_color(ready ? solidFg : t.dim).text_size(13.5).font_semibold()
          .hover((s) => s.opacity(ready ? 0.9 : 1)).on_click((_e, cx) => { const a = this.answers(); if (a) answer("answers", a, cx); })
          .child("Submit")))
      .child(div().px(6).pb(2).text_size(11).text_color(t.dim).child(this.hint()));
    const list = inline
      ? v_flex().id(`dlg-questions-${id}`).gap(SPACE.block).children(blocks)
      : v_flex().id(`dlg-questions-${id}`).min_h(0).overflow_y_scroll().when(Boolean(scroll), (e) => e.track_scroll(scroll)).gap(SPACE.block).children(blocks);
    return [list, footer];
  }
}

const WAITS_NO_MORE = (agent) => `${agent} no longer waits. Your answer goes into the chat as a message.`;
const NO_PASSWORD = " Don’t type a password: it would be visible there.";
// What stands under the list, in layout px: the gap to it, the warning, the gap, the Send button.
const LIST_GAP = 12, FOOT_GAP = 8, SEND_H = 36;
const why = (e) => String(e?.message ?? e);

const askedAt = (ms) => {
  if (Date.now() - ms < 60_000) return "Just now";
  const d = new Date(ms);
  return `Asked ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// The questions the pin keeps (state.pins.questions; board PinTryIt.dc.html): their forms, what the person
// presses, and the pin's Questions pane. A question's words live as long as it stays in the pin.
export class PinQuestions {
  constructor(v) {
    this.v = v;
    this.forms = new Map(); // question id → QuestionsForm
    this.reopened = new Map(); // opened with Change → the form as it was then
    this.notes = new Map(); // question id → why the last press did nothing
    this.late = new Set(); // ids the host said the agent no longer waits for
    this.busy = new Set(); // ids with an answer on its way to the host
  }

  get list() {
    return this.v.store.state.pins?.questions ?? null;
  }

  count() {
    return questionCount(this.v.store.state.pins, this.reopened);
  }

  // An answer is half-written, or a field here has the keyboard (a window in the background has none).
  // `not`: a question whose words don't count.
  typing(not) {
    return (this.list ?? []).some((q) => {
      const was = this.reopened.get(q.id); // Change: its fields before anything was changed
      const form = q.id !== not && (openQuestion(q) || was != null) && this.forms.get(q.id);
      if (!form) return false;
      if (form.pinFocus != null) return true;
      return form.snapshot() !== was && form.typed();
    });
  }

  // When the state changes (never while drawing: a field can't be made there).
  sync() {
    if (!this.list) return;
    const here = new Set(this.list.map((q) => q.id));
    for (const [id, form] of this.forms) {
      if (here.has(id)) continue;
      form.release();
      for (const m of [this.forms, this.reopened, this.notes, this.late]) m.delete(id);
    }
    for (const q of this.list) if (openQuestion(q) && !q.earlier) this.form(q);
  }

  form(q) {
    let form = this.forms.get(q.id);
    if (!form) {
      form = new QuestionsForm(formParts(q), {
        pin: true,
        onChange: (cx) => { this.v.markTyping?.(); this.v.debug?.mark(); cx?.notify(); },
        focusComposer: () => this.v.composer.focus(),
      });
      this.forms.set(q.id, form);
    }
    return form;
  }

  // The pin closed: a Change that changed nothing is forgotten.
  closed() {
    for (const [id, was] of this.reopened) if (this.forms.get(id)?.snapshot() === was) this.reopened.delete(id);
  }

  change(q, cx) {
    const form = this.form(q);
    form.seed(q.answer);
    this.reopened.set(q.id, form.snapshot());
    cx.notify();
  }

  // One entry of pin_answer. `late`: the pin drew that the agent no longer waits.
  entry(q, late, again = false) {
    return {
      question: q.id,
      ...(late ? { late: true } : {}),
      ...(again ? { again: true } : { ...(this.reopened.has(q.id) ? { change: true } : {}), ...this.form(q).fields(q.kind) }),
    };
  }

  send(entries, cx) {
    const answers = entries.filter((e) => !this.busy.has(e.question));
    if (!answers.length) return;
    for (const e of answers) {
      this.busy.add(e.question);
      this.v.dialog?.settle(e.question);
    }
    cx.spawn(async (cx) => {
      try {
        const r = await this.v.req("pin_answer", { answers }, cx);
        for (const result of r?.results ?? []) this.result(result, cx);
      } catch (e) {
        for (const x of answers) this.notes.set(x.question, why(e));
        this.v.flash(`Pinned: ${why(e)}`, cx);
      } finally {
        for (const x of answers) this.busy.delete(x.question);
        cx.notify();
      }
    });
  }

  // protocol.md v3.18, the table "results": what becomes of the words.
  result({ question: id, result, why: reason }, cx) {
    this.notes.delete(id);
    const done = result === "answered" || result === "sent";
    if (result === "too_late") this.late.add(id);
    if (done || result === "closed") {
      this.reopened.delete(id);
      // A private answer is in no field once it has gone.
      if (result === "closed" || this.list?.find((q) => q.id === id)?.private) this.forms.get(id)?.reset();
    }
    if (!done && reason) {
      this.notes.set(id, reason);
      this.v.flash(reason, cx);
    }
  }

  decline(id, cx) {
    cx.spawn(async (cx) => {
      try {
        await this.v.req("pin_decline", { question: id }, cx);
        this.notes.delete(id);
      } catch (e) {
        this.notes.set(id, why(e));
        this.v.flash(`Pinned: ${why(e)}`, cx);
      }
      cx.notify();
    });
  }

  // The pane: [the list, which pins.js lets scroll, the Send button under it]. `md(id, text)` draws markable text.
  // `room`: the height the card has for the pane, null until the kit has said.
  view(t, { agent, md, room }) {
    const groups = questionGroups(this.v.store.state.pins, this.reopened);
    const open = [...groups.waits, ...groups.later];
    // Said before the press, and what the press sends goes by it.
    const late = new Map(open.map((q) => [q.id, q.asked === "wait" && (q.state !== "waiting" || this.late.has(q.id))]));
    // Not delivered with its answer kept: a button of its own.
    const unsent = (q) => q.state === "answered" && q.delivery === "undelivered" && Boolean(q.answer) && !this.reopened.has(q.id);
    const mine = open.filter((q) => !q.earlier && !unsent(q));
    const ready = () => mine.filter((q) => this.forms.get(q.id)?.complete());
    // A private answer that would go into the chat goes only with its warning on screen, right above Send, where
    // the press is: the one in the question can be scrolled away. No room for the line and the button: not sent.
    const secret = (q) => q.private && late.get(q.id);
    const wanted = ready().some(secret);
    const fits = room == null || this.warnH == null ? null : room >= LIST_GAP + this.warnH + FOOT_GAP + SEND_H;
    const warned = wanted && fits === true;
    const goes = () => ready().filter((q) => warned || !secret(q));
    const parts = (list) => list.reduce((n, q) => n + partsOf(q), 0);
    const now = parts(goes()), all = parts(mine);
    const draw = { t, agent, md, late, unsent, warned };
    const label = (text, red) => h_flex().gap(7).items_center().text_size(11.5).font_semibold().text_color(red ? t.blocked : t.muted)
      .children(red ? [div().w(7).h(7).rounded_full().bg(t.blocked)] : []).child(text);
    const list = v_flex().gap(12)
      .children(groups.waits.length ? [label("The agent waits for this", true), ...groups.waits.map((q) => this.card(q, draw))] : [])
      .children(groups.later.length ? [label("When you have time"), ...groups.later.map((q) => this.card(q, draw))] : [])
      .children(open.length ? [] : [div().px(8).py(18).text_center().text_size(12.5).text_color(t.muted).child("No open questions.")])
      .children(groups.done.length ? [label("Answered"), ...groups.done.map((q) => this.answeredRow(q, draw))] : []);
    const text = all > now && now ? `Send ${now} of ${all} answers` : now > 1 ? `Send ${now} answers` : "Send answer";
    const go = h_flex().id("pins-send").h(SEND_H).flex_none().items_center().justify_center().rounded(12).border_1()
      .border_color(now ? t.solid : t.border).bg(now ? t.solid : t.raised).text_color(now ? t.solid_foreground : t.muted)
      .text_size(13).font_semibold().cursor_pointer().hover((s) => s.opacity(now ? 0.9 : 1))
      .on_click((_e, cx) => this.send(goes().map((q) => this.entry(q, late.get(q.id))), cx))
      .child(text);
    // Drawn before its height is known, to measure it.
    const line = wanted && fits !== false ? div().id("pins-warn").flex_none().px(6).text_size(11.5).text_color(t.foreground)
      .on_size_change((size, cx) => this.measured(size.height, cx)).child(`${WAITS_NO_MORE(agent)}${NO_PASSWORD}`) : null;
    return [list, all ? [v_flex().flex_none().gap(FOOT_GAP).children(line ? [line] : []).child(go)] : []];
  }

  small(t, id, text, onPress) {
    return h_flex().id(id).h(26).px(6).flex_none().rounded(6).items_center().text_size(11.5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onPress(cx)).child(text);
  }

  // An agent's words: no pictures, no HTML. Each line is its own text, as on the poster: lineMarkdown reads one
  // line, and in a joined text the next line could undo what it did.
  words(md, id, text) {
    const lines = String(text ?? "").split(/\r\n?|\n/); // each of them ends a line of Markdown
    if (lines.length === 1) return md(id, lineMarkdown(lines[0]));
    return v_flex().gap(1).children(lines.map((l, i) => (l.trim() ? h_flex().child(md(`${id}-${i}`, lineMarkdown(l))) : div().h(6))));
  }

  // Who asks, on a private question only: an MCP server's form names its server in the title, and may ask for a
  // password.
  asker(t, q, md) {
    return q.private && q.kind === "questions" && q.title ? [div().px(6).text_size(11.5).text_color(t.muted).child(this.words(md, `pins-qa-${q.id}`, q.title))] : [];
  }

  measured(height, cx) {
    const h = height / this.v.timeline.scale(); // window px, kept in layout px
    if (Math.abs(h - (this.warnH ?? -1)) < 0.5) return;
    this.warnH = h;
    cx.notify();
  }

  card(q, { t, agent, md, late, unsent, warned }) {
    const parts = formParts(q);
    const line = (text, color = t.muted) => div().px(6).text_size(11.5).text_color(color).child(text);
    const title = (p) => div().px(6).text_size(13).font_medium().child(this.words(md, `pins-qt-${q.id}-${p.id}`, p.question));
    const card = v_flex().id(`pins-card-${q.id}`).flex_none().pt(10).px(6).pb(6).gap(6).rounded(14).bg(t.background)
      .border_1().border_color(t.border);
    const message = q.kind !== "questions" && q.message ? [div().px(6).text_size(12.5).text_color(t.muted).child(this.words(md, `pins-qm-${q.id}`, q.message))] : [];
    const kept = unsent(q) ? answerTexts(q) : null;
    const form = q.earlier ? null : this.forms.get(q.id);
    card.children(this.asker(t, q, md));
    card.children(parts.map((p, k) => v_flex().gap(6).when(k > 0, (e) => e.pt(12).border_t_1().border_color(t.border))
      .children(q.private && p.header ? [div().px(6).text_size(11).text_color(t.dim).child(p.header)] : [])
      .child(title(p))
      .children(k === 0 ? message : [])
      .children(kept ? [div().px(6).text_size(12.5).child(kept[k])] : form ? [this.answerRows(t, q, p, form, late.get(q.id), warned)] : [])));
    if (q.earlier) card.child(line("Asked in another conversation. Open that one to answer."));
    if (late.get(q.id) && !q.earlier) card.child(line(`${WAITS_NO_MORE(agent)}${q.private ? NO_PASSWORD : ""}`, t.foreground));
    if (q.state === "answered" && q.delivery === "undelivered" && !q.earlier) {
      card.child(h_flex().px(6).gap(8).items_center().child(div().flex_1().text_size(11.5).text_color(t.blocked).child("Not delivered."))
        .children(kept ? [this.small(t, `pins-again-${q.id}`, "Send again", (cx) => this.send([this.entry(q, late.get(q.id), true)], cx))] : []));
    }
    if (this.notes.has(q.id)) card.child(line(this.notes.get(q.id), t.blocked));
    return card.child(h_flex().px(6).gap(2).items_center()
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.muted).child(askedAt(q.at)))
      .children(q.asked === "wait" && openQuestion(q) && !q.earlier ? [this.small(t, `pins-no-${q.id}`, "Don’t answer", (cx) => this.decline(q.id, cx))] : [])
      .children(q.item ? [this.small(t, `pins-show-${q.id}`, "Show in chat", (cx) => this.v.revealMessage({ item: q.item }, cx))] : []));
  }

  // A part's options and its text field.
  answerRows(t, q, p, form, late, warned) {
    const set = form.picked.get(p.id);
    const options = (p.options ?? []).map((o, i) => {
      const on = set.has(o.label);
      const mark = div().flex_none().w(15).h(15).border_1().border_color(on ? t.accent : t.dim).flex().items_center().justify_center();
      return h_flex().id(`pins-q-${q.id}-${p.id}-${i}`).min_h(36).px(10).py(6).gap(10).items_center().rounded(10).border_1()
        .border_color(alpha(t.accent, on ? 0.5 : 0)).bg(on ? t.raised : alpha(t.raised, 0)).cursor_pointer()
        .hover((s) => s.bg(on ? t.raised : alpha(t.raised, 0.6)))
        .on_click((_e, cx) => { form.choose(p, i); cx.notify(); })
        .child(p.multiSelect
          ? mark.rounded(4).when(on, (e) => e.bg(t.accent).child(icon("check", 10).text_color(t.background)))
          : mark.rounded_full().when(on, (e) => e.child(div().w(7).h(7).rounded_full().bg(t.accent))))
        .child(v_flex().flex_1().min_w(0).child(div().text_size(12.5).child(o.label))
          .when(Boolean(o.description || o.recommended), (e) => e.child(div().text_size(11.5).text_color(t.muted).child(o.description || "Recommended"))));
    });
    const field = form.pinned.get(p.id);
    return v_flex().gap(6).children(options).children(field ? [div().id(`pins-other-${q.id}-${p.id}`)
      .key_context(p.multiline ? "HerdrChatEditor" : "HerdrChatDialog")
      // Enter sends this one question, when each of its parts has an answer.
      .on_action("herdrchat_dialog_enter", (_e, cx) => {
        if (q.private && late && !warned) return;
        if (form.complete()) this.send([this.entry(q, late)], cx);
      })
      .child((p.multiline ? Textarea.new(field).py(8) : Input.new(field).h(32)).px(10).rounded(10).border_1().border_color(t.border).bg(t.raised).text_size(12.5))] : []);
  }

  answeredRow(q, { t, agent, md }) {
    const texts = answerTexts(q);
    const said = (k) => q.state === "withdrawn" ? "Not needed any more" : q.state === "declined" ? "You didn’t answer"
      : texts?.[k] ?? (q.private ? "Answered. Your answer isn’t saved here." : "Answered with your edited message.");
    const canChange = !q.earlier && (q.state === "declined" || q.delivery === "delivered");
    return v_flex().id(`pins-done-${q.id}`).flex_none().px(11).py(8).gap(8).rounded(12).bg(t.background).border_1().border_color(t.border).text_size(12.5)
      .children(this.asker(t, q, md))
      .children(formParts(q).map((p, k) => v_flex()
        .child(div().text_color(t.muted).child(this.words(md, `pins-dt-${q.id}-${p.id}`, p.question)))
        .child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).child(said(k)))
          .children(k === 0 && canChange ? [this.small(t, `pins-change-${q.id}`, "Change", (cx) => this.change(q, cx))] : []))))
      .children(q.delivery === "sending" ? [div().text_size(11.5).text_color(t.muted).child("On its way.")] : []);
  }
}
