// The step list: which step a quest is on, who has it, what waits for the person and how much is left. stepRows makes it once
// as plain data, in the Quest panel, which also sends it to the quest pill; drawSteps draws it in both. No imports: a mod can't
// load another mod's files, so quest-pill/mod/step-list.js is an equal copy (step-list.test.mjs), and each mod brings its own kit.

const LANES = ["researcher", "builder", "checker", "prover"], STATES = ["todo", "starting", "running", "done"];
const PART = { researcher: "Read", builder: "Build", checker: "Test", prover: "Final check" };
const DOES = { researcher: "reads the code first", builder: "builds it", checker: "tests it", prover: "does the final check", reader: "works on it" };
const NEEDS = { researcher: "a reader", builder: "a builder", checker: "a tester", prover: "the final check" };
const HAS = { researcher: "Read", builder: "Built", checker: "Tested" };
const FIX_ROUNDS = 2; // as in lib/side-quests.mjs
const isText = (x) => typeof x === "string" && x.trim() !== "";
const inWords = (items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items.join(""));
const stepsIn = (nos) => `${nos.length === 1 ? "step" : "steps"} ${inWords(nos)}`;
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const line = (s, most = 200) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > most ? `${t.slice(0, most - 1).trimEnd()}…` : t; };

// ---- the rows ----

/** Whether the engine's record can be believed: half of it must never look like a finished quest. */
export function soundRecord(r) {
  if (!Array.isArray(r?.quests) || !Array.isArray(r.tasks) || !r.quests.length || !r.tasks.length) return false;
  const quests = new Set(r.quests.map((q) => q?.id)), ids = new Set(r.tasks.map((t) => t?.id));
  return quests.size === r.quests.length && ids.size === r.tasks.length
    && r.quests.every((q) => isText(q?.id) && isText(q.name) && Array.isArray(q.after))
    && r.tasks.every((t) => isText(t?.id) && isText(t.name) && quests.has(t.quest) && Array.isArray(t.after) && t.lanes && typeof t.lanes === "object"
      && Object.keys(t.lanes).length > 0 && Object.entries(t.lanes).every(([l, lane]) => LANES.includes(l) && STATES.includes(lane?.state)));
}

/** An agent on a step: { mark, who }. `does` is what it does when it is at work. */
function agentOn(name, does, person, paused) {
  if (!person || person.state === "left") return { mark: "wait", who: `@${name} left it, nobody has it now` };
  if (person.state === "asks") return { mark: "ask", who: `@${name} waits for your answer` };
  if (person.state === "quota") return { mark: "off", who: `@${name} is out of quota` };
  if (person.state === "error") return { mark: "off", who: `@${name} stopped on an error` };
  if (person.state === "crashed" || person.state === "stuck") return { mark: "off", who: `@${name} ${person.state === "stuck" ? "is stuck" : "crashed"}` };
  if (Array.isArray(paused?.finishing) && !paused.finishing.includes(name)) return { mark: "pause", who: `@${name} goes on when you resume` };
  return person.state === "works" ? { mark: "now", who: does } : { mark: "rest", who: `@${name} has it, and rests right now` };
}

/** "The house and 2 more" */
export const firstOf = (quests) => `${quests[0].name}${quests.length > 1 ? ` and ${quests.length - 1} more` : ""}`;

/**
 * The list as plain data. Every source is one thing's only source: `record` (side-quests.json) has the steps, parts, who and
 * since when; `steps` (view-state's progress, by step) a stop, a check and, without side quests, everything; `people` what
 * each agent does now; `paused` and `pausedQuests` the pauses; `asks` the open questions.
 * @returns { is: "ok"|"unread"|"bad", done, total (null: no count), head, calm, waiting, bar, pause?, groups, extra }
 *   `pause`: { text, action } of the whole quest when the bar has something more urgent
 *   again: how many steps passed before and need one more check (left out when none); such a row has `again` beside the mark
 *   "wait", so a pill from before it still draws the row
 *   group { id, name, single, right, why (it stopped), paused, action (its Resume), done, open, rows }, row { no, name, mark, who, why, at, lanes }
 *   mark: done, now, ask, rest, pause, stop, off (it can't go on), wait (between two agents), todo
 */
export function stepRows({ is = "ok", record = null, steps = [], titles, people = {}, stops = {}, paused = null, pausedQuests = {}, asks = [], extra = null, numbered = true, live = true }) {
  const known = new Map(steps.map((s) => [s.id, s]));
  // The record and the engine cut a name at its first colon. A name from the plan file that starts otherwise is not this step's.
  const nameOf = (id, short) => { const full = titles?.[id]; return full && full.split(":")[0].trim() === short ? full : short; };
  const groups = [];
  const tasks = is === "ok" && record ? record.tasks : [];
  const failed = (id) => Boolean(known.get(id)?.failed), works = (name) => people[name]?.state === "works";
  const stopOf = (t) => {
    const s = known.get(t.id), all = Object.values(t.lanes);
    if (s) return s.status === "stopped" ? s.stop ?? stops[t.id] ?? { why: "" } : null;
    if (all.every((l) => l.state === "done")) return null;
    return [stops[t.id], stops.whole].filter((stop) => stop && !all.some((l) => l.at > stop.ts)).sort((a, b) => b.ts - a.ts)[0] ?? null;
  };
  const partsDone = (t) => Object.values(t.lanes).every((l) => l.state === "done");
  const isDone = (t) => partsDone(t) && !stopOf(t) && !failed(t.id);
  const usedRounds = (t) => t.rounds > FIX_ROUNDS;
  // Your word is needed while a question to open it again waits: such a question always reaches the panel, an old answer does not.
  const needsWord = (q) => Boolean(q.stopped) && !q.locked && asks.some((a) => a.quest === q.id);
  const undone = new Set(tasks.filter((t) => !isDone(t)).map((t) => t.id));

  /**
   * Why a step that passed needs one more check, or null when that is not certain: newer work changed one of its files after
   * its side quest was finished (recordChange in lib/side-quests.mjs), and nobody has checked it or found a fault since.
   */
  const passedBefore = (t, quest) => {
    const why = quest.reopened?.why, at = known.get(t.id)?.passedAt, rows = (x) => (Array.isArray(x) ? x.filter(Boolean) : []);
    const spell = (p) => (record.fold ? String(p).normalize("NFC").toLowerCase() : String(p)), checks = [t.lanes.checker, t.lanes.prover].filter(Boolean);
    // openAgain numbers the step it opens, and its side quest right after it.
    if (!quest.once || quest.locked || quest.stopped || !Number.isFinite(t.begun) || t.begun + 1 !== quest.turn) return null;
    if (!checks.length || checks.some((l) => l.state !== "todo" || l.agent || l.lost) || t.lanes.builder?.state !== "done" || (t.lanes.researcher && t.lanes.researcher.state !== "done")) return null;
    // A found fault goes back to the builder, so then its part began after the pass.
    if (!Number.isFinite(at) || !Number.isFinite(t.lanes.builder.at) || t.lanes.builder.at >= at) return null;
    if (!Array.isArray(record.cases) || rows(record.cases).some((c) => c.quest === quest.id && c.result === "fail" && !c.old)) return null;
    const files = rows(record.files).filter((f) => isText(f.path) && why === `${f.path} changed after it was finished`);
    const owns = (f) => rows(t.owns).some((o) => o.repo === f.repo && typeof o.path === "string" && (o.path === "" || spell(f.path) === o.path || spell(f.path).startsWith(`${o.path}/`)));
    if (!files.length || !files.every((f) => owns(f) || rows(f.tasks).includes(t.id))) return null;
    const others = rows(files[0].tasks).filter((id) => tasks.find((x) => x.id === id)?.quest !== quest.id), by = tasks.find((x) => x.id === others[0]);
    const sure = files.length === 1 && others.length === 1 && record.quests.find((q) => q.id === by?.quest)?.after.includes(quest.id);
    return `Passed before. Needs one more check, because ${sure ? stepsIn(others) : "newer work"} changed its files`;
  };

  const ofTask = (t, quest) => {
    const row = { no: t.id, name: nameOf(t.id, t.name), mark: "todo", who: "", why: "", at: null, lanes: null }, stop = stopOf(t);
    // At the report the engine stops each open step of a stopped side quest: its heading says why.
    if (stop) return { ...row, mark: "stop", why: `Stopped${stop.why && !(quest.stopped && stop.why.startsWith("its side quest ")) ? `: ${line(stop.why)}` : ""}` };
    if (isDone(t)) return { ...row, mark: "done" };
    const names = LANES.filter((l) => t.lanes[l]), has = names.filter((l) => t.lanes[l].state === "done").at(-1);
    const at = names.find((l) => /^(starting|running)$/.test(t.lanes[l].state)) ?? names.find((l) => t.lanes[l].state !== "done"), lane = t.lanes[at];
    const parts = (mark, who, since = null) => ({ ...row, mark, who, at: since, lanes: names.map((l) => ({ name: PART[l], is: t.lanes[l].state === "done" ? "done" : l === at && mark !== "wait" ? mark : "todo" })) });
    // In a stopped side quest whoever is at work finishes the step; nobody takes it further.
    const state = lane?.state === "todo" ? null : people[lane?.agent]?.state, held = (paused ?? pausedQuests[quest.id])?.finishing?.includes(lane?.agent) === false;
    if (quest.stopped && !quest.locked && state !== "asks" && (state !== "works" || held)) return needsWord(quest) && usedRounds(t) ? parts("ask", "Both fix rounds are used. It needs your word.") : { ...row, mark: "stop", why: "Stopped" };
    if (!at) return parts("wait", known.get(t.id)?.unclear ? "The test could not be done" : "A check found faults");
    if (lane.agent && lane.state !== "todo") {
      if (lane.state === "starting" && !people[lane.agent]) return parts("now", `@${lane.agent} is starting`, lane.at);
      const fixes = at === "builder" && t.rounds > 0 && t.rounds <= FIX_ROUNDS;
      const { mark, who } = agentOn(lane.agent, fixes ? `A check found faults. @${lane.agent} fixes them, try ${t.rounds} of ${FIX_ROUNDS}` : `@${lane.agent} ${DOES[at]}`, people[lane.agent], paused ?? pausedQuests[quest.id]);
      return parts(mark, who, mark === "now" ? lane.at ?? null : null);
    }
    if (lane.lost) return parts("wait", `@${lane.lost} left it, nobody has it now`);
    const before = passedBefore(t, quest);
    if (before) return { ...row, mark: "wait", who: before, again: true };
    if (has || t.rounds > 0 || lane.state !== "todo") return parts("wait", has ? `${HAS[has]}, waits for ${NEEDS[at]}` : `Waits for ${NEEDS[at]}`);
    const after = t.after.filter((id) => undone.has(id));
    return { ...row, why: after.length ? `Waits for ${stepsIn(after)}` : "Not started" };
  };

  /** A step that no record has: what its agents say and do. Work that nobody tested is not done. */
  const ofStep = (s) => {
    const row = { no: s.no, name: nameOf(s.id, s.name), mark: "todo", who: "", why: "", at: null, lanes: null }, stop = s.stop ?? stops[s.id];
    if (s.status === "stopped") return { ...row, mark: "stop", why: `Stopped${stop?.why ? `: ${line(stop.why)}` : ""}` };
    // Who only reads and is finished has the step no more, once it stops working. A coordinator has no part in one.
    const here = s.workers.filter((w) => !w.leads && !(w.does === "reader" && w.done && !works(w.name))), of = (does) => here.filter((w) => w.does === does), is = (state) => here.find((w) => people[w.name]?.state === state);
    const builder = of("builder").filter((w) => people[w.name]?.state !== "left").at(-1) ?? of("builder").at(-1), holder = builder ?? of("reader").at(-1) ?? (s.builds ? null : here.at(-1));
    const now = (name, does) => { const x = agentOn(name, does, people[name], paused); return numbered ? x : { ...x, who: x.mark === "rest" ? "Rests right now" : upper(x.who.replace(`@${name} `, "")) }; };
    // An agent can say done and work on. On work that nobody tested yet it is at work; a tick stays.
    const states = s.status !== "done" ? ["works", "quota", "error", "crashed", "stuck"] : s.tested ? [] : ["works"];
    const has = s.workers.find((w) => people[w.name]?.state === "asks") ?? states.map(is).find(Boolean);
    if (has) return { ...row, ...now(has.name, numbered ? `@${has.name} ${DOES[has.tests ? "checker" : has.does]}` : "At work") };
    if (s.status === "done" && s.tested) return { ...row, mark: "done" };
    if (s.unclear) return { ...row, mark: "wait", who: "The test could not be done" };
    if (s.failed) return { ...row, mark: "wait", who: builder ? `A check found faults in what @${builder.name} did` : "A check found faults" };
    if (s.status === "done" || s.handedIn) return { ...row, mark: "wait", who: numbered ? "Handed in, not tested" : "Handed in" }; // without numbers a test can't say whose work it was
    if (holder) return { ...row, ...now(holder.name, "") };
    if (!s.owner && s.workers.some((w) => w.done && !w.challenger)) return { ...row, mark: "wait", who: "Read, waits for a builder" };
    return { ...row, why: s.owner ? `Not started. @${s.owner} takes it` : "Not started" };
  };

  const pausedNow = tasks.length && !paused ? record.quests.filter((q) => pausedQuests[q.id] && !q.locked && !q.stopped) : [];
  const open = new Map(tasks.length ? record.quests.map((q) => [q.id, q]) : []);
  for (const q of open.values()) {
    const mine = tasks.filter((t) => t.quest === q.id), list = mine.map((t) => ofTask(t, q)), done = list.filter((r) => r.mark === "done").length;
    const begun = list.some((r) => r.mark !== "todo"), all = done === list.length, single = list.length === 1;
    const before = q.after.map((id) => open.get(id)).filter((o) => o && !o.locked && !(o.once && !o.stopped)).map((o) => o.name); // as notReady in lib/side-quests.mjs
    const count = begun ? `${done} of ${list.length}` : before.length ? `Waits for ${inWords(before)}` : "Not started";
    const why = q.stopped && !q.locked ? line(q.stopped.why) : "", says = needsWord(q) ? "Needs your word" : q.stopped ? "Stopped" : pausedQuests[q.id] ? "Paused" : q.reopened && !(single && list[0].again) ? "Opened again" : "";
    if (single) {
      const [r] = list;
      if (!mine[0].name.startsWith(q.name)) r.name = `${q.name}: ${r.name}`;
      if (r.mark === "todo" && before.length) r.why = count;
      if (why && r.mark === "stop") r.why = `Stopped: ${why}`; else if (why) r.why = why;
      if (says && !q.locked && r.mark !== "ask" && !(says === "Stopped" && r.mark === "stop")) r.why = [says, r.why].filter(Boolean).join(". ");
    }
    groups.push({ id: q.id, name: q.name, single, ...(why && !single ? { why } : {}), ...(pausedQuests[q.id] && !q.locked && !q.stopped ? { paused: true } : {}), done: all, open: !q.locked && !all && begun, rows: list, right: q.locked ? "Done" : q.stopped ? says : says ? `${says}, ${count.charAt(0).toLowerCase()}${count.slice(1)}` : count });
  }
  const rest = is === "ok" ? steps.filter((s) => !tasks.some((t) => t.id === s.id)) : [];
  if (rest.length) groups.push({ id: "", name: groups.length ? "Other steps" : "", single: false, open: true, right: "", rows: rest.map(ofStep) });
  const other = groups.at(-1);
  if (rest.length && other.name) { const done = other.rows.filter((r) => r.mark === "done").length; other.done = done === rest.length; other.open = !other.done; other.right = other.done ? "Done" : `${done} of ${rest.length}`; }

  const rows = groups.flatMap((g) => g.rows), counted = is === "ok" && numbered && rows.length > 0;
  const nos = (...marks) => rows.filter((r) => marks.includes(r.mark)).map((r) => r.no);
  const total = counted ? rows.length : null, done = counted ? nos("done").length : null, every = counted && done === total, again = counted ? rows.filter((r) => r.again).length : 0;
  // Steps that no row shows at work although one of their agents is: its part is done, or the step is.
  const still = (is) => rows.filter((r) => is(r.mark) && [...(known.get(r.no)?.workers ?? []).filter((w) => !w.leads).map((w) => w.name), ...Object.values(tasks.find((t) => t.id === r.no)?.lanes ?? {}).map((l) => l.agent)].some(works)).map((r) => r.no);
  const atWork = !numbered ? [] : nos("now").length ? nos("now", "rest", "ask") : still((mark) => !["done", "stop", "pause"].includes(mark)), ended = [...open.values()].filter((q) => q.stopped && !q.locked);
  const stopped = numbered ? groups.filter((g) => !ended.some((q) => q.id === g.id)).flatMap((g) => g.rows).filter((r) => r.mark === "stop").map((r) => r.no) : [];
  const busy = nos("now").length > 0 || atWork.length > 0 || extra?.running > 0;
  const passed = numbered && !busy ? still((mark) => mark === "done") : [], named = atWork.length ? atWork : passed; // passed ones only when nothing else is at work
  const working = named.length ? upper(stepsIn(named)) : !busy ? "Nobody works right now" : numbered ? `${extra.label}: ${extra.running} running` : "";

  // What waits for the person, the most urgent first. Only one fits in the bar, and its button opens that one.
  const holds = asks.filter((a) => a.holds);
  const waits = [
    ...Object.entries(people).filter(([, x]) => x.state === "asks").map(([name, x]) => ({ word: `${name} asks you`, text: line(x.asks) || "It waits for your answer", action: x.terminal ? { kind: "chat", name, terminal: x.terminal, chatId: x.chatId ?? null, provider: x.provider ?? null } : null })),
    ...holds.map((a) => ({ word: "A question for you", text: line(a.what), action: { kind: "question", seq: a.seq } })),
  ];
  const can = (action) => (live && action ? { action } : {});
  const waiting = asks.length - holds.length;
  const stops_ = ended.length || stopped.length ? `${upper(inWords([...ended.map((q) => q.name), ...(stopped.length ? [stepsIn(stopped)] : [])]))} stopped` : "";
  const calm = [stops_ && `${stops_}.${busy ? " The rest goes on." : ""}`, waiting ? `${waiting} question${waiting === 1 ? "" : "s"} can wait` : ""].filter(Boolean).join(" ");
  // Who only finishes something in a paused side quest is no work that goes on.
  const goesOn = extra?.running > 0 || groups.some((g) => !pausedNow.some((q) => q.id === g.id) && g.rows.some((r) => r.mark === "now"));
  const quest = goesOn ? null : pausedNow[0], held = nos("pause"), others = pausedNow.length - 1, resumes = (q) => ({ kind: "resume", by: "you", quest: q.id, name: q.name });
  const finishing = [...new Set((paused ? [paused] : quest ? pausedNow.map((q) => pausedQuests[q.id]) : []).flatMap((p) => p.finishing ?? []))];
  const paused_ = goesOn && pausedNow.length ? `${firstOf(pausedNow)} paused` : "";
  const pauseWords = finishing.length ? `Still finishing: ${inWords(finishing.map((n) => `@${n}`))}`
    : paused?.by === "quota" ? "At your quota limit" : quest ? `You paused ${firstOf(pausedNow)}` : `You paused it${numbered && held.length ? ` at ${stepsIn(held)}` : ""}`;
  const bar = waits.length ? { kind: "ask", word: waits[0].word, text: waits[0].text, more: waits.length - 1, ...can(waits[0].action) }
    : paused || quest ? { kind: "pause", word: "Paused", text: pauseWords, ...can(paused ? { kind: "resume", by: paused.by } : { ...resumes(quest), ...(others ? { many: true } : {}) }) }
      : is === "bad" ? { kind: "none", word: "Can't read the steps", text: "" }
        : is === "unread" ? { kind: "none", word: "Reading the steps", text: "" }
          : every ? { kind: "done", word: "Every step is done", text: "" }
            : busy ? { kind: "work", word: "Building", text: [stops_, paused_, working].filter(Boolean).join(". ") }
              : stops_ ? { kind: "stop", word: "Stopped", text: stops_ } : passed.length ? { kind: "work", word: "Building", text: working } : { kind: "rest", word: "Waiting", text: working };
  const head = is === "bad" ? "The steps can't be read right now" : is === "unread" ? "Reading the steps" : paused ? "Paused"
    : every ? "Every step is done" : named.length ? `Now: ${stepsIn(named)}` : working || "Building";
  for (const g of groups) if (live && bar.action?.quest !== g.id && pausedNow.some((q) => q.id === g.id)) g.action = resumes(open.get(g.id));
  return {
    is, done, total, ...(again ? { again } : {}), head, waiting, bar, groups, ...(paused && bar.kind === "ask" ? { pause: { text: pauseWords, ...can({ kind: "resume", by: paused.by }) } } : {}), calm: is === "bad" ? "The agents are not affected. It tries again by itself." : calm,
    ...(extra?.total && is === "ok" ? { extra: `${extra.label || "Fix work"}${extra.running ? `: ${extra.running} running` : " done"}` } : {}),
  };
}

// ---- drawing ----

/** "since 10:46", with the day when it was not today; "" without a time. */
export function sinceWords(at, now) {
  const d = new Date(typeof at === "number" ? at : NaN);
  if (Number.isNaN(d.getTime())) return "";
  const time = [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":"), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const away = Math.round((day(new Date(now)) - day(d)) / 86400000);
  return `since ${away === 0 ? "" : away === 1 ? "yesterday " : `${d.getDate()} ${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[d.getMonth()]} `}${time}`;
}

const rgb = (hex) => (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null);
const lightOf = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** The contrast of two colours, or null when one is no #rrggbb. */
export function contrast(a, b) {
  if (!rgb(a) || !rgb(b)) return null;
  const [x, y] = [lightOf(rgb(a)), lightOf(rgb(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** The first of `colors` that is clear enough on `bg`, else the clearest. */
export function bestOf(bg, least, colors) {
  const given = colors.filter(Boolean), at = (c) => contrast(bg, c) ?? least;
  return given.find((c) => at(c) >= least) ?? given.reduce((a, b) => (at(b) > at(a) ? b : a));
}
/** `color` at `part` over `bg`, solid. */
const tint = (bg, color, part) => { const a = rgb(bg), b = rgb(color); return a && b ? `#${a.map((v, i) => Math.round(v + (b[i] - v) * part).toString(16).padStart(2, "0")).join("")}` : bg; };

/** The quiet text colour on `bg`: the theme's own, or as little stronger as it takes to be read there. */
const softOn = (bg, t) => bestOf(bg, 4.5, [t.muted, ...[0.2, 0.4, 0.6].map((part) => tint(t.muted, t.foreground, part)), t.foreground]);

const FEW = 6; // up to here one piece for each step, above it one bar
/** The bar beside the count: steps done of all steps, so it always says what the count says. `width` null: as wide as there is room. */
export function stepsBar(kit, t, list, width) {
  if (!list.total) return null;
  const bg = t.popover ?? t.background, off = bestOf(bg, 3, [t.dim, t.muted, t.foreground]), on = bestOf(bg, 3, [t.done, t.foreground]);
  const piece = (id, w, part) => {
    const el = kit.div().id(id).h(4).rounded(2).bg(off).overflow_hidden();
    return (w === null ? el.flex_1().min_w(0) : el.w(w).flex_none()).when(part > 0, (e) => e.child(kit.div().h(4).rounded(2).bg(on).w(part === 1 ? "100%" : `${Math.round(part * 100)}%`)));
  };
  const marks = list.groups.flatMap((g) => g.rows).map((r) => r.mark);
  return kit.h_flex().id("steps-bar").gap(3).when(width === null, (e) => e.w_full())
    .children(list.total <= FEW ? marks.map((m, i) => piece(`steps-seg-${i}`, width && 16, m === "done" ? 1 : 0)) : [piece("steps-seg", width, list.done / list.total)]);
}

const SAYS = { done: "Done", now: "At work", ask: "Waits for you", rest: "Rests", pause: "Paused", stop: "Stopped", off: "Can't go on", wait: "Between two agents", todo: "Not started", again: "Passed before, to check again" };
/** "9 of 20 done, 3 to check again" */
export const countWords = (list) => (list.total ? `${list.done} of ${list.total} done${list.again ? `, ${list.again} to check again` : ""}` : "");
const LANE_SAYS = { done: "done", now: "now", ask: "waits for you", rest: "rests", pause: "paused", off: "can't go on", todo: "not yet" };

/**
 * A Button also shows where the keyboard is after a click. So Tab, Enter and Space use the button, and the mouse presses a
 * cover over it, which leaves no frame behind.
 */
export function quietButton(kit, id, button, press) {
  return kit.div().relative().child(button.on_click((_e, cx) => press(cx)))
    .child(kit.div().id(`${id}-press`).absolute().inset_0().cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => press(cx)));
}

/** A pill-shaped button that Tab reaches. `off`: it is running, and can't be pressed again. */
export function goButton(kit, t, id, label, says, off, press) {
  const button = kit.Button.new(id).tab_index(0).accessibility_label(says).flex().items_center().justify_center().flex_none().h(28).px(14).rounded(99)
    .border_1().border_color("#00000000").focus((s) => s.border_color(t.accent)).text_size(12).font_semibold()
    .bg(off ? t.raised : t.solid).text_color(off ? t.muted : t.solid_foreground)
    .when(!off, (b) => b.hover((s) => s.opacity(0.9))).child(kit.div().max_w(150).truncate().child(label)); // a long name gives way
  return off ? button : quietButton(kit, id, button, press).flex_none();
}

/**
 * The open list. `kit`: { div, h_flex, v_flex, svg, Button, Scrollbar? }. `o`: { t (theme()), icons (the mod's folder), list, title
 * (over the chat; null under PLAN), now, maxH, folds (a plain object the caller keeps), redraw(cx), actionOf(action): the button for
 * an action as { label, says, off, press }, or null, error (what a press answered) }. Over the chat the bar has its own button.
 */
export function drawSteps(kit, o) {
  const { div, h_flex, v_flex, svg, Button } = kit, { t, list, folds } = o, bg = t.popover ?? t.background;
  const quiet = softOn(bg, t), chat = o.title != null;
  const chevron = (open) => svg(`${o.icons}/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(quiet);
  const fold = (key, isOpen, label, inner) => quietButton(kit, `steps-${key}`, inner(Button.new(`steps-${key}`).tab_index(0).accessibility_label(`${label}, ${isOpen ? "open" : "closed"}`)
    .w_full().flex().items_center().justify_start().border_1().border_color("#00000000").focus((s) => s.border_color(t.accent)).hover((s) => s.bg(t.raised))),
    (cx) => { folds[key] = !isOpen; o.redraw(cx); }).w_full();

  const mark = (kind, on) => {
    const blue = bestOf(on, 3, [t.accent, t.foreground]), red = bestOf(on, 3, [t.blocked, t.foreground]), grey = bestOf(on, 3, [t.dim, t.muted, t.foreground]), light = softOn(on, t);
    const full = bestOf(on, 3, [t.done, t.foreground]);
    const edge = { done: full, now: blue, ask: red, rest: light, pause: light, off: red, wait: blue }[kind] ?? grey;
    const dot = (c) => div().w(6).h(6).rounded(99).bg(c), dash = (w, h) => div().w(w).h(h).bg(light);
    if (kind === "again") return h_flex().w(16).h(16).mt(1).flex_none().items_center().justify_center().role("image").accessibility_label(SAYS[kind]).child(svg(`${o.icons}/again.svg`).size(15).flex_none().text_color(light));
    return h_flex().w(16).h(16).mt(1).flex_none().rounded(99).items_center().justify_center().gap(2).border(1).border_color(edge)
      .role("image").accessibility_label(SAYS[kind])
      .when(kind === "done", (e) => e.bg(full).text_size(10).text_color(bestOf(full, 4.5, [t.solid_foreground, t.background, t.foreground])).child("✓"))
      .when(kind === "now", (e) => e.child(dot(blue))).when(kind === "ask", (e) => e.child(dot(red))).when(kind === "rest", (e) => e.child(dot(light)))
      .when(kind === "pause", (e) => e.child(dash(2, 6)).child(dash(2, 6))).when(kind === "stop", (e) => e.child(dash(6, 1.5)))
      .when(kind === "off", (e) => e.text_size(10).font_semibold().text_color(bestOf(on, 4.5, [t.foreground])).child("!"));
  };

  const lanes = (parts, on, key) => h_flex().id(`steps-parts-${key}`).role("list").w_full().gap(4).mt(7).mb(5).children(parts.map((l, i) => {
    const color = { done: [t.done], now: [t.foreground], ask: [t.blocked], todo: [t.dim, t.muted] }[l.is] ?? [t.muted], strong = l.is !== "done" && l.is !== "todo";
    return v_flex().id(`steps-part-${key}-${i}`).role("list_item").accessibility_label(`${l.name}: ${LANE_SAYS[l.is]}`).flex_1().when(i < parts.length - 1, (e) => e.min_w(0)).gap(4)
      .child(div().w_full().h(3).rounded(2).bg(bestOf(on, 3, [...color, t.foreground])))
      .child(div().text_size(11).whitespace_nowrap().text_color(strong ? t.foreground : softOn(on, t)).when(strong, (e) => e.font_semibold()).child(l.name));
  }));

  const go = (id, action) => { const a = action && o.actionOf(action); return a ? [goButton(kit, t, id, a.label, a.says, a.off, a.press)] : []; };

  /** Words with a button beside them, or below them when the words would get less than `least`. */
  const wide = (id, least, gap, words, button) => h_flex().id(id).w_full().flex_wrap().items_center().justify_end().gap(gap).child(div().flex_1().min_w(least).child(words)).children(button);
  const said = (id, text, button) => wide(id, 130, 8, h_flex().w_full().gap(8).items_center().child(red()).child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(text)), button).mt(7);

  const row = (r, key) => {
    const kind = r.again ? "again" : r.mark, card = Boolean(r.lanes) || ["now", "ask", "rest", "pause", "off"].includes(r.mark);
    const on = !card ? bg : r.mark === "now" ? tint(bg, t.accent, 0.09) : r.mark === "ask" ? tint(bg, t.blocked, 0.1) : tint(bg, t.foreground, 0.045);
    const soft = softOn(on, t), since = sinceWords(r.at, o.now), who = [r.who, since].filter(Boolean).join(", ");
    return h_flex().id(`steps-row-${key}`).role("list_item").w_full().items_start().gap(8)
      .when(card, (e) => e.child(mark(kind, on)).bg(on).rounded(8).px(6).pt(8).pb(9)).when(!card, (e) => e.child(mark(kind, on)).px(6).py(6))
      .when(r.no !== "", (e) => e.child(div().min_w(17).flex_none().text_right().text_size(12.5).text_color(soft).child(r.no)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().w_full().text_size(12.5).text_color(r.mark === "done" ? soft : t.foreground).when(card, (e) => e.font_semibold()).child(r.name))
        .children(r.lanes ? [lanes(r.lanes, on, key)] : [])
        .children(who ? [div().w_full().text_size(12).text_color(bestOf(on, 4.5, [t.foreground])).opacity(0.85).child(who)] : [])
        .children(r.why ? [div().w_full().text_size(11.5).text_color(soft).child(r.why)] : []));
  };

  const group = (g, i) => {
    const key = `g-${g.id || i}`, named = Boolean(g.name) && !g.single, isOpen = !named || (folds[key] ?? g.open);
    const ready = g.rows.filter((r) => r.mark === "done"), old = named && isOpen && ready.length > 1 && ready.length < g.rows.length, all = old && folds[`${key}-old`];
    const nos = ready.map((r) => Number(r.no)), run = nos.every((n, j) => !j || n === nos[j - 1] + 1);
    const words = run ? `Steps ${nos[0]} to ${nos.at(-1)} are done` : `${ready.length} steps are done`;
    const color = g.done ? quiet : t.foreground, resume = go(`steps-resume-${g.id}`, g.action);
    const beside = (el) => (resume.length ? wide(`steps-head-${g.id}`, 230, 4, el, resume).pr(8) : el);
    return v_flex().id(`steps-group-${i}`).w_full().when(i > 0, (e) => e.border_t(1).border_color(t.border))
      .children(named ? [beside(fold(key, isOpen, `${g.name}, ${g.right}`, (b) => b.min_h(34).pl(9).pr(12).py(6).gap(7)
        .child(chevron(isOpen))
        .child(div().flex_1().min_w(0).line_height(1.4).text_size(12).text_color(color).when(!g.done, (e) => e.font_semibold()).child(g.name))
        .child(div().max_w("55%").line_height(1.4).text_size(11.5).text_right().text_color(quiet).child(g.right))))] : [])
      .children(named && g.why ? [div().w_full().pl(28).pr(12).pb(6).text_size(11.5).text_color(quiet).child(g.why)] : [])
      .children(old ? [fold(`${key}-old`, Boolean(all), words, (b) => b.min_h(28).px(12).py(4).gap(8)
        .child(mark("done", bg)).child(div().text_size(12).text_color(quiet).child(words)).child(chevron(Boolean(all))))] : [])
      .children(isOpen ? [v_flex().id(`steps-rows-${i}`).role("list").w_full().px(6).pb(named ? 6 : 0).gap(2)
        .children(g.rows.filter((r) => !(old && !all && r.mark === "done")).map((r, j) => (g.single ? beside(row(r, `${i}-${j}`)) : row(r, `${i}-${j}`))))] : []);
  };

  const red = () => div().w(7).h(7).rounded(99).flex_none().bg(bestOf(bg, 3, [t.blocked, t.foreground]));
  const count = countWords(list), loud = list.bar.kind === "ask" || list.bar.kind === "pause";
  const top = v_flex().id("steps-now").w_full().px(12).pt(10).pb(11)
    .child(h_flex().w_full().items_start().gap(10)
      .child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child(chat && list.is !== "bad" ? o.title : list.head))
      // Over the chat the closed line already has the count, but not while it says what waits for you, and not what is to check again.
      .when(Boolean(count) && (!chat || loud || list.again), (e) => e.child(div().flex_none().when(Boolean(list.again), (x) => x.max_w("55%").text_right()).text_size(11.5).text_color(quiet).child(count))))
    .children(!chat && list.total ? [div().w_full().mt(8).child(stepsBar(kit, t, list, null))] : [])
    .children(!chat && loud ? [said("steps-ask", `${list.bar.kind === "ask" ? `${list.bar.word}: ` : ""}${list.bar.text}${list.bar.more ? `, and ${list.bar.more} more` : ""}`, go("steps-act", list.bar.action))] : [])
    .children(list.pause ? [said("steps-paused", `Paused. ${list.pause.text}`, go("steps-pause", list.pause.action))] : [])
    .children(o.error ? [div().id("steps-error").role("alert").accessibility_label(o.error).w_full().mt(4).text_size(11.5).text_color(t.foreground).child(o.error)] : [])
    .children(list.calm ? [div().w_full().mt(!chat && list.total ? 8 : 2).text_size(12).text_color(quiet).child(list.calm)] : []);
  const body = v_flex().w_full().pt(4).pb(6).children(list.groups.map(group))
    .children(list.extra ? [div().id("steps-extra").px(12).py(6).text_size(11.5).text_color(quiet).child(list.extra)] : []);
  return v_flex().id("steps-list").role("group").accessibility_label("The steps of the quest").w_full().line_height(1.4).text_color(t.foreground).child(top)
    .children(list.groups.length || list.extra ? [div().relative().w_full().border_t(1).border_color(t.border)
      .child(div().id("steps-scroll").w_full().max_h(o.maxH).overflow_y_scroll().child(body))
      .children(kit.Scrollbar ? [kit.Scrollbar.vertical("steps-scroll").absolute().inset_0()] : [])] : []);
}
