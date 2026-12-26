// Quest pill: a floating pill showing the quest (swarm) of the focused chat.
// Reads shared("swarm.quest"), published by the swarm mod, keyed by '<terminal>|<cwd>'. No timers except the 4 s "completed" hold and the 6 s question.
import { View, div, svg } from "gpui-kit";
import { Button, Scrollbar, h_flex, v_flex } from "gpui-base";
import { agents, appHome, closeOverlay, exec, focused, layout, notify, openOverlay, run, setShared, settings, shared, terminals, theme } from "herdr";
import { bestOf, countWords, drawSteps, firstOf, goButton, quietButton, stepsBar } from "./step-list.js";

const COMPLETED_MS = 4000;
const ASK_MS = 6000; // how long "Close all agents?" waits for an answer
const REVIEW = "Ready for review"; // the Keep stage: the work is in, the person reviews it
const NOT_CLOSED = "swarm.notclosed"; // the Quest panel's card for a quest whose records could not be copied

/** What waits for the person is read in the Quest panel, and decided there. */
const READ = { plan: ["Read plan", "Read the plan in the Quest panel"], design: ["Look at design", "Look at the design in the Quest panel"], report: ["Read report", "Read the report in the Quest panel"] };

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
const KIT = { div, h_flex, v_flex, svg, Button, Scrollbar };
const ONE_BAR_W = 72, NO_BAR_W = 360, NARROW = 400, SIDE = 8, ACT_W = 80; // the step list's bar with many steps, the width under which the pill has none, the one under which Resume has a short button, the room at the sides, and the least for a button with its gaps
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

/**
 * How wide the chat is, in points: Herdr lets a floating block spill over the edge of what it floats on, and says nowhere
 * how wide that is. So: the window without what stands beside the chat in the layout.
 */
export function chatWidth(tree, window) {
  const pathTo = (n) => (n?.content?.tab === "active" ? [n] : (n?.children ?? []).map(pathTo).filter(Boolean).map((p) => [n, ...p])[0]);
  const path = pathTo(tree) ?? [];
  return path.reduce((width, n, i) => {
    if (n.type !== "row") return width;
    const shown = n.children.filter((c) => !c.hidden || c === path[i + 1]), weight = (c) => (c.size?.px === undefined ? c.size?.weight ?? 1 : 0), mine = path[i + 1];
    if (mine.size?.px !== undefined) return mine.size.px;
    const free = width - shown.reduce((sum, c) => sum + (c.size?.px ?? 0), 0) - (shown.length - 1) * ((n.gap ?? 0) + (n.divider?.width ?? 0));
    return (free * weight(mine)) / shown.reduce((sum, c) => sum + weight(c), 0);
  }, window);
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
    this.foldsBy = {}; // the groups of the step list that were opened or closed
    this.resumed = null; // { id, list, all, left, quests } after Resume, until the Quest panel sends something newer
    this.peek = null;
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

  /** Resume in the bar or the list: the command the Quest panel runs, with the pause that was on the screen. */
  resume(q, action, cx) {
    const id = q.swarmId;
    if (this.busyBy[id]) return;
    this.busyBy[id] = action.quest ?? "all";
    delete this.errorBy[id];
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec(`${appHome()}/bin/herdr-swarm`, ["resume", id, ...(action.quest ? [action.quest] : []), "--seen", action.by], { timeout: 65000 });
        this.busyBy[id] = false;
        let parsed = null;
        try { parsed = JSON.parse(res.stdout); } catch {}
        if (res.code !== 0 || parsed?.ok === false) this.errorBy[id] = errorLine(res);
        else if (!this.closed) {
          const list = JSON.stringify(q.list), before = this.resumed?.id === id && this.resumed.list === list ? this.resumed : { all: false, left: null, quests: [] }, left = parsed?.data?.paused ?? null;
          this.resumed = { ...before, id, list, ...(action.quest ? { quests: [...before.quests, action.quest] } : { left, all: !left }) };
        }
      } catch (e) {
        this.errorBy[id] = firstLine(e?.message || e);
      } finally {
        this.busyBy[id] = false;
        cx.notify();
      }
    });
  }

  /** Answer in the bar: the chat of the agent that asks, or the Quest panel for what the quest asks or has ready. */
  answer(q, action, cx) {
    if (action.kind === "question" || action.kind === "read") {
      const id = q.swarmId, [terminal] = chatKey().split(/[,|]/);
      delete this.errorBy[id];
      if (action.kind === "read") setShared("swarm.focus", { swarmId: id, terminal: terminal || null, view: "plan", at: Date.now() });
      exec(`${appHome()}/bin/herdr-panel`, ["open", "quest", ...(terminal ? ["--terminal", terminal] : ["--active"])], { timeout: 8000 })
        .then((res) => { if (res?.code) throw new Error(errorLine(res)); })
        .catch((e) => { this.errorBy[id] = firstLine(e?.message || e); cx.notify(); });
      return;
    }
    // As the Quest panel opens a member's chat (openMemberChat in swarm/mod/main.js).
    const there = (terminals() ?? []).find((t) => t.address === action.terminal);
    if (!there) return cx.notify(); // closed since the last draw: the button goes
    const chat = there.labels?.["herdr-chat.chat"] || action.chatId, provider = there.labels?.["herdr-chat.provider"] || action.provider;
    if (!chat) return run("agent.focus", { terminal: action.terminal });
    run("overlay.close", { id: "terminal-peek" });
    if (this.peek) closeOverlay(this.peek);
    this.peek = openOverlay({ mod: "chat", kind: "dialog", width: 0.8, height: 0.8, props: { chat, peek: action.terminal, ...(provider ? { provider } : {}) } });
  }

  /** The list as it is now: what the Quest panel sent, and what Resume has changed since, until there is newer. */
  listNow(q) {
    const { list } = q;
    if (this.resumed && (this.resumed.id !== q.swarmId || this.resumed.list !== JSON.stringify(list))) this.resumed = null;
    const { all, left, quests } = this.resumed ?? {}, { bar } = list;
    if (!this.resumed) return list;
    const whole = !bar.action?.quest, goes = (g) => quests.includes(g.id) || (all && !g.paused);
    const groups = list.groups.map((g) => (!goes(g) ? { ...g, ...(all && g.paused ? { action: { kind: "resume", by: "you", quest: g.id, name: g.name } } : {}) }
      : { ...g, action: null, right: g.right.replace(/^Paused, (.)/, (_m, c) => c.toUpperCase()),
        rows: g.rows.map((r) => ({ ...r, why: r.why.replace(/^Paused(\. )?/, ""), ...(r.mark === "pause" ? { mark: "rest", who: r.who.replace(" when you resume", "") } : {}), lanes: r.lanes && r.lanes.map((l) => (l.is === "pause" ? { ...l, is: "rest" } : l)) })) }));
    const still = left ? { text: left === "quota" ? "At your quota limit" : "You paused it", action: { kind: "resume", by: left } } : null;
    const names = groups.filter((g) => quests.includes(g.id)).map((g) => g.name).join(", ");
    // Side quests that are still paused stay in the bar, without the ones you resumed.
    const were = list.groups.filter((g) => g.paused), rest = were.filter((g) => !quests.includes(g.id)), some = quests.length > 0 && !all;
    if (some && rest.length && bar.kind === "pause" && !whole) {
      const action = (g) => ({ kind: "resume", by: "you", quest: g.id, name: g.name });
      return { ...list, groups: groups.map((g) => (rest.includes(list.groups.find((x) => x.id === g.id)) ? { ...g, action: g.id === rest[0].id ? null : action(g) } : g)),
        bar: { kind: "pause", word: "Paused", text: `You paused ${firstOf(rest)}`, action: { ...action(rest[0]), ...(rest.length > 1 ? { many: true } : {}) } } };
    }
    if (some && rest.length && bar.kind === "work") return { ...list, groups, bar: { ...bar, text: bar.text.replace(`${firstOf(were)} paused`, () => `${firstOf(rest)} paused`) } };
    const over = bar.kind === "pause" ? (whole ? all : some) : bar.kind === "work" && some;
    return { ...list, groups, pause: list.pause && !all ? still ?? list.pause : null,
      bar: over ? { kind: "work", word: "Resumed", text: names } : bar.kind === "pause" && whole && still ? { kind: "pause", word: "Paused", ...still } : bar };
  }

  /** The button for an action of the list, or null. No Answer in the asking agent's own chat, or when its terminal is gone. */
  action(q, a) {
    if (!a) return null;
    if (a.kind === "resume") {
      const busy = this.busyBy[q.swarmId], says = `Resume ${a.name ?? "the quest"}`;
      return { label: busy === (a.quest ?? "all") ? "Resuming…" : a.many ? says : "Resume", says, off: Boolean(busy), press: (cx) => this.resume(q, a, cx) };
    }
    if (a.kind === "read") return { label: READ[a.what][0], says: READ[a.what][1], off: false, press: (cx) => this.answer(q, a, cx) };
    if (a.kind === "chat" && (chatKey().split("|")[0].split(",").includes(a.terminal) || !(terminals() ?? []).some((t) => t.address === a.terminal))) return null;
    return { label: "Answer", says: a.kind === "chat" ? `Answer ${a.name} in its chat` : "Answer the question in the Quest panel", off: false, press: (cx) => this.answer(q, a, cx) };
  }

  /** How wide the pill may be in this chat, and how high the window is, in points. */
  room() {
    try {
      const v = globalThis.window.viewport_size(), zoom = settings()?.zoom || 1;
      return [Math.max(200, Math.min(MAX_W, Math.floor(chatWidth(layout(), v.width / zoom)) - 2 * SIDE)), v.height / zoom];
    } catch { return [MAX_W, 800]; }
  }

  /** The quest: the bar and, open, the step list. Both are drawn from the Quest panel's list (step-list.js). */
  stepList(t, q, err) {
    const list = this.listNow(q), id = q.swarmId, bg = t.popover, { bar } = list, act = this.action(q, bar.action), open = Boolean(this.openBy[id]);
    const loud = bar.kind === "ask" || bar.kind === "pause", quiet = bestOf(bg, 4.5, [t.muted, t.foreground]);
    const [width, height] = this.room();
    // With the report in: Complete quest too. Beside two buttons the count is said in fewer words, and where those don't fit either, both go below them (282: the buttons, the dot, the chevron and the gaps).
    const ends = q.planDone && q.complete, brief = act && ends ? bar.text.replace(" steps done", " done") : bar.text;
    const below = ends && (width < NARROW || (Boolean(act) && brief.length * 6.1 > width - 282 - bar.word.length * 6.9)), off = Boolean(this.busyBy[id] || this.blockedBy[id]);
    const buttons = [...(act ? [goButton(KIT, t, "qp-act", !act.off && width < NARROW && bar.kind === "pause" && bar.action?.quest ? "Resume" : act.label, act.says, act.off, act.press)] : []),
      ...(ends ? [goButton(KIT, t, "qp-complete", this.busyBy[id] ? "Completing…" : "Complete quest", "Complete quest", off, (cx) => this.askFirst(q, cx))] : [])];
    const actW = below ? 0 : (act ? Math.max(ACT_W, act.label.length * 6.6 + 34) : 0) + (ends ? 128 : 0);
    const short = width < NARROW && bar.kind === "pause" && Boolean(bar.action?.quest); // no room for a long button beside the words
    const words = !short ? (below ? bar.text : brief) : bar.action.many && !bar.text.startsWith("You paused ") ? `${firstOf(list.groups.filter((g) => g.paused))}. ${bar.text}` : bar.text.replace("You paused ", "");
    const text = `${words}${bar.more ? `, and ${bar.more} more` : ""}`, counts = loud ? "" : countWords(list), short_ = counts.split(",")[0];
    // What is to check again gives way first. The widths are estimates a little above Geist's: the gaps, the dot, the chevron and the step bar, then the words.
    const room = width - 105 - (width >= NO_BAR_W ? ONE_BAR_W + 9 : 0) - actW - bar.word.length * 6.9 - text.length * 6.1;
    const count = !open && counts.length * 6.1 <= room ? counts : short_;
    // Counted from the room there is: closed, the bar is only as wide as its words, and a share of that would cut them.
    const wordMost = Math.floor((width - 16 - actW) * 0.62); // 16: the padding
    const dot = bestOf(bg, 3, [loud ? t.blocked : bar.kind === "work" || bar.kind === "done" ? t.accent : t.dim, t.muted, t.foreground]);
    const toggle = (cx) => { this.openBy[id] = !open; cx.notify(); };
    const chevron = Button.new("qp-toggle").tab_index(0).accessibility_label([bar.word, text, counts, open ? "open" : "closed"].filter(Boolean).join(", "))
      .flex().items_center().justify_center().w(22).h(22).rounded(6).border_1().border_color("#00000000").focus((s) => s.border_color(t.accent))
      .child(svg(`mods/quest-pill/chevron-${open ? "up" : "down"}.svg`).size(14).flex_none().text_color(quiet));
    // Before the building there are no steps to count: the marks are the stages.
    const stages = list.is === "ok" && !list.total && bar.kind === "work" ? h_flex().gap(3).flex_none().children(list.groups.flatMap((g) => g.rows).map((r, i) => div().id(`qp-stage-${i}`).w(16).h(4).rounded(2)
      .bg(r.mark === "todo" ? bestOf(bg, 3, [t.dim, t.muted, t.foreground]) : bestOf(bg, 3, [t.done, t.foreground])).when(r.mark === "now", (e) => e.opacity(0.7)))) : null;
    const head = h_flex().id("qp-row").w_full().h(ROW_H).items_center().pr(actW ? EDGE_PAD : 0).gap(4)
      .child(h_flex().id("quest-pill").flex_1().min_w(0).h(ROW_H).pl(11).pr(5).gap(9).items_center().cursor_pointer().on_click((_e, cx) => toggle(cx))
        .child(div().id("qp-dot").w(7).h(7).rounded(99).flex_none().bg(dot))
        .child(div().flex_none().max_w(wordMost).truncate().text_size(12).font_semibold().text_color(t.foreground).child(bar.word))
        .child(div().id("qp-text").min_w(0).when(open, (e) => e.flex_1()).when(!open, (e) => e.flex_shrink(1000)).truncate().text_size(11.5).text_color(quiet).child(text))
        .children(stages && width >= NO_BAR_W ? [stages] : [])
        .children(count && width >= NO_BAR_W ? [div().flex_none().child(stepsBar(KIT, t, list, ONE_BAR_W))] : [])
        .children(count ? [div().id("qp-count").flex_none().text_size(11.5).text_color(quiet).child(count)] : [])
        .child(quietButton(KIT, "qp-toggle", chevron, toggle).flex_none()))
      .children(below ? [] : buttons);
    // Closed it is as wide as its words, so it covers no more of what is under it than it has to.
    return v_flex().id("qp-list").when(open, (e) => e.w(width)).when(!open, (e) => e.max_w(width))
      .child(head)
      .children(below ? [h_flex().id("qp-below").w_full().justify_end().px(EDGE_PAD).pt(5).gap(6).children(buttons)] : [])
      .children(open ? [div().id("qp-open").w_full().mt(5).border_t(1).border_color(t.border).on_scroll_wheel((_e, cx) => cx.stop_propagation())
        .child(drawSteps(KIT, { t, icons: "mods/quest-pill", list, title: q.title, now: Date.now(), maxH: Math.max(160, Math.min(680, height - 150)), folds: (this.foldsBy[id] ??= {}), redraw: (cx) => cx.notify(), actionOf: (a) => this.action(q, a) }))] : [])
      .children(err ? [div().px(11).pt(6).child(err)] : []);
  }

  // Herdr draws the frame of a floating mod (background, border, radius, padding), so the row is content only.
  // Measured on the live frame: about 5 px above and below and none at the sides. The row pads 5 px on the right so
  // the Complete button has an even 5 px (6 with the border) gap on three sides, and 10 px on the left for the text.
  shell(pr = EDGE_PAD) {
    return h_flex().h(ROW_H).pl(EDGE_PAD).pr(pr).gap(10).items_center().max_w(this.room()[0]);
  }

  /** "Close all agents?" in the row's place. The pointer leaving is heard by the row, which stays, not by a button. */
  question(t, q) {
    const narrow = this.room()[0] < NARROW;
    return this.shell().id("quest-pill").on_hover((over, cx) => { if (!over) this.notYet(cx); })
      .child(div().when(narrow, (e) => e.flex_1()).flex_none().text_size(12).font_semibold().text_color(t.foreground).child(narrow ? "Close all?" : "Close all agents?"))
      .children(narrow ? [] : [div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(q.title)])
      .child(h_flex().id("qp-complete-yes").h(BUTTON_H).px(14).rounded(BUTTON_R).items_center().flex_none()
        .bg(t.solid).text_size(12).font_semibold().text_color(t.solid_foreground)
        // The row is centred and changes width, so this can come under the pointer: a double click is no answer.
        .on_click((e, cx) => { if (e.click_count > 1) return; this.endAsk(); this.complete(q, cx); })
        .child("Complete quest"))
      .child(h_flex().id("qp-not-yet").h(BUTTON_H).min_w(narrow ? 0 : NOT_YET_W).px(14).rounded(BUTTON_R).items_center().justify_center().flex_none()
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
    const err = this.errorBy[id] ? div().id("qp-error").max_w(MAX_W).truncate().text_size(11.5).text_color(t.blocked).child(this.errorBy[id]) : null;
    // From a Quest panel from before: a plan that waits, without a list.
    if (q.awaitingApproval && !q.list) {
      return this.stepList(t, { ...q, list: { is: "ok", done: null, total: null, head: "", waiting: 0, calm: "", groups: [], bar: { kind: "ask", word: "Plan ready", text: q.title, ...(q.canApprove ? { action: { kind: "read", what: "plan" } } : {}) } } }, err);
    }
    // One number everywhere: the step list's, when the Quest panel sends it.
    const { done: doneCount, total } = q.list?.total ? q.list : { done: q.doneCount, total: q.totalCount };
    const unread = Boolean(q.list) && q.list.is !== "ok"; // no number from steps that cannot be read
    const title = div().min_w(56).max_w(240).truncate().text_size(11.5).text_color(t.muted).child(q.title);

    if (this.ask) return err ? v_flex().gap(6).child(this.question(t, q)).child(err) : this.question(t, q);

    if (q.bar && q.list) return this.stepList(t, q, err);

    if (q.planDone) {
      // A plan can end with steps that are not done (stopped, a failed check, the report): no tick, and the count says so.
      const all = !unread && doneCount === total, stopped = q.steps.filter((s) => s.status === "stopped").length;
      const failed = q.steps.filter((s) => s.failed && s.status !== "stopped").length;
      const count = [`${doneCount}/${total} steps done`, ...(failed ? [`${failed} check${failed === 1 ? "" : "s"} failed`] : []), ...(stopped ? [`${stopped} stopped`] : [])];
      const pill = this.shell().id("quest-pill").child(div().text_size(12).text_color(all ? t.done : t.muted).child(all ? "✓" : "–"))
        .child(div().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(q.keep ? REVIEW : all ? "Plan complete" : "Plan ended"))
        .child(div().min_w(0).max_w(260).flex_shrink(1000).truncate().text_size(11.5).text_color(t.muted)
          .child(unread ? q.title : `${all ? `${total}/${total} steps` : count.join(", ")} · ${q.title}`));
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
    const label = q.keep ? REVIEW : "Ongoing quest", count = unread && q.keep ? "" : `${doneCount}/${total}`, waiting = q.reviewPending && !q.keep;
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
          .child(div().flex_none().text_size(11.5).text_color(t.muted).child(`${doneCount} of ${total} done`)))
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
