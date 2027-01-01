import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { approvedPart, putBack } from './approved.mjs';
import { designsBriefLines } from './designs.mjs';
import { damaged, whole } from './side-quests.mjs';

export const SWARM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MEMBER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
export const VALID_PROVIDERS = new Set(['claude', 'agy', 'codex']);
export const VALID_WORKSPACES = new Set(['worktree', 'split', 'reviewer', 'inherit']);
export const DEFAULT_FAILOVER_ORDER = {
  agy: ['claude', 'codex'],
  claude: ['agy', 'codex'],
  codex: ['claude', 'agy'],
};

export function bypassModeFor(provider) {
  if (provider === 'claude') return 'bypassPermissions';
  if (provider === 'codex') return 'full';
  if (provider === 'agy') return 'auto';
  return null;
}

/** Picks the first installed fallback provider distinct from currentProvider and any already-tried providers. */
export function pickFallbackProvider({ currentProvider = null, availableProviders = [], failover = null, tried = [] } = {}) {
  const availableSet = new Set((Array.isArray(availableProviders) ? availableProviders : []).filter((p) => VALID_PROVIDERS.has(p)));
  const triedSet = new Set((Array.isArray(tried) ? tried : []).filter((p) => VALID_PROVIDERS.has(p)));
  const candidates = [
    ...(Array.isArray(failover) ? failover : []),
    ...(DEFAULT_FAILOVER_ORDER[currentProvider] ?? ['claude', 'agy', 'codex']),
    ...availableSet,
  ];
  for (const c of candidates) {
    if (!VALID_PROVIDERS.has(c)) continue;
    if (!availableSet.has(c)) continue;
    if (c === currentProvider || triedSet.has(c)) continue;
    return c;
  }
  return null;
}

/** Resolves active (non-killed) member names matching "all", an exact name, or a "<group>-<n>" prefix, optionally filtered by provider. */
export function resolveSwitchTargets(membersObj = {}, targetName = 'all', onlyProvider = null) {
  const raw = stripAt(targetName).toLowerCase();
  if (!raw) return [];
  const active = Object.entries(membersObj || {}).filter(([, m]) => m && m.status !== 'killed');
  let matched;
  if (raw === 'all') {
    matched = active;
  } else if (active.some(([name]) => name === raw)) {
    matched = active.filter(([name]) => name === raw);
  } else {
    const prefix = `${raw}-`;
    matched = active.filter(([name]) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)));
  }
  if (onlyProvider) matched = matched.filter(([, m]) => m.provider === onlyProvider);
  return matched.map(([name]) => name);
}

export function defaultAppHome() {
  return process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');
}

export function swarmBaseDir(appHome = defaultAppHome()) {
  return path.join(path.resolve(appHome), 'data', 'herdr-swarm');
}

export function swarmIndexPath(appHome = defaultAppHome()) {
  return path.join(swarmBaseDir(appHome), 'index.json');
}

export function sanitizeSwarmId(raw) {
  const s = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
  return s || 'swarm';
}

export function assertValidSwarmId(id) {
  if (typeof id !== 'string' || !SWARM_ID_RE.test(id)) {
    throw new Error(`Invalid swarm_id "${id}": must match ${SWARM_ID_RE}`);
  }
  return id;
}

export function generateSwarmId(title = 'swarm') {
  const slug = sanitizeSwarmId(title).slice(0, 28).replace(/[-_]+$/g, '') || 'swarm';
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${slug}-${suffix}`;
}

export function validateName(name) {
  if (typeof name !== 'string' || !MEMBER_NAME_RE.test(name)) {
    throw new Error(`Invalid worker name "${name}": must be 1 to 24 lowercase chars [a-z0-9_-], starting with a-z or 0-9`);
  }
  if (['all', 'coordinator', 'user', 'person', 'you', 'council'].includes(name) || name.startsWith('coordinator-')) {
    throw new Error(`Reserved worker name "${name}": cannot be all, coordinator, user, person, you, council, or coordinator-*`);
  }
  return name;
}

export function stripAt(name) {
  return typeof name === 'string' ? name.replace(/^@+/, '') : '';
}

export function swarmDir(appHome, swarmId) {
  return path.join(swarmBaseDir(appHome), assertValidSwarmId(swarmId));
}

export function swarmPaths(appHome, swarmId) {
  const dir = swarmDir(appHome, swarmId);
  return {
    dir,
    plan: path.join(dir, 'plan.json'),
    approved: path.join(dir, 'approved.json'),
    approvedPlan: path.join(dir, 'approved-plan.md'), // the plan's text as the person approved it
    members: path.join(dir, 'members.json'),
    board: path.join(dir, 'board.jsonl'),
    run: path.join(dir, 'run.json'),
    sideQuests: path.join(dir, 'side-quests.json'),
    versions: path.join(dir, 'versions.json'),
    versionsDir: path.join(dir, 'versions'), // the text of each: v<n>.md
    logsDir: path.join(dir, 'logs'),
    worktreesDir: path.join(dir, 'worktrees'),
  };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function writeAtomic(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}

export function writeJson(file, value) {
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

// ---- The lock: one per quest, around every change to its plan.json, members.json and board.jsonl ----
//
// A lock is the folder <herdr-swarm>/.locks/<quest>, holding one file named after its owner (<pid>-<random>).
// It is prepared under another name and renamed into place, so a lock is never seen without its owner. Renaming a folder
// works over a missing or empty one only, so exactly one process gets it.
// A dead owner is cleared by deleting its file by name: a process that is late to do so finds nothing to delete, and can
// never remove the lock of whoever took over. A living owner is never pushed out, however slow it is.
const held = new Map(); // lock folder -> { changed }, the locks this process holds now
const nap = new Int32Array(new SharedArrayBuffer(4));
const TAKEN = new Set(['ENOTEMPTY', 'EEXIST']);

const listDir = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };

/** True when the process that wrote `ownerFile` has ended. `reusedPid` also asks whether its number went to a newer process. */
function ownerGone(ownerFile, { reusedPid }) {
  const pid = Number.parseInt(path.basename(ownerFile), 10);
  if (!(pid > 0)) return true; // not an owner's file
  try {
    process.kill(pid, 0);
  } catch (e) {
    return e.code === 'ESRCH';
  }
  if (!reusedPid) return false;
  const ps = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000, env: { ...process.env, LC_ALL: 'C' } });
  const taken = fs.statSync(ownerFile, { throwIfNoEntry: false })?.mtimeMs;
  return Date.parse(String(ps.stdout ?? '').trim()) > taken; // false when either time is unknown
}

function takeLock(lock, ready, waitMs) {
  const t0 = Date.now();
  let nextPidCheck = t0 + 1000;
  for (;;) {
    try {
      fs.renameSync(ready, lock);
      return;
    } catch (e) {
      if (!TAKEN.has(e.code)) throw e;
    }
    const reusedPid = Date.now() >= nextPidCheck;
    if (reusedPid) nextPidCheck = Date.now() + 1000;
    const owner = listDir(lock)[0];
    if (owner && ownerGone(path.join(lock, owner), { reusedPid })) {
      fs.rmSync(path.join(lock, owner), { force: true });
      continue;
    }
    if (Date.now() - t0 > waitMs) {
      throw new Error(`Quest "${path.basename(lock)}" is busy: process ${Number.parseInt(owner, 10) || 'unknown'} has been changing it for ${Math.round(waitMs / 1000)} s. Nothing was saved; try again.`);
    }
    Atomics.wait(nap, 0, 0, 1 + Math.random() * 4);
  }
}

/**
 * Runs `fn` while no other process can change this quest. Read inside it, decide, write, return. `fn` is synchronous and
 * short: run hc, git and other programs before or after, never inside. Calls inside one another share the lock.
 */
export function withSwarmLock(appHome, swarmId, fn, { waitMs = 10_000 } = {}) {
  const lock = path.join(swarmBaseDir(appHome), '.locks', assertValidSwarmId(swarmId));
  if (held.has(lock)) return fn();
  const owner = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const ready = `${lock}.${owner}`;
  ensureDir(ready);
  try {
    fs.writeFileSync(path.join(ready, owner), '', { mode: 0o600 });
    takeLock(lock, ready, waitMs);
  } catch (e) {
    fs.rmSync(ready, { recursive: true, force: true });
    throw e;
  }
  const state = { changed: false };
  held.set(lock, state);
  try {
    const result = fn();
    if (typeof result?.then === 'function') throw new Error('withSwarmLock: never await while holding the lock');
    return result;
  } finally {
    held.delete(lock);
    fs.rmSync(path.join(lock, owner), { force: true });
    try { fs.rmdirSync(lock); } catch {} // the next process may have it already
    if (state.changed) try { syncIndex(appHome); } catch {} // reads every quest, so only after the release
  }
}

function changed(appHome, swarmId) {
  held.get(path.join(swarmBaseDir(appHome), '.locks', swarmId)).changed = true;
}

/** approved.json, null when there is none or it cannot be read: the next change of the plan writes it anew. */
function readApproved(file) {
  try { return readJson(file, null); } catch { return null; }
}

/** The plan as it is on disk. What was approved and an older session lost is put back first, on disk too. */
export function readPlan(appHome, swarmId) {
  const p = swarmPaths(appHome, swarmId);
  const look = () => {
    const plan = readWhole(p.plan, `The saved plan of quest "${swarmId}"`);
    return { plan, whole: plan && putBack(plan, readApproved(p.approved), fs.statSync(p.plan, { throwIfNoEntry: false })?.mtimeMs ?? null) };
  };
  const { plan, whole } = look();
  if (!whole) return plan;
  // Looked at again under the lock: a change writes two files, and this may have been read between them.
  try {
    return withSwarmLock(appHome, swarmId, () => {
      const again = look();
      if (again.whole) writePlan(appHome, swarmId, again.whole);
      return again.whole ?? again.plan;
    });
  } catch { return whole; }
}

/** Replaces the whole file: for a new quest only. Change an existing plan with updatePlan. */
export function writePlan(appHome, swarmId, plan) {
  withSwarmLock(appHome, swarmId, () => {
    const p = swarmPaths(appHome, swarmId);
    const approved = approvedPart(plan);
    // Before plan.json: stopped between the two, the next read finishes the change.
    if (!approved) fs.rmSync(p.approved, { force: true });
    else if (JSON.stringify(readApproved(p.approved)) !== JSON.stringify(approved)) writeJson(p.approved, approved);
    writeJson(p.plan, plan);
    changed(appHome, swarmId);
  });
}

function update(read, write, appHome, swarmId, change) {
  return withSwarmLock(appHome, swarmId, () => {
    const fresh = read(appHome, swarmId);
    if (fresh && change(fresh) !== false) write(appHome, swarmId, fresh);
    return fresh;
  });
}

/**
 * The way to change plan.json: `change(plan)` edits the plan as it is on disk now, under the lock. Set only the fields
 * that are yours; return false to write nothing. Returns the plan, or null when the quest does not exist.
 */
export function updatePlan(appHome, swarmId, change) {
  return update(readPlan, writePlan, appHome, swarmId, change);
}

export function readMembers(appHome, swarmId) {
  return readWhole(swarmPaths(appHome, swarmId).members, `The list of agents of quest "${swarmId}"`);
}

/** Replaces the whole file: for a new quest only. Change existing members with updateMembers. */
export function writeMembers(appHome, swarmId, members) {
  withSwarmLock(appHome, swarmId, () => {
    writeJson(swarmPaths(appHome, swarmId).members, members);
    changed(appHome, swarmId);
  });
}

/** The way to change members.json: like updatePlan. */
export function updateMembers(appHome, swarmId, change) {
  return update(readMembers, writeMembers, appHome, swarmId, change);
}

// ---- run.json: how the quest runs right now, for every quest ----
// A file of its own, because a session started before Herdr was updated saves plan.json without fields it does not know,
// and a pause must not end that way. { pause, limit, runs, starting, held, told }: `pause` as in side-quests.mjs, `limit` the
// approved quota limit, `runs` the agents started since the approval, `starting` those being started now
// ({ <name>: { at, pid, counts } }, `pid` the process that starts it), `held` the wake-ups that wait for Resume ([{ seq, to }]), `told` the next step each
// coordinator was last woken for. The open chat: `waiting` are the posts that wait for their receiver's turn to end
// ([{ seq, to, more?, claim? }]), `handed` are the released posts that were handed over ("<seq>/<name>"),
// `released` are the held posts of challengers that went to the others (the board is only added to), and `excusedChallengers`
// those nobody waits for ([{ name, briefSeq, reason }]).
const NEW_RUN = () => ({ pause: null, limit: null, runs: 0, starting: {}, held: [], told: {}, waiting: [], handed: [], released: [], excusedChallengers: [] });

const mustExist = (appHome, swarmId) => { if (!fs.existsSync(swarmPaths(appHome, swarmId).plan)) throw new Error(`Unknown swarm_id "${swarmId}": call swarm_plan first`); };
/** A saved file that has to be readable: a damaged one must never look like "nothing saved". */
function readWhole(file, what) {
  try { return readJson(file, null); } catch (e) { throw damaged(`${what} cannot be read.`, `${file}: ${e.message}`); }
}

export const readRun = (appHome, swarmId) => ({ ...NEW_RUN(), ...readWhole(swarmPaths(appHome, swarmId).run, 'How the quest is paused') });
/** The way to change run.json: like updatePlan. */
export const updateRun = (appHome, swarmId, change) => withSwarmLock(appHome, swarmId, () => {
  mustExist(appHome, swarmId);
  const run = readRun(appHome, swarmId);
  if (change(run) !== false) writeJson(swarmPaths(appHome, swarmId).run, run);
  return run;
});

/** The saved lists of a quest with side quests, null for any other quest. `plan.sideQuests` was approved, so a lost file is an error, not "none". */
export function readLists(appHome, swarmId, plan = readPlan(appHome, swarmId)) {
  if (!plan?.sideQuests) return null;
  const file = swarmPaths(appHome, swarmId).sideQuests;
  const lists = readWhole(file, 'The saved side quests');
  if (lists === null) throw damaged('The saved side quests are gone.', file);
  return whole(lists);
}
export const writeLists = (appHome, swarmId, lists) => withSwarmLock(appHome, swarmId, () => {
  mustExist(appHome, swarmId);
  writeJson(swarmPaths(appHome, swarmId).sideQuests, lists);
});

// ---- versions.json: the texts of the plan the team was sent (plan-versions.mjs) ----
// Not in plan.json, because a session started before Herdr was updated saves that without fields it does not know.
// { list: the versions, noes: [{ post, why }], excused: [{ n, name, briefSeq, reason }], kept: [{ file, sha, of, swap }] }, `kept` the
// plan files that were replaced, `swap` while that is being done.
export const readVersions = (appHome, swarmId) => ({ list: [], noes: [], excused: [], ...readWhole(swarmPaths(appHome, swarmId).versions, 'The saved versions of the plan') });
/** The way to change versions.json: like updatePlan. */
export const updateVersions = (appHome, swarmId, change) => withSwarmLock(appHome, swarmId, () => {
  mustExist(appHome, swarmId);
  const versions = readVersions(appHome, swarmId);
  if (change(versions) !== false) writeJson(swarmPaths(appHome, swarmId).versions, versions);
  return versions;
});

export function readPosts(appHome, swarmId, { since = 0, seqs = null, limit = null } = {}) {
  const file = swarmPaths(appHome, swarmId).board;
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const seqSet = Array.isArray(seqs) && seqs.length ? new Set(seqs.map(Number)) : null;
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (seqSet) {
        if (seqSet.has(entry.seq)) out.push(entry);
      } else if (Number(entry.seq) > Number(since || 0)) {
        out.push(entry);
      }
    } catch {}
  }
  if (typeof limit === 'number' && limit > 0 && out.length > limit) {
    return out.slice(-limit);
  }
  return out;
}

function endsMidLine(file) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  return text !== '' && !text.endsWith('\n');
}

/** Numbers and saves a post. `text` may be a function of its number, for a post that names itself. */
export function appendPost(appHome, swarmId, entryInput) {
  const p = swarmPaths(appHome, swarmId);
  return withSwarmLock(appHome, swarmId, () => {
    // Removed while this process waited (swarm_kill "all"): a post must not bring back a folder with only a board in it.
    if (!fs.existsSync(p.dir)) throw new Error(`Unknown swarm_id "${swarmId}": the quest was removed`);
    ensureDir(p.logsDir);
    const lastSeq = readPosts(appHome, swarmId).reduce((max, post) => Math.max(max, Number(post.seq) || 0), 0);
    const seq = lastSeq + 1;
    const entry = {
      seq,
      ts: entryInput.ts ?? Date.now(),
      from: entryInput.from,
      to: Array.isArray(entryInput.to) ? entryInput.to : [],
      text: String((typeof entryInput.text === 'function' ? entryInput.text(seq) : entryInput.text) ?? ''),
      channel: entryInput.channel || 'general',
      kind: entryInput.kind || 'message',
      ...(entryInput.screenshot ? { screenshot: entryInput.screenshot } : {}),
      ...(entryInput.as_person ? { as_person: true } : {}),
      ...(entryInput.decision ? { decision: entryInput.decision } : {}),
      ...(entryInput.verdict ? { verdict: entryInput.verdict } : {}),
      ...(entryInput.version ? { version: entryInput.version } : {}), // an answer about a version of the plan: { n, verdict, brief }
      ...(entryInput.evidence ? { evidence: entryInput.evidence } : {}),
      ...(entryInput.answer ? { answer: true } : {}),
      ...(entryInput.findings ? { findings: entryInput.findings } : {}),
      ...(entryInput.unnamed ? { unnamed: true } : {}), // its author named nobody, and the coordinator was added
      ...(entryInput.also ? { also: entryInput.also } : {}), // the open chat: who gets it for information, besides `to`
      ...(entryInput.held ? { held: true } : {}), // a challenger's, for the coordinator alone until run.json releases it
    };
    // A writer that died or ran out of disk mid-line left no newline: start on a new line, or both posts are unreadable.
    fs.appendFileSync(p.board, `${endsMidLine(p.board) ? '\n' : ''}${JSON.stringify(entry)}\n`, { mode: 0o600 });
    changed(appHome, swarmId);
    return entry;
  });
}

/** The files of one quest, for whoever goes through all of them: `damaged` says in words what cannot be read, so that one quest stops nothing in the others. */
export function lookAt(appHome, swarmId) {
  const got = { plan: null, membersData: null };
  try { got.plan = readPlan(appHome, swarmId); } catch (e) { got.damaged = e.message; }
  try { got.membersData = readMembers(appHome, swarmId); } catch (e) { got.damaged ??= e.message; }
  return got;
}

/** Writes a compact index.json so UI surfaces (herdr-chat strip) can read active swarms in one file read without spawning node. */
export function syncIndex(appHome = defaultAppHome()) {
  const base = swarmBaseDir(appHome);
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const swarms = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !SWARM_ID_RE.test(ent.name)) continue;
    const { plan, membersData, damaged: broken } = lookAt(appHome, ent.name);
    if (!plan && !membersData && !broken) continue;
    const members = membersData?.members ?? {};
    const memberList = Object.values(members).filter(Boolean);
    const active = memberList.filter((m) => m.status !== 'killed');
    const providers = [];
    const seenProv = new Set();
    const coordProv = plan?.coordinator?.provider || null;
    if (coordProv && !seenProv.has(coordProv)) { seenProv.add(coordProv); providers.push(coordProv); }
    for (const m of active) {
      if (m.provider && !seenProv.has(m.provider)) { seenProv.add(m.provider); providers.push(m.provider); }
    }
    const rateLimitedCount = active.filter((m) => Boolean(m.rateLimit)).length;
    swarms.push({
      swarmId: ent.name,
      title: plan?.title || ent.name,
      goal: broken ?? (plan?.goal || null),
      ...(broken ? { damaged: broken } : {}),
      cwd: plan?.cwd || null,
      coordinatorTerminal: membersData?.coordinator?.terminal || plan?.coordinator?.terminal || plan?.coordinatorTerminal || null,
      coordinatorProvider: coordProv,
      activeCount: active.length,
      totalCount: memberList.length,
      providers,
      rateLimitedCount,
      updatedAt: plan?.updatedAt ?? plan?.createdAt ?? 0,
    });
  }
  swarms.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  writeJson(swarmIndexPath(appHome), { updatedAt: Date.now(), swarms });
  return swarms;
}

/** Scans native Antigravity `.system_generated/swarm` folders for read-only display alongside herdr-swarm sessions. */
export function readNativeAgySwarms({ brainDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'), limit = 6 } = {}) {
  let convs;
  try {
    convs = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const ent of convs) {
    if (!ent.isDirectory()) continue;
    const swarmRoot = path.join(brainDir, ent.name, '.system_generated', 'swarm');
    let stat;
    try {
      stat = fs.statSync(swarmRoot);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    const overview = readJson(path.join(swarmRoot, 'overview.json'), null) || readJson(path.join(swarmRoot, 'state.json'), null) || {};
    const roster = readJson(path.join(swarmRoot, 'roster.json'), null) || readJson(path.join(swarmRoot, 'members.json'), null) || {};
    let boardPosts = [];
    for (const fname of ['board.jsonl', 'messages.jsonl']) {
      try {
        const raw = fs.readFileSync(path.join(swarmRoot, fname), 'utf8');
        let seq = 0;
        for (const line of raw.split('\n')) {
          if (!line.trim()) continue;
          try {
            const p = JSON.parse(line);
            seq += 1;
            const text = String(p.text || p.body || p.message || '');
            const when = p.time ? Date.parse(String(p.time).replace(' ', 'T')) : NaN;
            boardPosts.push({
              seq: Number(p.seq || seq),
              ts: p.ts || p.timestamp || (Number.isFinite(when) ? when : stat.mtimeMs),
              from: p.from || p.sender || p.agent || 'coordinator',
              to: Array.isArray(p.to) ? p.to : [...new Set([...text.matchAll(/(?:^|\s)@([a-z0-9][a-z0-9_-]*)/gi)].map((m) => m[1].toLowerCase()))],
              text,
              channel: p.channel || 'general',
              kind: p.kind || 'message',
            });
          } catch {}
        }
        if (boardPosts.length) break;
      } catch {}
    }
    const membersObj = {};
    const rawMembers = Array.isArray(roster) ? roster : Array.isArray(roster.members) ? roster.members : Object.entries(roster.members || roster || {}).map(([k, v]) => ({ name: k, ...(v && typeof v === 'object' ? v : {}) }));
    const coordRow = rawMembers.find((m) => m?.name === 'coordinator');
    for (const m of rawMembers) {
      if (!m?.name || m.name === 'coordinator') continue;
      membersObj[m.name] = {
        conversationId: m.conversation_id || null,
        name: m.name,
        role: m.role || 'worker',
        provider: 'agy',
        model: m.model || null,
        workspace: m.workspace || 'inherit',
        status: m.killed || m.phase === 'KILLED' ? 'killed' : m.status || m.state || 'waiting',
        terminal: null,
        chatId: null,
      };
    }
    const activeCount = Object.values(membersObj).filter((m) => m.status !== 'killed').length;
    found.push({
      swarmId: `agy:${ent.name.slice(0, 12)}`,
      source: 'agy-native',
      readOnly: true,
      canPost: true,
      title: overview.title || `Native agy swarm (${ent.name.slice(0, 8)})`,
      goal: overview.goal || null,
      cwd: overview.cwd || null,
      updatedAt: Number(overview.updatedAt || stat.mtimeMs || 0),
      activeCount,
      totalCount: Object.keys(membersObj).length,
      plan: {
        title: overview.title || `Native agy swarm (${ent.name.slice(0, 8)})`,
        goal: overview.goal || null,
        cwd: overview.cwd || null,
        coordinator: { provider: 'agy', terminal: null, conversationId: coordRow?.conversation_id || null, model: coordRow?.model || null },
        tasks: Array.isArray(overview.groups) ? overview.groups : Array.isArray(overview.tasks) ? overview.tasks : [],
      },
      members: membersObj,
      posts: boardPosts.slice(-80),
    });
  }
  return found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, limit);
}

export function listSwarms(appHome = defaultAppHome(), { cwd = null, activeOnly = false } = {}) {
  const base = swarmBaseDir(appHome);
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const wantCwd = cwd ? path.resolve(cwd) : null;
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !SWARM_ID_RE.test(ent.name)) continue;
    const { plan, membersData, damaged: broken } = lookAt(appHome, ent.name);
    if (!plan && !membersData && !broken) continue;
    const swarmCwd = plan?.cwd ? path.resolve(plan.cwd) : null;
    if (wantCwd && swarmCwd && swarmCwd !== wantCwd) continue;
    const members = membersData?.members ?? {};
    const memberList = Object.values(members);
    const activeCount = memberList.filter((m) => m?.status !== 'killed').length;
    if (activeOnly && activeCount === 0) continue;
    out.push({
      swarmId: ent.name,
      title: plan?.title || ent.name,
      goal: broken ?? (plan?.goal || null),
      ...(broken ? { damaged: broken } : {}),
      cwd: plan?.cwd || null,
      createdAt: plan?.createdAt ?? null,
      updatedAt: plan?.updatedAt ?? null,
      activeCount,
      totalCount: memberList.length,
    });
  }
  return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** Extracts @mentions from post text without matching email addresses; resolves @all, @coordinator, exact names, and group prefixes (@fix -> fix-1..). */
export function parseMentions(text, membersObj = {}) {
  // Code spans, fenced blocks and double-quoted spans quote a name; they never address it.
  const src = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/"[^"\n]*"/g, ' ');
  const activeNames = Object.entries(membersObj || {})
    .filter(([, m]) => m && m.status !== 'killed')
    .map(([name]) => name);
  const activeSet = new Set(activeNames);
  const resolved = [];
  const seen = new Set();
  const add = (name) => {
    if (!seen.has(name)) {
      seen.add(name);
      resolved.push(name);
    }
  };

  const re = /(?:^|[\s(\[{,"'])@([a-z0-9][a-z0-9_-]{0,23})(?=$|[\s.,!?;:\])}"'])/gi;
  for (const m of src.matchAll(re)) {
    const token = m[1].toLowerCase();
    if (token === 'all') {
      add('coordinator');
      for (const n of activeNames) add(n);
      continue;
    }
    if (token === 'coordinator') {
      add('coordinator');
      continue;
    }
    if (activeSet.has(token)) {
      add(token);
      continue;
    }
    const prefix = `${token}-`;
    for (const n of activeNames) {
      if (n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length))) {
        add(n);
      }
    }
  }
  return resolved;
}

export function classifyAgyTier(id, displayName = '') {
  const s = `${id} ${displayName}`.toLowerCase();
  if (s.includes('orchestrator')) return 'orchestrator';
  if (/-(?:low|lite)\b/.test(id.toLowerCase()) || /^gemini-4-hydrogen-(?:low|medium)$/i.test(id)) return 'lightweight';
  if (/(?:carbon|opus)/i.test(s) || /-xhigh\b/i.test(id)) return 'flagship';
  return 'fast';
}

/** Parses tab-delimited `agy models` output while keeping Orchestrator and Claude 5.5 models. */
export function parseAgyModels(stdout) {
  const out = [];
  const seen = new Set();
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const id = line.slice(0, tab).trim();
    const displayName = line.slice(tab + 1).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      displayName: displayName || id,
      provider: 'agy',
      tier: classifyAgyTier(id, displayName),
    });
  }
  return out;
}

export function parseMemoryPressure(stdout) {
  const m = /System-wide memory free percentage:\s*(\d+)\s*%/i.exec(String(stdout ?? ''));
  return m ? Number(m[1]) : null;
}

/** Builds provider-specific `herdr-chat-subagent` argv and optional post-boot `/model` command. */
export function buildSubagentLaunch({ provider, model = null, bypass = false, subagentBin = 'herdr-chat-subagent', cwd = process.cwd() }) {
  if (!VALID_PROVIDERS.has(provider)) {
    throw new Error(`Unsupported provider "${provider}": expected one of ${[...VALID_PROVIDERS].join(', ')}`);
  }
  const extra = [];
  let postReadyCommand = null;
  if (provider === 'claude') {
    if (model) extra.push('--model', model);
    if (bypass) extra.push('--dangerously-skip-permissions');
  } else if (provider === 'codex') {
    if (model) extra.push('-c', `model=${model}`);
    if (bypass) extra.push('--dangerously-bypass-approvals-and-sandbox');
  } else if (provider === 'agy') {
    if (bypass) extra.push('--dangerously-skip-permissions');
    if (model) postReadyCommand = model.includes('/') ? `/model ${model}` : `/model agy/${model}`;
  }
  const argv = [
    subagentBin,
    '--provider',
    provider,
    ...(cwd ? ['--cwd', cwd] : []),
    ...(extra.length ? ['--', ...extra] : []),
  ];
  return { argv, postReadyCommand };
}

export function buildWorkerBrief({
  swarmId,
  name,
  role = 'worker',
  workspace = 'worktree',
  cwd,
  allow = [],
  brief,
  coordinatorTerminal = null,
  logPath,
  designs = [],
  questDir = '',
  verdictRule = '',
  proofRule = '',
  findingsRule = '',
  expertRule = '',
  lead = null,
}) {
  const ownershipRule =
    workspace === 'reviewer' || role === 'reviewer' || role === 'verifier'
      ? `reviewer/verifier: inspect files and run read-only verification checks/tests in ${cwd}. Never edit files, commit, or push unless explicitly told otherwise.`
      : workspace === 'worktree'
        ? `worktree: edit ONLY inside your isolated worktree at ${cwd}. Never edit the coordinator's main working tree, and do not merge or push directly.`
        : workspace === 'split'
          ? `split: edit ONLY files matching this allowlist (${(allow || []).join(', ') || 'as specified in brief'}) under ${cwd}. Never touch files outside your ownership.`
          : `inherit: work inside ${cwd} and touch only files explicitly owned by ${name} in your assignment.`;

  return envelope({ id: swarmId, member: name, role, workspace, coordinator: coordinatorTerminal || 'none' }, [
    `Assignment for @${name}:`,
    brief,
    '',
    'Rules:',
    `1. Ownership: ${ownershipRule}`,
    '2. Context hygiene: write verbose command/build logs to `' + logPath + '` instead of flooding the board.',
    '3. Team communication (via herdr-swarm MCP):',
    `   - Call swarm_read(swarm_id="${swarmId}", reader="${name}") to catch up on board messages.`,
    `   - When done, blocked, or handing off to a teammate (e.g. @verifier or @${lead ?? 'coordinator'}), call swarm_post(swarm_id="${swarmId}", from="${name}", text="...") citing TOUCHED files, proof commands run, and any blockers.`,
    `   - Your final post when finished MUST use kind="done" (swarm_post(..., kind="done")): the plan marks your step complete only from that. Use kind="blocked" when you cannot continue.`,
    ...(lead ? [`   - Your coordinator is @${lead}: report to and ask @${lead}, not @coordinator.`] : []),
    ...(verdictRule ? [`   - Your test result: ${verdictRule}.`] : []),
    ...(proofRule ? [`   - Your proof: ${proofRule}.`] : []),
    ...(findingsRule ? [`   - Your findings: ${findingsRule}.`] : []),
    ...(expertRule ? [`   - ${expertRule}.`] : []),
    '   - @mentions wake targets automatically via hc send (0 tokens while idle); do not sleep/poll in a loop.',
    '4. Never stop or restart shared servers, databases, or simulators you did not start.',
    '5. Side panel: to act on the page the person is looking at, run `herdr-panel take browser|simulator --why "<what you check>"` first (a banner names you; they can take it back); otherwise use your own tab (`herdr-panel open browser --new`). Reviewers and verifiers never use Atelier in the person\'s window: look at a board headless, and read the approved designs in the Plan tab.',
    ...designsBriefLines(designs, questDir),
  ].join('\n'));
}

const HIDDEN = '\\p{C}\\p{Default_Ignorable_Code_Point}';
const plain = (text) => String(text ?? '').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
// Spaces and characters that do not show may stand before the name, and the latter also in it: whoever reads it sees the tag all the same.
const SWARM_TAG = new RegExp(`<(?:[\\s${HIDDEN}]*/)?[\\s${HIDDEN}]*${[...'swarm'].join(`[${HIDDEN}]*`)}\\b(?:[^<>]{0,300}>)?`, 'giu');
/** Text for a message to an agent: a swarm tag in it is only text, so nobody writes in another one's name. The board keeps it as it was written. */
const noTags = (text) => String(text ?? '').replace(SWARM_TAG, plain);
/** The one place where a message to an agent is put together, so nothing in it needs care before: `attributes` without a value are left out. */
const envelope = (attributes, text) => `<swarm ${Object.entries(attributes).filter(([, value]) => value).map(([key, value]) => `${key}="${plain(value).replace(/\s+/g, ' ')}"`).join(' ')}>\n${noTags(text)}\n</swarm>`;

/** What an agent is sent: `text` in an envelope that says which quest, post and sender it is from. */
export const swarmEnvelope = ({ id, seq, from, kind }, text) => envelope({ id, seq: `#${seq}`, from: `@${from}`, kind }, text);

/** The name of a model, or an error: it is typed to an agent as "/model <name>", so a line break in it would be a message of its own. */
export function oneModel(model) {
  if (/[\p{Cc}\u2028\u2029<>]/u.test(String(model ?? ''))) throw new Error('model has to be the name of a model, on one line and without < or >');
  return model;
}

/** True for a post that asks something of its readers: a message, brief or blocked post with a question or request. */
export function postNeedsAction(p) {
  if (p.version?.verdict === 'fine') return false; // nobody is woken for it, by the stall alarm neither
  const kind = p.kind || 'message';
  if (kind !== 'message' && kind !== 'brief' && kind !== 'blocked') return false;
  const text = String(p.text ?? '');
  if (/^\s*(VERIFIED|TOUCHED|DONE)\b/i.test(text)) return false;
  return kind === 'blocked' || kind === 'brief' || /\?|\b(please|pls|can you|could you|need|review|check|fix|run|add|take|handle|send|post|reply|confirm)\b/i.test(text);
}

/**
 * The same for the open chat (rules 2), where thanks need no answer: a blocked post, a brief, or a message with a question
 * mark, "please", "can you", "could you" or "needs you". What the person writes is judged by the older words, so that
 * "fix step 3" counts. Of the answers about a version only a "change" needs one, in any words: the plan stops until the
 * coordinator has acted on it.
 */
const asksInChat = (p) => {
  if (p.version) return p.version.verdict === 'change';
  if (p.as_person) return postNeedsAction(p);
  return p.kind === 'blocked' || p.kind === 'brief'
    || ((p.kind || 'message') === 'message' && /\?(?![\w=&/])|\b(please|can you|could you|needs? you)\b/i.test(p.text ?? ''));
};

/** Deterministic 0-token stall diagnosis over members, live hc states, and unread board posts. */
/** Whether a terminal of `hc ls` still runs. hc says it in `state`; its `reason` (exited, killed, holder_lost, spawn_failed, stopped_by_restart) only says how it ended. */
export const isLiveTerm = (t) => Boolean(t) && (t.state === undefined || t.state === 'live');

/**
 * The agents that a pause in the Browser, the Simulator or Atelier told to end their turn and wait for Continue (`refused` in
 * panel/lib/owners.js, which is not installed beside this file): terminal -> where. `why` "person": the person stepped in.
 * "stuck": the panel paused it because its actions changed nothing, which somebody has to hear. A missing or damaged file holds nobody.
 */
export function heldAgents(appHome, why = 'person') {
  try {
    const { paused } = readJson(path.join(appHome, 'data', 'panel', 'owners.json'), {});
    const where = { browser: 'the Browser', simulator: 'the Simulator', atelier: 'Atelier' };
    return new Map(Object.values(paused ?? {}).filter((p) => (p.why === 'stuck') === (why === 'stuck')).flatMap((p) => p.held.filter((h) => h.refused).map((h) => [h.by, where[p.kind] ?? 'the side panel'])));
  } catch { return new Map(); }
}

/** Why nobody goes on by itself, or null. `stopped` are those whose terminal is gone before they had finished. An empty `liveMap` means that hc did not answer: then nobody counts as gone. `held`: from heldAgents, they wait for the person. */
export function diagnoseStall({ members = {}, liveMap = {}, posts = [], coordinatorLastReadSeq = 0, held = new Map(), chat = null }) {
  const activeEntries = Object.entries(members).filter(([, m]) => m && m.status !== 'killed');
  if (!activeEntries.length) return null;

  for (const [, m] of activeEntries) {
    const live = m.terminal ? liveMap[m.terminal] : null;
    if (live && live.state === 'live' && (live.status === 'working' || live.status === 'starting')) {
      return null;
    }
  }

  const gone = new Set(activeEntries.filter(([, m]) => m.terminal && Object.keys(liveMap).length && !isLiveTerm(liveMap[m.terminal])).map(([name]) => name));
  const stopped = [...gone].filter((name) => !posts.some((p) => p.from === name && ['done', 'review'].includes(p.kind) && p.seq > (members[name].briefSeq ?? 0)));

  // `chat` is run.json in a rules 2 quest. There a post needs an answer only from whom it names, a challenger's held post
  // only from the coordinator until it was handed to them, and nothing that still waits counts. Whoever has posted since
  // has read past it (their own post moves lastReadSeq).
  const due = (p, name) => {
    if (!chat) return (name === 'coordinator' || Boolean(p.to?.includes(name))) && postNeedsAction(p);
    // What an agent asks of nobody who can hear it (nobody by name, only the killed, itself) is for the coordinator.
    const hears = (n) => n === 'coordinator' || (n !== p.from && members[n] && members[n].status !== 'killed');
    const toIt = name === 'coordinator' ? p.held || p.to?.includes(name) || (Boolean(members[p.from]) && !p.to?.some(hears))
      : p.to?.includes(name) && (!p.held || chat.handed.includes(`${p.seq}/${name}`));
    return Boolean(toIt) && asksInChat(p) && ![...chat.waiting, ...chat.held].some((w) => w.seq === p.seq && w.to === name);
  };

  const unaddressedSeqs = [];
  for (const p of posts) {
    if (Number(p.seq) <= Number(coordinatorLastReadSeq || 0)) continue;
    if (p.from === 'coordinator' || p.kind === 'killed' || p.kind === 'stall' || !due(p, 'coordinator')) continue;
    unaddressedSeqs.push(p.seq);
  }

  const unreadMentions = {};
  for (const [name, m] of activeEntries) {
    if (gone.has(name) || held.has(m.terminal)) continue;
    const lastRead = Number(m.lastReadSeq || 0);
    const seqs = [];
    for (const p of posts) {
      if (Number(p.seq) <= lastRead) continue;
      if (p.from !== name && p.kind !== 'killed' && p.kind !== 'stall' && due(p, name)) seqs.push(p.seq);
    }
    if (seqs.length) unreadMentions[name] = seqs;
  }

  if (!unaddressedSeqs.length && !Object.keys(unreadMentions).length && !stopped.length) return null;

  const parts = [];
  if (unaddressedSeqs.length) parts.push(`unaddressed posts #${unaddressedSeqs.join(', #')}`);
  const mentionEntries = Object.entries(unreadMentions);
  if (mentionEntries.length) {
    parts.push(`unread mentions for ${mentionEntries.map(([n, s]) => `@${n} (#${s.join(', #')})`).join('; ')}`);
  }
  return {
    stalled: true,
    reason: [
      stopped.length ? `@${stopped.join(', @')} stopped: ${stopped.length > 1 ? 'their terminals are' : 'its terminal is'} gone, and nobody comes back by itself` : null,
      parts.length ? `${!gone.size ? 'All workers idle' : gone.size < activeEntries.length ? 'The others are idle' : 'Nobody is at work,'} with ${parts.join(' and ')}` : null,
    ].filter(Boolean).join('. '),
    stopped,
    unaddressedSeqs,
    unreadMentions,
  };
}

/**
 * Appends a message to a native Antigravity swarm's board (`swarmId` is `agy:<first 12 chars of its folder>`).
 * agy's own supervisor reads that board and wakes members it mentions, so this is how the panel chats to it.
 */
export function postNativeAgyBoard({ swarmId, text, from = 'user', brainDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain') }) {
  const prefix = String(swarmId).replace(/^agy:/, '');
  if (!/^[0-9a-f-]{12,36}$/i.test(prefix)) throw new Error(`Bad native swarm id "${swarmId}"`);
  const hits = fs.readdirSync(brainDir).filter((n) => n.startsWith(prefix));
  if (hits.length !== 1) throw new Error(hits.length ? `Native swarm id "${swarmId}" is ambiguous` : `No native swarm "${swarmId}"`);
  const dir = hits[0];
  const file = path.join(brainDir, dir, '.system_generated', 'swarm', 'board.jsonl');
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch {}
  let seq = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { seq = Math.max(seq, Number(JSON.parse(line).seq) || 0); } catch {}
  }
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const entry = { seq: seq + 1, agent: from, text: String(text), time, kind: 'message', request_id: crypto.randomUUID() };
  fs.appendFileSync(file, `${raw && !raw.endsWith('\n') ? '\n' : ''}${JSON.stringify(entry)}\n`);
  return entry;
}

/** The agy conversation behind a member of a native swarm (`coordinator` included), plus the swarm's folder. */
export function nativeAgyConversation({ swarmId, member, brainDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain') }) {
  const prefix = String(swarmId).replace(/^agy:/, '');
  if (!/^[0-9a-f-]{12,36}$/i.test(prefix)) throw new Error(`Bad native swarm id "${swarmId}"`);
  const hits = fs.readdirSync(brainDir).filter((n) => n.startsWith(prefix));
  if (hits.length !== 1) throw new Error(`No unique native swarm "${swarmId}"`);
  const root = path.join(brainDir, hits[0], '.system_generated', 'swarm');
  const roster = readJson(path.join(root, 'members.json'), null) || readJson(path.join(root, 'roster.json'), null) || {};
  const row = (roster.members || roster)[member];
  const id = row?.conversation_id;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`No agy conversation for @${member}`);
  const overview = readJson(path.join(root, 'overview.json'), null) || readJson(path.join(root, 'state.json'), null) || {};
  return { conversationId: id, cwd: overview.cwd || null };
}
