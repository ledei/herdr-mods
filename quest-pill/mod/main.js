// Quest pill: a floating pill showing the quest (swarm) of the focused chat.
// Reads shared("swarm.quest"), published by the swarm mod, keyed by '<terminal>|<cwd>'. No timers except the 4 s "completed" hold and the 6 s question.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, exec, focused, notify, setShared, shared, terminals, theme } from "herdr";

const COMPLETED_MS = 4000;
const ASK_MS = 6000; // how long "Close all agents?" waits for an answer
const REVIEW = "Waiting for your review"; // the Keep stage: the work is in, the person reviews it
const NOT_CLOSED = "swarm.notclosed"; // the Quest panel's card for a quest whose records could not be copied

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

const MAX_W = 480;
// Herdr's floating frame (measured): radius 8, 1 px border + 5 px padding top and bottom, none at the sides. It does not
// draw its corners fully, so the Complete button is a pill (corner-radius.md, "When it doesn't apply": the inner shape is
// not meant to echo the outer one) with an even gap on every side: top, bottom, right, and the content's left.
// The frame pads 6 px above and below, so a button taller than the row overflows it by the difference.
const FRAME_GAP = 5, FRAME_PAD_V = 6, BUTTON_R = 99;
const ROW_H = 26, BUTTON_H = ROW_H + 2 * (FRAME_PAD_V - FRAME_GAP), EDGE_PAD = FRAME_GAP - 1;
const NOT_YET_W = 122; // "Not yet" lies where "Complete quest" was, and is at least as wide
const firstLine = (x) => String(x ?? "").split("\n")[0];

// The step bar. The row is MAX_W at most and only the title gives way, so the bar gets what the rest leaves: the steps
// narrow as there are more of them, and past THIN_MIN they become one bar in parts by state. Text widths are estimates a
// little above Geist's, and SPARE takes the error.
const WAITING = "Waiting for reviewer";
const SEG_W = 16, SEG_GAP = 3, THIN_GAP = 2, THIN_MIN = 3, PART_MIN = 4, TITLE_MIN = 56, ROW_GAP = 10, SPARE = 8;
const STATES = [["done", "done"], ["working", "working"], ["blocked", "blocked"], ["stopped", "dim"], ["pending", "raised"]]; // state, theme color

function barRoom(label, count, waiting) {
  const others = [7, label.length * 6.4, TITLE_MIN, count.length * 6.6, 12, ...(waiting ? [WAITING.length * 5.9] : [])];
  return Math.floor(MAX_W - 2 * EDGE_PAD - SPARE - others.reduce((sum, w) => sum + w + ROW_GAP, 0));
}

function stepBar(t, steps, room) {
  const n = steps.length, fits = n * SEG_W + (n - 1) * SEG_GAP <= room;
  const gap = fits ? SEG_GAP : THIN_GAP, w = fits ? SEG_W : Math.min(SEG_W, Math.floor((room - (n - 1) * gap) / n));
  // In a chat narrower than the pill the title gives way first (flex_shrink below), then the bar, which never spills.
  const bar = h_flex().id("qp-bar").gap(gap).min_w(0).overflow_hidden();
  if (w >= THIN_MIN) {
    return bar.children(steps.map((s, i) => div().id(`qp-seg-${i}`).w(w).h(4).rounded(Math.min(2, w / 2)).bg(s.status === "done" ? t.done : s.status === "stopped" ? t.dim : t.raised)));
  }
  const of = (s) => (STATES.some(([state]) => state === s.status) ? s.status : "pending");
  const parts = STATES.map(([state, color]) => ({ state, color, count: steps.filter((s) => of(s) === state).length })).filter((p) => p.count);
  const free = room - (parts.length - 1) * gap - parts.length * PART_MIN;
  let seen = 0, used = 0;
  return bar.children(parts.map((p) => {
    seen += p.count;
    const end = Math.round((free * seen) / n), width = PART_MIN + end - used;
    used = end;
    return div().id(`qp-part-${p.state}`).w(width).h(4).rounded(2).bg(t[p.color]);
  }));
}

export default class QuestPill extends View {
  init(_props, _cx) {
    // Everything per quest is keyed by swarmId, so one chat's error or open list never shows in another chat.
    this.openBy = {};
    this.errorBy = {};
    this.busyBy = {};
    this.blockedBy = {}; // a partial kill kept data: Complete quest stays off
    this.ask = null; // { id, key, task } while "Close all agents?" shows, for that quest in that chat
    this.done = null; // { key, title } while the "Quest completed" state shows, in the chat that completed it
    this.hiddenSwarm = null; // just completed: ignore its stale entry until the publisher drops it
    this.hideTask = null;
    this.closed = false;
  }

  async close() {
    this.closed = true;
    this.endAsk();
    this.hideTask?.cancel();
    this.hideTask = null;
  }

  quest() {
    const all = shared("swarm.quest") || {};
    // A new quest may reuse the id: forget the hidden id once no entry carries it any more.
    if (this.hiddenSwarm && !Object.values(all).some((q) => q?.swarmId === this.hiddenSwarm)) this.hiddenSwarm = null;
    const q = all[chatKey()];
    return q && q.swarmId !== this.hiddenSwarm ? q : null;
  }

  forgetNotClosed(id) {
    if (shared(NOT_CLOSED)?.swarmId === id) setShared(NOT_CLOSED, null);
  }

  /** The first press on Complete quest: it closes every agent, so it asks once more, in place. */
  askFirst(q, cx) {
    this.endAsk();
    const ask = { id: q.swarmId, key: chatKey() };
    ask.task = cx.timer.after(ASK_MS, (cx) => { if (this.ask === ask) this.notYet(cx); });
    this.ask = ask;
    cx.notify();
  }

  endAsk() {
    this.ask?.task.cancel();
    this.ask = null;
  }

  notYet(cx) {
    this.endAsk();
    cx.notify();
  }

  complete(q, cx) {
    const id = q.swarmId;
    if (this.busyBy[id] || this.blockedBy[id]) return;
    this.busyBy[id] = true;
    delete this.errorBy[id];
    const key = chatKey();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(`${appHome()}/bin/herdr-swarm`, ["call", "swarm_kill", JSON.stringify({ swarm_id: id, name: "all" })], { timeout: 30000 });
        this.busyBy[id] = false; // before the work on the answer: a task Herdr cuts off runs no finally
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        const data = parsed?.data ?? parsed;
        if (res.code === 0 && parsed?.ok !== false && data?.removed) {
          this.forgetNotClosed(id);
          const record = data.record;
          if (record?.dir) notify({ title: "Quest completed", level: "success", body: `Records saved in ${record.dir}${record.note ? ` (${record.note})` : ""}` });
          if (!this.closed) {
            this.hideTask?.cancel();
            this.hideTask = cx.timer.after(COMPLETED_MS, (cx) => {
              this.hideTask = null;
              this.done = null;
              this.hiddenSwarm = null;
              cx.notify();
            });
            // Set after the timer that takes it down again, so it cannot stay for ever.
            this.done = { key, title: q.title };
            this.hiddenSwarm = id;
          }
        } else if (res.code !== 0 || parsed?.ok === false) {
          this.errorBy[id] = errorLine(res);
          // The records could not be copied. Only the Quest panel can close without them, so hand it the words and open it.
          if (parsed?.noRecord === true) {
            setShared(NOT_CLOSED, { swarmId: id, text: String(parsed.error) });
            const [terminal] = key.split(/[,|]/); // the chat the button was pressed in, not whichever is in front by now
            exec(`${appHome()}/bin/herdr-panel`, ["open", "quest", ...(terminal ? ["--terminal", terminal] : ["--active"])], { timeout: 8000 }).catch(() => {});
          } else this.forgetNotClosed(id);
        } else {
          // Reply ok but the data stayed: say why when the server did, and keep the button off.
          this.errorBy[id] = data?.failed?.[0]?.error ? firstLine(data.failed[0].error) : "Quest data was not removed";
          if (data?.failed?.length || data?.kept?.length) this.blockedBy[id] = true;
        }
      } catch (e) {
        this.errorBy[id] = firstLine(e?.message || e);
      } finally {
        this.busyBy[id] = false;
        cx.notify();
      }
    });
  }

  /** Approval is CLI only (`herdr-swarm approve`, with the sha of the plan that waits), never `call`. Same busy/error bookkeeping as complete(). */
  approve(q, cx) {
    const id = q.swarmId;
    if (this.busyBy[id] || !q.awaitingApproval || !q.canApprove) return;
    this.busyBy[id] = true;
    delete this.errorBy[id];
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(`${appHome()}/bin/herdr-swarm`, ["approve", id, ...(q.planSha ? ["--sha", q.planSha] : [])], { timeout: 30000 });
        this.busyBy[id] = false;
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        if (res.code !== 0 || parsed?.ok === false) this.errorBy[id] = errorLine(res);
      } catch (e) {
        this.errorBy[id] = firstLine(e?.message || e);
      } finally {
        this.busyBy[id] = false;
        cx.notify();
      }
    });
  }

  // Herdr draws the frame of a floating mod (background, border, radius, padding), so the row is content only.
  // Measured on the live frame: about 5 px above and below and none at the sides. The row pads 5 px on the right so
  // the Complete button has an even 5 px (6 with the border) gap on three sides, and 10 px on the left for the text.
  shell(pr = EDGE_PAD) {
    return h_flex().h(ROW_H).pl(EDGE_PAD).pr(pr).gap(10).items_center().max_w(MAX_W);
  }

  /** "Close all agents?" in the row's place. The pointer leaving is heard by the row, which stays, not by a button. */
  question(t, q) {
    return this.shell().id("quest-pill").on_hover((over, cx) => { if (!over) this.notYet(cx); })
      .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child("Close all agents?"))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(q.title))
      .child(h_flex().id("qp-complete-yes").h(BUTTON_H).px(14).rounded(BUTTON_R).items_center().flex_none()
        .bg(t.solid).text_size(12).font_semibold().text_color(t.solid_foreground)
        // The row is centred and changes width, so this can come under the pointer: a double click is no answer.
        .on_click((e, cx) => { if (e.click_count > 1) return; this.endAsk(); this.complete(q, cx); })
        .child("Complete quest"))
      .child(h_flex().id("qp-not-yet").h(BUTTON_H).min_w(NOT_YET_W).px(14).rounded(BUTTON_R).items_center().justify_center().flex_none()
        .hover((s) => s.bg(t.hover)).text_size(12).text_color(t.foreground)
        .on_click((_e, cx) => this.notYet(cx))
        .child("Not yet"));
  }

  render(_cx) {
    const t = theme();
    const q = this.quest(), ask = this.ask;
    if (ask && !(q?.planDone && q.complete && q.swarmId === ask.id && ask.key === chatKey())) this.endAsk();
    if (this.done && this.done.key === chatKey()) {
      return this.shell().id("quest-pill").child(div().text_size(12).text_color(t.done).child("✓"))
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Quest completed"))
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(`${this.done.title} removed`));
    }
    if (!q) return div();
    const id = q.swarmId;
    const total = q.totalCount;
    const title = div().min_w(56).max_w(240).truncate().text_size(11.5).text_color(t.muted).child(q.title);
    const err = this.errorBy[id] ? div().id("qp-error").max_w(MAX_W).truncate().text_size(11.5).text_color(t.blocked).child(this.errorBy[id]) : null;

    if (q.awaitingApproval) {
      const off = this.busyBy[id];
      const pill = this.shell().id("quest-pill").child(div().id("qp-dot").w(7).h(7).rounded(99).flex_none().bg(t.blocked))
        .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child("Council: plan awaiting approval"))
        .child(title);
      if (q.canApprove) {
        pill.child(h_flex().id("qp-approve").h(BUTTON_H).px(14).rounded(BUTTON_R).items_center().flex_none()
          .bg(off ? t.raised : t.solid).text_size(12).font_semibold().text_color(off ? t.dim : t.solid_foreground)
          .when(!off, (b) => b.on_click((_e, cx) => this.approve(q, cx)))
          .child(off ? "Approving…" : "Approve plan"));
      }
      return err ? v_flex().gap(6).child(pill).child(err) : pill;
    }

    if (this.ask) return err ? v_flex().gap(6).child(this.question(t, q)).child(err) : this.question(t, q);

    if (q.planDone) {
      // A plan can end with steps that are not done (stopped, a failed check, the report): no tick, and the count says so.
      const all = q.doneCount === total, stopped = q.steps.filter((s) => s.status === "stopped").length;
      const failed = q.steps.filter((s) => s.failed && s.status !== "stopped").length;
      const count = [`${q.doneCount}/${total} steps done`, ...(failed ? [`${failed} check${failed === 1 ? "" : "s"} failed`] : []), ...(stopped ? [`${stopped} stopped`] : [])];
      const pill = this.shell().id("quest-pill").child(div().text_size(12).text_color(all ? t.done : t.muted).child(all ? "✓" : "–"))
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child(q.keep ? REVIEW : all ? "Plan complete" : "Plan ended"))
        .child(div().min_w(0).max_w(260).truncate().text_size(11.5).text_color(t.muted)
          .child(`${all ? `${total}/${total} steps` : count.join(", ")} · ${q.title}`));
      if (q.complete) {
        const off = this.busyBy[id] || this.blockedBy[id];
        pill.child(h_flex().id("qp-complete").h(BUTTON_H).px(14).rounded(BUTTON_R).items_center().flex_none()
          .bg(off ? t.raised : t.solid).text_size(12).font_semibold().text_color(off ? t.dim : t.solid_foreground)
          .when(!off, (b) => b.on_click((_e, cx) => this.askFirst(q, cx)))
          .child(this.busyBy[id] ? "Completing…" : "Complete quest"));
      }
      return err ? v_flex().gap(6).child(pill).child(err) : pill;
    }

    const working = q.steps.some((s) => s.status === "working") || Boolean(q.extra?.running);
    // No reduced-motion flag is exposed by herdr.d.ts, so the pulse is limited to the busy state.
    const dot = div().id("qp-dot").w(7).h(7).rounded(99).flex_none().bg(t.focus ?? t.accent)
      .when(working, (d) => d.loop("opacity", { from: 0.35, to: 1, period: 1200 }));
    const label = q.keep ? REVIEW : "Ongoing quest", count = `${q.doneCount}/${total}`, waiting = q.reviewPending && !q.keep;
    const bar = stepBar(t, q.steps, barRoom(label, count, waiting));
    const open = Boolean(this.openBy[id]);
    const head = this.shell().id("quest-pill").on_click((_e, cx) => { this.openBy[id] = !open; cx.notify(); })
      .child(dot)
      .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child(label))
      .child(title.flex_shrink(1000))
      .child(bar)
      .child(div().flex_none().text_size(11).text_color(t.muted).child(count))
      .when(waiting, (h) => h.child(div().id("qp-waiting").flex_none().truncate().text_size(11.5).text_color(t.muted).child(WAITING)))
      .child(svg(`mods/quest-pill/chevron-${open ? "up" : "down"}.svg`).size(12).flex_none().text_color(t.muted));
    const col = v_flex().gap(6).child(head);
    if (open) {
      col.child(v_flex().id("qp-steps").w(340).pt(6).border_t(1).border_color(t.border)
        .child(h_flex().id("qp-steps-head").h(32).px(8).gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(q.title))
          .child(div().flex_none().text_size(11.5).text_color(t.muted).child(`${q.doneCount} of ${total} done`)))
        .children(q.steps.map((s, i) => {
          // A plan step's title is often the whole worker brief; the owner then names the row.
          const brief = !q.fromPlan && (!s.title || s.title.length > 44 || /[\/\n]/.test(s.title) || /^repo:/i.test(s.title));
          const done = s.status === "done", stopped = s.status === "stopped";
          return h_flex().id(`qp-step-${i}`).h(32).px(8).gap(9).items_center().text_size(12.5)
            .child(h_flex().w(16).h(16).flex_none().rounded(99).items_center().justify_center().text_size(10)
              .when(done, (c) => c.bg(t.done).text_color(t.solid_foreground).child("✓"))
              .when(!done, (c) => c.border(1).border_color(t.border))
              .when(stopped, (c) => c.text_color(t.muted).child("–")))
            .child(div().flex_1().min_w(0).truncate().text_color(done || stopped ? t.muted : t.foreground).child(brief ? (s.owner || s.title || "Step") : s.title))
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(!brief && s.owner ? `@${s.owner}` : ""))
            .child(div().flex_none().text_size(11).text_color(stopped ? t.muted : t.done).child(done ? "Done" : stopped ? "Stopped" : ""));
        }))
        // Workers outside the plan's steps (fix rounds, helpers): one quiet line, not counted in n of m.
        .when(Boolean(q.extra?.total), (l) => l.child(h_flex().id("qp-extra").h(28).px(8).items_center().text_size(11.5).text_color(t.dim)
          .child(`${q.extra.label || "Fix work"}${q.extra.running ? `: ${q.extra.running} running` : " done"}`))));
    }
    if (err) col.child(err);
    return col;
  }
}
