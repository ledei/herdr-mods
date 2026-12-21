// Quest pill: a floating pill showing the quest (swarm) of the focused chat.
// Reads shared("swarm.quest"), published by the swarm mod, keyed by '<terminal>|<cwd>'. No timers except the 4 s "completed" hold.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, exec, focused, shared, terminals, theme } from "herdr";

const COMPLETED_MS = 4000;

/** Same formula as swarm/mod/main.js context(): the chat in focus is every agent terminal in the focused tab. */
export function chatKey() {
  let terminals_ = [];
  let cwd = null;
  try {
    const f = focused();
    terminals_ = (agents() ?? []).filter((a) => a.tab === f?.tab).map((a) => a.address);
    const mine = (terminals() ?? []).find((t) => terminals_.includes(t.address));
    cwd = mine?.cwd || f?.cwd || null;
  } catch {}
  return `${terminals_.length ? terminals_.join(",") : ""}|${cwd || ""}`;
}

/** First line of a failed call: the reply's error, else stderr, else the exit code. */
export function errorLine(res) {
  let parsed = null;
  try { parsed = JSON.parse(res?.stdout); } catch {}
  const msg = parsed?.error || res?.stderr?.trim() || `exit ${res?.code}`;
  return String(msg).split("\n")[0];
}

export default class QuestPill extends View {
  init(_props, _cx) {
    this.open = false;
    this.busy = false;
    this.error = null;
    this.done = null; // { title } while the "Quest completed" state shows
    this.hiddenSwarm = null; // a quest just completed: ignore its stale entry until the publisher drops it
    this.hideTask = null;
    this.closed = false;
  }

  async close() {
    this.closed = true;
    this.hideTask?.cancel();
    this.hideTask = null;
  }

  quest() {
    const q = (shared("swarm.quest") || {})[chatKey()];
    return q && q.swarmId !== this.hiddenSwarm ? q : null;
  }

  complete(q, cx) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(`${appHome()}/bin/herdr-swarm`, ["call", "swarm_kill", JSON.stringify({ swarm_id: q.swarmId, name: "all" })], { timeout: 30000 });
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        const data = parsed?.data ?? parsed;
        if (res.code !== 0 || parsed?.ok === false || !data?.removed) {
          this.error = res.code === 0 && parsed?.ok !== false ? "Quest data was not removed" : errorLine(res);
        } else if (!this.closed) {
          this.done = { title: q.title };
          this.hiddenSwarm = q.swarmId;
          this.open = false;
          this.hideTask?.cancel();
          this.hideTask = cx.timer.after(COMPLETED_MS, (cx) => {
            this.hideTask = null;
            this.done = null;
            cx.notify();
          });
        }
      } catch (e) {
        this.error = String(e?.message || e).split("\n")[0];
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  shell(t, ok) {
    return h_flex().h(34).px(12).gap(10).items_center().rounded(99).bg(t.popover).border(1).border_color(ok ? t.done : t.border);
  }

  render(_cx) {
    const t = theme();
    if (this.done) {
      return this.shell(t, true).id("quest-pill").child(div().text_size(12).text_color(t.done).child("✓"))
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Quest completed"))
        .child(div().text_size(11.5).text_color(t.muted).child(`${this.done.title} removed`));
    }
    const q = this.quest();
    if (!q) return div();
    const total = q.totalCount;
    const bar = h_flex().gap(3).children(q.steps.map((s, i) =>
      div().id(`qp-seg-${i}`).w(16).h(4).rounded(2).bg(s.status === "done" ? t.done : t.raised)));
    const err = this.error ? div().id("qp-error").text_size(11.5).text_color(t.blocked).child(this.error) : null;

    if (q.complete) {
      const pill = this.shell(t, true).id("quest-pill").child(div().text_size(12).text_color(t.done).child("✓"))
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Plan complete"))
        .child(div().text_size(11.5).text_color(t.muted).child(`${total}/${total} steps · ${q.title}`))
        .child(h_flex().id("qp-complete").h(26).px(12).rounded(99).items_center().bg(t.solid)
          .text_size(12).font_semibold().text_color(t.solid_foreground)
          .on_click((_e, cx) => this.complete(q, cx))
          .child(this.busy ? "Completing…" : "Complete quest"));
      return err ? v_flex().gap(6).items_center().child(pill).child(err) : pill;
    }

    const head = this.shell(t, false).id("quest-pill").on_click((_e, cx) => { this.open = !this.open; cx.notify(); })
      .child(div().id("qp-dot").w(7).h(7).rounded(99).bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1200 }))
      .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Ongoing quest"))
      .child(div().text_size(11.5).text_color(t.muted).child(q.title))
      .child(bar)
      .child(div().text_size(11).text_color(t.muted).child(`${q.doneCount}/${total}`))
      .child(div().text_size(11).text_color(t.muted).child(this.open ? "⌃" : "⌄"));
    const col = v_flex().gap(6).items_center().child(head);
    if (this.open) {
      col.child(v_flex().id("qp-steps").w(340).p(8).rounded(12).bg(t.popover).border(1).border_color(t.border)
        .children(q.steps.map((s, i) => h_flex().id(`qp-step-${i}`).h(32).px(8).gap(9).items_center().text_size(12.5)
          .child(div().w(16).h(16).rounded(99).border(1).border_color(s.status === "done" ? t.done : t.border)
            .text_size(10).text_color(t.done).child(s.status === "done" ? "✓" : ""))
          .child(div().flex_1().truncate().text_color(t.foreground).child(s.title))
          .child(div().text_size(11.5).text_color(t.muted).child(s.owner ? `@${s.owner}` : ""))
          .child(div().text_size(11.5).text_color(t.done).child(s.status === "done" ? "Done" : "")))));
    }
    if (err) col.child(err);
    return col;
  }
}
