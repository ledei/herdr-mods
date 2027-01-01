// Quest approval gate: stages and the Council's plan check.
import os from 'node:os';
import path from 'node:path';

export const STAGES = ['summons', 'archive', 'council', 'forge', 'keep'];
export const MAX_PARALLEL = 12;

// No stage means a quest that predates the gate: it runs as a forge.
export const stageOf = (plan) => plan?.stage ?? 'forge';
export const beforeApproval = (plan) => ['summons', 'archive', 'council'].includes(stageOf(plan));

/** Posts one agent may send to teammates in one Council round (or before one opens); the sign-off is always allowed. */
export const COUNCIL_POSTS = 4;
/** The open chat, for quests made since rules 2: the limits, the alarm and the brief. */
export const newChat = (plan) => plan?.rules >= 2;
export const CHAT_POSTS = 10;
export const CHAT_WORDS = 80;
/** Whether `post` counts there: its author named a member, or nobody. To the coordinator alone, and answers about a version, are free. */
export const countsInChat = (post, members) => {
  const named = post.to?.filter((n) => n !== post.from) ?? [];
  return !post.version && (Boolean(post.unnamed) || !named.length || named.some((n) => members?.[n]));
};
/** While its Council is open: posts reach everyone and wait for a turn to end, and challengers' findings are held. */
export const openChat = (plan) => newChat(plan) && beforeApproval(plan) && plan.council?.round?.members?.length > 1;
/** Everyone in the open chat: the members that run and are not left out (councilRound's test), challengers too. */
export const inChat = (plan, members) => Object.keys(members ?? {}).filter((n) => members[n].status !== 'killed' && !(members[n].briefSeq <= plan.council?.round?.without?.[n]));
/** A challenger has answered once it has posted findings (also none) or a sign-off since its brief. */
export const hasAnswered = (name, member, posts) => posts.some((p) => p.from === name && p.seq > (member?.briefSeq ?? 0) && (Boolean(p.findings) || p.kind === 'done'));
/** A challenger that has not answered neither gets nor reads another challenger's post, so it looks with its own eyes. */
export const unseenBy = (reader, post, members, posts) => post.from !== reader && isChallenger(members?.[reader]?.role) && isChallenger(members?.[post.from]?.role) && !hasAnswered(reader, members[reader], posts);
/** A post whose author named the coordinator and nobody else: it is not counted against CHAT_POSTS. */
export const toCoordinatorOnly = (post) => !post.unnamed && post.to.includes('coordinator') && post.to.every((n) => n === 'coordinator' || n === post.from);
/** Looks for what is wrong in a finished plan: it found nothing for the Council, so it has no seat there. */
export const isChallenger = (role) => /^challenger\b/i.test(String(role ?? '').trim());
const QUOTE_WORDS = 3;
const OWN_WORDS = 8;

/** What counts as taking part, in the words agents read. namesFinding checks it. */
export const NAMING_RULE = `write #<number> "<words quoted from that post>", at least ${QUOTE_WORDS} words of a teammate's finding, then your question, objection or addition in at least ${OWN_WORDS} words of your own, sent to that teammate`;

const wordsOf = (text) => String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * True when `post` takes up a named finding: it gives the number of an earlier post by a teammate it is sent to, quotes
 * words that really are in it, and adds words of its own. A script cannot judge whether the point is good; it can tell
 * that one was made about something the teammate said, which "looks good" is not.
 */
export function namesFinding(post, posts, team) {
  const text = String(post.text ?? '');
  const parts = text.split(/["\u201c\u201d]/);
  const quotes = parts.map(wordsOf).map((words, i) => (i > 0 && words.length >= QUOTE_WORDS ? ` ${words.join(' ')} ` : null));
  // Every number and every quote once: this runs for each post of the round while the quest is locked.
  const numbers = new Set([...text.matchAll(/#(\d+)/g)].map(([, number]) => Number(number)));
  return posts.some((found) => {
    if (!numbers.has(found.seq) || found.seq >= (post.seq ?? Infinity)) return false;
    if (found.from === post.from || !team.includes(found.from) || !post.to?.includes(found.from)) return false;
    const source = ` ${wordsOf(found.text).join(' ')} `;
    const real = new Set([...new Set(quotes)].filter((q) => q && source.includes(q)));
    if (!real.size) return false;
    const own = parts.filter((_, i) => !real.has(quotes[i]));
    return wordsOf(own.join(' ').replace(/[#@][\w-]+/g, ' ')).length >= OWN_WORDS;
  });
}

/** How a sign-off says what is still open, in the words agents read. disputesIn checks it. */
export const DISPUTED_RULE = 'a line of its own that starts with "Disputed:". Write "Disputed: none", or "Disputed: <what, with @name, and your view>"';

// Line by line and with simple patterns: agents write this text, and it is read while the quest is locked.
const DISPUTED = /^[\s>*+_\u2022-]*(?:\d+[.)][\s*_]*)?disputed[ \t*_]*:(.*)$/i;
const undress = (text) => text.replace(/^[\s*_]+/, '').trim();
const bare = (text) => text.replace(/^[\s*_`"'()[\]\u201c\u201d]+|[\s*_`"'()[\].!\u201c\u201d]+$/g, '');
const isNone = (text) => text.length < 40 && /^(none|nothing|no|n\/?a|[-\u2013\u2014]+)$/i.test(bare(text));

/**
 * What a text says is still disputed: null without a "Disputed:" line, [] when every such line says none, else the rest
 * of each line that does not (or the list line under it). Only a bare "none" is none: "none, except the lock" is a dispute.
 */
export function disputesIn(text) {
  const lines = String(text ?? '').split('\n');
  const said = lines.map((line, i) => {
    const rest = DISPUTED.exec(line.trimEnd())?.[1];
    if (rest === undefined) return '';
    return undress(rest) || undress(/^\s*[>*-]\s+(.*)$/.exec(lines[i + 1] ?? '')?.[1] ?? '');
  }).filter(Boolean);
  return said.length ? said.filter((l) => !isNone(l)) : null;
}

/**
 * The Council round: the read-only agents discuss their findings with each other before the plan is proposed.
 * `plan.council.round` is { seq, members, without, back, cites, first, finished, out, gone }: posts after `seq` belong
 * to it, `without` maps each agent left out to the seq it was left out at, `back` names those swarm_switch gave their seat back, and `first`
 * is the seq the first round opened at: a dispute stays open across rounds until its author's latest sign-off drops it. An agent is finished once it has taken up a teammate's finding
 * (see namesFinding) and then signed off with kind "done"; nothing posted later undoes that. Fewer than two seats need
 * no round. A round without `cites` was opened before that rule: any post to a teammate counts there.
 * An agent whose spawn brief is newer than either seq counts as new, even under a name used before.
 * `finished`, `out` and `gone` are for whoever joins later (see noteFinished and heldBefore): `out` maps a member to the seq
 * it was first left out at, and a later agent of its name never changes that.
 */
export function councilRound(plan, members, posts) {
  const round = plan?.council?.round ?? null;
  // Members spawned before briefSeq was recorded are found by their brief on the board.
  const joined = (name) => members?.[name]?.briefSeq
    ?? posts.findLast((p) => p.channel === 'brief' && p.from === 'coordinator' && p.to?.includes(name))?.seq ?? 0;
  const inRound = (name) => Boolean(round?.members.includes(name) && joined(name) <= round.seq);
  const live = Object.keys(members ?? {}).filter((n) => members[n]?.status !== 'killed' && !isChallenger(members[n]?.role));
  const seats = live.filter((n) => !(joined(n) <= round?.without?.[n]));
  const by = (name, since) => posts.filter((p) => p.from === name && p.seq > since);
  const toTeam = (name) => by(name, round?.seq ?? 0).filter((p) => p.to?.some((t) => t !== name && round?.members.includes(t)));
  const signOffs = (name) => by(name, round.seq).filter((p) => p.kind === 'done');
  const met = seats.every((n) => inRound(n));
  const silent = seats.filter((n) => inRound(n) && !toTeam(n).some((p) => !round.cites || namesFinding(p, posts, round.members)));
  const unsigned = seats.filter((n) => inRound(n) && !signOffs(n).length);
  const owes = (n) => silent.includes(n) || unsigned.includes(n);
  const first = round?.first ?? (round?.cites ? round.seq : Infinity);
  const disputes = {};
  for (const p of posts) {
    const open = p.seq > first && p.kind === 'done' && p.from !== 'coordinator' ? disputesIn(p.text) : null;
    if (open?.length) disputes[p.from] = open;
    else if (open) delete disputes[p.from];
  }
  return {
    live,
    seats,
    needed: seats.length > 1,
    met,
    // Nobody was spawned since the round opened, so it can go on.
    current: Boolean(round) && seats.every((n) => joined(n) <= round.seq),
    // Left out and back since: they can join it as it is. One that had finished before it was left out owes nothing.
    returning: round ? seats.filter((n) => (inRound(n) ? round.back?.includes(n) && owes(n) : joined(n) <= round.seq)) : [],
    unreported: seats.filter((n) => !by(n, joined(n)).some((p) => p.kind !== 'blocked')),
    silent,
    unsigned,
    // What is still open, by who said so in their latest sign-off: { name: [dispute] }.
    disputes,
    sentToTeam: (name) => by(name, Math.max(round?.seq ?? 0, joined(name)))
      .filter((p) => (newChat(plan) ? countsInChat(p, members) : p.to?.some((t) => t !== name && members?.[t]))).length,
  };
}

/**
 * The round with who has finished it by now: `finished` maps a member to the seq of the post it was saved with, for good.
 * Only members: councilRound calls nobody silent who is not in the round.
 * `gone` maps a member to the brief that gave its name to a new agent: what that one says is no word of the member.
 * Only a round that opened with `finished` gets notes: an older one counts as not held for whoever joins later.
 */
export function noteFinished(round, members, posts) {
  if (!round?.finished) return round;
  const own = posts.filter((p) => !(p.seq > round.gone?.[p.from]));
  const { seats, silent, unsigned } = councilRound({ council: { round: { ...round, without: {} } } }, members, own);
  const done = seats.filter((n) => round.members.includes(n) && members[n].briefSeq <= round.seq && !silent.includes(n) && !unsigned.includes(n));
  return { ...round, finished: { ...Object.fromEntries(done.map((n) => [n, posts.at(-1).seq])), ...round.finished } };
}

/**
 * Whether the last round was held when somebody joined at `seq`: everyone of it had finished or was left out by then,
 * two or more had finished, and one of those is still the same agent and alive.
 */
export function heldBefore(plan, members, seq) {
  const { seq: opened, members: all = [], finished = {}, out = {} } = plan?.council?.round ?? {};
  const held = all.filter((n) => finished[n] < seq);
  return held.length > 1 && all.every((n) => finished[n] < seq || out[n] < seq)
    && held.some((n) => members[n]?.briefSeq <= opened && members[n].status !== 'killed');
}

export const HEAD = /^#{2,4}\s+(?:step\s*)?(\d+)\s*[.):\-]?\s*(.*)$/i;
const FIELD = /^\s*(?:[-*]\s*)?\**\s*(owner|owns|done check|done|after)\s*\**\s*:\s*\**\s*(.*?)\s*$/i;
const clean = (s) => String(s).toLowerCase().replace(/^step\s*/, '').replace(/[`*]/g, '').trim();
const dir = (p) => p.replace(/\/\*\*?$|\/+$/g, '');
const unquote = (s) => s.replace(/^(["'`])(.*)\1$/, '$2').trim();
export const FENCE = /^\s*(```|~~~)/;

/** The text under every heading of the plan that starts with `title`, without trailing spaces; null when there is none. Code blocks belong to it, headings inside them do not count. */
export function section(text, title) {
  let found = null;
  let level = 0;
  let fence = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trimEnd();
    const mark = FENCE.exec(line)?.[1];
    const heading = fence || mark ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; }
    if (heading && heading[2].toLowerCase().startsWith(title.toLowerCase())) { found ??= []; level = heading[1].length; continue; }
    if (heading && (heading[1].length <= level || HEAD.test(line))) level = 0; // a step is never part of the section above it
    if (level) found.push(line);
  }
  return found && found.join('\n').trim();
}

export function parseSteps(text) {
  const steps = [];
  let cur = null;
  let fence = null; // a step header or field inside a fenced code block is an example, not a step
  for (const line of String(text ?? '').split('\n')) {
    const f0 = FENCE.exec(line);
    if (f0) { if (!fence) fence = f0[1]; else if (f0[1] === fence) fence = null; continue; }
    if (fence) continue;
    const h = HEAD.exec(line);
    if (h) { cur = { id: h[1], title: h[2].trim(), owner: '', owns: [], done: '', after: [] }; steps.push(cur); continue; }
    if (/^#{1,4}\s/.test(line)) { cur = null; continue; }
    const f = cur && FIELD.exec(line);
    if (!f) continue;
    const key = f[1].toLowerCase();
    const list = f[2].split(/[,;]/).map((x) => unquote(x.trim().replace(/^\*\*|\*\*$/g, '').trim()).replace(/`/g, '').trim()).filter(Boolean); // keep glob stars, drop **bold** and quotes
    if (key === 'owner') cur.owner = f[2].replace(/[`*@]/g, '').trim();
    else if (key === 'owns') cur.owns = list.map(dir);
    else if (key === 'after') cur.after = list;
    else cur.done = f[2].trim();
  }
  return steps;
}

// A step's short name: its title up to the first colon ("gate-core: the stage…" → "gate-core").
export const stepName = (s) => String(s.title ?? '').split(':')[0].trim() || `Step ${s.id}`;

// The plan step a worker does: its explicit `step` (number or name), else the first "STEP N" / "Step N" in its brief
// (case kept, so a fix brief's "see step 9" is no claim), else the first "(name)" naming a step. Null when none.
export function stepFor(steps, { step, brief } = {}) {
  const byId = (n) => steps.find((s) => s.id === String(n)) ?? null;
  const byName = (n) => steps.find((s) => stepName(s).toLowerCase() === String(n).trim().toLowerCase()) ?? null;
  if (step != null && String(step).trim()) {
    const v = String(step).trim().replace(/^step\s*/i, '');
    return byId(v) ?? byName(v);
  }
  const text = String(brief ?? '');
  const num = /\b(?:STEP|Step) (\d+)\b/.exec(text);
  if (num) return byId(num[1]);
  for (const m of text.matchAll(/\(([^()\s]+)\)/g)) {
    const hit = byName(m[1]);
    if (hit) return hit;
  }
  return null;
}

// One spelling per path, so the overlap check compares places, not text: a glob owns the folder before its first
// wildcard, ~/ is the home folder, an absolute path inside cwd becomes relative, macOS paths compare without case,
// surrounding quotes are dropped. "" is the whole repo.
export function normPath(p, { cwd = null, platform = process.platform, home = os.homedir() } = {}) {
  const fold = platform === 'darwin' || platform === 'win32' ? (x) => x.toLowerCase() : (x) => x;
  let s = unquote(String(p).trim()).replace(/\\/g, '/');
  if (home && (s === '~' || s.startsWith('~/'))) s = home.replace(/\\/g, '/').replace(/\/+$/, '') + s.slice(1);
  s = fold(s);
  const wild = s.search(/[*?[{]/);
  if (wild >= 0) s = s.slice(0, s.lastIndexOf('/', wild) + 1);
  if (cwd && path.posix.isAbsolute(s)) {
    const rel = path.posix.relative(fold(cwd.replace(/\\/g, '/')), s);
    if (!rel.startsWith('..')) s = rel;
  }
  s = s ? path.posix.normalize(s) : '';
  s = s.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  if (s === '.') s = '';
  return s;
}

/** The plan's "What the Council settled" section as one text (its lines) per Agreed or Disputed point; null without the section. */
function councilPoints(text) {
  let points = null;
  let level = 0;
  let fence = null;
  for (const line of String(text ?? '').split('\n')) {
    const mark = FENCE.exec(line)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; continue; }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading && /^what the council settled/i.test(heading[2])) { points ??= []; level = heading[1].length; continue; }
    if (heading && heading[1].length <= level) level = 0;
    if (!level) continue;
    if (/^[\s>*-]*(agreed|disputed)[\s*]*:/i.test(line)) points.push(line);
    else if (points.length) points[points.length - 1] += `\n${line}`;
  }
  return points;
}

function councilSectionFailures(text, { disputes = {} }) {
  const points = councilPoints(text);
  const shape = '"- Disputed: <question>. @name: <view>. @name: <view>. Settled as <choice>, because <evidence>."';
  if (!points) return [`the plan has no "## What the Council settled" section: list what was agreed, and every dispute as ${shape}, or "- Disputed: none"`];
  const disputed = points.filter((p) => /^[\s>*-]*disputed/i.test(p));
  if (!disputed.length) return [`"What the Council settled" has no Disputed line: write ${shape}, or "- Disputed: none"`];
  const real = disputed.filter((p) => disputesIn(p)?.length !== 0);
  const failures = [];
  for (const d of real) {
    const label = `the dispute "${(disputesIn(d)?.[0] ?? d).slice(0, 60)}"`;
    if (new Set(d.match(/@[a-z0-9][\w-]*/gi)).size < 2) failures.push(`${label} does not show both sides: name who holds each view (@name: <view>), or write exactly "- Disputed: none" when nothing is`);
    if (!/\bsettled as\b.+\bbecause\b/is.test(d)) failures.push(`${label} does not say what you chose: end it with "Settled as <choice>, because <evidence>"`);
  }
  for (const [name, open] of Object.entries(disputes)) {
    if (real.some((d) => new RegExp(`@${name}(?![\\w-])`, 'i').test(d))) continue;
    failures.push(`@${name} signed off with this still disputed, and the plan does not show it: "${open.join('"; "')}". Write ${shape} It is open until @${name} signs off with "Disputed: none" or the plan settles it.`);
  }
  return failures;
}

/** What the panel may not draw, so that nobody would know that they approve it. Refused in code too: then this never has to agree with the panel on what is code. */
const NOT_DRAWN = /<(?:!|\?|script|style)/i;

const overlaps = (a, b) => a === b || !a || !b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

// Returns { ok, failures, warnings }. Failures block the proposal; warnings are for the Council to raise.
// opts.cwd and opts.platform steer path normalisation (see normPath). opts.council is { disputes } after a Council
// round: the plan then has to show what was settled. opts.after(id) gives the steps that come before a step for another
// reason than its own after line: the order of the side quests.
export function checkPlanFile(text, opts = {}) {
  const failures = opts.council ? councilSectionFailures(text, opts.council) : [];
  String(text).split('\n').forEach((line, i) => {
    const what = NOT_DRAWN.exec(line)?.[0];
    if (what) failures.push(`line ${i + 1} has "${what}", and the Quest panel may hide from the person what follows it: take it out, say it in words, or write a space after the "<"`);
  });
  const warnings = [];
  const steps = parseSteps(text);
  if (!steps.length) return { ok: false, failures: [...failures, 'no steps found: write each step as "### Step N: name" with owner, owns and done lines'], warnings };
  const label = (s) => `Step ${s.id}${s.title ? ` (${s.title})` : ''}`;
  const ids = new Set();
  for (const s of steps) {
    if (ids.has(s.id)) failures.push(`Step ${s.id} appears twice: give every step its own number`);
    ids.add(s.id);
    s.places = s.owns.map((p) => normPath(p, opts));
  }
  for (const s of steps) {
    if (!s.owner) failures.push(`${label(s)} has no owner`);
    if (!s.owns.length) failures.push(`${label(s)} has no owns (the paths it may change)`);
    if (!s.done) failures.push(`${label(s)} has no done check`);
  }
  const find = (ref) => steps.find((s) => clean(ref) === s.id || clean(ref) === s.owner.toLowerCase() || clean(ref) === s.title.toLowerCase());
  const before = new Map(steps.map((s) => [s, new Set()]));
  for (const s of steps) {
    for (const id of opts.after?.(s.id) ?? []) before.get(s).add(steps.find((t) => t.id === id));
    for (const ref of s.after) {
      const t = find(ref);
      if (!t) failures.push(`${label(s)} runs after "${ref}", which is not a step`);
      else if (t === s) failures.push(`${label(s)} runs after itself`);
      else before.get(s).add(t);
    }
  }
  const reaches = (from, to, seen = new Set()) => [...before.get(from)].some((n) => n === to || (!seen.has(n) && seen.add(n) && reaches(n, to, seen)));
  for (const s of steps) if (before.get(s).size && reaches(s, s)) failures.push(`${label(s)} is in an after cycle: the steps wait for each other forever`);
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      const [a, b] = [steps[i], steps[j]];
      const k = a.places.findIndex((p) => b.places.some((q) => overlaps(p, q)));
      const hit = k >= 0 ? a.owns[k] : null;
      if (hit && !reaches(a, b) && !reaches(b, a)) failures.push(`${label(a)} and ${label(b)} both own ${hit} but neither runs after the other: add an after line`);
    }
  }
  const free = steps.filter((s) => !before.get(s).size).length;
  if (free > MAX_PARALLEL) warnings.push(`${free} independent steps but at most ${MAX_PARALLEL} workers run at once: ask the person to confirm the order`);
  return { ok: !failures.length, failures, warnings };
}
