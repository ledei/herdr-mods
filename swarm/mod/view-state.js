// Pure view-state derivation for the Lo-fi Quest Studio GPUI mod.
// Zero GPUI/Herdr imports so every layout, wire, progress, and failover edge case is unit-tested in Node.
import { onlyExplain } from "./chat-state.js";
import { soundRecord, stepRows } from "./step-list.js";

export const STAGE_W = 490;
export const STAGE_H = 294;

export const PROVIDERS = {
  claude: { id: "claude", label: "Claude", short: "C", color: "#d97757" },
  agy: { id: "agy", label: "Antigravity", short: "G", color: "#4d9cf6" },
  codex: { id: "codex", label: "Codex", short: "X", color: "#34d399" },
};

export const STATUS_COLORS = {
  working: "#34d399",
  waiting: "#60a5fa",
  idle: "#60a5fa",
  done: "#34d399",
  blocked: "#fbbf24",
  rate_limited: "#f87171",
  stalled: "#fbbf24",
  stopped: "#71717a",
  killed: "#52525b",
};

// Coordinates on the first Studio picture (490x294, no longer drawn) matching Variant F Command-Pod layout.
export const STUDIO_BAYS = {
  coordinator: {
    slot: "coordinator",
    label: "War-Table",
    x: 68,
    y: 122,
    sprite: "mods/swarm/assets/char-2.png",
    prop: "mods/swarm/assets/PC_FRONT_ON_1.png",
    propOffset: { dx: 18, dy: 14, w: 16, h: 32 },
  },
  workers: [
    {
      slot: "bay-1",
      label: "Bay 1",
      x: 204,
      y: 108,
      sprite: "mods/swarm/assets/char-3.png",
      prop: "mods/swarm/assets/PC_FRONT_ON_1.png",
      propOffset: { dx: 18, dy: 12, w: 16, h: 32 },
    },
    {
      slot: "bay-2",
      label: "Bay 2",
      x: 298,
      y: 108,
      sprite: "mods/swarm/assets/char-0.png",
      prop: "mods/swarm/assets/PC_FRONT_ON_1.png",
      propOffset: { dx: 18, dy: 12, w: 16, h: 32 },
    },
    {
      slot: "bay-3",
      label: "Bay 3",
      x: 392,
      y: 108,
      sprite: "mods/swarm/assets/char-5.png",
      prop: "mods/swarm/assets/PC_FRONT_ON_1.png",
      propOffset: { dx: 18, dy: 12, w: 16, h: 32 },
    },
    {
      slot: "verifier",
      label: "Verifier",
      x: 168,
      y: 208,
      sprite: "mods/swarm/assets/char-1.png",
      prop: "mods/swarm/assets/LAPTOP_FRONT_ON_1.png",
      propOffset: { dx: 18, dy: 24, w: 16, h: 16 },
    },
    {
      slot: "bay-4",
      label: "Bay 4",
      x: 306,
      y: 208,
      sprite: "mods/swarm/assets/char-4.png",
      prop: "mods/swarm/assets/LAPTOP_FRONT_ON_1.png",
      propOffset: { dx: 18, dy: 24, w: 16, h: 16 },
    },
  ],
};

/** The plan's markdown file: `plan.planFile` as recorded, else the first absolute or `~/` .md path in the goal. Null when none. */
export function planFileOf(plan) {
  if (typeof plan?.planFile === "string" && plan.planFile.trim()) return plan.planFile.trim();
  for (const t of [plan?.goal?.line, plan?.goal?.title]) {
    const m = typeof t === "string" && t.match(/(?:^|[\s("'`])((?:~|)\/[^\s"'`)\]]*\.md)(?![\w/])/);
    if (m) return m[1];
  }
  return null;
}

/** Who owns each step of a plan's markdown file, by the step's number; "" for a step that names nobody (parseSteps in lib/gate.mjs reads the same lines). */
export function stepOwners(text) {
  const owners = {};
  let id = null, fence = null;
  // Cleaned as the engine does before it reads (readPlanFile in bin/herdr-swarm.mjs).
  for (const line of String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n")) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; continue; }
    if (fence) continue;
    const head = /^#{2,4}\s+(?:step\s*)?(\d+)\s*[.):\-]?\s*(.*)$/i.exec(line);
    if (head) { id = head[1]; owners[id] ??= ""; continue; }
    if (/^#{1,4}\s/.test(line)) { id = null; continue; }
    const owner = id && /^\s*(?:[-*]\s*)?\**\s*owner\s*\**\s*:\s*\**\s*(.*?)\s*$/i.exec(line);
    if (owner) owners[id] = owner[1].replace(/[`*@]/g, "").trim().toLowerCase();
  }
  return owners;
}

/**
 * The full name of each step of a plan's markdown file, by the step's number (the engine and its record cut a name at its
 * first colon). Read as stepOwners does; the first heading of a number wins, and a last line without an end may be half
 * written.
 */
export function stepTitles(text) {
  const titles = {};
  let fence = null;
  for (const line of String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n").slice(0, -1)) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; continue; }
    const head = !fence && /^#{2,4}\s+(?:step\s*)?(\d+)\s*[.):\-]?\s*(.*?)\s*$/i.exec(line);
    if (head) titles[head[1]] ??= head[2];
  }
  return titles;
}

/** Markdown for a quest with no plan file: its goal, then each worker's brief. Empty string when it has neither. */
export function planBriefMarkdown(goal, tasks) {
  const parts = [];
  if (goal?.title) parts.push(`# ${goal.title}`);
  if (goal?.line) parts.push(goal.line);
  for (const [name, text] of Object.entries(tasks || {})) {
    if (typeof text === "string" && text.trim()) parts.push(`## @${name}\n\n${text.trim()}`);
  }
  return parts.join("\n\n");
}

export function providerMeta(id) {
  return PROVIDERS[id] ?? { id: id || "claude", label: id || "Agent", short: (id || "A")[0].toUpperCase(), color: "#a1a1aa" };
}

export function normalizeStatus(member) {
  if (!member) return "idle";
  if (member.status === "killed") return "killed";
  if (member.rateLimit) return "rate_limited";
  const live = member.live?.status || member.status || "waiting";
  // A chat whose terminal ended does nothing, whatever the member file still says; troubleOf says whether it crashed.
  const closed = isClosed(member);
  if (!closed && (live === "working" || live === "starting")) return "working";
  if (!closed && (live === "blocked" || live === "error")) return "blocked";
  if (live === "done" || live === "completed") return "done";
  if (member.live && member.live.state && member.live.state !== "live") return "stopped";
  return "waiting";
}

export function formatRelativeAge(ts, now = Date.now()) {
  if (!ts) return "";
  const sec = Math.max(0, Math.floor((now - Number(ts)) / 1000));
  if (sec < 10) return "now";
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

export function pickNextProvider(currentProvider, availableProviders = [], defaultOrder = null) {
  const avail = Array.isArray(availableProviders) ? availableProviders : [];
  const order = (defaultOrder && defaultOrder[currentProvider]) || ["claude", "agy", "codex"];
  for (const cand of [...order, ...avail]) {
    if (cand !== currentProvider && avail.includes(cand)) return cand;
  }
  return null;
}

/** A real model name, or "default" when the provider (Codex) reports none. */
export function modelLabel(model) {
  const m = typeof model === "string" ? model.trim() : "";
  return !m || /^(null|undefined)$/i.test(m) ? "default" : m;
}

/**
 * What a post says, read once: every step and agent asks it of every post at every draw, and Herdr stops a draw after about
 * 50 ms. A poll brings the same posts as new objects, so it is kept by all that the answers rest on. A draw that was
 * stopped has kept what it read, so the next one gets further.
 */
const READ = new Map(), READ_MOST = 5000;
const readBy = new WeakMap();
function read(p, what, ask) {
  let kept = readBy.get(p);
  if (!kept) {
    const key = JSON.stringify([p.from, p.kind, p.verdict, p.decision?.kind, p.text]);
    kept = READ.get(key);
    if (!kept) {
      if (READ.size >= READ_MOST) READ.clear();
      READ.set(key, kept = {});
    }
    readBy.set(p, kept);
  }
  if (!(what in kept)) kept[what] = ask(p);
  return kept[what];
}

/** One agent's posts, in order. Looked up, not searched for: every agent and step asks. */
function postsOf(posts, name) {
  if (!Array.isArray(posts)) return [];
  let kept = BY_AGENT.get(posts);
  if (kept?.length !== posts.length) {
    BY_AGENT.set(posts, kept = { length: posts.length, by: new Map() });
    for (const p of posts) if (p) kept.by.has(p.from) ? kept.by.get(p.from).push(p) : kept.by.set(p.from, [p]);
  }
  return kept.by.get(name) ?? [];
}
const BY_AGENT = new WeakMap();

/** Any done / VERIFIED post by this member. */
export function hasDonePost(posts, name) {
  return postsOf(posts, name).some((p) => read(p, "done", isDone));
}
const isDone = (p) => p.kind === "done" || p.verdict?.result === "VERIFIED" || /^\s*VERIFIED\b/.test(p.text || "") || saysDone(p, p.from);

/**
 * A plain message that opens "@coordinator <name> done" / "DONE", or "@coordinator Step 3 done" / "STEP 4 (quest-log)
 * finished": workers briefed before kind="done" was required report this way.
 */
function saysDone(p, name) {
  if (p.kind && p.kind !== "message") return false;
  const who = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*(@[\\w-]+\\s+)*(${who}\\s+)?(step\\s*\\d+\\s*(\\([^)]*\\)\\s*)?)?(done|finished)\\b`, "i").test(p.text || "");
}

const isTester = (m) => /^(verifier|tester|reviewer|judge|challenger)\b/i.test(String(m?.role || "").trim());
/**
 * A test result, { result, step }: `verdict` on the post (lib/verdicts.mjs), else what the first line says, as older posts
 * have only that; null for none. A pass opens the line, in capitals (a commit or "step 8" may come first); a report may
 * say "NOT VERIFIED" further on.
 */
const resultOf = (p) => read(p, "result", readResult);
function readResult(p) {
  if (p.verdict?.result) return p.verdict;
  const line = String(p.text || "").trimStart().split("\n", 1)[0].slice(0, 400);
  const opens = /^(?:[\s*_`>#]|@[a-z0-9-]+(?![a-z0-9-])[:,]?|(?:[0-9a-f]{7,40}|step +\d{1,3})\b[:,]?)*(NOT VERIFIED|VERIFIED|INCONCLUSIVE)\b/i.exec(line)?.[1];
  const result = opens === "VERIFIED" || /^[ni]/i.test(opens ?? "") ? opens.toUpperCase()
    : p.kind === "review" || p.kind === "done" ? /\b(NOT VERIFIED|INCONCLUSIVE)\b/.exec(line)?.[1] : null;
  return result ? { result, step: /\bsteps? +(\d{1,3})\b/i.exec(line)?.[1] ?? (/\bwhole quest\b/i.test(line) ? "whole" : null) } : null;
}
/**
 * A tester whose last word on some step was no pass: whatever else they posted, their step is not finished. Only a pass
 * answers a "no", and from somebody whose results are saved (`verdict`) only a saved one. A pass that names no step speaks
 * for all they tested.
 */
function notPassed(posts, name, m) {
  const last = new Map();
  let saves = false;
  if (isTester(m)) for (const p of postsOf(posts, name)) {
    const said = resultOf(p);
    if (!said) continue;
    const pass = said.result === "VERIFIED", saved = Boolean(p.verdict?.result);
    saves ||= saved;
    if (pass && saves && !saved) continue;
    if (said.step) last.delete(""); else if (pass) last.clear();
    last.set(said.step ?? "", pass);
  }
  return [...last.values()].includes(false);
}

/** Whose step is a check and not a building step, and whose result a step waits for (isChecker in lib/agents.mjs). */
const CHECKS = /^(verifier|tester|reviewer|judge)\b/i;
const isChecker = (m) => m?.workspace === "reviewer" && CHECKS.test(String(m.role || "").trim());
/** Only reads: a researcher, a challenger. */
const isReader = (m) => m?.workspace === "reviewer" && !isChecker(m);

/**
 * Who the plan gives a step to, also somebody who was never started: `builds` when that is somebody who builds, and
 * `finishes(name)`, whether that agent's word can finish it. A reader's can't when the step is somebody else's; a
 * coordinator in a step changes nothing. `selected.owners` is stepOwners of the plan file, null until it is read: a step
 * it does not have is not read yet, and then no reader finishes it.
 */
function stepTeam(selected, id, workers) {
  const members = selected.members ?? {}, plan = selected.plan ?? {}, low = (name) => String(name).toLowerCase();
  const memberOf = (name) => members[name] ?? members[Object.keys(members).find((n) => low(n) === name)];
  const leads = (name) => name === "coordinator" || memberOf(name)?.role === "coordinator";
  const doer = (name) => {
    const m = memberOf(name);
    return !leads(name) && (m ? !isReader(m) && !isChecker(m) : !CHECKS.test(plan.agents?.[low(name)]?.role ?? ""));
  };
  const listed = Array.isArray(plan.building) ? plan.building.find((b) => String(b?.id) === id) : null;
  const owners = [selected.owners?.[id], ...(listed?.owners ?? [])].filter(Boolean).map(low).filter((name) => !leads(name));
  const others = workers.some(doer);
  const read = selected.owners === undefined || Object.hasOwn(selected.owners ?? {}, id);
  const readersOwn = read && !others && (owners.length ? (name) => owners.includes(low(name)) : () => !listed);
  return { builds: Boolean(listed) || others || owners.some(doer), finishes: (name) => !isReader(members[name]) || Boolean(readersOwn && readersOwn(name)) };
}

/**
 * What the engine's record (side-quests.json, `selected.record`) says about a step of a quest with side quests: done with
 * every lane it has. Null when the posts decide: no side quests, or a step that builds nothing and is in none of them. A
 * building step that the record does not name, or a record that cannot be read, is not done.
 */
function recordedDone(selected, id, builds) {
  if (!selected.plan?.sideQuests) return null;
  const tasks = selected.record?.tasks, task = Array.isArray(tasks) ? tasks.find((t) => String(t?.id) === id) : null;
  if (!task) return builds ? false : null;
  const lanes = Object.values(task.lanes ?? {});
  return lanes.length > 0 && lanes.every((lane) => lane?.state === "done");
}

/**
 * The newest test result about a plan step, from whichever tester: `pass` true, false or null (none yet), and `noAt`, the
 * number of the post that failed it; for the step list also `unclear`, the test could not be done and no
 * fault was found since the step was last handed in, and `passAt`, the number of the pass. A result that names no step
 * counts when it is from one of the step's own testers; one of theirs for the whole quest only takes a pass back
 * (lib/verdicts.mjs covers a step with it only after that step's own pass). As there, a commit that was passed is not put in doubt by an INCONCLUSIVE, and from somebody whose results are saved only a saved pass counts.
 */
function stepResult(posts, members, id, builders, testers) {
  let pass = null, wholeNo = false, noAt, passAt;
  let stepSaid, wholeSaid, stepFault = false, wholeFault = false; // only for `unclear`
  const saves = new Set(), passed = new Set();
  for (const p of posts) {
    const from = p?.from;
    const said = p && resultOf(p);
    if (p?.kind === "done" && builders.includes(from) && !isReader(members[from]) && handsIn(p.text, id)) stepFault = wholeFault = false;
    if (!said || builders.includes(from) || !isTester(members[from])) continue;
    const yes = said.result === "VERIFIED", saved = Boolean(p.verdict?.result), own = testers.includes(from);
    if (saved) saves.add(from);
    if (yes && saves.has(from) && !saved) continue;
    if (said.result === "INCONCLUSIVE" && passed.has(p.verdict?.commit)) continue;
    if (said.step === "whole") {
      if (own) { wholeNo = !yes; wholeSaid = said.result; if (!yes) noAt = p.seq; if (said.result !== "INCONCLUSIVE") wholeFault = !yes; }
      continue;
    }
    if (said.step === null ? !own : String(said.step) !== String(id)) continue;
    pass = yes;
    wholeNo = false;
    stepSaid = said.result;
    if (yes) { passAt = p.seq; wholeFault = false; } else noAt = p.seq;
    if (said.result !== "INCONCLUSIVE") stepFault = !yes;
    if (yes && p.verdict?.commit) passed.add(p.verdict.commit);
  }
  const now = wholeNo ? false : pass;
  return { pass: now, noAt: now === false ? noAt : undefined, unclear: now === false && (wholeNo ? wholeSaid : stepSaid) === "INCONCLUSIVE" && !stepFault && !wholeFault, passAt };
}

/** Whether a builder's done post can be about step `id`: it names that step, or none. */
function handsIn(text, id) {
  const named = (String(text ?? "").match(/\bsteps? +\d\w*(?:(?:,| and|, and) +\d\w*)*/gi) ?? []).flatMap((x) => x.match(/\d\w*/g));
  return !named.length || named.includes(String(id));
}

/** A worker whose latest post is kind "done" and who is idle again has finished: the Hearth, not the desk. */
export function postedDone(posts, name) {
  return postsOf(posts, name).at(-1)?.kind === "done";
}

const GONE_STATES = new Set(["gone", "exited", "dead", "missing", "closed", "killed"]);
/** Killed, or its terminal no longer exists. */
export function isGone(m) {
  return Boolean(m) && (m.status === "killed" || GONE_STATES.has(String(m.live?.state || "").toLowerCase()));
}

/**
 * Why a member can't go on, for the Hall: "crashed" (its terminal ended with no done or review since its last brief, whatever
 * hc's reason, a restart of the Mac too; only "killed" means somebody closed it), "stuck" (its last word was "blocked", or everybody waits while a message to it lies
 * unread), else null. Waiting for the person and out of quota are states of their own.
 */
function troubleOf(selected, name, m) {
  if (m.status === "killed" || m.rateLimit || everDone(selected, name)) return null;
  if (isClosed(m)) return m.live.reason && m.live.reason !== "killed" && !everReviewed(selected, name) ? "crashed" : null; // no reason: not known
  if (normalizeStatus(m) !== "waiting") return null;
  const last = postsOf(selected.posts, name).at(-1);
  return last?.kind === "blocked" || selected.stall?.unreadMentions?.[name]?.length ? "stuck" : null;
}

/**
 * The posts that still count for `name`, by the engine's rule for an agent whose terminal ended (diagnoseStall in
 * lib/store.mjs): only what came after its last brief, so one that died in a second round has not finished. All of them count
 * while its terminal lives, for one the coordinator retired (`killed`) and without `briefSeq` (an older engine).
 * A post without a number is one of `earlierDone`, older than all of `posts`: a brief among those outdates it.
 */
function standing(selected, name, posts) {
  const m = selected?.members?.[name];
  if (!isClosed(m) || m.status === "killed" || !Number.isFinite(m.briefSeq)) return posts;
  const first = selected.posts?.[0]?.seq ?? Infinity;
  return posts.filter((p) => p?.from !== name || (Number.isFinite(p.seq) ? p.seq > m.briefSeq : m.briefSeq < first));
}

/**
 * Also what is older than the newest posts the panel gets: a plan step's worker has all of that in `earlierPosts`, anybody
 * else only what says done, finished or VERIFIED, in `earlierDone`. That is a field of its own because earlierPosts also
 * decides which steps are finished and whether fix work still runs.
 */
const everSaid = (selected, name) => {
  const own = postsOf(selected.earlierPosts, name);
  return standing(selected, name, [...(own.length ? own : postsOf(selected.earlierDone, name)), ...postsOf(selected.posts, name)]);
};
const everDone = (selected, name) => hasDonePost(everSaid(selected, name), name);
/** A `review` is a finished job to the engine too. */
const everReviewed = (selected, name) => everSaid(selected, name).some((p) => p?.from === name && p.kind === "review");
const isClosed = (m) => m?.live?.state === "finished";

// Somebody is at it: in a terminal that is still there, working, or waiting for the person or a limit. Handed in or not.
const atWork = (m) => Boolean(m) && !isGone(m) && !isClosed(m) && ["working", "blocked", "rate_limited"].includes(normalizeStatus(m));

/**
 * The nodes as the Hall places them: a closed chat neither types nor sits at the Council table; it waits in its own room,
 * or at the Hearth when it had finished. `trouble` says who can't go on. Every other list keeps allNodes as it is.
 */
function hallNodesOf(selected, nodes) {
  return nodes.map((n) => {
    const m = n.isCoordinator ? null : selected.members?.[n.name];
    if (!m) return { ...n, trouble: null };
    const trouble = troubleOf(selected, n.name, m);
    if (!isClosed(m) || n.status === "rate_limited") return { ...n, trouble };
    return { ...n, trouble, gone: true, status: everDone(selected, n.name) ? "done" : "waiting" };
  });
}

/**
 * One line for the hall bar: what is happening now, else what comes next. A crashed agent is never the one at work, or next.
 * Who works on a numbered step is the step list's answer: an agent can say done and work on, and a coordinator is at no step.
 */
function nowLine({ steps, totalCount }, list, hallNodes, ended) {
  if (ended) return "Quest ended";
  const rows = list.groups.flatMap((g) => g.rows).filter((r) => r.no), crashed = new Set(hallNodes.filter((n) => n.trouble === "crashed").map((n) => n.name));
  const first = (status, test = () => true) => steps.find((s) => s.status === status && test(s))?.title;
  const lines = [["Now", rows.length ? rows.find((r) => r.mark === "now")?.name : first("working")], ["Crashed", first("blocked", (s) => crashed.has(s.owner))], ["Stuck", first("blocked")], ["Next", steps.find((s) => s.status === "pending" || (rows.length && s.status === "working"))?.title], ["Stopped", first("stopped")]];
  const hit = lines.find(([, title]) => title);
  return hit ? `${hit[0]}: ${hit[1]}` : totalCount ? "All steps done" : "Spawn workers or post a plan";
}

/** The Quest has ended when it has members and every one of them is gone. */
export function questEnded(members) {
  const list = Object.values(members && typeof members === "object" ? members : {}).filter(Boolean);
  return list.length > 0 && list.every(isGone);
}

const PR_URL = /https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/i;
const SHA_RE = /\b(?:head(?:\s+sha)?|sha)\s*[:=]?\s*`?([0-9a-f]{7,40})\b/i;

/** Latest PR URL and short head SHA a member posted, or null. `merged` when that post says the PR merged. */
export function proofOf(posts, name) {
  const list = postsOf(posts, name);
  let pr = null, sha = null, merged = false;
  for (let i = list.length - 1; i >= 0 && !(pr && sha); i--) {
    const own = read(list[i], "proof", readProof);
    if (!pr && own.pr) ({ pr, merged } = own);
    sha ??= own.sha;
  }
  return pr || sha ? { pr, sha, merged } : null;
}
function readProof(p) {
  const text = String(p.text || "");
  const pr = text.match(PR_URL)?.[0] ?? null;
  const merged = Boolean(pr) && /\bmerged\b/i.test(text) && !/\b(?:not|never|isn't|wasn't)\s+(?:yet\s+)?merged\b/i.test(text);
  return { pr, merged, sha: text.match(SHA_RE)?.[1].slice(0, 7) ?? null };
}

/** Places coordinator + active workers onto Studio bays (verifiers prefer the Verifier Bench). */
export function assignBays(selected) {
  const plan = selected?.plan ?? {};
  const membersObj = selected?.members ?? {};
  const coordProvider = plan.coordinator?.provider || "claude";
  const coordTerminal = plan.coordinator?.terminal || null;
  // Gone members leave their desk: to the Hearth if they finished (or the Quest ended), else off the map.
  const ended = questEnded(membersObj);
  const activeWorkers = Object.entries(membersObj)
    .filter(([name, m]) => m && (!isGone(m) || ended || postedDone(selected?.posts, name) || hasDonePost(selected?.posts, name)))
    .map(([name, m]) => ({ name, ...m, gone: isGone(m) }));

  const coordStatus = activeWorkers.some((w) => normalizeStatus(w) === "working") ? "working" : "waiting";
  const coordinatorNode = {
    name: "coordinator",
    displayName: "@coordinator",
    role: "coordinator",
    isCoordinator: true,
    provider: coordProvider,
    providerMeta: providerMeta(coordProvider),
    model: plan.coordinator?.model || null,
    status: coordStatus,
    statusColor: STATUS_COLORS[coordStatus],
    terminal: coordTerminal,
    conversationId: plan.coordinator?.conversationId || null,
    chatId: null,
    workspace: "inherit",
    bay: STUDIO_BAYS.coordinator,
    bubble: coordStatus === "working" ? "coordinating" : "ready",
    rateLimit: null,
  };

  // Prefer verifier/reviewer roles for the Verifier Bench slot (index 3).
  const slots = STUDIO_BAYS.workers.map((s) => ({ ...s, member: null }));
  const placed = [];
  const overflow = [];

  const isVerifier = (w) => /verif|review|qa|test/i.test(`${w.role || ""} ${w.name || ""}`) || w.workspace === "reviewer";
  const verifiers = activeWorkers.filter(isVerifier);
  const builders = activeWorkers.filter((w) => !isVerifier(w));

  const placeIn = (worker, preferredIndices) => {
    for (const idx of preferredIndices) {
      if (slots[idx] && !slots[idx].member) {
        slots[idx].member = worker;
        return slots[idx];
      }
    }
    return null;
  };

  for (const w of verifiers) {
    const slot = placeIn(w, [3, 4, 0, 1, 2]);
    if (slot) placed.push({ worker: w, slot });
    else overflow.push(w);
  }
  for (const w of builders) {
    const slot = placeIn(w, [0, 1, 2, 4, 3]);
    if (slot) placed.push({ worker: w, slot });
    else overflow.push(w);
  }

  const workerNodes = activeWorkers.map((w) => {
    const hit = placed.find((p) => p.worker.name === w.name);
    const base = w.gone ? "done" : normalizeStatus(w);
    const st = base === "waiting" && postedDone(selected?.posts, w.name) ? "done" : base;
    const bubble = st === "rate_limited"
      ? "quota hit"
      : st === "working"
        ? (w.role || "building")
        : st === "done"
          ? "done"
          : st === "blocked"
            ? "blocked"
            : "idle";
    return {
      name: w.name,
      displayName: `@${w.name}`,
      role: w.role || "worker",
      isCoordinator: false,
      provider: w.provider || "claude",
      providerMeta: providerMeta(w.provider || "claude"),
      model: modelLabel(w.liveModel || w.model),
      proof: proofOf(selected?.posts, w.name),
      gone: w.gone,
      effort: w.liveEffort || w.effort || null,
      chatId: w.chatId || null,
      dialog: w.dialog || null,
      landing: w.landing || null,
      status: st,
      statusColor: STATUS_COLORS[st] ?? STATUS_COLORS.waiting,
      terminal: w.terminal || null,
      conversationId: w.conversationId || null,
      chatId: w.chatId || null,
      workspace: w.workspace || "worktree",
      cwd: w.cwd || null,
      branch: w.branch || null,
      rateLimit: w.rateLimit || null,
      limitMessage: w.rateLimit ? (w.rateLimit.message || w.rateLimit.text || "Out of quota") : null,
      switchCount: Array.isArray(w.switchHistory) ? w.switchHistory.length : 0,
      bay: hit ? hit.slot : null,
      bubble,
    };
  });

  const emptyBays = slots.filter((s) => !s.member);
  return {
    coordinator: coordinatorNode,
    workers: workerNodes,
    allNodes: [coordinatorNode, ...workerNodes],
    emptyBays,
    overflowCount: overflow.length,
  };
}

/** Derives Back-Wall Progress Board steps from plan.tasks or falls back to active workers & done posts. Kept for one list of nodes: a draw asks twice. */
export function deriveProgress(selected, workerNodes = []) {
  const kept = PROGRESS.get(workerNodes);
  if (kept?.selected === selected) return kept.progress;
  const progress = workOutProgress(selected, workerNodes);
  PROGRESS.set(workerNodes, { selected, progress });
  return progress;
}
const PROGRESS = new WeakMap();
const FACTS_BY = new WeakMap(); // steps -> what only the step list needs of each, beside its status (factsOf)
function workOutProgress(selected, workerNodes) {
  const rawTasks = selected?.plan?.tasks;
  // tasks may be an array or a map of id -> task | title.
  const tasks = Array.isArray(rawTasks)
    ? rawTasks
    : rawTasks && typeof rawTasks === "object"
      ? Object.entries(rawTasks).map(([id, t]) => (t && typeof t === "object" ? { id, _key: true, ...t } : { id, _key: true, title: String(t) }))
      : [];
  const posts = Array.isArray(selected?.posts) ? selected.posts : [];
  // A reviewer or verifier reports with kind "review" and never posts "done": once idle after a review, its step is finished.
  const reviewedAndIdle = (member, name) => Boolean(member) && /^(reviewer|verifier)$/i.test(String(member.role || "")) && member.status !== "working"
    && standing(selected, name, posts).some((p) => p?.from === name && p.kind === "review") && !notPassed(posts, name, member);
  const members = selected?.members && typeof selected.members === "object" ? selected.members : {};
  const finished = (name) => {
    const own = standing(selected, name, posts);
    return !notPassed(posts, name, members[name]) && (hasDonePost(own, name) || Boolean(proofOf(own, name)?.merged));
  };
  const cantGoOn = (name) => Boolean(members[name] && troubleOf(selected, name, members[name]));
  let steps;
  let extra, facts;
  let busy = workerNodes.some((w) => !w.isCoordinator && atWork(members[w.name]));
  const failedOf = (name) => Boolean(members[name]) && notPassed(posts, name, members[name]);
  const planSteps = Array.isArray(selected?.planSteps) ? selected.planSteps : [];
  if (planSteps.length) ({ steps, extra, busy, facts } = planStepProgress(selected, planSteps));
  else if (tasks.length) {
    steps = tasks.map((t, i) => {
      if (typeof t === "string") {
        return { id: `step-${i}`, title: t, owner: null, status: "pending" };
      }
      const owner = t.owner || t.member || t.worker || (t._key ? t.id : null);
      const ownerName = owner ? String(owner).replace(/^@/, "") : null;
      const member = ownerName ? workerNodes.find((w) => w.name === ownerName) : null;
      let status = t.status || "pending";
      let via = null; // "review": finished only by the idle-reviewer heuristic, not by a done/VERIFIED post
      if (!t.status && ownerName) {
        if (member && (member.status === "rate_limited" || member.status === "blocked")) status = "blocked";
        else if (member && member.status === "working" && !finished(ownerName)) status = "working";
        else if (finished(ownerName)) status = "done";
        else if (reviewedAndIdle(member, ownerName)) { status = "done"; via = "review"; }
      }
      if (status !== "done" && cantGoOn(ownerName)) status = "blocked";
      else if (status === "working" && isClosed(members[ownerName])) status = "pending"; // the plan says so, but its chat is closed
      return {
        id: t.id || `step-${i}`,
        title: t.title || t.name || t.goal || `Step ${i + 1}`,
        owner: ownerName,
        status,
        ...(via ? { via } : {}),
        ...(status !== "done" && failedOf(ownerName) ? { failed: true } : {}),
      };
    });
  } else {
    steps = workerNodes.map((w) => ({
      id: `worker-${w.name}`,
      title: `${w.displayName} (${w.role})`,
      owner: w.name,
      status: w.status === "rate_limited" || w.status === "blocked" || cantGoOn(w.name)
        ? "blocked"
        : w.status === "working"
          ? "working"
          : finished(w.name) || (w.status === "done" && !notPassed(posts, w.name, w))
            ? "done"
            : "pending",
      ...(failedOf(w.name) ? { failed: true } : {}),
    }));
  }

  FACTS_BY.set(steps, facts ?? factsOf(selected, steps, tasks));
  const totalCount = steps.length;
  const doneCount = steps.filter((s) => s.status === "done").length;
  const workingCount = steps.filter((s) => s.status === "working").length;
  const pct = totalCount === 0 ? 0 : Math.round(((doneCount + workingCount * 0.35) / totalCount) * 100);
  return { steps, doneCount, totalCount, workingCount, pct: Math.min(100, pct), busy, ...(extra ? { extra } : {}) };
}

/** The posts to find results in: also what a tester without a step said before the posts the panel gets. */
const resultPosts = (selected, posts) => [...(Array.isArray(selected?.earlierDone) ? selected.earlierDone : []), ...posts].sort((a, b) => (a?.seq ?? -1) - (b?.seq ?? -1));

/**
 * What only the step list needs of a step: { builds, pass (true, false, null: no result yet), unclear, passAt, tested,
 * done (its agents that are finished), handedIn, stop }. Here for a quest without a plan file, or for its agents when it has
 * no steps either. The plan does not say who tests what: a result has to name the step, unless only one of them builds.
 */
function factsOf(selected, steps, tasks) {
  const members = selected?.members && typeof selected.members === "object" ? selected.members : {};
  const said = resultPosts(selected, [...(Array.isArray(selected?.earlierPosts) ? selected.earlierPosts : []), ...(Array.isArray(selected?.posts) ? selected.posts : [])]);
  const builds = steps.map((s, i) => stepTeam(selected ?? {}, String(i + 1), s.owner ? [s.owner] : []).builds);
  const testers = builds.filter(Boolean).length === 1 ? Object.keys(members).filter((n) => isChecker(members[n])) : [];
  return steps.map((s, i) => {
    const result = stepResult(said, members, tasks.length ? i + 1 : null, builds[i] ? [s.owner] : [], builds[i] ? testers : [s.owner]);
    return { ...result, builds: builds[i], tested: tasks[i]?.status === "done" || !builds[i] || result.pass === true, done: [], handedIn: false, stop: null };
  });
}

/**
 * The plan file's steps (`selected.planSteps`, each with the workers doing it), their status from those workers' raw
 * member records: blocked while one is blocked, working while one works, done once one posted done or merged proof.
 * The newest test result for the step overrules that (stepResult): not a pass, and it is not done; a pass, and it is.
 * A reader finishes only a step of its own (stepTeam), and with side quests the engine's record decides (recordedDone).
 * Under the new rules (plan.rules) a building step with a tester is not done before there is one. Whoever is at work and
 * has handed in nothing since their last brief, or a builder since the check failed, is at work on it, whatever they
 * posted before.
 * One that crashed or is stuck blocks its step too, unless a colleague works on it, or finished it while this one waited
 * (`via: "review"` when only a reviewer's review posts finish it). Workers with no step are `extra` (fix work), not steps.
 * A step the coordinator stopped with a reason (swarm_decide) is `stopped`, never done, until it is taken up again after
 * that: a result for it, or one of its agents briefed or at work. An agent with several steps says which by naming it
 * ("step 3"). A stop of the whole quest leaves what was done as done.
 */
function planStepProgress(selected, planSteps) {
  const members = selected?.members && typeof selected.members === "object" ? selected.members : {};
  const posts = [...(Array.isArray(selected?.earlierPosts) ? selected.earlierPosts : []), ...(Array.isArray(selected?.posts) ? selected.posts : [])];
  const said = resultPosts(selected, posts);
  // At work, and nothing handed in since the last brief or the failed check: what was handed in before is not this work.
  const again = (name, m, live, noAt) => {
    const from = Math.max(...[m.briefSeq, noAt].filter(Number.isFinite));
    if (live !== "working" || !Number.isFinite(from)) return false;
    const since = postsOf(posts, name).filter((p) => p.seq > from);
    return !hasDonePost(since, name) && !proofOf(since, name)?.merged && !(isTester(m) && since.some((p) => p.kind === "review" || resultOf(p)));
  };
  const stateOf = (name, noAt) => {
    const m = members[name];
    if (!m) return null;
    const live = isGone(m) ? "gone" : normalizeStatus(m);
    const open = notPassed(posts, name, m), why = troubleOf(selected, name, m), trouble = Boolean(why);
    const own = standing(selected, name, posts);
    const redo = again(name, m, live, noAt);
    const done = !redo && !open && (hasDonePost(own, name) || Boolean(proofOf(own, name)?.merged));
    const reviewed = !done && !open && /^(reviewer|verifier)$/i.test(String(m.role || "")) && live !== "working" && own.some((p) => p?.from === name && p.kind === "review");
    return {
      blocked: live === "blocked" || live === "rate_limited",
      working: live === "working" && !done,
      done: done || reviewed,
      viaReview: reviewed,
      trouble: trouble && !reviewed,
      atWork: atWork(m),
      // Its terminal ended with work in hand, however that happened: nobody is at that part, and it is not done.
      died: why === "crashed" && /^(working|starting|blocked|error)$/.test(m.live.status || m.status),
    };
  };
  const stops = posts.filter((p) => p?.kind === "decision" && p.decision?.kind === "stopped");
  const stepsOf = (name) => planSteps.filter((s) => s.workers?.includes(name)).length;
  const takenUp = (seq, id, names, builders) => {
    const here = (text) => new RegExp(`\\bsteps? +${id}\\b`, "i").test(String(text ?? ""));
    const tested = (p) => {
      const result = p.seq > seq && !builders.includes(p.from) && isTester(members[p.from]) && resultOf(p);
      return result && (result.step == null ? names.includes(p.from) : String(result.step) === String(id));
    };
    return said.some(tested) || names.some((w) => {
      const m = members[w], working = !isGone(m) && normalizeStatus(m) === "working";
      if (stepsOf(w) === 1) return m.briefSeq > seq || working;
      // A brief older than the posts window is not sent along: at work under one that cannot be read, the step is held.
      if (working && m.briefSeq > seq && !posts.some((p) => p.seq === m.briefSeq)) return true;
      return posts.some((p) => p.seq > seq && [p.to].flat().includes(w) && here(p.text) && (p.kind === "brief" || working));
    });
  };
  let busy = false;
  const facts = [];
  const steps = planSteps.map((s, i) => {
    const workers = Array.isArray(s.workers) ? s.workers : [];
    const names = workers.filter((w) => members[w]);
    const testers = names.filter((w) => isChecker(members[w])), builders = names.filter((w) => !isChecker(members[w]));
    const result = stepResult(said, members, s.id ?? i + 1, builders, testers), { pass, noAt } = result;
    const states = names.map((w) => stateOf(w, builders.includes(w) ? noAt : undefined));
    busy ||= states.some((x) => x.atWork);
    const { builds, finishes } = stepTeam(selected, String(s.id ?? i + 1), workers);
    const recorded = recordedDone(selected, String(s.id ?? i + 1), builds);
    const unchecked = Boolean(selected?.plan?.rules) && pass === null && builders.length > 0 && testers.length > 0;
    const was = states.some((x) => x.blocked) ? "blocked"
      : states.some((x) => x.working && !x.trouble) ? "working"
        : states.some((x) => x.working || x.died) ? "blocked" // it died at work
          : (recorded === null ? pass === true || (pass === null && !unchecked && states.some((x, j) => x.done && finishes(names[j]))) : recorded && pass !== false) ? "done"
            : states.some((x) => x.trouble) ? "blocked"
              : "pending";
    const holding = (which) => {
      const stop = stops.findLast((p) => String(p.decision.step) === which);
      return stop && !takenUp(stop.seq, s.id ?? i + 1, names, builders) ? [stop] : [];
    };
    const stop = [...holding(String(s.id ?? i + 1)), ...(was !== "done" ? holding("whole") : [])].sort((a, b) => a.seq - b.seq).at(-1);
    const status = stop ? "stopped" : was;
    const done = names.filter((w, j) => states[j].done), own = builders.filter((w) => !isReader(members[w]));
    facts.push({ ...result, builds, tested: !builds || pass === true, done, handedIn: own.length > 0 && own.every((w) => done.includes(w)), stop: stop ? { why: stop.decision.why ?? "" } : null });
    const via = status === "done" && recorded === null && states.filter((x) => x.done).every((x) => x.viaReview) ? "review" : null;
    const owner = names.find((w, j) => states[j].working && !states[j].trouble) || (status === "blocked" && names.find((w, j) => states[j].trouble)) || workers[workers.length - 1] || null;
    // Held by its check alone: it failed, or the work is handed in and none came. In an older quest that holds nobody.
    const held = status !== "done" && status !== "stopped";
    const failed = held && pass === false, handedIn = held && builders.some(finishes) && builders.every((w) => states[names.indexOf(w)].done);
    return { id: `step-${s.id ?? i + 1}`, title: s.title || `Step ${s.id ?? i + 1}`, owner, status, ...(via ? { via } : {}), ...(failed ? { failed } : {}), ...(handedIn ? { handedIn } : {}) };
  });
  const inStep = new Set(planSteps.flatMap((s) => (Array.isArray(s.workers) ? s.workers : [])));
  const others = Object.keys(members).filter((n) => !inStep.has(n));
  if (!others.length) return { steps, busy, facts };
  const states = others.map((n) => stateOf(n)).filter(Boolean);
  facts.others = others.filter((n) => members[n]).map((name, j) => ({ name, running: states[j].working || states[j].blocked }));
  const running = states.filter((x) => x.working || x.blocked).length;
  return { steps, facts, busy: busy || states.some((x) => x.atWork), extra: { label: beforeApprovalStage(selected?.plan) ? "Research" : "Fix work", total: others.length, running } };
}

/** What an agent does now, for the step list. */
function doingNow(selected, name, m) {
  if (isGone(m)) return "left";
  const now = normalizeStatus(m);
  if (!isClosed(m) && (m.dialog || (now === "blocked" && (m.live?.status || m.status) !== "error"))) return "asks";
  if (now === "rate_limited") return "quota";
  if (!isClosed(m) && (m.live?.status || m.status) === "error") return "error"; // its run ended; it has no question on its screen
  return troubleOf(selected, name, m) ?? (isClosed(m) ? "left" : now === "working" ? "works" : "rests");
}

/**
 * Whether a passed step stays done although the progress says blocked: one of its agents ran out of quota or crashed, after
 * the pass and without a new brief. A pass without a number is older than every post the panel gets.
 */
function staysDone(selected, step, { pass, passAt }, names, people) {
  if (step.status !== "blocked" || pass !== true || names.some((n) => ["works", "asks"].includes(people[n]?.state))) return false;
  const at = passAt ?? selected.posts?.[0]?.seq ?? Infinity;
  return names.every((n) => ["rests", "left"].includes(people[n]?.state) || !(selected.members[n].briefSeq > at));
}

/**
 * When step `id` passed, as a time, or null when that is not certain: also a tester whose result does not count for the tick
 * (one with a folder of its own, or in no step) can have found a fault since.
 */
function surePass({ members }, id, { pass, passAt }, names, posts) {
  if (pass !== true || !Number.isFinite(passAt)) return null;
  // An old post of somebody outside the steps comes without a number; a fault it found shows in when the builder began again.
  const later = posts.some((p) => {
    const said = p?.seq > passAt && isTester(members[p.from]) && resultOf(p);
    return said && said.result !== "VERIFIED" && (said.step === null ? names.includes(p.from) : said.step === "whole" || String(said.step) === id);
  });
  return later ? null : posts.find((p) => p?.seq === passAt)?.ts ?? null;
}

/** The step list (step-list.js), the same for the panel and the pill. It is kept with the progress it was made from. */
function stepList(selected, workerNodes) {
  const progress = deriveProgress(selected, workerNodes);
  if (LISTS.has(progress)) return LISTS.get(progress);
  const plan = selected.plan ?? {}, members = selected.members && typeof selected.members === "object" ? selected.members : {};
  const posts = [...(Array.isArray(selected.earlierPosts) ? selected.earlierPosts : []), ...(Array.isArray(selected.posts) ? selected.posts : [])];
  const people = {};
  for (const [name, m] of Object.entries(members)) {
    if (!m) continue;
    const state = doingNow(selected, name, m);
    people[name] = state === "asks" ? { state, asks: m.dialog?.title ?? "", terminal: m.terminal ?? null, chatId: m.chatId ?? null, provider: m.provider ?? "claude" } : { state };
  }
  const stops = {};
  for (const p of posts) if (p?.decision?.kind === "stopped") stops[p.decision.step] = { ts: p.ts, why: p.decision.why ?? "" };
  const planned = Array.isArray(selected.planSteps) ? selected.planSteps : [], facts = FACTS_BY.get(progress.steps);
  const fromTasks = !planned.length && progress.steps.length > 0 && !/^worker-/.test(progress.steps[0].id);
  const does = (m) => (isChecker(m) ? "checker" : isReader(m) ? "reader" : "builder");
  const steps = plan.sideQuests && !planned.length ? [] : progress.steps.map((s, i) => {
    const id = String(planned[i]?.id ?? i + 1), names = (planned[i]?.workers ?? [s.owner]).filter((n) => members[n]), fact = facts[i];
    const status = staysDone(selected, s, fact, names, people) ? "done" : s.status;
    return {
      id, no: planned.length || fromTasks ? id : "", name: planned.length || fromTasks ? s.title : `@${s.owner}`, status, failed: Boolean(s.failed) || fact.pass === false, unclear: fact.unclear, handedIn: Boolean(s.handedIn) || fact.handedIn,
      tested: fact.tested, passedAt: surePass(selected, id, fact, names, posts), builds: fact.builds, stop: fact.stop, owner: selected.owners?.[id] || (planned.length ? null : s.owner), workers: names.map((name) => ({ name, does: does(members[name]), done: fact.done.includes(name), tests: CHECKS.test(String(members[name].role || "").trim()), challenger: /^challenger\b/i.test(members[name].role ?? ""), leads: planned.length > 0 && members[name].role === "coordinator" })),
    };
  });
  const sound = Boolean(plan.sideQuests) && soundRecord(selected.record);
  // Who has a part of a side quest's step is no fix work, and whose run ended with an error is not running.
  const inPart = new Set(sound ? selected.record.tasks.flatMap((t) => Object.values(t.lanes).map((l) => l.agent)) : []), others = (facts.others ?? []).filter((x) => !inPart.has(x.name));
  const list = stepRows({
    is: !plan.sideQuests || sound ? "ok" : selected.recordRead ? "bad" : "unread",
    record: plan.sideQuests ? selected.record : null, steps, titles: selected.titles, people, stops,
    paused: selected.hallView?.paused ?? null,
    pausedQuests: Object.fromEntries((selected.hallView?.sideQuests ?? []).filter((q) => q?.paused).map((q) => [q.id, q.paused])),
    // Not from earlierPosts: that has a worker's question without the answer somebody else gave it.
    asks: openAsks([...(Array.isArray(selected.openQuestions) ? selected.openQuestions : []), ...(Array.isArray(selected.posts) ? selected.posts : [])])
      .map((q) => ({ seq: q.seq, what: q.decision.what ?? "", holds: Boolean(q.decision.reopens || q.decision.adds || q.decision.finish_line), quest: q.decision.reopens?.quest ?? null })),
    extra: others.length ? { label: progress.extra.label, total: others.length, running: others.filter((x) => x.running && people[x.name].state !== "error").length } : null, numbered: planned.length > 0 || fromTasks || Boolean(plan.sideQuests), live: !selected.readOnly && !questEnded(members),
  });
  LISTS.set(progress, list);
  return list;
}
const LISTS = new WeakMap();

const beforeApprovalStage = (plan) => ["summons", "archive", "council"].includes(plan?.stage);

/**
 * Whether nothing in the plan holds the quest open. Never with somebody at work. With the report in (the Keep) no step
 * holds: the engine let it out, and refuses to throw away unmerged work. Before that every step is done or stopped, and in
 * an older quest (no plan.rules) a failed or missing check does not hold either. A step that does not hold still shows as
 * it is.
 */
function planOver(selected, { steps, busy }) {
  if (!steps.length || busy) return false;
  if (gateOf(selected.plan).stage === "keep") return true;
  return steps.every((s) => (s.status === "done" && s.via !== "review") || s.status === "stopped" || (!selected.plan?.rules && (s.failed || s.handedIn)));
}

// Only with the report in (the Keep). A quest from before the stages has no such moment: there every step decides, but a
// question has an answer to accept, not work: the recipe says so, or only readers took part and there is no plan.
function offersEnd(selected, progress) {
  if (!planOver(selected, progress)) return false;
  if (typeof selected.plan?.stage === "string") return selected.plan.stage === "keep";
  const took = Object.values(selected.members ?? {});
  const question = selected.plan?.recipe === "question"
    || (!selected.plan?.recipe && !selected.planSteps?.length && took.length > 0 && took.every((m) => m.workspace === "reviewer"));
  return !question;
}

/**
 * The "Everyone is done" card's rows, or null while the quest cannot be ended (offersEnd: the pill's Complete quest asks
 * the same). Each row: the member, its landing state ("no worktree", "uncommitted changes", "N unmerged commits",
 * "merged") and `ok` when nothing is left to merge.
 */
export function wrapUpLines(selected, workerNodes = []) {
  if (!selected || selected.readOnly) return null;
  const crew = workerNodes.filter((n) => !n.isCoordinator);
  if (!crew.length || gateOf(selected.plan).awaiting || !offersEnd(selected, deriveProgress(selected, workerNodes))) return null;
  return crew.map((n) => {
    const l = n.landing;
    const ok = !l || (!l.dirty && (l.ahead === 0 || l.merged));
    const state = !l ? "no worktree" : l.dirty ? "uncommitted changes" : !ok ? `${l.ahead} unmerged commit${l.ahead === 1 ? "" : "s"}` : "merged";
    return { name: n.name, displayName: n.displayName, providerMeta: n.providerMeta, state, ok };
  });
}

/** What a Hide of the wrap-up card saw: the member names and those with work left to merge. */
export function wrapUpSeen(lines) {
  return { names: lines.map((l) => l.name).sort(), unmerged: lines.filter((l) => !l.ok).map((l) => l.name).sort() };
}

/** True while a Hide still holds: no member joined since, and no landing turned dirty or unmerged since. */
export function wrapUpHidden(seen, lines) {
  if (!seen || !Array.isArray(seen.names)) return false;
  const names = new Set(seen.names);
  const unmerged = new Set(Array.isArray(seen.unmerged) ? seen.unmerged : []);
  return lines.every((l) => names.has(l.name) && (l.ok || unmerged.has(l.name)));
}

/**
 * A button that approves, completes or allows works only when it has been on the screen for a second with the same meaning:
 * a press meant for what was there before must not land on it. `face` says what a press would do now, as text (null: there
 * is no such button), `last` is what restOn kept when it was last drawn.
 */
export const REST_MS = 1000;
export const rests = (last, face, now) => face === null || last?.face !== face || now - last.at < REST_MS;
/** What to keep once `face` is on the screen. */
export const restOn = (last, face, now) => (face === null ? null : last?.face === face ? last : { face, at: now });

/** The approval gate of a plan: { stage, council, awaiting }. No stage means a quest from before the gate (it runs as a forge). */
export function gateOf(plan) {
  const stage = typeof plan?.stage === "string" ? plan.stage : "forge";
  const council = typeof plan?.council?.state === "string" ? plan.council.state : null;
  return { stage, council, awaiting: stage === "council" && council === "awaiting_approval" };
}

/** Which document on the Plan tab waits for the person's yes: "plan", "design", "report", or null. */
export function waitsFor(selected) {
  if (!selected || selected.readOnly || questEnded(selected.members)) return null;
  const { stage, awaiting } = gateOf(selected.plan);
  return awaiting ? "plan" : selected.planNow?.designReady ? "design" : stage === "keep" ? "report" : null;
}

/** What the person wrote about the plan that waits. A yes to a question ("#3 yes") is no word about it, nor is "Explain this". */
const aboutPlan = (p, since) => (p.as_person || p.from === "user") && p.ts > since && !/^(?:@\S+\s+)*#\d+\s+(?:yes|no)\b/i.test(String(p.text ?? "").trim()) && !onlyExplain(String(p.text ?? "").trim());

/** What the line about it needs: { kind, version, wrote, design, report, clean (what is left to merge: null while it can't be completed), ended (how the steps ended) }, or null. */
function waitOf(selected, workers, progress, list) {
  const kind = waitsFor(selected), posts = Array.isArray(selected.posts) ? selected.posts : [];
  if (!kind) return null;
  const n = selected.planNow?.version?.n ?? null;
  if (kind === "plan") return { kind, version: n, wrote: posts.some((p) => p && aboutPlan(p, selected.plan.council?.proposedAt ?? Infinity)) };
  if (kind === "design") return { kind, design: selected.planNow.designReady };
  const rows = list.groups.flatMap((g) => g.rows), stopped = rows.filter((r) => r.mark === "stop").length, failed = progress.steps.filter((s) => s.failed && s.status !== "stopped").length;
  const ended = [stopped && `${stopped} of ${rows.length} steps stopped`, failed && `${failed} check${failed === 1 ? "" : "s"} failed`].filter(Boolean).join(", and ");
  return { kind, report: posts.findLast((p) => p?.kind === "report")?.text ?? null, clean: wrapUpLines(selected, workers)?.every((l) => l.ok) ?? null, ended };
}

/**
 * The line about what waits for the person: { state, title, sub, bad, buttons }, the last button the one it is about. The
 * draw and the press both ask it, so a press means what was on the screen. `at`: is its document `open` on the Plan tab, is
 * that part `hidden`, what was not sent when they pressed (`unsent`: "box", or "held" for words that could not be sent), `busy`, `error` (what the last try said), and for a plan whether it is
 * `loading`, `unread` or `changed`, and can they `mark` words in it; `sent`: the yes to this design is on its way; `sure`: they pressed Complete quest once.
 */
export function waitWords(w, at) {
  const { kind } = w, line = (state, title, sub, ...buttons) => ({ state, title, sub, bad: false, buttons: buttons.filter(Boolean) }), bad = (...a) => ({ ...line(...a), bad: true });
  const ready = { plan: "Plan ready for your approval", design: "Design ready for your approval", report: "Ready for your review" }[kind];
  const how = at.mark ? "To change something, mark it in the plan or write below." : w.ended ? `${w.ended}. The report says why.`
    : w.clean === false ? "Some work is not merged yet." : "To change something, write below.";
  if (!at.open) return line("look", ready, how, { id: "wait-look", label: at.hidden ? `Show ${kind}` : { plan: "Read plan", design: "Look at design", report: "Read report" }[kind] });
  const [id, label, doing] = { plan: ["approve-run", "Approve and run", "Approving…"], design: ["approve-design", "Approve design", "Approving…"], report: ["complete-quest", "Complete quest", "Completing…"] }[kind];
  const go = (more = {}) => ({ id, label, go: true, ...more });
  if (at.busy) return kind === "report" ? line("busy", "Completing the quest", "Saving the plan and the report in your notes.", go({ off: true })) : line("busy", ready, how, go({ label: doing, off: true }));
  if (kind === "plan" && at.loading) return line("loading", ready, how, go({ label: "Loading the plan…", off: true }));
  if (kind === "plan" && at.unread) return bad("unread", "The plan can't be opened", "You can approve it when it shows here.", { id: "plan-again", label: "Try again", plain: true });
  if (kind === "design" && at.sent) return line("sent", "You approved the design", "The coordinator has your yes.");
  if (kind === "report" && w.clean === null) return line("working", ready, "An agent is still at work. You can complete the quest when it is done.", go({ off: true }));
  if (at.unsent) {
    const [verb, end] = { plan: ["Approve", "the plan is built"], design: ["Approve", "the design is approved"], report: ["Complete", "the quest ends"] }[kind];
    return line("unsent", "Your message is not sent yet", `Send it first, or ${end} without it.`, { id: "wait-anyway", label: `${verb} without it`, plain: true, go: true }, at.unsent === "held" ? { id: "wait-back", label: "Put back" } : { id: "wait-send", label: "Send it" });
  }
  if (at.sure) return line("sure", "Close all agents?", "The plan and the report are saved in your notes first.", { ...go(), id: "complete-yes" }, { id: "complete-not-yet", label: "Not yet", plain: true });
  if (at.error) return bad("error", { plan: "The plan was not approved", design: "The design was not approved", report: "The quest was not completed" }[kind], at.error, at.unsaved && { id: "close-without-saving", label: "Complete without saving", plain: true }, go());
  if (kind === "plan" && at.changed) return line("changed", w.version ? `Version ${w.version} is here` : "The plan was updated", "The plan changed while you were reading it.", go());
  if (kind === "plan" && w.wrote) return line("wrote", "You wrote about the plan", `If it changes, ${w.version ? `version ${w.version + 1}` : "the new one"} comes here. Until then you can still approve this one.`, go({ plain: true, label: w.version ? `Approve version ${w.version}` : "Approve this one" }));
  return line("ready", ready, how, go());
}

/** Who only reads before the building, in words: how many are finished with it. */
function readersIn(selected, workerNodes) {
  const posts = [...(selected.earlierPosts ?? []), ...(selected.posts ?? [])], members = selected.members ?? {}, all = workerNodes.filter((w) => !w.isCoordinator && members[w.name] && !isGone(members[w.name]));
  const done = all.filter((w) => !atWork(members[w.name]) && posts.some((p) => p?.from === w.name && (p.kind === "done" || p.kind === "review"))).length, n = all.length;
  return { n, text: !n ? null : !done ? `${n} ${n === 1 ? "agent reads" : "agents read"} the code` : `${done} of ${n} ${n === 1 ? "agent" : "agents"} ${done === 1 ? "is" : "are"} done` };
}

/**
 * The step list as the pill shows it before the building and with the report in: the bar names the stage or what waits for
 * the person, and before the building the rows are the stages, for no step has begun. An agent that asks comes first, and a
 * pause gives way to what waits. `mine`: the chat is the coordinator's, so it gets the button that opens the Quest panel.
 */
function stageList(selected, workerNodes, list, mine) {
  const plan = selected.plan ?? {}, title = plan.title || selected.swarmId, { stage, awaiting } = gateOf(plan), before = beforeApprovalStage(plan), waits = awaiting ? "plan" : waitsFor(selected);
  const readers = readersIn(selected, workerNodes), version = selected.planNow?.version, asked = version?.asked ?? [], read = asked.filter((n) => version.read?.includes(n)).length;
  const reading = asked.length ? `${read} of ${asked.length} have read the plan` : null, early = stage !== "council";
  const rows = list.groups.flatMap((g) => g.rows), failed = rows.filter((r) => /^A check found faults/.test(r.who)).length, stopped = rows.filter((r) => r.mark === "stop").length;
  const ended = list.total ? [`${list.done} of ${list.total} steps done`, failed && `${failed} check${failed === 1 ? "" : "s"} failed`, stopped && `${stopped} stopped`].filter(Boolean).join(", ") : title;
  const own = waits ? { kind: "ask", word: { plan: "Plan ready", design: "Design ready", report: "Ready for review" }[waits], text: { plan: title, design: selected.planNow?.designReady?.title, report: ended }[waits], ...(mine ? { action: { kind: "read", what: waits } } : {}) }
    : { kind: "work", word: early ? "Research" : "Council", text: (early ? readers.text : reading) ?? title };
  const asks = list.bar.kind === "ask", paused = list.bar.kind === "pause";
  const bar = asks ? { ...list.bar, more: list.bar.more + (waits ? 1 : 0) } : paused && !waits ? list.bar : own;
  const aside = paused && waits ? { pause: { text: list.bar.text, action: list.bar.action } } : {};
  if (!before) return { ...list, bar, ...aside };
  const row = (name, mark, who = "", why = "") => ({ no: "", name, mark, who, why, at: null, lanes: null }), done = readers.n ? `${readers.n} ${readers.n === 1 ? "agent" : "agents"} read the code` : "";
  const ready = { plan: "The plan waits for your approval", design: "A design waits for your approval" }[waits];
  const stages = [early ? row("Research", "now", readers.text ?? "") : row("Research", "done", "", done),
    ...(plan.recipe === "question" ? [] : [early ? row(plan.smallJob ? "Plan" : "Council", "todo") : row(plan.smallJob ? "Plan" : "Council", waits ? "ask" : "now", ready ?? reading ?? ""), row("Build", "todo", "", "You approve the plan first")]),
    row("Your review", "todo", "", "You look at the result")];
  return { is: "ok", done: null, total: null, head: bar.word, waiting: list.waiting, calm: list.is === "ok" ? list.calm : "", bar, groups: [{ id: "", name: "", single: false, open: true, right: "", rows: stages }], ...(list.pause ? { pause: list.pause } : aside) };
}

/**
 * What the quest pill needs for one chat: null when this chat has no (writable) quest or no plan steps.
 * `planDone`: every step finished by a done post, VERIFIED, a merged proof or an explicit status (no via:"review").
 * `complete` (the destructive button) also needs this chat to be the quest's coordinator (`chatTerminals`).
 */
export function questSummary(selected, workerNodes = [], chatTerminals = []) {
  if (!selected?.swarmId || selected.readOnly) return null;
  const progress = deriveProgress(selected, workerNodes);
  const { steps, doneCount, totalCount, extra } = progress;
  const coordTerm = selected.coordinatorTerminal || selected.plan?.coordinator?.terminal || null;
  const mine = Boolean(coordTerm) && chatTerminals.includes(coordTerm), list = stepList(selected, workerNodes);
  // A plan waiting for the person shows in the pill even before it has steps.
  if (gateOf(selected.plan).awaiting) {
    return {
      swarmId: selected.swarmId,
      title: selected.plan?.title || selected.swarmId,
      steps: steps.map((s) => ({ id: s.id, title: s.title, owner: s.owner, status: s.status })),
      doneCount, totalCount, planDone: false, reviewPending: false, complete: false,
      awaitingApproval: true,
      planSha: selected.plan.council.planSha ?? null, // for a pill from before, which still approves: this pill only opens the plan
      canApprove: mine,
      list: stageList(selected, workerNodes, list, mine), bar: true,
    };
  }
  const early = beforeApprovalStage(selected.plan) && !questEnded(selected.members), waits = waitsFor(selected);
  if (!totalCount && !list.groups.length && !early) return null;
  const allShownDone = steps.every((s) => s.status === "done" || s.status === "stopped");
  const viaReview = steps.some((s) => s.via === "review");
  // At the Keep the coordinator has handed in the report, so a step a reviewer finished counts as done.
  const atKeep = gateOf(selected.plan).stage === "keep";
  const planDone = planOver(selected, progress);
  return {
    swarmId: selected.swarmId,
    title: selected.plan?.title || selected.swarmId,
    steps: steps.map((s) => ({ id: s.id, title: s.title, owner: s.owner, status: s.status, ...(s.failed ? { failed: true } : {}) })),
    doneCount,
    totalCount,
    planDone,
    reviewPending: allShownDone && viaReview && !atKeep,
    complete: offersEnd(selected, progress) && mine,
    ...(extra ? { extra } : {}),
    ...(gateOf(selected.plan).stage === "keep" ? { keep: true } : {}),
    ...(selected.planSteps?.length ? { fromPlan: true } : {}),
    list: early || waits === "report" ? stageList(selected, workerNodes, list, mine) : list,
    // Whether the pill draws its bar from the list. Only an older quest at its end, and one whose agents are all gone, says what it always said.
    ...(early || waits === "report" || (!atKeep && !beforeApprovalStage(selected.plan) && !questEnded(selected.members) && !(planDone && typeof selected.plan?.stage !== "string")) ? { bar: true } : {}),
  };
}

/**
 * Returns the next quest map with `key` set to `summary` (or removed), or null when nothing would change
 * (so setShared runs only on change). With `liveIds`, keys whose swarm is not in it are dropped.
 */
export function nextQuestMap(map, key, summary, liveIds = null) {
  const cur = map && typeof map === "object" ? map : {};
  const next = {};
  for (const [k, v] of Object.entries(cur)) if (k !== key && (!liveIds || liveIds.has(v?.swarmId))) next[k] = v;
  if (summary) next[key] = summary;
  // keep the original key order when only the value changed
  const ordered = {};
  for (const k of Object.keys(cur)) if (k in next) ordered[k] = next[k];
  for (const k of Object.keys(next)) if (!(k in ordered)) ordered[k] = next[k];
  return JSON.stringify(ordered) === JSON.stringify(cur) ? null : ordered;
}

/** Builds orthogonal Manhattan routing wires (horizontal/vertical div segments) between placed Studio bays. */
export function deriveRoutingWires(selected, allNodes, mode = "live") {
  const posts = Array.isArray(selected?.posts) ? selected.posts : [];
  const byName = new Map(allNodes.map((n) => [n.name, n]));
  const coord = byName.get("coordinator");
  const hops = [];

  if (mode === "brief") {
    for (const n of allNodes) {
      if (n.isCoordinator || !n.bay || !coord?.bay) continue;
      hops.push({ seq: null, from: "coordinator", to: n.name, color: "#f59e0b", label: "brief" });
    }
  } else {
    const relevant = [...posts].reverse().filter((p) => p && p.kind !== "killed" && p.kind !== "stall");
    for (const p of relevant) {
      const targets = Array.isArray(p.to) ? p.to : [];
      for (const target of targets) {
        if (target === p.from) continue;
        if (mode === "talk" && p.from === "coordinator" && targets.length > 1) continue;
        const a = byName.get(p.from);
        const b = byName.get(target);
        if (!a?.bay || !b?.bay) continue;
        const color = p.from === "coordinator" ? "#f59e0b" : a.providerMeta?.color || "#60a5fa";
        hops.push({ seq: p.seq, from: p.from, to: target, color, label: `#${p.seq}` });
        if (hops.length >= (mode === "talk" ? 3 : 2)) break;
      }
      if (hops.length >= (mode === "talk" ? 3 : 2)) break;
    }
  }

  const wires = [];
  hops.forEach((hop, idx) => {
    const a = byName.get(hop.from);
    const b = byName.get(hop.to);
    if (!a?.bay || !b?.bay) return;
    const x1 = a.bay.x + 14;
    const y1 = a.bay.y + 38;
    const x2 = b.bay.x + 14;
    const y2 = b.bay.y + 38;
    const midY = Math.round(162 + idx * 7);
    const segments = [
      // vertical from source to bus lane
      { left: x1, top: Math.min(y1, midY), width: 2, height: Math.max(2, Math.abs(midY - y1)) },
      // horizontal along bus lane
      { left: Math.min(x1, x2), top: midY, width: Math.max(2, Math.abs(x2 - x1) + 2), height: 2 },
      // vertical from bus lane to target
      { left: x2, top: Math.min(y2, midY), width: 2, height: Math.max(2, Math.abs(midY - y2)) },
    ];
    wires.push({
      id: `wire-${idx}-${hop.from}-${hop.to}`,
      ...hop,
      segments,
      badge: { left: Math.round((x1 + x2) / 2) - 14, top: midY - 9, text: hop.label },
    });
  });
  return wires;
}

export function classifyPost(post) {
  const kind = post?.kind || "message";
  const text = String(post?.text || "");
  if (kind === "switched") return { tag: "switched", color: "#60a5fa" };
  if (kind === "rate_limit") return { tag: "quota", color: "#f87171" };
  if (kind === "stall") return { tag: "stall", color: "#fbbf24" };
  if (kind === "brief") return { tag: "brief", color: "#a78bfa" };
  if (kind === "killed") return { tag: "killed", color: "#71717a" };
  if (/\b(done|passed|verified|complete)\b/i.test(text)) return { tag: "done", color: "#34d399" };
  if (/\b(blocked|error|failed)\b/i.test(text)) return { tag: "blocked", color: "#fbbf24" };
  return { tag: "post", color: "#94a3b8" };
}

/**
 * The questions still waiting for the person: what decisionsOf (lib/decisions.mjs) calls open. Not answered, no newer question
 * stands for it (another `adds`, or another one about the same side quest or design), and no design from before the plan was approved.
 */
function openAsks(list) {
  const same = (a, b) => (a.adds && b.adds) || (a.reopens && a.reopens.quest === b.reopens?.quest) || (a.design && a.design.board === b.design?.board && a.design.canvas === b.design.canvas);
  const asks = [...new Map(list.filter((p) => p?.decision?.kind === "ask").map((p) => [p.seq, p])).values()], answered = new Set(list.filter((p) => p?.decision?.kind === "answered").map((p) => p.decision.answers));
  const approved = Math.max(0, ...list.filter((p) => p?.kind === "approved").map((p) => p.seq));
  return asks.filter((q) => !answered.has(q.seq) && !(q.decision.design && approved > q.seq) && !asks.some((n) => n.seq > q.seq && same(n.decision, q.decision)));
}

/** `open`: questions still waiting that are older than `posts`, as the snapshot sends them beside it. */
export function filterBoardPosts(posts = [], filter = "all", now = Date.now(), open = []) {
  const list = [...(Array.isArray(open) ? open : []), ...(Array.isArray(posts) ? posts : [])];
  const filtered = filter === "all"
    ? list
    : list.filter((p) => p.from === filter || (Array.isArray(p.to) && p.to.includes(filter)));
  // Oldest first (like the Atelier board), the worker's one-off brief left out.
  const rows = filtered.filter((p) => (p.kind || "message") !== "brief");
  // A question still waiting for the person stays, however much was written after it.
  const open_ = new Set(openAsks(list).map((q) => q.seq)), waits = (p) => p.decision?.kind === "ask" && open_.has(p.seq);
  return [...rows.slice(0, -60).filter(waits), ...rows.slice(-60)].map((p) => {
    const cls = read(p, "class", classifyPost);
    // The person says yes to a question, so it is never cut, and it keeps its lines.
    const ask = p.decision?.kind === "ask";
    const body = read(p, "body", () => String(p.text || "").replace(ask ? /[^\S\n]+/g : /\s+/g, " ").trim());
    return {
      seq: p.seq,
      from: p.from || "coordinator",
      to: Array.isArray(p.to) ? p.to : [],
      text: body,
      summary: body.length > 900 && !ask ? `${body.slice(0, 899).trimEnd()}…` : body,
      age: formatRelativeAge(p.ts, now),
      tag: cls.tag,
      tagColor: cls.color,
      kind: p.kind || "message",
      waits: waits(p),
    };
  });
}

/** Master pure state builder consumed by SwarmStudio.render(cx). */
export function buildStudioViewState(snapshot, ui = {}, now = Date.now()) {
  const availableProviders = Array.isArray(snapshot?.availableProviders) ? snapshot.availableProviders : [];
  const defaultFailoverOrder = snapshot?.defaultFailoverOrder ?? null;
  const swarms = Array.isArray(snapshot?.swarms) ? snapshot.swarms : [];
  const selected = snapshot?.selected ?? null;

  if (!selected) {
    return {
      empty: true,
      swarms,
      availableProviders,
      title: "Quest Studio",
      readOnly: false,
      source: null,
      coordinator: null,
      workers: [],
      allNodes: [],
      hallNodes: [],
      emptyBays: STUDIO_BAYS.workers,
      overflowCount: 0,
      progress: { steps: [], doneCount: 0, totalCount: 0, workingCount: 0, pct: 0 },
      list: stepRows({}),
      wires: [],
      posts: [],
      focused: null,
      alert: null,
      ended: false,
      stats: { active: 0, working: 0, rateLimited: 0, providers: [] },
    };
  }

  const bays = assignBays(selected);
  const hallNodes = hallNodesOf(selected, bays.allNodes);
  const progress = deriveProgress(selected, bays.workers), list = stepList(selected, bays.workers);
  const mode = ui.mode || "live";
  const filter = ui.filter || "all";
  const wires = deriveRoutingWires(selected, bays.allNodes, mode);
  const posts = filterBoardPosts(selected.posts, filter, now, selected.openQuestions);

  // What each agent did last, for its bubble ("idle · 8h").
  for (const n of bays.allNodes) {
    const mine = postsOf(selected.posts, n.name).at(-1);
    n.lastAge = mine ? formatRelativeAge(mine.ts, now) : "";
  }

  const focusedName = ui.focusedMember || (filter !== "all" ? filter : null) || bays.workers[0]?.name || "coordinator";
  const focusedNode = bays.allNodes.find((n) => n.name === focusedName) || bays.coordinator;
  const fallbackProvider = focusedNode && !focusedNode.isCoordinator
    ? pickNextProvider(focusedNode.provider, availableProviders, defaultFailoverOrder)
    : null;

  const focused = focusedNode ? {
    ...focusedNode,
    fallbackProvider,
    canFocusChat: Boolean(focusedNode.terminal || (selected.readOnly && focusedNode.conversationId)),
    canSwitch: Boolean(!selected.readOnly && !focusedNode.isCoordinator && fallbackProvider),
    canKill: Boolean(!selected.readOnly && !focusedNode.isCoordinator),
  } : null;

  const rateLimited = Array.isArray(selected.rateLimited) ? selected.rateLimited : [];
  const failoverSuggestions = Array.isArray(selected.failoverSuggestions) ? selected.failoverSuggestions : [];
  let alert = null;
  if (rateLimited.length) {
    const first = failoverSuggestions[0] || null;
    alert = {
      kind: "rate_limit",
      text: `${rateLimited.map((w) => `@${w}`).join(", ")} hit provider quota.`,
      actionLabel: first?.suggestedProvider ? `Failover to ${providerMeta(first.suggestedProvider).label}` : null,
      actionTarget: first ? { name: first.name, provider: first.suggestedProvider } : null,
    };
  } else if (selected.stall?.stalled) {
    // A nudge reaches nobody whose terminal is gone (`stall.stopped`: the engine's own list of those).
    const stopped = new Set(selected.stall.stopped ?? []);
    const there = Object.entries(selected.members ?? {}).some(([name, m]) => m.status !== "killed" && !isClosed(m) && !isGone(m) && !stopped.has(name));
    alert = {
      kind: "stall",
      text: selected.stall.reason || "Swarm appears stalled.",
      actionLabel: selected.readOnly || !there ? null : "Nudge @all",
      actionTarget: selected.readOnly || !there ? null : { nudge: true },
    };
  }

  const provSet = [];
  for (const n of bays.allNodes) {
    if (n.provider && !provSet.includes(n.provider)) provSet.push(n.provider);
  }

  return {
    empty: false,
    swarmId: selected.swarmId,
    title: selected.plan?.title || selected.swarmId,
    goal: selected.plan?.goal || null,
    tasks: selected.plan?.tasks || null,
    cwd: selected.plan?.cwd || null,
    ended: questEnded(selected.members),
    stage: gateOf(selected.plan).stage,
    awaitingApproval: !selected.readOnly && gateOf(selected.plan).awaiting,
    waits: waitOf(selected, bays.workers, progress, list),
    readOnly: Boolean(selected.readOnly),
    canPost: !selected.readOnly || Boolean(selected.canPost),
    source: selected.source || "herdr-swarm",
    swarms,
    availableProviders,
    smallJob: Boolean(selected.plan?.smallJob),
    ...bays,
    hallNodes,
    now: nowLine(progress, list, hallNodes, questEnded(selected.members)),
    progress,
    list,
    wires,
    posts,
    focused,
    alert,
    stats: {
      active: bays.workers.length,
      working: bays.workers.filter((w) => w.status === "working").length,
      rateLimited: rateLimited.length,
      providers: provSet.map(providerMeta),
    },
  };
}
