// Side quests: a very big quest split into 2 to 5 parts that each run themselves. What the plan says about them, the
// two lists (changed files, cases), who may start now, pause and the quota limit, the next step for a fresh coordinator,
// and what the Hall shows. Pure: the clock, free memory, quota, git's answers and who is alive come in as arguments.
// Every function that changes the saved state returns a new one and throws, in words an agent can act on, when it may not.
import path from 'node:path';
import { FENCE, HEAD, MAX_PARALLEL, normPath, parseSteps, stepName } from './gate.mjs';

export const MAX_AGENTS = MAX_PARALLEL;
export const MIN_FREE_MEMORY = 25; // percent; the same as swarm_add's own guard
export const FIX_ROUNDS = 2;
export const LANES = ['researcher', 'builder', 'checker', 'prover'];
const LEVELS = ['Quick', 'Standard', 'Strict', 'Formal'];
const CHECKS = ['checker', 'prover'];

const list = (x) => (Array.isArray(x) ? x : []);
const copy = (saved) => JSON.parse(JSON.stringify(saved)); // it is saved as JSON anyway, and this is faster than structuredClone
const isText = (x) => typeof x === 'string' && x.trim() !== '';
const flat = (text) => String(text ?? '').slice(0, 300).replace(/\s+/g, ' ').trim().replace(/\.$/, '');
const add = (to, ...items) => { for (const x of items) if (!to.includes(x)) to.push(x); };
const lines = (items) => items.map((l) => `- ${l}`).join('\n');
const inWords = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items.join(''));

// ---- Files: a place is a repo and a path inside it, since agents work in different worktrees of the same repo ----

const folds = (platform) => platform === 'darwin' || platform === 'win32';
const spell = (p, fold) => (fold ? p.normalize('NFC').toLowerCase() : p);
const rootOf = (repo, fold) => spell(String(repo), fold).replace(/\/+$/, '');

/**
 * Where an `owns` path of the plan is. `repos` are the main folders of the quest's repos, its own first, and `cwd` is the
 * folder the plan's paths start from. This code asks no disk, so `real` says where a path is: without links, and in the
 * main folder of its repo when it is in a worktree.
 */
function placeOf(owned, { repos, cwd = repos[0], home, platform, real = (p) => p }) {
  const fold = folds(platform);
  const roots = repos.map((r) => rootOf(r, fold));
  const norm = spell(normPath(owned, { platform, home }), fold);
  const full = spell(real(path.posix.isAbsolute(norm) ? norm : path.posix.join(cwd, norm)), fold).replace(/(.)\/+$/, '$1');
  const repo = roots.filter((r) => full === r || full.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  return repo === undefined ? { repo: '', path: full } : { repo, path: full.slice(repo.length + 1) };
}
/** Where a file is that git named: `name` as it is written, `path` as it is compared. */
function placeIn(state, repo, file) {
  const root = rootOf(repo, state.fold);
  if (!state.repos.includes(root)) fail(`${repo} is no main folder of this quest. Use ${inWords(state.repos)}, also for work in a worktree.`);
  const name = path.posix.normalize(String(file));
  if (/^(\/|\.\.(\/|$)|[a-z]:)/i.test(name)) fail(`${file} has to be a path inside ${repo}, the way git lists it.`);
  return { repo: root, name, path: spell(name, state.fold) };
}
const within = (inner, outer) => inner.repo === outer.repo && (outer.path === '' || inner.path === outer.path || inner.path.startsWith(`${outer.path}/`));
const overlap = (a, b) => within(a, b) || within(b, a);
const anyOverlap = (as, bs) => as.some((a) => bs.some((b) => overlap(a, b)));

// ---- The plan ----

/** The list lines under "## <title>", outside code blocks, as { depth, text }; null without the section. */
function listUnder(text, title) {
  let found = null;
  let level = 0;
  let fence = null;
  for (const line of String(text ?? '').split('\n')) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; continue; }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading?.[2].trim().toLowerCase().startsWith(title)) { found ??= []; level = heading[1].length; continue; }
    if (heading && heading[1].length <= level) level = 0;
    if (!level || heading || !line.trim()) continue;
    const item = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (item) found.push({ depth: item[1].replaceAll('\t', '  ').length, text: item[2].trim() });
    else if (found.length) found.at(-1).text += ` ${line.trim()}`;
    else found.push({ depth: 0, text: line.trim() });
  }
  return found;
}

const nameOf = (line) => line.replace(/[*`]/g, '').replace(/:$/, '').trim();
const KINDS = new Map([['one goal', 'goal'], ['separate tasks', 'tasks']]);
const keyOf = (text) => { const [, key, value] = /^([a-z]+)\s*:\s*(.*)$/i.exec(text) ?? []; return { key: key?.toLowerCase(), value: value?.trim() }; };

/** True when following `next` from `from` leads to `to`. */
function reaches(next, from, to, seen = new Set()) {
  return next(from).some((n) => n === to || (!seen.has(n) && seen.add(n) && reaches(next, n, to, seen)));
}

/**
 * The plan's "## Side quests" section: { kind, journey, quests, tasks, main, problems }; null for a quest without them.
 * `main` are the steps that stay with the orchestrator. `building` are the ids of the building steps (all when left out).
 * For `cwd` and `real` see placeOf.
 */
export function readSideQuests(text, { repos, cwd, real, home = '', platform = 'darwin', building = null }) {
  const found = listUnder(text, 'side quests');
  if (!found || /^none\b/i.test(found[0]?.text ?? '')) return null;
  const problems = [];
  const plan = { kind: null, journey: null, quests: [], tasks: [], main: [], fold: folds(platform), repos: repos.map((r) => rootOf(r, folds(platform))), problems };
  for (const { depth, text: line } of found) {
    const { key, value } = keyOf(line);
    const quest = plan.quests.at(-1);
    if (!depth && key === 'kind') plan.kind = KINDS.get(value.toLowerCase()) ?? null;
    else if (!depth && key === 'journey') plan.journey = value || null;
    else if (!depth) plan.quests.push({ id: `s${plan.quests.length + 1}`, name: nameOf(line), coordinator: null, steps: [], after: [], cases: [], direct: false });
    else if (quest && key === 'coordinator') quest.coordinator = value.replace(/[`*@]/g, '').trim().toLowerCase() || null;
    else if (quest && key === 'steps') quest.steps = value.match(/\d+/g) ?? [];
    else if (quest && key === 'after') quest.after = value.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    else if (quest && key === 'case') { if (value) quest.cases.push(value); }
    else problems.push(`"${flat(line).slice(0, 80)}" stands under "${quest?.name ?? 'nothing'}": a side quest never gets side quests of its own. Under each one only coordinator, steps, after and case are read`);
  }
  if (!plan.kind) problems.push('"## Side quests" needs "- kind: one goal" or "- kind: separate tasks"');
  if (plan.kind === 'goal' && !plan.journey) problems.push('"## Side quests" needs "- journey: <the one thing that must always work>": it is tested again after each side quest');
  if (plan.quests.length < 2 || plan.quests.length > 5) problems.push(`the plan has ${plan.quests.length} side quests: make it 2 to 5, or leave the section out`);

  const steps = parseSteps(text);
  const homeOf = new Map();
  const names = new Map();
  for (const q of plan.quests) {
    q.direct = plan.kind === 'tasks' && q.steps.length === 1;
    if (names.has(q.name.toLowerCase())) problems.push(`"${q.name}" is there twice: give every side quest its own name`);
    names.set(q.name.toLowerCase(), q).set(q.id, q);
    if (!q.steps.length) problems.push(`"${q.name}" has no steps: add "- steps: 1, 2"`);
    if (q.direct && q.coordinator) problems.push(`"${q.name}" is a task of one step: it gets a builder and a checker in the main hall, and no coordinator`);
    if (!q.direct && !q.coordinator) problems.push(`"${q.name}" has no coordinator: add "- coordinator: <name>"`);
    if (!q.cases.length) problems.push(`"${q.name}" has no case to test: add at least one "- case: <what has to work>"`);
    for (const id of q.steps) {
      if (!steps.some((s) => s.id === id)) problems.push(`"${q.name}" has step ${id}, which is not in the plan`);
      else if (homeOf.has(id)) problems.push(`step ${id} is in two side quests ("${homeOf.get(id).name}" and "${q.name}")`);
      else homeOf.set(id, q);
    }
  }
  for (const [i, q] of plan.quests.entries()) {
    if (!q.coordinator) continue;
    if (plan.quests.some((o, j) => j < i && o.coordinator === q.coordinator)) problems.push(`@${q.coordinator} coordinates two side quests: each has its own coordinator`);
    const built = steps.find((s) => s.owner.toLowerCase() === q.coordinator);
    if (built) problems.push(`@${q.coordinator} coordinates "${q.name}" and owns step ${built.id}: a coordinator builds nothing itself`);
  }

  const order = new Map(plan.quests.map((q) => [q.id, []]));
  for (const q of plan.quests) {
    for (const ref of q.after) {
      const other = names.get(ref.toLowerCase());
      if (other) add(order.get(q.id), other.id);
      else problems.push(`"${q.name}" comes after "${ref}", which is no side quest`);
    }
  }
  const ref = (r) => { const c = r.toLowerCase().replace(/^step\s*/, '').replace(/[`*]/g, '').trim(); return steps.find((s) => s.id === c || s.owner.toLowerCase() === c || s.title.toLowerCase() === c); };
  for (const s of steps) {
    const q = homeOf.get(s.id);
    if (!q) {
      plan.main.push(s.id);
      if (!building || building.includes(s.id)) problems.push(`step ${s.id} (${stepName(s)}) builds something and is in no side quest`);
      continue;
    }
    const after = [];
    for (const other of s.after.map(ref).filter(Boolean)) {
      const there = homeOf.get(other.id);
      if (!there) problems.push(`step ${s.id} waits for step ${other.id}, which is in no side quest`);
      else if (there === q) add(after, other.id);
      else add(order.get(q.id), there.id); // side quests wait for each other as a whole, so none is left half done
    }
    plan.tasks.push({ id: s.id, name: stepName(s), quest: q.id, owns: s.owns.map((p) => placeOf(p, { repos, cwd, real, home, platform })), after });
  }
  for (const q of plan.quests) q.after = order.get(q.id);

  const next = (id) => order.get(id);
  const circle = plan.quests.filter((q) => reaches(next, q.id, q.id));
  if (circle.length) problems.push(`${inWords(circle.map((q) => `"${q.name}"`))} wait for each other: an "after" between their steps counts for the whole side quest`);
  const placesOf = (q) => plan.tasks.filter((t) => t.quest === q.id).flatMap((t) => t.owns);
  for (const [i, a] of plan.quests.entries()) {
    for (const b of plan.quests.slice(i + 1)) {
      const both = placesOf(a).find((p) => anyOverlap([p], placesOf(b)));
      if (both && !reaches(next, a.id, b.id) && !reaches(next, b.id, a.id)) problems.push(`"${a.name}" and "${b.name}" both change ${both.path || both.repo}: they take turns, so give one of them "- after: <the other>"`);
    }
  }
  return plan;
}

/** What to tell the coordinator before the plan is proposed, or null. `answered`: the plan has side quests, or the person said no. */
export function suggestSideQuests({ building, tooMuchToRead = false, answered = false }) {
  if (answered || (building <= 5 && !tooMuchToRead)) return null;
  const why = building > 5 ? `the plan has ${building} building steps` : 'the change is too much for one agent to read in full';
  return `${why}: suggest 2 to 5 side quests in "## Side quests", each something the person can try by itself. They may say no: then write "- none" there`;
}

// ---- The saved state ----

/** The lanes a task gets. A level that cannot be read gets all four. A one-step task of its own has two, unless it is Strict. */
export function lanesFor(level, { direct = false } = {}) {
  return level === 'Quick' || (direct && level === 'Standard') ? ['builder', 'checker'] : [...LANES];
}
const emptyLane = () => ({ state: 'todo', agent: null, at: null });

/** The state to save when the plan is approved, from readSideQuests' object. */
export function newSideQuests(plan, { level }) {
  if (plan.problems.length) fail(`The side quests in the plan are not right yet:\n${lines(plan.problems)}`);
  return {
    kind: plan.kind,
    fold: plan.fold,
    repos: plan.repos,
    seq: 0,
    quests: plan.quests.map(({ id, name, coordinator, direct, after }) => ({ id, name, coordinator, direct, after, turn: null, once: false, locked: null, reopened: null, stopped: null, delivered: null })),
    tasks: plan.tasks.map((t) => ({
      ...t, level: level ?? null, begun: null, rounds: 0, hands: {},
      lanes: Object.fromEntries(lanesFor(level, plan.quests.find((q) => q.id === t.quest)).map((lane) => [lane, emptyLane()])),
    })),
    files: [],
    cases: [
      ...plan.quests.flatMap((q) => q.cases.map((text, i) => newCase(`${q.id}.${i + 1}`, q.id, text))),
      ...(plan.journey ? [newCase('journey', null, plan.journey)] : []),
    ],
  };
}
const newCase = (id, quest, text) => ({ id, quest, text, result: null, commit: null, by: null, why: null, old: false, rounds: 0, stopped: null });

/**
 * Adds what the person said yes to: side quests at the end of the list, steps and cases, from readSideQuests' object of the
 * plan as it is now. What is there stays as it is and goes on.
 */
export function grow(state, plan, { level }) {
  const s = open(state);
  if (plan.kind && plan.kind !== s.kind) fail('The kind of the side quests was approved and stays.');
  const fresh = newSideQuests(plan, { level });
  if (!s.quests.every((q, i) => plan.quests[i]?.name === q.name && (plan.quests[i].coordinator ?? null) === (q.coordinator ?? null))) fail(`Keep the approved side quests first and as they are: ${inWords(s.quests.map((q) => `"${q.name}"`))}. New ones come after them.`);
  for (const t of s.tasks) if (plan.tasks.find((x) => x.id === t.id)?.quest !== t.quest) fail(`${label(t)} belongs to "${questOf(s, t.quest).name}" and stays there.`);
  const quests = fresh.quests.slice(s.quests.length);
  const tasks = fresh.tasks.filter((t) => !s.tasks.some((x) => x.id === t.id));
  const cases = fresh.cases.filter((c) => c.quest !== null && !s.cases.some((x) => x.quest === c.quest && x.text === c.text));
  if (!tasks.length && !cases.length) fail('There is nothing new in the plan file: add the side quest, the step or the case there first.');
  add(s.repos, ...plan.repos);
  s.quests.push(...quests);
  s.tasks.push(...tasks);
  for (const c of cases) s.cases.push(newCase(`${c.quest}.${s.cases.filter((x) => x.quest === c.quest).length + 1}`, c.quest, c.text));
  for (const q of s.quests.filter((x) => x.locked)) {
    const news = [...tasks.filter((t) => t.quest === q.id).map(label), ...cases.filter((c) => c.quest === q.id).map((c) => `the case "${flat(c.text)}"`)];
    if (news.length) openAgain(s, q, null, `the person added ${inWords(news)}`);
  }
  return s;
}

/** The plan file in pieces { title, step, lines }: one for each step and each other heading. The sections "Side quests" and "Agents" stay whole. */
function piecesOf(text) {
  const pieces = [{ title: 'the beginning', step: null, level: 0, lines: [] }];
  let fence = null;
  for (const line of String(text ?? '').split('\n').map((l) => l.trimEnd())) {
    const mark = FENCE.exec(line)?.[1];
    const level = fence || mark ? 0 : /^(#{1,6})\s/.exec(line)?.[1].length ?? 0;
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; }
    const step = level ? HEAD.exec(line) : null;
    const last = pieces.at(-1);
    const inside = last.step ? level > 4 : /^(side quests|agents)/i.test(last.title) && level > last.level;
    if (level && (step || !inside)) pieces.push({ title: step ? `Step ${step[1]}: ${step[2].trim()}` : line.replace(/^#+\s+/, ''), step: step?.[1] ?? null, level, lines: [line] });
    else if (line.trim()) last.lines.push(line);
  }
  return pieces;
}

const questKey = (name) => `quest ${name}`;
const stepKey = (id) => `step ${id}`;
const caseKey = (quest, text) => `case ${quest}: ${text}`;
const agentKey = (name) => `agent ${name}`;

/** The plan file without what `added` (keys as above) names: { rest: Map of title and text, parts: [{ key, title, text }] }. */
function takeOut(text, added) {
  const rest = new Map();
  const parts = [];
  const keep = (title, line) => rest.set(title, `${rest.get(title) ?? ''}${line}\n`);
  const take = (key, title, line) => {
    const part = parts.find((p) => p.key === key);
    if (part) part.text += `\n${line}`; else parts.push({ key, title, text: line });
  };
  for (const { title, step, lines: all } of piecesOf(text)) {
    const side = /^side quests/i.test(title);
    if (step && added.has(stepKey(step))) for (const l of all) take(stepKey(step), title, l);
    else if (!side && !/^agents/i.test(title)) for (const l of all) keep(title, l);
    else {
      const items = [];
      for (const line of all) {
        const item = /^(\s*)[-*]\s+(.*)$/.exec(line);
        if (item || !items.length || !items.at(-1).item || /^#/.test(line)) items.push({ item: Boolean(item), depth: item?.[1].replaceAll('\t', '  ').length ?? 0, text: (item?.[2] ?? line).trim(), raw: line });
        else { items.at(-1).text += ` ${line.trim()}`; items.at(-1).raw += `\n${line}`; }
      }
      let quest = null;
      for (const { item, depth, text: words, raw } of items) {
        const { key, value } = keyOf(words);
        if (!side) {
          const agent = agentKey(/^[`*@]*([\w.-]+)/.exec(words)?.[1].toLowerCase());
          if (item && added.has(agent)) take(agent, title, raw); else keep(title, raw);
          continue;
        }
        if (item && !depth && !['kind', 'journey'].includes(key)) quest = nameOf(words);
        else if (!item || !depth) quest = null;
        if (quest !== null && added.has(questKey(quest))) take(questKey(quest), title, raw);
        else if (depth && key === 'case' && added.has(caseKey(quest, value))) take(caseKey(quest, value), title, raw);
        else if (depth && key === 'steps') keep(title, raw.replace(/[\s,;]*\b(\d+)\b/g, (all, id) => (added.has(stepKey(id)) ? '' : all)));
        else keep(title, raw);
      }
    }
  }
  return { rest, parts };
}

/**
 * What the person is asked about: { parts, also }. `parts` is the text of what is `news` ({ quests, tasks, cases }, from
 * `state` after grow) and nothing else; `also` names the headings where the plan file `text` differs in another way from
 * what they said yes to: the `approved` plan and the parts of `state.additions`. null: the approved plan is not there.
 */
export function additionOf(state, news, { approved, text }) {
  const earlier = list(state.additions).flatMap((a) => a.parts);
  const nameIn = (id) => questOf(state, id).name;
  const now = [
    ...news.quests.map((q) => questKey(q.name)), ...news.quests.filter((q) => q.coordinator).map((q) => agentKey(q.coordinator)),
    ...news.tasks.map((t) => stepKey(t.id)), ...news.cases.map((c) => caseKey(nameIn(c.quest), c.text)),
  ];
  const { rest, parts } = takeOut(text, new Set([...earlier.map((p) => p.key), ...now]));
  const was = takeOut(approved, new Set()).rest;
  const also = new Set([...was.keys(), ...rest.keys()].filter((title) => was.get(title) !== rest.get(title)));
  for (const p of earlier) if (parts.find((x) => x.key === p.key)?.text !== p.text) also.add(p.title);
  return { parts: parts.filter((p) => now.includes(p.key)), also: approved === null ? null : [...also] };
}

const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const SHAPE = {
  quests: { id: isText, name: isText, after: Array.isArray },
  tasks: { id: isText, quest: isText, owns: Array.isArray, after: Array.isArray, hands: isObject, lanes: isObject, rounds: Number.isFinite },
  files: { repo: isText, path: isText, quests: Array.isArray, tasks: Array.isArray, by: Array.isArray, commits: Array.isArray },
  cases: { id: isText, text: isText },
};
/** The saved state itself, or an error that names the field: half a file must never look like a finished quest. */
export function whole(state) {
  const bad = (what) => { throw damaged(`The saved side quests are damaged: ${what}.`); };
  if (!isObject(state)) bad('there is no list');
  if (!['goal', 'tasks'].includes(state.kind)) bad('"kind" is missing');
  if (!Number.isFinite(state.seq)) bad('"seq" is missing');
  if (!Array.isArray(state.repos) || !state.repos.length) bad('"repos" is missing or empty');
  for (const [name, fields] of Object.entries(SHAPE)) {
    if (!Array.isArray(state[name])) bad(`"${name}" is missing`);
    if (name !== 'files' && !state[name].length) bad(`"${name}" is empty`);
    for (const [i, row] of state[name].entries()) {
      for (const [field, fits] of Object.entries(fields)) if (!fits(row?.[field])) bad(`"${name}[${i}].${field}" is missing`);
    }
  }
  for (const q of state.quests) {
    for (const name of ['tasks', 'cases']) if (!state[name].some((x) => x.quest === q.id)) bad(`"${name}" has nothing for "${q.name}"`);
  }
  if (state.kind === 'goal' && !state.cases.some((c) => c.quest === null)) bad('"cases" has no journey');
  return state;
}
const open = (state) => copy(whole(state));

const questOf = (state, id) => state.quests.find((q) => q.id === id) ?? fail(`There is no side quest "${id}". There are ${inWords(state.quests.map((q) => `${q.id} (${q.name})`))}.`);
const taskOf = (state, id) => state.tasks.find((t) => t.id === String(id)) ?? fail(`Step ${id} is in no side quest.`);
const tasksOf = (state, quest) => state.tasks.filter((t) => t.quest === quest.id);
const filesOf = (state, quest) => state.files.filter((f) => f.quests.includes(quest.id));
function fail(why) { throw new Error(why); }
/** The error for a saved file that is gone or damaged: words for the person, and in `todo` what an agent does, with what the system said. */
export const damaged = (what, detail) => Object.assign(new Error(`${what} Nobody is started until that is repaired. No work is lost: ask the coordinator to repair it.`), { todo: `Start nobody and put the file back from a copy.${detail ? ` ${detail}` : ''}` });

const label = (t) => `step ${t.id} (${t.name})`;
const isBusy = (lane) => lane?.state === 'starting' || lane?.state === 'running';
const busyLane = (t) => LANES.find((l) => isBusy(t.lanes[l]));
const nextLane = (t) => LANES.find((l) => t.lanes[l] && t.lanes[l].state !== 'done');
const isFinished = (t) => !nextLane(t);
/** A file as the lists show it: with its repo when that is not the quest's own. */
const shown = (state, { repo, path: name }) => (repo === state.repos[0] ? name : `${name} (in ${repo})`);
const placeOfFile = (state, f) => ({ repo: f.repo, path: spell(f.path, state.fold) });
/** What a task holds: its paths in the plan, and every file it changed outside them. */
const usesOf = (state, t) => [...t.owns, ...state.files.filter((f) => f.tasks.includes(t.id)).map((f) => placeOfFile(state, f))];

const needCommit = (commit) => (isText(commit) ? commit.trim() : fail('It does not say which commit it was tested on.'));

// ---- Who may start ----

/** The stopped side quest that keeps `quest` from going on, itself or one it builds on; null when there is none. */
function stoppedBefore(state, quest) {
  if (quest.stopped) return quest;
  if (tasksOf(state, quest).every((t) => t.begun !== null)) return null; // what it builds on was there when it began
  for (const id of quest.after) {
    const dep = questOf(state, id);
    const root = dep.stopped || !dep.once ? stoppedBefore(state, dep) : null;
    if (root) return root;
  }
  return null;
}

/** One order for everything that can be in each other's way, so two tasks never wait for one another. */
function isBefore(state, a, b) {
  const rank = (t) => [questOf(state, t.quest).turn ?? Infinity, state.quests.findIndex((q) => q.id === t.quest), t.begun ?? Infinity, state.tasks.indexOf(t)];
  const [x, y] = [rank(a), rank(b)];
  const i = x.findIndex((v, k) => v !== y[k]);
  return i >= 0 && x[i] < y[i];
}

/** Why a task is not its turn yet by the plan or the person, or null: { code, why, on }. */
function notReady(state, t, { approved = true, pause = null }) {
  const quest = questOf(state, t.quest);
  if (approved === false) return { code: 'approval', why: 'It waits for you to approve the plan.' };
  if (quest.stopped) return { code: 'stopped', why: `It waits because its side quest stopped: ${flat(quest.stopped.why)}.` };
  const by = pausedBy(pause, quest.id);
  if (by) return { code: 'paused', why: by === 'quota' ? 'It waits because the quest is paused at its quota limit.' : `It waits because you paused ${pause.you ? 'the quest' : 'this side quest'}.` };
  if (t.begun !== null) return null; // what it builds on was there when it began
  for (const id of quest.after) {
    const dep = questOf(state, id);
    const root = stoppedBefore(state, dep);
    if (dep.once && !dep.stopped) continue;
    const rest = !root ? '' : root === dep ? `, which stopped: ${flat(dep.stopped.why)}` : `, which cannot go on because "${root.name}" stopped`;
    return { code: root ? 'stopped' : 'order', on: id, why: `It waits for the side quest "${dep.name}"${rest}.` };
  }
  const first = t.after.map((id) => taskOf(state, id)).find((o) => !isFinished(o));
  return first ? { code: 'order', why: `It waits for ${label(first)}.` } : null;
}

/** Why a task that is ready has to wait for somebody else's files, or null. */
function inTheWay(state, t, now) {
  const uses = usesOf(state, t);
  const quest = questOf(state, t.quest);
  for (const o of state.tasks) {
    if (o === t || isFinished(o) || !anyOverlap(uses, usesOf(state, o))) continue;
    const idle = !busyLane(o);
    const holds = o.begun !== null ? !questOf(state, o.quest).stopped : !notReady(state, o, now) && !now.noQuota?.(o.id, nextLane(o));
    if (idle && !(isBefore(state, o, t) && holds)) continue;
    const by = idle && pausedBy(now.pause, o.quest);
    const rest = by === 'you' ? ', which you paused' : '';
    return { code: 'files', on: o.quest === t.quest ? undefined : o.quest, why: `It waits because it uses the same files as ${label(o)}${rest}.` };
  }
  const mine = tasksOf(state, quest).flatMap((x) => usesOf(state, x));
  for (const other of state.quests) {
    if (other === quest || other.turn === null || other.turn > (quest.turn ?? Infinity)) continue;
    const theirs = tasksOf(state, other);
    const working = theirs.some(busyLane);
    const stuck = stoppedBefore(state, other) && !theirs.some((x) => x.begun !== null && !isFinished(x));
    if ((!working && (other.locked || other.stopped || stuck)) || !anyOverlap(mine, theirs.flatMap((x) => usesOf(state, x)))) continue;
    return { code: 'files', on: other.id, why: `It waits because the side quest "${other.name}" changes the same files and goes first.` };
  }
  return null;
}

/** Why there is no room for one more agent, or null. A place that is reserved will use an agent run too. */
function noRoom(state, t, { others = 0, memory = null, quota = null, noQuota = null }) {
  const atWork = others + state.tasks.filter(busyLane).length;
  const planned = state.tasks.filter((x) => x.lanes[busyLane(x)]?.state === 'starting').length;
  if (atWork >= MAX_AGENTS && atWork - planned < MAX_AGENTS) return { code: 'ceiling', why: `It waits because the free places go to steps before it: ${MAX_AGENTS} agents at once is the most.` };
  if (atWork >= MAX_AGENTS) return { code: 'ceiling', why: `It waits because ${atWork} agents are at work, and ${MAX_AGENTS} is the most at once.` };
  if (typeof memory?.free === 'number' && memory.free < MIN_FREE_MEMORY) return { code: 'memory', why: `It waits because only ${memory.free}% of the memory is free, and a new agent needs ${MIN_FREE_MEMORY}%.` };
  const limit = spent(quota) ?? quota?.wait ?? (typeof quota?.left === 'number' && quota.left <= planned ? 'the last agent runs the plan allows go to steps before it' : null) ?? noQuota?.(t.id, nextLane(t));
  return limit ? { code: 'quota', why: `It waits because ${flat(limit)}.` } : null;
}
/** Why checkQuota's answer leaves no agent run at all, or null. */
const spent = (quota) => quota?.over?.[0]?.why ?? (quota?.left <= 0 && quota.left !== null ? 'the quota limit in the plan has no agent runs left' : null);

/** Left out by mistake, a pause would be broken without a word. */
const needPause = (now) => (now?.pause === undefined ? fail('Say how the quest is paused: `pause` is the saved pause, or null when there is none.') : now);

const whyNot = (state, t, now) => notReady(state, t, now) ?? inTheWay(state, t, now) ?? noRoom(state, t, now);

/**
 * What may start now and why the rest waits: { start: [{ task, lane, quest }], wait: [{ task, quest, code, why, on }] }.
 * `now` is { pause, approved, others, memory: { free }, quota, noQuota }: `pause` is always given (null when there is
 * none), `others` counts agents at work outside the side quests (not the orchestrator and the coordinators), `quota` is
 * checkQuota's answer, and `noQuota(task, lane)` says why the provider of that agent has nothing left. Memory that is not
 * known stops nobody.
 * When places are scarce the earlier steps are named first, but `claim` gives one to whoever comes: a coordinator that is
 * silent must not hold up the others.
 */
export function schedule(state, now) {
  needPause(now);
  const s = { ...whole(state), quests: copy(state.quests), tasks: copy(state.tasks) };
  const start = [];
  const wait = [];
  const open = s.tasks.filter((t) => !isFinished(t) && !busyLane(t)).sort((a, b) => (isBefore(s, a, b) ? -1 : 1));
  for (const t of open) {
    const no = whyNot(s, t, now);
    if (no) { wait.push({ task: t.id, quest: t.quest, ...no }); continue; }
    start.push({ task: t.id, lane: nextLane(t), quest: t.quest });
    reserve(s, t, nextLane(t), { agent: null, at: null });
  }
  return { start, wait };
}

function reserve(s, t, lane, { agent, at }) {
  const quest = questOf(s, t.quest);
  t.begun ??= ++s.seq;
  quest.turn ??= ++s.seq;
  t.lanes[lane] = { state: 'starting', agent, at };
}

/** Takes a reserved place back. A task that had not begun before holds no files any more. */
function giveBack(s, t, lane) {
  t.lanes[lane] = emptyLane();
  if (LANES.every((l) => !t.lanes[l] || (t.lanes[l].state === 'todo' && !t.lanes[l].lost)) && !Object.keys(t.hands).length) t.begun = null;
  const quest = questOf(s, t.quest);
  if (tasksOf(s, quest).every((x) => x.begun === null)) quest.turn = null;
}

/** Reserves a place for an agent before it is started. Do the check and the save under one lock; start the agent after it. */
export function claim(state, { task, lane, agent, at }, now) {
  needPause(now);
  if (!Number.isFinite(at)) fail('Say when: `at` is the time now, so that the place of an agent that never starts is given back.');
  const s = open(state);
  const t = taskOf(s, task);
  const mine = t.lanes[lane];
  if (isBusy(mine) && mine.agent === agent) return state;
  const busy = busyLane(t);
  if (busy) fail(`${label(t)} already has @${t.lanes[busy].agent} as its ${busy}.`);
  const next = nextLane(t);
  if (!next) fail(`${label(t)} needs nobody any more.`);
  if (next !== lane) fail(`The ${next} comes first in ${label(t)}.`);
  const elsewhere = s.tasks.find((o) => LANES.some((l) => isBusy(o.lanes[l]) && o.lanes[l].agent === agent));
  if (elsewhere) fail(`@${agent} is still at work on ${label(elsewhere)}.`);
  if (t.hands[agent] && t.hands[agent] !== lane) fail(`@${agent} was the ${t.hands[agent]} of ${label(t)}, and each lane has its own agent.`);
  const no = whyNot(s, t, now);
  if (no) fail(`${label(t)} cannot start. ${no.why}`);
  reserve(s, t, lane, { agent, at });
  return s;
}

/**
 * The agent runs: may it get its brief? { state, go, why }. When Pause, a stop or the quota limit came in while it was
 * being started, its place is free again and the agent, which has done nothing yet, has to be stopped.
 */
export function confirm(state, { task, lane, agent }, now) {
  const { approved, pause, quota } = needPause(now);
  if (quota === undefined) fail('Say what the quota is: `quota` is what checkQuota says, or null when the plan has no limit.');
  const s = open(state);
  const t = taskOf(s, task);
  if (t.lanes[lane]?.agent === agent && t.lanes[lane].state === 'running') return { state, go: true, why: null };
  if (t.lanes[lane]?.agent !== agent || t.lanes[lane].state !== 'starting') return { state, go: false, why: `No place is reserved for @${agent} in ${label(t)}.` };
  const quest = questOf(s, t.quest);
  const no = approved === false || quest.stopped || pausedBy(pause, quest.id) ? notReady(s, t, { approved, pause }).why : spent(quota) && `It waits because ${flat(spent(quota))}.`;
  if (no) { giveBack(s, t, lane); return { state: s, go: false, why: no }; }
  t.lanes[lane].state = 'running';
  t.hands[agent] = lane;
  return { state: s, go: true, why: null };
}

/** The agent could not be started: its place is free again. */
export function release(state, { task, lane, agent }) {
  const s = open(state);
  const t = taskOf(s, task);
  if (t.lanes[lane]?.state !== 'starting' || t.lanes[lane].agent !== agent) return state;
  giveBack(s, t, lane);
  return s;
}

/**
 * An agent ended its lane: `pass`, or `fail` from a checker or prover. Also during a pause: finished work is always kept.
 * A case that failed on this code sends the step back too, however the lane ended.
 */
export function endLane(state, { task, lane, agent, result, why = '' }) {
  const s = open(state);
  const t = taskOf(s, task);
  const mine = t.lanes[lane];
  if (mine?.state === 'done' && mine.agent === agent) return state;
  if (mine?.state !== 'running' || mine.agent !== agent) fail(`@${agent} is not at work as the ${lane} of ${label(t)}.`);
  if (result === 'pass') {
    t.lanes[lane] = mine.again ? emptyLane() : { ...mine, state: 'done' };
    fixFailedCase(s, questOf(s, t.quest));
    return s;
  }
  if (result !== 'fail' || !CHECKS.includes(lane)) fail(`The ${lane} ends with "pass"${CHECKS.includes(lane) ? ' or "fail"' : '. When it cannot go on, stop the side quest with a reason'}.`);
  sendBack(s, t, why);
  return s;
}
const toBuilder = (t) => { for (const l of ['builder', ...CHECKS]) if (t.lanes[l]) t.lanes[l] = emptyLane(); };
/** Something failed: the builder and the checks again, and after FIX_ROUNDS of that the side quest stops. */
function sendBack(s, t, why) {
  toBuilder(t);
  t.rounds++;
  if (t.rounds > FIX_ROUNDS) questOf(s, t.quest).stopped = { why: `${label(t)} still fails after ${FIX_ROUNDS} fix rounds: ${flat(why) || 'no reason given'}` };
}
/** A failed case waits until every step is through its lanes: the steps to come may be what it needs. */
function fixFailedCase(s, quest, task = null) {
  const mine = tasksOf(s, quest);
  const failed = s.cases.find((c) => c.quest === quest.id && c.result === 'fail' && !c.old);
  if (!failed || quest.stopped || !mine.every(isFinished)) return;
  const t = task ?? mine.at(-1);
  openAgain(s, quest, t, caseLack(failed));
  sendBack(s, t, caseLack(failed));
}

/**
 * After a restart, or when agents went away: { state, stop }. Whoever is not in `live` gives the place back, and the work
 * it saved stays. An agent that is alive but never got its brief gives it back too, and is in `stop`: stop it. `at` is the
 * time when `live` was read, and nobody is judged in the first `startMs` after their place was reserved. `known` are the
 * agents the quest has saved: one that runs and is not among them was cut off while it was started, so it goes too.
 */
export function recover(state, { live, known = null, at, startMs }) {
  if (!Array.isArray(live) || !Number.isFinite(at) || !Number.isFinite(startMs)) fail('Say who is alive (`live`), when that was read (`at`) and how long a start may take (`startMs`).');
  const s = open(state);
  const stop = [];
  for (const t of s.tasks.filter(busyLane)) {
    const lane = busyLane(t);
    const { state: was, agent, at: since } = t.lanes[lane];
    const alive = live.includes(agent);
    if (at - since <= startMs || (alive && was === 'running' && (known ?? live).includes(agent))) continue;
    if (alive) stop.push(agent);
    if (was === 'running') t.lanes[lane] = { ...emptyLane(), lost: agent };
    else giveBack(s, t, lane);
  }
  return { state: s, stop };
}

/** What this agent is at work on, { task, lane }, or null. */
export function workOf(state, agent) {
  const t = whole(state).tasks.find((x) => x.lanes[busyLane(x)]?.agent === agent);
  return t ? { task: t.id, lane: busyLane(t) } : null;
}
/** How many agents have a place in a side quest now, also those being started. */
export const placesTaken = (state) => whole(state).tasks.filter(busyLane).length;
/** The lane a step needs next, null when it needs nobody any more. */
export const openLane = (state, task) => nextLane(taskOf(whole(state), task)) ?? null;

/**
 * Who has to go on now that a post changed the lists from `before` to `after`: [{ step, round, lane, agent }], or with `why`
 * where nobody is woken. `ended` is the lane its author ended, { task, lane, result }, or null. Only a step that came back is
 * woken, never one in its first round. `agent` is the builder; which tester it is, whoever wakes it looks up.
 */
export function whoGoesOn(before, after, ended) {
  const s = whole(after);
  const out = [];
  for (const t of s.tasks) {
    const was = taskOf(whole(before), t.id);
    const at = { step: t.id, round: t.rounds, lane: nextLane(t) };
    const mine = ended?.task === t.id ? ended : null;
    const { stopped } = questOf(s, t.quest);
    if (t.rounds > was.rounds) {
      if (stopped) out.push({ ...at, why: stopped.why });
      else if (mine?.result === 'fail') out.push({ ...at, agent: was.lanes.builder.agent });
      else out.push({ ...at, why: 'a case failed, and the coordinator says who mends it' });
    } else if (mine?.result === 'pass' && t.rounds && CHECKS.includes(at.lane) && at.lane !== mine.lane && !busyLane(t)) {
      // The same code would fail again, and cost a round.
      const work = (state) => JSON.stringify(state.files.filter((f) => f.tasks.includes(t.id)).map((f) => [f.repo, f.path, f.commits]));
      out.push(mine.lane === 'builder' && work(whole(before)) === work(s) ? { ...at, why: `@${was.lanes.builder.agent} said it is done and changed nothing that was not known before`, byHand: true } : at);
    } else if (!ended && isFinished(was) && at.lane) out.push({ ...at, why: `a result came after the step was finished, and a ${at.lane} looks at it again` });
  }
  return out;
}

/** This agent was stopped or never got its brief: its place is free again, and the work it saved stays. */
export function leave(state, { agent }) {
  const work = workOf(state, agent);
  if (!work) return state;
  const s = open(state);
  const t = taskOf(s, work.task);
  if (t.lanes[work.lane].state === 'running') t.lanes[work.lane] = { ...emptyLane(), lost: agent };
  else giveBack(s, t, work.lane);
  return s;
}

/** The real change is riskier than planned: adds the lanes that are missing and asks for the checks again. Never lowers. */
export function raiseLevel(state, { task, level }) {
  if (!LEVELS.includes(level)) fail(`"${level}" is no level: use ${LEVELS.join(', ')}.`);
  const s = open(state);
  const t = taskOf(s, task);
  if (LEVELS.indexOf(level) <= LEVELS.indexOf(t.level)) return state;
  const quest = questOf(s, t.quest);
  const wasFinished = isFinished(t);
  t.level = level;
  for (const lane of lanesFor(level, quest)) {
    if (!t.lanes[lane]) t.lanes[lane] = emptyLane();
    else if (CHECKS.includes(lane)) checkAgain(t, lane);
  }
  if (wasFinished) openAgain(s, quest, t, `${label(t)} turned out to be ${level}`);
  return s;
}
function checkAgain(t, lane) {
  if (isBusy(t.lanes[lane])) t.lanes[lane].again = true;
  else t.lanes[lane] = emptyLane();
}

// ---- The two lists: every changed file, every case ----

/** Puts a finished task back in line behind those at work, and its side quest with it. */
function openAgain(s, quest, t, why) {
  if (t) t.begun = ++s.seq;
  if (quest.turn !== null) quest.turn = ++s.seq;
  quest.reopened = { why: flat(why) };
  quest.locked = null;
  quest.delivered = null;
}

/**
 * Opens a side quest again: what was found by the person, or a check that has to be done once more. `fix` also asks for
 * a builder, and gives the steps and the journey their fix rounds back. It starts with `task`, else with the step that is not finished
 * (the one that failed), else with the last one.
 */
export function reopen(state, { quest: id, why, task = null, fix = false }) {
  const s = open(state);
  const quest = questOf(s, id);
  const mine = tasksOf(s, quest);
  const named = task === null ? null : mine.find((x) => x.id === String(task)) ?? fail(`Step ${task} is not in "${quest.name}".`);
  const first = named ?? mine.find((x) => !isFinished(x)) ?? mine.at(-1);
  const t = isFinished(first) ? first : null; // one that is not finished gets its check anyway
  if (t && fix) toBuilder(t);
  else if (t) for (const lane of CHECKS) if (t.lanes[lane]) t.lanes[lane] = emptyLane();
  openAgain(s, quest, t, why);
  if (fix) {
    for (const x of mine) x.rounds = 0;
    for (const c of s.cases) if ([quest.id, null].includes(c.quest) && c.result) c.old = true;
    for (const c of s.cases) if (c.quest === null) Object.assign(c, { rounds: 0, stopped: null });
  }
  quest.stopped = null;
  return s;
}

/** The side quest cannot go on. Agents at work finish their step; those that build on it wait, the others go on. */
export function stopSideQuest(state, { quest, why }) {
  if (!isText(why)) fail('Say why it stops: the report shows it.');
  const s = open(state);
  Object.assign(questOf(s, quest), { stopped: { why: flat(why) }, locked: null });
  return s;
}

/**
 * Files changed in a commit, as git says. `repo` is the main folder of the repo, also for work in a worktree. A file
 * belongs to every side quest that has it in its plan or changed it; `quest` gives one to a file nobody has. What was
 * checked or tested before counts as old, and a finished side quest opens again. Telling it twice changes nothing.
 * `by` is null when nobody knows who made it, as for work an agent left behind.
 * Give only files whose content is new: a merge that brings in checked content under another commit is no change.
 * `gone` are commits that git does not have any more: they are taken out of the rows of these files.
 */
export function recordChange(state, { task = null, quest = null, by = null, commit, repo, files, gone = [] }) {
  const s = open(state);
  const changer = task === null ? null : taskOf(s, task);
  const at = needCommit(commit);
  let news = false;
  for (const file of files) {
    const place = placeIn(s, repo, file);
    let row = rowOf(s, place);
    if (!row) s.files.push(row = { repo: place.repo, path: place.name, quests: [], tasks: [], by: [], commits: [], check: null });
    const owners = [...s.tasks.filter((t) => t === changer || t.owns.some((o) => within(place, o))).map((t) => t.quest), ...(quest === null ? [] : [questOf(s, quest).id])];
    const lost = row.commits.some((c) => gone.includes(c));
    row.commits = row.commits.filter((c) => !gone.includes(c));
    if (!lost && row.commits.includes(at) && owners.every((id) => row.quests.includes(id))) continue;
    news = true;
    add(row.quests, ...owners);
    if (changer) add(row.tasks, changer.id);
    if (isText(by)) add(row.by, by);
    add(row.commits, at);
    const stands = (result) => result.commit === at && result.by !== by;
    if (row.check && !stands(row.check)) row.check = null;
    // The journey is about what is finished: the first work of a side quest reaches it when that one finishes.
    const inJourney = !row.quests.length || row.quests.some((id) => questOf(s, id).once);
    for (const c of s.cases) if (c.result && !stands(c) && (c.quest === null ? inJourney : row.quests.includes(c.quest))) c.old = true;
    for (const q of row.quests.map((id) => questOf(s, id)).filter((x) => x.locked && missing(s, x.id).length)) {
      const mine = tasksOf(s, q);
      const t = mine.findLast((x) => x.owns.some((o) => within(place, o)) || row.tasks.includes(x.id)) ?? mine.at(-1);
      for (const lane of CHECKS) if (t.lanes[lane]) checkAgain(t, lane);
      openAgain(s, q, t, `${row.path} changed after it was finished`);
    }
  }
  return news ? s : state;
}
const rowOf = (state, place) => state.files.find((f) => f.repo === place.repo && spell(f.path, state.fold) === place.path);

/** Throws when a result for `commit` says nothing about `rows` any more. `behind` are the files changed since, null when git cannot tell. */
function mustBeCurrent(state, rows, commit, behind) {
  if (behind === null || behind === undefined) fail(`git cannot compare ${commit} with the newest commit, so nobody knows whether it still counts. Test the newest one.`);
  const since = new Set(behind.map((f) => spell(path.posix.normalize(f), state.fold)));
  const old = rows.find((f) => since.has(spell(f.path, state.fold)));
  if (old) fail(`${commit} is older code: ${old.path} changed since. Test the newest commit.`);
}
function mustBeSomebodyElse(rows, by, tasks = []) {
  if (!isText(by)) fail('It does not say who checked.');
  const own = rows.find((f) => f.by.includes(by));
  if (own) fail(`@${by} changed ${own.path}: somebody else has to check it.`);
  const built = tasks.find((t) => t.hands[by] === 'builder');
  if (built) fail(`@${by} built ${label(built)}: somebody else has to test it.`);
}

/** The files a tester's result about a step is about: those it has or changed, and those of its side quest that no step has. */
export function filesOfStep(state, id) {
  const t = taskOf(whole(state), id);
  const has = (x, f) => f.tasks.includes(x.id) || x.owns.some((o) => within(placeOfFile(state, f), o));
  return state.files.filter((f) => has(t, f) || (f.quests.includes(t.quest) && !state.tasks.some((x) => has(x, f))));
}

/** The side quests whose plan has this file, as ids. */
export const plannedBy = (state, repo, file) => {
  const place = placeIn(whole(state), repo, file);
  return [...new Set(state.tasks.filter((t) => t.owns.some((o) => within(place, o))).map((t) => t.quest))];
};

/** Somebody read these files at this commit and found nothing left to fix. */
export function recordCheck(state, { by, commit, repo, files, behind }) {
  const s = open(state);
  const at = needCommit(commit);
  const rows = files.map((file) => rowOf(s, placeIn(s, repo, file)) ?? fail(`${file} is not on the list of changed files.`));
  // Who made a change is not always recorded: the builders of the steps these files belong to do not count either.
  mustBeSomebodyElse(rows, by, s.tasks.filter((t) => rows.some((f) => f.tasks.includes(t.id) || t.owns.some((o) => within(placeOfFile(s, f), o)))));
  mustBeCurrent(s, rows, at, behind);
  for (const row of rows) row.check = { by, commit: at };
  return s;
}

/**
 * The result of one case: `pass` or `fail`, by somebody who built none of it. `why` says what does not work, and `task`
 * which step has to fix it. A failed case opens its side quest for a fix. A failed journey opens the one that began last,
 * at most FIX_ROUNDS times until it passes again. When a side quest stopped, the tester has to say what it is: a finished
 * step (`task`), or the side quest that stopped (`cause`). With `cause`, or when the rounds are used up, the journey itself
 * is recorded as stopped: the report may go out, and says what does not work.
 */
export function recordCase(state, { id, result, commit, by, behind, why = '', task = null, cause = null }) {
  const s = open(state);
  const c = s.cases.find((x) => x.id === id) ?? fail(`There is no case "${id}".`);
  if (result !== 'pass' && result !== 'fail') fail('A case ends with "pass" or "fail".');
  const at = needCommit(commit);
  const quest = c.quest === null ? null : questOf(s, c.quest);
  const t = task === null ? null : taskOf(s, task);
  if (t && quest && t.quest !== quest.id) fail(`${label(t)} is not in "${quest.name}".`);
  if (cause !== null && quest) fail('`cause` is only for the journey.');
  if (cause !== null && !stoppedBefore(s, questOf(s, cause))) fail(`"${questOf(s, cause).name}" did not stop, so it is not the cause.`);
  if (t && !quest && !questOf(s, t.quest).locked) fail(`"${questOf(s, t.quest).name}" is not finished, so ${label(t)} is open already. Leave \`task\` out.`);
  const rows = quest ? filesOf(s, quest) : s.files;
  mustBeSomebodyElse(rows, by, quest ? tasksOf(s, quest) : s.tasks);
  mustBeCurrent(s, rows, at, behind);
  Object.assign(c, { result, commit: at, by, why: result === 'fail' ? flat(why) || 'no reason given' : null, old: false, stopped: null });
  if (quest) fixFailedCase(s, quest, t);
  else if (result === 'fail') fixJourney(s, c, t, cause);
  else c.rounds = 0;
  return s;
}
function fixJourney(s, c, task, cause) {
  const gone = cause === null ? s.quests.find((q) => stoppedBefore(s, q) && !q.locked) : questOf(s, cause);
  const last = s.quests.filter((q) => q.locked).sort((a, b) => a.turn - b.turn).at(-1);
  if (c.rounds >= FIX_ROUNDS || cause !== null) {
    c.stopped = { why: `${caseLack(c)}${gone ? `. "${gone.name}" stopped` : ''}${c.rounds ? `. ${c.rounds} fix rounds did not help` : ''}` };
    return;
  }
  if (!task && gone) fail(`"${gone.name}" stopped, so nobody can tell from the lists what the journey needs. Record it again and name the step that has to fix it (\`task\`), or say that the side quest that stopped is the cause (\`cause\` "${gone.id}").`);
  const t = task ?? (last && tasksOf(s, last).at(-1));
  if (!t) return; // nothing is finished yet: the steps to come may be what it needs
  c.rounds++;
  openAgain(s, questOf(s, t.quest), t, caseLack(c));
  toBuilder(t);
}

/** A case found on the way. Cases are never taken off the list. */
export function addCase(state, { quest: id, text }) {
  if (!isText(text)) fail('Say what has to work.');
  const s = open(state);
  const quest = questOf(s, id);
  s.cases.push(newCase(`${id}.${s.cases.filter((c) => c.quest === id).length + 1}`, id, flat(text)));
  return quest.locked ? reopen(s, { quest: id, why: `a new case: ${flat(text)}` }) : s;
}

const caseName = (c) => `the ${c.quest === null ? 'journey' : 'case'} "${flat(c.text)}"`;
function caseLack(c) {
  const name = caseName(c);
  if (!c.result) return `${name} has not been tested`;
  if (c.old) return `${name} was tested on older code (${c.commit})`;
  return c.result === 'fail' && !c.stopped ? `${name} failed at ${c.commit}: ${c.why}` : null;
}

/** Everything a side quest still lacks before it is finished, one line each; empty when it may be locked. */
export function missing(state, id) {
  const quest = questOf(whole(state), id);
  return [
    ...tasksOf(state, quest).filter((t) => !isFinished(t)).map((t) => `${label(t)} still needs its ${inWords(LANES.filter((l) => t.lanes[l] && t.lanes[l].state !== 'done'))}`),
    ...filesOf(state, quest).filter((f) => !f.check).map((f) => `${shown(state, f)} has not been checked since it last changed`),
    ...state.cases.filter((c) => c.quest === id).map(caseLack).filter(Boolean),
  ];
}

/** Every commit that something was checked or tested at. For each, git has to say which files changed since. */
export function commitsToCompare(state) {
  return [...new Set([...whole(state).files.map((f) => f.check?.commit), ...state.cases.map((c) => c.commit)].filter(Boolean))];
}

/**
 * What git knows and the lists do not, for one side quest, or for everything when `id` is null; one line each, with what to
 * do. `changed` is the real change, one entry for each repo: { repo, files, since, ranges }. `files` are the files changed
 * from the first commit to the one that is finished, and `since` has, for each of commitsToCompare that this repo knows, the
 * files changed from there to the same end: { <commit>: [file] }. `ranges` has the files changed on the branches of each side
 * quest, { <id>: [file] }: a file that another one still has to record holds up only that one, and the end of the quest.
 */
function notOnLists(state, changed, id = null) {
  if (!Array.isArray(changed)) return ['the changed files are not known: git has to list them from the first commit to the last'];
  const lacks = [];
  const repos = changed.map(({ repo, files, since = {}, ranges = null }) => ({
    root: placeIn(state, repo, '.').repo,
    files: files.map((file) => placeIn(state, repo, file)),
    mine: ranges && new Set(list(ranges[id]).map((file) => placeIn(state, repo, file).path)),
    since: new Map(Object.entries(since).map(([commit, later]) => [commit, later.map((file) => placeIn(state, repo, file).path)])),
  }));
  const isMine = (questIds) => (id === null ? questIds.some((q) => questOf(state, q).locked) : questIds.includes(id));
  for (const repo of state.repos) if (!repos.some((x) => x.root === repo)) lacks.push(`${repo} is missing from the changed files: git has to list them there too`);
  for (const { files, mine } of repos) {
    for (const place of files.filter((f) => !rowOf(state, f))) {
      const planned = state.tasks.filter((t) => t.owns.some((o) => within(place, o))).map((t) => t.quest);
      if (id === null || planned.includes(id) || (mine ? mine.has(place.path) : !planned.length)) lacks.push(`${shown(state, { ...place, path: place.name })} changed, and no side quest has it on its list: record the change with its commit`);
    }
  }
  for (const f of state.files.filter((x) => x.check)) {
    const repo = repos.find((x) => x.root === f.repo);
    const inResult = repo?.files.some((x) => x.path === spell(f.path, state.fold));
    if (!isMine(f.quests) && !(id === null && inResult)) continue;
    const later = repo?.since.get(f.check.commit);
    if (!later) lacks.push(`git cannot compare ${f.check.commit} with the newest commit: check ${shown(state, f)} again there`);
    else if (later.includes(spell(f.path, state.fold))) lacks.push(`${shown(state, f)} changed after it was checked at ${f.check.commit}: record that change, and if it is recorded check the file again`);
  }
  for (const c of state.cases.filter((x) => x.result && !x.old && (x.quest === null ? id === null : isMine([x.quest])))) {
    const known = repos.filter((x) => x.since.has(c.commit));
    const later = known.flatMap(({ root, since }) => since.get(c.commit).filter((p) => c.quest === null || rowOf(state, { repo: root, path: p })?.quests.includes(c.quest)));
    if (!known.length || later.length) lacks.push(`${caseName(c)} was tested at ${c.commit}, and ${later[0] ? `${later[0]} changed since` : 'git cannot compare that with the newest commit'}: test it again`);
  }
  return lacks;
}

/** Finishes a side quest. Throws with everything that is missing, also what only git knows: `changed`, see notOnLists. */
export function lock(state, { quest: id, commit, changed }) {
  const s = open(state);
  const quest = questOf(s, id);
  if (quest.locked) return state;
  if (quest.stopped) fail(`"${quest.name}" stopped: ${flat(quest.stopped.why)}. Open it again first.`);
  const lacks = [...missing(s, id), ...notOnLists(s, changed, id)];
  if (lacks.length) fail(`"${quest.name}" is not finished:\n${lines(lacks)}`);
  Object.assign(quest, { locked: { commit: needCommit(commit) }, once: true, reopened: null });
  for (const c of s.cases) if (c.quest === null && c.result) c.old = true; // the journey is tested after each one
  return s;
}

/** The person got the proof and report of a finished separate task, in this board post. `changed`: see notOnLists. */
export function deliver(state, { quest: id, post, changed }) {
  const s = open(state);
  const quest = questOf(s, id);
  if (!quest.locked) fail(`"${quest.name}" is not finished, so there is nothing to deliver.`);
  const lacks = notOnLists(s, changed, id);
  if (lacks.length) fail(`"${quest.name}" is not as it was when it was finished:\n${lines(lacks)}`);
  quest.delivered = { post };
  return s;
}
const undelivered = (state) => (state.kind === 'tasks' ? state.quests.filter((q) => q.locked && !q.delivered) : []);

/**
 * Whether the quest may end: { ok, missing, stopped }. `stopped` is what the report lists under "Needs you": side quests,
 * and the journey (id "journey") when it does not work. `changed`: see notOnLists.
 */
export function mayFinish(state, { changed }) {
  const lacks = [];
  const stopped = [];
  for (const q of whole(state).quests) {
    const root = q.locked ? null : stoppedBefore(state, q);
    if (root) stopped.push({ id: q.id, name: q.name, why: root === q ? q.stopped.why : `it waits for "${root.name}", which stopped` });
    const own = root ? [] : missing(state, q.id);
    if (!root && !q.locked && !own.length) own.push('it is ready and has not been finished yet');
    lacks.push(...own.map((l) => `"${q.name}": ${l}`));
  }
  lacks.push(...undelivered(state).map((q) => `"${q.name}" is finished, and the person has not got its report`));
  for (const t of state.tasks.filter(busyLane)) lacks.push(`@${t.lanes[busyLane(t)].agent} is still at work on ${label(t)}`);
  lacks.push(...state.files.filter((f) => !f.quests.length).map((f) => `${shown(state, f)} belongs to no side quest: give it to one`));
  lacks.push(...notOnLists(state, changed));
  for (const { repo, files } of list(changed)) {
    for (const file of files) {
      const row = rowOf(state, placeIn(state, repo, file));
      if (row?.quests.length && !row.check && row.quests.every((id) => stopped.some((x) => x.id === id))) lacks.push(`${shown(state, row)} has not been checked since it last changed, and its side quest stopped: take that work out, or let somebody who did not build it check it`);
    }
  }
  if (state.quests.some((q) => q.locked)) {
    for (const c of state.cases.filter((x) => x.quest === null)) {
      if (caseLack(c)) lacks.push(caseLack(c));
      else if (c.stopped) stopped.push({ id: c.id, name: c.text, why: c.stopped.why });
    }
  }
  return { ok: !lacks.length, missing: [...new Set(lacks)], stopped };
}

// ---- Pause ----
// { you, quota, sideQuests: { <id>: { at } }, passed, runsFrom }: each cause by itself, so ending one leaves the others.
// It works for every quest, with or without side quests.

const noPause = () => ({ you: null, quota: null, sideQuests: {}, passed: [], runsFrom: 0 });

/** Who paused this side quest, itself or with the whole quest: "you", "quota" or null. Without an id: the whole quest. */
export function pausedBy(pause, id = null) {
  if (pause && !isObject(pause.sideQuests)) throw damaged('The saved pause is damaged: "sideQuests" is missing.');
  if (pause?.quota) return 'quota';
  return pause?.you || (id !== null && pause?.sideQuests[id]) ? 'you' : null;
}
const savedPause = (saved) => { pausedBy(saved); return saved ? copy(saved) : noPause(); };
const onlyThePerson = (by) => { if (by !== 'you') fail('Only the person pauses and resumes.'); };

/** The person pauses the whole quest, or one side quest. `by` is the caller's own fact, never what an agent says. */
export function pause(saved, { by, sideQuest = null, at }) {
  onlyThePerson(by);
  const p = savedPause(saved);
  if (sideQuest === null) p.you ??= { at };
  else p.sideQuests[sideQuest] ??= { at };
  return p;
}

/**
 * The person resumes what they see. For the whole quest `seen` is what their screen said, "you" or "quota": a quota
 * pause that came in the same moment stays, and shows itself next. After a quota pause what is left of that window is theirs to spend.
 */
export function resume(saved, { by, sideQuest = null, seen }) {
  onlyThePerson(by);
  const p = savedPause(saved);
  if (sideQuest !== null) { delete p.sideQuests[sideQuest]; return p; }
  if (seen !== 'you' && seen !== 'quota') fail('Say which pause was on the screen: `seen` is "you" or "quota".');
  p.you = null;
  if (seen === 'quota' && p.quota) {
    p.passed = [...list(p.passed).filter((x) => !p.quota.over.some((o) => o.key === x.key)), ...p.quota.over];
    if (p.quota.over.some((o) => o.key === 'runs')) p.runsFrom = p.quota.runs;
    p.quota = null;
  }
  return p;
}

/** The quest pauses itself at its quota limit. `over` is checkQuota's (empty changes nothing), `runs` the agent runs so far. */
export function quotaPause(saved, { over, runs, at }) {
  if (!over.length) return saved;
  const p = savedPause(saved);
  const back = over.map((o) => o.until);
  p.quota ??= { at, why: over.map((o) => o.why).join('; '), until: back.every(Number.isFinite) ? Math.max(...back) : null, runs, over: over.map(({ key, until }) => ({ key, until })) };
  return p;
}

/** Everybody the side quests know: { name, quest, busy } and the coordinators. */
export function agentsOf(state) {
  const all = new Map();
  const know = (name, quest, busy) => { if (busy || !all.has(name)) all.set(name, { name, quest, busy }); };
  for (const t of whole(state).tasks) {
    for (const lane of Object.values(t.lanes).filter((l) => l.agent)) know(lane.agent, t.quest, lane.state === 'running');
    for (const name of Object.keys(t.hands)) know(name, t.quest, false); // also one whose lane was emptied for a fix
  }
  return [...all.values(), ...state.quests.filter((q) => q.coordinator).map((q) => ({ name: q.coordinator, quest: q.id, busy: false, coordinator: true }))];
}

/**
 * Everybody of the quest, each once: { name, quest, busy, coordinator?, typing?, extra?, waits? }. Pause, the limit and the
 * Hall all count from this list. `members` are { name, step, lane, busy, typing, waits }, and { coordinator, unknown } when
 * the lists cannot be read: then only its role says who coordinates, and nobody's side quest is known. The lists know who
 * has a lane; anyone else is `extra`: whoever tries the cases of a side quest belongs to it by the step it was started for,
 * a tester of the whole to none. `typing` is a coordinator at work, who takes no place but may still be finishing.
 */
export function everybody(state, members) {
  const all = new Map((state ? agentsOf(state) : []).map((a) => [a.name, a]));
  for (const { name, step, lane, coordinator, unknown, busy = false, typing = false, waits = false } of members) {
    const known = all.get(name);
    const quest = state?.tasks.find((t) => t.id === step)?.quest ?? known?.quest ?? null; // the newest start counts
    if (known?.coordinator || (!state && coordinator)) all.set(name, { name, quest: known?.quest ?? null, busy: false, coordinator: true, typing, ...(unknown ? { unknown } : {}) });
    else if (known && (lane || known.busy)) all.set(name, { ...known, quest });
    else all.set(name, { name, quest, busy, extra: true, ...(waits ? { waits } : {}), ...(unknown ? { unknown } : {}) });
  }
  return [...all.values()];
}

/**
 * Whether a post waits instead of waking `to`. The post itself is always saved, so Resume wakes everyone who has unread
 * ones. Whoever is finishing a step gets answers, a coordinator is awake as long as somebody in its side quest is, and
 * the person always gets through. An agent whose side quest is not known may be in the paused one, so its posts wait too.
 */
export function holdsWake(saved, agents, { to, fromPerson = false }) {
  const a = agents.find((x) => x.name === to);
  if (fromPerson || a?.busy) return false;
  if (!pausedBy(saved, a?.quest ?? null)) return Boolean(a?.unknown && Object.keys(saved?.sideQuests ?? {}).length);
  const boss = !a || a.coordinator;
  return !(boss && agents.some((x) => x.busy && (!a || x.quest === a.quest)));
}

// ---- The quota limit ----

/** The plan's "## Quota limit": { leave, runs, problems }, null without it. `leave` is a percentage, `runs` a number of agent runs. */
export function readQuotaLimit(text) {
  const found = listUnder(text, 'quota limit');
  if (!found) return null;
  const limit = { leave: null, runs: null, problems: [] };
  for (const { text: line } of found) {
    const leave = /^leave\s*:\s*(\d{1,2})\s*%/i.exec(line)?.[1];
    const runs = /^agent runs\s*:\s*(\d{1,4})\b/i.exec(line)?.[1];
    if (Number(leave) > 0) limit.leave = Number(leave);
    else if (Number(runs) > 0) limit.runs = Number(runs);
    else limit.problems.push(`"${flat(line).slice(0, 80)}" in "## Quota limit" is not readable: write "- leave: 30%" (1 to 99), "- agent runs: 40", or both`);
  }
  if (!found.length) limit.problems.push('"## Quota limit" is empty: write "- leave: 30%" or "- agent runs: 40"');
  return limit;
}

const unshown = (providers) => Object.keys(providers).filter((name) => !providers[name].shown);

/** What is wrong with the limit for the providers this quest uses: { <provider>: { shown, windows } }. */
export function limitProblems(limit, providers) {
  if (!limit?.leave || limit.runs) return [];
  return unshown(providers).map((name) => `${name} does not show how much quota is left, so "leave" cannot hold for it: also write "- agent runs: <number>" in "## Quota limit"`);
}

/**
 * Where the quest stands against its limit: { over, left, wait }. `over` are the limits reached, each { key, why, until }:
 * then the quest pauses itself. `left` are the agent runs that remain, null when they do not count. `wait` says why
 * nobody can start although nothing is reached: the number the limit is about is not shown just now.
 * A window has { id, name, usedPercent, resetsAt }; give only those that count for the models this quest uses.
 */
export function checkQuota(limit, { providers = {}, runs = 0, at, pause: saved = null }) {
  const answer = { over: [], left: null, wait: null };
  if (!limit) return answer;
  // shortcut: a window without a time to come back stays passed for the rest of the quest; save the reset when a provider has none.
  const passed = (key) => list(saved?.passed).some((p) => p.key === key && !(Number.isFinite(p.until) && p.until <= at));
  const dark = unshown(providers);
  if (limit.leave) {
    for (const [name, { shown, windows }] of Object.entries(providers)) {
      for (const w of shown ? windows : []) {
        const left = Math.max(0, 100 - w.usedPercent);
        const key = `${name}:${w.id}`;
        if (left > limit.leave || (Number.isFinite(w.resetsAt) && w.resetsAt <= at) || passed(key)) continue;
        answer.over.push({ key, until: Number.isFinite(w.resetsAt) ? w.resetsAt : null, why: `${name} has ${Math.round(left)}% left of its quota (${w.name}), and the plan leaves ${limit.leave}%` });
      }
    }
    if (dark.length && !limit.runs) answer.wait = `${dark[0]} does not show how much quota is left just now, and the plan says to leave ${limit.leave}%`;
  }
  if (limit.runs && (!limit.leave || dark.length)) {
    answer.left = Math.max(0, (saved?.runsFrom ?? 0) + limit.runs - runs);
    if (!answer.left) answer.over.push({ key: 'runs', until: null, why: `the quest has used the ${limit.runs} agent runs the plan allows` });
  }
  return answer;
}

// ---- The next step, for a coordinator that knows nothing ----

const recheck = (when, lacks) => ({ do: 'recheck', text: `${when}, and this is still missing. Record what is not recorded, and let somebody who built none of it check or test the rest. What fails opens a fix by itself:\n${lines(lacks)}` });

/** What a side quest itself needs next. */
function ownStep(state, quest, now) {
  const at = (step) => ({ quest: quest.id, ...step });
  const mine = tasksOf(state, quest);
  const running = mine.filter(busyLane).map((t) => `@${t.lanes[busyLane(t)].agent} (${busyLane(t)} of ${label(t)})`);
  const wait = running.length ? ` Still at work: ${inWords(running)}.` : '';
  if (quest.locked) return at({ do: 'nothing', text: `"${quest.name}" is finished at ${quest.locked.commit}. It opens again by itself when one of its files changes.` });
  if (quest.stopped) return at({ do: 'stopped', text: `"${quest.name}" stopped: ${flat(quest.stopped.why)}. Start nobody. The report says it.${wait}` });
  const by = pausedBy(now.pause, quest.id);
  if (by) return at({ do: 'rest', text: `Paused ${by === 'quota' ? 'at the quota limit' : 'by the person'}. Start nobody; only the person resumes.${wait}` });
  const plan = schedule(state, now);
  const start = plan.start.find((x) => x.quest === quest.id);
  if (start) {
    const t = taskOf(state, start.task);
    const { lost } = t.lanes[start.lane];
    const why = lost ? ` @${lost} went away in the middle: its worktree and commits are still there, so go on from them.` : quest.reopened ? ` It opened again: ${quest.reopened.why}.` : '';
    return at({ do: 'start', task: t.id, lane: start.lane, text: `Start a ${start.lane} for ${label(t)}.${why}` });
  }
  if (running.length) return at({ do: 'wait', text: `Wait for ${inWords(running)}.` });
  const waiting = plan.wait.find((x) => x.quest === quest.id);
  if (waiting) return at({ do: 'wait', task: waiting.task, on: waiting.on ?? null, text: `${label(taskOf(state, waiting.task))}: ${waiting.why}` });
  const lacks = [...missing(state, quest.id), ...notOnLists(state, now.changed, quest.id)];
  if (lacks.length) return at(recheck('Every step has been through its lanes', lacks));
  return at({ do: 'lock', text: `Nothing is missing in "${quest.name}": finish it.` });
}

const goingOn = (state) => state.quests.filter((q) => !q.locked && !stoppedBefore(state, q));

/** Starting the coordinator of a side quest whose turn it is and that has none, or null. Not known who is awake: null. */
function coordinatorStep(state, now) {
  if (!now.live) return null;
  const q = goingOn(state).find((x) => x.coordinator && !now.live.includes(x.coordinator) && !pausedBy(now.pause, x.id) && x.after.every((id) => questOf(state, id).once));
  return q ? { do: 'coordinator', quest: q.id, text: `"${q.name}" has no coordinator at work: start @${q.coordinator}, who gets the next step from the lists.` } : null;
}

/** What the one-step tasks need, which have no coordinator, or null. */
const directStep = (state, now) => goingOn(state).filter((q) => q.direct).map((q) => ownStep(state, q, now)).find((x) => !['wait', 'rest'].includes(x.do)) ?? null;

/** A coordinator with nothing to do itself starts what is ready, so nothing waits for an orchestrator that is gone. */
function sideStep(state, quest, now) {
  const own = ownStep(state, quest, now);
  if (!['nothing', 'stopped'].includes(own.do) && !own.on) return own;
  return coordinatorStep(state, now) ?? (now.live ? directStep(state, now) : null) ?? own;
}

/**
 * The next step from the saved lists alone: { do, text, quest?, task?, lane? }. `who` is a side quest's id for its
 * coordinator, null for the orchestrator. `quest` in the answer can be another side quest: see sideStep. `now` is
 * schedule's, plus `live`: the names of the agents that are awake or resting, and `changed`: see notOnLists. "final" is
 * only the answer when mayFinish says yes.
 */
export function nextStep(state, { who = null, ...now }) {
  needPause(now);
  if (who !== null) return sideStep(state, questOf(whole(state), who), now);
  whole(state);
  if (now.approved === false) return { do: 'wait', text: 'Wait: the person has not approved the plan yet.' };
  if (pausedBy(now.pause)) return { do: 'rest', text: 'The whole quest is paused. Start nobody; only the person resumes.' };
  const coordinator = coordinatorStep(state, now);
  if (coordinator) return coordinator;
  const going = goingOn(state);
  // One that opened again is being changed: the journey is tested when it is finished once more.
  const journey = state.quests.some((q) => q.locked) && !going.some((q) => q.once) && state.cases.filter((c) => c.quest === null).map(caseLack).find(Boolean);
  if (journey) return { do: 'journey', text: `Test it on everything merged so far: ${journey}.` };
  const [ready] = undelivered(state);
  if (ready) {
    const lacks = notOnLists(state, now.changed, ready.id);
    if (lacks.length) return { ...recheck(`"${ready.name}" was finished`, lacks), quest: ready.id };
    return { do: 'deliver', quest: ready.id, text: `"${ready.name}" is finished: give the person its proof and report now. They accept it by itself, whatever the others do.` };
  }
  const direct = directStep(state, now);
  if (direct) return direct;
  if (going.length) return { do: 'wait', text: `Nothing for you now. Not finished yet: ${inWords(going.map((q) => `"${q.name}"`))}.` };
  const working = state.tasks.filter(busyLane).map((t) => `@${t.lanes[busyLane(t)].agent}`);
  if (working.length) return { do: 'wait', text: `Wait for ${inWords(working)}: they finish what they began.` };
  const end = mayFinish(state, { changed: now.changed });
  if (!end.ok) return recheck('Every side quest is finished or stopped', end.missing);
  return { do: 'final', text: `Every side quest is finished or stopped. Have a fresh tester check the finish line on the final commit, then report.${end.stopped.length ? ` Under "Needs you":\n${lines(end.stopped.map((x) => `"${flat(x.name)}": ${flat(x.why)}`))}` : ''}` };
}

// ---- What the Hall shows ----

function housesOf(state, agents) {
  const direct = state.quests.filter((q) => q.direct).map((q) => q.id);
  return Object.fromEntries(agents.filter((a) => a.quest !== null && !direct.includes(a.quest)).map((a) => [a.name, a.quest]));
}

/**
 * The object swarm/mod/side-view.js reads: { paused?, sideQuests: [{ id, name, state, working?, needs?, waitsFor?,
 * reason?, steps?, paused? }], direct?: [name], members: { name: side quest } }, only `paused?` without side quests. What is not known is left out. `live` are the names of the agents whose terminal is
 * alive, `needs` those who wait for the person, and `agents` is everybody's list. The rest is schedule's `now`: with it,
 * `reason` also says why nobody works in a side quest that is not finished.
 * A task without a house has no tab: `direct` names those, for the count. Its agents are in the main hall, as is everyone else who is not in `members`.
 */
export function hallView(state, { agents = everybody(state, []), pause: saved = null, live = null, needs = [], ...now } = {}) {
  const plan = state ? schedule(state, { ...now, pause: null }) : null; // a pause has its own words
  const busy = agents.filter((a) => a.busy && live?.includes(a.name));
  const finishing = (mine) => agents.filter((a) => (busy.includes(a) || a.typing) && mine(a)).map((a) => a.name);
  const shownPause = (by, names, until) => ({ by, ...(live ? { finishing: names } : {}), ...(Number.isFinite(until) ? { until } : {}) });
  const whole = pausedBy(saved), direct = (state?.quests ?? []).filter((q) => q.direct).map((q) => q.name);
  return {
    ...(whole ? { paused: shownPause(whole, finishing(() => true), whole === 'quota' ? saved.quota.until : null) } : {}),
    ...(state ? { sideQuests: state.quests.filter((q) => !q.direct).map((q) => {
      const mine = tasksOf(state, q);
      const working = busy.filter((a) => a.quest === q.id).map((a) => a.name);
      const asking = needs.filter((name) => agents.some((a) => a.name === name && a.quest === q.id));
      const open = mine.filter((t) => !isFinished(t));
      const waits = mine.some(busyLane) || plan.start.some((x) => x.quest === q.id) ? [] : plan.wait.filter((x) => x.quest === q.id);
      const waitsFor = waits.length && waits.every((x) => x.on) ? waits[0].on : null;
      const now = q.locked ? 'done' : q.stopped ? 'stopped' : asking.length ? 'needs' : waits.length || q.turn === null ? 'waiting' : 'working';
      const reason = { stopped: q.stopped?.why, waiting: waits[0]?.why, working: open.length ? null : missing(state, q.id)[0] }[now];
      return {
        id: q.id,
        name: q.name,
        state: now,
        ...(live ? { working: working.length } : {}),
        ...(asking.length ? { needs: asking } : {}),
        ...(now === 'waiting' && waitsFor ? { waitsFor } : {}),
        ...(reason ? { reason } : {}),
        ...(mine.length ? { steps: { done: mine.length - open.length, total: mine.length } } : {}),
        ...(saved?.sideQuests[q.id] ? { paused: shownPause('you', finishing((a) => a.quest === q.id)) } : {}),
      };
    }), ...(direct.length ? { direct } : {}), members: housesOf(state, agents) } : {}),
  };
}
