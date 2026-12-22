// Quest approval gate: stages and the Council's plan check.
import os from 'node:os';
import path from 'node:path';

export const STAGES = ['summons', 'archive', 'council', 'forge', 'keep'];
export const MAX_PARALLEL = 5;

// No stage means a quest that predates the gate: it runs as a forge.
export const stageOf = (plan) => plan?.stage ?? 'forge';
export const beforeApproval = (plan) => ['summons', 'archive', 'council'].includes(stageOf(plan));

/** Posts one agent may send to teammates in one Council round; the sign-off to the coordinator is always allowed. */
export const COUNCIL_POSTS = 4;

/**
 * The Council round: the read-only agents discuss their findings with each other before the plan is proposed.
 * `plan.council.round` is { seq, members, without }: posts after `seq` belong to it, and `without` maps
 * each agent left out to the seq it was left out at. An agent is finished when it has
 * spoken to a teammate and its latest post is kind "done". Fewer than two seats need no round.
 * An agent whose brief is newer than either seq was spawned after it, so it counts as new even under a name used before.
 */
export function councilRound(plan, members, posts) {
  const round = plan?.council?.round ?? null;
  const joined = (name) => posts.findLast((p) => p.channel === 'brief' && p.to?.includes(name))?.seq ?? 0;
  const inRound = (name) => Boolean(round?.members.includes(name) && joined(name) <= round.seq);
  const live = Object.keys(members ?? {}).filter((n) => members[n]?.status !== 'killed');
  const seats = live.filter((n) => !(joined(n) <= round?.without?.[n]));
  const by = (name, since) => posts.filter((p) => p.from === name && p.seq > since);
  const toTeam = (name) => by(name, round?.seq ?? 0).filter((p) => p.to?.some((t) => t !== name && round?.members.includes(t)));
  const met = seats.every((n) => inRound(n));
  return {
    live,
    seats,
    needed: seats.length > 1,
    met,
    unreported: seats.filter((n) => !by(n, joined(n)).some((p) => p.kind !== 'blocked')),
    silent: met ? seats.filter((n) => !toTeam(n).length) : [],
    unsigned: met ? seats.filter((n) => by(n, round.seq).at(-1)?.kind !== 'done') : [],
    sentToTeam: (name) => toTeam(name).length,
  };
}

const HEAD = /^#{2,4}\s+(?:step\s*)?(\d+)\s*[.):\-]?\s*(.*)$/i;
const FIELD = /^\s*(?:[-*]\s*)?\**\s*(owner|owns|done check|done|after)\s*\**\s*:\s*\**\s*(.*?)\s*$/i;
const clean = (s) => String(s).toLowerCase().replace(/^step\s*/, '').replace(/[`*]/g, '').trim();
const dir = (p) => p.replace(/\/\*\*?$|\/+$/g, '');
const unquote = (s) => s.replace(/^(["'`])(.*)\1$/, '$2').trim();
const FENCE = /^\s*(```|~~~)/;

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

const overlaps = (a, b) => a === b || !a || !b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

// Returns { ok, failures, warnings }. Failures block the proposal; warnings are for the Council to raise.
// opts.cwd and opts.platform steer path normalisation (see normPath).
export function checkPlanFile(text, opts = {}) {
  const failures = [];
  const warnings = [];
  const steps = parseSteps(text);
  if (!steps.length) return { ok: false, failures: ['no steps found: write each step as "### Step N: name" with owner, owns and done lines'], warnings };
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
