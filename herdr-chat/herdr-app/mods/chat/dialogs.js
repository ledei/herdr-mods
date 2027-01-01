// The open extension dialog (state.dialog), drawn as an AgentGate card above the
// composer: permission → concentric scope switcher + Deny/Allow bar, questions →
// QuestionsForm (questions.js), select → recessed option tray, confirm → No / Yes,
// input / editor → field and Submit. Esc cancels/denies (main.js). Fields are made
// when the dialog first arrives (not in render): `DialogCard.sync` from the record handler.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import * as base from "gpui-base"; // ScrollHandle: Herdr 0.1.15+, so looked up, not imported
import { alpha, icon } from "./util.js";
import { SPACE } from "./space.js";
import { commandLine, toolIcon, toolTitle } from "./cards.js";
import { diffView, prose } from "./rich.js";
import { QuestionsForm } from "./questions.js";

/** Partitions permission choices into AgentGate scope pills, deny buttons, and custom options. */
export function partitionGateChoices(choices) {
  const list = Array.isArray(choices) ? choices : [];
  const allows = [];
  const denies = [];
  const others = [];
  for (const ch of list) {
    if (ch?.kind === "allow" || ch?.kind === "allow_always") allows.push(ch);
    else if (ch?.kind === "deny") denies.push(ch);
    else others.push(ch);
  }
  const segmented = allows.length >= 1 && denies.length >= 1 && others.length === 0;
  return {
    segmented,
    hasScopes: segmented && allows.length >= 2,
    allows,
    denies,
    others,
  };
}

/** Shortens verbose provider scope labels to crisp AgentGate segmented-control copy. */
export function gateScopeLabel(ch) {
  const raw = String(ch?.label ?? "").trim();
  if (/^allow once$/i.test(raw)) return "Just once";
  if (/^(always allow \(this session\)|allow for this session)$/i.test(raw)) return "This session";
  if (/^allow for this turn$/i.test(raw)) return "This turn";
  return raw || (ch?.kind === "allow_always" ? "This session" : "Just once");
}

function gateTheme(t) {
  return {
    surface: t.popover ?? t.surface ?? t.background,
    recessed: t.background,
    raised: t.raised ?? t.surface ?? t.background,
    hover: t.hover ?? t.raised ?? t.surface ?? t.background,
    border: t.border ?? t.input ?? t.dim ?? t.muted,
    input: t.input ?? t.border ?? t.dim ?? t.muted,
    solid: t.solid ?? t.foreground,
    solidFg: t.solid_foreground ?? t.background,
    accent: t.accent ?? t.foreground,
    blocked: t.blocked ?? t.ansi3 ?? t.accent ?? t.foreground,
    danger: t.ansi1 ?? t.blocked ?? t.foreground,
  };
}

export class DialogCard {
  constructor(onChange, focusComposer) {
    this.onChange = onChange; // the field's text changed (the debug dump shows it)
    this.focusComposer = focusComposer;
    this.id = null;
    this.field = null;
    this.form = null;
    this.kept = null; // the pin's form, when the dialog is a question the pin keeps
    this.textDialog = false;
    this.prefill = ""; // what stood in the field before the person wrote
    this.answered = null; // the id of the dialog the person answered last
    this.cutOff = false; // a dialog went while its answer was half-written, and nothing was answered or sent since
    this.cursor = 0;
    this.gateScope = 0;
    this.scroll = null; // the list's ScrollHandle (select options, questions), when Herdr has one
  }

  // The highlighted option of a confirm or a select. For a question the pin keeps it is the pin's form that holds
  // it, so a pick made in the pin shows here, and Enter sends that.
  get sel() {
    return this.kept ? this.kept.cur.i : this.cursor;
  }

  set sel(i) {
    if (this.kept) this.kept.cur = { q: 0, i };
    else this.cursor = i;
  }

  // After a key moved the highlight (main.js): scroll the list so its row, or its question, is on
  // screen. A click doesn't: the user already scrolled to what they clicked.
  reveal() {
    if (!this.scroll) return;
    if (this.form) this.scroll.scroll_to_item(this.form.cur.q);
    else this.scroll.scroll_to_item(this.sel);
  }

  // The person answered dialog `id`, or sent a message (no id): what they type next is no rest of a cut-off answer.
  settle(id = null) {
    if (id !== null) this.answered = id;
    this.cutOff = false;
  }

  // The person wrote something in the card's fields.
  get half() {
    const form = this.kept ?? this.form;
    return form ? form.typed() : Boolean(this.field && this.value().trim() && this.value() !== this.prefill);
  }

  // Called with the current dialog whenever state changes (task/event context).
  // `kept`: that question's form in the pin (questions.js). The card draws it and never releases it, so its
  // words stay when the card goes, and it is the pin's when the card comes back.
  // A question takes the keyboard only when nothing is half-written: not in the pin (`pin`), not in the composer
  // (`draft`), and no answer was cut off. Else what the person types next, and Return, would answer one they have not read.
  sync(dialog, kept = null, { pin = false, draft = false } = {}) {
    if ((dialog?.id ?? null) === this.id && kept === this.kept) return false;
    const hadKeyboard = this.textDialog || this.form?.otherFocus != null;
    const inCard = this.kept?.otherFocus != null; // a pin's form says when its card field has it
    if (this.id !== (dialog?.id ?? null) && this.id !== this.answered && this.half) this.cutOff = true; // it timed out, say
    if (!this.kept) {
      this.field?.release?.();
      this.form?.release();
    }
    this.kept = kept;
    this.field = null;
    this.form = null;
    this.scroll?.release();
    this.scroll = dialog?.method === "select" || dialog?.method === "questions" ? base.ScrollHandle?.new() ?? null : null;
    this.id = dialog?.id ?? null;
    this.cursor = 0;
    this.gateScope = 0;
    this.commandShown = null;
    // A permission's reason goes with its first deny (Esc and Enter in the field
    // pick it): the field asks that choice's question and names it.
    const deny = dialog?.method === "permission" ? dialog.choices?.find((x) => x.kind === "deny") : null;
    if (deny) this.field = InputState.new({ placeholder: `${deny.reasonPrompt || "Reason if denying"} (optional)…` });
    if (dialog?.method === "questions") {
      this.form = kept ?? new QuestionsForm(dialog.questions ?? [], { onChange: this.onChange, focusComposer: this.focusComposer });
    }
    if (kept && (dialog?.method === "input" || dialog?.method === "editor")) this.field = kept.others.get("v");
    else {
      if (dialog?.method === "input") this.field = InputState.new({ placeholder: dialog.placeholder ?? "", value: dialog.prefill ?? "" });
      if (dialog?.method === "editor") {
        this.field = TextareaState.new({ placeholder: dialog.placeholder ?? "", value: dialog.prefill ?? "" });
        this.field.set_auto_grow(3, 12);
      }
      this.field?.on?.("change", (_e, cx) => this.onChange?.(cx));
    }
    this.prefill = dialog?.prefill ?? "";
    this.textDialog = dialog?.method === "input" || dialog?.method === "editor";
    if (this.textDialog && !this.cutOff && !pin && !draft) this.field.focus();
    else if (hadKeyboard && (!pin || inCard)) this.focusComposer(); // the card's field is gone
    return true;
  }

  value() {
    return this.field?.value() ?? "";
  }

  setGateScope(index, cx) {
    const next = Math.max(0, Number(index) || 0);
    if (next === this.gateScope) return;
    this.gateScope = next;
    this.onChange?.(cx);
  }

  /** Moves the active permission scope pill (when segmented) or choice cursor. */
  movePermission(step, d) {
    const gate = partitionGateChoices(d?.choices);
    if (gate.hasScopes) {
      const n = gate.allows.length;
      this.gateScope = (this.gateScope + step + n) % n;
      return;
    }
    const n = (d?.choices ?? []).length;
    if (n) this.sel = (this.sel + step + n) % n;
  }

  // permission: the choice for a key (1-based number, "enter" = selected scope allow
  // or primary allow, "escape" = deny), with the deny reason when there is one.
  choiceFor(d, key) {
    const list = d.choices ?? [];
    let ch = null;
    if (typeof key === "number") ch = list[key - 1] ?? null;
    else if (key === "enter") {
      const gate = partitionGateChoices(list);
      if (gate.hasScopes) ch = gate.allows[this.gateScope] ?? gate.allows[0] ?? null;
      else ch = list.find((x) => x.kind === "allow") ?? list[this.sel] ?? null;
    } else if (key === "escape") ch = list.find((x) => x.kind === "deny") ?? null;
    return ch ? this.choiceAnswer(ch) : null;
  }

  // Choice ch as an answer: a deny carries the reason typed in the field.
  choiceAnswer(ch) {
    const reason = ch.kind === "deny" ? this.value().trim() : "";
    return { choice: ch.id, ...(reason ? { message: reason } : {}) };
  }

  // answer(kind, value, cx): kind "value" | "confirm" | "cancel" | "submit"
  view(d, pending, t, answer, c, { inline = false } = {}) {
    if (d.method === "permission") return this.permissionView(d, pending, t, answer, c);
    if (d.method === "questions") {
      const n = (d.questions ?? []).length;
      const subtitle = n > 1 ? `${n} questions · choose options below` : "Select an option or type a custom reply";
      return this.frame(d, pending, t, answer, { iconName: "help", tone: "accent", subtitle, cancelLabel: "cancel", inline })
        .children(this.form.view(t, answer, c, d.id, inline ? null : this.scroll, { inline }));
    }
    const g = gateTheme(t);
    const [head, ...rest] = String(d.title ?? "").split("\n");
    const more = rest.join("\n").trim();
    const shortMsg = d.message && !/\n|^#|\*\*/.test(d.message) && d.message.length <= 120 ? d.message : null;
    let body;
    if (d.method === "select") {
      const options = v_flex().id(`dlg-options-${d.id}`).min_h(0).overflow_y_scroll().when(Boolean(this.scroll), (e) => e.track_scroll(this.scroll))
        .p(4).gap(4).rounded(14).bg(g.recessed)
        .children((d.options ?? []).map((o, i) => {
          const active = i === this.sel;
          return h_flex().id(`dlg-opt-${i}`).flex_none().min_h(34).px(10).py(6).gap(8).items_center()
            .rounded(10).border_1().border_color(active ? g.accent : alpha(g.recessed, 0))
            .bg(active ? g.raised : alpha(g.recessed, 0)).cursor_pointer()
            .hover((s) => s.bg(g.raised)).on_click((_e, cx) => answer("value", o, cx))
            .child(div().flex_none().w(16).text_size(11).text_color(active ? g.accent : t.dim).child(i < 9 ? String(i + 1) : ""))
            .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).when(active, (e) => e.font_medium()).child(o));
        }));
      body = v_flex().min_h(0).gap(6).child(options)
        .child(div().flex_none().px(6).pb(2).text_size(11).text_color(t.dim).child("↑↓ choose · Enter pick (with the composer empty)"));
    } else if (d.method === "confirm") {
      const yesActive = this.sel === 0;
      const noBtn = h_flex().id("dlg-no").flex_1().h(40).px(14).items_center().justify_center().rounded(14).cursor_pointer()
        .border_1().border_color(yesActive ? alpha(g.border, 0.9) : g.solid)
        .bg(yesActive ? g.raised : g.solid).text_color(yesActive ? t.foreground : g.solidFg)
        .text_size(13.5).font_medium().hover((s) => s.opacity(0.88))
        .on_click((_e, cx) => answer("confirm", false, cx)).child("No");
      const yesBtn = h_flex().id("dlg-yes").flex_1().h(40).px(14).items_center().justify_center().rounded(14).cursor_pointer()
        .border_1().border_color(yesActive ? g.solid : alpha(g.border, 0.9))
        .bg(yesActive ? g.solid : g.raised).text_color(yesActive ? g.solidFg : t.foreground)
        .text_size(13.5).font_semibold().hover((s) => s.opacity(0.9))
        .on_click((_e, cx) => answer("confirm", true, cx)).child("Yes");
      body = v_flex().gap(6)
        .child(h_flex().w_full().gap(6).child(noBtn).child(yesBtn))
        .child(div().px(6).pb(2).text_size(11).text_color(t.dim).child(`↑↓ switch · Enter confirm · Esc ${this.kept ? "close" : "cancel"}`));
    } else {
      const field = d.method === "editor"
        ? Textarea.new(this.field).w_full().px(10).py(8).rounded(14).border_1().border_color(alpha(g.input, 0.9)).bg(g.recessed).text_size(12.5)
        : Input.new(this.field).h(36).px(10).rounded(14).border_1().border_color(alpha(g.input, 0.9)).bg(g.recessed).text_size(12.5);
      const wrap = div().id("dlg-field").key_context(d.method === "editor" ? "HerdrChatEditor" : "HerdrChatDialog")
        .on_action("herdrchat_dialog_enter", (_e, cx) => answer("submit", null, cx))
        .on_action("herdrchat_dialog_escape", (_e, cx) => answer("cancel", null, cx))
        .child(field);
      const submitBtn = h_flex().id("dlg-submit").w_full().h(40).px(14).items_center().justify_center().rounded(14).cursor_pointer()
        .bg(g.solid).text_color(g.solidFg).text_size(13.5).font_semibold()
        .hover((s) => s.opacity(0.9)).on_click((_e, cx) => answer("submit", null, cx)).child("Submit");
      body = v_flex().gap(6).child(wrap).child(submitBtn);
    }
    return this.frame(d, pending, t, answer, {
      iconName: d.method === "select" ? "list-checks" : "alert",
      tone: "blocked",
      title: head || "Action required",
      subtitle: shortMsg,
      cancelLabel: "cancel",
    })
      .when(Boolean(more), (e) => e.child(div().id(`dlg-more-${d.id}`).max_h(240).overflow_y_scroll().px(10).py(8).rounded(14).bg(g.recessed)
        .font_family(c.mono).text_size(11.5).text_color(t.muted).child(more)))
      .when(Boolean(d.message && !shortMsg), (e) => e.child(div().id(`dlg-message-${d.id}`).max_h(160).overflow_y_scroll().px(10).py(8).rounded(14).bg(g.recessed)
        .text_size(12.5).text_color(t.muted).child(prose(`dlg-message-md-${d.id}`, d.message, c.openLink))))
      .child(body);
  }

  /** Concentric AgentGate outer shell with leading 44x44 tinted icon tile, title/subtitle, and Esc pill. */
  frame(d, pending, t, answer, iconOrOpts, cancelLabelArg) {
    const opts = typeof iconOrOpts === "string"
      ? { iconName: iconOrOpts, cancelLabel: cancelLabelArg ?? "cancel" }
      : (iconOrOpts ?? {});
    const g = gateTheme(t);
    const left = d.timeoutAt ? Math.max(0, Math.round((d.timeoutAt - Date.now()) / 1000)) : null;
    const toneColor = opts.tone === "accent" ? g.accent : g.blocked;
    const cancelLabel = opts.cancelLabel ?? "cancel";
    const title = opts.title || d.title || "The agent asks";
    const subtitle = opts.subtitle || null;
    const badge = div().flex_none().w(42).h(42).rounded(12).flex().items_center().justify_center()
      .bg(alpha(toneColor, 0.14)).border_1().border_color(alpha(toneColor, 0.24))
      .child(icon(opts.iconName ?? "shield", 19).text_color(toneColor));
    const card = v_flex().gap(6).p(6).rounded(opts.inline ? 16 : 20).border_1().border_color(alpha(g.border, 0.9)).bg(g.surface);
    return (opts.inline ? card.shadow_sm() : card.min_h(0).shadow_lg())
      .child(h_flex().flex_none().px(8).pt(8).pb(6).gap(12).items_center()
        .child(badge)
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(15).font_semibold().text_color(t.foreground).truncate().child(title))
          .when(Boolean(subtitle), (e) => e.child(div().text_size(12.5).text_color(t.muted).truncate().child(subtitle))))
        .child(h_flex().flex_none().gap(6).items_center()
          .when(pending > 1, (e) => e.child(div().h(22).px(7).rounded(7).flex().items_center().bg(g.recessed)
            .text_size(10.5).text_color(t.dim).child(`+${pending - 1}`)))
          .when(left != null, (e) => e.child(div().h(22).px(7).rounded(7).flex().items_center().bg(g.recessed)
            .text_size(10.5).text_color(t.dim).child(`${left}s`)))
          // A question the pin keeps only closes here: a cross, never a no.
          .child(this.kept && d.method !== "permission"
            ? div().id("dlg-cancel").w(28).h(28).rounded(6).flex().items_center().justify_center().cursor_pointer()
              .hover((s) => s.bg(g.hover)).tooltip("Answer later in the pin")
              .on_click((_e, cx) => answer("cancel", null, cx)).child(icon("x", 14).text_color(t.muted))
            : div().id("dlg-cancel").h(26).px(8).rounded(8).flex().items_center().cursor_pointer()
            .bg(alpha(g.recessed, 0.7)).border_1().border_color(alpha(g.border, 0.7))
            .text_size(11).text_color(t.dim).hover((s) => s.bg(g.hover).text_color(t.foreground))
            .on_click((_e, cx) => (cancelLabel === "deny" ? answer("choice", this.choiceFor(d, "escape"), cx) : answer("cancel", null, cx)))
            .child(cancelLabel === "deny" ? "Esc deny" : "Esc"))));
  }

  // The agent wants to run a tool: AgentGate header + recessed tool/diff preview +
  // segmented scope toggle (Just once / This session) + 50/50 Deny/Allow action bar.
  permissionView(d, pending, t, answer, c) {
    const g = gateTheme(t);
    const tl = d.tool;
    const choices = d.choices ?? [];
    const gate = partitionGateChoices(choices);
    const hasDeny = gate.denies.length > 0;
    const permId = `perm-${d.id}`;
    const hasCmd = tl?.detail?.type === "bash" && Boolean(tl.detail.command);
    const open = hasCmd && /\n/.test(tl.detail.command) !== c.expanded.has(permId);
    const shortMsg = d.message && !/\n|^#|\*\*/.test(d.message) && d.message.length <= 110 ? d.message : null;
    const subtitle = shortMsg ?? (tl?.name ? `Tool permission · ${tl.name}` : null);
    const head = tl ? h_flex().id(`dlg-head-${d.id}`).h(34).px(10).gap(8).items_center().rounded(14)
      .border_1().border_color(alpha(g.border, 0.7)).bg(g.recessed)
      .when(hasCmd, (e) => e.cursor_pointer().hover((x) => x.bg(g.hover)).on_click((_e, cx) => c.toggle(permId, cx)))
      .child(icon(toolIcon(tl.detail), 13).text_color(t.dim))
      .child(toolTitle({ ...tl, id: permId }, tl.detail ?? { type: "generic", tool: tl.name }, c)) : null;
    const diff = tl?.detail?.diffLines?.length ? div().id(`dlg-diff-${d.id}`).max_h(240).overflow_y_scroll().rounded(14).overflow_hidden().child(diffView(permId, tl.detail.diffLines, c)) : null;
    const cmd = open ? div().id(`dlg-cmd-${d.id}`).max_h(200).overflow_y_scroll().px(10).py(8).rounded(14).bg(g.recessed)
      .child(commandLine(tl.detail.command, c)) : null;
    this.commandShown = Boolean(cmd); // (the debug dump)
    const args = tl && !tl.detail && tl.args && tl.args !== "{}" ? div().px(10).py(8).rounded(14).bg(g.recessed).font_family(c.mono).text_size(11.5)
      .text_color(t.dim).max_h(120).overflow_hidden().child(tl.args) : null;

    const actionBlocks = [];
    let hint;
    if (gate.segmented) {
      const scopeIdx = Math.min(this.gateScope, gate.allows.length - 1);
      const activeAllow = gate.allows[scopeIdx] ?? gate.allows[0];
      const primaryDeny = gate.denies[0];
      const extraDenies = gate.denies.slice(1);
      if (gate.hasScopes) {
        const scopeBar = h_flex().w_full().p(4).gap(4).rounded(14).bg(g.recessed)
          .children(gate.allows.map((ch, idx) => {
            const active = idx === scopeIdx;
            return h_flex().id(`dlg-scope-${ch.id}`).flex_1().min_w(0).h(34).px(10).gap(6).items_center().justify_center()
              .rounded(10).cursor_pointer().tooltip(ch.description ?? ch.label)
              .border_1().border_color(active ? alpha(g.border, 0.9) : alpha(g.recessed, 0))
              .bg(active ? g.raised : alpha(g.recessed, 0))
              .when(active, (e) => e.shadow_sm())
              .text_color(active ? t.foreground : t.muted).text_size(12.5)
              .when(active, (e) => e.font_medium())
              .hover((s) => (active ? s.text_color(t.foreground) : s.text_color(t.foreground).bg(alpha(g.raised, 0.45))))
              .on_click((_e, cx) => this.setGateScope(idx, cx))
              .child(icon(ch.kind === "allow_always" ? "message" : "clock", 14).text_color(active ? t.foreground : t.muted))
              .child(div().min_w(0).truncate().child(gateScopeLabel(ch)));
          }));
        actionBlocks.push(scopeBar);
      }
      const allowLabel = gate.hasScopes ? "Allow" : (/^allow once$/i.test(activeAllow.label) ? "Allow" : activeAllow.label);
      const denyBtn = h_flex().id(`dlg-choice-${primaryDeny.id}`).flex_1().h(40).px(14).items_center().justify_center()
        .rounded(14).cursor_pointer().tooltip(primaryDeny.description ?? primaryDeny.label)
        .border_1().border_color(alpha(g.border, 0.9)).bg(g.raised).text_color(t.foreground)
        .text_size(13.5).font_medium()
        .hover((s) => s.bg(alpha(g.danger, 0.14)).border_color(alpha(g.danger, 0.45)).text_color(g.danger))
        .on_click((_e, cx) => answer("choice", this.choiceAnswer(primaryDeny), cx))
        .child(primaryDeny.label);
      const allowBtn = h_flex().id(`dlg-choice-${activeAllow.id}`).flex_1().h(40).px(14).items_center().justify_center()
        .rounded(14).cursor_pointer().tooltip(activeAllow.description ?? activeAllow.label)
        .bg(g.solid).text_color(g.solidFg).text_size(13.5).font_semibold()
        .hover((s) => s.opacity(0.9))
        .on_click((_e, cx) => answer("choice", this.choiceAnswer(activeAllow), cx))
        .child(allowLabel);
      actionBlocks.push(h_flex().w_full().gap(6).child(denyBtn).child(allowBtn));
      if (extraDenies.length) {
        actionBlocks.push(h_flex().w_full().gap(6).children(extraDenies.map((ch) => h_flex().id(`dlg-choice-${ch.id}`)
          .flex_1().h(32).px(10).items_center().justify_center().rounded(10).cursor_pointer()
          .border_1().border_color(alpha(g.danger, 0.28)).bg(alpha(g.danger, 0.08)).text_color(g.danger)
          .text_size(12).font_medium().tooltip(ch.description ?? ch.label)
          .hover((s) => s.bg(alpha(g.danger, 0.16)))
          .on_click((_e, cx) => answer("choice", this.choiceAnswer(ch), cx))
          .child(ch.label))));
      }
      hint = gate.hasScopes
        ? `↑↓ scope · Enter allow (${gateScopeLabel(activeAllow)}) · 1–${choices.length} pick · Esc deny`
        : `Enter allow · Esc deny · 1–${choices.length} pick`;
    } else {
      const button = (ch, i) => {
        const allow = ch.kind === "allow" || ch.kind === "allow_always", deny = ch.kind === "deny";
        const bg = allow ? g.solid : g.raised;
        const fg = allow ? g.solidFg : t.foreground;
        return h_flex().id(`dlg-choice-${ch.id}`).flex_1().min_w(120).h(38).px(12).gap(6).items_center().justify_center()
          .rounded(14).cursor_pointer().tooltip(ch.description ?? ch.label)
          .border_1().border_color(allow ? g.solid : alpha(g.border, 0.9)).bg(bg).text_color(fg)
          .text_size(13).font_medium()
          .hover((s) => (deny ? s.bg(alpha(g.danger, 0.14)).border_color(alpha(g.danger, 0.45)).text_color(g.danger) : s.opacity(0.9)))
          .on_click((_e, cx) => answer("choice", this.choiceAnswer(ch), cx))
          .child(div().text_size(10.5).opacity(0.6).child(String(i + 1)))
          .child(div().truncate().child(ch.label));
      };
      actionBlocks.push(h_flex().w_full().gap(6).flex_wrap().children(choices.map(button)));
      hint = `1–${choices.length} choose · Enter ${choices.find((x) => x.kind === "allow")?.label ?? "the first"}${hasDeny ? " · Esc deny" : ""}`;
    }

    let wrap = null;
    if (hasDeny && this.field) {
      wrap = div().id("dlg-field").key_context("HerdrChatDialog")
        .on_action("herdrchat_dialog_enter", (_e, cx) => answer("choice", this.choiceFor(d, "escape"), cx))
        .on_action("herdrchat_dialog_escape", (_e, cx) => answer("choice", this.choiceFor(d, "escape"), cx))
        .child(Input.new(this.field).h(32).px(10).rounded(12).border_1().border_color(alpha(g.input, 0.8)).bg(g.recessed).text_size(12));
    }

    return this.frame(d, pending, t, answer, {
      iconName: tl?.detail ? toolIcon(tl.detail) : "shield",
      tone: "blocked",
      subtitle,
      cancelLabel: hasDeny ? "deny" : "cancel",
    })
      .children(head ? [head] : [])
      .children(cmd ? [cmd] : [])
      .children(diff ? [diff] : [])
      // A plan to approve (Claude's ExitPlanMode) is markdown: render it as such, scrolling when long.
      .when(Boolean(d.message && !shortMsg), (e) => e.child(div().id("dlg-message").max_h(260).overflow_y_scroll().px(10).py(8).rounded(14).bg(g.recessed)
        .text_size(13).child(prose(`dlg-md-${d.id}`, d.message, c.openLink))))
      .children(args ? [args] : [])
      .children(actionBlocks)
      .children(wrap ? [wrap] : [])
      .child(div().px(6).pb(2).text_size(11).text_color(t.dim).child(hint));
  }
}
