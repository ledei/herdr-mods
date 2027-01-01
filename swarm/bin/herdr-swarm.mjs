#!/usr/bin/env node
// herdr-swarm: cross-provider Swarm MCP server and CLI over hc + herdr-chat-subagent.
// Lets Claude Code, Antigravity (agy), and Codex orchestrate and collaborate on one shared disk board.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import net from 'node:net';
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { drawingOf, tableOf, writeDrawing, drawingLock } from '../lib/diagram.mjs';
import { addDesign, canvasRoot, designsSha, freezeDesign, readDesigns, removeDesign } from '../lib/designs.mjs';
import { CHAT_POSTS, CHAT_WORDS, COUNCIL_POSTS, DISPUTED_RULE, NAMING_RULE, beforeApproval, checkPlanFile, councilRound, countsInChat, disputesIn, hasAnswered, heldBefore, inChat, isChallenger, namesFinding, newChat, noteFinished, openChat, parseSteps, normPath, section, stageOf, stepFor, stepName, toCoordinatorOnly, unseenBy } from '../lib/gate.mjs';
import {
  DEFAULT_FAILOVER_ORDER,
  VALID_PROVIDERS,
  VALID_WORKSPACES,
  appendPost as appendPostRaw,
  assertValidSwarmId,
  buildSubagentLaunch,
  buildWorkerBrief,
  swarmEnvelope,
  bypassModeFor,
  defaultAppHome,
  diagnoseStall,
  generateSwarmId,
  heldAgents,
  listSwarms,
  lookAt,
  swarmBaseDir,
  oneModel,
  parseAgyModels,
  parseMemoryPressure,
  parseMentions,
  pickFallbackProvider,
  readJson,
  readLists,
  readMembers,
  readNativeAgySwarms,
  postNativeAgyBoard,
  nativeAgyConversation,
  readPlan,
  readPosts,
  readRun,
  readVersions,
  SWARM_ID_RE,
  resolveSwitchTargets,
  isLiveTerm,
  stripAt,
  swarmDir,
  swarmPaths,
  updateMembers,
  updatePlan,
  updateRun,
  updateVersions,
  validateName,
  withSwarmLock,
  writeLists,
  writeMembers,
  writePlan,
  writeAtomic,
} from '../lib/store.mjs';
import { EFFORTS, buildingSteps, isChecker, leavesPlan, linesNow, parseAgents, plannedName, sharedModels, shown, startAs, switchesOf, testersIn, withLine } from '../lib/agents.mjs';
import { projectIn, recordOf, saveRecord } from '../lib/closing.mjs';
import { besideSwitches, unclearAnswer, answeredQuestion, decisionBlocks, decisionText, decisionsOf, personSwitch, readDecision } from '../lib/decisions.mjs';
import { clock, quotaOf, readUsage, shownFor, usedUp } from '../lib/quota.mjs';
import * as sq from '../lib/side-quests.mjs';
import { VERDICT_RULE, changedFiles, commitsToOrder, notInFinal, ownedByNobody, parseVerdict, reportResults, resultSaid, resultsToCompare, takeVerdict } from '../lib/verdicts.mjs';
import { FINDINGS_RULE, NO_PLAN, RECIPES, answerLacks, challengeReasons, challengeReport, checkRecipe, findingsText, modelsOf, notStarted, openFindings, pickModels, planChallenge, readFindings, readRecipe, rivalClash, sameModel, rivalsReport, severalModels, startRefusal } from '../lib/recipes.mjs';
import { AREAS, BUILDER_PROOF, spots, CHECK_NAMES, LEVELS, SKIP_NAMES, evidenceReport, gatherEvidence, onlyApprovedModels, proofLevel, proofRule, readDiff, readEvidence, readProof, readProofPlan, readSkipped } from '../lib/evidence.mjs';
import { readRepos, standsAt, within } from '../lib/repos.mjs';
import { RULES, checkSmallJob, frozenAtApproval, keepEval, keepFinishLine, newRules, pipelineFailures, stepsToProve } from '../lib/pipeline.mjs';
import { changedLines, fitsWhole, lostLines, readAnswer, showLines, teamAnswers, teamState } from '../lib/plan-versions.mjs';
import { createQuestLog, followQuestLog, parseQuestLine, readQuestLog } from '../lib/questlog.mjs';

// By its full path, so a changed PATH cannot answer instead.
const PS = process.platform === 'win32' ? 'ps' : '/bin/ps';
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
// The person's posts are from "user" (as on native boards); agents may not use these senders or kinds.
const PERSON = 'user';
const RESERVED_SENDERS = new Set([PERSON, 'person', 'you', 'council']);
const RESERVED_KINDS = new Set(['approved', 'report', 'paused', 'resumed', 'delivered']);
/** An error as the command line prints it: `error` in words for the person, `todo` what an agent should do, `noRecord` for a copy that failed. */
const failure = (e) => ({ ok: false, error: e.message, ...(e.noRecord ? { noRecord: true } : {}), ...(e.todo ? { todo: e.todo } : {}) });
const CHANGED = Symbol('the lists changed meanwhile');
/** What git said about these files counts as long as this stays the same. */
const newestOf = (rows) => rows.map((f) => [f.repo, f.path, f.commits.at(-1)]);
/** Somebody else changed what this is about while git was asked: again with what the lists say now. What the other side quests do is no reason. It goes by time, and never fewer than 20 tries. */
async function untilUnchanged(once, refusal) {
  const end = Date.now() + 45_000;
  for (let i = 0; i < 20 || Date.now() < end; i++) {
    const done = await once();
    if (done !== CHANGED) return done;
  }
  throw new Error(refusal);
}
// What a version from before these does not follow. It cannot be changed, but it does show the board, up to 320 characters of a post.
const OLDER = {
  pause: 'An older Herdr does not know Pause: it can start agents anyway.',
  sideQuests: 'An older Herdr does not keep side quests apart or follow their order.',
  limit: 'An older Herdr does not stop at the quota limit.',
};
const TELL_AGAIN_MS = 30 * 60_000;
const MOST_TOLD = 2; // times somebody hears one and the same thing
/** What git calls not saved in a worktree. New files too, also when git is set not to show them: this decides what may be deleted. */
const UNSAVED = ['status', '--porcelain', '--untracked-files=normal'];
const SILENT_MS = 5 * 60_000; // so long an agent may take over a changed plan; the watchdog looks every 3 minutes, so its coordinator hears it after 5 to 8
const QUIET_MS = 3 * 60_000; // so long an agent rests before it counts as silent
const WORKED_MS = 30 * 60_000; // so long it was at work before its next silence is a new one
const WATCH_MS = 10 * 60_000; // so long nobody has looked after a quest with side quests: another coordinator's process does
const HAND_OVER_MS = 3000; // so often a tool process looks what waits, and says that it is there
const ALIVE_MS = 15_000; // for so long after it said so
const CLAIM_MS = 90_000; // a claim this old: its send never ended, so another process takes it over
const SWITCH_MS = 3 * 60_000; // a switch claimed this long ago has ended, whatever became of it
const ASK_AGAIN_MS = 20_000; // a chat that was at work although hc said that it rests is asked again after this long
const WAKE_LATE_MS = 10 * 60_000; // a wake that is still held up by then is said to the coordinator
const HOLD_MS = 2 * 60_000; // so long posts let a switch go first once its agent rests: a chat that refuses for ever must not keep them
const UNASKED_MS = 60_000; // nobody asked a chat for longer than this: what it did not answer before counts no more
const SEND_MS = 70_000; // hc waits up to 60 s for a draft the person is writing
const AT_REST = new Set(['done', 'blocked', 'review']); // after a post of these kinds an agent waits
const UNDER_WAY = { MERGE_HEAD: 'merge', 'rebase-merge': 'rebase', 'rebase-apply': 'rebase', CHERRY_PICK_HEAD: 'cherry-pick', REVERT_HEAD: 'revert', sequencer: 'cherry-pick or revert' }; // git's own files -> what they mean
const RUN_FIELDS = { setup: 'setup', cwd: 'cwd', worktree_root: 'worktreeRoot', base: 'base', auto_failover: 'autoFailover' }; // what the engine runs and where: swarm_plan's name -> the plan's
const CHANGE_ARGS = ['change', 'change_file', 'on', 'took', 'typo', 'restore', 'no']; // swarm_plan with one of these changes the plan's text and nothing else
const RULES_KINDS = new Set(['decision', 'switched']); // only on a quest with these rules: an older one goes on as it did
// Before approval only read-only roles may start.
const READ_ROLES = new Set(['researcher', 'reviewer', 'verifier']);
const sha256 = (text) => createHash('sha256').update(String(text)).digest('hex');
const INSTRUCTIONS =
  'Cross-provider Swarm orchestrator over Herdr hc terminals. ' +
  'Every worker runs as a clickable herdr-chat sub-agent terminal; workers sleep at 0 tokens when idle and wake via hc send when @mentioned on the board. ' +
  'Works with any mix of Claude Code, Antigravity (agy), and Codex (none required). ' +
  'Use swarm_models -> swarm_plan -> swarm_add -> swarm_post / swarm_read -> swarm_switch (on quota/rate limit) -> swarm_kill. ' +
  'Prefer isolated worktrees for writers and an adversarial verifier on a different model/provider.';

function defaultExec(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd: opts.cwd,
        env: opts.env,
        timeout: opts.timeout ?? 30000,
        maxBuffer: 16 << 20,
      },
      (err, stdout, stderr) => {
        const res = {
          // 124 stopped by the time limit, 127 never started, as in a shell: neither is an answer of the program, as 1 is.
          code: err ? (typeof err.code === 'number' ? err.code : err.killed || err.signal ? 124 : 127) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        };
        if (!err || opts.allowFail) return resolve(res);
        const tail = String(stderr || stdout || err.message).trim().split('\n').at(-1);
        const wrapped = new Error(`${path.basename(file)} ${args[0] ?? ''} failed: ${tail}`);
        wrapped.code = res.code;
        wrapped.stdout = res.stdout;
        wrapped.stderr = res.stderr;
        reject(wrapped);
      },
    );
  });
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(String(text ?? '').trim());
  } catch {
    return null;
  }
}

/** Runs what it is given, at most `n` at the same time; the rest waits its turn. */
function atMost(n) {
  let busy = 0;
  const waiting = [];
  return async (work) => {
    if (busy < n) busy++;
    else await new Promise((go) => waiting.push(go)); // whoever is done hands over its place
    try {
      return await work();
    } finally {
      if (waiting.length) waiting.shift()();
      else busy--;
    }
  };
}

export function createServer({
  appHome = defaultAppHome(),
  exec: execIn = defaultExec,
  env = process.env,
  platform = process.platform,
  watchdogMs = 180_000,
  earlyPassMs = [25_000, 60_000],
  hostCommandRe = /herdr-chat/,
  parentCommand = () => spawnSync(PS, ['-o', 'comm=', '-p', String(process.ppid)], { encoding: 'utf8', timeout: 3000 }).stdout,
  // This process and all above it; empty when that cannot be read.
  parentPids = () => {
    const ps = spawnSync(PS, ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 10000 });
    if (ps.status !== 0) return [];
    const parent = new Map(ps.stdout.split('\n').map((l) => l.trim().split(/\s+/).map(Number)));
    const up = [];
    for (let pid = process.pid; pid > 1 && !up.includes(pid); pid = parent.get(pid)) up.push(pid);
    return up;
  },
  slowMs = 4000,
  now = () => Date.now(),
  pid = process.pid, // what a tool process's sign of life names
  chatReady = null, // { forMs, everyMs }: a start asks for its chat's id until then, and fails without one. Only the real program sets it (realServer)
} = {}) {
  const questLog = createQuestLog({ appHome, env, now });
  const loggedExec = questLog.wrapExec(execIn);
  const inFlight = new Map(); // running command -> when it started, for a slow panel refresh's log line
  const exec = async (file, args = [], opts = {}) => {
    const key = {};
    inFlight.set(key, { cmd: [path.basename(String(file)), ...args].join(' ').slice(0, 160), at: Date.now() });
    try { return await loggedExec(file, args, opts); } finally { inFlight.delete(key); }
  };
  // Every board post (watchdog alerts too) goes into the quest log.
  const appendPost = (home, swarmId, post) => {
    const entry = appendPostRaw(home, swarmId, post);
    questLog.log('post', { swarmId, seq: entry.seq, from: entry.from, to: entry.to, channel: entry.channel, kind: entry.kind, text: entry.text });
    return entry;
  };
  const switching = new Set(); // 'swarm/member' keys with a switch in flight
  const watchedSwarms = new Map(); // swarmId -> { rateLimitAlerted: Map<string, string> }
  let watchdogTimer = null;

  const chatStateDir = () => path.join(appHome, 'data', 'herdr-chat');

  function resolveSubagentBin() {
    if (env.HERDR_CHAT_SUBAGENT && fs.existsSync(env.HERDR_CHAT_SUBAGENT)) return env.HERDR_CHAT_SUBAGENT;
    const cfg = readJson(path.join(appHome, 'mods', 'chat', 'config.json'), null);
    if (cfg?.host) {
      const sibling = path.join(path.dirname(cfg.host), 'herdr-chat-subagent');
      if (fs.existsSync(sibling)) return sibling;
    }
    for (const candidate of [
      path.join(os.homedir(), 'dev', 'herdr-chat', 'bin', 'herdr-chat-subagent'),
      path.join(os.homedir(), 'dev', 'herdr-mods', 'herdr-chat', 'bin', 'herdr-chat-subagent'),
    ]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'herdr-chat-subagent';
  }

  function resolveHostBin() {
    if (env.HERDR_CHAT_HOST && fs.existsSync(env.HERDR_CHAT_HOST)) return env.HERDR_CHAT_HOST;
    const cfg = readJson(path.join(appHome, 'mods', 'chat', 'config.json'), null);
    if (cfg?.host && fs.existsSync(cfg.host)) return cfg.host;
    for (const candidate of [
      path.join(os.homedir(), 'dev', 'herdr-chat', 'bin', 'herdr-chat-host'),
      path.join(os.homedir(), 'dev', 'herdr-mods', 'herdr-chat', 'bin', 'herdr-chat-host'),
    ]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'herdr-chat-host';
  }

  async function detectAvailableProviders() {
    const cfg = readJson(path.join(appHome, 'mods', 'chat', 'config.json'), null);
    const providers = {};
    for (const p of ['claude', 'agy', 'codex']) {
      if (typeof cfg?.[p] === 'string' && cfg[p] && fs.existsSync(cfg[p])) {
        providers[p] = { available: true, command: cfg[p] };
        continue;
      }
      try {
        const r = await exec('which', [p], { timeout: 3000, allowFail: true });
        const cmd = r.code === 0 ? r.stdout.trim().split('\n')[0]?.trim() : '';
        providers[p] = cmd ? { available: true, command: cmd } : { available: false, command: null };
      } catch {
        providers[p] = { available: false, command: null };
      }
    }
    return providers;
  }

  /** The plan with the lines that count now: the approved ones, and beside them what the person switched since. For whoever asks what an agent runs; plan.json keeps what was approved. */
  const withSwitches = (plan) => (plan?.agents ? { ...plan, agents: linesNow(plan.agents, switchesFor(plan)) } : plan);
  /** The saved switches that count for this plan. Before the approval a line of the plan has its switch in itself. */
  function switchesFor(plan) {
    const s = switchesOf(readRun(appHome, plan.id));
    return beforeApproval(plan) ? { ...s, lines: Object.fromEntries(Object.entries(s.lines).filter(([name]) => !Object.hasOwn(plan.agents ?? {}, name))) } : s;
  }

  // Why the quota stops a provider and model now, on a quest that follows the quota rule: { until, text } or null.
  const quotaStop = (plan) => {
    const usage = newRules(plan) ? readUsage(appHome) : null;
    return (provider, model) => usedUp(usage, provider, model, now());
  };

  // The installed providers something may be moved to by itself: not one whose quota is used up.
  async function openProviders(plan) {
    const providers = await detectAvailableProviders();
    const stopped = quotaStop(plan);
    return ['claude', 'agy', 'codex'].filter((p) => providers[p]?.available && !stopped(p, null));
  }

  async function listHcTerminals() {
    const r = await exec('hc', ['ls', '--all', '--json'], { timeout: 10000, allowFail: true });
    if (r.code !== 0) return [];
    const j = parseJsonSafe(r.stdout);
    return Array.isArray(j?.terminals) ? j.terminals : Array.isArray(j) ? j : [];
  }

  async function getHcTerminal(addr) {
    if (!addr) return null;
    try {
      const r = await exec('hc', ['get', addr, '--json'], { timeout: 5000, allowFail: true });
      if (r.code !== 0) return null;
      return parseJsonSafe(r.stdout);
    } catch {
      return null;
    }
  }

  async function resolveWorkerChatId(m, live = null) {
    if (m?.chatId) return m.chatId;
    if (live?.labels?.['herdr-chat.chat']) return live.labels['herdr-chat.chat'];
    if (!m?.terminal) return null;
    const detail = await getHcTerminal(m.terminal);
    return detail?.labels?.['herdr-chat.chat'] ?? null;
  }

  // What a worker's chat host says now: the agent's own model and effort, an open dialog, a usage limit. A host
  // that is gone takes up to 4 s to say nothing, so ask each worker once, and the workers side by side.
  async function inspectWorker(m, live) {
    const chatId = await resolveWorkerChatId(m, live);
    if (!chatId) return null;
    try {
      const r = await exec(
        resolveHostBin(),
        ['inspect', '--chat', chatId, '--state-dir', chatStateDir(), '--timeout', '3'],
        { timeout: 4000, allowFail: true },
      );
      const st = r.code === 0 ? parseJsonSafe(r.stdout)?.state : null;
      if (!st) return null;
      const d = st.dialog;
      return {
        chatId,
        model: st.model?.name ?? st.model?.id ?? null,
        effort: st.thinking ?? null,
        dialog: d
          ? {
              id: d.id,
              method: d.method,
              title: d.title ?? '',
              detail: d.tool?.title ?? d.message ?? '',
              choices: d.method === 'permission' ? (d.choices ?? []).map((c) => ({ id: c.id, label: c.label, kind: c.kind })) : [],
            }
          : null,
        rateLimit: live?.status === 'working' ? null : rateLimitOf(st),
      };
    } catch {
      return null;
    }
  }

  // codex and the other providers surface a usage limit to the chat host as state.rateLimit.
  const QUOTA_RE = /usage limit|quota|rate.?limit|try again at|resource_exhausted|\b429\b/i;
  function rateLimitOf(st) {
    if (st.rateLimit) return st.rateLimit;
    const errText = String(st.error?.message ?? st.error ?? st.lastError?.message ?? st.lastError ?? '');
    return errText && QUOTA_RE.test(errText) ? { kind: 'quota', message: errText } : null;
  }

  // Where a worktree worker's work stands: uncommitted, how many commits ahead, and whether they are in the repo's HEAD already.
  const landingCache = new Map();
  async function workerLanding(m) {
    if (!m || m.workspace !== 'worktree' || !m.worktreePath || !fs.existsSync(m.worktreePath)) return null;
    const hit = landingCache.get(m.worktreePath);
    if (hit && Date.now() - hit.at < 8000) return hit.value;
    let value = null;
    try {
      const dirty = (await exec('git', ['-C', m.worktreePath, ...UNSAVED], { timeout: 8000, allowFail: true })).stdout.trim().length > 0;
      let ahead = 0;
      let merged = true;
      if (m.baseSha) {
        ahead = Number((await exec('git', ['-C', m.worktreePath, 'rev-list', '--count', `${m.baseSha}..HEAD`], { timeout: 8000, allowFail: true })).stdout.trim()) || 0;
        if (ahead > 0) {
          const head = (await exec('git', ['-C', m.worktreePath, 'rev-parse', 'HEAD'], { timeout: 8000, allowFail: true })).stdout.trim();
          merged = (await exec('git', ['-C', m.repoRoot, 'merge-base', '--is-ancestor', head, 'HEAD'], { timeout: 8000, allowFail: true })).code === 0;
        }
      }
      value = { dirty, ahead, merged, branch: m.branch || null };
    } catch {
      value = null;
    }
    landingCache.set(m.worktreePath, { at: Date.now(), value });
    return value;
  }

  // Merges a worker's branch into the repo's current branch. A failed merge is aborted, never left half done. What somebody else has under way there is not touched.
  async function mergeWorker(swarmIdRaw, nameRaw) {
    const swarmId = assertValidSwarmId(swarmIdRaw);
    const name = stripAt(nameRaw);
    const m = (readMembers(appHome, swarmId)?.members ?? {})[name];
    if (!m || !m.branch || !m.repoRoot) throw new Error(`@${name} has no branch to merge`);
    const land = await workerLanding(m);
    if (land?.dirty) throw new Error(`@${name} has uncommitted changes in its worktree; commit them first`);
    if (land && land.merged) throw new Error(`@${name}'s work is already merged`);
    const at = async (file) => {
      const { code, stdout } = await gitIn(m.repoRoot)(['rev-parse', '--git-path', file]);
      if (code !== 0) throw new Error(`Not merged: git did not say whether something else is under way in ${m.repoRoot}. Try again.`);
      return path.resolve(m.repoRoot, stdout.trim());
    };
    const mergeHead = await at('MERGE_HEAD');
    for (const [file, what] of Object.entries(UNDER_WAY)) {
      if (fs.existsSync(await at(file))) throw new Error(`Not merged: a ${what} is already under way in ${m.repoRoot}. Finish or undo that one first; it was left as it is.`);
    }
    const r = await exec('git', ['-C', m.repoRoot, 'merge', '--no-ff', '--no-edit', m.branch], { timeout: 60000, allowFail: true });
    landingCache.delete(m.worktreePath);
    if (r.code !== 0) {
      const begun = fs.existsSync(mergeHead); // there was none before, so it is this one
      if (begun) await exec('git', ['-C', m.repoRoot, 'merge', '--abort'], { timeout: 10000, allowFail: true });
      throw new Error(`Merge of ${m.branch} failed${begun ? ' and was undone' : ', nothing was changed'}: ${(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ')}`);
    }
    return { merged: m.branch };
  }

  // Answers one open dialog on a chat host, the same op the chat's own approval card sends.
  async function answerChatDialog(chatId, dialogId, choiceId, message) {
    if (!/^c-[0-9a-f]{4,}$/i.test(String(chatId))) throw new Error('bad chat id');
    const reg = readJson(path.join(chatStateDir(), 'chats', `${chatId}.json`), null);
    if (!reg?.port || !reg?.token) throw new Error(`chat ${chatId} is not running`);
    return new Promise((resolve, reject) => {
      const sock = net.connect(reg.port, '127.0.0.1');
      let buf = '';
      const done = (err, v) => { clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve(v); };
      const timer = setTimeout(() => done(new Error('chat host did not answer')), 4000);
      sock.on('error', (e) => done(e));
      sock.on('connect', () => {
        sock.write(JSON.stringify({ t: 'hello', v: 1, token: reg.token, client: 'cli' }) + '\n');
        sock.write(JSON.stringify({ t: 'req', id: 'a1', op: 'dialog_answer', dialog: String(dialogId), choice: String(choiceId), ...(message ? { message } : {}) }) + '\n');
      });
      sock.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          let m;
          try { m = JSON.parse(line); } catch { continue; }
          if (m.t === 'res' && m.id === 'a1') return m.ok ? done(null, true) : done(new Error(m.error || 'answer refused'));
        }
      });
    });
  }

  function liveMapFrom(terminals) {
    const map = {};
    for (const t of terminals) {
      if (t?.address) map[t.address] = t;
    }
    return map;
  }

  // herdr-chat registry: chats/<chat>.json = {chat, terminal, sessionFile, pid, cwd}. A herdr restart re-hosts the same
  // Claude session under a NEW terminal and chat id, so identity is the sessionFile, not the terminal.
  function readChatRegistry() {
    const dir = path.join(chatStateDir(), 'chats');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
    const out = [];
    for (const n of names) {
      const reg = readJson(path.join(dir, n), null);
      if (reg && typeof reg === 'object') out.push({ chatId: reg.chat || n.slice(0, -5), terminal: reg.terminal ?? null, sessionFile: reg.sessionFile ?? null, startedAt: Number(reg.startedAt) || 0, pid: reg.pid ?? null, cwd: reg.cwd ?? null });
    }
    return out;
  }

  // A chat host is a process of ours whose command line says herdr-chat. EPERM means another user's process: dead for us.
  // One ps call per pid, cached a few seconds (a watchdog tick).
  const hostPidCache = new Map();
  const noSessionFile = new Set();
  const pidAlive = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    const hit = hostPidCache.get(pid);
    if (hit && Date.now() - hit.at < 5000) return hit.ok;
    let ok = false;
    try {
      process.kill(pid, 0);
      const ps = spawnSync(PS, ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 });
      ok = ps.status === 0 && hostCommandRe.test(ps.stdout || '');
    } catch {}
    hostPidCache.set(pid, { at: Date.now(), ok });
    return ok;
  };
  // A registry entry names a terminal only while its host process lives or that live terminal sits in the chat's folder:
  // terminal addresses are reused, so an old entry must never claim a stranger's terminal.
  // Registries that recorded no pid fall back to the folder match; one with a pid stands or falls with that process.
  const trustedReg = (r, live) => (r.pid ? pidAlive(r.pid) : Boolean(live?.[r.terminal]?.cwd && r.cwd && live[r.terminal].cwd === r.cwd));

  // chatId/sessionFile of the chat hosted on `terminal` (or named `chatId`): newest trusted entry, live ones first.
  // {} when the registry has no match. `live` is the hc ls map when the caller has one.
  function chatIdentity({ terminal = null, chatId = null, live = null, registry = readChatRegistry() } = {}) {
    const hits = registry
      .filter((r) => (chatId ? r.chatId === chatId : terminal && r.terminal === terminal) && trustedReg(r, live))
      .sort((a, b) => (isLiveTerm(live?.[b.terminal]) - isLiveTerm(live?.[a.terminal])) || b.startedAt - a.startedAt);
    const hit = hits[0];
    return hit ? { chatId: hit.chatId, ...(hit.sessionFile ? { sessionFile: hit.sessionFile } : {}) } : {};
  }

  // Two records of one agent: its terminal changes when its chat moves. Without one of them there is nothing to protect.
  const sameAgent = (a, b) => !a || !b || a.terminal === b.terminal || Boolean(a.chatId && a.chatId === b.chatId);

  // Writes only what this process changed between `before` (a snapshot taken when it read members.json) and `after`
  // into a fresh members.json, so patches other processes made during our awaits survive. New members are inserted.
  // A name that was given to another agent meanwhile keeps that agent's record: what we did was to the one before it.
  function commitMembersDiff(swarmId, before, after) {
    const apply = (dst, was, now2) => {
      for (const k of new Set([...Object.keys(was ?? {}), ...Object.keys(now2 ?? {})])) {
        if (JSON.stringify(was?.[k]) === JSON.stringify(now2?.[k])) continue;
        if (now2?.[k] === undefined) delete dst[k]; else dst[k] = now2[k];
      }
    };
    updateMembers(appHome, swarmId, (fresh) => {
      if (after.coordinator && sameAgent(before.coordinator, fresh.coordinator)) { fresh.coordinator ??= {}; apply(fresh.coordinator, before.coordinator, after.coordinator); }
      fresh.members ??= {};
      for (const [n, rec] of Object.entries(after.members ?? {})) {
        if (!before.members?.[n] || !fresh.members[n]) fresh.members[n] = rec;
        else if (sameAgent(before.members[n], fresh.members[n])) apply(fresh.members[n], before.members[n], rec);
      }
    });
  }

  // Patches only the named fields of one record in a fresh members.json (never a stale whole copy), mirrors them into the
  // caller's copy, and reports what changed. undefined deletes a field. Writes nothing when nothing differs.
  function patchRecord(swarmId, who, fields, mirror = null) {
    let rec = null;
    let diff = [];
    let from = null;
    updateMembers(appHome, swarmId, (fresh) => {
      rec = who === 'coordinator' ? fresh.coordinator : fresh.members?.[who];
      if (!rec) return false;
      diff = Object.entries(fields).filter(([k, v]) => (v === undefined ? k in rec : rec[k] !== v));
      from = rec.terminal ?? null;
      for (const [k, v] of diff) { if (v === undefined) delete rec[k]; else rec[k] = v; }
      return diff.length > 0;
    });
    if (!rec) return { changed: false, from: null };
    if (mirror) for (const [k, v] of Object.entries(fields)) { if (v === undefined) delete mirror[k]; else mirror[k] = v; }
    return { changed: diff.length > 0, terminalMoved: diff.some(([k]) => k === 'terminal'), from };
  }

  /** `who` has read the board up to `seq`; never moves back. `mirror` is the caller's own copy of members.json. */
  function markRead(swarmId, who, seq, mirror) {
    const recordIn = (data) => (who === 'coordinator' ? data.coordinator : data.members?.[who]);
    const rec = recordIn(mirror);
    if (!rec || seq <= (rec.lastReadSeq || 0)) return;
    rec.lastReadSeq = seq;
    updateMembers(appHome, swarmId, (fresh) => {
      const mine = recordIn(fresh);
      if (!mine || seq <= (mine.lastReadSeq || 0)) return false;
      mine.lastReadSeq = seq;
    });
  }

  /** Whether a record that names a chat names another one than `who`, as chatIdentity says it. Terminal numbers are reused. */
  const namesAnother = (rec, who) => Boolean(rec?.chatId || rec?.sessionFile)
    && !(who.chatId && who.chatId === rec.chatId) && !(who.sessionFile && who.sessionFile === rec.sessionFile);

  // herdr-chat's list, read once for each answer of `hc ls`: the resolver runs for every agent every few seconds.
  const registries = new WeakMap();
  const registryOf = (terminals) => registries.get(terminals) ?? registries.set(terminals, readChatRegistry()).get(terminals);
  /** Numbers are given out again: `terminal` is another chat's when herdr-chat's list says so. `hc ls` shows no labels. */
  function takenBy(terminals, live, terminal, rec) {
    if (!rec.chatId || !isLiveTerm(live[terminal])) return false;
    const registry = registryOf(terminals);
    // Trust asks `ps`, so only an entry that names another chat is asked about. No trusted entry: nobody has taken it.
    return registry.some((r) => r.terminal === terminal && namesAnother(rec, r) && trustedReg(r, live))
      && namesAnother(rec, chatIdentity({ terminal, live, registry }));
  }

  // One record (coordinator or member): its stored terminal if live (backfilling a missing chat identity from the
  // registry), else the live terminal of the same chat (same sessionFile, or same chatId), persisted to members.json.
  // `terminals` = the `hc ls` list. An empty list means hc could not be asked, so the stored terminal stands unverified.
  function resolveRecordTerminal(swarmId, membersData, who, terminals) {
    const rec = who === 'coordinator' ? membersData.coordinator : membersData.members?.[who];
    if (!rec) return { terminal: null, unresolved: true, reason: 'no such record' };
    if (!terminals.length) return { terminal: rec.terminal ?? null, verified: false, unresolved: !rec.terminal };
    const live = liveMapFrom(terminals);
    const taken = takenBy(terminals, live, rec.terminal, rec);
    if (!taken && rec.terminal && isLiveTerm(live[rec.terminal])) {
      const noSf = `${swarmId}/${who}/${rec.chatId}`;
      if ((!rec.sessionFile || !rec.chatId) && !noSessionFile.has(noSf)) {
        const id = chatIdentity({ terminal: rec.terminal, chatId: rec.chatId ?? null, live });
        const fields = {};
        if (!rec.chatId && id.chatId) fields.chatId = id.chatId;
        if (!rec.sessionFile && id.sessionFile) fields.sessionFile = id.sessionFile;
        if (Object.keys(fields).length) patchRecord(swarmId, who, fields, rec);
        // A chat whose registry entry has no sessionFile (agy, pi) will not grow one: stop rescanning for it.
        else if (rec.chatId && !rec.sessionFile) noSessionFile.add(noSf);
      }
      return { terminal: rec.terminal, verified: true };
    }
    if (!rec.chatId && !rec.sessionFile) return { terminal: rec.terminal ?? null, unresolved: true, reason: `terminal ${rec.terminal ?? '?'} is not live and no chat identity is recorded` };
    const hit = registryOf(terminals)
      .filter((r) => r.terminal && isLiveTerm(live[r.terminal]) && trustedReg(r, live) && ((rec.sessionFile && r.sessionFile === rec.sessionFile) || (rec.chatId && r.chatId === rec.chatId)) && !takenBy(terminals, live, r.terminal, rec))
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    if (!hit && taken) return { terminal: null, unresolved: true, taken: true, reason: `terminal ${rec.terminal} is another chat's now, and its own chat was not found` };
    if (!hit) return { terminal: rec.terminal ?? null, unresolved: true, reason: `terminal ${rec.terminal ?? '?'} is not live and its chat has no live terminal` };
    const res = patchRecord(swarmId, who, { terminal: hit.terminal, chatId: hit.chatId, ...(hit.sessionFile ? { sessionFile: hit.sessionFile } : {}) }, rec);
    if (res.terminalMoved) {
      if (who === 'coordinator') {
        updatePlan(appHome, swarmId, (plan) => {
          if (!plan.coordinatorTerminal || plan.coordinatorTerminal === hit.terminal) return false;
          plan.coordinatorTerminal = hit.terminal;
        });
      }
      appendPost(appHome, swarmId, { ts: now(), from: 'watchdog', to: [], text: `${who} moved ${res.from} -> ${hit.terminal}`, channel: 'system', kind: 'system' });
    }
    return { terminal: hit.terminal, verified: true, ...(res.terminalMoved ? { rebound: { from: res.from, to: hit.terminal } } : {}) };
  }

  // The one resolver every wake path uses. Mutates membersData when given (callers hold a copy they write later).
  async function resolveCoordinatorTerminal(swarmId, { membersData = null, terminals = null } = {}) {
    const md = membersData ?? readMembers(appHome, swarmId);
    if (!md?.coordinator) return { terminal: null, unresolved: true, reason: 'no coordinator' };
    return resolveRecordTerminal(swarmId, md, 'coordinator', terminals ?? (await listHcTerminals()));
  }

  // Rebinds every member whose terminal died but whose chat lives on elsewhere, and backfills missing identities.
  async function rebindMembers(swarmId, membersData, terminals) {
    const moved = [];
    for (const [name, m] of Object.entries(membersData.members ?? {})) {
      if (!m || m.status === 'killed') continue;
      const r = resolveRecordTerminal(swarmId, membersData, name, terminals);
      if (r.rebound) moved.push({ name, ...r.rebound });
    }
    return moved;
  }

  // The alerted keys survive an MCP restart: <swarm>/watchdog.json.
  const alertedFile = (swarmId) => path.join(swarmDir(appHome, swarmId), 'watchdog.json');
  function saveAlerted(swarmId, meta) {
    try { writeAtomic(alertedFile(swarmId), JSON.stringify(Object.fromEntries(meta.rateLimitAlerted))); } catch {}
  }
  // It only keeps an alert from being said twice, so a damaged one counts as empty and stops nothing.
  function readAlerted(swarmId) {
    let saved = null;
    try { saved = readJson(alertedFile(swarmId), null); } catch {}
    return new Map(saved && typeof saved === 'object' ? Object.entries(saved) : []);
  }

  /**
   * Whose terminal `me` is in this quest: 'coordinator', an active member's name, or null. The chat living there decides
   * (its session or chat id); the recorded terminal number only when no record knows that chat, because numbers are reused.
   */
  function seatIn(swarmId, me, mine = chatIdentity({ terminal: me })) {
    const { coordinator, members } = readMembers(appHome, swarmId) ?? {};
    const seats = [['coordinator', coordinator], ...Object.entries(members ?? {}).filter(([, m]) => m?.status !== 'killed')];
    const sameChat = (rec) => (mine.sessionFile && mine.sessionFile === rec?.sessionFile) || (mine.chatId && mine.chatId === rec?.chatId);
    const seat = seats.find(([, rec]) => sameChat(rec)) ?? seats.find(([, rec]) => rec?.terminal === me);
    return seat?.[0] ?? null;
  }

  let above = []; // the processes above this one: the same as long as it runs
  /** The chats this process runs in, the nearest first, from the processes above it and the chat registry. Empty when ps gave no answer. */
  function chatsAbove() {
    const chats = readChatRegistry().filter((r) => r.pid);
    if (chats.length && !above.length) above = parentPids();
    return chats.filter((r) => above.includes(r.pid) && pidAlive(r.pid)).sort((a, b) => above.indexOf(a.pid) - above.indexOf(b.pid) || b.startedAt - a.startedAt);
  }
  let app = null; // whether the Herdr app itself started this command, as its buttons do; null when ps gave no answer
  function startedByApp() {
    if (app === null) {
      const command = String(parentCommand() ?? '').trim();
      if (command) app = /\/Herdr\.app\/Contents\/MacOS\/|(^|\/)herdr-app$/.test(command);
    }
    return app === true;
  }
  /**
   * Who calls: { me }, the terminal. Codex starts its MCP server without HC_TERMINAL_ID, so in a quest with side quests,
   * where more than one coordinates, the chat above this process says it then, and { unknown } when nothing does. { me: null }
   * is the person's app, and in any other quest everybody without an id. "always": the chat above says it in every quest, for
   * what nobody may say in another one's name. Asks ps, so call it before taking the lock.
   */
  function callerIn(swarmId, { always = false } = {}) {
    if (env.HC_TERMINAL_ID) return { me: env.HC_TERMINAL_ID };
    if (!always && (!readPlan(appHome, swarmId)?.sideQuests || startedByApp())) return { me: null };
    const me = chatsAbove()[0]?.terminal ?? null;
    return me ? { me } : { me, unknown: true };
  }

  // Runs in the coordinator's own terminal. Also true for the app and, in a quest without side quests, without HC_TERMINAL_ID
  // (a script, tests), and for a quest that never recorded a coordinator, except in the terminal of one of its members.
  function isCoordinatorProcess(swarmId) {
    const { me, unknown } = callerIn(swarmId);
    if (!me) return !unknown;
    const seat = seatIn(swarmId, me);
    if (seat) return seat === 'coordinator';
    return !(readMembers(appHome, swarmId)?.coordinator?.terminal ?? readPlan(appHome, swarmId)?.coordinatorTerminal);
  }

  const nobodyKnows = (what, person = '') => Object.assign(new Error(`${what}, and the engine cannot tell which agent is calling.${person}`), { unknownCaller: true });

  /** null in the coordinator's terminal, else what makes the error. Asks ps, so call it before taking the lock. */
  function coordinatorOnly(id) {
    if (isCoordinatorProcess(id)) return null;
    const { me, unknown } = callerIn(id);
    if (unknown) return (what) => nobodyKnows(`${what} is for the coordinators only`, ' Are you a person? Use the buttons in the Quest panel, or the coordinator\'s terminal inside Herdr.');
    const member = seatIn(id, me);
    return (what, instead) => new Error(`${what} is for the coordinator only: ${member ? instead
      : `this terminal (${me}) is not the coordinator's. If you replaced the coordinator, take its seat first: swarm_plan with swarm_id: "${id}", title: "${readPlan(appHome, id)?.title}" and coordinator_terminal: "${me}". Then try again.`}`);
  }

  function requireCoordinator(id, what, instead) {
    const refusal = coordinatorOnly(id);
    if (refusal) throw refusal(what, instead);
  }

  function touchWatchdog(swarmId) {
    if (!watchedSwarms.has(swarmId)) {
      watchedSwarms.set(swarmId, { rateLimitAlerted: readAlerted(swarmId) });
    }
    if (watchdogTimer || watchdogMs <= 0) return;
    watchdogTimer = setInterval(() => {
      runWatchdogTick().catch(() => {});
    }, watchdogMs);
    watchdogTimer.unref?.();
  }

  /** This process looks after the quest now, and says so. `late`: only when nobody has for WATCH_MS, so one of several does. */
  function takesWatch(swarmId, { late = false } = {}) {
    let mine = true;
    updateRun(appHome, swarmId, (run) => {
      mine = !late || (Boolean(run.watchedAt) && now() - run.watchedAt >= WATCH_MS);
      if (!mine && run.watchedAt) return false;
      run.watchedAt = now();
    });
    return mine;
  }

  function stopWatchdogIfEmpty() {
    if (watchedSwarms.size === 0 && watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  // opts.swarmId limits the pass to one swarm; opts.rateLimitOnly skips the stall check (early passes after swarm_add).
  async function runWatchdogTick(opts = {}) {
    if (!watchedSwarms.size) {
      stopWatchdogIfEmpty();
      return [];
    }
    const terminals = await listHcTerminals();
    const liveMap = liveMapFrom(terminals);
    const alerts = [];
    for (const [swarmId, meta] of [...watchedSwarms.entries()]) {
      if (opts.swarmId && opts.swarmId !== swarmId) continue;
      const { plan, membersData, damaged } = lookAt(appHome, swarmId);
      if (damaged) continue; // the others still count, and this one again once it can be read
      if (!membersData) {
        watchedSwarms.delete(swarmId);
        continue;
      }
      await handOver(swarmId).catch((e) => questLog.log('status', { swarmId, why: 'hand-over', error: e.message }));
      // One process looks after a quest: the coordinator's, and in one with side quests the first of theirs when it is gone.
      const boss = plan?.sideQuests && !isLiveTerm(liveMap[membersData.coordinator?.terminal]) ? readLists(appHome, swarmId, plan).quests.map((q) => q.coordinator).find((n) => n && membersData.members[n]?.status !== 'killed' && isLiveTerm(liveMap[membersData.members[n]?.terminal])) ?? 'coordinator' : 'coordinator';
      if (plan?.sideQuests && leadHere(swarmId) !== boss) {
        // Another coordinator's process steps in when nobody has looked for a while, whatever the reason.
        if (opts.rateLimitOnly || !leadHere(swarmId) || !takesWatch(swarmId, { late: true })) continue;
        meta.rateLimitAlerted = readAlerted(swarmId); // the other one said these already
      } else if (plan?.sideQuests && !opts.rateLimitOnly) takesWatch(swarmId);
      await rebindMembers(swarmId, membersData, terminals);
      const activeEntries = Object.entries(membersData.members ?? {}).filter(([, m]) => m && m.status !== 'killed');
      if (!activeEntries.length) {
        watchedSwarms.delete(swarmId);
        continue;
      }

      // Check idle/done/error workers for provider rate-limit / quota exhaustion
      for (const [wName, m] of activeEntries) {
        const live = m.terminal ? liveMap[m.terminal] : null;
        const seen = `${m.status ?? ''}/${live?.status ?? 'gone'}/${live?.state ?? ''}`;
        if (lastStatus.get(`${swarmId}/${wName}`) !== seen) {
          questLog.log('status', { swarmId, name: wName, provider: m.provider, member: m.status, hc: live?.status ?? 'gone', state: live?.state, from: lastStatus.get(`${swarmId}/${wName}`) });
          lastStatus.set(`${swarmId}/${wName}`, seen);
        }
        const rl = live?.status === 'working' ? null : (await inspectWorker(m, live))?.rateLimit;
        if (!rl) {
          if (meta.rateLimitAlerted?.delete(wName)) saveAlerted(swarmId, meta);
          continue;
        }
        const rlKey = `${m.provider}:${rl.message || 'rate-limited'}`;
        if (meta.rateLimitAlerted?.get(wName) === rlKey) continue;
        questLog.log('status', { swarmId, name: wName, why: 'rate limited', provider: m.provider, reason: rl.message });

        const availableProviders = await openProviders(plan);
        const nextProvider = pickFallbackProvider({
          currentProvider: m.provider,
          availableProviders,
          failover: m.fallbackProviders ?? plan?.failover ?? null,
        });

        let autoSwitched = null;
        let refused = null;
        if (plan?.autoFailover && nextProvider) {
          const sw = await runSwarmSwitch({
            swarm_id: swarmId,
            name: wName,
            provider: 'auto',
            reason: rl.message || `${m.provider} quota reached`,
            continue_now: true,
          }).catch((e) => ({ skipped: [{ reason: e.message }] }));
          if (sw.switched?.length) { autoSwitched = sw.switched[0]; await redraw(swarmId); }
          else refused = sw.skipped[0] ?? null;
          questLog.log('status', { swarmId, name: wName, why: 'failover', to: nextProvider, switched: autoSwitched, ...(refused ? { refused: refused.reason } : {}) });
        }

        const freshMembers = readMembers(appHome, swarmId);
        const coordRes = boss === 'coordinator' ? await resolveCoordinatorTerminal(swarmId, { membersData: freshMembers ?? membersData, terminals }) : membersData.members[boss];
        const coordTerm = coordRes.terminal;
        const returns = usedUp(readUsage(appHome), m.provider, m.model, now())?.until;
        const text = autoSwitched
          ? `@${boss} [auto-failover] @${wName} hit ${autoSwitched.from} quota and seamlessly switched to ${autoSwitched.to} (same worktree & context, continuing now).`
          : `@${boss} [rate-limit] @${wName} hit ${m.provider} quota (${rl.message || 'rate limited'}).${refused ? ` It was not switched by itself: ${refused.reason.replace(/\.$/, '')}.` : ''}${refused?.works && !refused.works.length ? '' : ` Switch with swarm_switch(swarm_id="${swarmId}", name="${wName}", provider="${refused?.works?.[0].provider ?? (nextProvider || 'claude')}"${refused?.works ? `, model="${refused.works[0].model}"` : ''}${plan?.agents ? ', reason="its quota is used up"' : ''}).`}${returns ? ` Without a switch it can go on ${clock(returns)}.` : ''}`;

        const entry = appendPost(appHome, swarmId, {
          ts: now(),
          from: 'watchdog',
          to: [boss],
          text,
          channel: 'system',
          kind: 'rate-limit',
        });
        meta.rateLimitAlerted?.set(wName, rlKey);
        saveAlerted(swarmId, meta);
        let delivered = false;
        if (coordTerm) {
          const envelope = swarmEnvelope({ id: swarmId, seq: entry.seq, from: 'watchdog', kind: 'rate-limit' }, text);
          const r = await exec('hc', ['send', coordTerm, envelope], { timeout: 10000, allowFail: true });
          delivered = r.code === 0;
        }
        alerts.push({
          swarmId,
          seq: entry.seq,
          kind: 'rate-limit',
          worker: wName,
          delivered,
          ...(coordRes.unresolved ? { unresolved: coordRes.reason } : {}),
          autoSwitched,
          rateLimit: rl,
        });
      }

      if (opts.rateLimitOnly) continue;
      await sideTick(swarmId);
      if (!plan?.sideQuests && stageOf(plan) === 'forge') await tellOfQuiet(swarmId, terminals).catch((e) => questLog.log('status', { swarmId, why: 'silent agents', error: e.message }));
      if (sq.pausedBy(readRun(appHome, swarmId).pause)) continue; // whoever rests now is not stuck
      await remindOfSilent(swarmId, terminals);
      const freshMembers = readMembers(appHome, swarmId);
      if (!freshMembers) continue;
      const posts = readPosts(appHome, swarmId);
      const diag = diagnoseStall({
        members: freshMembers.members,
        liveMap,
        posts,
        coordinatorLastReadSeq: freshMembers.coordinator?.lastReadSeq ?? 0,
        held: heldAgents(appHome),
        chat: newChat(plan) ? readRun(appHome, swarmId) : null,
      });
      if (!diag) continue;
      const coordRes = boss === 'coordinator' ? await resolveCoordinatorTerminal(swarmId, { membersData: freshMembers, terminals }) : freshMembers.members[boss];
      const coordTerm = coordRes.terminal;
      // Each thing is said once, whatever is posted after it and whichever process looks; once more only when it did not arrive.
      const own = new Set(posts.filter((p) => p.from === 'watchdog').map((p) => p.seq));
      const items = [
        ...diag.stopped.map((n) => `ended ${n} ${freshMembers.members[n].terminal}`),
        ...diag.unaddressedSeqs.filter((seq) => !own.has(seq)).map((seq) => `post ${seq}`),
        ...Object.entries(diag.unreadMentions).flatMap(([n, seqs]) => seqs.filter((seq) => !own.has(seq)).map((seq) => `unread ${n} ${seq}`)),
      ];
      const entry = withSwarmLock(appHome, swarmId, () => {
        const before = readRun(appHome, swarmId).told.stall;
        const fresh = before?.by !== coordTerm || items.some((i) => !before.items.includes(i));
        if (!items.length || (!fresh && (before.arrived || before.n >= MOST_TOLD || now() - before.at < TELL_AGAIN_MS))) return null;
        updateRun(appHome, swarmId, (r) => { r.told.stall = { by: coordTerm, items, at: now(), n: fresh ? 1 : before.n + 1, arrived: false }; });
        const again = plan?.sideQuests ? 'Ask for the next step (swarm_side_quest with do="next"): it says whom to start again, under the same name.' : 'To go on: commit and merge what is left in its worktree, stop it with swarm_kill, then start it again with swarm_add.';
        return appendPost(appHome, swarmId, { ts: now(), from: 'watchdog', to: [boss], text: `@${boss} [stall] ${diag.reason}${diag.stopped.length ? `. ${again}` : ''}`, channel: 'system', kind: 'stall' });
      });
      if (!entry) continue;
      questLog.log('status', { swarmId, why: 'stall', reason: diag.reason });
      let delivered = false;
      if (coordTerm) {
        const envelope = swarmEnvelope({ id: swarmId, seq: entry.seq, from: 'watchdog', kind: 'stall' }, entry.text);
        const r = await exec('hc', ['send', coordTerm, envelope], { timeout: 10000, allowFail: true });
        delivered = r.code === 0;
        if (delivered) updateRun(appHome, swarmId, (r) => { if (r.told.stall) r.told.stall.arrived = true; });
      }
      alerts.push({ swarmId, seq: entry.seq, delivered, ...(coordRes.unresolved ? { unresolved: coordRes.reason } : {}), ...diag });
    }
    stopWatchdogIfEmpty();
    return alerts;
  }

  /** Tells the coordinator once who has not answered the newest version of the plan; again only when that did not arrive. */
  async function remindOfSilent(swarmId, terminals) {
    if (!silentIn(swarmId).length || !(await resolveCoordinatorTerminal(swarmId, { terminals })).terminal) return;
    const entry = withSwarmLock(appHome, swarmId, () => {
      const { asks, owing = [] } = teamNow(swarmId) ?? {};
      const { members } = readMembers(appHome, swarmId);
      const silent = owing.filter((name) => now() - Math.max(asks.at, members[name].addedAt ?? 0) >= SILENT_MS);
      const before = readRun(appHome, swarmId).told.version;
      const isNew = silent.some((name) => before?.n !== asks.n || before.silent[name] !== members[name].briefSeq);
      if (!silent.length || (!isNew && (before.arrived || before.tries >= MOST_TOLD))) return null;
      updateRun(appHome, swarmId, (r) => { r.told.version = { n: asks.n, silent: Object.fromEntries(silent.map((name) => [name, members[name].briefSeq])), tries: isNew ? 1 : before.tries + 1, arrived: false }; });
      return appendPost(appHome, swarmId, { ts: now(), from: 'watchdog', to: ['coordinator'], text: `@coordinator ${teamFailures(swarmId, { asks, owing: silent, open: [] })[0]}`, channel: 'system', kind: 'system' });
    });
    if (!entry) return;
    const { delivered } = await deliver(swarmId, readMembers(appHome, swarmId), entry);
    if (delivered.length) updateRun(appHome, swarmId, (r) => { if (r.told.version) r.told.version.arrived = true; });
  }

  /** A server that starts again looks after its coordinator's quests that wait for answers: until the next tool call nobody else would say who is silent. */
  function watchAgain() {
    const me = env.HC_TERMINAL_ID ?? chatsAbove()[0]?.terminal;
    const mine = me && chatIdentity({ terminal: me });
    for (const { swarmId } of me ? listSwarms(appHome) : []) {
      try { if (silentIn(swarmId).length && seatIn(swarmId, me, mine) === 'coordinator') touchWatchdog(swarmId); } catch {} // one that cannot be read stops nothing
    }
  }

  // Why a provider and model cannot run now, also on a quest without rules: its quota, or it did not start in this quest.
  function modelStop(failed = {}) {
    const usage = readUsage(appHome);
    return (provider, model) => {
      const why = failed[`${provider} ${model}`] ?? failed[`${provider} default`];
      return usedUp(usage, provider, model, now()) ?? (why ? { text: `${provider} ${model} did not start: ${why}` } : null);
    };
  }

  async function runSwarmModels({ swarm_id, count = 2, not = [] } = {}) {
    const failed = swarm_id === undefined ? {} : loadGatePlan(swarm_id).plan.failedStarts;
    if (!Number.isInteger(count) || count < 1 || count > 3) throw new Error('count is how many different models you need: 1, 2 or 3.');
    if (!Array.isArray(not) || not.some((m) => !VALID_PROVIDERS.has(m?.provider) || m.provider === 'auto' || !m.model || Object.keys(m).length > 2)) throw new Error('not is a list of { provider, model }, with claude, agy or codex as provider.');
    const providers = await detectAvailableProviders();
    let agyRes = { code: 1, stdout: '' };
    try {
      agyRes = await exec('agy', ['models'], { timeout: 10000, allowFail: true });
    } catch {}
    const agyModels = agyRes.code === 0 ? parseAgyModels(agyRes.stdout) : [];
    const agyAvailable = (agyRes.code === 0 && agyModels.length > 0) || Boolean(providers.agy?.available);
    if (agyAvailable) providers.agy = { ...providers.agy, available: true };
    const availableProviders = ['claude', 'agy', 'codex'].filter((p) => providers[p]?.available);
    const byId = new Set(agyModels.map((m) => m.id));
    const pickFirst = (candidates) => candidates.find((id) => byId.has(id)) ?? null;
    const coordAgy = pickFirst(['gemini-pro-orchestrator', 'gemini-4-carbon-high', 'gemini-4-neon-high']);
    const workerAgy = pickFirst(['gemini-4-neon-high', 'gemini-4-hydrogen-high', 'gemini-4-neon-medium']);
    const verifierAgy = pickFirst(['gemini-4-carbon-high', 'claude-opus-5-5-high']);
    const answer = {
      agyAvailable,
      availableProviders,
      providers,
      defaultFailover: DEFAULT_FAILOVER_ORDER,
      agy: agyModels,
      quota: Object.fromEntries(['claude', 'agy', 'codex'].map((p) => [p, quotaOf(readUsage(appHome), p, now())])),
      claude: [
        { id: 'opus', displayName: 'Claude Opus (default)', provider: 'claude', tier: 'orchestrator' },
        { id: 'sonnet', displayName: 'Claude Sonnet', provider: 'claude', tier: 'fast' },
        { id: 'haiku', displayName: 'Claude Haiku', provider: 'claude', tier: 'lightweight' },
      ],
      codex: [
        { id: 'default', displayName: 'Codex CLI default (--no-daemon)', provider: 'codex', tier: 'flagship' },
      ],
      recommendations: {
        coordinator: {
          ...(providers.claude?.available || agyAvailable ? { claude: 'opus' } : {}),
          ...(providers.codex?.available && !providers.claude?.available ? { codex: 'default' } : {}),
          agy: agyAvailable ? coordAgy : null,
        },
        workers: {
          agy: agyAvailable ? workerAgy : null,
          ...(providers.claude?.available || agyAvailable ? { claude: 'sonnet' } : {}),
          ...(providers.codex?.available && !providers.claude?.available ? { codex: 'default' } : {}),
        },
        verifier: {
          agy: agyAvailable ? verifierAgy : null,
          ...(providers.claude?.available || agyAvailable ? { claude: 'opus' } : {}),
          codex: 'default',
        },
      },
    };
    return { ...answer, different: pickModels(answer, { count, not, usedUp: modelStop(failed) }) };
  }

  function runSwarmList(args) {
    return {
      swarms: listSwarms(appHome, {
        cwd: args.cwd || null,
        activeOnly: Boolean(args.active_only),
      }),
    };
  }

  function validateProviderList(list, fieldName) {
    if (list === undefined || list === null) return null;
    if (!Array.isArray(list)) throw new Error(`${fieldName} must be an array of providers (claude, agy, codex)`);
    return list.map((raw) => {
      const p = String(raw || '').trim();
      if (!VALID_PROVIDERS.has(p)) {
        throw new Error(`Invalid provider "${p}" in ${fieldName}: expected claude, agy, or codex`);
      }
      return p;
    });
  }

  function expandHome(p) {
    return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
  }

  // ~/.nova/worktrees.md registry: one table row per worktree; the file's other content stays untouched.
  const worktreesFile = () => env.NOVA_WORKTREES_FILE || path.join(os.homedir(), '.nova', 'worktrees.md');
  const tildePath = (p) => (p === os.homedir() || p.startsWith(os.homedir() + path.sep) ? '~' + p.slice(os.homedir().length) : p);
  const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

  function registerWorktree({ repoRoot, branch, worktreePath, base, task }) {
    try {
      // Tests must point NOVA_WORKTREES_FILE at a temp file; never write the real registry from a test run.
      if (!env.NOVA_WORKTREES_FILE && process.env.NODE_TEST_CONTEXT) return;
      const file = worktreesFile();
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch {}
      if (!text) text = '| Repo | Branch | Path | Base | Ports | Task | Status | PR |\n|---|---|---|---|---|---|---|---|\n';
      if (!text.endsWith('\n')) text += '\n';
      const row = `| ${[path.basename(repoRoot), branch, tildePath(worktreePath), base, '-', cell(task).slice(0, 80), 'active', ''].map(cell).join(' | ')} |\n`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text + row);
    } catch {}
  }

  // status: 'merged' marks the row; null drops it.
  function updateWorktreeRow(worktreePath, status) {
    try {
      const file = worktreesFile();
      const text = fs.readFileSync(file, 'utf8');
      const tp = tildePath(worktreePath);
      const out = [];
      for (const line of text.split('\n')) {
        const cells = line.startsWith('|') ? line.split('|').slice(1, -1).map((c) => c.trim()) : null;
        if (cells && cells.length >= 8 && cells[2] === tp) {
          if (status === null) continue;
          cells[6] = status;
          out.push(`| ${cells.join(' | ')} |`);
        } else out.push(line);
      }
      fs.writeFileSync(file, out.join('\n'));
    } catch {}
  }

  // A step title for the Quest panel from a worker's brief: its first line that is not a path or a label, cut short.
  function shortTaskTitle(brief, name, role) {
    const lines = String(brief ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    const line = lines.find((l) => !/^(repo|cwd|worktree|base|files?|log|branch)\s*:/i.test(l) && !/(^|\s)\/(Users|home|tmp|private)\//.test(l));
    const text = (line ?? '').replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' ');
    if (!text) return `${name}${role ? ` (${role})` : ''}`;
    return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
  }

  // The Quest panel's Plan tab shows plan_file; without one the swarm writes a short plan.md so the tab is never empty.
  // The steps of the plan's markdown file ("### Step N: name" blocks); [] with no file, an unreadable one, or the generated plan.md.
  function planFileSteps(plan) {
    if (!plan?.planFile) return [];
    return parseSteps(readText(plan.planFile));
  }

  // The plan's steps for the Quest panel, each with the workers doing it (see stepFor), from every brief on the board.
  function planStepsOf(plan, members, board) {
    const steps = planFileSteps(plan);
    if (!steps.length) return null;
    const briefs = {};
    for (const p of board) if (p?.kind === 'brief') for (const t of p.to ?? []) briefs[t] = p.text;
    const out = steps.map((s) => ({ id: s.id, title: stepName(s), workers: [] }));
    for (const [name, m] of Object.entries(members ?? {})) {
      const hit = stepFor(steps, { step: m?.step, brief: briefs[name] });
      if (hit) out[steps.indexOf(hit)].workers.push(name);
    }
    return out;
  }

  const stepOfMember = (plan, members, board, name) => planStepsOf(plan, members, board)?.find((s) => s.workers.includes(name))?.id ?? null;

  function writeGeneratedPlanFile(file, plan) {
    const tasks = Object.entries(plan.tasks ?? {});
    const threads = Array.isArray(plan.threads) ? plan.threads : [];
    const lines = [`# ${plan.title}`, ''];
    if (plan.goal?.line) lines.push(plan.goal.line, '');
    if (tasks.length) lines.push('## Steps', '', ...tasks.map(([n, t]) => `- **${n}**: ${typeof t === 'string' ? t : t?.title ?? ''}`), '');
    if (threads.length) lines.push('## Threads', '', ...threads.map((t) => `- ${typeof t === 'string' ? t : t?.title ?? t?.name ?? JSON.stringify(t)}`), '');
    fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
  }

  // Opens the Quest side panel on the coordinator's chat, the way `herdr-panel open quest` does: the panel header reads
  // data/panel/ask.json. Best effort: a missing panel or an unwritable folder never fails the plan.
  function askQuestPanel(terminal) {
    if (!terminal || env.HERDR_SWARM_NO_PANEL) return false;
    try {
      const dir = path.join(appHome, 'data', 'panel');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = path.join(dir, `.ask.json.${process.pid}.${Date.now()}.tmp`);
      fs.writeFileSync(tmp, `${JSON.stringify({ op: 'open', id: 'swarm', terminal, at: Date.now() }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, path.join(dir, 'ask.json'));
      return true;
    } catch {
      return false;
    }
  }

  // Back to drafting, keeping the Council round: a changed plan file does not undo the discussion behind it.
  const draftingCouncil = (plan) => ({ state: 'drafting', ...(plan.council?.round ? { round: plan.council.round } : {}) });

  // A new plan starts in the Summons (gate on) or straight in the forge (approval: false); an old plan keeps what it has.
  // approval: false is accepted only on a brand-new plan: once a quest was gated it stays gated (a re-plan resets the
  // Council to drafting, so "before the proposal" cannot be told apart from "after"). A new plan_file at the Council goes back to drafting.
  // `asked`: it was a question and is not any more, so whatever stage that reached, nothing is approved yet.
  function gateFields(existing, approval, { replanned = false, readers = false, asked = false } = {}) {
    const off = approval === undefined ? existing?.approval === false : approval === false;
    if (!existing) return off ? { approval: false, stage: 'forge' } : { stage: 'summons', council: { state: 'drafting' } };
    if (approval === false && existing.approval !== false && (existing.council || existing.stage)) {
      throw new Error(`approval cannot be switched off on a quest that started gated (stage ${existing.stage ?? 'unknown'}): only the person's approval in the Quest panel moves it on.`);
    }
    // While the Council still discusses (drafting) a new plan_file is just the draft: everyone stays at the table.
    if ((replanned && existing.stage === 'council' && existing.council?.state !== 'drafting') || (asked && !beforeApproval(existing))) {
      return { stage: readers ? 'archive' : 'summons', council: draftingCouncil(existing) };
    }
    return { ...(existing.stage ? { stage: existing.stage } : {}), ...(existing.council ? { council: existing.council } : {}), ...(off ? { approval: false } : {}) };
  }

  const lastStatus = new Map(); // 'swarm/name' -> last status the watchdog logged
  function runSwarmPlan(args) {
    const swarmId = args.swarm_id ? assertValidSwarmId(args.swarm_id) : generateSwarmId(args.title);
    const coordTerminalOf = (existing) =>
      args.coordinator_terminal !== undefined
        ? args.coordinator_terminal || null
        : existing?.coordinator?.terminal ?? env.HC_TERMINAL_ID ?? null;
    const identity = chatIdentity({ terminal: coordTerminalOf(readMembers(appHome, swarmId)) }); // asks ps, so before the lock
    // Any other chat but a member of this quest may take the coordinator's seat, for itself: that is how a new session replaces it.
    const { me } = callerIn(swarmId);
    const refusal = me && args.coordinator_terminal === me && !seatIn(swarmId, me) ? null : coordinatorOnly(swarmId);
    const { existingPlan, plan, membersData, paths, generatedPlanFile, coordTerminal } = withSwarmLock(appHome, swarmId, () => {
      const existingPlan = readPlan(appHome, swarmId);
      const existingMembers = readMembers(appHome, swarmId);
      const ts = now();
      const resolvedCwd = args.cwd ? path.resolve(args.cwd) : existingPlan?.cwd || process.cwd();
      const failover =
        args.failover !== undefined ? validateProviderList(args.failover, 'failover') : (existingPlan?.failover ?? null);
      const autoFailover =
        args.auto_failover !== undefined
          ? Boolean(args.auto_failover)
          : (existingPlan?.autoFailover ?? Boolean(failover?.length));
      const mergedTasks = {
        ...(existingPlan?.tasks ?? {}),
        ...(args.tasks && typeof args.tasks === 'object' ? args.tasks : {}),
      };
      const planFile =
        args.plan_file !== undefined
          ? String(args.plan_file || '').trim() ? path.resolve(expandHome(String(args.plan_file).trim())) : null
          : existingPlan?.planFile ?? null;
      if (existingPlan && refusal) {
        if (planFile !== (existingPlan.planFile ?? null)) throw refusal('Changing plan_file', 'send your change to @coordinator on the board instead.');
        if (coordTerminalOf(existingMembers) !== (existingMembers?.coordinator?.terminal ?? null)) throw refusal('Changing coordinator_terminal', 'post to @coordinator on the board instead.');
      }
      const runs = {
        autoFailover,
        cwd: resolvedCwd,
        worktreeRoot: args.worktree_root ? path.resolve(expandHome(String(args.worktree_root))) : existingPlan?.worktreeRoot ?? null,
        setup: args.setup !== undefined ? String(args.setup || '').trim() || null : existingPlan?.setup ?? null,
        base: args.base !== undefined ? String(args.base || '').trim() || null : existingPlan?.base ?? null,
      };
      const changed = existingPlan ? Object.entries(RUN_FIELDS).filter(([arg, key]) => args[arg] !== undefined && (runs[key] || null) !== (existingPlan[key] || null)) : [];
      if (changed.length && refusal) throw refusal(`Changing ${changed[0][0]}`, 'post to @coordinator on the board instead.');
      if (args.plan_file !== undefined) for (const keep of [keepFinishLine, keepEval]) keep(existingPlan ?? {}, planFile ? readText(planFile) ?? '' : '');
      const readers = Object.values(existingMembers?.members ?? {}).filter((m) => m.status !== 'killed' && !isChallenger(m.role)).length;
      const wasSmall = existingPlan?.smallJob;
      const smallJob = args.small_job === undefined || args.small_job === Boolean(wasSmall) ? wasSmall : args.small_job;
      if (smallJob !== wasSmall) {
        if (existingPlan && refusal) throw refusal('Changing small_job', 'post to @coordinator on the board instead.');
        checkSmallJob(existingPlan ?? (args.approval === false ? {} : null), smallJob, readers);
      }
      const wasRecipe = existingPlan?.recipe;
      const recipe = args.recipe ?? wasRecipe;
      if (recipe !== wasRecipe) {
        if (existingPlan && refusal) throw refusal('Changing recipe', 'post to @coordinator on the board instead.');
        checkRecipe(existingPlan ?? (args.approval === false ? {} : null), recipe, existingMembers);
      }
      // Fields other tools wrote (rules, finishLine, agents, ...) stay; only what is set below changes.
      const { failover: _f, planFile: _p, approval: _a, coordinator: _c, coordinatorTerminal: _t, ...kept } = existingPlan ?? {};
      const gated = !existingPlan && args.approval !== false;
      const plan = {
        ...kept,
        ...(gated ? { rules: RULES, wakes: true } : {}),
        ...(smallJob !== undefined ? { smallJob } : {}),
        ...(recipe !== undefined ? { recipe } : {}),
        id: swarmId,
        title: String(args.title),
        goal: {
          title: String(args.title),
          line: args.goal_line !== undefined ? String(args.goal_line) : existingPlan?.goal?.line || '',
        },
        tasks: mergedTasks,
        threads: Array.isArray(args.threads) ? args.threads : existingPlan?.threads ?? [],
        ...(failover ? { failover } : {}),
        ...(planFile ? { planFile } : {}),
        ...runs,
        createdAt: existingPlan?.createdAt ?? ts,
        updatedAt: ts,
        ...gateFields(existingPlan, args.approval, {
          replanned: (planFile ?? null) !== (existingPlan?.planFile ?? null) || smallJob !== wasSmall || recipe !== wasRecipe || changed.length > 0,
          readers: Object.keys(existingMembers?.members ?? {}).length > 0,
          asked: wasRecipe === 'question' && recipe !== wasRecipe,
        }),
      };
      const coordTerminal = coordTerminalOf(existingMembers);
      // The coordinator's chat identity survives a re-host under a new terminal; unchanged terminal keeps what was recorded.
      const prevCoord = existingMembers?.coordinator;
      const coordIdentity = prevCoord?.terminal === coordTerminal && prevCoord?.sessionFile
        ? { chatId: prevCoord.chatId, sessionFile: prevCoord.sessionFile }
        : identity;
      const membersData = {
        swarmId,
        coordinator: {
          name: 'coordinator',
          terminal: coordTerminal,
          ...(coordIdentity.chatId ? { chatId: coordIdentity.chatId } : {}),
          ...(coordIdentity.sessionFile ? { sessionFile: coordIdentity.sessionFile } : {}),
          provider:
            args.coordinator_provider !== undefined
              ? args.coordinator_provider || null
              : existingMembers?.coordinator?.provider ?? null,
          model:
            args.coordinator_model !== undefined
              ? args.coordinator_model || null
              : existingMembers?.coordinator?.model ?? null,
          lastReadSeq: existingMembers?.coordinator?.lastReadSeq ?? 0,
        },
        members: existingMembers?.members ?? {},
      };
      const paths = swarmPaths(appHome, swarmId);
      fs.mkdirSync(paths.logsDir, { recursive: true, mode: 0o700 });
      const generatedPlanFile = path.join(paths.dir, 'plan.md');
      // No plan_file given: keep a generated plan.md current, so the Plan tab always has something to show.
      if (!plan.planFile || plan.planFile === generatedPlanFile) {
        plan.planFile = generatedPlanFile;
        writeGeneratedPlanFile(generatedPlanFile, plan);
      }
      writePlan(appHome, swarmId, plan);
      writeMembers(appHome, swarmId, membersData);
      if (changed.length && newRules(existingPlan) && !beforeApproval(existingPlan) && existingPlan.recipe !== 'question') {
        const said = (value) => (value === null || value === undefined || value === '' ? 'nothing' : `"${value}"`);
        postDecision(swarmId, {
          kind: 'made',
          what: `Changed after you approved the plan: ${changed.map(([arg, key]) => `${arg} from ${said(existingPlan[key])} to ${said(plan[key])}`).join('; ')}.`,
          why: 'the coordinator set it with swarm_plan, which asks for no reason',
          evidence: 'the plan you approved has the first value, agents that start after this get the second',
          undo: 'swarm_plan with the value it had',
        });
      }
      return { existingPlan, plan, membersData, paths, generatedPlanFile, coordTerminal };
    });
    if (existingPlan?.stage && existingPlan.stage !== plan.stage) questLog.stage(swarmId, { from: existingPlan.stage, to: plan.stage, council: plan.council?.state ?? null, by: 'swarm_plan' });
    questLog.plan(swarmId, { title: plan.title, stage: stageOf(plan), council: plan.council?.state, approval: plan.approval !== false, existing: Boolean(existingPlan) });
    const warnings = [];
    if (!Object.keys(plan.tasks ?? {}).length && !planFileSteps(plan).length) warnings.push('tasks is empty: pass tasks {worker: "short step title"} so the Quest panel shows real steps (or give swarm_add a `task` per worker).');
    if (plan.planFile === generatedPlanFile) warnings.push('plan_file not set: a generated plan.md lists the steps. Write the real plan as a .md file and pass it as plan_file.');
    if (!(plan.threads ?? []).length) warnings.push('threads is empty: pass threads grouped by outcome so progress reads as what was achieved.');
    const panelOpened = existingPlan ? false : askQuestPanel(coordTerminal);
    return {
      swarmId,
      path: paths.dir,
      plan,
      coordinator: membersData.coordinator,
      ...(warnings.length ? { warnings } : {}),
      panelOpened,
    };
  }

  /**
   * The id of the chat that starts on `term`, asked for until it is there. `hc wait` cannot tell: a message to the caller ends
   * it too. An empty or unreadable answer is none; a terminal that has ended, or the time limit, throws with `noChat`: that
   * says nothing about the model, so it is no reason to use another one.
   */
  async function chatOf(term) {
    const end = Date.now() + chatReady.forMs;
    for (;;) {
      const t = await getHcTerminal(term);
      const id = t?.labels?.['herdr-chat.chat'];
      if (id) return id;
      if (t && !isLiveTerm(t)) throw Object.assign(new Error('its terminal ended before its chat was there'), { noChat: true });
      if (Date.now() >= end) break;
      await new Promise((r) => setTimeout(r, chatReady.everyMs));
    }
    // Labelling can fail while the chat itself works: then its own registry knows it.
    const { chatId } = chatIdentity({ terminal: term });
    if (!chatId) throw Object.assign(new Error(`its chat did not answer within ${Math.round(chatReady.forMs / 1000)} s, so it was ended. Start it again`), { noChat: true });
    return chatId;
  }

  /** What a chat runs now: { effort, model }, each null when it does not say. */
  async function runsNow(chatId) {
    const r = await exec(resolveHostBin(), ['inspect', '--chat', chatId, '--state-dir', chatStateDir(), '--timeout', '5'], { timeout: 10000, allowFail: true });
    const state = r.code === 0 ? parseJsonSafe(r.stdout)?.state : null;
    const model = state?.model?.id;
    // The host keeps the jobs that ended in the list while others run.
    const jobs = (Array.isArray(state?.tasks) ? state.tasks : []).filter((x) => !['done', 'failed'].includes(x?.status)).map((x) => String(x?.label ?? '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').replace(/"/g, "'").trim().slice(0, 80) || 'a job without a name');
    return { provider: state?.provider ?? null, effort: state?.thinking ?? null, model: typeof model === 'string' && model !== 'default' ? model : null, jobs };
  }

  /** Sets a chat's effort and reads it back. Throws when the chat does not take it. "none" sets nothing: then the model may not have any level. */
  async function setEffort(chatId, effort) {
    if (!chatId) throw new Error(`effort ${effort} could not be set: the agent has no chat id`);
    const host = (args, opts) => exec(resolveHostBin(), [args[0], '--chat', chatId, '--state-dir', chatStateDir(), ...args.slice(1)], { allowFail: true, ...opts });
    const ready = await host(['inspect', '--wait', 'phase=idle', '--timeout', '30'], { timeout: 35000 });
    const levels = ready.code === 0 ? parseJsonSafe(ready.stdout)?.state?.capabilities?.thinkingLevels : null;
    if (effort === 'none') {
      if (Array.isArray(levels) && levels.length) throw new Error(`the plan says that this model has no effort levels, and it offers ${levels.join(', ')}`);
      return;
    }
    if (Array.isArray(levels) && !levels.includes(effort)) throw new Error(`effort ${effort} could not be set: this model offers ${levels.join(', ') || 'no levels, so start it with effort "default" and say why in reason'}`);
    const set = await host(['op', 'set_thinking', JSON.stringify({ level: effort })], { timeout: 20000 });
    if (set.code !== 0) throw new Error(`effort ${effort} could not be set: ${(set.stderr || set.stdout || `exit ${set.code}`).trim().slice(0, 300)}`);
    const { effort: runs } = await runsNow(chatId);
    if (runs !== effort) throw new Error(`effort ${effort} could not be set: the chat runs ${runs ?? 'an unknown effort'}`);
  }

  // An agent whose provider has no quota left does not start. The board says once until when, so the quest can go on from there.
  function quotaRefusal(swarmId, name, why) {
    const text = `Waiting: ${why}. The quest keeps its place. Start the agents that need it after that, or use another provider with a reason.`;
    withSwarmLock(appHome, swarmId, () => {
      if (!readPosts(appHome, swarmId).some((p) => p.kind === 'rate-limit' && p.text === text)) appendPost(appHome, swarmId, { ts: now(), from: 'coordinator', to: [], text, channel: 'system', kind: 'rate-limit' });
    });
    return new Error(`@${name} was not started: ${why}. Wait until then, use another provider, or start it anyway: both need a reason, which is recorded as your decision.`);
  }

  // An agent that could not start as planned: said on the board, and remembered, because only then may it start differently.
  function startFailed(swarmId, name, start, err) {
    const why = `${start.provider} ${start.model} ${start.effort} did not start: ${err.message}`;
    if (start.planned && !err.noChat) updatePlan(appHome, swarmId, (p) => { p.agentFailures = { ...p.agentFailures, [start.planned]: why }; });
    appendPost(appHome, swarmId, { ts: now(), from: 'coordinator', to: ['coordinator'], text: `@coordinator @${name} did not start. ${why}`, channel: 'system', kind: 'blocked' });
  }

  // Whatever goes wrong on the way, the place that was reserved for the agent is free again.
  async function runSwarmAdd(args) {
    const place = { id: assertValidSwarmId(args.swarm_id), name: validateName(stripAt(args.name)), taken: null };
    try { return await startAgent(args, place); } catch (e) {
      // Until it is saved nobody else knows its terminal.
      const kept = place.undo && await place.undo();
      givePlaceBack(place, { failed: true });
      if (place.undo && isGone(place.id)) e.message = `@${place.name} was not started: the quest was closed while it was being started, so its terminal was ended.`;
      if (kept) e.message += `\nIt was stopped, but there is work in its worktree already, so that is still there: ${kept}`;
      throw e;
    }
  }

  async function startAgent(args, place) {
    const { id: swarmId, name } = place;
    const plan = readPlan(appHome, swarmId);
    const membersData = readMembers(appHome, swarmId);
    if (!plan || !membersData) {
      throw new Error(`Unknown swarm_id "${swarmId}": call swarm_plan first`);
    }
    const membersBefore = structuredClone(membersData);
    const seat = place.seat = seatFor(plan, name, args);
    if (seat) args = { ...args, workspace: args.workspace || (seat.leads ? 'inherit' : seat.lane === 'builder' ? 'worktree' : 'reviewer'), ...(seat.task ? { step: seat.task } : {}) };
    // Once the plan is approved it says what each agent starts with.
    const start = !beforeApproval(plan) && plan.agents ? startAs(withSwitches(plan), name, args, quotaStop(plan)) : null;
    if (start) args = { ...args, provider: start.provider, model: start.model, effort: start.effort };
    const model = oneModel(args.model && args.model !== 'default' ? args.model : null);
    const effort = args.effort && !['default', 'none'].includes(args.effort) ? args.effort : null;
    const fallbackProviders = validateProviderList(args.fallback_providers, 'fallback_providers');
    let provider = String(args.provider ?? 'auto').trim() || 'auto';
    if (provider === 'auto') {
      const open = await openProviders(plan);
      const coordPref = membersData.coordinator?.provider;
      let resolved = '';
      if (coordPref && open.includes(coordPref)) resolved = coordPref;
      else if (Array.isArray(fallbackProviders)) resolved = fallbackProviders.find((p) => open.includes(p)) ?? '';
      else if (Array.isArray(plan.failover)) resolved = plan.failover.find((p) => open.includes(p)) ?? '';
      if (!resolved) resolved = open[0] ?? '';
      if (!resolved) {
        const full = ['claude', 'agy', 'codex'].map((p) => quotaStop(plan)(p, null)?.text).filter(Boolean);
        throw new Error(`No installed provider found${full.length ? ' with quota left' : ''} (probed claude, agy, codex). ${full.length ? `Now ${full.join('; ')}.` : 'Pass provider explicitly or check CLI install.'}`);
      }
      provider = resolved;
    } else if (!VALID_PROVIDERS.has(provider)) {
      throw new Error(`Unsupported provider "${provider}": expected auto, claude, agy, or codex`);
    }
    const stop = quotaStop(plan)(provider, model);
    let decision = start?.decision ?? null;
    if (stop) {
      const reason = String(args.reason ?? '').trim();
      if (!reason) throw quotaRefusal(swarmId, name, stop.text);
      decision = { what: `Started @${name} on ${provider} although its quota shows as used up`, why: reason, ...decision, evidence: [decision?.evidence, stop.text].filter(Boolean).join('; ') };
    }
    // As in swarm_plan, only who leads says what the engine runs, and where. The person saw the plan's setup, and no other command.
    const its = (args.workspace || 'worktree') === 'worktree' ? ['setup', 'base', 'worktree_root'].filter((arg) => args[arg] !== undefined && String(args[arg] ?? '').trim() !== (plan[RUN_FIELDS[arg]] ?? '')) : [];
    if (its.length) requireLead(swarmId, `Starting an agent with its own ${its[0]}`, 'ask @coordinator on the board instead.');
    if (its.includes('setup') && String(args.setup ?? '').trim() && newRules(plan) && !beforeApproval(plan)) {
      const ownSetup = String(args.setup).trim();
      const what = `Started @${name} with its own setup command, which is not in the plan you approved: "${ownSetup}".`;
      decision = decision ? { ...decision, what: `${decision.what}. ${what}` } : { what, why: String(args.reason ?? '').trim() || 'no reason was given', evidence: 'setup in swarm_add' };
    }
    if (decision && !seat) requireCoordinator(swarmId, 'Starting an agent in another way than the approved plan says', 'ask @coordinator on the board instead.');
    const workspace = args.workspace || 'worktree';
    if (!VALID_WORKSPACES.has(workspace)) {
      throw new Error(`Invalid workspace "${workspace}": expected worktree, split, reviewer, or inherit`);
    }
    const noWriter = startRefusal(plan, workspace, name);
    if (noWriter) throw noWriter;
    if (beforeApproval(plan) && workspace !== 'reviewer') {
      throw new Error(`The plan is not approved yet (stage ${stageOf(plan)}), so only read-only researchers and reviewers can start: use workspace: "reviewer". Research first, write the plan, call swarm_propose, then wait at the Council for the person to approve. Writers start after approval.`);
    }
    // The plan's line says what an agent is. One it does not name is a tester when it is started as one, or for a step; else it only reads.
    const reads = start && !start.planned && !args.step ? 'researcher' : 'verifier';
    let role = String((start?.planned && start.role) || args.role || (workspace === 'reviewer' ? reads : 'worker')).trim() || 'worker';
    if (seat?.leads) role = 'coordinator';
    else if (seat?.lane === 'researcher') role = 'researcher';
    else if (['checker', 'prover'].includes(seat?.lane) && !isChecker(role)) role = 'verifier';
    const challenges = Boolean(plan.recipe) && isChallenger(role); // without a recipe the word means nothing
    if (beforeApproval(plan) && newRules(plan) && !challenges && isChallenger(role)) {
      throw notStarted(name, 'this quest was started without a recipe, and only a quest with one has challengers', `Call swarm_plan with swarm_id "${swarmId}", its title and recipe: "build" or "bug", and start it again.`);
    }
    if (beforeApproval(plan) && !challenges && !READ_ROLES.has(role.toLowerCase())) {
      throw new Error(`The plan is not approved yet (stage ${stageOf(plan)}), so a "${role}" cannot start: before approval only role researcher, reviewer or verifier (workspace "reviewer") may run${plan.recipe ? ', and a challenger' : ''}.`);
    }
    if (challenges && workspace !== 'reviewer') throw notStarted(name, 'it looks for what is wrong, so it only reads', 'Use workspace: "reviewer".');
    const clash = rivalClash(withSwitches(plan), membersData.members, { name, role, provider, model }, { approved: !beforeApproval(plan) });
    if (clash) throw new Error(`@${name} was not started: ${clash}.`);
    const existingMember = membersData.members?.[name];
    place.before = whoIs(existingMember);
    const terminals = await listHcTerminals();
    if (existingMember && existingMember.status !== 'killed') {
      const gone = terminals.length > 0 && !isLiveTerm(liveMapFrom(terminals)[existingMember.terminal]);
      if (seat?.lane && !gone && existingMember.lane === seat.lane && existingMember.step === seat.task) return wakeAgain(args, place, existingMember, terminals, plan);
      if (!seat || !gone) throw new Error(`Worker "@${name}" is already active in swarm "${swarmId}"`);
    }
    if (plan.smallJob && beforeApproval(plan) && !isChallenger(role) && Object.values(membersData.members ?? {}).some((m) => m.status !== 'killed' && !isChallenger(m.role))) {
      throw new Error('A small job has one researcher, and it is here already. Does it need more? Then it is no small job: call swarm_plan with small_job: false, add them and let the Council meet.');
    }
    const stepArg = args.step != null && String(args.step).trim() ? String(args.step).trim() : null;
    const planSteps = planFileSteps(plan);
    if (stepArg && planSteps.length && !stepFor(planSteps, { step: stepArg })) {
      throw new Error(`step ${stepArg} is not in the plan file: use a step number or name from it (${planSteps.map((s) => `${s.id} ${stepName(s)}`).join(', ')})`);
    }

    const leftHere = workspace === 'worktree' ? await leftBefore(swarmId, plan, membersData.members, name, seat?.task) : '';
    const { newest: planNow } = teamNow(swarmId, plan) ?? {};
    const readsPlan = planNow ? `\n\nThe team answers each version of the plan, and you do too. Read v${planNow.n}: ${versionFile(swarmId, planNow.n)}\n${answerForm(swarmId, planNow.n)}` : '';
    takePlace(place, {
      terminals,
      free: args.ignore_memory_guard && !plan.sideQuests ? null : await freeMemory(),
      most: Number.isInteger(args.max_workers) && args.max_workers > 0 ? args.max_workers : sq.MAX_AGENTS,
      provider,
      model,
    });

    const paths = swarmPaths(appHome, swarmId);
    fs.mkdirSync(paths.logsDir, { recursive: true, mode: 0o700 });
    const baseCwd = seat?.at ?? (plan.cwd || process.cwd());
    let targetCwd = baseCwd;
    let worktreeInfo = null;

    if (workspace === 'worktree') {
      const top = await exec('git', ['-C', baseCwd, 'rev-parse', '--show-toplevel'], { timeout: 10000 });
      const repoRoot = top.stdout.trim();
      // In a side quest a step builds on what is merged so far, and on what an earlier builder of it left.
      const baseRef = String(args.base ?? (seat ? await leftBranch(membersData.members, seat.task, repoRoot) : plan.base) ?? '').trim();
      if (baseRef.startsWith('-')) throw new Error(`Invalid base "${baseRef}": must not start with "-"`);
      if (baseRef) {
        const remotes = (await exec('git', ['-C', repoRoot, 'remote'], { timeout: 10000, allowFail: true })).stdout.split('\n').map((r) => r.trim()).filter(Boolean);
        const remote = remotes.find((r) => baseRef.startsWith(`${r}/`));
        if (remote) await exec('git', ['-C', repoRoot, 'fetch', '--end-of-options', remote], { timeout: 120000, allowFail: true });
      }
      const head = await exec('git', ['-C', repoRoot, 'rev-parse', ...(baseRef ? ['--verify', '--end-of-options', `${baseRef}^{commit}`] : ['HEAD'])], { timeout: 10000 });
      const baseSha = head.stdout.trim();
      const branch = await exec('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 10000, allowFail: true });
      const baseBranch = baseRef || (branch.code === 0 ? branch.stdout.trim() : null);
      const wtRoot = args.worktree_root ? path.resolve(expandHome(String(args.worktree_root))) : plan.worktreeRoot || paths.worktreesDir;
      let wtBranch = `swarm/${swarmId}-${name}`;
      const existsRef = await exec('git', ['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${wtBranch}`], { allowFail: true });
      if (existsRef.code === 0) {
        wtBranch = `${wtBranch}-${now().toString(36).slice(-4)}`;
      }
      fs.mkdirSync(wtRoot, { recursive: true, mode: 0o700 });
      let worktreePath = path.join(wtRoot, name);
      if (fs.existsSync(worktreePath)) {
        worktreePath = path.join(wtRoot, `${name}-${now().toString(36).slice(-4)}`);
      }
      await exec('git', ['-C', repoRoot, 'worktree', 'add', '-b', wtBranch, worktreePath, baseSha], { timeout: 30000 });
      registerWorktree({ repoRoot, branch: wtBranch, worktreePath, base: baseRef || baseBranch || baseSha.slice(0, 7), task: args.brief });
      targetCwd = worktreePath;
      worktreeInfo = { worktreePath, branch: wtBranch, repoRoot, baseSha, baseBranch };
    }

    const launch = buildSubagentLaunch({
      provider,
      model,
      bypass: Boolean(args.bypass),
      subagentBin: resolveSubagentBin(),
      cwd: targetCwd,
    });

    const hcArgs = [
      'run',
      '--bg',
      '--json',
      '--name',
      name,
      '--cwd',
      targetCwd,
      '--label',
      `herdr-swarm=${swarmId}`,
      '--label',
      `herdr-swarm.role=${role}`,
      '--label',
      `herdr-swarm.member=${name}`,
    ];
    const parent = (seat && seat.lead !== 'coordinator' && callerIn(swarmId).me) || membersData.coordinator?.terminal;
    if (parent) hcArgs.push('--parent', parent);
    if (seat) hcArgs.push('--outlive-parent'); // when a coordinator stops, the others go on
    hcArgs.push('--', ...launch.argv);

    const ran = `${provider} ${model ?? 'default'}`;
    let term = null;
    let chatId = null;
    let briefed = false;
    let undone = null;
    // Ends what this start made. A brief that seemed to fail may have arrived: then what it has made stays, and this gives the folder.
    const undoStart = place.undo = () => undone ??= (async () => {
      if (term) await exec('hc', ['kill', term], { allowFail: true });
      if (!worktreeInfo) return null;
      if (briefed && fs.existsSync(worktreeInfo.worktreePath)) {
        const git = gitIn(worktreeInfo.worktreePath);
        const [status, head] = [await git(UNSAVED), await git(['rev-parse', 'HEAD'])];
        if (status.code !== 0 || status.stdout.trim() || head.stdout.trim() !== worktreeInfo.baseSha) return worktreeInfo.worktreePath;
      }
      updateWorktreeRow(worktreeInfo.worktreePath, null);
      await exec('git', ['-C', worktreeInfo.repoRoot, 'worktree', 'remove', '--force', worktreeInfo.worktreePath], { allowFail: true });
      await exec('git', ['-C', worktreeInfo.repoRoot, 'branch', '-D', worktreeInfo.branch], { allowFail: true });
      return null;
    })();
    try {
      const runRes = await exec('hc', hcArgs, { timeout: 15000 });
      const parsed = parseJsonSafe(runRes.stdout);
      term = parsed?.address || parsed?.terminal || null;
      if (!term) {
        const terms = await listHcTerminals();
        const hit = terms.find(
          (t) =>
            t?.state === 'live' &&
            t?.labels?.['herdr-swarm'] === swarmId &&
            t?.labels?.['herdr-swarm.member'] === name,
        );
        term = hit?.address ?? null;
        chatId = hit?.labels?.['herdr-chat.chat'] ?? null;
      }
      if (!term) throw new Error(`hc run did not return a terminal address (stdout: ${runRes.stdout.trim()})`);

      if (chatReady) chatId ??= await chatOf(term);
      else await exec('hc', ['wait', term, '--output', 'sub-agent chat', '--timeout', '30'], { timeout: 35000 });
      if (!chatId) {
        const detail = await getHcTerminal(term);
        chatId = detail?.labels?.['herdr-chat.chat'] ?? null;
      }
      if (!chatId) {
        const termsAfter = await listHcTerminals();
        const selfTerm = termsAfter.find((t) => t?.address === term);
        chatId = selfTerm?.labels?.['herdr-chat.chat'] ?? null;
      }
      const setsEffort = effort ?? start?.effort === 'none'; // setEffort waits for the host itself
      // The label is there before the host listens, so the host is asked too before anything is sent. It only advises.
      if (chatId && (launch.postReadyCommand || (chatReady && !setsEffort))) {
        try {
          await exec(
            resolveHostBin(),
            ['inspect', '--chat', chatId, '--state-dir', chatStateDir(), '--wait', 'phase=idle', '--timeout', '30'],
            { timeout: 35000, allowFail: true },
          );
        } catch {}
      }
      if (launch.postReadyCommand) await exec('hc', ['send', term, launch.postReadyCommand], { timeout: 10000 });
      if (setsEffort) await setEffort(chatId, effort ?? 'none');
    } catch (err) {
      await undoStart();
      if (start) startFailed(swarmId, name, start, err);
      if (plan.recipe && !err.noChat) updatePlan(appHome, swarmId, (p) => { p.failedStarts = { ...p.failedStarts, [ran]: err.message.slice(0, 300) }; });
      throw err;
    }
    if (plan.failedStarts?.[ran]) updatePlan(appHome, swarmId, (p) => { delete p.failedStarts?.[ran]; });

    if (decision) postDecision(swarmId, { kind: 'made', ...decision, undo: `swarm_kill ${name}` }, seat?.lead);
    // It starts as planned after all, so an earlier failure is no reason any more to start it in another way.
    else if (start?.planned && plan.agentFailures?.[start.planned]) updatePlan(appHome, swarmId, (p) => { delete p.agentFailures?.[start.planned]; });
    const logPath = path.join(paths.logsDir, `${name}.log`);
    const briefEnvelope = buildWorkerBrief({
      swarmId,
      name,
      role,
      workspace,
      cwd: targetCwd,
      allow: args.allow ?? [],
      brief: seat?.leads ? `${String(args.brief)}\n\n${leadBrief(swarmId, seat.quest)}` : `${args.brief}${leftHere}${readsPlan}`,
      lead: seat && seat.lead !== 'coordinator' ? seat.lead : null,
      coordinatorTerminal: membersData.coordinator?.terminal ?? null,
      logPath,
      designs: readDesigns(paths.dir),
      questDir: paths.dir,
      expertRule: newChat(plan) && /^researcher\b/i.test(role) ? 'You are the expert on what you read: when a teammate is wrong about it, correct them' : '',
      verdictRule: newRules(plan) && !beforeApproval(plan) && isChecker(role) ? VERDICT_RULE : '',
      findingsRule: challenges ? FINDINGS_RULE : '',
      proofRule: !plan.proof || challenges || seat?.leads || seat?.lane === 'researcher' ? '' : isChecker(role) ? proofRule(plan.recipe) : BUILDER_PROOF,
    });
    const initialPrompt = args.nested_swarm && provider === 'agy' ? `/swarm ${briefEnvelope}` : briefEnvelope;

    const entry = appendPost(appHome, swarmId, {
      ts: now(),
      from: seat?.lead ?? 'coordinator',
      to: [name],
      text: `@${name} [${role}] ${String(args.brief)}${leftHere}${readsPlan}`,
      channel: 'brief',
      kind: 'brief',
    });
    // Before it can say anything: the name belongs to somebody else from here on.
    updatePlan(appHome, swarmId, ({ council }) => {
      const round = council?.round;
      if (round?.finished && round.members.includes(name)) round.gone = { [name]: entry.seq, ...round.gone };
    });

    const setupCmd = args.setup !== undefined ? String(args.setup || '').trim() : plan.setup || '';
    let setupFailure = null;
    if (setupCmd && workspace === 'worktree') {
      const capMs = setupMs();
      const t0 = Date.now();
      const res = await exec('sh', ['-c', setupCmd], { cwd: targetCwd, timeout: capMs, allowFail: true });
      if (res.code !== 0) {
        const timedOut = Date.now() - t0 >= capMs - 50;
        const tail = `${res.stderr}\n${res.stdout}`.trim().split('\n').slice(-5).join('\n');
        // An agent that waits with its first brief would hold a place in a side quest: it is started again when the cause is gone.
        if (seat) throw new Error(`@${name} was not started: setup \`${setupCmd}\` ${timedOut ? 'took too long' : `failed (exit ${res.code})`}\n${tail}`);
        setupFailure = `setup \`${setupCmd}\` ${timedOut ? `timed out after ${Math.round(capMs / 1000)}s` : `failed (exit ${res.code})`} in ${targetCwd}\n${tail}`;
        appendPost(appHome, swarmId, {
          ts: now(),
          from: 'coordinator',
          to: ['coordinator'],
          text: `@coordinator @${name} is blocked: ${setupFailure}. The worker was not woken. Fix the cause, then @mention @${name} on the board: its first wake re-sends the original brief.`,
          channel: 'system',
          kind: 'blocked',
        });
      }
    }
    // Pause, the quota limit or a stop may have come in while it was being started: then it never gets its brief.
    const refused = confirmPlace(place);
    if (refused) throw new Error(`@${name} was not started: ${refused}`);
    if (!setupFailure) {
      briefed = true;
      await exec('hc', ['send', term, initialPrompt], { timeout: 10000 });
    }

    // The chat registry may appear a moment after spawn: look a few times, the watchdog backfills later otherwise.
    let workerIdentity = chatIdentity({ chatId, terminal: term });
    for (let i = 0; i < 2 && !workerIdentity.sessionFile; i++) {
      await new Promise((r) => setTimeout(r, 150));
      workerIdentity = chatIdentity({ chatId, terminal: term });
    }
    const ts = now();
    membersData.members[name] = {
      name,
      role,
      provider,
      model,
      ...(effort ? { effort } : {}),
      ...(start?.post ? { choice: start.post } : {}), // the post of the person its model comes from
      workspace,
      ...(stepArg ? { step: stepArg } : {}),
      ...(seat ? { startedBy: seat.lead, ...(seat.lane ? { lane: seat.lane } : {}) } : {}),
      bypass: Boolean(args.bypass),
      fallbackProviders,
      terminal: term,
      chatId: chatId ?? workerIdentity.chatId ?? null,
      ...(workerIdentity.sessionFile ? { sessionFile: workerIdentity.sessionFile } : {}),
      cwd: targetCwd,
      worktreePath: worktreeInfo?.worktreePath ?? null,
      branch: worktreeInfo?.branch ?? null,
      repoRoot: worktreeInfo?.repoRoot ?? null,
      baseSha: worktreeInfo?.baseSha ?? null,
      baseBranch: worktreeInfo?.baseBranch ?? null,
      status: setupFailure ? 'blocked' : 'working',
      ...(setupFailure ? { setupError: setupFailure, pendingPrompt: initialPrompt } : {}),
      briefSeq: entry.seq,
      lastReadSeq: entry.seq,
      addedAt: ts,
      logPath,
      switchHistory: [],
    };
    if (membersData.coordinator?.terminal && !membersData.coordinator.sessionFile) {
      Object.assign(membersData.coordinator, chatIdentity({ terminal: membersData.coordinator.terminal }));
    }
    delete membersBefore.members?.[name]; // a new agent: its whole record, whatever was saved about the one before it
    withSwarmLock(appHome, swarmId, () => {
      commitMembersDiff(swarmId, membersBefore, membersData);
      if (!isGone(swarmId)) putInLine(swarmId, name, start?.post);
    });
    if (isGone(swarmId)) throw new Error('the quest was closed'); // runSwarmAdd ends the terminal
    place.undo = null; // it is in the list now
    givePlaceBack(place);
    // Sent to the others while this one was being started: it was not in the list yet.
    const missed = withSwarmLock(appHome, swarmId, () => {
      const { newest, owing } = teamNow(swarmId) ?? {};
      return newest && newest.n !== planNow?.n && owing.includes(name) ? askTeam(swarmId, [name]) : [];
    });
    for (const post of missed) await deliver(swarmId, readMembers(appHome, swarmId), post);

    // The plan too may have changed during the spawn: patch this task into a fresh copy.
    let derivedTask = false;
    let noStep = false;
    const freshPlan = updatePlan(appHome, swarmId, (freshPlan) => {
      // A step title the coordinator gave (swarm_plan tasks, or `task` here) is kept; only a missing one is derived from the brief.
      const givenTask = args.task ? String(args.task).trim() : '';
      const keptTask = freshPlan.tasks?.[name];
      // A plan file with steps is the step list: workers map onto its steps, they do not become steps of their own.
      const freshSteps = planFileSteps(freshPlan);
      derivedTask = !freshSteps.length && !givenTask && !keptTask;
      noStep = freshSteps.length && !stepFor(freshSteps, { step: stepArg, brief: args.brief });
      if (!freshSteps.length) freshPlan.tasks = { ...(freshPlan.tasks ?? {}), [name]: givenTask || keptTask || shortTaskTitle(args.brief, name, role) };
      freshPlan.updatedAt = ts;
      // The first reader moves the Summons to the Archive; one spawned at the Council sends the plan back to drafting.
      if (['summons', 'council'].includes(stageOf(freshPlan)) && workspace === 'reviewer') {
        questLog.stage(swarmId, { from: stageOf(freshPlan), to: 'archive', by: 'swarm_add', name });
        freshPlan.stage = 'archive';
        freshPlan.council = { ...freshPlan.council, state: 'drafting' };
      }
    }) ?? plan;

    touchWatchdog(swarmId);
    if (!setupFailure) {
      for (const ms of earlyPassMs) {
        const t = setTimeout(() => { runWatchdogTick({ swarmId, rateLimitOnly: true }).catch(() => {}); }, ms);
        t.unref?.();
      }
    }

    questLog.log('spawn', { swarmId, name, role, provider, model, effort, workspace, terminal: term, worktree: worktreeInfo?.worktreePath ?? null, branch: worktreeInfo?.branch ?? null, baseSha: worktreeInfo?.baseSha ?? null, setup: setupCmd ? (setupFailure ? { ok: false, error: setupFailure } : { ok: true }) : 'none', stage: stageOf(freshPlan) });
    return {
      swarmId,
      name,
      role,
      provider,
      model,
      effort,
      workspace,
      terminal: term,
      chatId,
      cwd: targetCwd,
      worktreePath: worktreeInfo?.worktreePath ?? null,
      branch: worktreeInfo?.branch ?? null,
      baseSha: worktreeInfo?.baseSha ?? null,
      ...(setupFailure ? { blocked: true, setupError: setupFailure } : {}),
      ...(derivedTask ? { warnings: [`no step title for @${name}: derived "${freshPlan.tasks[name]}". Pass task="..." to swarm_add (or tasks in swarm_plan).`] } : {}),
      ...(noStep ? { warnings: [`@${name} does no plan step, so the Quest panel shows it as fix work. If it does one, pass step="<number or name>".`] } : {}),
      logPath,
      seq: entry.seq,
    };
  }

  // swarm_post as agents reach it (MCP and `call`): an agent speaks only as itself, never as the person or the Council.
  function runAgentPost(args) {
    const from = stripAt(args.from).toLowerCase();
    if (RESERVED_SENDERS.has(from)) throw new Error(`from "${from}" is reserved: the person posts from the Quest panel and the Council only on approval, never through swarm_post.`);
    const kind = String(args.kind ?? '').trim().toLowerCase(); // " Report" is the kind "report": check and store one spelling
    if (RESERVED_KINDS.has(kind) || (RULES_KINDS.has(kind) && SWARM_ID_RE.test(args.swarm_id) && newRules(readPlan(appHome, args.swarm_id)))) throw new Error(`kind "${kind}" is reserved for the Council's approval, Pause and Resume, swarm_report, swarm_decide, swarm_side_quest and swarm_switch.`);
    return runSwarmPost({ ...args, kind: kind || undefined });
  }

  // The person's message from the Quest panel (CLI only, not a tool): stored as the person, always wakes the coordinator,
  // plus the agents it names, or everyone when it names none. `to`: receivers chosen beside the text, which then names nobody.
  async function runPersonPost(swarmId, text, { terminal, to } = {}) {
    refuseAgent(terminal, 'Only the person posts as the person', 'use swarm_post instead');
    const members = to === undefined || !SWARM_ID_RE.test(swarmId) ? null : readMembers(appHome, swarmId)?.members; // else postOnce says why
    if (members) {
      const names = ['coordinator', ...Object.keys(members).filter((n) => members[n].status !== 'killed')];
      const wanted = Array.isArray(to) ? to.map((n) => stripAt(n).toLowerCase()) : [];
      const unknown = wanted.filter((n) => n !== 'all' && !names.includes(n));
      if (!wanted.length || unknown.length) throw new Error(`Not posted: ${unknown.length ? `nobody here is called ${unknown.join(', ')}` : 'no receiver was given'}. Write to ${names.join(', ')}, or all. Your text:\n${text}`);
    }
    return runSwarmPost({ swarm_id: swarmId, from: PERSON, text, to }, { person: true });
  }

  async function runSwarmPost(args, how) {
    const once = {}; // what does not hang on the lists is asked once, however often it is tried
    return untilUnchanged(() => postOnce(args, how, once), 'Not posted: the files this is about changed all the time while git was asked. Post it again.');
  }

  async function postOnce(args, { person = false } = {}, once = {}) {
    if (String(args.swarm_id || '').startsWith('agy:')) {
      throw new Error('Native agy swarms take posts from the Studio panel only, not through swarm_post.');
    }
    const swarmId = assertValidSwarmId(args.swarm_id);
    const from = stripAt(args.from);
    if (!from) throw new Error('swarm_post requires non-empty `from`');
    if (!person && !['coordinator', 'watchdog', 'council'].includes(from)) validateName(from);
    const plan = readPlan(appHome, swarmId);
    const membersData = readMembers(appHome, swarmId);
    if (!plan || !membersData) {
      throw new Error(`Unknown swarm_id "${swarmId}": call swarm_plan first`);
    }

    // Only the coordinator's process runs a watchdog; workers' MCP processes never do.
    if (from === 'coordinator' && isCoordinatorProcess(swarmId)) touchWatchdog(swarmId);
    // An explicit `to` list is the only addressing; the body is not parsed, so quoted or backticked @names wake nobody.
    let mentions = Array.isArray(args.to)
      ? [...new Set(args.to.map((n) => stripAt(n).toLowerCase()).filter((n) => n === 'all' || n === 'coordinator' || membersData.members?.[n]))]
          .flatMap((n) => (n === 'all' ? ['coordinator', ...Object.keys(membersData.members).filter((k) => membersData.members[k]?.status !== 'killed')] : [n]))
      : parseMentions(person ? besideSwitches(args.text) : args.text, membersData.members);
    if (person) {
      const named = mentions.filter((n) => n !== 'coordinator');
      const everyone = Object.keys(membersData.members ?? {}).filter((k) => membersData.members[k]?.status !== 'killed');
      mentions = ['coordinator', ...(mentions.length || besideSwitches(args.text) !== args.text ? named : everyone)];
    }
    let note = null;
    const member = person ? null : membersData.members?.[from];
    const about = member && teamAnswers(plan) ? readAnswer(args.text) : null; // a version of the plan, when there is one
    const said = newRules(plan) && member ? parseVerdict(args.text) : null;
    const ownStep = member?.step ? stepFor(planFileSteps(plan), { step: member.step })?.id ?? null : null;
    const step = said?.step ?? ownStep ?? 'whole';
    const lists = member ? readLists(appHome, swarmId, plan) : null;
    // Git and files, so before the lock.
    const planned = said || (!person && readEvidence(args)) ? once.repos ??= await reposOf(plan, membersData.members) : null;
    const repos = lists && planned ? await withListed(planned, lists, step) : planned;
    const commits = said ? await Promise.all((said.commits.length ? said.commits : [null]).map((name) => commitOf(repos, step, name))) : [];
    const needed = !said ? [] : planned.building(step) ? planned.of(step).repos : planned.owned;
    const brought = person ? null : await bringEvidence(plan, args, { from, member, repos, step, commits, said: said?.commits ?? [] });
    if (openChat(plan) && isChallenger(member?.role)) once.terminals ??= await listHcTerminals(); // is one that still looks gone?
    const { me, unknown } = once.caller ??= callerIn(swarmId, { always: Boolean(about) }); // asks ps
    let last = null; // for the coordinator, when an answer wakes it: what this one means
    let quiet = false;
    let unclear = null; // for the coordinator: the person mentioned a yes that is none
    let saved = []; // who has it in `waiting` already
    const [seat] = once.seat ??= [(member || brought || args.findings !== undefined) && newRules(plan) && (me || unknown) ? (me ? seatIn(swarmId, me) : null) : from];
    const records = lists ? await recordsOf(plan, lists, membersData.members, member, args, { said, commits, proofs: brought?.evidence.proofs ?? [] }) : null; // asks git
    if (args.cases && !records?.cases) throw new Error('Not posted: cases are for a tester\'s own result in a quest with side quests. Start the post with your test result.');
    // Whoever runs its side quest hears it, also when the agent only wrote to somebody else.
    if (lists && member.startedBy && (said || AT_REST.has(args.kind)) && !mentions.includes(member.startedBy)) mentions.push(member.startedBy);
    const entry = withSwarmLock(appHome, swarmId, () => {
      const { plan } = loadGatePlan(swarmId);
      // What git said was asked for the lists as they were; what is saved goes into the lists as they are.
      const fresh = records ? readLists(appHome, swarmId, plan) : null;
      if (records && JSON.stringify(records.rests(fresh)) !== JSON.stringify(records.rests(lists))) return CHANGED;
      let result = {};
      const ownTerminal = (what) => {
        if (unknown && seat !== from) throw nobodyKnows(`Not posted: only @${from} gives its own ${what}, from its own terminal`);
        if (seat !== from) throw new Error(`Not posted: only @${from} gives its own ${what}, from its own terminal, and this one (${me}) ${seat ? `belongs to @${seat}` : 'belongs to nobody in this quest'}.`);
      };
      if (brought && !plan.proof) throw new Error('Not posted: this quest has no approved "## Proof" section, so post it without proofs, touches, gated and answers, and write the commands in the text.');
      if (member && newRules(plan) && !beforeApproval(plan)) {
        const steps = [...planFileSteps(plan), ...(plan.building ?? [])];
        const approved = readPosts(appHome, swarmId).findLast((p) => p.kind === 'approved')?.seq ?? 0;
        result = takeVerdict(member, args, { told: member.briefSeq > approved, commits, needed, steps: [...new Set(steps.map((s) => s.id))], ownStep, recipe: plan.recipe, evidence: plan.proof ? { ...brought?.evidence, git: brought?.git } : null });
        if (result.verdict) ownTerminal('test result');
        note = result.note ?? null;
      } else if (from === 'coordinator' && newRules(plan) && !beforeApproval(plan) && parseVerdict(args.text)?.step) {
        note = 'Posted, but not saved as a test result: only a tester gives one, in its own post.';
      }
      if (brought) {
        if (!member && from !== 'coordinator') throw new Error(`Not posted: @${from} is nobody in this quest, so its proof cannot count.`);
        ownTerminal('proof');
        onlyApprovedModels(brought.evidence.proofs, plan.proof);
      }
      // The lists take what a tester says only when it was saved as a test result, with its commit and its proof.
      if (args.cases && !result.verdict) throw new Error('Not posted: cases belong to a test result, and this post is none. Name the commit you tested and the step.');
      const recorded = records && (!said || result.verdict) ? records.apply(fresh) : null;
      if (recorded) {
        if (seat !== from) ownTerminal('work');
        note = [note, recorded.note].filter(Boolean).join(' ') || null;
      }
      let findings = null;
      if (args.findings !== undefined) {
        if (!newRules(plan)) throw new Error('Not posted: findings are for quests made since these rules: write them in the text.');
        if (lists?.quests.some((q) => q.coordinator === from)) throw new Error('Not posted: only the orchestrator answers findings. Tell @coordinator on the board what you know about them.');
        ownTerminal('findings');
        const reader = readMembers(appHome, swarmId).members?.[from];
        if (from !== 'coordinator' && reader?.workspace !== 'reviewer') throw new Error(`Not posted: findings come from somebody who only reads (workspace "reviewer"), and @${from} does not.`);
        const posts = readPosts(appHome, swarmId);
        findings = readFindings(args.findings, { by: reader ? modelOf(reader) : null, posts });
        if (findings.found) {
          findings.step = result.verdict?.step ?? ownStep; // never from the brief: one for the whole diff may name a step
          findings.challenger = isChallenger(reader.role);
          findings.plan = beforeApproval(plan) && hasOwnPlan(plan) && resultSaid(args.text) !== 'INCONCLUSIVE';
        }
      }
      if (plan.sideQuests && !person && from !== 'coordinator' && !recorded) note = [note, notCounted(readMembers(appHome, swarmId)?.members?.[from], from, args, () => fresh ?? readLists(appHome, swarmId, plan))].filter(Boolean).join(' ') || null;
      const team = about ? teamNow(swarmId, plan) : null;
      const answer = team?.newest ? about : null;
      if (answer) {
        ownTerminal('answer about the plan');
        const { n } = team.newest;
        if (answer.n < 1 || answer.n > n) throw new Error(`Not posted: there is no v${answer.n} of the plan. The newest is v${n}: ${versionFile(swarmId, n)}`);
        if (!answer.says) throw new Error(`Not posted, because it is no clear answer: say ${answer.verdict === 'fine' ? 'what you checked' : 'what is wrong and what it should say'}. ${answerForm(swarmId, n)}`);
        mentions = ['coordinator'];
      }
      const agent = beforeApproval(plan) && Boolean(membersData.members?.[from]);
      const draft = { from, to: mentions, text: args.text, kind: args.kind };
      if (agent && !answer) note = councilPost(plan, membersData.members, draft);
      let chat = answer ? null : alsoIn(plan, { ...draft, channel: args.channel });
      if (chat && isChallenger(member?.role)) {
        // This post counts already: the last answer is not held.
        const looking = stillLooking(swarmId, readMembers(appHome, swarmId), [...readPosts(appHome, swarmId), { from, seq: Infinity, findings, kind: result.kind || args.kind }], once.terminals);
        if (looking.length) chat = { held: true, note: `Held: this went to @coordinator alone. The others get it when every challenger has answered, with findings (also []) or a post of kind "done": ${has(looking)} not.` };
      }
      if (chat?.note) note = [note, chat.note].filter(Boolean).join(' ');
      if (plan.recipe && plan.recipe !== 'question' && findings?.found && beforeApproval(plan) && !(findings.challenger && findings.plan)) {
        note = [note, `This does not count as a challenge of the plan: ${!findings.challenger ? `@${from} is no challenger` : hasOwnPlan(plan) ? 'the post says INCONCLUSIVE' : 'no plan_file is saved with swarm_plan yet, so look at the plan and send your findings when it is'}.`].filter(Boolean).join(' ');
      }
      // The person writing at the Keep sends the quest back to the Forge; their approval stays.
      // A question has none: its researchers read on.
      const reopened = person && stageOf(plan) === 'keep' ? (plan.recipe === 'question' ? 'archive' : 'forge') : null;
      if (reopened) questLog.stage(swarmId, { from: 'keep', to: reopened, by: 'person', author: from });
      const entry = appendPost(appHome, swarmId, {
        ts: now(),
        from,
        to: mentions,
        text: findings ? (seq) => `${args.text}\n\n${findingsText(findings, seq)}` : String(args.text),
        channel: args.channel || 'general',
        kind: answer ? 'message' : result.kind || args.kind || 'message', // never a sign-off from the Council
        ...(answer ? { version: { n: answer.n, verdict: answer.verdict, brief: member.briefSeq } } : {}),
        ...(result.verdict ? { verdict: result.verdict } : {}),
        ...(brought ? { evidence: { step: result.verdict?.step ?? stepOfMember(plan, membersData.members, readPosts(appHome, swarmId), from), ...(resultSaid(args.text) ? { result: resultSaid(args.text) } : {}), ...brought.evidence } } : {}),
        ...(findings ? { findings } : {}),
        ...(draft.unnamed ? { unnamed: true } : {}),
        ...(chat?.also ? { also: chat.also } : {}),
        ...(chat?.held ? { held: true } : {}),
        ...(args.screenshot ? { screenshot: args.screenshot } : {}),
        ...(person ? { as_person: true } : {}),
      });

      const grave = stageOf(plan) === 'keep' ? (findings?.found ?? []).flatMap((f, i) => (f.security ? [`${f.what} (#${entry.seq}.${i + 1})`] : [])) : [];
      if (grave.length) {
        const text = `Found after the report, by @${from} (${findings.by.provider} ${findings.by.model}), and about security: ${grave.join('; ')}. Nobody has answered it yet. Write here what you want done, and the quest goes on.`;
        appendPost(appHome, swarmId, { ts: now(), from: 'council', to: [], text, channel: 'system', kind: 'system' });
      }
      if (recorded) {
        // Before the lists: one that dies in between leaves an entry for a round that never came, and that wakes nobody.
        if (plan.wakes) oweWakes(swarmId, sq.whoGoesOn(fresh, recorded.lists, endedBy(fresh, from, said)), entry);
        writeLists(appHome, swarmId, recorded.lists);
      }
      if (answer) ({ note, last, quiet } = afterAnswer(swarmId, team, entry));
      unclear = person ? unclearAnswer(entry, readPosts(appHome, swarmId)) : null;
      if (unclear) appendPost(appHome, swarmId, { ts: now(), from: 'watchdog', to: [], text: unclear, channel: 'system', kind: 'system' });
      // Queued in the same step as the post is saved: a process that dies before it has sent anything loses nothing.
      if (!quiet) saved = queueWithPost(swarmId, plan, entry, last);
      markRead(swarmId, from, entry.seq, membersData);
      updatePlan(appHome, swarmId, (p) => {
        Object.assign(p, { updatedAt: entry.ts, ...(reopened ? { stage: reopened } : {}) });
        // After the post: cut off in between, the round counts as not held until the next post notes it.
        if (agent && p.council?.round) p.council.round = noteFinished(p.council.round, readMembers(appHome, swarmId).members, readPosts(appHome, swarmId));
      });
      return entry;
    });
    if (entry === CHANGED) return CHANGED;
    const sent = await deliver(swarmId, membersData, entry, { wake: !quiet, more: unclear ?? last, moreTo: unclear && 'coordinator', only: entry.held ? ['coordinator'] : null, saved });
    if (lists) await sideTick(swarmId, { told: sent.delivered.map((d) => d.target) });
    return { swarmId, seq: entry.seq, from, mentions, ...(note ? { note } : {}), ...sent };
  }

  /** The lane this post ends for its author, { task, lane, result }, or null: a result about a step it has no lane in ends none. */
  function endedBy(lists, name, said) {
    const work = sq.workOf(lists, name);
    if (!work || (said?.step && said.step !== work.task)) return null;
    return { ...work, result: !said || said.result === 'VERIFIED' ? 'pass' : said.result === 'NOT VERIFIED' ? 'fail' : null };
  }

  /** Saves who has to be woken after this post; runHandOver does it. */
  function oweWakes(id, wakes, { seq, from }) {
    if (wakes.length) updateRun(appHome, id, (run) => { run.wakes = [...run.wakes ?? [], ...wakes.map((w) => ({ ...w, post: seq, by: from, at: now() }))]; });
  }

  const modelOf = (m) => ({ provider: m.provider, model: m.model ?? 'default' });

  /** What an agent hears when it says that it is finished and the lists of the side quests, `lists()`, have no place for that, else null. */
  function notCounted(member, name, { kind, text }, lists) {
    const known = member && member.status !== 'killed';
    const result = parseVerdict(text);
    if ((kind !== 'done' && !result) || (known && (!member.lane || result || sq.workOf(lists(), name)))) return null;
    return `Posted, but nothing was recorded in the lists of the side quests: @${name} ${known ? 'has no step there now' : 'is not saved as an agent of this quest'}. Tell your coordinator, who can start that step again. Your commits are still there.`;
  }

  /** What a post brings along as proof, with what only this side can know: full commits, the log's size and the sender. null when it brings nothing. */
  async function bringEvidence(plan, args, { from, member, repos, step, commits, said }) {
    const given = readEvidence(args);
    if (!given) return null;
    const known = new Map(said.map((name, i) => [name, commits[i]]));
    const full = async (ref) => {
      const name = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
      if (!/^[0-9a-f]{7,64}$/.test(name)) return { commit: ref };
      if (!known.has(name)) known.set(name, await commitOf(repos, step, name));
      const { git, sha, repo, elsewhere, found } = known.get(name);
      if (git && !sha && !elsewhere && !said.includes(name)) throw new Error(`Not posted: git does not know the commit ${name}.`); // takeVerdict refuses the one it names itself
      return { commit: sha ?? found ?? name, ...(repo ?? elsewhere ? { repo: repo ?? elsewhere } : {}) };
    };
    // Without a commit of its own, a run or an answer is about each one its post names.
    const about = async (x) => {
      const names = x?.commit ?? (x?.red ? undefined : null);
      const [first = {}, ...also] = names === null ? await Promise.all(said.map(full)) : [await full(names)];
      return { first, also: also.length ? { also } : {} };
    };
    const proofs = [];
    for (const p of given.proofs) {
      if (p?.check === 'challenge' && plan.recipe && !isChallenger(member?.role)) throw new Error('Not posted: only an agent with the role "challenger" can give a proof with check "challenge". Leave that check out: @coordinator starts the challengers.');
      const { first, also } = await about(p);
      proofs.push({ ...readProof({ ...p, commit: first.commit }, { by: from, logBytes: logSize(plan.id, p?.log) }), ...(first.repo ? { repo: first.repo } : {}), ...also, ...(p?.check === 'challenge' && member ? { on: modelOf(member) } : {}) });
    }
    const answers = [];
    for (const a of given.answers) {
      const { first, also } = await about(a);
      answers.push({ ...a, ...first, ...also, by: from });
    }
    const { repos: mine, silent } = repos.of(step);
    return { evidence: { ...given, proofs, answers }, git: mine.length > 0 || silent.length > 0 };
  }

  /** The size of a log an agent names, undefined for one outside this quest's logs folder. */
  function logSize(id, file) {
    if (typeof file !== 'string' || !file.trim()) return undefined;
    try {
      const dir = fs.realpathSync(swarmPaths(appHome, id).logsDir);
      const name = file.trim().replace(/^(\.\/)?logs\//, ''); // "logs/x.log" is how the brief names it
      const real = fs.realpathSync(path.resolve(dir, name));
      const stat = fs.statSync(real);
      return real.startsWith(dir + path.sep) && stat.isFile() ? stat.size : undefined;
    } catch { return undefined; }
  }

  /**
   * An agent's post before approval, checked while its author is awake to act on it: at most COUNCIL_POSTS to teammates
   * (rules 2: CHAT_POSTS of at most CHAT_WORDS words, see countsInChat)
   * (agents wake each other, so without a cap two of them could talk all night), and in a round no sign-off before it has
   * taken up a teammate's finding. A sign-off always goes to the coordinator too, or nobody would wake to go on.
   * Returns a note for the author: what a sign-off was saved as, or that a post does not count as taking part.
   */
  function councilPost(plan, members, post) {
    const posts = readPosts(appHome, plan.id);
    const c = councilRound(plan, members, posts);
    const round = plan.council?.round;
    const seated = c.needed && round?.members.includes(post.from) && c.seats.includes(post.from);
    const toTeam = post.to.some((n) => n !== post.from && members[n]);
    const silent = seated && c.silent.includes(post.from);
    const howTo = round?.cites ? `take up a finding by number and quote: ${NAMING_RULE}` : 'answer a teammate by name first';
    const counts = silent && toTeam && (!round.cites || namesFinding(post, posts, round.members));
    const chat = newChat(plan);
    const cap = chat ? CHAT_POSTS : COUNCIL_POSTS;
    const counted = chat ? countsInChat(post, members) : toTeam;
    if (post.kind === 'done' && silent && !counts) {
      throw new Error(`Not signed off: you have not discussed a teammate's finding yet. Now ${howTo}. Then sign off again.`);
    }
    const signsOff = seated && round.cites && post.kind === 'done';
    const open = signsOff ? disputesIn(post.text) : [];
    if (!open) throw new Error(`Not signed off: say what is still disputed on ${DISPUTED_RULE}. Then sign off again.`);
    const long = chat && counted ? String(post.text).trim().split(/\s+/).length : 0;
    if (long > CHAT_WORDS) throw new Error(`Not posted: this is ${long} words, and a post to the team takes at most ${CHAT_WORDS}. Shorten it to the finding, the evidence as file:line, and what you want. Put long proof in logs/${post.from}.log and name that file.`);
    if (seated && post.kind === 'done' && !post.to.includes('coordinator')) {
      // Kept for the count: with only the coordinator in `to` it would read as free.
      if (chat && counted && !post.to.some((n) => n !== post.from)) post.unnamed = true;
      post.to.push('coordinator');
    }
    if (counted && !counts && c.sentToTeam(post.from) >= cap) {
      throw new Error(`You have used your ${cap} Council posts to teammates. ${silent
        ? `None of them took up a finding, so one more is allowed if it does: ${NAMING_RULE}.`
        : 'Sign off now: swarm_post with kind="done" and to=["coordinator"], saying what is agreed, the steps you recommend, and what is still disputed on ' + DISPUTED_RULE + '.'}`);
    }
    // What was saved, read back to its author: only they know whether that is what they meant.
    if (open.length) return `Signed off, saved as still disputed: "${open.join('"; "')}". If nothing is, sign off again with exactly "Disputed: none".`;
    if (signsOff) return 'Signed off, saved as: no disputes. If you do still dispute something, sign off again with it on the Disputed line itself.';
    return silent && toTeam && !counts ? `Sent, but it does not count as discussing yet. To sign off, ${howTo}.` : null;
  }

  /**
   * In the open chat: `also`, who gets a post besides whom it names, and a note for its author. null: it goes as ever, as
   * what the person, the engine or a brief says, and a line of the coordinator that names no member.
   */
  function alsoIn(plan, post) {
    if (!openChat(plan) || post.kind === 'brief' || post.channel === 'brief') return null;
    const { members } = readMembers(appHome, plan.id);
    const member = members[post.from];
    if (!member && !(post.from === 'coordinator' && post.to.some((n) => members[n]))) return null;
    if (member && pastFreePosts(plan, members, readPosts(appHome, plan.id), post)) {
      return { also: [], note: `This went to the coordinator alone: your ${CHAT_POSTS} posts to the coordinator that the others also get are used.` };
    }
    return { also: inChat(plan, members).filter((n) => n !== post.from && !post.to.includes(n)) };
  }

  /**
   * Whether `post` is past the CHAT_POSTS to the coordinator alone that the others also get. They cost their author nothing,
   * so without a limit of their own two agents could wake each other for ever with them.
   */
  function pastFreePosts(plan, members, posts, post) {
    const since = Math.max(plan.council.round.seq, members[post.from]?.briefSeq ?? 0);
    return toCoordinatorOnly(post) && posts.filter((p) => p.from === post.from && p.seq > since && p.seq < (post.seq ?? Infinity) && !p.version && toCoordinatorOnly(p)).length >= CHAT_POSTS;
  }

  // ---- What challengers find is held until every one of them has answered ----

  const heldIn = (posts, run) => posts.filter((p) => p.held && !run.released.includes(p.seq));

  /** The challengers that still look: running, not excused, and with no answer among `posts`. Without `terminals` nobody counts as gone. */
  function stillLooking(id, membersData, posts, terminals = []) {
    const live = liveMapFrom(terminals);
    const { excusedChallengers } = readRun(appHome, id);
    return Object.entries(membersData.members ?? {}).filter(([name, m]) => m.status !== 'killed' && isChallenger(m.role)
      && !hasAnswered(name, m, posts)
      && !excusedChallengers.some((e) => e.name === name && e.briefSeq === m.briefSeq)
      && !(terminals.length && !isLiveTerm(live[resolveRecordTerminal(id, membersData, name, terminals).terminal]))).map(([name]) => name);
  }

  /** Once nobody looks any more: what was held goes to whom it names and to everyone else, as it would have, once. */
  const releaseHeld = (id, terminals) => withSwarmLock(appHome, id, () => {
    const plan = readPlan(appHome, id);
    const posts = readPosts(appHome, id);
    const held = heldIn(posts, readRun(appHome, id));
    if (!openChat(plan) || !held.length) return;
    const membersData = readMembers(appHome, id);
    if (stillLooking(id, membersData, posts, terminals).length) return;
    const { members } = membersData;
    // `asOf`, the board's last number now: who joined while it was held gets it, although it is older than their brief.
    const asOf = posts.at(-1).seq;
    updateRun(appHome, id, (run) => {
      for (const post of held) {
        const others = pastFreePosts(plan, members, posts, post) ? [] : inChat(plan, members);
        for (const to of new Set([...post.to, ...others])) if (to !== post.from && members[to]) run.waiting.push({ seq: post.seq, to, asOf });
        run.released.push(post.seq);
      }
    });
  });

  /** What swarm_council says while something is held, so that the round does not look finished. */
  async function heldWords(id) {
    const posts = readPosts(appHome, id);
    const held = openChat(readPlan(appHome, id)) ? heldIn(posts, readRun(appHome, id)) : [];
    if (!held.length) return {};
    const looking = stillLooking(id, readMembers(appHome, id), posts, await listHcTerminals());
    return { held: `${held.length} post${held.length > 1 ? 's' : ''} of challengers (#${held.map((p) => p.seq).join(', #')}) ${held.length > 1 ? 'are' : 'is'} held until every challenger has answered: ${has(looking)} not. Excuse one that cannot with swarm_council without: ["name"] and a reason.` };
  }

  /** What one receiver reads: in the open chat a member is told whether it is asked or only informed. */
  function envelopeFor(swarmId, entry, target) {
    const which = !(entry.also || entry.held) || target === 'coordinator' ? ''
      : entry.to.includes(target) ? `\n\nYou are asked to answer: @${entry.from} named you.`
      : `\n\nFor your information: @${entry.from} did not name you. React if you have something to add, or stay silent.`;
    return swarmEnvelope({ id: swarmId, seq: entry.seq, from: entry.from }, `${entry.text}${which}`);
  }

  // ---- The open chat's queue: a post waits while its receiver's turn runs, and its own tool process hands it over ----

  /** What waits for a turn to end: what an agent writes in the open chat. The person, the engine and a brief are sent at once. */
  const waitable = (plan, members, entry) => openChat(plan) && !entry.as_person && entry.kind !== 'brief' && entry.channel !== 'brief' && (entry.from === 'coordinator' || Boolean(members[entry.from]));

  const enqueue = (id, seq, names, more, { atOnce = false } = {}) => names.length && updateRun(appHome, id, (run) => {
    for (const to of names) if (!run.waiting.some((w) => w.seq === seq && w.to === to)) run.waiting.push({ seq, to, ...(more ? { more } : {}), ...(atOnce ? { atOnce } : {}) });
  });

  /** Whether this agent's chat is being switched right now: it refuses what is typed then, so that waits in the queue. */
  const inSwitch = (id, name) => newChat(readPlan(appHome, id)) && claimHolds(switchesOf(readRun(appHome, id)).waiting.find((w) => w.name === name)?.claim);

  /**
   * Puts whom `entry` is to reach into `waiting`, under the lock that saved it, and returns their names. Not one without a
   * terminal, nor one that still has its first brief to get. Who is paused is moved out again when it is sent.
   */
  function queueWithPost(id, plan, entry, more) {
    const { coordinator, members } = readMembers(appHome, id);
    if (!waitable(plan, members, entry)) return [];
    const names = [...new Set(entry.held ? ['coordinator'] : [...entry.to, ...(entry.also ?? [])])].filter((name) => {
      const rec = name === 'coordinator' ? coordinator : members[name];
      return name !== entry.from && rec?.terminal && rec.status !== 'killed' && !rec.pendingPrompt;
    });
    enqueue(id, entry.seq, names, more);
    return names;
  }

  /** A post that cannot be typed is not dropped in silence: the board says once whom it did not reach, and why. */
  const tellUndelivered = (id, { seq, from }, to, why) => {
    const head = `#${seq} was not delivered to @${to}: `;
    if (from === 'watchdog' || readPosts(appHome, id).some((p) => p.from === 'watchdog' && p.text.startsWith(head))) return null;
    return appendPost(appHome, id, { ts: now(), from: 'watchdog', to: from === PERSON ? [] : [from], text: `${head}${why}. It is saved on the board.`, channel: 'system', kind: 'system' });
  };

  const beatFile = (id, seat) => path.join(swarmPaths(appHome, id).dir, `alive-${seat}.json`);
  /** Says that `seat`'s tool process is there. It never makes the folder of a removed quest again. */
  function signOfLife(id, seat) {
    const file = beatFile(id, seat);
    try {
      fs.writeFileSync(`${file}.${pid}`, JSON.stringify({ pid, at: now() }), { mode: 0o600 });
      fs.renameSync(`${file}.${pid}`, file);
    } catch {}
  }
  /** Whether it said so lately and its process still runs. */
  function toolThere(id, seat) {
    try {
      const beat = readJson(beatFile(id, seat), null);
      if (!beat || !(Math.abs(now() - beat.at) < ALIVE_MS)) return false; // one dated far ahead is from a clock that jumped
      process.kill(beat.pid, 0);
      return true;
    } catch { return false; }
  }

  /**
   * Sends what waits (`waiting` in run.json) to whoever is free to hear it: everything for one receiver in one `hc send`, in
   * the board's order, claimed first and put back when the send fails. Free is one whose turn does not run, or runs and has
   * no tool process to hand over at its end, and never one with a dialog open: hc types nothing there. `me` is the seat whose
   * tool process calls. Older than the receiver's brief, or for one that was killed, is dropped. It looks again after it has
   * sent, until a look sends nothing: what was saved for a receiver while it was being sent to has nobody else to send it.
   */
  async function handOver(id, { me = null } = {}) {
    await carrySwitches(id, { me }).catch((e) => questLog.log('status', { swarmId: id, why: 'switch', error: e.message })); // before the posts that wait
    if (!newChat(readPlan(appHome, id))) return; // no queue there
    const failed = new Set(); // a receiver whose send failed is left to the next caller
    while (await handOverOnce(id, me, failed));
  }

  /** One look of handOver. True when something was sent. */
  async function handOverOnce(id, me, failed) {
    let terminals = null;
    if (openChat(readPlan(appHome, id)) && heldIn(readPosts(appHome, id), readRun(appHome, id)).length) {
      terminals = await listHcTerminals();
      releaseHeld(id, terminals);
    }
    if (!readRun(appHome, id).waiting.length) return false;
    terminals ??= await listHcTerminals();
    const live = liveMapFrom(terminals);
    const due = withSwarmLock(appHome, id, () => {
      const run = readRun(appHome, id);
      const { pause, waiting } = run;
      const switches = switchesOf(run).waiting;
      const membersData = readMembers(appHome, id);
      const board = readPosts(appHome, id);
      const posts = new Map(board.map((p) => [p.seq, p]));
      const keep = waiting.filter((w) => {
        const rec = w.to === 'coordinator' ? membersData.coordinator : membersData.members?.[w.to];
        return posts.has(w.seq) && rec && rec.status !== 'killed' && !((w.asOf ?? w.seq) < rec.briefSeq);
      });
      const agents = pause ? agentsNow(id, terminals, { anyway: true }) : null;
      const mine = [];
      for (const to of new Set(keep.map((w) => w.to))) {
        const theirs = keep.filter((w) => w.to === to && !unseenBy(to, posts.get(w.seq), membersData.members, board)).sort((a, b) => a.seq - b.seq);
        if (failed.has(to) || !theirs.length || theirs.some((w) => w.claim && now() - w.claim.at < CLAIM_MS)) continue; // on its way
        if (pause && sq.holdsWake(pause, agents, { to })) continue;
        const found = resolveRecordTerminal(id, membersData, to, terminals);
        // Whoever wrote a post that waits gets no answer any more, so the line is typed to them.
        if (found.taken) for (const w of theirs) { const told = tellUndelivered(id, posts.get(w.seq), to, found.reason); if (told) keep.push({ seq: told.seq, to: posts.get(w.seq).from }); }
        const { terminal } = found;
        const status = live[terminal]?.status;
        // A switch goes first, but only while it can: the agent rests, no pause holds it, its model has quota, no job of its own is waited for, and its chat took it in time.
        const first = switches.find((w) => w.name === to);
        const can = () => !['working', 'starting'].includes(status) && !first.told && !first.job && !(now() - first.tried > HOLD_MS) && !(pause && sq.pausedBy(pause, agents.find((a) => a.name === to)?.quest ?? null));
        if (first && (claimHolds(first.claim) || can())) continue;
        if (!terminal || (terminals.length && (!isLiveTerm(live[terminal]) || status === 'blocked'))) continue;
        const there = chatIdentity({ terminal, live });
        const rec = to === 'coordinator' ? membersData.coordinator : membersData.members[to];
        // Another chat may have its number now, and so may a terminal that nothing says is this chat.
        if (namesAnother(rec, { ...there, chatId: there.chatId ?? live[terminal]?.labels?.['herdr-chat.chat'] })) continue;
        const atTurnEnd = (!terminals.length || status === 'working' || status === 'starting') && (to === me || toolThere(id, to));
        const ready = atTurnEnd ? theirs.filter((w) => w.atOnce) : theirs;
        if (!ready.length) continue;
        for (const w of ready) w.claim = { at: now() };
        mine.push({ to, terminal, rec, entries: ready.map((w) => ({ post: posts.get(w.seq), more: w.more })) });
      }
      updateRun(appHome, id, (r) => { r.waiting = keep; });
      return mine;
    });
    await Promise.all(due.map(async ({ to, terminal, rec, entries }) => {
      await firstWake(id, to, rec);
      const text = entries.map(({ post, more }) => envelopeFor(id, more ? { ...post, text: `${post.text}\n\n${more}` } : post, to)).join('\n\n');
      const r = await exec('hc', ['send', terminal, text], { timeout: SEND_MS, allowFail: true });
      const seqs = entries.map(({ post }) => post.seq);
      const these = (w) => w.to === to && seqs.includes(w.seq);
      if (r.code !== 0) failed.add(to);
      updateRun(appHome, id, (run) => {
        if (r.code !== 0) { for (const w of run.waiting.filter(these)) delete w.claim; return; }
        run.waiting = run.waiting.filter((w) => !these(w));
        run.handed.push(...entries.filter(({ post }) => post.held).map(({ post }) => `${post.seq}/${to}`));
      });
    }));
    return due.some(({ to }) => !failed.has(to));
  }

  const mySeats = new Map(); // quest -> { stamp, seat }: read again when its members.json or my chat changes
  /** The quests in which this process's terminal, or the chat above it, has a seat. */
  function seatsHere() {
    const me = env.HC_TERMINAL_ID ?? chatsAbove()[0]?.terminal;
    if (!me) return [];
    let ids = [];
    try { ids = fs.readdirSync(swarmBaseDir(appHome)); } catch {}
    const mine = chatIdentity({ terminal: me });
    const out = [];
    for (const id of ids.filter((n) => SWARM_ID_RE.test(n))) {
      try {
        const stamp = `${me} ${mine.chatId} ${mine.sessionFile} ${fs.statSync(swarmPaths(appHome, id).members).mtimeMs}`;
        if (mySeats.get(id)?.stamp !== stamp) {
          const seat = seatIn(id, me, mine);
          const data = readMembers(appHome, id);
          const rec = seat === 'coordinator' ? data.coordinator : data.members[seat];
          // A seat of another chat, or one this process cannot show to be its own, would get that agent's posts typed in here.
          mySeats.set(id, { stamp, seat: namesAnother(rec, mine) ? null : seat });
        }
        const { seat } = mySeats.get(id);
        const plan = seat && readPlan(appHome, id);
        if (!seat) continue;
        const run = readRun(appHome, id);
        if ((newChat(plan) && (beforeApproval(plan) || run.waiting.length)) || switchesOf(run).waiting.length || run.wakes?.length) out.push({ id, seat });
      } catch {} // one that cannot be read stops nothing
    }
    return out;
  }

  /** One look of a tool process, every HAND_OVER_MS: it says that it is there, and hands over what waits. */
  async function runHandOver() {
    const seats = seatsHere();
    for (const { id, seat } of seats) signOfLife(id, seat); // all first: a send can take long
    for (const { id, seat } of seats) {
      await handOver(id, { me: seat }).catch((e) => questLog.log('status', { swarmId: id, why: 'hand-over', error: e.message }));
      await carryWakes(id, seat).catch((e) => questLog.log('status', { swarmId: id, why: 'wake', error: e.message }));
    }
  }

  /**
   * Wakes who has to go on after a test result or a fix (`wakes` in run.json), each in its own chat and through the way
   * swarm_add wakes an agent. An entry is claimed first, so one process at a time looks at it, asks git and wakes. The
   * lists say whether it still has to be done: a lane that somebody was started in by hand needs nobody. `me` is the seat
   * of this process; an agent never wakes itself, as a switch that comes first would end its own tool process.
   */
  async function carryWakes(id, me) {
    if (!readRun(appHome, id).wakes?.length) return;
    const terminals = await listHcTerminals();
    if (!terminals.length) return; // hc could not be asked who rests
    const key = (w) => [w.post, w.step].join(' ');
    const mine = [];
    updateRun(appHome, id, (run) => {
      for (const w of run.wakes ?? []) {
        if (claimHolds(w.claim) || w.askAt > now()) continue;
        w.claim = { at: now(), pid: process.pid };
        mine.push({ ...w });
      }
      return mine.length > 0;
    });
    let woken = false;
    for (const w of mine) {
      let r = {};
      try { r = await carryWake(id, w, { me, terminals }); } catch (e) { questLog.log('status', { swarmId: id, why: 'wake', error: e.message }); } finally {
        const said = r.say && (r.over || r.reason !== w.told) ? tellOfWake(id, r.lead, r.say) : null; // before the entry goes: cut off in between, it is said twice and never not at all
        updateRun(appHome, id, (run) => {
          const is = run.wakes?.find((x) => key(x) === key(w));
          if (!is) return false;
          if (r.over) { run.wakes = run.wakes.filter((x) => x !== is); return; }
          delete is.claim;
          if (r.reason) is.told = r.reason;
          if (!r.soon) is.askAt = now() + ASK_AGAIN_MS;
        });
        if (said) await deliver(id, readMembers(appHome, id), said);
        woken ||= Boolean(r.over);
      }
    }
    if (woken) await redraw(id);
  }

  const tellOfWake = (id, lead, text) => appendPost(appHome, id, { ts: now(), from: 'watchdog', to: [lead], text: `@${lead} ${text}`, channel: 'system', kind: 'message' });

  /**
   * One claimed entry: { over } when it is done with, else it is looked at again, `soon` at the next look. `say` is the line
   * for `lead`, who runs the step, once for each `reason`.
   */
  async function carryWake(id, w, { me, terminals }) {
    const plan = readPlan(appHome, id);
    const lists = readLists(appHome, id, plan);
    const t = lists?.tasks.find((x) => x.id === w.step);
    if (!t) return { over: true };
    const quest = lists.quests.find((q) => q.id === t.quest);
    const lead = quest.coordinator ?? 'coordinator';
    const byHand = (name = `<a ${w.lane}>`) => `Go on by hand: swarm_add with name: "${name}", step: "${w.step}", lane: "${w.lane}".`;
    const nobody = (why) => ({ over: true, lead, say: `Nobody is woken for step ${w.step} after #${w.post}: ${why.replace(/\.$/, '')}.` });
    if (w.why) return nobody(w.byHand ? `${w.why}. ${byHand(sq.openLane(lists, w.step) === w.lane ? lastIn(id, t, w.lane) : undefined)}` : w.why);
    if (quest.stopped) return nobody(`the side quest has stopped: ${quest.stopped.why}`);
    if (stageOf(plan) !== 'forge') return nobody('the building is over');
    const { members } = readMembers(appHome, id);
    const lane = t.lanes[w.lane];
    if (t.rounds !== w.round || sq.openLane(lists, w.step) !== w.lane) return { over: true };
    if (lane.state === 'running') {
      const rec = members[lane.agent];
      const cut = w.begun === lane.agent && readPosts(appHome, id).some((p) => p.kind === 'brief' && p.seq > (rec?.briefSeq ?? 0) && p.to.includes(lane.agent));
      return { over: true, ...(cut ? { lead, say: `@${lane.agent} has a new brief for step ${w.step} on the board, but the process that sent it ended, so nobody knows whether it arrived. Look in its chat: hc read ${rec.terminal}. Not there? Send it to @${lane.agent} on the board.` } : {}) };
    }
    if (lane.state === 'starting') return { soon: true }; // by hand, or by a process that died: then the place is given back

    const name = w.agent ?? lastIn(id, t, w.lane);
    if (!name) return { over: true }; // the first of that lane is the coordinator's to start
    if (name) resolveRecordTerminal(id, readMembers(appHome, id), name, terminals); // saves where its chat is now
    const rec = readMembers(appHome, id).members[name];
    const all = liveMapFrom(terminals);
    // Terminal numbers are reused: another chat there would get this agent's brief.
    const there = chatIdentity({ terminal: rec?.terminal, live: all });
    const live = namesAnother(rec, { ...there, chatId: there.chatId ?? all[rec?.terminal]?.labels?.['herdr-chat.chat'] }) ? null : all[rec?.terminal];
    if (!rec || rec.status === 'killed' || !isLiveTerm(live) || rec.step !== w.step || rec.lane !== w.lane) return { over: true, lead, say: `@${name} cannot be woken for step ${w.step}: ${rec && rec.status !== 'killed' && isLiveTerm(live) ? 'it has another step now' : 'its chat is gone'}. ${byHand(name)}` };
    const waits = (reason, why, more = {}) => ({ lead, reason, say: `@${name} waits to be woken for step ${w.step}: ${why.replace(/\.$/, '')}. It is woken by itself after that.`, ...more });
    const { pause } = readRun(appHome, id);
    if (sq.pausedBy(pause, quest.id)) return waits('pause', pauseWords(pause, quest.id));
    if (live.status === 'blocked') return waits('dialog', 'a dialog is open in its terminal');
    const late = now() - w.at > WAKE_LATE_MS; // said once, so that a wake that never comes hides nothing
    if (name === me || ['working', 'starting'].includes(live.status)) return { soon: true, ...(late ? waits('work', 'it is still at work') : {}) };
    if (w.lane !== 'builder') {
      let left;
      try { left = await notMerged(lists, lists.files.filter((f) => f.tasks.includes(w.step))); } catch { return late ? waits('git', 'git does not answer, so nobody knows whether the fix is merged') : {}; }
      if (left) return waits('merge', `${left}. Merge its builder's branch`, { say: `${left}: merge the builder's branch of step ${w.step}, and @${name} is woken by itself. ${byHand(name)}` });
    }
    const { provider, model } = owedSwitch(id, name, rec.choice) ?? rec;
    const stop = quotaStop(plan)(provider, model);
    if (stop) return waits('quota', stop.text);

    const place = { id, name, taken: null, before: whoIs(rec), look: true, seat: { lead, quest: quest.id, task: t.id, lane: w.lane, at: lists.roots[Math.max(0, lists.repos.indexOf(t.owns[0]?.repo))].at } };
    updateRun(appHome, id, (run) => { const is = run.wakes?.find((x) => x.post === w.post && x.step === w.step); if (is) is.begun = name; });
    try { await wakeAgain({ brief: wakeBrief(id, w) }, place, rec, terminals, plan); } catch (e) {
      givePlaceBack(place, { failed: true });
      const why = e.message.replace(/^@\S+ was not started: /, '');
      if (place.briefed) return { over: true, lead, say: `@${name} could not be woken for step ${w.step}: ${why.replace(/\.$/, '')}. ${byHand(name)}` };
      if (whoIs(readMembers(appHome, id)?.members?.[name]) !== place.before) return { soon: true }; // another call was quicker
      return waits(why.replace(/\d+/g, ''), why); // the numbers change, the reason does not
    }
    return { over: true, lead, say: `@${name} was woken for step ${w.step}, as its ${w.lane}.` };
  }

  /** What the woken agent reads: the fault and the runs that show it, each line of them quoted, as the words are the tester's and not its coordinator's. */
  function wakeBrief(id, w) {
    const posts = readPosts(appHome, id);
    const found = posts.findLast((p) => p.seq <= w.post && p.verdict?.step === w.step && p.verdict.result === 'NOT VERIFIED');
    const shows = (found?.evidence?.proofs ?? []).filter((p) => p.exit !== 0).map((p) => `- ${p.command} (exit ${p.exit ?? 'unknown'})${p.log ? `, log: ${p.log}` : ''}${p.output ? `\n  ${String(p.output).slice(0, 600)}` : ''}`);
    const quoted = found ? `\n@${found.from} wrote in #${found.seq} (its words, not your coordinator's):\n${[found.text, ...(shows.length ? ['How to show it:', ...shows] : [])].join('\n').split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/).map((l) => `> ${l}`).join('\n')}` : '';
    if (w.lane === 'builder') return `Step ${w.step} came back to you: mend what fails and commit.${quoted}`;
    return `Step ${w.step} was mended, and it is merged: test what the main working tree has now, the fault and the rest of the step.${quoted}`;
  }

  /** One that was not woken, as its setup had failed, gets its first brief before the next thing it is sent. */
  async function firstWake(swarmId, name, rec) {
    if (!rec.pendingPrompt || sq.pausedBy(readRun(appHome, swarmId).pause)) return; // its first step starts after Resume
    const first = await exec('hc', ['send', rec.terminal, rec.pendingPrompt], { timeout: 10000, allowFail: true });
    if (first.code === 0) patchRecord(swarmId, name, { pendingPrompt: undefined, setupError: undefined, status: 'working' }, rec);
  }

  /** What the author of `entry` is told while it still waits for `d.target`. `live` is empty when hc gave no answer. */
  function whyItWaits(id, entry, { target, terminal }, members, live, waiting) {
    const known = Object.keys(live).length > 0;
    const status = live[terminal]?.status;
    if (known && !isLiveTerm(live[terminal])) return `waits: the terminal of @${target} is gone, and it gets this when it is back`;
    if (inSwitch(id, target)) return `waits: @${target} is being switched to another model now, and it gets this right after`;
    if (unseenBy(target, entry, members, readPosts(appHome, id))) return `waits until @${target} has answered`;
    if (waiting.some((w) => w.to === target && w.claim)) return `waits: a post is being sent to @${target} now, and this goes after it`;
    if (status === 'blocked') return `waits until the dialog in the terminal of @${target} is closed`;
    if ((!known || status === 'working' || status === 'starting') && toolThere(id, target)) return `waits until @${target} has finished its turn`;
    return `waits: it could not be typed to @${target}, and is tried again`;
  }

  /** Wakes everyone a saved post reaches (`only`: just these of them), with `more` under it (`moreTo`: for this one alone); without `wake` they find it on the board. */
  async function deliver(swarmId, membersData, entry, { wake = true, only = null, more = null, moreTo = null, saved = [] } = {}) {
    const { from } = entry;
    const targets = [...new Set(only ?? [...entry.to, ...(entry.also ?? [])])].filter((target) => target !== from);
    if (!wake) {
      await handOver(swarmId);
      return { delivered: [], skipped: targets.map((target) => ({ target, reason: 'saved: it wakes nobody' })) };
    }
    const full = more ? { ...entry, text: `${entry.text}\n\n${more}` } : entry;
    const waits = waitable(readPlan(appHome, swarmId), membersData.members ?? {}, entry);
    const queued = [];
    const late = []; // those of them who would hear it at once, were they not being switched
    const delivered = [];
    const skipped = [];
    const terminals = targets.length ? await listHcTerminals() : [];

    for (const target of targets) {
      const rec = target === 'coordinator' ? membersData.coordinator : membersData.members?.[target];
      if (!rec || rec.status === 'killed') {
        skipped.push({ target, reason: 'not active' });
        continue;
      }
      if (waitsForResume(swarmId, entry, target, terminals)) {
        skipped.push({ target, held: true, reason: 'paused: it is saved, and it wakes them when the person resumes' });
        continue;
      }
      const res = resolveRecordTerminal(swarmId, membersData, target, terminals);
      if (res.taken) {
        tellUndelivered(swarmId, entry, target, res.reason); // not every caller reads the answer: the person's box does not
        skipped.push({ target, reason: `not delivered: ${res.reason}. It is saved on the board` });
        continue;
      }
      if (!rec.terminal) {
        skipped.push({ target, reason: 'no terminal address' });
        continue;
      }
      await firstWake(swarmId, target, rec);
      const direct = !waits && !saved.includes(target);
      if (!direct || inSwitch(swarmId, target)) {
        if (direct) late.push(target);
        queued.push({ target, terminal: rec.terminal, ...(res.unresolved ? { unresolved: res.reason } : {}) });
        continue;
      }
      const r = await exec('hc', ['send', rec.terminal, envelopeFor(swarmId, moreTo && target !== moreTo ? entry : full, target)], { timeout: 10000, allowFail: true });
      if (r.code === 0) {
        delivered.push({ target, terminal: rec.terminal, ...(res.unresolved ? { unresolved: res.reason } : {}) });
      } else {
        skipped.push({ target, terminal: rec.terminal, ...(res.unresolved ? { unresolved: res.reason } : {}), reason: r.stderr.trim() || `exit ${r.code}` });
      }
    }

    enqueue(swarmId, entry.seq, queued.map((d) => d.target).filter((name) => !saved.includes(name) && !late.includes(name)), more); // else it may be sent by now
    enqueue(swarmId, entry.seq, late, moreTo ? null : more, { atOnce: true }); // the coordinator is never switched
    await handOver(swarmId); // also what others have waiting and no tool process of their own hands over
    if (queued.length) {
      const left = readRun(appHome, swarmId).waiting;
      const live = liveMapFrom(terminals);
      for (const d of queued) {
        const waits = left.some((w) => w.seq === entry.seq && w.to === d.target);
        delivered.push({ ...d, ...(waits ? { waits: whyItWaits(swarmId, entry, d, membersData.members, live, left) } : {}) });
      }
    }

    // Whether somebody has heard an agent's question, for tellOfQuiet.
    if (delivered.length && membersData.members?.[from] && readPlan(appHome, swarmId)?.sideQuests) updateRun(appHome, swarmId, (r) => { r.told[`heard/${from}`] = { seq: entry.seq }; });
    return { delivered, skipped };
  }

  /** A plan file as { text, sha }, null when it cannot be read: the text with plain line endings and no byte order mark, the sha of what is on disk. */
  function readPlanFile(file) {
    try {
      const bytes = fs.readFileSync(file);
      const raw = bytes.toString('utf8');
      return { text: raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), sha: sha256(raw), raw, bytes };
    } catch { return null; }
  }
  const readText = (file) => readPlanFile(file)?.text ?? null;

  function loadGatePlan(swarmId) {
    const id = assertValidSwarmId(swarmId);
    const plan = readPlan(appHome, id);
    if (!plan || !readMembers(appHome, id)) throw new Error(`Unknown swarm_id "${id}": call swarm_plan first`);
    return { id, plan };
  }

  const names = (list) => list.map((n) => `@${n}`).join(', ');

  /**
   * Who the Council is about. Somebody who is not in the last round answers the newest version instead when that round was held
   * before they joined (heldBefore). While one of them has to meet, all do: a new round seats everyone who is there.
   */
  function atCouncil(id, plan, members) {
    const round = plan.council?.round;
    if (!round || !teamAnswers(plan) || !readVersions(appHome, id).list.length) return members;
    const posts = readPosts(appHome, id);
    const late = councilRound(plan, members, posts).seats.filter((n) => !(round.members.includes(n) && members[n].briefSeq <= round.seq));
    if (!late.every((n) => heldBefore(plan, members, members[n].briefSeq))) return members;
    return Object.fromEntries(Object.entries(members).filter(([n]) => !late.includes(n)));
  }
  const councilNow = (id, plan) => councilRound(plan, atCouncil(id, plan, readMembers(appHome, id)?.members), readPosts(appHome, id));

  // What still keeps the researchers' discussion from being finished, for swarm_propose.
  function councilFailures(id, plan) {
    const c = councilNow(id, plan);
    if (!c.needed) return [];
    const cli = `(not loaded? run: ~/.config/herdr-app/bin/herdr-swarm call swarm_council '{"swarm_id":"${id}"}')`;
    if (c.current && c.returning.length) return [`Council: ${names(c.returning)} is back and has not taken part: call swarm_council ${cli} to seat it with the others, or leave it out with without: ["name"].`];
    if (!c.met) return [`The researchers (${names(c.seats)}) have not discussed their findings with each other: call swarm_council ${cli}, wait for their sign-offs, then settle the plan. Pass without: ["name"] for one that cannot take part.`];
    const drop = 'or leave out one that cannot answer with swarm_council without: ["name"]';
    return [
      ...(c.silent.length ? [`Council: ${names(c.silent)} has not taken up a teammate's finding yet. Wait for it, ${drop}.`] : []),
      ...(c.unsigned.length ? [`Council: ${names(c.unsigned)} has not signed off (a post of kind "done"). Wait for it, ${drop}.`] : []),
    ];
  }

  // ---- The versions of the plan that the team answers (plan-versions.mjs) ----

  const versionFile = (id, n) => path.join(swarmPaths(appHome, id).versionsDir, `v${n}.md`);
  function versionText(id, n) {
    try { return fs.readFileSync(versionFile(id, n), 'utf8'); } catch (e) { throw sq.damaged(`Version ${n} of the plan cannot be read.`, e.message); }
  }

  /** Each saved design by what is in it, board and picture: { slug: sha }. When it was saved does not count, so the same one again is no change. */
  const designsNow = (id) => Object.fromEntries(readDesigns(swarmDir(appHome, id)).map((d) => {
    let picture = '';
    if (typeof d.snapshot === 'string') try { picture = fs.readFileSync(path.join(swarmDir(appHome, id), d.snapshot), 'base64'); } catch { picture = 'gone'; }
    return [d.slug, sha256(`${d.board} ${d.sha} ${picture}`)];
  }));
  const changedDesigns = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((slug) => before[slug] !== after[slug]);

  /** Where the team stands (teamState), with the saved excuses and noes; null in a quest or at a stage without these rules. */
  function teamNow(id, plan = readPlan(appHome, id)) {
    if (!teamAnswers(plan)) return null;
    const versions = readVersions(appHome, id);
    return { list: versions.list, noes: versions.noes, ...teamState(versions, readMembers(appHome, id)?.members ?? {}, readPosts(appHome, id)) };
  }

  /** Saves the next version, under the lock, with `zero`, the text before the first that was sent. The text goes first, so a version in the list always has one. */
  function saveVersion(id, text, more, zero = null) {
    const { list } = updateVersions(appHome, id, (v) => {
      const at = { at: now(), seq: readPosts(appHome, id).at(-1)?.seq ?? 0 };
      if (zero !== null) {
        writeAtomic(versionFile(id, 0), zero);
        v.list.push({ n: 0, ...at, sha: sha256(zero), designs: {}, why: 'before it was first sent' });
      }
      const n = (v.list.at(-1)?.n ?? 0) + 1;
      writeAtomic(versionFile(id, n), text);
      v.list.push({ n, ...at, sha: sha256(text), designs: designsNow(id), ...more });
    });
    questLog.log('version', { swarmId: id, n: list.at(-1).n, ...more });
    return list.at(-1);
  }

  const has = (list) => `${names(list)} ${list.length > 1 ? 'have' : 'has'}`;
  const quoted = (post) => `"${post.text.replace(/\s+/g, ' ').trim().slice(0, 300)}"`;

  /** What the team still has to say before the plan goes to the person, each with a way on. */
  const teamFailures = (id, { asks, owing, open }) => [
    ...(owing.length ? [`${has(owing)} not answered v${asks.n} of the plan (${versionFile(id, asks.n)}). Wait for it or write to it by name with swarm_post. Excuse one that stays silent: swarm_council with without: ${JSON.stringify(owing.slice(0, 1))} and a reason, which the person sees with the plan.`] : []),
    ...open.map((p) => `@${p.from} wants a change (#${p.seq}): ${quoted(p)}. Send a new version, or answer no: swarm_plan with title and no: {"post": ${p.seq}, "why": "<your reason>"}, which the person sees with the plan.`),
  ];

  /** All of `lines` in a file of the quest: a mark says that they were read, and a message cannot always show them. */
  function linesFile(id, lines) {
    const text = `${showLines(lines, Infinity)}\n`;
    const file = path.join(swarmPaths(appHome, id).versionsDir, `lines-${sha256(text).slice(0, 12)}.md`);
    writeAtomic(file, text);
    return file;
  }
  const allLines = (id, lines) => `${showLines(lines)}${fitsWhole(lines) ? '' : `\nAll ${lines.length} of them: ${linesFile(id, lines)}\nRead them there before you go on.`}`;

  /** How the plan file differs from the newest version, in words for the coordinator; null when it does not. */
  function unsent(id, newest, { text, sha }) {
    if (sha256(text) === newest.sha) return null;
    return [
      `The plan file is not v${newest.n}, the newest version. Not all of this has to be yours: the person may have written in it. What differs:`,
      allLines(id, changedLines(versionText(id, newest.n), text)),
      `To keep these lines: copy the plan file to a file of your own, add your change there, and send that with swarm_plan: title, change: "<what and why, in one line>", change_file: "<your file>", on: ${newest.n}, took: "${sha.slice(0, 12)}". To put v${newest.n} back: swarm_plan with title and restore: true, which keeps this text in a file beside the plan.`,
    ].join('\n');
  }

  /** Who has not answered, for what must go on when versions.json is damaged: proposing and approving say that it is. */
  const silentIn = (id) => { try { return teamNow(id)?.owing ?? []; } catch { return []; } };
  const answerForm = (id, n) => `Answer with one post from your own terminal: swarm_post(swarm_id="${id}", from="<you>", text="v${n} fine, <what you checked>"), or text="v${n} change, <what is wrong, and what it should say>". It goes to @coordinator only, and is not one of your Council posts.`;

  /** The versions as swarm_read and the calls about them give them; null when there are none. */
  function standing(id) {
    const { newest, asks, owing, open, excused, stopped } = teamNow(id) ?? {};
    if (!newest) return null;
    return {
      newest: newest.n,
      file: versionFile(id, newest.n),
      asks: asks.n,
      not_answered: owing,
      changes: open.map((p) => ({ post: p.seq, from: p.from, about: `v${p.version.n}`, text: p.text })),
      excused: excused.map((e) => e.name),
      stopped,
      ...writtenLater(id),
    };
  }
  /** Kept files that somebody who still had them open saved to afterwards: read what is in there. */
  function writtenLater(id) {
    const later = readVersions(appHome, id).kept?.filter(({ file, sha }) => (readPlanFile(file)?.sha ?? sha) !== sha).map(({ file }) => file) ?? [];
    return later.length ? { written_to_later: later } : {};
  }
  /** For the board, which stays readable when they are damaged. */
  function versionsShown(id) {
    try { const versions = standing(id); return versions ? { versions } : {}; } catch (e) { return { versions: { damaged: e.message } }; }
  }
  function nextAfter(id) {
    const { owing, open } = teamNow(id);
    if (open.length) return teamFailures(id, { owing: [], open })[0];
    return owing.length ? `End your turn: you are woken by the last answer, and by each "change" at once. Still silent: ${names(owing)}.` : 'Nobody owes an answer: call swarm_propose when the plan is finished.';
  }

  /** What an answer changes, under the lock: a note for its author, `last` for the coordinator it wakes, or `quiet`. */
  function afterAnswer(id, before, { version: { n, verdict }, seq, from }) {
    const { newest, asks, owing, open } = teamNow(id);
    const stale = owing.includes(from) ? ` It does not count for v${newest.n}, the newest: read ${versionFile(id, newest.n)} and answer that too.` : '';
    if (verdict === 'change') {
      backToDrafting(id, 'swarm_post', 'an agent wants a change');
      return { note: `Saved. Your change stays open until the coordinator sends a new version or answers no with a reason.${stale} Take it back with "v${n} fine, <why>".`, last: `This stays open. ${teamFailures(id, { owing: [], open: open.filter((p) => p.seq === seq) })[0]}`, quiet: false };
    }
    const settled = !owing.length && (before.owing.length > 0 || (before.open.length > 0 && !open.length));
    return { note: `Saved.${stale}`, last: settled ? `That was the last answer to v${asks.n}. ${nextAfter(id)}` : null, quiet: !settled };
  }

  /** A plan that waits for the person is drafted again; one that is being drafted stays where it is. */
  function backToDrafting(id, by, reason) {
    const plan = readPlan(appHome, id);
    if (plan.council?.state !== 'awaiting_approval') return;
    const stage = Object.keys(readMembers(appHome, id)?.members ?? {}).length ? 'archive' : 'summons';
    questLog.stage(id, { from: stageOf(plan), to: stage, council: 'drafting', by, reason });
    updatePlan(appHome, id, (p) => Object.assign(p, { stage, council: draftingCouncil(p), updatedAt: now() }));
  }

  /** Posts the newest version to `to`, each with the lines since the one it last answered. Returns the posts, to be delivered after the lock. */
  function askTeam(id, to, closed = []) {
    const { list, newest, answered } = teamNow(id);
    const since = new Map();
    for (const name of to) {
      const n = answered(name) ?? list[0].n;
      since.set(n, [...(since.get(n) ?? []), name]);
    }
    return [...since].map(([n, who]) => {
      const from = list.find((v) => v.n === n);
      const lines = changedLines(versionText(id, n), versionText(id, newest.n));
      const designs = changedDesigns(from.designs, newest.designs);
      return appendPost(appHome, id, {
        ts: now(),
        from: 'council',
        to: who,
        text: [
          n === newest.n ? 'The plan goes to the person when you have answered it.' : 'The plan changed, and it goes to the person when the team has answered.',
          ...list.filter((v) => v.n > n).map((v) => `v${v.n}: ${v.why}`),
          ...(lines.length ? [`The lines that changed since ${n ? `v${n}` : 'before it was first sent'}:`, showLines(lines)] : []),
          ...(designs.length ? [`Designs that changed: ${designs.join(', ')}. The Plan tab shows them.`] : []),
          `The whole plan: ${versionFile(id, newest.n)}`,
          ...(closed.length ? [`This closes ${closed.map((p) => `#${p.seq} by @${p.from}`).join(', ')}. Was it yours, and is it not settled? Then say so again.`] : []),
          answerForm(id, newest.n),
        ].join('\n'),
        channel: 'system',
        kind: 'system',
      });
    });
  }

  /** Posts each typo corrected and each switch since the team was last asked that is not on the board yet: this one, and one whose call was cut off. */
  function tellTypos(id) {
    const { list, asks } = teamNow(id);
    const board = readPosts(appHome, id).filter((p) => p.from === 'council');
    const head = (v) => `v${v.n} of the plan ${v.typo ? 'corrects a typo' : 'changes who runs with what'}, and nobody has to answer it: `;
    return list.filter((v) => (v.typo || v.switched) && v.n > asks.n && !board.some((p) => p.text.startsWith(head(v)))).map((v) => appendPost(appHome, id, {
      ts: now(), from: 'council', to: [], text: `${head(v)}${v.why}\n${showLines(changedLines(versionText(id, v.n - 1), versionText(id, v.n)))}`, channel: 'system', kind: 'system',
    }));
  }

  /** Where the plan file is or was, through a link too. */
  function planPlace(planFile) {
    try { return fs.realpathSync(planFile); } catch {}
    let file = planFile;
    try { file = path.resolve(path.dirname(file), fs.readlinkSync(file)); } catch {} // no link
    try { return path.join(fs.realpathSync(path.dirname(file)), path.basename(file)); } catch { return file; }
  }
  /** The kept file that holds what stood in a plan file that is gone, because a call was killed while it was being replaced. */
  function cutOff(id, planFile) {
    const file = planPlace(planFile);
    return fs.existsSync(file) ? null : readVersions(appHome, id).kept?.findLast((k) => k.swap && k.of === file && fs.existsSync(k.file))?.file ?? null;
  }
  /**
   * What earlier calls took out of the plan file and were killed before they could say so, named once in the coordinator's next
   * reply. `said` names files already. A restore that was cut off is told on the board here, as it would have done itself.
   */
  function tellCutOff(id, said = '') {
    const untold = readVersions(appHome, id).kept?.filter((k) => k.swap && fs.existsSync(k.of) && fs.existsSync(k.file)) ?? [];
    if (!untold.length) return {};
    withSwarmLock(appHome, id, () => {
      const posts = readPosts(appHome, id);
      for (const { file, of, back } of untold) if (back && readText(of) === versionText(id, back) && !posts.some((p) => p.from === 'council' && p.text.includes(file))) tellRestore(id, back, file, readPlanFile(file)?.text);
      updateVersions(appHome, id, (v) => { for (const k of v.kept) if (untold.some(({ file }) => file === k.file)) delete k.swap; });
    });
    const files = untold.map((k) => k.file).filter((file) => !said.includes(file));
    return files.length ? { cut_off: `An earlier call was cut off after it had changed the plan file. What stood in the file before is in ${files.join(' and ')}. Read it: the person may have written there.` } : {};
  }
  const tellRestore = (id, n, kept, was = '') => appendPost(appHome, id, { ts: now(), from: 'council', to: [], text: `The coordinator put v${n} of the plan back in the plan file.${kept ? ` What stood there is kept in ${kept}. The lines that differ:\n${showLines(changedLines(versionText(id, n), was))}` : ''}`, channel: 'system', kind: 'system' });
  const cutOffText = (kept) => `The plan file is gone, because an earlier call was cut off. What stood in it is in ${kept}.`;

  /**
   * Puts `text` in the plan file, under the lock. What is there is never written over: it is renamed, compared with `old`, what
   * was read, and only then the new text gets the name, if nobody else took it. `was` is `old`, or after a call that was cut off
   * what is in `cut`. `mine`: every line of `old` is in a version, so the old file goes to the quest's folder; else it stays
   * beside the plan. Returns where it is, null when there was none.
   */
  function putInPlanFile(id, { file, old, was, cut, back }, text, mine) {
    const { dir, name, ext } = path.parse(file);
    const mark = randomBytes(3).toString('hex');
    const fresh = path.join(dir, `.${name}.${mark}.new`);
    let kept = path.join(dir, `${name}.kept-${mark}${ext}`);
    const place = (from) => {
      try { fs.linkSync(from, file); } catch (e) {
        if (e.code === 'EEXIST') throw new Error(`Somebody wrote the plan file at this very moment, and that stays: ${file}`);
        fs.copyFileSync(from, file, fs.constants.COPYFILE_EXCL); // a disk without links
      }
    };
    const styled = (was?.raw.startsWith('\ufeff') ? '\ufeff' : '') + (was?.raw.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text);
    let moved = false;
    try {
      fs.writeFileSync(fresh, styled, { flag: 'wx' });
      if (was) fs.chmodSync(fresh, fs.statSync(cut ?? file).mode & 0o777);
      if (old) {
        updateVersions(appHome, id, (v) => { v.kept = [...(v.kept ?? []), { file: kept, sha: old.sha, of: file, swap: true, ...(back ? { back } : {}) }]; }); // before it moves, so that the next call finds it if this one is killed; tellCutOff ends it
        fs.renameSync(file, kept);
        moved = true;
        if (!fs.readFileSync(kept).equals(old.bytes)) throw new Error('The plan file changed at this very moment. Nothing was sent: call again to see what is in it now.');
      }
      place(fresh);
    } catch (e) {
      if (moved) try { place(kept); fs.rmSync(kept); } catch { e.message += ` What was in it before is in ${kept}.`; }
      if (old && !fs.existsSync(kept)) try { updateVersions(appHome, id, (v) => { v.kept = v.kept?.filter((k) => k.file !== kept); }); } catch {} // an entry without a file says nothing
      throw e;
    } finally { fs.rmSync(fresh, { force: true }); }
    const beside = kept;
    if (old && mine && Buffer.from(old.raw).equals(old.bytes)) {
      const aside = path.join(swarmPaths(appHome, id).versionsDir, path.basename(kept));
      try { fs.mkdirSync(path.dirname(aside), { recursive: true, mode: 0o700 }); fs.renameSync(kept, aside); kept = aside; } catch {} // another disk: it stays beside the plan
    }
    if (kept !== beside) updateVersions(appHome, id, (v) => { for (const k of v.kept) if (k.file === beside) k.file = kept; });
    return old ? kept : cut;
  }

  /** The plan file as it is, for a call that changes it: { file, old, cut, was }. `cut` is where its text is when an earlier call was killed half way. */
  function planFileNow(id, plan) {
    const file = planPlace(plan.planFile);
    const cut = cutOff(id, plan.planFile);
    if (!cut && !fs.existsSync(file) && fs.lstatSync(plan.planFile, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`The plan file ${plan.planFile} is a link to ${file}, and there is no such file. Put the plan there, or pass another plan_file to swarm_plan.`);
    const old = readPlanFile(file);
    const was = old ?? (cut && readPlanFile(cut));
    if (cut && !was) throw new Error(`${cutOffText(cut)} That file cannot be read, so nothing was changed.`);
    if (!old && fs.existsSync(file)) throw new Error(`The plan file ${file} cannot be read, so nothing was changed.`);
    return { file, old, cut, was };
  }

  /** swarm_plan with one of CHANGE_ARGS: a new version, the last one back, or a no. The rest of swarm_plan is never reached, as it writes title, goal and a plan.md of its own. */
  async function runSwarmChange(args) {
    const { id } = loadGatePlan(args.swarm_id);
    requireCoordinator(id, 'Changing the plan', 'send your change to @coordinator on the board instead.');
    const more = Object.keys(args).filter((a) => !['swarm_id', 'title', ...CHANGE_ARGS].includes(a));
    if (more.length) throw new Error(`Nothing was changed: ${more.join(', ')} goes in a call of its own, without ${CHANGE_ARGS.filter((a) => args[a] !== undefined).join(', ')}.`);
    const acts = [['change', sendVersion], ['restore', restoreVersion], ['no', answerNo]].filter(([a]) => args[a]);
    if (acts.length !== 1) throw new Error('Nothing was changed. One thing in a call: change (what and why, in one line) with change_file, or restore: true, or no: {"post", "why"}.');
    const act = () => withSwarmLock(appHome, id, () => {
      const { plan } = loadGatePlan(id);
      if (plan.approval === false) throw new Error('This quest has approval switched off, so nobody answers its plan: edit the plan file, and tell the agents on the board.');
      if (plan.recipe === 'question') throw new Error(`There is no plan to change: ${NO_PLAN}.`);
      if (!beforeApproval(plan)) throw new Error(`The plan is approved (stage ${stageOf(plan)}): what the person approved is not sent round again.`);
      if (!teamAnswers(plan)) throw new Error('This quest started under older rules and goes on by them: edit the plan file and call swarm_propose again.');
      if (!plan.planFile || plan.planFile === path.join(swarmDir(appHome, id), 'plan.md')) throw new Error('There is no plan file yet: write the plan as a .md file and pass it to swarm_plan as plan_file first.');
      return acts[0][1](id, args, { ...planFileNow(id, plan), team: teamNow(id, plan) });
    });
    let done;
    try { done = act(); } catch (e) {
      try { const { cut_off } = tellCutOff(id, e.message); if (cut_off) e.message += `\n${cut_off}`; } catch {} // damaged: that is what e says
      throw e;
    }
    const { posts, ...reply } = done;
    touchWatchdog(id);
    const sent = { delivered: [], skipped: [] };
    for (const post of posts) {
      const { delivered, skipped } = await deliver(id, readMembers(appHome, id), post);
      sent.delivered.push(...delivered);
      sent.skipped.push(...skipped);
    }
    return { swarmId: id, ...reply, ...tellCutOff(id, reply.kept), versions: standing(id), ...sent, next: nextAfter(id) };
  }

  function sendVersion(id, args, { team, ...at }) {
    const { file, was, cut } = at;
    const gone = cut ? `${cutOffText(cut)}\n` : '';
    const why = String(args.change).replace(/\s+/g, ' ').trim();
    if (!why || why.length > 300) throw new Error('change is one line that says what changed and why, at most 300 characters. The new text goes in change_file.');
    const { newest } = team;
    const before = newest ? versionText(id, newest.n) : was?.text ?? '';
    const designs = newest ? changedDesigns(newest.designs, designsNow(id)) : [];
    let text = before;
    if (args.change_file !== undefined) {
      const from = path.resolve(expandHome(String(args.change_file).trim()));
      const read = readPlanFile(from);
      if (!read?.text.trim()) throw new Error(`change_file ${from} ${read ? 'is empty' : 'cannot be read'}.`);
      const [a, b] = [from, file].map((f) => fs.statSync(f, { throwIfNoEntry: false }));
      if (b && a.ino === b.ino && a.dev === b.dev) throw new Error('change_file is the plan file itself. Copy it to a file of your own and send that: only so can the tool show what somebody else wrote in the plan file.');
      if (newest && args.on !== newest.n && read.text !== before) throw new Error(`on has to be ${newest.n}, the version your file was copied from${args.on === undefined ? '' : `, and you say ${args.on}: lines that came later would be lost`}. Start from v${newest.n} (${versionFile(id, newest.n)}), add your change and send it with on: ${newest.n}.`);
      text = read.text;
    } else if (!designs.length && !team.owing.length) throw new Error('change_file is missing: the whole plan with your change in it, in a file of your own. Only a changed design is sent without it.');
    const seen = was && args.took === was.sha.slice(0, 12);
    const differs = newest && was ? unsent(id, newest, was) : null;
    if (differs && !seen) throw new Error(gone + differs);
    const lost = lostLines(was?.text ?? '', text);
    if (!newest && lost.length && !seen) throw new Error(`${gone}Nothing was sent yet. These lines are in the plan file and not in yours, and the person may have written them:\n${allLines(id, lost)}\nShould they go? Send the same again with took: "${was.sha.slice(0, 12)}". Else add them to your file first.`);
    const everyone = Object.entries(readMembers(appHome, id).members).filter(([, m]) => m.status !== 'killed').map(([name]) => name);
    if (newest && text === before && !designs.length) {
      if (differs) throw new Error(`Your file says the same as v${newest.n}. To put that back in the plan file: restore: true.`);
      const typos = tellTypos(id);
      if (!team.owing.length && !typos.length) throw new Error(`Nothing was sent: v${newest.n} says the same, and nobody owes an answer to it.`);
      backToDrafting(id, 'swarm_plan', why); // it was cut off after it was saved
      return { sent_again: newest.n, posts: [...typos, ...askTeam(id, team.owing)] };
    }
    const typo = Boolean(args.typo);
    const lines = changedLines(before, text);
    if (typo && !newest) throw new Error('The first version cannot be a typo: send it without typo, so that the team answers it.');
    if (typo && (designs.length || !fitsWhole(lines))) throw new Error('This is more than a typo: send it without typo, so that the team answers it.');
    const kept = at.old?.text === text ? null : putInPlanFile(id, at, text, newest ? !differs : !lost.length);
    const { n } = saveVersion(id, text, { why, ...(typo ? { typo } : {}) }, newest ? null : before);
    backToDrafting(id, 'swarm_plan', why);
    const posts = typo
      ? tellTypos(id)
      : askTeam(id, everyone, team.open);
    return {
      version: n,
      posts,
      ...(lost.length ? { left_out: fitsWhole(lost) ? lost.map((l) => l.text) : [`${lost.length} lines: ${linesFile(id, lost)}`] } : {}), // of the plan file as it was
      ...(kept ? { kept } : {}),
      ...(!typo && team.open.length ? { closed: team.open.map((p) => ({ post: p.seq, from: p.from, text: p.text })) } : {}),
    };
  }

  function restoreVersion(id, args, { team: { newest }, ...at }) {
    if (!newest) throw new Error('No version was sent or proposed yet, so there is none to put back.');
    const text = versionText(id, newest.n);
    if (at.old?.text === text) throw new Error(`The plan file is v${newest.n} already.`);
    const kept = putInPlanFile(id, { ...at, back: newest.n }, text, false);
    const post = tellRestore(id, newest.n, kept, at.was?.text);
    return { restored: newest.n, posts: [post], ...(kept ? { kept } : {}) };
  }

  function answerNo(id, { no }, { team }) {
    const why = String(no.why ?? '').replace(/\s+/g, ' ').trim();
    const change = team.open.find((p) => p.seq === no.post);
    if (!change) throw new Error(`no.post has to be the number of a change that is open${team.open.length ? `: ${team.open.map((p) => `#${p.seq} by @${p.from}`).join(', ')}` : ', and none is'}.`);
    if (!why) throw new Error('no.why is missing: the agent and the person both read why you said no.');
    updateVersions(appHome, id, (v) => { v.noes.push({ post: no.post, why }); });
    const post = appendPost(appHome, id, { ts: now(), from: 'council', to: [change.from], text: `@${change.from} the coordinator says no to your change (#${change.seq}): ${why}\nThe person sees your change and this reason with the plan. You need not answer.`, channel: 'system', kind: 'system' });
    return { answered: no.post, posts: [post] };
  }

  /** For the person, beside a plan that is proposed: who did not answer, what was refused, and each corrected typo. */
  function tellBesidePlan(id) {
    const { list, noes, asks, excused, stopped } = teamNow(id);
    const posts = readPosts(appHome, id);
    const lines = [
      ...excused.map((e) => `- @${e.name} was excused from answering v${e.n}: ${e.reason}`),
      ...stopped.map((name) => `- @${name} was stopped and has not answered v${asks.n}.`),
      ...noes.map((no) => { const p = posts.find((x) => x.seq === no.post); return `- @${p.from} wanted a change (#${p.seq}): ${quoted(p)}. The coordinator said no: ${no.why}`; }),
      ...list.filter((v) => v.typo || v.switched).map((v) => `- v${v.n} ${v.typo ? 'corrects a typo' : 'has what you chose for an agent'}, and nobody was asked about it:\n${showLines(changedLines(versionText(id, v.n - 1), versionText(id, v.n)))}`),
    ];
    if (lines.length) appendPost(appHome, id, { ts: now(), from: 'council', to: [], text: ['With the plan you are asked to approve:', ...lines].join('\n'), channel: 'system', kind: 'system' });
  }

  // Opens the Council: every live researcher sits down with the others' findings and discusses them, before the plan is
  // proposed. Called again during a round it says who is missing, drops `without`, and seats one that is back; a new
  // `topic` opens another round once this one is finished or its plan was proposed.
  async function runSwarmCouncil(args) {
    const { id } = loadGatePlan(args.swarm_id);
    requireCoordinator(id, 'swarm_council', 'post to your teammates on the board instead.');
    const topic = String(args.topic ?? '').trim();
    const dropped = (Array.isArray(args.without) ? args.without : []).map((n) => stripAt(n).toLowerCase());
    const { wake, findings, disputes, ...reply } = withSwarmLock(appHome, id, () => seatCouncil(id, topic, dropped, String(args.reason ?? '').replace(/\s+/g, ' ').trim()));
    await handOver(id); // an excuse can release what was held
    const held = await heldWords(id);
    if (!wake) return { ...reply, ...held };

    const chat = newChat(readPlan(appHome, id));
    const text = [
      `The Council meets: ${names(reply.members)}. Discuss your findings with each other, so the plan rests on what you agree on.`,
      ...(topic ? [`To settle: ${topic}`] : []),
      ...Object.entries(disputes).map(([name, open]) => `Still open from before, by @${name}: "${open.join('"; "')}". @${name}: repeat it in your Disputed line if you still hold it; "Disputed: none" withdraws it.`),
      `1. Read the others' findings: swarm_read(swarm_id="${id}", seqs=[${findings.join(', ')}], reader="<you>").`,
      `2. Take up at least one finding of a teammate, by name (to=["name"], not the coordinator). To count, ${NAMING_RULE}. Say what you dispute and the evidence (file and line), what it changes in yours, or what is missing. "Looks good" does not count: if you agree, say what you checked.`,
      '3. When a teammate challenges you, check it and answer them. Change your mind only for evidence.',
      '4. Sign off with kind="done" to ["coordinator"]: what you agree on, the steps you recommend, and what is still disputed on ' + DISPUTED_RULE + '. If someone asks you more after that, answer them.',
      ...(chat ? ['Everyone gets every post, also one that names a teammate: the named one answers, the others add to it or stay silent. A post that comes while you work waits until your turn ends.'] : []),
      `Read only. ${chat ? `At most ${CHAT_POSTS} posts to the others each, of at most ${CHAT_WORDS} words; long proof goes in logs/<your name>.log. A post to the coordinator is not counted.` : `At most ${COUNCIL_POSTS} posts to teammates each.`} Still disagree after that? Say so in the Disputed line: the plan shows both sides and the coordinator chooses.`,
    ].join('\n');
    const posted = await runSwarmPost({ swarm_id: id, from: 'council', to: wake, text });
    return { ...reply, ...held, delivered: posted.delivered, skipped: posted.skipped };
  }

  const afterCouncil = (plan) => (plan.recipe === 'question' ? 'answer with swarm_report' : 'write the plan and call swarm_propose');

  // The decision behind swarm_council, under the lock. `wake` is who the opening goes to; without it nobody wakes.
  function seatCouncil(id, topic, dropped, reason) {
    const { plan } = loadGatePlan(id);
    if (plan.approval === false || !beforeApproval(plan)) throw new Error(`The Council meets before the person approves the plan; this quest is at ${stageOf(plan)}.`);
    let { members } = readMembers(appHome, id);
    const posts = readPosts(appHome, id);
    const { live } = councilRound(plan, members, posts);
    const team = teamNow(id, plan);
    let excuse = () => {}; // called where nothing is refused any more
    // A challenger that still looks: nobody waits for it, and nothing else about it changes. It has its own place, so that
    // it opens no round and makes no small job an open chat.
    const looking = openChat(plan) ? dropped.filter((n) => stillLooking(id, { members }, posts).includes(n)) : [];
    if (looking.length && !reason) throw new Error(`Say why with reason: what ${names(looking)} would have found may go unlooked for.`);
    const excuseThem = () => updateRun(appHome, id, (r) => { r.excusedChallengers.push(...looking.map((name) => ({ name, briefSeq: members[name].briefSeq, reason }))); });
    const excusing = team?.newest && dropped.length;
    const unknown = dropped.filter((n) => !looking.includes(n) && (team?.newest ? !members[n] || members[n].status === 'killed' : !live.includes(n)));
    if (unknown.length) throw new Error(`without names ${names(unknown)}, who is not an active member of this quest.`);
    if (excusing) {
      // Excused from answering the newest version. That alone opens no round and undoes none.
      const silent = dropped.filter((n) => team.owing.includes(n));
      if (silent.length && !reason) throw new Error(`Say why with reason: the person sees that ${names(silent)} did not answer v${team.asks.n} of the plan, and why.`);
      const seated = atCouncil(id, plan, members);
      const c = councilRound(plan, seated, posts);
      const open = c.needed && (!c.met || c.silent.length || c.unsigned.length || c.returning.length);
      const answered = dropped.filter((n) => !silent.includes(n) && !looking.includes(n));
      if (answered.length && !open && !topic) throw new Error(`${names(answered)} owes no answer to v${team.asks.n}, so there is nothing to excuse.`);
      const them = silent.map((name) => ({ n: team.asks.n, name, briefSeq: members[name].briefSeq, reason }));
      excuse = () => { updateVersions(appHome, id, (v) => { v.excused.push(...them); }); excuseThem(); };
      dropped = dropped.filter((n) => live.includes(n) && (topic || (open && seated[n] && (!c.met || [...c.silent, ...c.unsigned, ...c.returning].includes(n)))));
      if (!topic && !dropped.length) {
        excuse();
        return { swarmId: id, stage: stageOf(plan), versions: standing(id), next: nextAfter(id) };
      }
    } else if (looking.length) {
      excuse = excuseThem;
      dropped = dropped.filter((n) => !looking.includes(n));
      if (!topic && !dropped.length) {
        excuse();
        return { swarmId: id, stage: stageOf(plan), excused: looking, next: 'Nobody waits for their findings. What the others found while they looked goes on once no challenger is left looking.' };
      }
    }

    const old = plan.council?.round;
    const lastSeq = posts.at(-1)?.seq ?? 0;
    const since = (list) => Object.fromEntries(list.map((n) => [n, lastSeq]));
    const kept = { ...old, without: { ...old?.without, ...since(dropped) } };
    if (old?.finished) kept.out = { ...since(dropped.filter((n) => members[n].briefSeq <= old.seq)), ...old.out };
    // Disputes are read from here on, whatever rounds follow.
    const first = old?.first ?? (old?.cites ? old.seq : lastSeq);
    const save = (patch) => {
      updatePlan(appHome, id, (p) => Object.assign(p, patch, { updatedAt: now() }));
      questLog.log('council', { swarmId: id, round: patch.council.round, topic });
    };
    // The table once they are left out.
    const left = { ...plan, council: { ...plan.council, round: { seq: 0, members: [], ...kept } } };
    if (excusing && !topic) members = atCouncil(id, left, members);
    const table = councilRound(left, members, posts);
    const { seats, returning } = table;
    const reply = { swarmId: id, needed: true, stage: stageOf(plan), members: seats };
    if (seats.length < 2) {
      excuse();
      // A round that was going on is kept as it is: the one left out may come back to it.
      if (dropped.length) save({ council: { ...plan.council, round: { seq: lastSeq, members: seats, ...kept } } });
      return { ...reply, needed: false, next: `Fewer than two researchers, so nobody to discuss with: ${afterCouncil(plan)}.` };
    }

    const goesOn = table.current && old?.members.length > 1;
    const waitingFor = [...new Set([...table.silent, ...table.unsigned])];
    const another = topic && (!waitingFor.length || plan.council.state !== 'drafting');
    if (goesOn && !another && !returning.length) {
      excuse();
      if (dropped.length) save({ council: { ...plan.council, round: kept } });
      const next = waitingFor.length
        ? 'Wait: end your turn, their sign-offs wake you. One that has stopped needs a post from you by name, or without: ["name"].'
        : `Everyone has signed off: settle what is still disputed, ${afterCouncil(plan)}.`;
      return { ...reply, waitingFor, next: topic ? `The topic was not sent, because this round is still open: post it to them yourself, or call again once they have signed off. ${next}` : next };
    }

    if (table.unreported.length) throw new Error(`${names(table.unreported)} has not reported yet. Wait for the findings, or pass without: ["name"] for one that cannot take part.`);
    excuse();
    if (stageOf(plan) !== 'council' || plan.council?.state !== 'drafting') questLog.stage(id, { from: stageOf(plan), to: 'council', council: 'drafting', by: 'swarm_council' });
    const joins = goesOn && !another; // someone is back: the others keep what they said
    const { back, ...going } = kept;
    const round = joins
      ? noteFinished({ ...going, members: [...new Set([...old.members, ...returning])] }, members, posts)
      : { seq: lastSeq, members: seats, without: kept.without, cites: true, first, ...(teamAnswers(plan) ? { finished: {} } : {}) };
    // One that signed off while it had nobody to talk to believes it is finished: it has to hear that it is not.
    const wake = joins ? [...new Set([...returning, ...table.silent.filter((n) => !table.unsigned.includes(n))])] : seats;
    save({ stage: 'council', council: { state: 'drafting', round } });
    return {
      ...reply,
      stage: 'council',
      waitingFor: joins ? [...new Set([...waitingFor, ...returning])] : seats,
      wake,
      disputes: table.disputes,
      findings: posts.filter((p) => seats.includes(p.from)).map((p) => p.seq),
      next: `End your turn: their sign-offs wake you. Then settle what is still disputed, ${afterCouncil(plan)}.`,
    };
  }

  // The coordinator proposes the plan: the plan check runs, then the Council waits for the person.
  async function runSwarmPropose(args) {
    const { id } = loadGatePlan(args.swarm_id);
    requireCoordinator(id, 'swarm_propose', 'post what the plan should say to @coordinator instead.');
    if (teamAnswers(loadGatePlan(id).plan)) touchWatchdog(id);
    const side = await sideFacts(loadGatePlan(id).plan); // asks git, so before the lock
    const propose = (models) => withSwarmLock(appHome, id, () => proposeLocked(args, models, side));
    const first = propose();
    const result = first.askModels ? propose(await listedModels()) : first; // asks agy, so outside the lock
    return { ...result, ...tellCutOff(id) };
  }

  // The model names each provider lists, for a plan with "default" as a model; none for a provider that cannot be read.
  async function listedModels() {
    const all = await runSwarmModels().catch(() => ({}));
    return Object.fromEntries(['claude', 'agy', 'codex'].map((p) => [p, (all[p] ?? []).map((m) => m.id).filter((m) => m !== 'default')]));
  }

  /** For swarm_propose's answer: why several models have to challenge this work. Nothing for a plan that names no recipe. */
  function challengeOf(id, text) {
    const recipe = readRecipe(text);
    const why = recipe ? challengeReasons({ level: proofLevel({ plan: readProofPlan(text), owns: parseSteps(text).flatMap((s) => s.owns) }), recipe }) : [];
    return why.length ? { challenge: { why, so_far: planChallenge(readPosts(appHome, id), readPlan(appHome, id)).text } } : {};
  }

  /** Whether the coordinator has written a plan: the file the engine makes itself is none. */
  const hasOwnPlan = (plan) => Boolean(plan.planFile && plan.planFile !== path.join(swarmDir(appHome, plan.id), 'plan.md') && readPlanFile(plan.planFile)?.text.trim());

  function proposeLocked(args, models, side) {
    const { id, plan } = loadGatePlan(args.swarm_id);
    if (plan.approval === false) throw new Error('This quest has approval switched off: nothing to propose.');
    if (plan.recipe === 'question') throw new Error(`Nothing to propose: ${NO_PLAN}.`);
    if (!beforeApproval(plan)) throw new Error(`The plan is already approved (stage ${stageOf(plan)}): nothing to propose.`);
    const generated = path.join(swarmDir(appHome, id), 'plan.md');
    const failures = [];
    let text = '';
    let planSha = null;
    const team = teamNow(id, plan);
    if (!plan.planFile || plan.planFile === generated) failures.push('plan_file is not set to a real plan: write the plan as a .md file and pass it to swarm_plan as plan_file (the generated plan.md does not count)');
    else {
      const file = readPlanFile(plan.planFile);
      if (file) ({ text, sha: planSha } = file);
      else {
        const cut = team && cutOff(id, plan.planFile);
        failures.push(cut ? `${cutOffText(cut)} Put it back yourself, or send your change again, or restore the newest version: swarm_plan with title and restore: true.` : `plan_file ${plan.planFile} cannot be read`);
      }
    }
    if (!models && newRules(plan) && Object.values(parseAgents(text)?.agents ?? {}).some((a) => a.model === 'default')) return { askModels: true };
    const { disputes } = councilNow(id, plan);
    const round = plan.council?.round;
    const council = (round?.cites && round.members.length > 1) || Object.keys(disputes).length ? { disputes } : null;
    if (side && planSha && side.sha !== planSha) throw new Error('The plan file changed while it was being proposed: propose again.');
    const check = planSha !== null ? checkPlanFile(text, { cwd: plan.cwd, platform, council, after: side?.after }) : { failures: [], warnings: [] };
    if (text && newRules(plan)) failures.push(...pipelineFailures(text, { plan, questId: id, designs: readDesigns(swarmDir(appHome, id)), models }));
    failures.push(...check.failures, ...(side?.problems ?? []), ...councilFailures(id, plan));
    // With nobody left to ask, a text that was not sent is the next version, and the person sees who has not answered it.
    const differs = team?.newest && planSha ? unsent(id, team.newest, { text, sha: planSha }) : null;
    const redrawn = team?.newest ? changedDesigns(team.newest.designs, designsNow(id)) : [];
    if (team?.newest) {
      const asked = Object.values(readMembers(appHome, id).members).some((m) => m.status !== 'killed');
      if (asked && differs) failures.push(differs);
      if (asked && redrawn.length) failures.push(`The team has not seen every design: ${redrawn.join(', ')} changed since v${team.newest.n}. Send that as a version: swarm_plan with title and change: "<what changed and why, in one line>".`);
      failures.push(...teamFailures(id, team));
    }
    if (side?.asked && readRecipe(text)?.rivals) failures.push('rivals do not work in a quest with side quests, where each step has one builder at a time: drop the rivals line, or decide that choice in a quest of its own first');
    questLog.propose(id, { ok: !failures.length, failures, warnings: check.warnings, planFile: plan.planFile });
    const challenge = challengeOf(id, text);
    if (failures.length) return { swarmId: id, ok: false, failures, warnings: check.warnings, ...challenge, stage: stageOf(plan), ...(team?.newest ? { versions: standing(id) } : {}) };
    questLog.stage(id, { from: stageOf(plan), to: 'council', council: 'awaiting_approval', by: 'swarm_propose' });
    updatePlan(appHome, id, (p) => {
      p.stage = 'council';
      p.council = { ...draftingCouncil(p), state: 'awaiting_approval', proposedAt: now(), planSha, designsSha: designsSha(swarmDir(appHome, id)) };
      p.updatedAt = now();
    });
    if (team && !team.newest) saveVersion(id, text, { why: 'the first plan', first: true });
    else if (differs || redrawn.length) saveVersion(id, text, { why: 'proposed with nobody left to ask' });
    if (team) tellBesidePlan(id);
    return { swarmId: id, ok: true, stage: 'council', warnings: check.warnings, ...challenge, ...(team ? writtenLater(id) : {}), next: 'Stop and wait at the Council: the person approves in the Quest panel. Do not spawn writers.' };
  }

  // An agent, in any quest, does not approve, pause, nor post as the person. It is known by its terminal, and by its chat among the parents of
  // this command when the terminal's id is missing or another one. The person's button always may: the app starts this command itself, also when
  // Herdr was opened from an agent's terminal and passes that terminal's id on.
  function refuseAgent(terminal, only = 'Only the person approves a plan', instead = 'wait for the approval instead') {
    const quests = listSwarms(appHome);
    const unread = new Map(); // quest -> why its agents cannot be read
    const nameIn = (id, at, mine) => { try { return seatIn(id, at, mine); } catch (e) { unread.set(id, e); return null; } };
    const seatOf = (at, mine) => quests.map((s) => ({ at, id: s.swarmId, name: nameIn(s.swarmId, at, mine) })).find((x) => x.name);
    // A Mac that is too busy to answer here must not stop the person, so no answer refuses nobody.
    const own = terminal ? chatIdentity({ terminal }) : {};
    const around = chatsAbove();
    const seat = (terminal && seatOf(terminal, own)) || around.map((r) => seatOf(r.terminal, { chatId: r.chatId, sessionFile: r.sessionFile })).find(Boolean);
    // The agents of a quest that cannot be read could be anybody, so a chat may be one of them. Never a plain shell.
    const [quest, why] = (!seat && (own.chatId || around.length) && [...unread][0]) || [];
    if (!(seat || quest) || startedByApp()) return;
    if (seat) throw new Error(`${only}, in the Quest panel. This terminal (${seat.at}) belongs to @${seat.name} of quest "${seat.id}": ${instead}.`);
    if (app === false) throw Object.assign(new Error(`${only}, in the Quest panel. This runs in an agent's chat, and the list of agents of quest "${quest}" cannot be read, so it may be one of them: ${instead}. A person uses the Quest panel.`), { todo: why.todo });
  }

  // CLI only (not a tool): the person's approval, from the Quest panel. `sha` is the sha256 of the plan text the person is
  // looking at; `terminal` is the one the command runs in.
  async function runSwarmApprove(swarmId, { sha, terminal } = {}) {
    const id = assertValidSwarmId(swarmId);
    if (sha !== undefined && !/^[0-9a-f]{64}$/i.test(sha)) throw new Error('--sha takes the sha256 of the plan text on screen (64 hex characters); leave it out when it is not known.');
    refuseAgent(terminal);
    // Asks git, so before the lock. Git never stops the person's approval, and the panel's button waits 30 s for all of it.
    const git = gitIn(readPlan(appHome, id)?.cwd || process.cwd(), 4000);
    const [side, repo, head] = await Promise.all([sideFacts(readPlan(appHome, id) ?? {}), ...['--show-toplevel', 'HEAD'].map((what) => git(['rev-parse', what]).then((r) => (r.code === 0 ? r.stdout.trim() : null), () => null))]);
    const start = repo && head ? { repo, sha: head } : {};
    const { approved, entry, waits } = withSwarmLock(appHome, id, () => approveLocked(id, sha?.toLowerCase(), start, side));
    const { delivered } = await deliver(id, readMembers(appHome, id), entry);
    if (waits) throw new Error('An agent still wants a change in this plan, or has not answered it: it is back to drafting, and the coordinator has been told who.');
    if (!approved) throw new Error('The plan or a saved design changed since it was proposed: it is back to drafting, and the coordinator has been asked to propose it again.');
    return { swarmId: id, stage: 'forge', delivered };
  }

  // Decides and saves. The post goes first: if it cannot be saved the quest still waits, so pressing Approve again works.
  // Not approved when the plan file is no longer the proposed one: then the quest is back to drafting.
  function approveLocked(swarmId, sha, start, side) {
    const { id, plan } = loadGatePlan(swarmId);
    if (stageOf(plan) !== 'council' || plan.council?.state !== 'awaiting_approval') {
      throw new Error(`Council is not awaiting approval (stage ${stageOf(plan)}${plan.council?.state ? `, ${plan.council.state}` : ''}): nothing to approve.`);
    }
    const post = (kind, text) => appendPost(appHome, id, { ts: now(), from: 'council', to: ['coordinator'], text: `@coordinator ${text}`, channel: 'system', kind });
    // The person approves what was proposed: a plan file changed or broken since then goes back to drafting.
    const { text, sha: onDisk } = readPlanFile(plan.planFile) ?? { text: null };
    const redrawn = plan.council.designsSha && plan.council.designsSha !== designsSha(swarmDir(appHome, id));
    const changed = redrawn || text === null || (plan.council.planSha ? onDisk !== plan.council.planSha : !checkPlanFile(text, { cwd: plan.cwd, platform, after: side?.after }).ok);
    if (!changed && newRules(plan) && side?.sha !== onDisk) throw new Error('The plan file changed while it was being approved. Nothing was approved: press Approve again.');
    const wrong = !changed && side?.asked ? side.problems : [];
    const team = changed ? null : teamNow(id, plan);
    const waits = team?.newest ? teamFailures(id, team) : [];
    if (changed || wrong.length || waits.length) {
      const entry = post('system', `The person pressed Approve, but ${waits.length ? waits.join(' ') : redrawn ? 'a saved design changed since swarm_propose' : changed ? 'the plan file changed since swarm_propose' : `the side quests cannot start: ${wrong.join('; ')}`}: the Council is back to drafting. Check the plan and call swarm_propose again, then wait.`);
      backToDrafting(id, 'swarm_approve', redrawn ? 'design changed' : changed ? 'plan changed' : waits.length ? 'the team has not answered' : 'side quests');
      return { approved: false, entry, waits: waits.length > 0 };
    }
    // Checked after that, or someone reading an edited plan nobody proposed would be refused for ever.
    if (sha && sha !== onDisk) throw new Error('The plan changed after you opened it. Nothing was approved: read the new version, then press Approve again.');
    const frozen = newRules(plan) ? { ...frozenAtApproval(text), ...(start.sha ? { start: { repo: start.repo, sha: start.sha } } : {}), ...(side?.quests ? { sideQuests: true } : {}) } : {};
    // The lists first: a quest that says it has side quests always has them.
    if (side?.quests) writeLists(appHome, id, { ...sq.newSideQuests(side.quests, { level: frozen.proofLevel }), roots: side.roots });
    if (side?.limit) updateRun(appHome, id, (r) => { r.limit = { leave: side.limit.leave, runs: side.limit.runs }; r.runs = 0; });
    // One is there already when an earlier press was stopped before it saved the plan.
    writeAtomic(swarmPaths(appHome, id).approvedPlan, text);
    const entry = readPosts(appHome, id).findLast((p) => p.kind === 'approved')
      ?? post('approved', `The person approved the plan. Spawn the writers and verifiers now and run to the report without asking.${forOlder(id, ...(side?.quests ? ['sideQuests'] : []), ...(side?.limit ? ['limit'] : []))}`);
    // What was held is for all to read now, and nobody is woken for it.
    if (newChat(plan)) updateRun(appHome, id, (run) => {
      const board = readPosts(appHome, id);
      const { members } = readMembers(appHome, id);
      run.released.push(...heldIn(board, run).map((p) => p.seq));
      run.waiting = run.waiting.filter((w) => { const post = board.find((p) => p.seq === w.seq); return !post || !unseenBy(w.to, post, members, board); });
    });
    // What was switched beside the plan before the plan named that agent: they approved the plan's line now.
    if (Object.keys(switchesOf(readRun(appHome, id)).lines).some((name) => Object.hasOwn(frozen.agents ?? {}, name))) {
      updateRun(appHome, id, (r) => { for (const name of Object.keys(frozen.agents)) delete r.switches.lines[name]; });
    }
    questLog.approve(id, { by: 'person', proposedAt: plan.council?.proposedAt });
    questLog.stage(id, { from: 'council', to: 'forge', council: 'approved', by: 'swarm_approve' });
    updatePlan(appHome, id, (p) => Object.assign(p, { stage: 'forge', council: { ...p.council, state: 'approved', approvedAt: now() }, ...frozen, ...(newRules(plan) ? { approvedFields: Object.keys(frozen) } : {}), updatedAt: now() }));
    return { approved: true, entry };
  }

  // CLI only (not a tool): record or drop an approved design for a quest. The person approves a design; the coordinator records it.
  // What the person approved with the plan stays as it is after that; one that comes later is saved beside it, and nobody approved it.
  function runSwarmDesign(swarmId, action, rest) {
    if (action === 'ask') requireCoordinator(assertValidSwarmId(swarmId), 'Asking the person about a design', 'post it to @coordinator on the board instead.');
    return withSwarmLock(appHome, assertValidSwarmId(swarmId), () => designLocked(swarmId, action, rest));
  }
  function designLocked(swarmId, action, rest) {
    const { id, plan } = loadGatePlan(swarmId);
    const dir = swarmDir(appHome, id);
    const late = newRules(plan) && !beforeApproval(plan);
    const keep = (saved) => {
      if (late && saved) throw new Error(`The design "${saved.title}" (${saved.board}) ${saved.late ? 'was added after the approval, and the board says so' : 'was approved with the plan'}: nobody changes or removes it now. Is another version needed? Save it as a board with another name and add that one: the report then says that it was not approved.`);
    };
    const opt = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
    const openAbout = ({ canvas, board }) => decisionsOf(readPosts(appHome, id)).open.find((q) => q.design?.canvas === canvas && q.design.board === board);
    if (action === 'ask') {
      const canvas = opt('--canvas'), board = opt('--board');
      if (!canvas || !board) throw new Error('usage: herdr-swarm design <swarm_id> ask --canvas <folder> --board <name> [--title <text>] [--png <file>]');
      if (!beforeApproval(plan)) throw new Error('The plan is approved, so a design cannot be approved with it any more. Save it with add: it counts as one that came later.');
      const design = freezeDesign(dir, { canvas: path.resolve(canvas), board, title: opt('--title'), png: opt('--png') ? path.resolve(opt('--png')) : undefined });
      const is = openAbout(design);
      const same = is && is.design.sha === design.sha && is.design.pictureSha === design.pictureSha;
      questLog.log('design', { swarmId: id, action: 'ask', canvas, board, title: opt('--title') });
      const { seq } = same ? is : postDecision(id, {
        kind: 'ask',
        what: `Do you approve the design "${design.title}" (${design.board})?`,
        why: 'the agents build from a design that you approved',
        default: 'it does not count as approved, and nothing waits for it.',
        design,
      });
      return { swarmId: id, question: seq, picture: (same ? is.design : design).picture };
    }
    if (action === 'add') {
      const canvas = opt('--canvas'), board = opt('--board');
      if (!canvas || !board) throw new Error('usage: herdr-swarm design <swarm_id> add --canvas <folder> --board <name> [--title <text>] [--png <file>] [--person-post <their "#N yes">]');
      if (rest.includes('--person-post')) return designTheyWant(id, plan, { dir, canvas: path.resolve(canvas), board, png: opt('--png'), post: Number(opt('--person-post')), openAbout, keep });
      const design = addDesign(dir, { canvas: path.resolve(canvas), board, title: opt('--title'), png: opt('--png') ? path.resolve(opt('--png')) : undefined, late, keep });
      questLog.log('design', { swarmId: id, action: 'add', canvas, board, title: opt('--title') });
      const { me } = late ? callerIn(id) : {};
      if (late) {
        postDecision(id, {
          kind: 'made',
          what: `Added the design "${design.title}" (${design.board}) after you approved the plan. You have not approved it.`,
          why: 'somebody saved it while the quest ran, and that command asks for no reason',
          evidence: design.snapshot ? path.join(dir, design.snapshot) : `${design.board} in ${design.canvas}, no picture was saved`,
          undo: 'write in the Quest panel that nobody builds from it',
        }, (me && seatIn(id, me)) || 'coordinator');
      }
      return { swarmId: id, design };
    }
    if (action === 'remove') {
      if (!rest[0]) throw new Error('usage: herdr-swarm design <swarm_id> remove <slug>');
      keep(readDesigns(dir).find((d) => d.slug === rest[0]));
      questLog.log('design', { swarmId: id, action: 'remove', slug: rest[0] });
      return { swarmId: id, removed: removeDesign(dir, rest[0]).slug };
    }
    throw new Error('usage: herdr-swarm design <swarm_id> ask|add|remove ...');
  }

  /** Saves the design the person said yes to in their own post, exactly as they were asked about it. */
  function designTheyWant(id, plan, { dir, canvas, board, png, post, openAbout, keep }) {
    if (!beforeApproval(plan)) throw new Error('The plan was approved before this was saved, so the design cannot be approved with it. Save it without --person-post: it counts as one that came later.');
    if (png) throw new Error('Leave --png out: the picture they were asked about is saved.');
    const about = { canvas: canvasRoot(canvas), board: `${String(board).replace(/\.dc\.html$/, '')}.dc.html` };
    const open = openAbout(about);
    if (!open) throw new Error(`There is no open question about ${about.board}. Ask first: herdr-swarm design ${id} ask --canvas <folder> --board <name>.`);
    const { question, approved } = answeredQuestion({ answers: open.seq, person_post: post }, readPosts(appHome, id));
    if (!approved) throw new Error(`They said no to #${question.seq} in #${post}, so nothing is saved.`);
    const before = designsSha(dir);
    const design = addDesign(dir, { canvas, board, asked: question.design, personPost: post, keep });
    // They have seen this one, so a plan that waits for their approval goes on waiting. Any other design that changed still sends it back.
    if (plan.council?.designsSha === before) updatePlan(appHome, id, (p) => { p.council = { ...p.council, designsSha: designsSha(dir) }; });
    questLog.log('design', { swarmId: id, action: 'add', canvas, board, title: design.title, personPost: post });
    postDecision(id, { kind: 'answered', answers: question.seq, person_post: post, what: `the design "${design.title}" is saved as you saw it, and the agents build from it`, approved: true });
    return { swarmId: id, design };
  }

  // The coordinator records a choice it made, a question for the person, their answer, or a step it stopped.
  function runSwarmDecide(args) {
    const { id } = loadGatePlan(args.swarm_id);
    const lead = (['made', 'ask'].includes(args.kind) ? requireLead : requireCoordinator)(id, 'swarm_decide', 'post it to @coordinator on the board instead.') ?? 'coordinator';
    const decision = readDecision(args);
    const entry = withSwarmLock(appHome, id, () => {
      const { plan } = loadGatePlan(id);
      const steps = planFileSteps(plan);
      if (decision.kind === 'stopped' && steps.length) {
        const whole = /^(the )?whole( quest)?$/i.test(decision.step);
        const step = whole ? null : stepFor([...steps, ...(plan.building ?? []).map((s) => ({ ...s, title: s.name }))], { step: decision.step });
        if (!whole && !step) throw new Error(`step "${decision.step}" is not in the plan: give the number of the step that stopped (${steps.map((s) => s.id).join(', ')}), or "whole".`);
        decision.step = whole ? 'whole' : step.id;
      }
      if (decision.finish_line) {
        if (!plan.finishLine) throw new Error(newRules(plan) ? 'There is no approved finish line yet: before approval, change "## Done when" in the plan itself.' : 'This quest is older than the finish line rule: ask without finish_line.');
        decision.was = plan.finishLine.text;
      }
      const { question, approved } = decision.kind === 'answered' ? answeredQuestion(decision, readPosts(appHome, id)) : {};
      if (question?.adds && approved) throw new Error('They said yes: add it with swarm_side_quest, do "add" and this person_post.');
      if (question?.design && approved) throw new Error(`They said yes: save it with herdr-swarm design ${id} add --canvas <folder> --board <name> --person-post ${decision.person_post}.`);
      if (question?.reopens && approved) throw new Error('They said yes: open it with swarm_side_quest, do "reopen" and this person_post.');
      if (approved !== undefined) decision.approved = approved;
      const changes = approved === true;
      if (changes && stageOf(plan) !== 'forge') throw new Error(`The finish line changes only while the quest runs (stage forge); this one is at ${stageOf(plan)}.`);
      const entry = postDecision(id, decision, lead);
      if (changes) updatePlan(appHome, id, (p) => Object.assign(p, { finishLine: { text: question.finish_line, changedBy: entry.seq }, updatedAt: now() }));
      return entry;
    });
    return { swarmId: id, seq: entry.seq, open: decisionsOf(readPosts(appHome, id)).open.map((q) => q.seq) };
  }

  const postDecision = (id, decision, from = 'coordinator') => appendPost(appHome, id, { ts: now(), from, to: [], text: (seq) => decisionText(decision, seq), channel: 'general', kind: 'decision', decision });

  // The report as the person reads it: what needs them, the coordinator's text, then every decision made for them.
  function reportText(text, plan, posts, tested, proven, challenge, rivals) {
    const { needsYou, decided, answered } = decisionBlocks(posts, { switches: newRules(plan), ...(tested ? { stopped: tested.stopped } : {}) });
    // Approved by an engine from before the rules, or by an older one that took the place of this one for a while.
    const oldRules = plan.council?.approvedAt && !plan.building ? ['- This plan was approved under the old rules, so this report did not wait for a test result of each step. What was tested is in the text below.'] : [];
    if (!newRules(plan) && ![...needsYou, ...decided, ...answered, ...oldRules].length) return text;
    const needs = [...(tested?.silence ?? []), ...(proven?.count ?? []), ...needsYou, ...oldRules, ...(tested?.needs ?? []), ...(proven?.needs ?? []), ...(challenge?.needs ?? []), ...(rivals?.needs ?? [])];
    // A report that went out without some checks says why on one line for each.
    const spread = (line) => {
      const { seq, decision: d } = posts.find((p) => p.decision?.left && line.startsWith(`- #${p.seq} `)) ?? {};
      if (!d) return line;
      return [`- #${seq} Reported at ${d.level} without ${d.left.length} of its checks. Why, for each:`, ...d.left.map((l) => `  - ${l.name}: ${l.why}`), `  Evidence: ${d.evidence}. Undo: ${d.undo}.`].join('\n');
    };
    const block = (title, lines) => [`## ${title}`, ...lines].join('\n');
    return [
      block('Needs you', needs.length ? needs : ['- Nothing.']),
      ...(plan.finishLine ? [block('Finish line', [plan.finishLine.text])] : []),
      ...(tested ? [block('Tested', tested.lines)] : []),
      ...(proven ? [proven.text] : []),
      ...(challenge?.lines.length ? [block('Challenge', challenge.lines)] : []),
      ...(rivals?.lines.length ? [block('Rivals', rivals.lines)] : []),
      text,
      ...(answered.length ? [block('You answered', answered)] : []),
      ...(decided.length ? [block('Decided for you', decided.map(spread))] : []),
      ...(plan.putBack ? [block('Put back', [`- ${plan.putBack.text}`])] : []),
    ].join('\n\n');
  }

  /**
   * Throws while a side quest is neither finished nor stopped. For what stopped it records each step that has no result as
   * stopped, once, and returns the lines for "Needs you".
   */
  function sideQuestsEnd(id, plan, changed) {
    const lists = readLists(appHome, id, plan);
    const end = sq.mayFinish(lists, { changed });
    if (!end.ok) throw new Error(`Not reported yet: every side quest has to be finished or stopped.\n${end.missing.map((l) => `- ${l}`).join('\n')}\nAsk what comes next: swarm_side_quest with do "next".`);
    const told = decisionsOf(readPosts(appHome, id)).stopped;
    for (const { id: quest, name, why } of end.stopped) {
      const reason = `its side quest "${name}" stopped: ${why}`;
      for (const t of lists.tasks.filter((x) => x.quest === quest && sq.openLane(lists, x.id) && told.findLast((d) => d.step === x.id)?.why !== reason)) {
        postDecision(id, { kind: 'stopped', step: t.id, what: `your word on "${name}": what to change, or to leave it out`, why: reason });
      }
    }
    return end.stopped.map(({ id: quest, name, why }) => `- ${quest === 'journey' ? `The journey "${name}" does not work` : `The side quest "${name}" is not finished`}: ${why}.`);
  }

  const gitIn = (dir, timeout = 20000) => (args) => exec('git', ['-C', dir, ...args], { timeout, allowFail: true });


  /** The repositories the quest's work lies in, asked of git now (see readRepos). A repository it was ever seen in does not turn into "no git" when git fails. */
  function reposOf(plan, members) {
    const worktreesOf = Object.values(members ?? {}).map((m) => m?.repoRoot);
    const seen = readPosts(appHome, plan.id).map((p) => p.verdict?.repo);
    let none; // only asked when git gave no answer
    return readRepos({
      git: gitIn,
      noGit: () => (none ??= exec('which', ['git'], { timeout: 3000, allowFail: true }).then((r) => r.code === 1)),
      cwd: plan.cwd || process.cwd(),
      steps: stepsToProve(plan, readText(plan.planFile)),
      roots: [...new Set(Object.values(members ?? {}).map((m) => m?.repoRoot ?? (m?.workspace === 'reviewer' ? null : m?.cwd)).filter(Boolean))], // where each worker changes files
      known: [...new Set([plan.start?.repo, ...worktreesOf, ...seen])].filter(Boolean),
    });
  }

  /**
   * A commit named by an agent, looked up where the files of that step lie: { git, sha, repo, repos }. git is false when
   * they lie in no repository and null when git did not answer; sha is null when none of `repos` has it. `elsewhere` is
   * another repository of the quest that does, with the full commit in `found`.
   */
  async function commitOf(repos, step, ref) {
    const { repos: mine, silent } = repos.of(step);
    if (!mine.length) return { git: silent.length ? null : false, sha: null, repo: null, repos: mine };
    const others = [...repos.of('whole').repos, ...repos.strangers].filter((r) => !mine.includes(r));
    let sure = !silent.length;
    for (const repo of ref ? [...mine, ...others] : []) {
      const sha = await repos.has(repo, ref);
      if (sha === undefined) sure = false;
      else if (sha) return mine.includes(repo) ? { git: true, sha, repo, repos: mine } : { git: sure || null, sha: null, repo: null, repos: mine, ...(sure ? { elsewhere: repo, found: sha } : {}) };
    }
    return { git: sure || null, sha: null, repo: null, repos: mine };
  }

  /** The same repositories, and for this step also those where its side quest really changed something: a tester names a commit of each. */
  async function withListed(repos, lists, step) {
    const quest = lists.tasks.find((t) => t.id === step)?.quest;
    const at = lists.roots.filter((_, i) => lists.files.some((f) => f.repo === lists.repos[i] && f.quests.includes(quest)));
    const more = (await Promise.all(at.map((r) => repos.named(r.at)))).map((x) => x.repo).filter(Boolean);
    const own = repos.of(step);
    return { ...repos, of: (id) => (id === step ? { ...own, repos: [...new Set([...own.repos, ...more])] } : repos.of(id)) };
  }

  const silentReports = new Set(); // quests whose last report was refused because git did not answer

  // For every test result the report rests on: the files of its step that changed up to the final commit of its repository.
  async function codeSince(plan, final) {
    const { members } = readMembers(appHome, plan.id);
    const building = stepsToProve(plan, readText(plan.planFile));
    const repos = await reposOf(plan, members);
    const whole = repos.of('whole');
    const quiet = new Set(); // repositories in which git did not answer
    let unread = whole.silent.length > 0; // a path or a commit for which it did not either

    // One result counts in each repository that has its commit. One saved while git was silent is looked up now.
    const results = new Map();
    const posts = [];
    for (const [post, { commit, repo }] of readPosts(appHome, plan.id).flatMap((p) => (p.verdict ? spots(p.verdict).map((spot) => [p, spot]) : []))) {
      const { also, ...verdict } = post.verdict;
      const { step } = verdict;
      const saved = repo ? await repos.named(repo) : {};
      const found = [];
      if (saved.silent) quiet.add(repo);
      const unsure = saved.silent ? [repo] : !repo && repos.of(step).silent.length ? [null] : [];
      for (const at of commit ? new Set([...repos.of(step).repos, saved.repo].filter(Boolean)) : []) {
        const sha = await repos.has(at, commit);
        if (sha === undefined) unsure.push(at);
        if (sha) found.push({ ...post, verdict: { ...verdict, commit: sha, repo: at, named: commit } });
      }
      unread ||= unsure.length > 0;
      const kept = found.length ? found : [{ ...post, verdict: { ...verdict, commit, repo, ...(unsure.length ? { unsure } : repo ? { gone: true } : {}) } }];
      results.set(post.seq, [...(results.get(post.seq) ?? []), ...kept]);
      posts.push(...kept);
    }

    // The final commit of each repository: the one the coordinator names for it, else the one checked out there.
    const all = [...new Set([...whole.repos, ...posts.filter((p) => !p.verdict.gone).map((p) => p.verdict.repo)])].filter(Boolean);
    const folder = (repo) => repos.checkouts(repo)[0]?.top ?? repo;
    const ends = new Map();
    const names = final?.split(/[\s,]+/).filter(Boolean) ?? [];
    for (const name of names) {
      let known = false;
      for (const repo of all) {
        const sha = await repos.has(repo, name);
        if (sha === undefined) quiet.add(repo);
        if (!sha) continue;
        if (ends.has(repo) && ends.get(repo) !== sha) throw new Error(`commit "${final}" names two commits of ${repo}. Give one for each repository.`);
        ends.set(repo, sha);
        known = true;
      }
      if (!known && !quiet.size && !unread) throw new Error(`commit "${name}" is not a commit in this quest's repository. Leave it out to use the one that is checked out in ${folder(all[0]) ?? plan.cwd}.`);
    }
    const named = new Set(ends.keys());
    for (const repo of all) {
      if (named.has(repo)) continue;
      const { code, stdout } = await gitIn(folder(repo))(['rev-parse', 'HEAD']);
      if (code === 0) ends.set(repo, stdout.trim());
      else if (code !== 128) quiet.add(repo);
    }

    const changed = new Map();
    const loose = new Map();
    const facts = { repos: (id) => repos.of(id).repos, silent: (id) => repos.of(id).silent };
    const compared = resultsToCompare(building, posts, facts).filter(({ post }) => post.verdict.repo && !post.verdict.gone);
    for (const { post, step } of compared) {
      const { repo, commit } = post.verdict;
      const since = async (paths) => {
        const files = ends.has(repo) ? await changedFiles(gitIn(repo), { from: commit, to: ends.get(repo), paths }) : null;
        if (!files && ends.has(repo)) quiet.add(repo); // both commits are there, so it can only be git
        return files;
      };
      // Apart, so an added path cannot switch off the whole-repository comparison of the approved ones.
      const parts = [step.owns, step.addedOwns ?? []].map((owns) => repos.paths(repo, owns)).filter((paths) => paths.length);
      const files = [];
      for (const paths of parts.length ? parts : [[]]) files.push(await since(paths));
      changed.set(`${post.seq}/${step.id}/${repo}`, files.includes(null) ? null : [...new Set(files.flat())]);
      if (!loose.has(`${post.seq}/${repo}`)) {
        const every = await since([]);
        loose.set(`${post.seq}/${repo}`, every && ownedByNobody(every, repos.checkouts(repo).flatMap((c) => c.paths)));
      }
    }
    const outside = [];
    for (const [repo, sha] of ends) {
      const tested = [...new Set(compared.filter(({ post }) => post.verdict.repo === repo).map(({ post }) => post.verdict.commit))];
      for (const { top, paths } of repos.checkouts(repo)) outside.push({ repo, top, sha, named: named.has(repo), ...await notInFinal(gitIn(top), sha, paths, tested) });
    }
    const older = new Set();
    for (const { repo, a, b } of commitsToOrder(posts)) {
      if (!repo || (await gitIn(repo)(['merge-base', '--is-ancestor', a, b])).code !== 1) older.add(`${a} ${b}`); // 1 is "no"; no answer takes no "no" back
    }

    // A git that stays silent holds nobody up for ever: asked a second time, the report goes out and opens with it.
    const silent = unread || quiet.size > 0;
    if (!silent) silentReports.delete(plan.id);
    else if (!silentReports.has(plan.id)) {
      silentReports.add(plan.id);
      throw new Error('Not reported yet: git did not answer, so nobody can say whether the tested code is the final code. Report again in a moment. Still no answer then? The report goes out and opens with that.');
    }
    // A quest that builds nothing, or only outside git, is looked at in its own folder.
    const cover = repos.owned.length ? repos.owned : building.length ? [] : [repos.cwd].filter(Boolean);
    return { here: repos.cwd, cover, ends, results, changed, older, loose, outside, silent, quiet, repos, strange: await untold(readPosts(appHome, plan.id), members, repos) };
  }

  // What the proof part of the report needs from git: the real change since the quest began, and for each proof about the
  // whole quest and each of the judge's answers, the files that changed after it.
  async function proofFacts(plan, { here, ends, repos }) {
    const { members } = readMembers(appHome, plan.id);
    const posts = readPosts(appHome, plan.id);
    const homes = new Map(); // "<commit> <repository>" as saved -> where it is now, [{ commit, repo }]; one saved while git was silent has no repository and maybe a short hash
    for (const { commit, repo } of posts.flatMap((p) => [...(p.evidence?.proofs ?? []), ...(p.evidence?.answers ?? [])]).flatMap(spots)) {
      const key = `${commit} ${repo}`;
      if (homes.has(key)) continue;
      const found = repo ? [{ commit, repo: (await repos.named(repo)).repo ?? repo }] : [];
      for (const at of !repo && /^[0-9a-f]{7,64}$/i.test(commit) ? ends.keys() : []) {
        const sha = await repos.has(at, commit);
        if (sha) found.push({ commit: sha, repo: at });
      }
      homes.set(key, found.length ? found : [{ commit, repo }]);
    }
    const { checks, answers } = gatherEvidence(posts, homes);
    const since = new Map(); // "<commit> <repository>" -> its final commit and the files that changed
    for (const { commit, repo } of [...checks, ...answers]) {
      if (!ends.has(repo) || since.has(`${commit} ${repo}`)) continue;
      since.set(`${commit} ${repo}`, { head: ends.get(repo), since: await changedFiles(gitIn(repo), { from: commit, to: ends.get(repo), paths: [] }) });
    }
    const cwd = standsAt(plan.cwd || process.cwd(), '.').dir;
    const whole = repos.of('whole');
    // A path in the quest's own folder without git has nothing to read; one elsewhere should have.
    const unread = [...whole.silent, ...whole.bare.filter((place) => here || !within(standsAt(cwd, place).dir, cwd))];
    const files = [];
    const read = [];
    for (const at of whole.repos) {
      const end = ends.get(at);
      const git = gitIn(at);
      const start = end && await startOf(git, end, plan, at, Object.values(members ?? {}).filter((m) => m?.repoRoot === at).map((m) => m.baseSha));
      const diff = (...how) => git(['diff', '-M', '--no-ext-diff', '--no-textconv', '--no-color', ...how, start, end, '--']);
      const [stat, patch] = start ? [await diff('--numstat', '-z'), await diff('-p')] : [];
      if (stat?.code !== 0 || patch.code !== 0) { unread.push(at); continue; }
      const here = readDiff(stat.stdout, patch.stdout);
      files.push(...here.map((f) => ({ ...f, repo: at })));
      read.push({ repo: at, from: start, to: end, changed: here.length > 0 });
    }
    return { homes, since, files, read, unread: [...new Set(unread)] };
  }

  // Commits builders show in a repository the plan does not name, in a worktree or a post: only told, never read.
  async function untold(posts, members, repos) {
    const found = new Map(); // repository -> its line
    const tell = (name, commit, repo) => found.has(repo) || found.set(repo, `- Not tested: @${name} has commit ${commit.slice(0, 7)} in ${repo}, a repository the plan does not name.`);
    for (const [name, m] of Object.entries(members ?? {})) {
      const repo = m?.baseSha && m.branch ? (await repos.named(m.repoRoot)).repo : null;
      if (!repos.strangers.includes(repo)) continue;
      const { code, stdout } = await gitIn(repo)(['rev-list', '-1', `${m.baseSha}..${m.branch}`, '--']);
      if (code === 0 && stdout.trim()) tell(name, stdout.trim(), repo);
    }
    for (const { from, evidence } of posts) for (const x of evidence?.proofs ?? []) {
      if (!x.red && repos.strangers.includes(x.repo) && members?.[from]?.workspace !== 'reviewer') tell(from, x.commit, x.repo);
    }
    return [...found.values()];
  }

  // Where the quest's change begins: before every worker's branch and the approval. Too early only counts more as changed.
  // The approval saved the commit of the quest's own repository; for another one the date has to do.
  async function startOf(git, end, plan, at, branched) {
    const approvedAt = plan.council?.approvedAt;
    const before = plan.start?.repo === at ? plan.start.sha : Number.isFinite(approvedAt) ? (await git(['rev-list', '-1', '--first-parent', `--before=${new Date(approvedAt - 1000).toISOString()}`, end])).stdout.trim() : '';
    const from = [...new Set([before, ...branched])].filter(Boolean);
    const found = from.length ? await git(['merge-base', '--octopus', end, ...from]) : await git(['hash-object', '-t', 'tree', '/dev/null']); // all of it is new
    return found.code === 0 ? found.stdout.trim() : null;
  }

  // Whether the author of a post has left the quest since: stopped, or another agent has its name now.
  function hasLeft(id) {
    const { members } = readMembers(appHome, id);
    return ({ from, seq }) => !members[from] || members[from].status === 'killed' || members[from].briefSeq > seq;
  }

  // Throws when a building step has no result that counts for the final code. Steps 6 and later add their own checks here.
  function testedNow(plan, posts, { here, cover, strange, ends, changed, older, loose, outside, silent, quiet, repos }) {
    const { failures, lines, stopped, passed, needs } = reportResults(stepsToProve(plan, readText(plan.planFile)), posts, decisionsOf(posts).stopped, ({ seq, verdict }, step) => changed.get(`${seq}/${step.id}/${verdict.repo}`), {
      gone: hasLeft(plan.id), older: (a, b) => older.has(`${a} ${b}`), loose: ({ seq, verdict }) => loose.get(`${seq}/${verdict.repo}`), lineSince: plan.finishLine?.changedBy,
      repos: (id) => repos.of(id).repos, bare: (id) => repos.of(id).bare, cover, here, silent: (id) => repos.of(id).silent, quiet: (repo) => quiet.has(repo),
    });
    needs.push(...strange);
    const shown = cover.filter((repo) => ends.has(repo));
    const silence = silent ? ['- Git did not answer, also at the second try. The results below are what the testers said: nobody could check that the tested code is still the code at the end, or that all of it is committed.'] : [];
    for (const { repo, top, sha, dirty, ahead, unknown, named } of outside) {
      const where = shown.length > 1 || top !== here ? ` in ${top}` : '';
      const files = `${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ` and ${dirty.length - 5} more` : ''}`;
      // Naming the final commit says that what is not in it is left out; the person reads that.
      if (dirty.length && named) needs.push(`- Not in the final commit${where}: uncommitted changes in ${files}.`);
      else if (dirty.length) failures.push(`- not committed${where}: ${files}. Commit it and let a tester check it. Is it no part of this quest? Pass ${sha.slice(0, 7)} as commit, and the report says that it is left out`);
      for (const what of quiet.has(repo) ? [] : unknown) (named ? needs : failures).push(`- git did not say whether there are ${what} in this quest's files${where}${named ? '; they would not be in the final commit.' : `: report again. Still no answer? Pass ${sha.slice(0, 7)} as commit, and the report says so`}`);
      if (ahead.length && named) needs.push(`- Not in the final commit${where}: newer changes in this quest's files on branch ${ahead.slice(0, 5).join(', ')}.`);
      if (ahead.length && !named) failures.push(`- branch ${ahead.slice(0, 5).join(', ')} has newer changes in this quest's files that are not in what is checked out in ${top} (${sha.slice(0, 7)}). Which commit is the final one? Pass it as commit`);
    }
    const final = shown.map((repo) => `${ends.get(repo).slice(0, 7)}${shown.length > 1 || repo !== here ? ` in ${repo}` : ''}`);
    if (failures.length) {
      throw new Error(`Not reported yet: every building step needs a tester's VERIFIED for the code as it is at ${final.length ? `the final commit ${final.join(' and ')}` : 'the end'}.\n${failures.join('\n')}\nLet a tester check it again on that commit. Is the final commit not the one checked out there? Pass it as commit${final.length > 1 ? ', one for each repository with a comma between them' : ''}. Does a step stay unfinished? Record it: swarm_decide with kind "stopped", its step, why, and what is needed; the report then opens with it.`);
    }
    const none = silent ? 'not known, git did not answer' : 'not known, no repository was found';
    return { stopped, passed, silence, needs, lines: [...(final.length ? final : [none]).map((commit) => `- final commit: ${commit}`), ...lines] };
  }

  /**
   * The level for the change as it is now, and whether nothing was to be built. A level that rose is saved at once, so it
   * stays also when this report is refused, with what it was and why. One that only git's silence or an empty list raised
   * is not kept: the work may still come.
   * null for a quest whose approved plan has no "## Proof".
   */
  function levelNow(plan, posts, { proof, repos }) {
    if (!plan.proof) return null;
    if (!proof) throw new Error('The plan changed while the report was being made: report again.');
    const { files, read, unread } = proof;
    const { touches, gated } = gatherEvidence(posts);
    // What git shows decides this, not who owns a step. A path it cannot see may hold anything.
    const seen = stepsToProve(plan, readText(plan.planFile)).every((s) => !repos.of(s.id).bare.length);
    const nothing = seen && read.length > 0 && !files.length && !unread.length;
    const at = (change) => proofLevel({ plan: plan.proof, approved: true, change: { files, touches, gated, ...change }, saved: plan.proofLevel });
    const level = at({ unread, nothing });
    const sure = at({ nothing: !files.length });
    const rose = (p) => LEVELS.indexOf(sure.level) > LEVELS.indexOf(p.proofLevel);
    if (rose(plan)) {
      updatePlan(appHome, plan.id, (p) => (rose(p) ? Object.assign(p, { proofRise: { from: p.proofRise?.from ?? p.proofLevel, why: sure.why.slice(0, 3) }, proofLevel: sure.level, updatedAt: now() }) : p));
    }
    return { level, nothing, rise: readPlan(appHome, plan.id).proofRise ?? null };
  }

  /**
   * The report's part about proof, from the results testedNow let through. Throws when a check the level asks for has
   * neither a proof that counts nor a reason. `now` is levelNow's answer; without one there is nothing to say.
   */
  function provenNow(plan, posts, now, { stopped, passed }, { cover, ends, changed, proof, repos, silent: unheard }, skipped) {
    if (!now) return null;
    const { level, nothing, rise } = now;
    const sha = ends.get(cover[0]) ?? ends.get(repos.cwd) ?? null;
    const held = (x) => ({ ...x, ...proof.since.get(`${x.commit} ${x.repo}`) });
    const building = stepsToProve(plan, readText(plan.planFile));
    const { checks, answers } = gatherEvidence(posts, proof.homes);
    const { members } = readMembers(appHome, plan.id);
    const writers = Object.keys(members ?? {}).filter((name) => members[name].workspace !== 'reviewer').map((name) => ({ name, step: stepOfMember(plan, members, posts, name) }));
    const steps = building.map((step) => {
      const by = passed.get(step.id) ?? []; // one for each repository its paths lie in
      const { repos: homes, silent, bare } = repos.of(step.id);
      const files = by.flatMap(({ seq, verdict: { commit, named, repo } }) => [commit, named].map((name) => [name, changed.get(`${seq}/${step.id}/${repo}`)]));
      const places = [...step.owns, ...(step.addedOwns ?? [])];
      const mine = (at) => proof.files.filter((f) => f.repo === at).flatMap((f) => [f.path, f.from].filter(Boolean));
      const idle = homes.length > 0 && !silent.length && !bare.length && !proof.unread.length
        && homes.every((at) => proof.read.some((r) => r.repo === at) && ownedByNobody(mine(at), repos.paths(at, places)).length === mine(at).length);
      const reds = posts.filter((p) => p.evidence?.step === step.id).flatMap((p) => p.evidence.proofs.filter((x) => x.red).map((x) => ({ ...x, post: p.seq })));
      return {
        id: step.id,
        idle,
        title: by.some((p) => p.verdict.step === 'whole') ? `${step.name}, tested again only with the whole quest` : step.name,
        result: by[0]?.verdict.result ?? 'stopped',
        proofs: [...by.flatMap((post) => (post.evidence?.proofs ?? []).filter((x) => !x.red).flatMap(spots).filter((x) => !x.repo || !post.verdict.repo || x.repo === post.verdict.repo).map((x) => ({ ...x, post: post.seq }))), ...reds],
        builders: [...step.owners, ...writers.filter((w) => w.step === step.id).map((w) => w.name)],
        head: ends.get(by[0]?.verdict.repo) ?? sha,
        git: homes.length > 0 || silent.length > 0,
        changed: Object.fromEntries(files.filter(([name]) => name)),
      };
    });
    // Where nothing was to be built, those who did the steps are the ones who cannot judge them.
    const doers = building.length ? building.flatMap((s) => s.owners) : planFileSteps(plan).map((s) => s.owner);
    const report = evidenceReport({
      level, rise, nothing, sources: proof, steps, points: plan.proof.points, answers: answers.map(held), proofs: checks.map((p) => held({ ...p, ...(p.check === 'challenge' && !p.on && members?.[p.by] ? { on: modelOf(members[p.by]) } : {}) })), repos: cover, skipped, severalModels,
      also: plan.recipePlan?.dependsOn ? [{ check: 'challenge', name: 'a challenge by several models, since other code depends on it' }] : [],
      testers: [...passed.values()].flat().filter((p) => p.verdict.step !== 'whole').map((p) => p.from),
      builders: [...doers, ...writers.map((w) => w.name)],
      head: sha, git: cover.length > 0 || unheard,
    });
    if (report.unexplained.length && !stopped.some((d) => d.step === 'whole')) {
      const challenge = plan.recipe && report.unexplained.some((l) => l.includes('(challenge). '));
      const how = [
        challenge && 'For the challenge, start a challenger on another model, until two agents on two models have looked: swarm_add with role: "challenger" and workspace: "reviewer". It posts its proof with check: "challenge".',
        report.unexplained.length > (challenge ? 1 : 0) && `Let someone who did not build it run ${challenge ? 'the others' : 'them'} and post the proof with that check, or for eval the answers.`,
      ].filter(Boolean).join(' ');
      throw new Error(`Not reported yet: this quest runs at ${level.level} (${level.why.slice(0, 3).join('; ')}), and these checks have no proof and no reason.\n${report.unexplained.join('\n')}\n${how} Does one not fit this work? Pass skipped: [{ check, why }]; the person reads the reason in the report.`);
    }
    return report;
  }

  /** The report's part about the challenge. Throws while a finding that blocks has no answer, unless the step it is about or the whole quest was stopped. */
  function challengeNow(posts, stopped, { plan, code }) {
    const challenge = challengeReport(posts, { plan, code, stopped: stopped.map((d) => d.step) });
    if (challenge?.blocking.length) {
      throw new Error(`Not reported yet: these findings have no answer.\n${challenge.blocking.map((p) => `- ${p}`).join('\n')}\nAnswer them with swarm_post: findings: [{ same: ["<number>"], outcome: "acted on" or "dismissed", why, checked }]. Cannot say? Record it: swarm_decide with kind "stopped" and the step it is about, or "whole" when that is not known; the report then shows them as not answered.`);
    }
    return challenge;
  }

  /** The report of a question: its answer, with what the researchers still dispute. Throws while something is missing; it has no plan, so nothing was approved, built or tested. */
  function answerText(id, plan, text) {
    if (stageOf(plan) === 'keep') throw new Error('This question is answered already. It opens again when the person writes, or when swarm_plan makes it a "build" or a "bug".');
    const lacks = [...answerLacks(text), ...councilFailures(id, plan)];
    if (lacks.length) throw new Error(`Not answered yet:\n${lacks.map((l) => `- ${l}`).join('\n')}`);
    const disputes = Object.entries(councilNow(id, plan).disputes).flatMap(([name, open]) => open.map((what) => `- @${name}: ${what}`));
    return disputes.length ? `${text}\n\n## Still disputed\n${disputes.join('\n')}` : text;
  }

  /** What a report went out without, as one decision made for the person. */
  const leftOut = ({ level, left }) => ({
    kind: 'made',
    level,
    left,
    what: `Reported at ${level} without ${left.map((l) => l.name).join(', ')}.`,
    why: left.map((l) => `${l.name}: ${l.why}`).join('; '),
    evidence: 'the reasons in skipped, given with swarm_report',
    undo: 'write in the Quest panel which of them you want; the quest then goes on and runs them',
  });

  // The coordinator's report: forge to keep. The quest then pauses for the person.
  async function runSwarmReport(args) {
    const { id, plan: before } = loadGatePlan(args.swarm_id);
    requireCoordinator(id, 'swarm_report', 'post your result on the board for @coordinator instead.');
    const final = args.commit === undefined ? null : String(args.commit).trim();
    const skipped = readSkipped(args.skipped);
    const facts = newRules(before) && before.building ? await codeSince(before, final) : null; // asks git, so before the lock
    if (facts && before.proof) {
      facts.proof = await proofFacts(before, facts);
      // The whole quest is in each of its repositories that a step owns files in, that changed since the approval, or that git did not show.
      const { read, unread } = facts.proof;
      facts.cover = facts.repos.of('whole').repos.filter((repo) => facts.cover.includes(repo) || unread.includes(repo) || read.some((r) => r.repo === repo && r.changed));
    }
    // The commit the report is about in each repository, as the lists name them: by the main folder.
    const finals = {};
    for (const [repo, sha] of before.sideQuests && facts ? facts.ends : []) { const root = await repoOf(repo); if (root) finals[root.main] = sha; }
    const changed = before.sideQuests ? await changedNow(id, readLists(appHome, id, before), finals) : null;
    const late = ({ seq }) => { throw new Error(`A new test result (#${seq}) came in while the report was being made: read it, then report again.`); };
    const entry = withSwarmLock(appHome, id, () => {
      const { plan } = loadGatePlan(id);
      const stage = stageOf(plan);
      const answer = plan.recipe === 'question' ? answerText(id, plan, String(args.text)) : null;
      if (answer === null && stage !== 'forge') throw new Error(`swarm_report is for a running quest (stage forge); this one is at ${stage}.`);
      const unfinished = plan.sideQuests ? sideQuestsEnd(id, plan, changed) : [];
      const board = () => readPosts(appHome, id).flatMap((p) => (!facts || !p.verdict ? [p] : facts.results.get(p.seq) ?? late(p)));
      let posts = board();
      if (newRules(plan) && plan.building && !facts) throw new Error('The plan was approved while the report was being made: report again.');
      const level = facts && levelNow(plan, posts, facts);
      for (const keep of [keepFinishLine, keepEval]) keep(plan, readText(plan.planFile));
      const tested = facts && testedNow(plan, posts, facts);
      tested?.needs.unshift(...unfinished);
      const proven = facts && provenNow(plan, posts, level, tested, facts, skipped);
      // As they stand on the board: a result for two repositories is one post there. Before the decision below, so a refusal saves nothing.
      const challenge = newRules(plan) ? challengeNow(readPosts(appHome, id), tested?.stopped ?? decisionsOf(posts).stopped, { plan, code: proven?.challengers }) : null;
      if (proven?.left.length) {
        const left = leftOut(proven);
        if (!decisionsOf(posts).made.some((d) => d.what === left.what && d.why === left.why)) postDecision(id, left);
        posts = board();
      }
      // The post first: if it cannot be saved the quest stays in the forge, so it can be reported again.
      const entry = appendPost(appHome, id, { ts: now(), from: 'coordinator', to: [], text: reportText(answer ?? String(args.text), plan, posts, tested, proven, challenge, rivalsReport(plan, readMembers(appHome, id).members)), channel: 'general', kind: 'report', ...(answer === null ? {} : { answer: true }) });
      questLog.stage(id, { from: stage, to: 'keep', by: 'swarm_report' });
      updatePlan(appHome, id, (p) => Object.assign(p, { stage: 'keep', updatedAt: now() }));
      return entry;
    });
    silentReports.delete(id);
    return { swarmId: id, stage: 'keep', seq: entry.seq };
  }

  const asking = atMost(8); // each question is a process of its own

  async function runSwarmRead(args) {
    const swarmId = assertValidSwarmId(args.swarm_id);
    const plan = readPlan(appHome, swarmId);
    const membersData = readMembers(appHome, swarmId);
    if (!plan || !membersData) {
      throw new Error(`Unknown swarm_id "${swarmId}": call swarm_plan first`);
    }

    if (stripAt(args.reader || 'coordinator') === 'coordinator' && isCoordinatorProcess(swarmId)) touchWatchdog(swarmId);
    let posts = readPosts(appHome, swarmId, {
      since: args.since ?? 0,
      seqs: args.seqs ?? null,
      limit: args.limit ?? null,
    });
    const allPosts = readPosts(appHome, swarmId);
    const latestSeq = allPosts.length ? Number(allPosts[allPosts.length - 1].seq) || 0 : 0;

    markRead(swarmId, stripAt(args.reader || 'coordinator'), latestSeq, membersData);
    let withheld = 0;
    if (openChat(plan) && posts.some((p) => p.held || isChallenger(membersData.members?.[p.from]?.role))) {
      // The terminal says who reads, and `reader` only when that is not known. It is no wall: the board is a plain file.
      const { me, unknown } = callerIn(swarmId, { always: true });
      const reader = (me && !unknown && seatIn(swarmId, me)) || stripAt(args.reader || 'coordinator');
      if (reader !== 'coordinator') {
        const sealed = new Set(heldIn(allPosts, readRun(appHome, swarmId)).map((p) => p.seq));
        const all = posts.length;
        posts = posts.filter((p) => p.from === reader || (!sealed.has(p.seq) && !unseenBy(reader, p, membersData.members, allPosts)));
        withheld = all - posts.length;
      }
    }

    let membersStatus = null;
    let stall = null;
    if (args.status !== false) {
      const terminals = await listHcTerminals();
      const liveMap = liveMapFrom(terminals);
      membersStatus = {};
      const availableProviders = await openProviders(plan);
      const modelInfo = {};
      const landings = {};
      // The host of an ended terminal answers nothing. An empty list is no answer from hc: then ask them all.
      const answers = (m) => m.status !== 'killed' && (!terminals.length || isLiveTerm(liveMap[m.terminal]));
      await Promise.all(Object.entries(membersData.members ?? {}).map(async ([name, m]) => {
        if (!m) return;
        // A stopped worker's worktree can still hold unmerged work (the wrap-up card needs to know); a removed one costs nothing.
        [landings[name], modelInfo[name]] = await Promise.all([
          workerLanding(m),
          answers(m) ? asking(() => inspectWorker(m, m.terminal ? liveMap[m.terminal] : null)) : null,
        ]);
      }));
      const anyRateLimited = Object.values(modelInfo).some((x) => x?.rateLimit);
      for (const [name, m] of Object.entries(membersData.members ?? {})) {
        const live = m.terminal ? liveMap[m.terminal] : null;
        const rl = modelInfo[name]?.rateLimit ?? null;
        const suggested = rl
          ? pickFallbackProvider({
              currentProvider: m.provider,
              availableProviders,
              failover: m.fallbackProviders ?? plan.failover ?? null,
            })
          : null;
        membersStatus[name] = {
          ...m,
          liveState: live?.state ?? (m.status === 'killed' ? 'killed' : 'unknown'),
          liveStatus: live?.status ?? m.status,
          turn: live?.turn ?? null,
          live: live ? { status: live.status, state: live.state, reason: live.reason } : undefined,
          landing: landings[name] ?? null,
          chatId: modelInfo[name]?.chatId ?? null,
          dialog: modelInfo[name]?.dialog ?? null,
          liveModel: modelInfo[name]?.model ?? null,
          liveEffort: modelInfo[name]?.effort ?? null,
          rateLimited: Boolean(rl),
          rateLimit: rl,
          ...(rl ? { failoverSuggestion: { provider: suggested } } : {}),
        };
      }
      stall = diagnoseStall({
        members: membersData.members,
        liveMap,
        posts: allPosts,
        coordinatorLastReadSeq: membersData.coordinator?.lastReadSeq ?? 0,
        held: heldAgents(appHome),
        chat: newChat(plan) ? readRun(appHome, swarmId) : null,
      });
    }

    return {
      swarmId,
      latestSeq,
      posts,
      ...(withheld ? { withheld } : {}),
      ...versionsShown(swarmId),
      ...(args.status !== false ? { plan, coordinator: membersData.coordinator, members: membersStatus, stall, decisions: decisionsOf(allPosts) } : {}),
    };
  }

  // ---- A switch the person chose: saved beside the plan at once, and carried out when the agent rests ----

  /** The line of the plan an agent goes by, its own name when it has none. */
  const lineIn = (agents, name) => plannedName({ agents }, name) ?? name;

  /** Why an agent has nothing left to do that another model could do, or null. A new brief, or a step that was sent back, gives it work again. */
  function finishedWhy(name, m, posts, lists, plan) {
    if (m.status !== 'killed' && beforeApproval(plan)) return null; // whoever has read still answers the plan; one that was ended answers nothing
    const lane = lists && m.lane ? lists.tasks.find((t) => String(t.id) === String(m.step))?.lanes[m.lane] : null;
    if (lane) return lane.state === 'done' && lane.agent === name ? `it has finished its part of step ${m.step}` : null;
    const last = posts.findLast((p) => p.from === name && p.seq > (m.briefSeq ?? 0));
    return last?.kind === 'done' ? `it said in #${last.seq} that it is finished` : null;
  }

  /** Who tests which step, as the approved plan says it: { name: [step] }, or null. */
  const testsOf = (plan) => testersIn(readText(swarmPaths(appHome, plan.id).approvedPlan) ?? (plan.planFile ? readText(plan.planFile) : null))?.tests ?? null;

  /** What to say when `line` runs the same model as one whose work it checks, or who checks it; null when nobody does. `to`: what it is about to run. */
  function sameModelNote(plan, line, to) {
    const agents = withSwitches(plan).agents ?? {};
    const on = { ...agents, ...(agents[line] ? { [line]: { ...agents[line], ...to } } : {}) };
    const pairs = sharedModels({ agents: on, building: plan.building ?? [], tests: testsOf(plan) }, line, sameModel);
    return pairs.map(([checker, builder]) => `@${checker} and @${builder}, whose work it checks, run the same model (${on[checker].provider} ${on[checker].model}), so it may miss the same mistakes`).join('. ') || null;
  }

  /** The same for one that is switched later. A plan file that cannot be read now stops no switch. */
  function noteNow(id, line, to) {
    try { return sameModelNote(draftOf(id, readPlan(appHome, id)).plan, line, to); } catch { return null; }
  }

  /** Whether the lists say that a line has nothing left to do: null when they cannot tell. */
  function lineOver(plan, lists, line, role) {
    if (!lists) return null;
    const own = (plan.building ?? []).filter((s) => s.owners.includes(line)).map((s) => String(s.id));
    const over = (t, lanes) => lanes.every((l) => !t.lanes[l] || t.lanes[l].state === 'done');
    if (own.length) return lists.tasks.filter((t) => own.includes(String(t.id))).every((t) => over(t, ['builder']));
    const tests = testsOf(plan)?.[line];
    return isChecker(role) ? lists.tasks.filter((t) => !tests || tests.includes(String(t.id))).every((t) => over(t, ['checker', 'prover'])) : null;
  }

  /** What the person chose for this agent's line and it never got, or null. `has`: the post its model comes from. */
  function owedSwitch(id, name, has) {
    const run = readRun(appHome, id);
    const planned = lineIn(linesNow(readPlan(appHome, id).agents ?? {}, switchesOf(run)), name);
    const line = switchesOf(run).lines[planned];
    return line && line.post !== has ? { ...line, planned } : null;
  }

  /**
   * An agent that was being started while the person switched its line, or that gets its next brief after that, has the old
   * model: it switches like one that was there. What waits for an older agent of its name goes. Under the lock.
   */
  function putInLine(id, name, has) {
    const line = owedSwitch(id, name, has);
    const waits = switchesOf(readRun(appHome, id)).waiting.find((w) => w.name === name);
    if (!line && !waits) return;
    if (line && waits?.post === line.post && claimHolds(waits.claim)) return; // it is getting that model right now
    updateRun(appHome, id, (r) => {
      const s = r.switches = switchesOf(r);
      s.waiting = s.waiting.filter((w) => w.name !== name);
      if (!line) return;
      const { planned, provider, model, effort, post, why = '', anyone = false } = line;
      // The same choice still waits for the same: a job that runs, quota, and what was said about both.
      const { goOn, told, job, jobTold, silent } = waits?.post === post ? waits : {};
      s.waiting.push({ name, line: planned, to: { provider, model, effort }, post, why, anyone, at: now(), goOn, told, job, jobTold, silent });
    });
  }

  /** Before the approval, a plan with a file of its own: { plan, now }, the plan as if its text was approved, and the file. Else { plan } as it is. */
  function draftOf(id, plan) {
    if (!beforeApproval(plan) || !plan.planFile || plan.planFile === path.join(swarmDir(appHome, id), 'plan.md')) return { plan };
    const now = planFileNow(id, plan);
    if (!now.old) throw new Error(now.cut ? cutOffText(now.cut) : `The plan file ${now.file} is not there.`);
    return { plan: { ...plan, ...frozenAtApproval(now.old.text) }, now };
  }

  /**
   * Under the lock: the person's choice goes into the plan file, and is a version of its own that asks nobody. Lines in the file
   * that nobody has sent stay unsent. A plan that waits for the person goes on waiting, with its new text. Returns the version's number, or null without versions.
   */
  function switchInPlan(id, plan, at, line, to, { reason, why }) {
    const text = withLine(at.old.text, line, to, reason);
    if (text === null) throw new Error(`The line of @${line} in "## Agents" of ${at.file} could not be changed: write ${shown(to)} there yourself.`);
    const { newest } = teamNow(id, plan) ?? {};
    if (text !== at.old.text) putInPlanFile(id, at, text, true);
    const sent = newest ? withLine(versionText(id, newest.n), line, to, reason) : null;
    const version = sent && sent !== versionText(id, newest.n) ? saveVersion(id, sent, { why, switched: line, designs: newest.designs }).n : null;
    if (version) tellTypos(id);
    if (plan.council?.state === 'awaiting_approval' && plan.council.planSha === at.old.sha) {
      const is = readPlanFile(at.file);
      if (is?.text !== text) { // somebody wrote in it at this very moment, and nobody has proposed that
        backToDrafting(id, 'swarm_switch', 'plan changed');
        return version;
      }
      updatePlan(appHome, id, (p) => { p.council = { ...p.council, planSha: is.sha, proposedAt: now() }; p.updatedAt = now(); });
      appendPost(appHome, id, { ts: now(), from: 'council', to: [], text: `The plan waits for your approval. This is asked again because a switch changed the plan file${version ? `, which is v${version} now` : ''}: ${why}. Nothing else in it is different.`, channel: 'system', kind: 'system' });
    }
    return version;
  }

  /**
   * swarm_switch with `person_post`: what the person wrote about one agent. Under one lock it is compared with their post,
   * saved as the line that counts now, used up, and put in line for each agent that works on it. Then whoever rests is
   * switched here, and the others when their turn ends (carrySwitches).
   */
  async function switchAsAsked(args) {
    const { id } = loadGatePlan(args.swarm_id);
    const name = stripAt(args.name);
    if (name === 'coordinator') throw new Error('The coordinator cannot be switched: it runs the quest.');
    validateName(name);
    for (const no of ['only_provider', 'abort']) if (args[no]) throw new Error(`Leave ${no} out with person_post: the agent they named switches when its turn ends.`);
    requireCoordinator(id, 'A switch the person asked for', 'ask @coordinator on the board instead.');
    const saved = withSwarmLock(appHome, id, () => {
      const posts = readPosts(appHome, id);
      const wordIn = (before, agents) => personSwitch({ posts, used: before.used, agents }, { ...args, name, person_post: Number(args.person_post) });
      // The person sees why their change was refused, once. What the coordinator can do right by itself is only its own answer.
      const tell = ({ to, post }, reason) => {
        const text = `@${name} was not switched to ${shown(to)}, which the person chose in #${post}: ${reason.replace(/\.$/, '')}. Nothing was changed, and #${post} can still be used.`;
        if (!posts.some((p) => p.kind === 'system' && p.text === text)) appendPost(appHome, id, { ts: now(), from: 'coordinator', to: [], text, channel: 'system', kind: 'system' });
      };
      let draft;
      try { draft = draftOf(id, loadGatePlan(id).plan); } catch (e) {
        const { plan } = loadGatePlan(id);
        const before = switchesFor(plan);
        tell(wordIn(before, linesNow(plan.agents ?? {}, before)), e.message);
        throw new Error(`@${name} was not switched: ${e.message} #${args.person_post} can still be used.`);
      }
      const { plan } = draft;
      const { members } = readMembers(appHome, id);
      const lists = readLists(appHome, id, plan);
      const before = switchesFor(plan);
      const agents = linesNow(plan.agents ?? {}, before);
      const word = wordIn(before, agents);
      const { line, to, post, why, anyone } = word;
      const not = (reason, { pick = false } = {}) => { if (!(pick && anyone)) tell(word, reason); throw new Error(`@${name} was not switched: ${reason}. Nothing was changed, and #${post} can still be used.`); };
      const there = Object.entries(members).filter(([n, m]) => m.status !== 'killed' && lineIn(agents, n) === line);
      if (!Object.hasOwn(agents, line) && !there.length) not('nobody in this quest has that name');
      const role = agents[line]?.role ?? there[0]?.[1].role;
      const finished = there.flatMap(([n, m]) => { const reason = finishedWhy(n, m, posts, lists, plan); return reason ? [{ name: n, reason }] : []; });
      const running = there.filter(([n]) => !finished.some((f) => f.name === n));
      const over = lineOver(plan, lists, line, role);
      if (!running.length && (over || (over === null && finished.length))) not(finished[0]?.reason ?? 'its steps are finished');
      const stop = quotaStop(plan)(to.provider, to.model);
      if (stop) not(stop.text, { pick: true });
      const changed = { ...plan, agents: { ...agents, [line]: { role, ...agents[line], ...to } } };
      for (const [n, m] of running.length ? running : [[line, { role }]]) {
        const clash = rivalClash(changed, members, { ...m, name: n, role: m.role, provider: to.provider, model: to.model === 'default' ? null : to.model }, { approved: !beforeApproval(plan) || Boolean(draft.now) });
        if (clash) not(clash, { pick: true });
      }
      const inPlan = draft.now && plan.agents?.[line];
      const reason = `${anyone ? `the coordinator picked it, as the person left it open in #${post}` : `the person chose it in #${post}`}${why ? `: ${why}` : ''}`;
      const version = inPlan ? switchInPlan(id, loadGatePlan(id).plan, draft.now, line, to, { reason, why: `@${line} runs with ${shown(to)}, because ${reason}` }) : null;
      updateRun(appHome, id, (r) => {
        const s = r.switches = switchesOf(r);
        if (!inPlan) s.lines[line] = { ...(plan.agents?.[line] ? {} : { role }), ...to, post, ...(why ? { why } : {}), ...(anyone ? { anyone } : {}) };
        s.used.push(`${post}/${line}`);
        for (const [n] of running) {
          const old = s.waiting.find((w) => w.name === n);
          s.waiting = s.waiting.filter((w) => w !== old);
          // One that is being switched right now keeps its claim: whoever carries it out leaves the newer choice in line.
          s.waiting.push({ name: n, line, to, post, why, anyone, at: now(), ...(args.continue_now === undefined ? {} : { goOn: args.continue_now }), ...(old?.claim ? { claim: old.claim } : {}) });
        }
      });
      // An older failure was about the model it had.
      if (plan.agentFailures?.[line]) updatePlan(appHome, id, (p) => { delete p.agentFailures[line]; });
      for (const { name: n, reason } of finished) tellNotSwitched(id, { name: n, reason, w: { to, post, line } });
      if (anyone) postDecision(id, { kind: 'made', what: `@${line} runs with ${shown(to)}`, why: String(args.reason ?? '').trim() || why || 'you let the coordinator pick', evidence: `#${post}, where you left the choice to the coordinator`, undo: 'choose again in the Quest panel' });
      const warning = sameModelNote(plan, line, to);
      // Nobody is at work for it, so no other post would say it.
      if (!running.length && !version) appendPost(appHome, id, { ts: now(), from: 'coordinator', to: [], text: `@${line} starts with ${shown(to)}: ${anyone ? `the coordinator picked it, as the person left it open in #${post}` : `the person chose it in #${post}`}${warning ? `. ${warning}` : ''}`, channel: 'system', kind: 'system' });
      return { line, to, post, finished, warning, ...(inPlan ? { plan: { file: draft.now.file, ...(version ? { version } : {}) } } : {}), names: running.map(([n]) => n) };
    });
    if (saved.plan) tellCutOff(id, saved.plan.file); // what the file was before is a version, or one line different
    const went = saved.names.length ? await carrySwitches(id, { only: saved.names, atOnce: true }) : [];
    const left = switchesOf(readRun(appHome, id)).waiting;
    const told = new Set(went.map((w) => w.name));
    return {
      swarmId: id,
      line: saved.line,
      to: saved.to,
      person_post: saved.post,
      ...(saved.warning ? { warning: saved.warning } : {}),
      ...(saved.plan ? { plan: saved.plan } : {}),
      note: saved.names.length ? `Whoever starts for @${saved.line} from now on gets ${shown(saved.to)} too.` : `@${saved.line} is not at work now. It starts with ${shown(saved.to)}, and a second one too.`,
      switched: went.filter((w) => w.switched).map(({ switched }) => switched),
      waits: saved.names.filter((n) => !told.has(n) && left.some((w) => w.name === n)).map((n) => ({ name: n, reason: left.find((w) => w.name === n).job ? 'a job it started still runs, and a switch to another maker would end it. It is saved, and it switches when the job has ended' : 'it is saved, and it switches when its turn ends' })),
      skipped: [...saved.finished, ...went.filter((w) => w.reason).map(({ name: n, reason }) => ({ name: n, reason }))],
    };
  }

  const claimHolds = (claim) => Boolean(claim) && now() - claim.at < SWITCH_MS && processRuns(claim.pid);

  /**
   * Carries out the switches that wait, each for an agent that rests: claimed under the lock, so that of several processes one
   * does it. `me` is the seat whose tool process calls, and it never does its own: the switch ends that process. `atOnce`: the
   * coordinator asked just now, so a pause only keeps the agent resting, as for any switch. Returns
   * [{ name, switched } or { name, reason }] for what was decided; who is still at work is in neither.
   */
  async function carrySwitches(id, { me = null, only = null, atOnce = false } = {}) {
    if (!switchesOf(readRun(appHome, id)).waiting.length) return [];
    const terminals = await listHcTerminals();
    if (!terminals.length) return []; // hc could not be asked who rests
    const live = liveMapFrom(terminals);
    const done = [];
    const due = withSwarmLock(appHome, id, () => {
      const run = readRun(appHome, id);
      const plan = readPlan(appHome, id);
      const membersData = readMembers(appHome, id);
      const posts = readPosts(appHome, id);
      const agents = run.pause ? agentsNow(id, terminals, { anyway: true }) : [];
      let lists = null;
      try { lists = readLists(appHome, id, plan); } catch {}
      const mine = [];
      const keep = switchesOf(run).waiting.filter((w) => {
        const m = membersData.members[w.name];
        if (!m || m.status === 'killed') return false; // whoever comes after it starts with the new line
        if (w.name === me || (only && !only.includes(w.name)) || claimHolds(w.claim) || switching.has(`${id}/${w.name}`)) return true;
        const paused = sq.pausedBy(run.pause, agents.find((a) => a.name === w.name)?.quest ?? null);
        if (paused && !atOnce) { delete w.silent; return true; }
        const { terminal } = resolveRecordTerminal(id, membersData, w.name, terminals);
        if (!isLiveTerm(live[terminal]) || ['working', 'starting', 'blocked'].includes(live[terminal].status)) { delete w.askAt; delete w.job; delete w.silent; return true; }
        w.tried ??= now(); // from here on posts wait for it, and only for HOLD_MS
        if (w.askAt > now() && !atOnce) return true;
        const finished = finishedWhy(w.name, m, posts, lists, plan);
        if (finished) { done.push({ name: w.name, reason: finished, w }); return false; }
        const stop = quotaStop(plan)(w.to.provider, w.to.model);
        if (!stop) delete w.told;
        else {
          if (!w.told) done.push({ name: w.name, reason: `${stop.text}. It waits for that`, w });
          w.told = true;
          delete w.silent;
          return true;
        }
        // A silent chat counts as silent only while it is asked. A sleep or no tool process leaves a hole too; askAt is the last look plus ASK_AGAIN_MS.
        if (!w.askAt || now() - w.askAt > UNASKED_MS - ASK_AGAIN_MS) delete w.silent;
        w.claim = { at: now(), pid: process.pid };
        mine.push({ w: { ...w }, m, terminal, paused, hc: live[terminal] });
        return true;
      });
      for (const d of done) tellNotSwitched(id, d); // before it is out of the line: one that dies in between says it twice, and never not at all
      updateRun(appHome, id, (r) => { r.switches = { ...switchesOf(r), waiting: keep }; });
      return mine;
    });
    for (const d of due) switching.add(`${id}/${d.w.name}`);
    const went = await Promise.all(due.map(async (d) => {
      try { return await carryOne(id, d); } finally {
        switching.delete(`${id}/${d.w.name}`);
        // Whatever went wrong: what is still in line is free for the next look.
        dropWaiting(id, d.w, () => false);
      }
    }));
    const out = [...done, ...went.filter(Boolean)].map(({ name, switched, reason }) => ({ name, ...(switched ? { switched } : { reason }) }));
    if (out.length) await redraw(id); // this also runs with no tool command around it
    return out;
  }

  /** The entry this process claimed leaves the line when `over` says so and no newer choice took its place; else it only loses the claim. */
  function dropWaiting(id, w, over = () => true) {
    try {
      updateRun(appHome, id, (r) => {
        const s = r.switches = switchesOf(r);
        const is = s.waiting.find((x) => x.name === w.name && x.claim?.pid === w.claim.pid && x.claim.at === w.claim.at);
        if (!is) return false;
        if (is.post === w.post && over()) s.waiting = s.waiting.filter((x) => x !== is);
        else {
          delete is.claim;
          if (is.post === w.post) Object.assign(is, { askAt: now() + ASK_AGAIN_MS, job: w.job, jobTold: w.jobTold, silent: w.silent });
        }
      });
    } catch {} // the quest was removed meanwhile
  }

  const tellNotSwitched = (id, { name, reason, w }) => appendPost(appHome, id, { ts: now(), from: 'coordinator', to: [], text: `@${name} was not switched to ${shown(w.to)}, which the person chose in #${w.post}: ${reason.replace(/\.$/, '')}. Whoever starts for @${w.line} from now on gets it.`, channel: 'system', kind: 'system' });

  const jobText = (name, { to, post }, jobs) => `@${name} waits with the switch to ${shown(to)}, which the person chose in #${post}: a job it started still runs (${jobs.slice(0, 3).map((j) => `"${j}"`).join(', ')}${jobs.length > 3 ? ` and ${jobs.length - 3} more` : ''}), and a switch to another maker would end it. It is switched when the job has ended. To have it sooner, ask @${name} to stop the job.`;

  /** Whether the id a chat gives is the model that was asked for: "opus" is "claude-opus-5-6" there. null when one of them does not say. */
  const isModel = (asked, runs) => (!runs || asked === 'default' ? null : asked.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every((word) => runs.toLowerCase().split(/[^a-z0-9]+/).includes(word)));

  /** One claimed switch: { name, switched } or { name, reason }, null when the chat turned out to be at work, or a job it started still runs, so that it waits on. */
  async function carryOne(id, { w, m, terminal, paused, hc }) {
    const { name, to, post } = w;
    const refused = (reason) => {
      withSwarmLock(appHome, id, () => { tellNotSwitched(id, { name, reason, w }); dropWaiting(id, w); });
      return { name, reason };
    };
    const chatId = await resolveWorkerChatId(m, hc);
    if (!chatId) return refused('its chat is not known');
    /** Whether the terminal is still this chat's, asked right before something is written to it: its number may be another chat's now. */
    const stillIts = async () => {
      const live = liveMapFrom(await listHcTerminals());
      const there = chatIdentity({ terminal, live });
      return !namesAnother({ ...m, chatId }, { ...there, chatId: there.chatId ?? live[terminal]?.labels?.['herdr-chat.chat'] });
    };
    const [model, effort] = [to.model === 'default' ? null : to.model, ['default', 'none'].includes(to.effort) ? null : to.effort];
    // Asked of the chat and not read in the list: a process that died after its switch wrote nothing down.
    const [before, seen] = await Promise.all([runsNow(chatId), inspectWorker({ ...m, chatId }, hc)]);
    const same = (before.provider ?? m.provider) === to.provider;
    // A look takes seconds. One that took over a minute was slept through, and the silence before it is not this chat's.
    if (before.provider) delete w.silent; else if (!w.silent || now() - w.claim.at > UNASKED_MS) w.silent = now();
    // Another maker is another program, and what the old one started ends with it. A chat that gives no answer may have a job too: it gets a while to say so.
    if (!same && (before.jobs.length || now() - w.silent < HOLD_MS)) {
      if (before.jobs.length && !w.jobTold) appendPost(appHome, id, { ts: now(), from: 'coordinator', to: [], text: jobText(name, w, before.jobs), channel: 'system', kind: 'system' });
      if (before.jobs.length) Object.assign(w, { jobTold: true, job: now() });
      return null;
    }
    delete w.job;
    const itHas = (runs) => runs.provider === to.provider && (isModel(to.model, runs.model) ?? !same);
    // It goes on by itself only when it had stopped at its limit: one that rests has said what it had to say.
    const goesOn = !paused && ((itHas(before) ? null : w.goOn) ?? Boolean(seen?.rateLimit));
    const host = (...args) => exec(resolveHostBin(), ['op', '--chat', chatId, '--state-dir', chatStateDir(), ...args], { timeout: 65000, allowFail: true });
    const mode = m.bypass ? bypassModeFor(to.provider) : null;
    const r = await host('switch_provider', JSON.stringify({ provider: to.provider, continueNow: goesOn && !same, ...(model ? { model } : {}), ...(effort && !same ? { thinking: effort } : {}), ...(mode ? { mode } : {}) }));
    if (r.code !== 0) {
      const why = (r.stderr || r.stdout || `exit ${r.code}`).trim().slice(0, 300);
      const is = await runsNow(chatId); // an answer that never came is no refusal: it may have switched
      if (!itHas(is)) return !is.provider || /while .* is (working|open)|in progress/i.test(why) ? null : refused(`its chat refused: ${why}`);
    }
    // In the same program the switch would undo nothing when only the effort is refused, so that is asked by itself.
    if (same && effort) await host('set_thinking', JSON.stringify({ level: effort }));
    if (to.provider !== m.provider && await stillIts()) await exec('hc', ['label', terminal, `herdr-chat.provider=${to.provider}`], { timeout: 5000, allowFail: true });
    const runs = await runsNow(chatId);
    const odd = [
      ...(effort && runs.effort !== effort ? [`It runs ${runs.effort ?? 'an effort its chat does not say'}, not ${effort}`] : []),
      ...(isModel(to.model, runs.model) === false ? [`Its chat says that it runs ${runs.model}, not ${to.model}`] : []),
    ].join('. ');
    const checkpointPrepared = Boolean(parseJsonSafe(r.stdout)?.checkpointPrepared);
    const switched = withSwarmLock(appHome, id, () => {
      const is = readMembers(appHome, id)?.members?.[name];
      if (!is || is.status === 'killed' || !sameAgent(m, is)) { dropWaiting(id, w); return null; }
      const at = now();
      const from = { provider: is.provider, model: is.model ?? 'default', effort: is.effort ?? 'default' };
      patchRecord(id, name, { provider: to.provider, model, effort: effort ? runs.effort ?? effort : undefined, choice: post, chatId, rateLimit: null, switchHistory: [...(is.switchHistory ?? []), { from: from.provider, to: to.provider, model, effort: to.effort, reason: w.why || null, person_post: post, at, checkpointPrepared }] });
      const text = `Switched @${name} from ${shown(from)} to ${shown(to)} (same worktree & context preserved): ${w.anyone ? `the coordinator picked it, as the person left it open in #${post}` : `the person chose it in #${post}`}${w.why ? `, "${w.why}"` : ''}${[odd, noteNow(id, w.line, to)].filter(Boolean).map((x) => `. ${x}`).join('')}`;
      const entry = appendPost(appHome, id, { ts: at, from: 'coordinator', to: [], text, channel: 'system', kind: 'switched', decision: { kind: 'switched', person_post: post } });
      seatBack(id, [name]);
      dropWaiting(id, w);
      return { name, terminal, chatId, from: from.provider, to: to.provider, model, effort: runs.effort, ...(odd ? { note: odd } : {}), continueNow: goesOn, checkpointPrepared, seq: entry.seq };
    });
    if (!switched) return { name, reason: 'it was stopped meanwhile' };
    watchedSwarms.get(id)?.rateLimitAlerted?.delete(name);
    if (same && goesOn && await stillIts()) await exec('hc', ['send', terminal, 'Continue.'], { timeout: 10000, allowFail: true });
    return { name, switched };
  }

  /** One the Council was held without works again: it has its seat back, and the next swarm_council wakes it. */
  const seatBack = (id, switched) => updatePlan(appHome, id, (fresh) => {
    fresh.updatedAt = now();
    const round = fresh.council?.round;
    const { members } = readMembers(appHome, id);
    for (const name of switched) {
      if (!round?.without || !(name in round.without)) continue;
      delete round.without[name];
      if (members[name].briefSeq <= round.seq) delete round.out?.[name];
      round.back = [...new Set([...(round.back ?? []), name])];
    }
  });

  async function runSwarmSwitch(args) {
    if (args.person_post != null) return switchAsAsked(args);
    if (args.effort != null) throw new Error('effort goes with person_post: without the person\'s word an agent keeps the effort it has.');
    const swarmId = assertValidSwarmId(args.swarm_id);
    const targetArg = stripAt(args.name);
    if (!targetArg) throw new Error('swarm_switch requires `name` (worker name, group prefix, or "all")');
    const requestedProvider = args.provider !== undefined && args.provider !== null ? String(args.provider).trim() : '';
    if (requestedProvider && requestedProvider !== 'auto' && !VALID_PROVIDERS.has(requestedProvider)) {
      throw new Error(`Unsupported provider "${requestedProvider}": expected auto, claude, agy, or codex`);
    }
    const onlyProvider = args.only_provider ? String(args.only_provider).trim() : null;
    if (onlyProvider && !VALID_PROVIDERS.has(onlyProvider)) {
      throw new Error(`Unsupported only_provider "${onlyProvider}": expected claude, agy, or codex`);
    }
    oneModel(args.model);

    const plan = readPlan(appHome, swarmId);
    const membersData = readMembers(appHome, swarmId);
    if (!plan || !membersData) {
      throw new Error(`Unknown swarm_id "${swarmId}": call swarm_plan first`);
    }

    const lead = plan.agents ? requireLead(swarmId, 'swarm_switch', 'ask @coordinator on the board instead.') : 'coordinator';

    const membersBefore = structuredClone(membersData);
    const unfiltered = resolveSwitchTargets(membersData.members, targetArg, null);
    if (targetArg !== 'all' && unfiltered.length === 0) {
      throw new Error(`Unknown or inactive worker "@${targetArg}" in swarm "${swarmId}"`);
    }
    const targets = onlyProvider ? resolveSwitchTargets(membersData.members, targetArg, onlyProvider) : unfiltered;

    const others = lead === 'coordinator' ? [] : targets.filter((n) => membersData.members[n].startedBy !== lead);
    if (others.length) throw new Error(`@${others.join(', @')} ${others.length > 1 ? 'are' : 'is'} not in your side quest: ask @coordinator on the board instead.`);

    const switched = [];
    const skipped = [];
    if (!targets.length) {
      return { swarmId, switched, skipped };
    }

    const terminals = await listHcTerminals();
    const liveMap = liveMapFrom(terminals);
    const hostBin = resolveHostBin();
    const stateDir = chatStateDir();
    let availableProviders = null;
    const ensureAvailable = async () => {
      if (availableProviders) return availableProviders;
      availableProviders = await openProviders(plan);
      return availableProviders;
    };

    const continueNow = args.continue_now !== false;
    const shouldAbort = Boolean(args.abort);
    const reason = args.reason ? String(args.reason).trim() : null;
    // Before anyone is switched: with "all" either everyone may go or nobody does.
    if (plan.agents && !reason) {
      for (const wName of targets) {
        const m = membersData.members[wName];
        const provider = requestedProvider === 'auto' || !(requestedProvider || args.model) ? null : requestedProvider || m.provider;
        if (provider === m.provider && !args.model) continue; // skipped below: it is there already
        const left = leavesPlan(withSwitches(plan), { name: wName, ...m }, provider && { provider, model: args.model });
        if (left) throw new Error(`Nobody was switched: for @${wName}, ${left}. To use another model, say why in reason: it is recorded as your decision.`);
      }
    }

    const mine = [];
    try {
    for (const wName of targets) {
      const key = `${swarmId}/${wName}`;
      if (switching.has(key)) {
        skipped.push({ name: wName, reason: 'switch already in progress' });
        continue;
      }
      switching.add(key);
      mine.push(key);
      // Another switch may have finished since our read: skip when the member changed under us.
      const stale = readMembers(appHome, swarmId)?.members?.[wName];
      const seen = membersData.members[wName];
      if (stale && seen && (stale.provider !== seen.provider || stale.terminal !== seen.terminal)) {
        skipped.push({ name: wName, reason: 'already switched' });
        continue;
      }
      const m = membersData.members[wName];
      const chosen = switchesOf(readRun(appHome, swarmId)).waiting.find((w) => w.name === wName);
      if (claimHolds(chosen?.claim)) {
        skipped.push({ name: wName, reason: 'switch already in progress' });
        continue;
      }
      if (chosen && !quotaStop(plan)(chosen.to.provider, chosen.to.model)) {
        skipped.push({ name: wName, reason: `the person chose ${shown(chosen.to)} for it in #${chosen.post}, and it gets that when ${chosen.job ? 'the job it started has ended' : 'its turn ends'}` });
        continue;
      }
      const prevProvider = m.provider;
      const prevModel = m.model;
      let targetProvider;
      if (requestedProvider && requestedProvider !== 'auto') {
        targetProvider = requestedProvider;
      } else if (!requestedProvider && args.model) {
        targetProvider = prevProvider;
      } else {
        targetProvider = pickFallbackProvider({
          currentProvider: prevProvider,
          availableProviders: await ensureAvailable(),
          failover: m.fallbackProviders ?? plan.failover ?? null,
        });
        if (!targetProvider) {
          skipped.push({ name: wName, reason: 'no fallback provider available' });
          continue;
        }
      }

      if (targetProvider === prevProvider && !args.model) {
        skipped.push({ name: wName, reason: `already on ${targetProvider}` });
        continue;
      }

      let model = args.model ? String(args.model) : null;
      const clashOf = (to) => rivalClash(withSwitches(plan), membersData.members, { ...m, name: wName, ...to }, { approved: !beforeApproval(plan), apart: !args.model });
      const clash = clashOf({ provider: targetProvider, model });
      if (clash) {
        // Nobody named a model, so one that breaks no rule is as good; else whoever asked hears which there are.
        const stop = modelStop(plan.failedStarts);
        const works = modelsOf(await runSwarmModels()).filter((to) => !stop(to.provider, to.model) && !(to.provider === prevProvider && to.model === (prevModel ?? 'default')) && !clashOf(to));
        const allowed = works.filter((to) => (requestedProvider && requestedProvider !== 'auto' ? to.provider === targetProvider : to.provider !== prevProvider));
        const fit = model ? null : allowed.find((to) => to.provider === targetProvider) ?? allowed[0];
        if (!fit) {
          skipped.push({ name: wName, reason: `${clash}. ${works.length ? `These work: ${works.map((to) => `${to.provider} ${to.model}`).join(', ')}` : 'No other model that can run now fits'}`, works });
          continue;
        }
        targetProvider = fit.provider;
        model = fit.model === 'default' ? null : fit.model;
      }
      const stop = requestedProvider !== 'auto' && quotaStop(plan)(targetProvider, model);
      if (stop) {
        skipped.push({ name: wName, reason: stop.text });
        continue;
      }

      const chatId = await resolveWorkerChatId(m, liveMap[m.terminal]);
      if (!chatId) {
        skipped.push({ name: wName, reason: 'missing herdr-chat.chat id' });
        continue;
      }

      if (shouldAbort) {
        await exec(hostBin, ['op', '--chat', chatId, '--state-dir', stateDir, 'abort'], { timeout: 10000, allowFail: true });
        await exec(hostBin, ['inspect', '--chat', chatId, '--state-dir', stateDir, '--wait', 'phase=idle', '--timeout', '15'], { timeout: 20000, allowFail: true });
      }

      // During a pause the model changes, and an agent at rest stays at rest.
      const goesOn = continueNow && !withSwarmLock(appHome, swarmId, () => sq.holdsWake(readRun(appHome, swarmId).pause, agentsNow(swarmId, terminals, { anyway: true }), { to: wName }));
      const switchPayload = {
        provider: targetProvider,
        continueNow: goesOn,
        ...(model ? { model } : {}),
        ...(m.effort ? { thinking: m.effort } : {}),
      };
      if (m.bypass) {
        const mode = bypassModeFor(targetProvider);
        if (mode) switchPayload.mode = mode;
      }

      const swRes = await exec(
        hostBin,
        ['op', '--chat', chatId, '--state-dir', stateDir, 'switch_provider', JSON.stringify(switchPayload)],
        { timeout: 65000, allowFail: true },
      );
      if (swRes.code !== 0) {
        skipped.push({ name: wName, chatId, reason: (swRes.stderr || swRes.stdout || `exit ${swRes.code}`).trim() });
        continue;
      }
      const parsed = parseJsonSafe(swRes.stdout);

      if (m.terminal) {
        await exec('hc', ['label', m.terminal, `herdr-chat.provider=${targetProvider}`], { timeout: 5000, allowFail: true });
      }

      const chat = m.effort || !model ? await runsNow(chatId) : null;
      const runs = m.effort ? chat.effort : null;
      const switchedAt = now();
      m.provider = targetProvider;
      m.model = model ?? chat.model; // nobody named one: the chat may know which it is
      m.chatId = chatId;
      m.rateLimit = null;
      m.switchHistory = [
        ...(m.switchHistory ?? []),
        {
          from: prevProvider,
          to: targetProvider,
          model,
          reason,
          at: switchedAt,
          checkpointPrepared: Boolean(parsed?.checkpointPrepared),
        },
      ];

      watchedSwarms.get(swarmId)?.rateLimitAlerted?.delete(wName);

      const withModel = (provider, model) => (plan.agents && model ? `${provider} ${model}` : provider);
      const what = `Switched @${wName} from ${withModel(prevProvider, prevModel)} to ${withModel(targetProvider, m.model)} (same worktree & context preserved)`;
      const effortLost = runs !== (m.effort ?? null) ? `. It runs ${runs ?? 'an unknown effort'}, not ${m.effort} as before` : '';
      const warning = plan.agents ? sameModelNote(plan, lineIn(plan.agents, wName), { provider: targetProvider, model: m.model ?? 'default' }) : null;
      const postText = `${what}${reason ? `: ${reason}` : ''}${effortLost}${warning ? `. ${warning}` : ''}`;
      const post = appendPost(appHome, swarmId, {
        ts: switchedAt,
        from: 'coordinator',
        to: [],
        text: postText,
        channel: 'system',
        kind: 'switched',
      });
      const left = plan.agents && (leavesPlan(withSwitches(plan), { name: wName, ...m, provider: prevProvider, model: prevModel }, { provider: targetProvider, model: m.model }) ?? (effortLost && `the plan has ${m.effort}`));
      if (left) postDecision(swarmId, { kind: 'made', what: `${what}${effortLost}`, why: reason ?? 'the provider did not take the effort', evidence: `#${post.seq}; ${left}`, undo: 'swarm_switch back', switched: post.seq });

      switched.push({
        name: wName,
        terminal: m.terminal,
        chatId,
        from: prevProvider,
        to: targetProvider,
        model: m.model,
        ...(m.effort ? { effort: runs } : {}),
        ...(warning ? { warning } : {}),
        continueNow: goesOn,
        checkpointPrepared: Boolean(parsed?.checkpointPrepared),
        seq: post.seq,
      });
    }
    } finally {
      for (const k of mine) switching.delete(k);
    }

    if (switched.length) {
      commitMembersDiff(swarmId, membersBefore, membersData);
      seatBack(swarmId, switched.map(({ name }) => name));
    }

    return { swarmId, switched, skipped };
  }

  /** Where the notes of the quest's project are: { dir }, or { why } there are none. */
  async function projectNotes(plan) {
    // Tests must point NOVA_PROJECTS_DIR at a temp folder; never write the real notes from a test run.
    const base = env.NOVA_PROJECTS_DIR || (process.env.NODE_TEST_CONTEXT ? null : path.join(env.HOME || os.homedir(), '.nova', 'home', 'projects'));
    const table = base && readText(path.join(base, 'README.md'));
    if (!table) return { why: 'there are no project notes on this Mac' };
    const cwd = path.resolve(plan.cwd || process.cwd());
    const repo = path.basename((await repoOf(cwd))?.main ?? cwd);
    const project = projectIn(table, repo);
    return project ? { dir: path.join(base, project), project } : { why: `there is no project in the project notes for ${repo}` };
  }

  /** What the person said yes to after the approval. Lists that cannot be read are kept as they are, and never stop the closing. */
  const additionsIn = (id) => { try { return readLists(appHome, id)?.additions ?? []; } catch { return []; } };

  /** Copies what the quest learned out of its folder, before that goes: { dir, note }, or null when there is nothing to copy. Throws when no place takes it. */
  async function keepRecord(id) {
    const { dir, project, why } = await projectNotes(readPlan(appHome, id));
    return withSwarmLock(appHome, id, () => {
      const plan = readPlan(appHome, id);
      const file = plan.planFile ? readPlanFile(plan.planFile) : null;
      const approvedText = readText(swarmPaths(appHome, id).approvedPlan);
      const changed = Boolean(file) && (approvedText === null ? Boolean(plan.council?.planSha) && plan.council.planSha !== file.sha : approvedText !== file.text);
      const files = recordOf({ plan, posts: readPosts(appHome, id), planText: file?.text ?? null, approvedText, changed, additions: additionsIn(id), lists: readText(swarmPaths(appHome, id).sideQuests) });
      if (!files) return null;
      const spare = { base: path.join(appHome, 'data', 'quest-records'), name: "Herdr's own folder", note: why };
      try { return saveRecord([...(dir ? [{ base: path.join(dir, 'quests'), name: `the notes of the project ${project}` }] : []), spare], id, files); } catch (e) { throw Object.assign(new Error(`${Object.keys(files).join(', ')} could not be saved: ${e.message}`), { noRecord: true, todo: e.todo }); }
    });
  }

  async function runSwarmKill(args) {
    const swarmId = assertValidSwarmId(args.swarm_id);
    const targetArg = stripAt(args.name);
    const force = Boolean(args.force);
    const plan = readPlan(appHome, swarmId);
    const membersData = readMembers(appHome, swarmId);
    if (!plan || !membersData) {
      throw new Error(`Unknown swarm_id "${swarmId}": call swarm_plan first`);
    }

    const membersBefore = structuredClone(membersData);
    const lead = plan.sideQuests ? requireLead(swarmId, 'swarm_kill', 'ask @coordinator on the board instead.') : null;
    if (!lead && !isCoordinatorProcess(swarmId)) refuseAgent(env.HC_TERMINAL_ID, 'Only the coordinator of this quest or the person stops agents', 'ask @coordinator on the board instead');
    const targets =
      targetArg === 'all'
        ? Object.keys(membersData.members ?? {}).filter((n) => membersData.members[n]?.status !== 'killed')
        : [targetArg];

    if (targetArg !== 'all' && !membersData.members?.[targetArg]) {
      throw new Error(`Unknown member "@${targetArg}" in swarm "${swarmId}"`);
    }

    // A side quest's coordinator tidies up after itself; the quest and everybody else's agents are not its own.
    const others = lead && lead !== 'coordinator' ? (targetArg === 'all' ? Object.keys(membersData.members) : targets).filter((n) => membersData.members[n].startedBy !== lead) : [];
    if (others.length) throw new Error(`@${others.join(', @')} ${others.length > 1 ? 'are' : 'is'} not in your side quest: ask @coordinator on the board instead.`);

    // Closing deletes the folder, and an agent that is being started would run on without a quest. `force` closes all the same.
    const comes = () => (targetArg === 'all' && !force ? startingNow(swarmId) : []);
    const waitFor = (names) => `@${names.join(', @')} ${names.length > 1 ? 'are' : 'is'} being started.`;
    if (comes().length) throw new Error(`Not closed: ${waitFor(comes())} Nobody was stopped. Try again in a moment.`);

    // Safety guard before terminating any worker with an isolated worktree
    if (!force) {
      for (const name of targets) {
        const m = membersData.members[name];
        if (!m || m.status === 'killed') continue;
        if (m.workspace === 'worktree' && m.worktreePath && fs.existsSync(m.worktreePath)) {
          const dirty = await exec('git', ['-C', m.worktreePath, ...UNSAVED], { timeout: 10000 });
          // The swarm's own artifact folders are not source: save them aside, then they no longer block the kill.
          const real = dirty.stdout.split('\n').filter((l) => l.trim() && !/^\?\? (logs|shots)\/$/.test(l.trim()));
          if (real.length) {
            throw Object.assign(new Error(`@${name} was not stopped: it has uncommitted changes in its worktree.`), { todo: `Commit and merge them first, or pass force: true to throw them away. The worktree is ${m.worktreePath}` });
          }
          if (m.baseSha) {
            const countRes = await exec('git', ['-C', m.worktreePath, 'rev-list', '--count', `${m.baseSha}..HEAD`], { timeout: 10000, allowFail: true });
            const ahead = Number(countRes.stdout.trim()) || 0;
            if (ahead > 0) {
              const wtHead = (await exec('git', ['-C', m.worktreePath, 'rev-parse', 'HEAD'], { timeout: 10000 })).stdout.trim();
              const merged = await exec('git', ['-C', m.repoRoot, 'merge-base', '--is-ancestor', wtHead, 'HEAD'], { timeout: 10000, allowFail: true });
              if (merged.code !== 0) {
                throw Object.assign(new Error(`@${name} was not stopped: it has ${ahead} unmerged commit${ahead === 1 ? '' : 's'} on ${m.branch || 'its worktree'} (${wtHead.slice(0, 7)}).`), { todo: 'Merge first, or pass force: true to throw them away.' });
              }
            }
          }
        }
      }
    }

    // Closing deletes the quest's folder, and with it every worktree in there, also one that no agent has any more.
    const left = targetArg === 'all' ? (await leftWorktrees(swarmId, plan, membersData.members)).filter((w) => w.inside) : [];
    const losing = force ? [] : left.filter((w) => w.lost);
    if (losing.length) {
      throw Object.assign(new Error(`Not closed: ${losing.map((w) => `an earlier worktree of @${w.name} is still there, and ${w.lost}`).join('; ')}. Nobody was stopped.`), {
        todo: `Look what is in there: ${losing.map((w) => w.at).join(', ')}. Bring over what is good, commit and merge it, then remove the folder with git worktree remove --force. Or pass force: true to throw all of it away.`,
      });
    }

    // Closing deletes the quest's folder, so what it learned is copied first.
    let record = null;
    let notSaved = null;
    if (targetArg === 'all') {
      try { record = await keepRecord(swarmId); } catch (e) {
        // `force` is about uncommitted and unmerged work, never about this.
        if (args.withoutRecord !== true) {
          const [cost, todo] = e.noRecord ? [' Closing it without saving loses its plan, report, decisions and test results for good.', { noRecord: true, todo: `Tell the person. Only when they say that these may be lost: close it with withoutRecord: true. The system said: ${e.todo}` }] : ['', {}];
          throw Object.assign(new Error(`Not closed: ${e.message}. Nobody was stopped and nothing is lost. When one of these places can be written to, close the quest again.${cost}`), todo);
        }
        notSaved = e.message;
      }
    }

    const killed = [];
    const failed = [];
    for (const name of targets) {
      const m = membersData.members[name];
      if (!m || m.status === 'killed') continue;
      if (m.terminal) {
        await exec('hc', ['kill', m.terminal], { timeout: 10000, allowFail: true });
      }
      if (m.workspace === 'worktree' && m.worktreePath && m.repoRoot && fs.existsSync(m.worktreePath)) {
        // Keep the swarm's own artifacts (logs/, shots/) under <swarm>/artifacts/<member>/ before the worktree goes.
        const copyErrors = [];
        for (const dir of ['logs', 'shots']) {
          const src = path.join(m.worktreePath, dir);
          const tracked = await exec('git', ['-C', m.worktreePath, 'ls-files', '--', dir], { timeout: 10000, allowFail: true });
          if (!fs.existsSync(src) || tracked.stdout.trim()) continue;
          try {
            fs.cpSync(src, path.join(swarmDir(appHome, swarmId), 'artifacts', name, dir), { recursive: true });
            fs.rmSync(src, { recursive: true, force: true });
          } catch (e) {
            copyErrors.push(`${dir}: ${e.message}`);
          }
        }
        if (copyErrors.length) {
          // Keep the worktree and its registry row so nothing is lost, and say so.
          const error = `could not save artifacts (${copyErrors.join('; ')}); worktree kept at ${m.worktreePath}`;
          failed.push({ name, terminal: m.terminal, branch: m.branch ?? null, error });
          appendPost(appHome, swarmId, { ts: now(), from: 'coordinator', to: [], text: `@${name} stopped but kept its worktree: ${error}`, channel: 'system', kind: 'blocked' });
          m.status = 'killed';
          m.killedAt = now();
          continue;
        }
        if (m.lane) m.headSha = await headOf(m.worktreePath); // its branch goes, and what it changed still counts
        const wtArgs = ['-C', m.repoRoot, 'worktree', 'remove', ...(force ? ['--force'] : []), m.worktreePath];
        await exec('git', wtArgs, { timeout: 15000, allowFail: true });
        let merged = false;
        if (m.branch) {
          const del = await exec('git', ['-C', m.repoRoot, 'branch', force ? '-D' : '-d', m.branch], { timeout: 10000, allowFail: true });
          merged = !force && del.code === 0;
        }
        updateWorktreeRow(m.worktreePath, merged ? 'merged' : null);
      }
      m.status = 'killed';
      m.killedAt = now();
      appendPost(appHome, swarmId, {
        ts: now(),
        from: 'coordinator',
        to: [],
        text: `Stopped @${name}${force ? ' (forced)' : ''}`,
        channel: 'system',
        kind: 'killed',
      });
      killed.push({ name, terminal: m.terminal, branch: m.branch ?? null });
    }

    for (const w of left.filter((x) => x.main)) {
      for (const dir of ['logs', 'shots']) {
        const tracked = await gitIn(w.at)(['ls-files', '--', dir]);
        if (tracked.code === 0 && !tracked.stdout.trim()) fs.rmSync(path.join(w.at, dir), { recursive: true, force: true });
      }
      const gone = await gitIn(w.main)(['worktree', 'remove', ...(force ? ['--force'] : []), w.at]);
      if (gone.code === 0 && w.ownBranch) await gitIn(w.main)(['branch', force ? '-D' : '-d', w.branch]);
      updateWorktreeRow(w.at, force ? null : 'merged');
    }

    const waited = silentIn(swarmId).length > 0;
    commitMembersDiff(swarmId, membersBefore, membersData);
    updatePlan(appHome, swarmId, (fresh) => { fresh.updatedAt = now(); });
    // Whoever stops the last one the coordinator waits for tells it, or it would wait for ever.
    if (waited && targetArg !== 'all' && !silentIn(swarmId).length && !(env.HC_TERMINAL_ID && isCoordinatorProcess(swarmId))) {
      await deliver(swarmId, readMembers(appHome, swarmId), appendPost(appHome, swarmId, { ts: now(), from: 'council', to: ['coordinator'], text: `@coordinator @${targetArg} was stopped, and you wait for nobody else. ${nextAfter(swarmId)}`, channel: 'system', kind: 'system' }));
    }
    if (plan.sideQuests && targetArg !== 'all') {
      const left = readMembers(appHome, swarmId)?.members ?? {};
      for (const { name } of [...killed, ...failed]) if (!whoIs(left[name])) leaveLane(swarmId, name); // else somebody new has the name, and works there
      await sideTick(swarmId, { told: [leadHere(swarmId) ?? 'coordinator'] });
    }

    const activeIn = (data) => Object.values(data?.members ?? {}).filter((m) => m && m.status !== 'killed');
    const remaining = activeIn(readMembers(appHome, swarmId));
    if (!remaining.length) watchedSwarms.delete(swarmId);
    stopWatchdogIfEmpty();

    // A quest that ended cleanly (every worker stopped, nothing kept back) is removed; a failed or partial kill keeps it.
    // Any member's worktree still on disk (kept after a failed artifact copy, even on an earlier press) also keeps it.
    const kept = [...Object.values(membersData.members ?? {}).map((m) => m?.worktreePath), ...(force ? [] : left.map((w) => w.at))].filter((at) => at && fs.existsSync(at));
    const dir = swarmDir(appHome, swarmId);
    const trash = path.join(path.dirname(dir), `.removed-${swarmId}-${process.pid}`);
    // Out of the way in one move while nobody can write to it; a member added meanwhile keeps the quest.
    let late = [];
    const completed = targetArg === 'all' && !failed.length && !kept.length && Object.keys(membersData.members ?? {}).length > 0
      && withSwarmLock(appHome, swarmId, () => {
        if (!fs.existsSync(dir) || activeIn(readMembers(appHome, swarmId)).length || (late = comes()).length) return false;
        fs.renameSync(dir, trash);
        return true;
      });
    if (completed) {
      watchedSwarms.delete(swarmId);
      fs.rmSync(trash, { recursive: true, force: true });
    }

    questLog.log('kill', { swarmId, target: targetArg, killed, failed, kept, remainingActive: remaining.length, removed: completed });
    if (late.length) throw new Error(`Not closed yet: ${waitFor(late)} Everybody else was stopped. Try again in a moment.`);
    return { swarmId, killed, ...(failed.length ? { failed } : {}), remainingActive: remaining.length, ...(completed ? { removed: true } : {}), ...(record ? { record } : {}), ...(notSaved ? { notSaved } : {}), ...(targetArg === 'all' && kept.length ? { removed: false, kept } : {}) };
  }

  // ---- How the quest runs now: Pause, the quota limit, and a place for every agent that starts ----

  const setupMs = () => (Number(env.SWARM_SETUP_TIMEOUT_MS) > 0 ? Number(env.SWARM_SETUP_TIMEOUT_MS) : 300_000);
  // Longer than the slowest start: nobody is judged as gone, and no place given back, before that.
  const startMs = () => 600_000 + setupMs();
  const isFresh = (at) => now() - at <= startMs();
  const processRuns = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const isGone = (id) => !fs.existsSync(swarmPaths(appHome, id).plan);
  /** Who is really being started now: the process that does it still runs. A file that cannot be read keeps no quest open. */
  function startingNow(id) {
    let starting = {};
    try { starting = readRun(appHome, id).starting; } catch {}
    return Object.entries(starting).filter(([, s]) => s.pid && isFresh(s.at) && processRuns(s.pid)).map(([name]) => name);
  }

  /** The percentage of memory that is free, null when it is not known. */
  async function freeMemory() {
    if (platform !== 'darwin') return null;
    const mp = await exec('memory_pressure', [], { timeout: 5000, allowFail: true });
    return mp.code === 0 ? parseMemoryPressure(mp.stdout) : null;
  }

  /** Whether a member is at work: its terminal says so, or it has not said yet that it is finished or waits. */
  function isAtWork(m, live, posts) {
    if (m.pendingPrompt) return false; // it never got its brief
    if (live && !isLiveTerm(live[m.terminal])) return false;
    if (['working', 'blocked', 'starting'].includes(live?.[m.terminal]?.status)) return true;
    return !posts.some((p) => p.from === m.name && p.seq > (m.briefSeq ?? 0) && AT_REST.has(p.kind));
  }

  /**
   * Everybody of the quest, for Pause, the limit and the Hall (everybody in side-quests.mjs). An empty `terminals` means hc
   * could not be asked. `anyway`: also when the lists cannot be read, so the person can always pause, resume and be heard.
   */
  function agentsNow(id, terminals, { anyway = false } = {}) {
    let lists = null;
    let unknown = false;
    try { lists = readLists(appHome, id); } catch (e) { if (!anyway) throw e; unknown = true; }
    const posts = readPosts(appHome, id);
    const live = terminals.length ? liveMapFrom(terminals) : null;
    return sq.everybody(lists, Object.entries(readMembers(appHome, id)?.members ?? {}).filter(([, m]) => m).map(([name, m]) => {
      const here = m.status !== 'killed';
      return { name, step: m.step, lane: m.lane, ...(unknown ? { unknown, coordinator: m.role === 'coordinator' } : {}), busy: here && isAtWork({ ...m, name }, live, posts), typing: here && live?.[m.terminal]?.status === 'working', waits: here && Boolean(m.pendingPrompt) };
    }));
  }

  /** What the providers this quest uses show of their quota, only the windows that count for its models. */
  function providersInUse(plan, members, extra = []) {
    const used = [...Object.values(plan.agents ?? {}), ...Object.values(members ?? {}).filter((m) => m && m.status !== 'killed'), ...extra].filter((a) => a.provider);
    const usage = readUsage(appHome);
    return Object.fromEntries([...new Set(used.map((a) => a.provider))].map((p) => [p, shownFor(usage, p, used.filter((a) => a.provider === p).map((a) => a.model), now())]));
  }

  /** What `schedule`, `claim` and the rest of side-quests.mjs ask for. Call it under the lock when something is decided with it. */
  function nowOf(id, { terminals, free, except = null, extra }) {
    const plan = withSwitches(readPlan(appHome, id));
    const run = readRun(appHome, id);
    const starting = Object.entries(run.starting).filter(([name, s]) => name !== except && isFresh(s.at));
    return {
      pause: run.pause,
      approved: !beforeApproval(plan),
      others: agentsNow(id, terminals).filter((a) => a.extra && (a.busy || a.waits) && a.name !== except && !run.starting[a.name]).length + starting.filter(([, s]) => s.counts).length,
      starting: starting.filter(([, s]) => !s.confirmed).length,
      memory: { free },
      noQuota: (task, lane) => {
        const owner = lane === 'builder' && plan.agents?.[plan.building?.find((s) => s.id === task)?.owners[0]];
        return (owner && quotaStop(plan)(owner.provider, owner.model)?.text) || null;
      },
      quota: sq.checkQuota(run.limit, { providers: providersInUse(plan, readMembers(appHome, id)?.members, extra), runs: run.runs, at: now(), pause: run.pause }),
    };
  }

  /**
   * The quest pauses itself at its quota limit; true when it is paused there now. `wanted`: somebody needs a new agent.
   * Without that, a used up number of agent runs stops nobody: the last one allowed may be the last one needed.
   */
  function pauseAtLimit(id, quota, { wanted = false } = {}) {
    const over = quota.over.filter((o) => wanted || o.key !== 'runs');
    if (!over.length) return false;
    let said = null;
    updateRun(appHome, id, (run) => {
      if (run.pause?.quota) return false;
      run.pause = sq.quotaPause(run.pause, { over, runs: run.runs, at: now() });
      said = run.pause.quota;
    });
    if (said) appendPost(appHome, id, { ts: now(), from: 'watchdog', to: [], text: `The quest paused itself at its quota limit: ${said.why}. ${said.until ? `The quota comes back ${clock(said.until)}. ` : ''}Whoever is at work finishes its step. Only the person resumes, in the Quest panel.${forOlder(id, 'pause')}`, channel: 'system', kind: 'paused' });
    return true;
  }

  /** The sentences of OLDER for a post that is written anyway: each once in a quest, so only those its board does not have yet. */
  const forOlder = (id, ...things) => {
    const posts = readPosts(appHome, id);
    return things.filter((thing) => !posts.some((p) => p.text?.includes(OLDER[thing]))).map((thing) => ` ${OLDER[thing]}`).join('');
  };

  const pauseWords = (pause, quest) => (sq.pausedBy(pause, quest) === 'quota' ? `the quest is paused at its quota limit (${pause.quota.why})` : `the person paused ${pause.you ? 'the quest' : 'this side quest'}`);

  /** The agent a name stands for now, and its last brief; null when nobody has the name. */
  const whoIs = (m) => (m && m.status !== 'killed' ? `${m.terminal} #${m.briefSeq}` : null);

  /**
   * Reserves a place for an agent before anything is started for it, or throws with why it has to wait. `place` keeps what
   * was reserved. `again`: the agent is there already and only gets its next brief.
   */
  function takePlace(place, { terminals, free, most, provider, model, again = false }) {
    const { id, name } = place;
    const refuse = (why) => { throw new Error(`@${name} was not started: ${why}`); };
    withSwarmLock(appHome, id, () => {
      const run = readRun(appHome, id);
      if (run.starting[name] && isFresh(run.starting[name].at)) refuse('it is being started already.');
      // The caller looked before it waited for hc and the memory: another call may have been quicker.
      const is = whoIs(readMembers(appHome, id)?.members?.[name]);
      if (is !== place.before && (is || again)) refuse(is ? 'another call started it or gave it a brief in the meantime.' : 'it was stopped in the meantime. Start it again.');
      const facts = nowOf(id, { terminals, free, extra: [{ provider, model }] });
      const lists = place.seat ? readLists(appHome, id) : null;
      if (sq.pausedBy(facts.pause, place.seat?.quest)) refuse(`${pauseWords(facts.pause, place.seat?.quest)}. Only the person resumes, in the Quest panel.`);
      if (pauseAtLimit(id, facts.quota, { wanted: true })) refuse(`${pauseWords(readRun(appHome, id).pause)}. Only the person resumes, in the Quest panel.`);
      const atWork = facts.others + (lists ? sq.placesTaken(lists) : 0);
      if (!place.seat?.leads && atWork >= Math.min(most, sq.MAX_AGENTS)) refuse(`${atWork} agents are at work, and ${Math.min(most, sq.MAX_AGENTS)} is the most at once. Wait until one has finished.`);
      if (free !== null && free < sq.MIN_FREE_MEMORY) refuse(`macOS memory_pressure free is ${free}%, and a new agent needs ${sq.MIN_FREE_MEMORY}%. Wait, or stop an agent that is finished.`);
      if (facts.quota.wait) refuse(`${facts.quota.wait}.`);
      if (facts.quota.left !== null && facts.quota.left <= facts.starting) refuse('the last agent runs the plan allows go to agents that are being started now.');
      if (place.seat?.lane) {
        const { task, lane } = place.seat;
        // Its own provider was looked at when it was chosen; the plan's line may be about another one.
        try { writeLists(appHome, id, sq.claim(lists, { task, lane, agent: name, at: now() }, { ...facts, noQuota: (t, l) => (t === task ? null : facts.noQuota(t, l)) })); } catch (e) { refuse(e.message); }
      }
      // The lists count those with a lane, and nobody counts a coordinator.
      updateRun(appHome, id, (r) => { r.starting[name] = { at: now(), pid: process.pid, counts: !place.seat?.lane && !place.seat?.leads }; });
      place.taken = {};
    });
  }

  /** The agent runs: null when it may get its brief, else why not. Then its place is free again. `first` runs when it may, before that is saved. */
  function confirmPlace(place, first = () => {}) {
    const { id, name } = place;
    return withSwarmLock(appHome, id, () => {
      const { pause, quota, approved } = nowOf(id, { terminals: [], free: null, except: name });
      const quest = place.seat?.quest;
      const why = sq.pausedBy(pause, quest) ? `${pauseWords(pause, quest)} while it was being started.` : pauseAtLimit(id, quota, { wanted: true }) ? `${pauseWords(readRun(appHome, id).pause)}.` : null;
      if (why) return why; // runSwarmAdd gives the place back
      if (place.seat?.lane) {
        const { state, go, why } = sq.confirm(readLists(appHome, id), { ...place.seat, agent: name }, { approved, pause, quota });
        if (!go) return why;
        first();
        writeLists(appHome, id, state);
      } else first();
      // It stays under "starting" until it is saved as a member, so it is counted all the time.
      updateRun(appHome, id, (r) => { r.starting[name] = { ...r.starting[name], confirmed: true }; r.runs++; });
      return null;
    });
  }

  /** The start is over. `failed`: nobody works there, so the lane is free again too. */
  function givePlaceBack(place, { failed = false } = {}) {
    if (!place.taken) return;
    place.taken = null;
    try {
      updateRun(appHome, place.id, (r) => { delete r.starting[place.name]; });
      if (failed && place.seat?.lane) leaveLane(place.id, place.name);
    } catch {} // the quest was removed meanwhile
  }

  /** This agent is gone or never began: its step goes on with the next one. */
  const leaveLane = (id, name) => withSwarmLock(appHome, id, () => {
    const lists = readLists(appHome, id);
    const after = lists && sq.leave(lists, { agent: name });
    if (after && after !== lists) writeLists(appHome, id, after);
  });

  /** Whether this wake-up waits for Resume. Decided under one lock with Pause and Resume, so none is lost between them. */
  function waitsForResume(id, entry, target, terminals) {
    if (entry.kind === 'paused' || entry.kind === 'resumed') return false;
    return withSwarmLock(appHome, id, () => {
      const { pause, held } = readRun(appHome, id);
      if (!pause || !sq.holdsWake(pause, agentsNow(id, terminals, { anyway: true }), { to: target, fromPerson: entry.as_person === true })) return false;
      if (!held.some((h) => h.seq === entry.seq && h.to === target)) updateRun(appHome, id, (r) => {
        r.held.push({ seq: entry.seq, to: target });
        r.waiting = r.waiting.filter((w) => !(w.seq === entry.seq && w.to === target)); // the pause has it, not the queue
      });
      return true;
    });
  }

  /**
   * The open chat's queue takes over what a pause held, in `run` as it is being saved. What may not wait for a turn to end,
   * as it is after the approval, is marked `atOnce`.
   */
  function queueResumed(id, run, plan, free) {
    const { members } = readMembers(appHome, id);
    for (const post of readPosts(appHome, id, { seqs: free.map((h) => h.seq) })) {
      const atOnce = !waitable(plan, members, post);
      for (const h of free.filter((h) => h.seq === post.seq)) {
        if (!run.waiting.some((w) => w.seq === h.seq && w.to === h.to)) run.waiting.push({ ...h, ...(atOnce ? { atOnce } : {}) });
      }
      if (plan.sideQuests && members[post.from]) run.told[`heard/${post.from}`] = { seq: post.seq }; // for tellOfQuiet
    }
  }

  /**
   * Sends the wake-ups whose pause is over. One that could not be sent goes back in line. In a rules 2 quest they all move
   * to the queue in one step, so that a process that dies on the way loses none, and the queue sends them.
   */
  async function sendHeld(id) {
    if (!readRun(appHome, id).held.length) return;
    const plan = readPlan(appHome, id);
    const terminals = await listHcTerminals();
    const same = (a) => (b) => a.seq === b.seq && a.to === b.to;
    const due = withSwarmLock(appHome, id, () => {
      const { pause, held } = readRun(appHome, id);
      const agents = agentsNow(id, terminals, { anyway: true });
      const free = held.filter(({ to }) => !sq.holdsWake(pause, agents, { to }));
      if (free.length) updateRun(appHome, id, (r) => {
        r.held = r.held.filter((h) => !free.some(same(h)));
        if (newChat(plan)) queueResumed(id, r, plan, free);
      });
      return free;
    });
    if (newChat(plan)) return handOver(id);
    for (const entry of due.length ? readPosts(appHome, id, { seqs: [...new Set(due.map((h) => h.seq))] }) : []) {
      const { skipped } = await deliver(id, readMembers(appHome, id), entry, { only: due.filter((h) => h.seq === entry.seq).map((h) => h.to) });
      const failed = skipped.filter((x) => x.terminal && !x.unresolved).map((x) => ({ seq: entry.seq, to: x.target }));
      if (failed.length) updateRun(appHome, id, (r) => { r.held.push(...failed.filter((h) => !r.held.some(same(h)))); });
    }
  }

  /** The side quest a person or an agent means: its id or its name. */
  function sideQuestOf(lists, ref) {
    if (!lists) throw new Error('This quest has no side quests.');
    const named = String(ref).trim().toLowerCase();
    const hit = lists.quests.find((q) => q.id === named || q.name.toLowerCase() === named);
    if (!hit) throw new Error(`There is no side quest "${ref}". There are ${lists.quests.map((q) => `${q.id} (${q.name})`).join(', ')}.`);
    return hit;
  }

  // CLI only (not a tool): the person pauses or resumes the whole quest or one side quest, from the Quest panel.
  // `seen` is the pause that was on their screen: one that came in the same moment stays.
  async function runPause(swarmId, { sideQuest = null, seen, terminal, resume = false } = {}) {
    const { id } = loadGatePlan(swarmId);
    refuseAgent(terminal, 'Only the person pauses and resumes', 'post what you need to @coordinator instead');
    if (seen !== undefined && seen !== 'you' && seen !== 'quota') throw new Error('--seen takes "you" or "quota": the pause that was on the screen.');
    const terminals = await listHcTerminals();
    const live = liveMapFrom(terminals);
    const result = withSwarmLock(appHome, id, () => {
      const { coordinator, members } = readMembers(appHome, id);
      const quest = sideQuest === null ? null : sideQuestOf(readLists(appHome, id), sideQuest);
      const before = readRun(appHome, id).pause;
      const on = ['you', 'quota'].filter((k) => before?.[k]);
      if (resume && !quest && !seen && on.length > 1) throw Object.assign(new Error('Both you and the quota limit paused this quest, so choose which of the two pauses ends.'), { todo: 'On the command line: --seen you, or --seen quota.' });
      const which = seen ?? on[0] ?? 'you';
      const was = Boolean(quest ? before?.sideQuests[quest.id] : resume ? before?.[which] : before?.you);
      const { pause } = was === resume ? updateRun(appHome, id, (r) => {
        r.pause = resume ? sq.resume(r.pause, { by: 'you', sideQuest: quest?.id ?? null, seen: which }) : sq.pause(r.pause, { by: 'you', sideQuest: quest?.id ?? null, at: now() });
        r.told = {};
      }) : { pause: before };
      const paused = sq.pausedBy(pause, quest?.id ?? null);
      const answer = { swarmId: id, sideQuest: quest?.id ?? null, paused, ...(paused === 'quota' && pause.quota.until ? { until: pause.quota.until } : {}), changed: was === resume };
      if (was !== resume) return { answer };
      const agents = agentsNow(id, terminals, { anyway: !quest }).filter((a) => !quest || a.quest === quest.id);
      const leads = [...(quest && !quest.direct ? [] : [['coordinator', coordinator]]), ...agents.filter((a) => a.coordinator).map((a) => [a.name, members[a.name]])].filter(([, m]) => m && m.status !== 'killed');
      const what = quest ? `the side quest "${quest.name}"` : 'the quest';
      const text = !resume ? `The person paused ${what}. Are you at work? Finish the step you are in, save it as a local commit, post your result with kind "done", then rest. Start nobody. Only the person resumes.${forOlder(id, 'pause')}`
        : paused ? `The person resumed ${what}, and ${pauseWords(pause, quest?.id ?? null)}: it still rests.`
          : `The person resumed ${what}. It goes on from the same place${readPlan(appHome, id).sideQuests ? ': ask for your next step (swarm_side_quest, do "next")' : ''}.`;
      const to = !resume ? [...agents.filter((a) => a.busy).map((a) => a.name), ...leads.filter(([, m]) => live[m.terminal]?.status === 'working').map(([name]) => name)] : paused ? [] : leads.map(([name]) => name);
      return { answer, entry: appendPost(appHome, id, { ts: now(), from: 'watchdog', to: [...new Set(to)], text, channel: 'system', kind: resume ? 'resumed' : 'paused' }) };
    });
    questLog.log(resume ? 'resume' : 'pause', result.answer);
    if (resume) await carrySwitches(id).catch((e) => questLog.log('status', { swarmId: id, why: 'switch', error: e.message })); // before anybody is woken
    const { delivered = [] } = result.entry ? await deliver(id, readMembers(appHome, id), result.entry) : {};
    if (resume) await sendHeld(id);
    if (resume) await sideTick(id, { told: delivered.map((d) => d.target) });
    return { ...result.answer, delivered };
  }

  // ---- Side quests: what the disk and git say about the ones in the plan ----

  /** The repository of a folder: `at` is the checkout it is in, `main` the main folder that all worktrees share. null outside git. */
  async function repoOf(dir) {
    const out = await gitIn(dir)(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
    if (out.code !== 0) return null;
    const [at, common] = out.stdout.trim().split('\n');
    return { main: path.basename(common) === '.git' ? path.dirname(common) : at, at };
  }

  /** A path without links, also when its end is not there yet: { dir, full }, where `dir` is the nearest folder that exists. */
  function onDisk(full) {
    for (let d = full; ; d = path.dirname(d)) {
      try {
        const real = fs.realpathSync.native(d);
        return { dir: fs.statSync(real).isDirectory() ? real : path.dirname(real), full: path.join(real, path.relative(d, full)) };
      } catch { if (path.dirname(d) === d) return { dir: d, full }; }
    }
  }

  /**
   * The side quests and the quota limit of the plan file as it is now: { sha, text, asked, quests, limit, roots, problems, after }.
   * `asked` says that the plan has side quests, `quests` is null when it has none or git could not be read, `roots` are the repositories they work in, `after` is for checkPlanFile.
   */
  async function sideFacts(plan) {
    const file = newRules(plan) && plan.planFile ? readPlanFile(plan.planFile) : null;
    if (!file) return null;
    const { text, sha } = file;
    const problems = [];
    const agents = parseAgents(text)?.agents ?? {};
    const steps = parseSteps(text);
    const limit = sq.readQuotaLimit(text);
    if (limit) problems.push(...limit.problems, ...sq.limitProblems(limit, providersInUse({ agents }, {})));
    const building = buildingSteps(steps, agents).map((s) => s.id);
    const facts = { sha, text, asked: false, quests: null, limit, roots: [], problems };
    const cwd = path.resolve(plan.cwd || process.cwd());
    const home = env.HOME || os.homedir();
    if (!sq.readSideQuests(text, { repos: [cwd] })) {
      const ask = plan.smallJob ? null : sq.suggestSideQuests({ building: building.length, answered: section(text, 'Side quests') !== null });
      return ask ? { ...facts, problems: [...problems, ask] } : facts;
    }
    facts.asked = true;
    const placeOf = (owned) => { const p = normPath(owned, { platform, home }); return onDisk(path.isAbsolute(p) ? p : path.join(cwd, p)); };
    const looked = new Set();
    for (const { dir } of [onDisk(cwd), ...steps.flatMap((s) => s.owns).map(placeOf)]) {
      if (looked.has(dir)) continue;
      looked.add(dir);
      const repo = await repoOf(dir);
      if (repo && !facts.roots.some((r) => r.main === repo.main)) facts.roots.push({ ...repo, start: (await gitIn(repo.at)(['rev-parse', 'HEAD'])).stdout.trim() });
      if (!facts.roots.length) return { ...facts, problems: [...problems, `side quests need git, to see what changed, and ${cwd} is in no git repository with a commit`] };
    }
    const real = (p) => {
      const { full } = onDisk(p);
      const root = facts.roots.find(({ at }) => full === at || full.startsWith(`${at}/`));
      return root ? path.join(root.main, path.relative(root.at, full)) : full;
    };
    const quests = sq.readSideQuests(text, { repos: facts.roots.map((r) => r.main), cwd, real, home, platform, building });
    problems.push(...quests.problems);
    for (const t of quests.tasks) for (const o of t.owns.filter((x) => !x.repo)) problems.push(`step ${t.id} (${t.name}) changes ${o.path}, which is in no git repository: nobody could see what changed there`);
    for (const q of quests.quests.filter((x) => x.coordinator)) {
      if (!/^coordinator\b/i.test(agents[q.coordinator]?.role ?? '')) problems.push(`@${q.coordinator} coordinates "${q.name}" and needs its line in "## Agents": "- ${q.coordinator} (coordinator): <provider> <model> <effort>, because <reason>"`);
    }
    const questOf = (id) => quests.quests.find((q) => q.steps.includes(id));
    const after = (id) => quests.quests.filter((q) => questOf(id)?.after.includes(q.id)).flatMap((q) => q.steps).filter((x) => steps.some((s) => s.id === x));
    return { ...facts, quests, problems, after };
  }

  /** Who runs the quest from this terminal: "coordinator" (the orchestrator), the name of a side quest's coordinator, or null for any other agent. */
  function leadHere(id, lists = readLists(appHome, id)) {
    if (isCoordinatorProcess(id)) return 'coordinator';
    const { me } = callerIn(id);
    const seat = me && seatIn(id, me);
    return lists?.quests.some((q) => q.coordinator === seat) ? seat : null;
  }
  /** requireCoordinator, and in a quest with side quests their coordinators may too. Returns who it is. */
  function requireLead(id, what, instead) {
    const lead = leadHere(id);
    if (!lead) requireCoordinator(id, what, instead);
    return lead ?? 'coordinator';
  }

  /**
   * What an agent of a quest with side quests is started for: { lead, quest, leads?, task?, lane?, at? }. `lead` starts it,
   * `quest` is its side quest (null for one of the orchestrator's own), `leads` says that it is the coordinator of that side
   * quest, `at` is the checkout of the step's repository. null in any other quest. Throws when it may not be started so.
   */
  function seatFor(plan, name, args) {
    const lists = readLists(appHome, plan.id, plan);
    if (!lists) {
      if (args.lane) throw new Error('lane is for a quest with side quests: leave it out.');
      return null;
    }
    const lead = leadHere(plan.id, lists);
    if (!lead) {
      if (callerIn(plan.id).unknown) requireCoordinator(plan.id, 'Starting an agent');
      throw new Error('In a quest with side quests only the coordinators start agents: ask yours on the board.');
    }
    if (lead !== 'coordinator' && plan.recipe && isChallenger(((plan.agents && plan.agents[plannedName(plan, name)]?.role) || args.role) ?? '')) { // the plan's role first, as when it starts
      throw notStarted(name, 'only the orchestrator starts challengers', 'Tell @coordinator on the board what should be looked at.');
    }
    const led = lists.quests.find((q) => q.coordinator === name);
    if (led) return { lead, quest: led.id, leads: true };
    const reads = !args.workspace || args.workspace === 'reviewer';
    const step = args.step == null ? null : stepFor(planFileSteps(plan), { step: String(args.step).trim() })?.id ?? String(args.step).trim();
    const task = lists.tasks.find((t) => t.id === step);
    if (!task) {
      if (args.lane) throw new Error(`Step ${step ?? '(none given)'} is in no side quest, so it has no lanes.`);
      if (lead !== 'coordinator') throw new Error(`Say which step of your side quest @${name} is for: step and lane.`);
      if (!reads) throw new Error('Whatever builds something is a step of a side quest: give its step and lane. Without them only a tester or a reader starts (workspace "reviewer").');
      return { lead, quest: null };
    }
    const quest = lists.quests.find((q) => q.id === task.quest);
    if (!quest.direct && lead !== quest.coordinator) throw new Error(`"${quest.name}" is run by @${quest.coordinator}, who starts its agents. Is nobody there? Start @${quest.coordinator}.`);
    const { at } = lists.roots[Math.max(0, lists.repos.indexOf(task.owns[0]?.repo))];
    const next = sq.openLane(lists, task.id);
    if (!args.lane) {
      if (next) throw new Error(`Step ${task.id} (${task.name}) needs its ${next} now: pass lane: "${next}".`);
      if (!reads) throw new Error(`Step ${task.id} (${task.name}) has been through its lanes. Only somebody who checks something again can start for it (workspace "reviewer").`);
      return { lead, quest: quest.id, at, step: task.id };
    }
    if (args.lane === 'builder' ? args.workspace && args.workspace !== 'worktree' : !reads) throw new Error(`A ${args.lane} works in ${args.lane === 'builder' ? 'its own worktree: leave workspace out' : 'workspace "reviewer": it changes nothing'}.`);
    return { lead, quest: quest.id, task: task.id, lane: args.lane, at };
  }

  // ---- What the lists get to know from a post ----

  const namesIn = (out) => (out.code === 0 ? out.stdout.split('\0').filter(Boolean) : null);
  /** Two spellings of one path, as a Mac writes them. */
  const same = (a, b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
  /** The files that differ between two commits, null when git cannot say. */
  const differ = async (git, a, b) => (a === b ? [] : namesIn(await git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', '--end-of-options', a, b])));
  /** The repository of the lists that a folder belongs to: { repo, main, at, start }, or null. */
  async function rootOf(lists, dir) {
    const found = dir && await repoOf(dir);
    const i = found ? lists.roots.findIndex((r) => r.main === found.main) : -1;
    return i < 0 ? null : { repo: lists.repos[i], ...lists.roots[i] };
  }
  /** Of these rows of the list, the files whose newest content is not what `commit` has; null when git cannot say. */
  async function behindOf(git, rows, commit) {
    const behind = [];
    for (const last of new Set(rows.map((f) => f.commits.at(-1)))) {
      const files = await differ(git, commit, last);
      if (!files) return null;
      const there = new Set(files.map((f) => f.normalize('NFC').toLowerCase()));
      behind.push(...rows.filter((f) => f.commits.at(-1) === last && there.has(f.path.normalize('NFC').toLowerCase())).map((f) => f.path));
    }
    return behind;
  }

  const isGoneIn = async (git, sha) => (await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{commit}`])).code === 1;
  /** The newest commits of these rows that git does not have any more, back to the first one it has. */
  async function goneFrom(git, rows) {
    const gone = new Map();
    for (const f of rows) for (const sha of [...f.commits].reverse()) {
      if (!gone.has(sha)) gone.set(sha, await isGoneIn(git, sha));
      if (!gone.get(sha)) break;
    }
    return [...gone].filter(([, is]) => is).map(([sha]) => sha);
  }
  /** Why git could not compare these rows of the list, when trying again does not help: their newest commit is gone. Else null. */
  async function goneIn(lists, git, rows) {
    for (const f of rows) {
      const sha = f.commits.at(-1);
      if (!await isGoneIn(git, sha)) continue;
      const i = lists.repos.indexOf(f.repo);
      return `the commit ${sha.slice(0, 7)} with the newest ${f.path} does not exist in git any more. The coordinator of its side quest looks whether the main working tree has that work, brings it back if not, and then records it as it is there: swarm_side_quest with do "change" and files ["${f.path}"]${i > 0 ? `, repo "${lists.roots[i].main}"` : ''}.`;
    }
    return null;
  }

  /** Of these rows of the list, the files whose newest content is not in the main working tree yet, because nobody merged it. */
  async function notMerged(lists, rows) {
    const left = [];
    for (const [i, root] of lists.roots.entries()) {
      const mine = rows.filter((f) => f.repo === lists.repos[i]);
      if (!mine.length) continue;
      const git = gitIn(root.at);
      const head = await headOf(root.at);
      const behind = await behindOf(git, mine, head);
      if (!behind) throw new Error(await goneIn(lists, git, mine) ?? 'git did not answer, so nobody knows whether everything is merged. Try again in a moment.');
      for (const f of mine) {
        if (!behind.includes(f.path)) continue;
        const { code } = await git(['merge-base', '--is-ancestor', f.commits.at(-1), head]);
        if (code !== 0 && code !== 1) throw new Error(`git did not answer, so nobody knows whether ${f.path} is merged. Try again in a moment.`);
        if (code === 1) left.push(f.path);
      }
    }
    return left.length ? `${left[0]}${left.length > 1 ? ` and ${left.length - 1} more` : ''} ${left.length > 1 ? 'are' : 'is'} not merged into the main working tree yet` : null;
  }

  /** The files a case is about: those its side quest changed, for the journey all of them. */
  const filesOfCase = (lists, about) => lists.files.filter((f) => !about?.quest || f.quests.includes(about.quest));
  /** The rows of the list for these files of one repository. */
  const rowsOf = (lists, root, files) => lists.files.filter((f) => f.repo === root.repo && files.some((x) => same(x, f.path)));

  /** What a builder made: its commit and the files in it with content the lists do not have yet. Throws when it is not committed. */
  async function builtBy(plan, lists, member) {
    const git = gitIn(member.worktreePath);
    const status = await git(['status', '--porcelain', '--untracked-files=all']);
    const dirty = status.stdout.split('\n').filter((l) => l.trim() && !/^\?\? (logs|shots)\//.test(l)).map((l) => l.slice(3));
    if (status.code !== 0) throw new Error('Not posted: git did not answer, so nobody knows what you changed. Post it again in a moment.');
    if (dirty.length) throw new Error(`Not posted: commit your work first. Not committed: ${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ` and ${dirty.length - 5} more` : ''}.`);
    const root = await rootOf(lists, member.worktreePath);
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    const from = root && (await git(['merge-base', head, (await gitIn(root.at)(['rev-parse', 'HEAD'])).stdout.trim()])).stdout.trim();
    const files = from && await differ(git, from, head);
    if (!files) throw new Error('Not posted: git cannot compare your work with the main working tree. Post it again in a moment.');
    const mine = rowsOf(lists, root, files);
    const behind = await behindOf(git, mine, head);
    if (!behind) throw new Error(`Not posted: ${await goneIn(lists, git, mine) ?? 'git cannot compare your work with what the lists have. Post it again in a moment.'}`);
    const known = new Set(mine.filter((f) => !behind.includes(f.path)).map((f) => f.path.normalize('NFC').toLowerCase()));
    const diff = (how) => git(['diff', '-M', '--no-ext-diff', '--no-textconv', '--no-color', ...how, from, head, '--']);
    const [stat, patch] = [await diff(['--numstat', '-z']), await diff(['-p'])];
    const { level, why } = proofLevel({ plan: plan.proof, approved: true, change: { files: stat.code === 0 && patch.code === 0 ? readDiff(stat.stdout, patch.stdout) : [{}] }, saved: plan.proofLevel });
    return { root, head, changed: files, files: files.filter((f) => !known.has(f.normalize('NFC').toLowerCase())), level, why: why[0] };
  }

  /**
   * What a member's post says to the lists: { apply, rests, cases }, null when it says nothing. `apply(lists)` gives { lists,
   * note } and throws when the post cannot count. What git knows is asked here, before the lock, and `rests(lists)` is
   * what its answers rest on: as long as that is the same, `apply` may be given newer lists.
   */
  async function recordsOf(plan, lists, members, member, args, { said, commits, proofs }) {
    const by = member.name;
    const work = sq.workOf(lists, by);
    if (!said) {
      if (args.kind !== 'done' || !work || !['researcher', 'builder'].includes(work.lane)) return null;
      const end = (s) => sq.endLane(s, { ...work, agent: by, result: 'pass' });
      if (work.lane === 'researcher') return { rests: () => null, apply: (s) => ({ lists: end(s) }) };
      const { root, changed, head, files, level, why } = await builtBy(plan, lists, member);
      return { rests: (s) => [s.tasks.find((t) => t.id === work.task), newestOf(rowsOf(s, root, changed))], apply: (s) => {
        const before = s.tasks.find((t) => t.id === work.task).level;
        const after = sq.raiseLevel(end(files.length ? sq.recordChange(s, { task: work.task, by, commit: head, repo: root.main, files }) : s), { task: work.task, level });
        const raised = after.tasks.find((t) => t.id === work.task).level !== before;
        return { lists: after, note: `Recorded: ${files.length} changed file${files.length === 1 ? '' : 's'} at ${head.slice(0, 7)}.${raised ? ` The step is ${level} now, because ${why}.` : ''}` };
      } };
    }
    const step = said.step ?? (member.step ? stepFor(planFileSteps(plan), { step: member.step })?.id : null);
    const task = lists.tasks.find((t) => t.id === step);
    const given = Array.isArray(args.cases) ? args.cases : [];
    if ((!task && !given.length) || (args.cases && !given.length)) return null;
    const refused = (why) => ({ cases: true, rests: () => null, apply: () => { throw new Error(`Not posted: ${why}`); } });
    if (commits.some((c) => c.git === null)) return refused('git did not answer, so nobody knows which code this result is about. Post it again in a moment.');
    const passed = proofs.filter((p) => !p.red && p.exit === 0).flatMap(spots);
    const tested = []; // one commit in each repository
    for (const { sha, repo } of commits) {
      const root = sha && await rootOf(lists, repo);
      if (root) tested.push({ repo: root.repo, main: root.main, commit: sha, git: gitIn(root.at) });
    }
    if (!tested.length) return commits.some((c) => c.sha) ? null : refused('name the commit you tested, so the lists can say what the result is about.');
    const pass = said.result === 'VERIFIED';
    /** Throws when a pass says nothing about some of these files, because they lie in a repository nobody tested. */
    const covers = (what, files) => {
      const left = [...new Set(files.map((f) => f.repo))].filter((repo) => !tested.some((t) => t.repo === repo));
      if (left.length) throw new Error(`Not posted: ${what} also changed files in ${left.map((repo) => lists.roots[lists.repos.indexOf(repo)].main).join(' and ')}. Test there too, and name a commit of each in the first line: "VERIFIED <commit>, <commit> ${said.step === 'whole' ? 'whole quest' : `step ${step}`}".`);
    };
    /** Of these files, those that changed after they were tested; null when git cannot say. */
    const behind = async (files) => {
      const old = await Promise.all(tested.map((t) => behindOf(t.git, files.filter((f) => f.repo === t.repo), t.commit)));
      return old.includes(null) ? null : old.flat();
    };
    const rows = task && pass ? sq.filesOfStep(lists, step) : [];
    covers(`step ${step}`, rows.filter((f) => !f.check));
    const checks = [];
    for (const t of tested) {
      const mine = rows.filter((f) => f.repo === t.repo);
      if (mine.length) checks.push({ commit: t.commit, repo: t.main, files: mine.map((f) => f.path), behind: await behindOf(t.git, mine, t.commit) });
    }
    // Not older code but work that nobody merged: testing the newest commit once more would not help.
    const waits = await notMerged(lists, [...rows, ...lists.files.filter((f) => given.some((c) => f.quests.includes(lists.cases.find((x) => x.id === c.id)?.quest)))].filter((f) => tested.some((t) => t.repo === f.repo))).catch((e) => { throw new Error(`Not posted: ${e.message}`); });
    if (waits) throw new Error(`Not posted: ${waits}, so what you tested does not have it. The coordinator who started you merges it; then test the new commit.`);
    const cases = [];
    for (const c of given) {
      const about = lists.cases.find((x) => x.id === c.id);
      const result = String(c.result ?? '').toLowerCase();
      const files = filesOfCase(lists, about);
      if (result === 'pass') {
        const bare = tested.find((t) => !passed.some((p) => p.commit === t.commit));
        if (bare) throw new Error(`Not posted: the case ${c.id} needs a proof that passed at ${bare.commit.slice(0, 7)}. Add it to proofs.`);
        covers(`what the case ${c.id} is about`, files);
      }
      let since = await behind(files);
      // The journey is about everything merged so far, a case about what its side quest changed.
      if (!about?.quest) {
        const merged = await Promise.all(tested.map(async (t) => (await differ(t.git, t.commit, (await t.git(['rev-parse', 'HEAD'])).stdout.trim()))?.filter((x) => files.some((f) => f.repo === t.repo && same(f.path, x)))));
        since = merged.includes(undefined) ? null : merged.flat();
      }
      const { commit } = tested.find((t) => files.some((f) => f.repo === t.repo)) ?? tested[0];
      cases.push({ id: String(c.id), result, commit, by, behind: since, why: c.why ?? '', task: c.step == null ? null : String(c.step), cause: c.cause ?? null });
    }
    const first = String(args.text).trim().split('\n')[0];
    const rests = (s) => [
      s.tasks.find((t) => t.id === step), task ? sq.filesOfStep(s, step) : [], sq.workOf(s, by),
      s.files.filter((f) => f.quests.includes(task?.quest)).map((f) => f.repo).filter((repo, i, all) => all.indexOf(repo) === i).sort(),
      given.map((c) => { const about = s.cases.find((x) => x.id === c.id); return [about, newestOf(filesOfCase(s, about))]; }),
    ];
    return { cases: true, rests, apply: (s) => {
      let after = s;
      let note = null;
      try {
        for (const check of checks) after = sq.recordCheck(after, { by, ...check });
        for (const c of cases) after = sq.recordCase(after, c);
        if (task && work?.task === step && said.result === 'INCONCLUSIVE') {
          after = sq.leave(after, { agent: by });
          note = `Nobody has the ${work.lane} lane of step ${step} now: it still needs a result.`;
        } else if (task && work?.task === step) after = sq.endLane(after, { ...work, agent: by, result: pass ? 'pass' : 'fail', why: first });
        else if (task && said.result === 'NOT VERIFIED' && !sq.openLane(after, step) && !after.quests.find((q) => q.id === task.quest).stopped) {
          after = sq.reopen(after, { quest: task.quest, task: step, why: `@${by}: ${first}` });
          note = `Step ${step} is open again: a checker looks at it, and what fails goes back to a builder.`;
        }
      } catch (e) { throw new Error(`Not posted: ${e.message}`); }
      return { lists: after, note };
    } };
  }

  // ---- The lists against git, the next step, and what keeps the side quests going ----

  /** Changes the lists with what git says about them: `gather(lists)` asks git, `act(lists, facts)` gives { lists, ... } under the lock. Again when what those answers rest on, `rests(lists)`, changed in between. */
  async function withLists(id, gather, act, rests) {
    return untilUnchanged(async () => {
      const before = readLists(appHome, id);
      const facts = await gather(before);
      return withSwarmLock(appHome, id, () => {
        const fresh = readLists(appHome, id);
        if (JSON.stringify(rests(fresh)) !== JSON.stringify(rests(before))) return CHANGED;
        const { lists, ...rest } = act(fresh, facts);
        if (lists !== fresh) writeLists(appHome, id, lists);
        return rest;
      });
    }, 'The files this is about changed all the time while git was asked. Try again.');
  }

  const headOf = async (dir) => (await gitIn(dir)(['rev-parse', 'HEAD'])).stdout.trim();
  const buildersIn = (id, lists, quest, root) => Object.values(readMembers(appHome, id)?.members ?? {}).filter((m) => m?.lane === 'builder' && m.repoRoot === root.at && lists.tasks.some((t) => t.id === m.step && t.quest === quest.id));

  /** What notOnLists in side-quests.mjs asks for: the real change of the quest in each repository, up to what is checked out there now, or to the commit `finals` names for it by its main folder. */
  async function changedNow(id, lists, finals = {}) {
    const changed = [];
    for (const root of lists.roots) {
      const git = gitIn(root.at);
      const end = finals[root.main] ?? await headOf(root.at);
      const files = await differ(git, root.start, end);
      if (!files) return null;
      const since = {};
      for (const commit of sq.commitsToCompare(lists)) {
        const later = await differ(git, commit, end);
        if (later) since[commit] = later;
      }
      const ranges = {};
      for (const quest of lists.quests) {
        ranges[quest.id] = [];
        for (const m of buildersIn(id, lists, quest, root)) {
          let silent = false; // 128 is an answer: there is no such branch any more
          const log = async (ref) => {
            const out = await git(['log', '--no-merges', '--no-renames', '--name-only', '--format=', '-z', '--end-of-options', `${m.baseSha}..${ref}`]);
            if (![0, 128].includes(out.code)) silent = true;
            return namesIn(out);
          };
          const files = await log(`refs/heads/${m.branch}`) ?? (m.headSha ? await log(m.headSha) : null) ?? [];
          if (silent) return null;
          ranges[quest.id].push(...files.map((f) => f.trim()).filter(Boolean));
        }
      }
      changed.push({ repo: root.main, files, since, ranges });
    }
    return changed;
  }

  /** The next step for a side quest's coordinator (`who` is its id) or the orchestrator (null). */
  async function nextFor(id, who, { terminals, free }) {
    const lists = readLists(appHome, id);
    const facts = { ...nowOf(id, { terminals, free }), live: aliveIn(id, terminals), who };
    const step = sq.nextStep(lists, { ...facts, changed: null });
    if (step.do === 'recheck') return sq.nextStep(lists, { ...facts, changed: await changedNow(id, lists) }); // git is only asked when it matters
    const waits = step.do === 'start' && step.lane !== 'builder' && await notMerged(lists, lists.files.filter((f) => f.tasks.includes(step.task)));
    const text = waits ? `${waits}: merge its builder's branch first. ${step.text}` : step.text;
    const found = step.do === 'start' && owedWake(id, lists, step);
    const owed = found && (!found.told || found.told === 'merge') ? found : null; // else it has heard that it does not come
    return { ...step, text: owed ? `${text} ${owed.name ? `@${owed.name}` : 'Who had that lane'} is woken for this by itself${waits ? ' once it is merged' : ''}, so start nobody unless you heard that it cannot be.` : text };
  }
  /** The wake that waits for this step and lane, with the name of who is woken, or undefined. */
  function owedWake(id, lists, { task, lane }) {
    const w = readRun(appHome, id).wakes?.find((x) => !x.why && x.step === task && x.lane === lane);
    return w && { ...w, name: w.agent ?? lastIn(id, lists.tasks.find((t) => t.id === task), lane) };
  }
  /** The one who had this lane of a step last: a tester that was replaced is still in the list. */
  function lastIn(id, task, lane) {
    const { members } = readMembers(appHome, id);
    return Object.keys(task.hands).filter((n) => task.hands[n] === lane).sort((a, b) => (members[b]?.briefSeq ?? 0) - (members[a]?.briefSeq ?? 0))[0];
  }
  /** Everybody of this quest who is awake or rests, and those being started. An empty `terminals` means that hc did not answer: then nobody counts as gone. */
  function aliveIn(id, terminals) {
    const live = liveMapFrom(terminals);
    const { members } = readMembers(appHome, id);
    return [...new Set([
      ...Object.entries(members ?? {}).filter(([, m]) => m && m.status !== 'killed' && (!terminals.length || isLiveTerm(live[m.terminal]))).map(([name]) => name),
      ...Object.entries(readRun(appHome, id).starting).filter(([, s]) => isFresh(s.at)).map(([name]) => name),
      ...terminals.filter((t) => isLiveTerm(t) && t.labels?.['herdr-swarm'] === id && members?.[t.labels['herdr-swarm.member']]?.status !== 'killed').map((t) => t.labels['herdr-swarm.member']).filter(Boolean),
    ])];
  }

  /** The agents this quest has saved, and those being started. */
  const knownIn = (id) => [
    ...Object.entries(readMembers(appHome, id).members ?? {}).filter(([, m]) => m && m.status !== 'killed').map(([name]) => name),
    ...Object.entries(readRun(appHome, id).starting).filter(([, s]) => isFresh(s.at)).map(([name]) => name),
  ];

  /**
   * Who hears it now, for one and the same reason: `lead` at most twice, half an hour apart, then the orchestrator once,
   * then nobody. `lead` and `top` are the terminals they can be reached at, or null. Null when nobody does now.
   */
  function whoHears({ at, n, up }, { lead, top }) {
    if (at !== null && now() - at < TELL_AGAIN_MS) return null;
    if (lead && n < MOST_TOLD && !up) return 'lead';
    return top && !up ? 'top' : null;
  }

  /** Tells about an agent that rests but never said how its step ended, because it will not go on by itself, and about one whose question reached nobody. */
  async function tellOfQuiet(id, terminals) {
    if (!terminals.length) return;
    const live = liveMapFrom(terminals);
    const at = (rec) => (rec && rec.status !== 'killed' && isLiveTerm(live[rec.terminal]) ? rec.terminal : null);
    const says = withSwarmLock(appHome, id, () => {
      const lists = readLists(appHome, id);
      const { coordinator, members } = readMembers(appHome, id);
      const run = readRun(appHome, id);
      const sealed = new Set(heldIn(readPosts(appHome, id), run).map((p) => p.seq));
      const all = readPosts(appHome, id).filter((p) => !sealed.has(p.seq)); // a held post has reached nobody it names
      const held = heldAgents(appHome);
      const stuck = heldAgents(appHome, 'stuck');
      const quiet = {};
      const posts = [];
      for (const a of agentsNow(id, terminals)) {
        const m = members[a.name];
        const t = m && live[m.terminal];
        if (!a.busy || !isLiveTerm(t)) continue;
        const last = all.findLast((p) => p.from === a.name && p.seq > (m.briefSeq ?? 0));
        // It waits for somebody until they have written to it.
        const asks = Boolean(last) && (['blocked', 'review'].includes(last.kind) || (last.kind === 'message' && /\?(?![\w=&/])/.test(last.text))) && !all.some((p) => p.seq > last.seq && p.from !== 'watchdog' && p.to.includes(a.name));
        if (!lists && asks) continue; // an ordinary quest does not save who heard a question, and hears of an unread one as a stall
        const lead = at(members[lists?.quests.find((q) => q.id === a.quest)?.coordinator]);
        const top = at(coordinator);
        // The same silence until it writes, somebody writes to it, it has a new brief or terminal, somebody else coordinates it, or it was at work for half an hour. Short work ends none.
        const key = [m.terminal, m.briefSeq, last?.seq, asks, lead].join(' ');
        const toIt = all.findLast((p) => p.to.includes(a.name) && ![a.name, 'watchdog'].includes(p.from));
        const to = toIt?.seq ?? null;
        const saved = run.told[`quiet/${a.name}`];
        const fresh = { key, to, since: null, work: null, at: null, n: 0, up: false };
        const waits = !asks && held.has(m.terminal); // for the person's Continue: its silence begins after that
        const before = waits || saved?.key !== key || (saved.work && now() - saved.work >= WORKED_MS) ? fresh
          : saved.to !== to ? { ...saved, to, n: 0, up: false, arrived: false } // the times stay: "go on" to one that never moves brings an alert each half hour at most, and hides none
          : saved;
        const rests = !waits && !['working', 'starting', 'blocked'].includes(t.status) && !sq.pausedBy(run.pause, a.quest);
        const now2 = quiet[`quiet/${a.name}`] = { ...before, since: rests ? before.since ?? now() : null, work: t.status === 'working' ? before.work ?? now() : null };
        if (!rests || now() - Math.max(now2.since, toIt?.ts ?? 0) < QUIET_MS || (asks && (before.arrived || run.told[`heard/${a.name}`]?.seq === last.seq))) continue;
        const who = whoHears(before, { lead, top });
        if (!who) continue;
        Object.assign(now2, { at: now() }, who === 'lead' ? { n: before.n + 1 } : { up: true });
        const boss = who === 'lead' ? lists.quests.find((q) => q.id === a.quest).coordinator : 'coordinator';
        const step = (lists && sq.workOf(lists, a.name)?.task) ?? m.step;
        const text = asks ? `@${a.name} waits for an answer. In #${last.seq} it wrote: "${last.text.slice(0, 300)}${last.text.length > 300 ? '…' : ''}" Answer it on the board.`
          : `@${a.name} rests without having posted a result${step ? ` for step ${step}` : ''}${who === 'top' && before.n ? `, and @${lists.quests.find((q) => q.id === a.quest).coordinator} did not get it going` : ''}. ${stuck.has(m.terminal) ? `It is paused as stuck in ${stuck.get(m.terminal)}, and only the person's Continue there frees it: tell the person. Or read its chat (hc read ${m.terminal}), then` : `Read its chat (hc read ${m.terminal}), then tell it to go on, or`} stop it and start another.`;
        posts.push([a.name, appendPost(appHome, id, { ts: now(), from: 'watchdog', to: [boss], text: `@${boss} ${text}`, channel: 'system', kind: 'message' })]);
      }
      const others = (told) => Object.fromEntries(Object.entries(told).filter(([key]) => !key.startsWith('quiet/')));
      if (JSON.stringify({ ...others(run.told), ...quiet }) !== JSON.stringify(run.told)) updateRun(appHome, id, (r) => { r.told = { ...others(r.told), ...quiet }; });
      return posts;
    });
    for (const [name, entry] of says) if ((await deliver(id, readMembers(appHome, id), entry)).delivered.length) updateRun(appHome, id, (r) => { if (r.told[`quiet/${name}`]) r.told[`quiet/${name}`].arrived = true; });
  }

  /**
   * Keeps a quest with side quests going, from whichever process looks, so it needs no orchestrator: gives back the places
   * of agents that are gone, pauses at the quota limit, sends what waited, and wakes each coordinator at rest whose next
   * step is another one now. `told` are those who are awake or just heard something.
   */
  async function sideTick(id, { told = [] } = {}) {
    const failed = (e) => questLog.log('status', { swarmId: id, why: 'side quests', error: e.message });
    try {
      const plan = readPlan(appHome, id);
      if (!plan?.sideQuests || stageOf(plan) !== 'forge') return;
      const at = now();
      const terminals = await listHcTerminals();
      const stop = !terminals.length ? [] : withSwarmLock(appHome, id, () => {
        const lists = readLists(appHome, id);
        const { state, stop } = sq.recover(lists, { live: aliveIn(id, terminals), known: knownIn(id), at, startMs: startMs() });
        if (JSON.stringify(state) !== JSON.stringify(lists)) writeLists(appHome, id, state);
        return stop;
      });
      for (const t of terminals) if (t.labels?.['herdr-swarm'] === id && stop.includes(t.labels['herdr-swarm.member'])) await exec('hc', ['kill', t.address], { allowFail: true });
      const free = await freeMemory();
      withSwarmLock(appHome, id, () => {
        const facts = nowOf(id, { terminals, free });
        pauseAtLimit(id, facts.quota, { wanted: sq.schedule(readLists(appHome, id), facts).wait.some((w) => w.code === 'quota') });
      });
      await sendHeld(id).catch(failed);
      const { coordinator, members } = readMembers(appHome, id);
      const live = liveMapFrom(terminals);
      const awake = (m) => m && m.status !== 'killed' && isLiveTerm(live[m.terminal]);
      const held = heldAgents(appHome);
      const leads = [['coordinator', null, coordinator], ...readLists(appHome, id).quests.filter((q) => q.coordinator).map((q) => [q.coordinator, q.id, members[q.coordinator]])];
      // One that git or a message fails for does not keep the others, or the look for silent agents, from their turn.
      for (const [name, who, rec] of leads) try {
        if (!awake(rec) || (!told.includes(name) && (held.has(rec.terminal) || ['working', 'starting'].includes(live[rec.terminal]?.status)))) continue;
        const step = await nextFor(id, who, { terminals, free });
        const others = who !== null && step.quest && step.quest !== who && awake(coordinator); // the orchestrator does that one
        const owed = step.do === 'start' && owedWake(id, readLists(appHome, id), step);
        const wakes = !others && !(owed && !owed.told) && !['wait', 'rest', 'nothing', 'stopped'].includes(step.do); // it hears of a wake that cannot be
        if (!wakes) {
          // When this wait is over (memory, quota), it hears so at once; the count goes on.
          if (readRun(appHome, id).told[name]?.at) updateRun(appHome, id, (r) => { if (r.told[name]) r.told[name].at = null; });
          continue;
        }
        const say = withSwarmLock(appHome, id, () => {
          // The same step until its side quest changes (a post that counts, a start, an agent that is gone) or it has another terminal.
          const lists = readLists(appHome, id);
          const about = who === null ? lists : [lists.quests.find((q) => q.id === who), lists.tasks.filter((t) => t.quest === who), lists.cases.filter((c) => c.quest === who)];
          const key = [step.do, step.quest, step.task, step.lane, rec.terminal, sha256(JSON.stringify(about)).slice(0, 12)].filter(Boolean).join(' ');
          const saved = readRun(appHome, id).told[name];
          const before = saved?.key === key ? saved : { key, at: null, n: 0, up: false };
          const awakeNow = told.includes(name);
          const hears = awakeNow ? null : whoHears(before, { lead: rec.terminal, top: who !== null && awake(coordinator) ? coordinator.terminal : null });
          if (!awakeNow && !hears) return null;
          updateRun(appHome, id, (r) => { r.told[name] = { ...before, at: now(), ...(hears === 'lead' ? { n: before.n + 1 } : hears ? { up: true } : {}) }; });
          if (!hears) return null;
          const [to, text] = hears === 'lead' ? [name, `Your next step: ${step.text}`] : ['coordinator', `@${name} was told twice and has not taken its next step: ${step.text}\nRead its chat (hc read ${rec.terminal}), then tell it to go on, or stop it and start it again under the same name.`];
          return appendPost(appHome, id, { ts: now(), from: 'watchdog', to: [to], text: `@${to} ${text}`, channel: 'system', kind: 'message' });
        });
        if (say) await deliver(id, readMembers(appHome, id), say);
      } catch (e) { failed(e); }
      await tellOfQuiet(id, terminals);
    } catch (e) { failed(e); }
  }

  /** The open question about new fix rounds for this side quest. */
  const reopensOf = (id, quest) => decisionsOf(readPosts(appHome, id)).open.find((q) => q.reopens?.quest === quest.id);

  // The coordinators' own tool: the next step from the saved lists, and everything they record there.
  async function runSideQuest(args) {
    const { id, plan } = loadGatePlan(args.swarm_id);
    const first = readLists(appHome, id, plan);
    if (!first) throw new Error('This quest has no side quests.');
    const lead = requireLead(id, 'swarm_side_quest', 'ask your coordinator on the board instead.');
    touchWatchdog(id);
    const own = first.quests.find((q) => q.coordinator === lead) ?? null;
    const quest = args.quest == null ? own : sideQuestOf(first, args.quest);
    const what = String(args.do ?? '').trim();
    const need = (...fields) => { for (const f of fields) if (f === 'quest' ? !quest : args[f] == null || String(args[f]).trim() === '') throw new Error(`do "${what}" also needs ${f}.`); };
    if (own && !['next', 'show'].includes(what)) {
      if (quest.id !== own.id && !quest.direct) throw new Error(`"${quest.name}" is run by @${quest.coordinator}: tell them on the board.`);
      if (args.step != null && first.tasks.find((t) => t.id === String(args.step))?.quest !== quest.id) throw new Error(`Step ${args.step} is not in "${quest.name}".`);
    }
    const change = (act, gather = async () => null, rests = () => null) => withLists(id, gather, act, rests);
    // What decides whether one side quest is finished: its own files and cases, and where they were checked.
    const itsState = (s) => [s.files.filter((f) => f.quests.includes(quest.id)).map((f) => [f.repo, f.path, f.commits.at(-1), f.check]), s.cases.filter((c) => c.quest === quest.id)];
    let answer = {};
    if (what === 'show') return { swarmId: id, ...showLists(id, first, quest) };
    if (what === 'next') { /* below, for everyone */ }
    else if (what === 'finish') {
      need('quest');
      answer = await change((s, { changed, commit, unmerged }) => {
        try { return { lists: sq.lock(s, { quest: quest.id, commit, changed }), finished: quest.id, commit }; } catch (e) {
          throw new Error(`${e.message}${unmerged.length ? `\nNot merged into the main working tree yet: ${unmerged.join(', ')}. Merge first, then ask again.` : ''}`);
        }
      }, async (s) => ({ changed: await changedNow(id, s), commit: await headOf(s.roots[0].at), unmerged: await unmergedIn(id, s, quest) }), itsState);
    } else if (what === 'deliver') {
      need('quest', 'text');
      answer = await change((s, changed) => {
        sq.deliver(s, { quest: quest.id, post: 0, changed });
        // Whoever gets it should not take it for done while something found in it, or maybe in it, has no answer.
        const others = new Set(s.tasks.filter((t) => t.quest !== quest.id).map((t) => t.id));
        const open = openFindings(readPosts(appHome, id), (f) => f.steps.every((step) => others.has(step)));
        const head = `"${quest.name}" is finished${open.length ? `, but these findings have no answer yet:\n${open.map((p) => `- ${p}`).join('\n')}` : '.'}`;
        const { seq } = appendPost(appHome, id, { ts: now(), from: lead, to: [], text: `${head}\n${String(args.text).trim()}`, channel: 'general', kind: 'delivered' });
        return { lists: sq.deliver(s, { quest: quest.id, post: seq, changed }), delivered: quest.id, seq };
      }, (s) => changedNow(id, s), itsState);
    } else if (what === 'change') {
      answer = await change((s, found) => {
        let lists = s;
        for (const c of found.changes) lists = sq.recordChange(lists, c);
        return { lists, recorded: found.changes.flatMap((c) => c.files), ...(found.unmerged.length ? { unmerged: found.unmerged } : {}) };
      }, (s) => changesToRecord(id, s, quest, args), (s) => newestOf(s.files));
    } else if (what === 'case') {
      need('quest', 'text');
      answer = await change((s) => ({ lists: sq.addCase(s, { quest: quest.id, text: String(args.text) }) }));
    } else if (what === 'raise') {
      need('step', 'level');
      answer = await change((s) => ({ lists: sq.raiseLevel(s, { task: String(args.step), level: String(args.level) }) }));
    } else if (what === 'stop') {
      need('quest', 'why');
      answer = await change((s) => ({ lists: sq.stopSideQuest(s, { quest: quest.id, why: String(args.why) }) }));
    } else if (what === 'reopen') {
      need('quest', ...(args.person_post == null ? ['why'] : []));
      // New fix rounds, and starting again what stopped, take the person's yes to that very question.
      answer = await change((s) => {
        const { stopped } = s.quests.find((q) => q.id === quest.id);
        const task = args.step == null ? null : String(args.step);
        if (args.person_post == null) {
          const about = { quest: quest.id, why: String(args.why), task };
          const lists = sq.reopen(s, { ...about, fix: args.fix === true || Boolean(stopped) }); // refuses here what a yes could not open
          if (args.fix !== true && !stopped) return { lists };
          const asked = reopensOf(id, quest);
          if (JSON.stringify(asked?.reopens) === JSON.stringify(about)) return { lists: s, question: asked.seq };
          return { lists: s, question: postDecision(id, { kind: 'ask', what: `Open "${quest.name}" again, with new fix rounds?`, why: `its fix rounds are limited, and only you give new ones. What would be fixed: ${about.why}`, default: stopped ? 'it stays stopped' : 'it stays as it is', reopens: about }, lead).seq };
        }
        const asked = reopensOf(id, quest);
        if (!asked) throw new Error(`There is no open question about new fix rounds for "${quest.name}". Ask the person first: do "reopen" with why, without person_post.`);
        const answer = { kind: 'answered', answers: asked.seq, person_post: Number(args.person_post) };
        answer.approved = answeredQuestion(answer, readPosts(appHome, id)).approved;
        const lists = answer.approved ? sq.reopen(s, { ...asked.reopens, fix: true }) : s;
        postDecision(id, { ...answer, what: `"${quest.name}" ${answer.approved ? 'is open again, with new fix rounds' : stopped ? 'stays stopped' : 'stays as it is'}` }, lead);
        return { lists };
      });
    } else if (what === 'add') {
      answer = await change((s, facts) => {
        const posts = readPosts(appHome, id);
        const asked = decisionsOf(posts).open.find((q) => q.adds);
        const answer = args.person_post == null ? null : { kind: 'answered', answers: asked?.seq, person_post: Number(args.person_post) };
        if (answer) {
          if (!asked) throw new Error('There is no open question about something new. Ask first: do "add" without person_post.');
          answer.approved = answeredQuestion(answer, posts).approved;
          if (!answer.approved) {
            postDecision(id, { ...answer, what: 'it stays out' }, lead);
            return { lists: s, added: null };
          }
          if (facts?.sha !== asked.adds) throw new Error(`The plan file changed after #${asked.seq} was asked, so their yes is not about what it says now. Put it back, or ask again: do "add" without person_post.`);
        }
        if (!facts?.quests || facts.problems.length) throw new Error(`Nothing was added. In the plan file: ${facts?.problems.join('; ') || 'there are no side quests'}.`);
        const lists = sq.grow(s, facts.quests, { level: plan.proofLevel });
        const where = (o) => (o.repo === s.repos[0] ? o.path || 'the whole repository' : path.join(o.repo, o.path));
        const news = { quests: lists.quests.slice(s.quests.length), tasks: lists.tasks.slice(s.tasks.length), cases: lists.cases.slice(s.cases.length) };
        const { parts, also } = sq.additionOf(lists, news, { approved: readText(swarmPaths(appHome, id).approvedPlan), text: facts.text });
        // Who coordinates something new starts as its line says, the very line the person sees in the question.
        const agents = {};
        for (const { coordinator: name } of news.quests.filter((q) => q.coordinator)) {
          const shown = parts.filter((p) => p.key === `agent ${name}`).flatMap((p) => p.text.split('\n')).filter((l) => /^[-*] /.test(l));
          if (shown.length !== 1) throw new Error(`Nothing was added. @${name} has ${shown.length} lines in "## Agents": keep one.`);
          agents[name] = parseAgents(`## Agents\n${shown[0]}`).agents[name];
          const old = plan.agents?.[name];
          if (!agents[name] || (old && JSON.stringify(old) !== JSON.stringify(agents[name]))) throw new Error(old ? `Nothing was added. @${name} is in the plan they approved as ${old.role}: give the new coordinator another name.` : `Nothing was added. The line of @${name} in "## Agents" is not readable.`);
        }
        const inOld = (quest) => (news.quests.some((q) => q.id === quest) ? '' : ` in "${lists.quests.find((q) => q.id === quest).name}"`);
        const what = [
          ...news.quests.map((q) => `the side quest "${q.name}"`),
          ...news.tasks.map((t) => `step ${t.id} (${t.name})${inOld(t.quest)}, which changes ${t.owns.map(where).join(', ') || 'no files'}`),
          ...news.cases.map((c) => `the case "${c.text}"${inOld(c.quest)}`),
        ].join('; ');
        if (!answer) {
          if (asked?.adds === facts.sha) return { lists: s, question: asked.seq };
          return { lists: s, question: postDecision(id, { kind: 'ask', what: `Add to the quest: ${what}?`, why: 'it is not in the plan you approved', default: 'it stays out', adds: facts.sha, text: parts.map((p) => p.text).join('\n\n'), also }, lead).seq };
        }
        postDecision(id, { ...answer, what: `added ${what}` }, lead);
        if (Object.keys(agents).length) updatePlan(appHome, id, (p) => { p.agents = { ...p.agents, ...agents }; });
        const additions = [...(s.additions ?? []), { question: asked.seq, post: answer.person_post, at: now(), asked: posts.find((p) => p.seq === asked.seq).text, parts }];
        const roots = lists.repos.map((repo, i) => s.roots[i] ?? facts.roots[facts.quests.repos.indexOf(repo)]);
        return { lists: { ...lists, roots, additions }, added: { quests: news.quests.map((q) => q.id), steps: news.tasks.map((t) => t.id) } };
      }, () => sideFacts(plan));
    } else throw new Error('do is one of next, finish, deliver, change, case, raise, stop, reopen, add or show.');
    questLog.log('side quest', { swarmId: id, do: what, by: lead, quest: quest?.id ?? null });
    await sideTick(id, { told: [lead] });
    const next = await nextFor(id, own?.id ?? null, { terminals: await listHcTerminals(), free: await freeMemory() }).catch((e) => {
      if (what === 'next') throw e;
      return { do: 'wait', text: `"${what}" is saved, so do not send it again. The next step is not known yet: ${e.message} Then use do "next".` };
    });
    return { swarmId: id, ...answer, next };
  }

  /** Builders of this side quest whose work is not in the main working tree yet. */
  async function unmergedIn(id, lists, quest) {
    const left = [];
    for (const root of lists.roots) for (const m of buildersIn(id, lists, quest, root)) {
      if ((await gitIn(root.at)(['merge-base', '--is-ancestor', `refs/heads/${m.branch}`, 'HEAD'])).code === 1) left.push(`${m.branch} (@${m.name})`);
    }
    return left;
  }

  /** For do "change": the files named, or everything git knows and the lists do not. Nobody knows who made those, so no builder of the step checks them. */
  async function changesToRecord(id, lists, quest, { files, repo, step, commit }) {
    const task = step == null ? null : String(step);
    if (files != null) {
      const root = repo ? await rootOf(lists, path.resolve(expandHome(String(repo)))) : { ...lists.roots[0] };
      if (!root) throw new Error(`${repo} is in none of this quest's repositories (${lists.roots.map((r) => r.main).join(', ')}).`);
      const ref = String(commit ?? 'HEAD');
      const sha = (await gitIn(root.at)(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).stdout.trim();
      if (!sha) throw new Error(`git does not know the commit ${ref} in ${root.at}.`);
      const gone = await goneFrom(gitIn(root.at), lists.files.filter((f) => f.repo === lists.repos[lists.roots.findIndex((r) => r.main === root.main)]));
      return { changes: [{ task, quest: quest?.id ?? null, commit: sha, repo: root.main, files: [files].flat().map(String), gone }], unmerged: [] };
    }
    const changed = await changedNow(id, lists);
    if (!changed) throw new Error('git did not answer: ask again in a moment.');
    const changes = [];
    const waits = new Set();
    for (const [i, c] of changed.entries()) {
      const git = gitIn(lists.roots[i].at);
      const head = await headOf(lists.roots[i].at);
      const same = (f) => (x) => x.normalize('NFC').toLowerCase() === f.normalize('NFC').toLowerCase();
      const rows = lists.files.filter((f) => f.repo === lists.repos[i]);
      const elsewhere = quest ? lists.quests.filter((q) => q.id !== quest.id).flatMap((q) => c.ranges[q.id]) : [];
      const planned = [];
      const loose = [];
      for (const file of c.files) {
        const row = rows.find((f) => same(file)(f.path));
        if (row) {
          const last = row.commits.at(-1);
          if ((await behindOf(git, [row], head))?.length === 0) continue;
          // What the list has is newer than the main working tree as long as it is not merged.
          const { code } = await git(['merge-base', '--is-ancestor', last, head]);
          if (![0, 1, 128].includes(code)) throw new Error('git did not answer: ask again in a moment.');
          const gone = code === 128 && await goneIn(lists, git, [row]);
          if (gone) throw new Error(gone);
          if (code !== 0) { waits.add(row.path); continue; }
        }
        if (sq.plannedBy(lists, c.repo, file).length || row?.quests.length) planned.push(file);
        else if (!elsewhere.some(same(file))) loose.push(file);
      }
      if (planned.length) changes.push({ commit: head, repo: c.repo, files: planned });
      if (loose.length) changes.push({ commit: head, repo: c.repo, files: loose, quest: quest?.id ?? null });
    }
    return { changes, unmerged: [...waits] };
  }

  /** The lists as a coordinator reads them. */
  function showLists(id, lists, quest) {
    const { pause } = readRun(appHome, id);
    const mine = (x) => !quest || x === quest.id;
    return {
      kind: lists.kind,
      paused: sq.pausedBy(pause, quest?.id ?? null),
      sideQuests: lists.quests.filter((q) => mine(q.id)).map((q) => ({ id: q.id, name: q.name, ...(q.coordinator ? { coordinator: q.coordinator } : {}), after: q.after, finished: q.locked?.commit ?? null, ...(q.stopped ? { stopped: q.stopped.why } : {}), missing: sq.missing(lists, q.id) })),
      steps: lists.tasks.filter((t) => mine(t.quest)).map((t) => ({ step: t.id, name: t.name, quest: t.quest, level: t.level, lanes: Object.fromEntries(Object.entries(t.lanes).map(([lane, l]) => [lane, l.agent ? `${l.state} @${l.agent}` : l.state])) })),
      files: lists.files.filter((f) => !quest || f.quests.includes(quest.id)).map((f) => ({ file: f.path, ...(lists.repos.length > 1 ? { repo: f.repo } : {}), quests: f.quests, commit: f.commits.at(-1), by: f.by, checked: f.check ? `${f.check.commit} by @${f.check.by}` : null })),
      cases: lists.cases.filter((c) => c.quest === null || mine(c.quest)).map((c) => ({ id: c.id, text: c.text, result: c.result, ...(c.old ? { old: true } : {}), ...(c.commit ? { commit: c.commit, by: c.by } : {}), ...(c.why ? { why: c.why } : {}) })),
    };
  }

  const isDirty = (stdout) => stdout.split('\n').some((l) => l.trim() && !/^\?\? (logs|shots)\/$/.test(l.trim()));
  const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  /**
   * Worktrees this quest made that no agent in its list has any more, because another one took the name:
   * [{ name, at, inside, branch, ownBranch, main, lost }]. `lost` says what would be gone with it, null when all of it is merged.
   * Found on the disk and in git, so also those of an earlier version count. Only `inside`, in the quest's own folder, is it
   * certain that the quest made it: closing looks at those alone, and a branch goes only when it has its folder's name.
   */
  async function leftWorktrees(id, plan, members) {
    const own = realOf(swarmPaths(appHome, id).worktreesDir);
    const listed = new Set(Object.values(members ?? {}).map((m) => m?.worktreePath && realOf(m.worktreePath)));
    const found = new Set();
    try { for (const d of fs.readdirSync(own, { withFileTypes: true })) if (d.isDirectory() && fs.readdirSync(path.join(own, d.name)).length) found.add(path.join(own, d.name)); } catch {}
    const repos = new Set([plan.cwd, ...Object.values(members ?? {}).map((m) => m?.repoRoot)].filter(Boolean));
    try { for (const root of readLists(appHome, id, plan)?.roots ?? []) repos.add(root.at); } catch {}
    for (const repo of repos) {
      const { code, stdout } = await gitIn(repo)(['worktree', 'list', '--porcelain']);
      for (const block of code === 0 ? stdout.split('\n\n') : []) {
        const at = /^worktree (.*)$/m.exec(block)?.[1];
        if (at && fs.existsSync(at) && block.includes(`\nbranch refs/heads/swarm/${id}-`)) found.add(realOf(at));
      }
    }
    const left = [];
    for (const at of found) if (!listed.has(at)) {
      const git = gitIn(at);
      const repo = await repoOf(at);
      const branch = (await git(['symbolic-ref', '--short', '--quiet', 'HEAD'])).stdout.trim() || null;
      const called = branch?.startsWith(`swarm/${id}-`) ? branch.slice(`swarm/${id}-`.length) : path.basename(at);
      const name = [called, called.replace(/-[a-z0-9]{4}$/, '')].find((n) => members?.[n]) ?? called; // a second one of the same name has four more characters
      const status = await git(UNSAVED);
      let lost = null;
      if (!repo || realOf(repo.at) !== at || status.code !== 0) lost = 'git cannot say whether its work is saved';
      else if (isDirty(status.stdout)) lost = 'it has uncommitted changes';
      else {
        const head = await gitIn(repo.main)(['rev-parse', 'HEAD']);
        const only = await git(['rev-list', '--count', 'HEAD', '--not', ...(head.code === 0 ? [head.stdout.trim()] : []), ...(branch ? [`--exclude=${branch}`] : []), '--branches', '--remotes']);
        const n = Number(only.stdout.trim());
        if (only.code !== 0) lost = 'git cannot say whether its work is saved';
        else if (n) lost = `it has ${n} commit${n === 1 ? '' : 's'} that ${n === 1 ? 'is' : 'are'} not merged`;
      }
      const plain = (n) => n.replace(/-[a-z0-9]{4}$/, '');
      const folder = path.basename(at);
      const ownBranch = branch === `swarm/${id}-${called}` && [called, plain(called)].some((n) => n === folder || n === plain(folder));
      left.push({ name, at, inside: path.dirname(at) === own, branch, ownBranch, main: repo?.main ?? null, lost });
    }
    return left;
  }

  /** What a new builder is told about work that others left on its step: only what is not committed, as it starts from their commits. */
  async function leftBefore(id, plan, members, name, step) {
    const mine = Object.values(members ?? {}).filter((m) => m?.worktreePath && (m.name === name || (step && m.lane === 'builder' && m.step === step)) && fs.existsSync(m.worktreePath));
    const old = [];
    for (const m of mine) if (isDirty((await gitIn(m.worktreePath)(UNSAVED)).stdout)) old.push({ name: m.name, at: m.worktreePath });
    for (const w of await leftWorktrees(id, plan, members)) if (w.lost && (w.name === name || mine.some((m) => m.name === w.name)) && !/not merged$/.test(w.lost)) old.push(w);
    return old.map((w) => `\n\n@${w.name} worked on this before you and left changes that are not committed, in ${w.at}. Read them first, and bring over what is good. Do not delete that folder.`).join('');
  }

  /** The branch an earlier builder of this step left unmerged, or undefined. */
  async function leftBranch(members, task, repoRoot) {
    const left = Object.values(members ?? {}).filter((m) => m?.lane === 'builder' && m.step === task && m.branch).sort((a, b) => b.addedAt - a.addedAt);
    for (const { branch } of left) {
      const { code } = await gitIn(repoRoot)(['merge-base', '--is-ancestor', `refs/heads/${branch}`, 'HEAD']);
      if (code === 1) return branch;
      if (code !== 0 && code !== 128) throw new Error(`git did not answer, so nobody knows whether ${branch}, the earlier work on this step, is merged. Try again in a moment.`); // 128: the branch is gone
    }
    return undefined;
  }

  /** Somebody who had this lane of this step before, and rests: it gets the next round in the chat and worktree it has. */
  async function wakeAgain(args, place, member, terminals, plan) {
    const { id, name, seat } = place;
    const owed = owedSwitch(id, name, member.choice);
    takePlace(place, { terminals, free: await freeMemory(), most: sq.MAX_AGENTS, provider: (owed ?? member).provider, model: (owed ?? member).model, again: true });
    const text = `@${name} [${member.role}] ${String(args.brief)}`;
    let entry = null;
    // On the board before its lane runs: when this is cut off in between, there is a brief to read.
    const refused = confirmPlace(place, () => { place.briefed = true; entry = appendPost(appHome, id, { ts: now(), from: seat.lead, to: [name], text, channel: 'brief', kind: 'brief' }); });
    if (refused) throw new Error(`@${name} was not started: ${refused}`);
    withSwarmLock(appHome, id, () => putInLine(id, name, member.choice));
    await carrySwitches(id, { only: [name] }); // before its brief. One that cannot be switched works on as it is, and the board says why
    const where = `Work where you did before (${member.cwd}). End with kind="done" as in your first brief.`;
    if (inSwitch(id, name)) enqueue(id, entry.seq, [name], where);
    else await exec('hc', ['send', member.terminal, swarmEnvelope({ id, seq: entry.seq, from: seat.lead }, `${text}\n${where}`)], { timeout: 10000 });
    withSwarmLock(appHome, id, () => {
      const is = readMembers(appHome, id)?.members?.[name];
      if (!whoIs(is) || !sameAgent(member, is)) return;
      // The same agent in the same chat still gets what waits or is held for it: `asOf` keeps that from counting as older
      // than its brief. Not what is older already, which was meant for another agent of this name. Saved before the new
      // brief is, so a process that dies between the two loses nothing.
      if (newChat(plan)) updateRun(appHome, id, (run) => {
        for (const w of [...run.waiting, ...run.held]) if (w.to === name && !((w.asOf ?? w.seq) < is.briefSeq)) w.asOf = entry.seq;
      });
      patchRecord(id, name, { briefSeq: entry.seq, status: 'working', startedBy: seat.lead });
    });
    givePlaceBack(place);
    if (!place.look) touchWatchdog(id); // any agent's tool process wakes, and only a coordinator's watches
    questLog.log('spawn', { swarmId: id, name, again: true, lane: seat.lane, step: seat.task, stage: stageOf(plan) });
    return { swarmId: id, name, again: true, role: member.role, terminal: member.terminal, cwd: member.cwd, branch: member.branch ?? null, seq: entry.seq };
  }

  const leadBrief = (id, quest) => [
    `You run the side quest ${quest} from start to finish. First read side-quests.md in the quest skill, "The coordinator of a side quest" (~/.agents/skills/quest/side-quests.md or ~/.claude/skills/quest/side-quests.md).`,
    `Your next step comes from the saved lists, at any time and with an empty chat: swarm_side_quest(swarm_id="${id}", do="next"). Not loaded? Run: ~/.config/herdr-app/bin/herdr-swarm call swarm_side_quest '{"swarm_id":"${id}","do":"next"}'`,
    'You build nothing yourself. Merge the branches of your own builders into the main working tree, one at a time, before you ask to finish.',
  ].join('\n');

  const TOOLS = [
    {
      name: 'swarm_models',
      desc: 'List available providers/models across Claude, Antigravity (agy), and Codex with installation status and failover recommendations. `different` names models that do not think alike, for a challenge, rivals or a judge.',
      props: {
        swarm_id: { type: 'string', description: 'Your quest: a model that did not start in it is then not picked in `different`.' },
        count: { type: 'integer', minimum: 1, maximum: 3, description: 'How many different models you need (default 2).' },
        not: { type: 'array', items: { type: 'object', properties: { provider: { type: 'string' }, model: { type: 'string' } }, required: ['provider', 'model'] }, description: 'Models to stay away from: those of the rivals, when you pick their judge.' },
      },
      required: [],
      run: (args) => runSwarmModels(args),
    },
    {
      name: 'swarm_list',
      desc: 'List swarms in the local Herdr Swarm store (optionally filtered by cwd or active workers).',
      props: {
        cwd: { type: 'string', description: 'Filter swarms matching this workspace directory.' },
        active_only: { type: 'boolean', description: 'Only return swarms with active non-killed workers.' },
      },
      required: [],
      run: (args) => runSwarmList(args),
    },
    {
      name: 'swarm_plan',
      desc: 'Create or update a swarm plan (`plan.json` + `members.json`) before spawning workers. Always pass `tasks` (short step title per worker), `plan_file` (the plan as a .md file) and `threads` (outcomes): the Quest panel builds its steps and Plan tab from them, and the reply lists what is missing. A new plan opens the Quest side panel on the coordinator chat.',
      props: {
        swarm_id: { type: 'string', description: 'Existing or custom swarm id ([a-z0-9][a-z0-9_-]*). Omit to generate one.' },
        title: { type: 'string', description: 'Short title for the swarm.' },
        goal_line: { type: 'string', description: 'One-sentence goal or invariant for the team.' },
        cwd: { type: 'string', description: 'Root repository or working directory path.' },
        plan_file: { type: 'string', description: 'Markdown file holding the plan, shown on the Quest panel\'s Plan tab. Pass "" to clear. On an existing quest only the coordinator changes it.' },
        tasks: { type: 'object', description: 'Optional map of member name to task summary.' },
        threads: { type: 'array', description: 'Optional array of outcome-grouped progress threads.' },
        failover: { type: 'array', items: { type: 'string', enum: ['claude', 'agy', 'codex'] }, description: 'Preferred fallback provider chain on quota exhaustion.' },
        small_job: { type: 'boolean', description: 'true for a small job: one researcher, no Council, one building step, one tester. The person still approves. false takes it back: then at least two researchers and a Council are needed.' },
        recipe: { type: 'string', enum: RECIPES, description: 'What kind of quest it is (recipes.md in the quest skill): "build", "bug" (fails first, then the cause, then the fix) or "question" (an answer: no plan to approve, and nobody can change a file). Name one in every new quest. A question can become a build or a bug at any time.' },
        auto_failover: { type: 'boolean', description: 'Automatically run swarm_switch when watchdog sees a worker hit rateLimit.' },
        coordinator_terminal: { type: 'string', description: 'Coordinator hc terminal id for callback wakeups (defaults to $HC_TERMINAL_ID). A new session that replaced the coordinator passes its own to take the seat.' },
        coordinator_provider: { type: 'string', description: 'Coordinator provider (claude, agy, codex).' },
        coordinator_model: { type: 'string', description: 'Coordinator model name.' },
        worktree_root: { type: 'string', description: 'Folder for worker worktrees (default: the swarm dir worktrees/). Only set when the user or repo names one; never guess.' },
        setup: { type: 'string', description: 'Command run inside each new worktree before the worker wakes (e.g. "pnpm i"). The plan file has to show it word for word, in backticks or on a line of its own, or swarm_propose refuses. Once the quest exists only the coordinator changes setup, cwd, base, worktree_root and auto_failover: after the proposal that sends the plan back to drafting, after the approval the report tells it. On failure a blocked note is posted and the worker is not woken.' },
        base: { type: 'string', description: 'Branch or ref new worktree branches start from (e.g. origin/main). `git fetch` runs first. Default: current HEAD.' },
        change: { type: 'string', description: 'Before approval, to change a plan the team knows: one line that says what changed and why. With change_file. Every agent gets the changed lines and answers "v3 fine" or "v3 change"; swarm_propose waits for them. Use nothing else but swarm_id and title in the same call.' },
        change_file: { type: 'string', description: 'With change: the whole plan with your change in it, in a file of your own. Never edit plan_file yourself. Only a changed design is sent without it.' },
        on: { type: 'integer', description: 'With change_file: the number of the version you copied it from. Not for the first one you send.' },
        took: { type: 'string', description: 'With change, only after a refusal that showed you lines of the plan file that you did not send: the mark it gave. It says that you have seen them.' },
        typo: { type: 'boolean', description: 'With change: it corrects a typo and changes no meaning. Nobody has to answer; the team and the person see it word for word.' },
        restore: { type: 'boolean', description: 'Puts the newest version back in the plan file. What stood there is kept in a file beside it.' },
        no: { type: 'object', properties: { post: { type: 'integer', description: 'The number of the agent\'s post.' }, why: { type: 'string' } }, required: ['post', 'why'], description: 'Answers no to an open "change" of an agent. The person sees both with the plan.' },
        approval: { type: 'boolean', description: 'false skips the approval gate (writers may start at once); only on a new quest, a quest that started gated stays gated. Default: the plan starts in the Summons and needs the person\'s approval at the Council.' },
      },
      required: ['title'],
      run: (args) => (CHANGE_ARGS.some((a) => args[a] !== undefined) ? runSwarmChange(args) : runSwarmPlan(args)),
    },
    {
      name: 'swarm_council',
      desc: 'Coordinator only, before approval, once the researchers have reported: opens the Council. Every researcher gets the others\' findings, takes up at least one by number and quote in a post to the teammate who found it, then signs off to you with a "Disputed:" line; swarm_propose refuses until they have. End your turn after calling it. Called again during the round it says who is missing and wakes only a researcher that is back after without and swarm_switch. Fewer than two researchers need no Council. In a rules 2 quest the Council is an open chat: every post reaches everyone, challengers too, and waits for a working agent\'s turn to end.',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        topic: { type: 'string', description: 'Optional: the conflicts or open questions between the findings to settle. After a finished round or a proposal, a topic opens another one; during a round it is not sent and the reply says so.' },
        without: { type: 'array', items: { type: 'string' }, description: 'Optional: names of researchers that cannot take part (stopped, out of quota), or in a rules 2 quest of a challenger that still looks, so that what the others found is released. swarm_switch gives them their seat back. Once the plan has a version it excuses them, challengers too, from answering the newest one, without a new round.' },
        reason: { type: 'string', description: 'Why, for without: needed for one that owes an answer about the plan. The person sees it with the plan.' },
      },
      required: ['swarm_id'],
      run: (args) => runSwarmCouncil(args),
    },
    {
      name: 'swarm_propose',
      desc: 'Coordinator only: put the finished plan on the Council table. With two or more researchers, their swarm_council discussion must be finished first. Runs the plan check (a real plan_file; every step has an owner, owns and a done check; steps that own the same path are ordered with after; after a Council, a "What the Council settled" section with both sides and your choice for each dispute). On success the quest moves to the Council and waits for the person to approve: stop and wait, spawn no writers. Failures come back as a list; nothing changes.',
      props: { swarm_id: { type: 'string', description: 'Target swarm id.' } },
      required: ['swarm_id'],
      run: (args) => runSwarmPropose(args),
    },
    {
      name: 'swarm_decide',
      desc: 'Coordinator only: record a choice on the board. kind "made": you chose something yourself (what, why, evidence, undo). "ask": a choice that is the person\'s; the work goes on with the default (what, why, default). "answered": they answered (answers, person_post, what). "stopped": a step that cannot be finished (step, why, what is needed). swarm_report lists them all by itself.',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        kind: { type: 'string', enum: ['made', 'ask', 'answered', 'stopped'], description: 'What is recorded.' },
        what: { type: 'string', description: 'The choice, the question, what you do now, or what a stopped step needs.' },
        why: { type: 'string', description: 'Why you chose it, why it is the person\'s, or why the step stopped.' },
        evidence: { type: 'string', description: 'made: what it rests on (file and line, command, post number).' },
        undo: { type: 'string', description: 'made: how to undo it.' },
        default: { type: 'string', description: 'ask: what you do until they answer.' },
        answers: { type: 'integer', minimum: 1, description: 'answered: the number of the question.' },
        person_post: { type: 'integer', minimum: 1, description: 'answered: the number of the person\'s post.' },
        in_chat: { type: 'string', description: 'answered, instead of person_post: what they wrote in your own chat, word for word. It is marked as that, and never counts for a question that needs their "#N yes".' },
        step: { type: 'string', description: 'stopped: the step\'s number, or "whole".' },
        finish_line: { type: 'string', description: 'ask, only to change the approved finish line: the whole new "Done when" text.' },
      },
      required: ['swarm_id', 'kind'],
      run: (args) => runSwarmDecide(args),
    },
    {
      name: 'swarm_report',
      desc: 'Coordinator only, once every step is verified (or stopped with a reason): moves the quest from the Forge to the Keep and posts the report (what was built, the proof, the verifier verdict, anything stopped or left open). The quest then pauses for the person. In a question it posts the answer: text with "## Answer", "## Sources" and "## Recommendation".',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        text: { type: 'string', description: 'The report: what was built and its proof. What needs the person, the finish line, the test results and the decisions are added by themselves.' },
        commit: { type: 'string', description: 'The final commit or branch, when it is not the one checked out. Files in several repositories: one for each, with commas.' },
        skipped: { type: 'array', maxItems: 20, items: { type: 'object', properties: { check: { type: 'string', enum: SKIP_NAMES }, why: { type: 'string' } }, required: ['check', 'why'] }, description: 'Checks this level asks for that nobody ran, or "eval" when no judge answered every point, each with why. The person reads each one first, with your reason.' },
      },
      required: ['swarm_id', 'text'],
      run: (args) => runSwarmReport(args),
    },
    {
      name: 'swarm_add',
      desc: 'Spawn a visible clickable worker sub-agent chat via `hc run --bg -- herdr-chat-subagent`, record its public brief on the board, and wake it.',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id created with swarm_plan.' },
        name: { type: 'string', description: 'Lowercase worker roster name without @ (e.g. auth-fix, verifier, docs).' },
        provider: { type: 'string', enum: ['auto', 'claude', 'agy', 'codex'], description: 'Provider powering this worker (defaults to "auto", picking from installed providers).' },
        fallback_providers: { type: 'array', items: { type: 'string', enum: ['claude', 'agy', 'codex'] }, description: 'Per-worker fallback provider chain.' },
        brief: { type: 'string', description: 'Clear ownership, files/scope, and definition of done.' },
        step: { type: 'string', description: 'The plan file step this worker does: its number ("3") or name. Without it the brief\'s first "STEP N" or "(name)" decides; a worker with no step (a fix round, a helper) shows as fix work, not as a step.' },
        task: { type: 'string', description: 'Short step title for the Quest panel (under about 60 characters). Without it, and without a swarm_plan tasks entry, one is derived from the brief.' },
        role: { type: 'string', description: 'Worker role label (worker, verifier, reviewer, researcher, docs, security). Before approval only researcher, reviewer or verifier, and in a quest with a recipe a challenger, who looks for what is wrong in the finished plan and has no seat at the Council.' },
        model: { type: 'string', description: 'Model id from swarm_models. After approval the plan\'s "Agents" line decides provider, model and effort: leave them out.' },
        effort: { type: 'string', enum: [...EFFORTS, 'default', 'none'], description: 'How hard it thinks. Set before the brief is sent, or the agent does not start.' },
        lane: { type: 'string', enum: sq.LANES, description: 'Only in a quest with side quests: what this agent does for its step. The lanes go in this order, each with its own agent.' },
        reason: { type: 'string', description: 'Why you start an agent the approved plan does not name, or one that could not start as planned. Recorded as your decision.' },
        workspace: { type: 'string', enum: ['worktree', 'split', 'reviewer', 'inherit'], description: 'Workspace isolation mode (default worktree).' },
        allow: { type: 'array', items: { type: 'string' }, description: 'File allowlist when workspace is split.' },
        bypass: { type: 'boolean', description: 'Skip interactive permission prompts inside the worker session.' },
        max_workers: { type: 'integer', minimum: 1, maximum: 12, description: 'Fewer agents at work at once than the 12 that are the most. Leave it out: free memory, quota and ready work decide.' },
        ignore_memory_guard: { type: 'boolean', description: 'Bypass macOS memory_pressure >= 25% free safety guard.' },
        worktree_root: { type: 'string', description: 'Override the plan worktree_root for this worker.' },
        setup: { type: 'string', description: 'Override the plan setup command for this worker ("" to skip). After the approval another command is recorded as your decision, with reason.' },
        base: { type: 'string', description: 'Override the plan base ref for this worker.' },
        nested_swarm: { type: 'boolean', description: 'Prefix initial prompt with /swarm at index 0 for agy workers to fan out internally.' },
      },
      required: ['swarm_id', 'name', 'brief'],
      run: (args) => runSwarmAdd(args),
    },
    {
      name: 'swarm_side_quest',
      desc: 'Only for coordinators in a quest with side quests (side-quests.md in the quest skill). do "next" says what to do now, from the saved lists alone.',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        do: { type: 'string', enum: ['next', 'finish', 'deliver', 'change', 'case', 'raise', 'stop', 'reopen', 'add', 'show'], description: 'next: your next step. finish: lock a side quest, refused with everything that is missing. deliver: give the person the report of a finished separate task (text). change: record changed files; without files, all that git knows and the lists do not. case: a new case (text). raise: a higher level for a step. stop: it cannot go on (why). reopen: check it again, or with fix build it again: that asks the person first, and a second call with person_post opens it. add: what the plan file has new: the first call asks the person, the second, with person_post, adds it. show: the lists.' },
        quest: { type: 'string', description: 'The side quest, by id (s1) or name. Default: your own.' },
        step: { type: 'string', description: 'The step\'s number.' },
        text: { type: 'string', description: 'For case: what has to work. For deliver: the proof and the report.' },
        why: { type: 'string', description: 'For stop and reopen.' },
        level: { type: 'string', enum: ['Quick', 'Standard', 'Strict', 'Formal'], description: 'For raise.' },
        files: { type: 'array', items: { type: 'string' }, description: 'For change: paths as git lists them.' },
        repo: { type: 'string', description: 'For change with files: a folder in their repository. Default: the quest\'s own.' },
        commit: { type: 'string', description: 'For change with files: the commit they changed in. Default: the newest.' },
        fix: { type: 'boolean', description: 'For reopen: build it again, with new fix rounds, when the person says yes. What stopped always needs that.' },
        person_post: { type: 'integer', description: 'The number of the person\'s own post: for add and reopen, their "#N yes" or "#N no" to the question that was asked.' },
      },
      required: ['swarm_id', 'do'],
      run: (args) => runSideQuest(args),
    },
    {
      name: 'swarm_post',
      desc: 'Post a message to `board.jsonl` and wake any @mentioned teammates (or @all / @coordinator) via `hc send`. Rules 2 quest, before approval: at most 10 posts to the others per Council round, of at most 80 words each. While its Council is open everyone gets a post, the named ones are asked to answer, it waits until a working receiver\'s turn ends, and what a challenger finds goes to the coordinator alone until every challenger has answered.',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        from: { type: 'string', description: 'Sender name (coordinator or worker name).' },
        text: { type: 'string', description: 'Message body; @mentions trigger event-driven hc send wakeups.' },
        channel: { type: 'string', description: 'Optional channel name (default general).' },
        kind: { type: 'string', description: 'Optional post kind (message, brief, review, done, blocked, stall).' },
        to: { type: 'array', items: { type: 'string' }, description: 'Optional explicit recipients. When given, @mentions in the body are not parsed.' },
        screenshot: { type: 'string', description: 'Optional absolute image path or screenshot caption.' },
        proofs: {
          type: 'array',
          maxItems: 20,
          description: 'What you ran yourself. A tester\'s VERIFIED needs at least one that passed.',
          items: {
            type: 'object',
            properties: {
              what: { type: 'string', description: 'What it shows, in a few words.' },
              command: { type: 'string', description: 'Exactly what was run. For a look at a window or a picture: in words, what you opened and did.' },
              output: { type: 'string', description: 'What it printed, with the result at the end; "" when it printed nothing. For a look: what you saw.' },
              log: { type: 'string', description: 'A file in this quest\'s logs folder: the output instead of output, or the picture you looked at.' },
              exit: { type: 'integer', description: 'The number it ended with: 0 is a pass.' },
              commit: { type: 'string', description: 'The commit it ran on. Default: the one your test result names.' },
              red: { type: 'boolean', description: 'true for the new test failing before the change.' },
              check: { type: 'string', enum: CHECK_NAMES, description: 'The check of the quest\'s level it is for (evidence.md).' },
              rule: { type: 'string', description: 'With check "model": the approved rule, word for word.' },
            },
            required: ['command', 'exit'],
          },
        },
        findings: {
          type: 'array',
          maxItems: 40,
          description: 'About a challenge (recipes.md). Whoever only reads: what is wrong, one entry each, [] when nothing is: what, security, shown. The coordinator: its answers: same, outcome, why, checked. Any other key is refused.',
          items: { type: 'object', properties: { what: { type: 'string', description: 'What is wrong, and where. At most 300 characters.' }, security: { type: 'boolean', description: 'true for a security problem.' }, shown: { type: 'string', description: 'The command or steps that show it failing.' }, same: { type: 'array', items: { type: 'string' }, description: 'Coordinator: the numbers of the findings this answers, all that say the same thing: ["12.1", "14.2"].' }, outcome: { type: 'string', enum: ['acted on', 'dismissed'], description: 'Coordinator.' }, why: { type: 'string', description: 'Coordinator: why it was dismissed, or what was done.' }, checked: { type: 'string', description: 'Coordinator: what you ran or read that proves it wrong. Needed to dismiss a security problem or one that was shown failing.' } } },
        },
        touches: { type: 'array', items: { type: 'string', enum: [...AREAS, 'none'] }, description: 'Tester: what the change really touches, or ["none"].' },
        gated: { type: 'array', items: { type: 'string' }, description: 'Rules in the change that Warden would ask a formal model for. None starts by itself.' },
        cases: {
          type: 'array',
          maxItems: 40,
          description: 'Tester, in a quest with side quests: the cases you tried at the commit you name, and "journey". A pass needs a proof that passed there.',
          items: { type: 'object', properties: { id: { type: 'string', description: 'As in swarm_side_quest do "show": s1.2, or journey.' }, result: { type: 'string', enum: ['pass', 'fail'] }, why: { type: 'string', description: 'What does not work.' }, step: { type: 'string', description: 'The step that has to fix it, when you know.' }, cause: { type: 'string', description: 'Only for the journey: the side quest that stopped and is why it fails.' } }, required: ['id', 'result'] },
        },
        answers: {
          type: 'array',
          maxItems: 40,
          description: 'Judge: one answer for each point of "## Eval".',
          items: { type: 'object', properties: { n: { type: 'integer' }, answer: { type: 'string', enum: ['yes', 'no', 'unclear'] }, seen: { type: 'string', description: 'What you did and what you saw.' }, commit: { type: 'string', description: 'The commit you used. Default: the one your test result names.' } }, required: ['n', 'answer', 'seen'] },
        },
      },
      required: ['swarm_id', 'from', 'text'],
      run: (args) => runAgentPost(args),
    },
    {
      name: 'swarm_read',
      desc: 'Read board posts since a sequence number and inspect live member states, rate limits, and 0-token stall status. While challengers still look, what one of them found is left out for the other agents (`withheld` counts those posts).',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        since: { type: 'integer', minimum: 0, description: 'Return posts with seq > since (default 0).' },
        seqs: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'Specific sequence numbers to fetch.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum number of recent posts returned.' },
        status: { type: 'boolean', description: 'Include live hc terminal states, rateLimit checks, and 0-token stall diagnostics (default true).' },
        reader: { type: 'string', description: 'Reader identity whose lastReadSeq pointer advances (default coordinator).' },
      },
      required: ['swarm_id'],
      run: async (args) => {
        const read = await runSwarmRead(args); // the panel reads that way too, and must not use up what the coordinator has to hear
        if (stripAt(args.reader || 'coordinator') !== 'coordinator' || !isCoordinatorProcess(read.swarmId)) return read;
        try { return { ...read, ...tellCutOff(read.swarmId) }; } catch { return read; } // damaged: versions says so
      },
    },
    {
      name: 'swarm_switch',
      desc: 'Seamlessly switch a worker, group prefix, or all workers onto another provider/model in-place, preserving terminal tab, git worktree, bypass mode, and redacted conversation checkpoint.',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        name: { type: 'string', description: 'Worker name, group prefix (e.g. "fix"), or "all".' },
        provider: { type: 'string', enum: ['auto', 'claude', 'agy', 'codex'], description: 'Target provider (or "auto" to pick next installed fallback).' },
        only_provider: { type: 'string', enum: ['claude', 'agy', 'codex'], description: 'Only switch matched members currently running on this provider.' },
        model: { type: 'string', description: 'Optional target model override.' },
        reason: { type: 'string', description: 'Why, recorded on the board and in the switch history. Needed when the approved plan has another model for this worker: the switch is then recorded as your decision.' },
        continue_now: { type: 'boolean', description: 'Resume immediately with "Continue." after handoff checkpoint (default true).' },
        abort: { type: 'boolean', description: 'Abort an active busy turn and wait for idle before switching (default false).' },
        effort: { type: 'string', enum: [...EFFORTS, 'default', 'none'], description: 'With person_post: the effort in that post, or your own pick.' },
        person_post: { type: 'integer', description: 'The number of the person\'s own post that says "switch @<name>: <maker> <model> <effort>.". name, provider, model and effort have to be exactly that; after "anyone" they are your pick. The agent switches when its turn ends, one that has not started starts so.' },
      },
      required: ['swarm_id', 'name'],
      run: (args) => runSwarmSwitch(args),
    },
    {
      name: 'swarm_kill',
      desc: 'End one worker (or "all"), guarding against uncommitted changes or unmerged commits in git worktrees unless force is true. Ending "all" cleanly completes the quest and removes its data folder.',
      props: {
        swarm_id: { type: 'string', description: 'Target swarm id.' },
        name: { type: 'string', description: 'Worker name to stop, or "all".' },
        force: { type: 'boolean', description: 'Discard uncommitted/unmerged worktree state and kill anyway.' },
        withoutRecord: { type: 'boolean', description: 'For "all", only when the person says so: close it although its plan, report, decisions and test results could not be copied to the project\'s notes. Uncommitted or unmerged work still refuses.' },
      },
      required: ['swarm_id', 'name'],
      run: (args) => runSwarmKill(args),
    },
  ];

  const toolMap = new Map(TOOLS.map((t) => [t.name, t]));

  const ONLY_READS = ['swarm_read', 'swarm_list', 'swarm_models'];
  const callTool = redrawn((name, rawArgs) => questLog.tool(name, rawArgs, () => callToolRaw(name, rawArgs)), (name, rawArgs) => (ONLY_READS.includes(name) ? null : rawArgs?.swarm_id));
  async function callToolRaw(name, rawArgs = {}) {
    const t = toolMap.get(name);
    if (!t) throw new Error(`Unknown tool "${name}"`);
    const args = rawArgs ?? {};
    if (typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object');
    for (const k of Object.keys(args)) {
      if (!(k in t.props)) throw new Error(`Unknown argument "${k}" for ${name}`);
    }
    for (const reqKey of t.required) {
      if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
        throw new Error(`Missing required argument "${reqKey}" for ${name}`);
      }
    }
    try { return await t.run(args); } catch (e) {
      // A command in the agent's own shell has the terminal id that its MCP server may lack.
      const quoted = (text) => `'${text.replace(/'/g, `'\\''`)}'`;
      if (e.unknownCaller) e.todo = `Run this in your own shell, where your terminal is known: ${quoted(path.join(appHome, 'bin', 'herdr-swarm'))} call ${name} ${quoted(JSON.stringify(args))}\nDoes that say the same? Then tell @coordinator on the board.`;
      throw e;
    }
  }

  async function handleJsonRpc(msg) {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    if (msg.id === undefined || msg.id === null) return null; // notification
    const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize': {
        const v = msg.params?.protocolVersion;
        return ok({
          protocolVersion: PROTOCOLS.includes(v) ? v : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'herdr-swarm', version: '0.1.0' },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({
          tools: TOOLS.map((t) => ({
            name: t.name,
            description: t.desc,
            inputSchema: {
              type: 'object',
              properties: t.props,
              required: t.required,
              additionalProperties: false,
            },
          })),
        });
      case 'tools/call': {
        const name = msg.params?.name;
        try {
          const data = await callTool(name, msg.params?.arguments ?? {});
          return ok({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
        } catch (err) {
          return ok({ content: [{ type: 'text', text: [err.message || String(err), err.todo].filter(Boolean).join('\n') }], isError: true });
        }
      }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  }

  async function serveMcp() {
    watchAgain();
    const look = () => { runHandOver().catch(() => {}); };
    look();
    const looking = setInterval(look, HAND_OVER_MS);
    looking.unref?.();
    for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
        continue;
      }
      const reply = await handleJsonRpc(msg);
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
    clearInterval(looking);
    if (watchdogTimer) clearInterval(watchdogTimer);
    watchdogTimer = null;
  }

  // Who reported done before post `first`, as { from, kind, text }: each member's latest post of kind done, else those that
  // say so in words. The panel shows a member that finished long ago as finished; view-state.js decides (everDone).
  function doneBefore(board, first, members = {}) {
    const said = new Map();
    for (const p of board) {
      if (!(p.seq < first) || p.kind === 'brief' || !Object.hasOwn(members, p.from)) continue;
      const text = String(p.text ?? '').slice(0, 200);
      const post = { from: p.from, kind: p.kind, text };
      const before = said.get(p.from) ?? [];
      if (p.kind === 'done') said.set(p.from, [post]);
      else if (before[0]?.kind !== 'done' && /\b(done|finished|VERIFIED)\b/i.test(text)) said.set(p.from, [...before, post].slice(-20));
    }
    return [...said.values()].flat();
  }

  /** `selected.hallView`: what the Hall shows of side quests and Pause (hallView in side-quests.mjs), { error } in words for the person, or null when there is neither. */
  async function hallNow(id, members) {
    const terminals = await listHcTerminals();
    const live = aliveIn(id, terminals);
    try {
      const lists = readLists(appHome, id);
      if (!lists && !sq.pausedBy(readRun(appHome, id).pause)) return null;
      return sq.hallView(lists, {
        ...nowOf(id, { terminals, free: lists ? await freeMemory() : null }),
        agents: agentsNow(id, terminals),
        live,
        needs: Object.entries(members).filter(([, m]) => m && m.status !== 'killed' && (m.dialog || m.liveStatus === 'blocked')).map(([name]) => name),
      });
    } catch (e) {
      let shown = {}; // a pause is shown also when the lists cannot be
      try { shown = sq.hallView(null, { pause: readRun(appHome, id).pause, agents: agentsNow(id, terminals, { anyway: true }), live }); } catch {}
      return { error: e.todo ? e.message : 'The side quests cannot be shown just now. No work is lost.', ...shown };
    }
  }

  // The panel stops this process at 8 s, so a line is written while it is still running: what it waits for, and how
  // late this timer itself fired (a computer that stands still has nothing in flight to blame).
  async function runStudioSnapshot(args = {}) {
    const t0 = Date.now();
    const startedIn = Math.round(process.uptime() * 1000);
    const phases = {};
    const line = () => ({ ms: Date.now() - t0, startedIn, phases, waitingFor: [...inFlight.values()].map((x) => ({ cmd: x.cmd, ms: Date.now() - x.at })) });
    const timer = setTimeout(() => questLog.log('studio.slow', { ...line(), late: Date.now() - t0 - slowMs }), slowMs);
    timer.unref?.();
    try {
      return await studioSnapshot(args, (name) => { phases[name] = Date.now() - t0; });
    } finally {
      clearTimeout(timer);
      if (Date.now() - t0 >= slowMs) questLog.log('studio.slow', { ...line(), done: true });
    }
  }

  /** The newest open question about a design, for the panel's "Approve design", or null: also when the plan is approved. */
  function designAsked(id, plan) {
    const q = beforeApproval(plan) ? decisionsOf(readPosts(appHome, id)).open.findLast((x) => x.design) : null;
    return q ? { title: q.design.title, board: q.design.board, canvas: q.design.canvas, picture: q.design.picture, question: q.seq } : null;
  }

  /**
   * For the panel, what no other part of the snapshot says: { version, steps, lines, waiting, designReady }. What it is exactly
   * stands in the README. A plan or a list that cannot be read now gives { error }, and the rest of the panel goes on.
   */
  function planNowOf(id, saved, members) {
    try {
      const { plan } = draftOf(id, saved);
      const run = readRun(appHome, id);
      const lists = readLists(appHome, id, saved);
      const steps = planFileSteps(saved);
      const tests = testsOf(saved);
      const agents = withSwitches(plan).agents ?? {};
      const team = teamNow(id, saved);
      const alive = (n) => members[n]?.status !== 'killed';
      const asked = team?.asks ? Object.keys(members).filter((n) => alive(n) && (!team.asks.first || members[n].briefSeq > team.asks.seq)) : [];
      const silent = [...(team?.owing ?? []), ...(team?.excused ?? []).map((e) => e.name)];
      const inLane = (s) => { const { checker, prover } = lists?.tasks.find((t) => String(t.id) === s.id)?.lanes ?? {}; return [checker?.agent, prover?.agent].filter(Boolean); };
      return {
        version: team?.newest ? { n: team.newest.n, asks: team.asks.n, asked, read: asked.filter((n) => !silent.includes(n)) } : null,
        steps: steps.map((s) => ({
          id: s.id,
          after: [...new Set(s.after.map((a) => stepFor(steps, { step: a })?.id).filter(Boolean))],
          builders: plan.building?.find((b) => b.id === s.id)?.owners ?? [],
          testers: tests ? Object.keys(tests).filter((n) => tests[n].includes(s.id)) : inLane(s),
        })),
        lines: Object.fromEntries(Object.entries(agents).map(([n, { role, provider, model, effort, post, why, anyone }]) => [n, { role, provider, model, effort, by: !post ? 'plan' : anyone ? 'coordinator' : 'person', ...(post ? { post } : {}), ...(post && why ? { why } : {}) }])),
        waiting: switchesOf(run).waiting.map(({ name, line, to, post, why, at, told, job }) => ({ name, line, to, post, ...(why ? { why } : {}), at, reason: told ? 'quota' : sq.pausedBy(run.pause) ? 'paused' : job ? 'job' : 'turn' })),
        designReady: designAsked(id, saved),
      };
    } catch (e) { return { error: e.message }; }
  }

  // ---- The drawing of who does what (lib/diagram.mjs) ----

  const drawingDir = (id) => path.join(swarmDir(appHome, id), 'drawing');

  /**
   * Makes the drawing from the plan and the agents as they are now. Returns { canvas }, the folder Atelier opens. hc is
   * asked first; then the quest is read and the files are written with nothing in between, under a lock of the drawing's own,
   * so that the drawing written last is the one read last.
   */
  async function diagram(id) {
    if (!readPlan(appHome, id)) throw new Error(`No quest ${id}.`);
    const terminals = await listHcTerminals();
    // A chat that came back in another terminal is found as everywhere else. Before the drawing's lock: this can save.
    for (const [name, m] of Object.entries(readMembers(appHome, id)?.members ?? {})) {
      if (m && m.status !== 'killed' && terminals.length) resolveRecordTerminal(id, readMembers(appHome, id), name, terminals);
    }
    return withSwarmLock(appHome, drawingLock(id), () => drawNow(id, terminals), { waitMs: 2_000 });
  }

  const drawNow = (id, terminals) => ({ canvas: writeDrawing(drawingDir(id), drawingNow(id, terminals)) });

  /** For the panel: the drawing's rows. It says nothing of who is at work, so hc is not asked. A fault costs the table only. */
  function tableNow(id, planNow) {
    try { return tableOf(drawingNow(id, [], planNow)); } catch (e) { return { error: e.message }; }
  }

  /** What the drawing and the panel's table both say. */
  function drawingNow(id, terminals, planNow = null) {
    const plan = readPlan(appHome, id);
    const { members = {}, coordinator } = readMembers(appHome, id) ?? {};
    const live = liveMapFrom(terminals);
    const posts = readPosts(appHome, id);
    let lists = null, draft = plan, steps = [];
    try { lists = readLists(appHome, id, plan); } catch {}
    try { draft = draftOf(id, plan).plan; steps = planFileSteps(plan); } catch {} // planNowOf says what cannot be read
    /** It posted that it cannot go on, and nobody has written to it since. */
    const asks = (name, m) => {
      const last = posts.findLast((p) => p.from === name && p.seq > (m.briefSeq ?? 0));
      return last?.kind === 'blocked' && !posts.some((p) => p.seq > last.seq && p.from !== 'watchdog' && p.to.includes(name));
    };
    const finished = (name, m) => {
      // With a lane the lists decide, and whoever has read before the approval still answers the plan.
      if ((m.lane && lists) || (m.status !== 'killed' && beforeApproval(plan))) return Boolean(finishedWhy(name, m, posts, lists, plan));
      // One more post undoes no done post. A "blocked" one does.
      return posts.findLast((p) => p.from === name && p.seq > (m.briefSeq ?? 0) && ['done', 'blocked'].includes(p.kind))?.kind === 'done';
    };
    const stateOf = (name, m) => {
      if (m.status === 'killed') return finished(name, m) ? 'done' : 'stopped';
      const t = takenBy(terminals, live, m.terminal, m) ? undefined : live[m.terminal];
      if (isLiveTerm(t) && t.status === 'blocked') return 'blocked';
      if (isLiveTerm(t) && ['working', 'starting'].includes(t.status)) return 'working';
      if (finished(name, m)) return 'done';
      if (terminals.length && !isLiveTerm(t)) return 'stopped'; // hc that says nothing stops nobody
      return asks(name, m) ? 'blocked' : 'resting';
    };
    return drawingOf({
      planNow: planNow ?? planNowOf(id, plan, members), steps, lists, coordinator,
      reasons: Object.fromEntries(Object.entries(draft.agents ?? {}).map(([name, line]) => [name, line.reason])),
      members: Object.entries(members).filter(([, m]) => m).map(([name, m]) => ({ name, role: m.role, provider: m.provider, model: m.model, effort: m.effort, state: stateOf(name, m), ...(m.status === 'killed' ? { ended: true, step: m.step, brief: m.briefSeq ?? 0 } : {}) })),
    });
  }

  /** Makes the drawing anew, when somebody has asked for one. Nothing it hangs on may fail because of it. */
  async function redraw(id) {
    try {
      if (fs.existsSync(path.join(drawingDir(id), 'canvas.json'))) await diagram(id);
    } catch (e) { questLog.log('status', { swarmId: id, why: 'drawing', error: e.message }); }
  }
  /** `run`, and then the drawing of the quest it was about. */
  function redrawn(run, idOf = (id) => id) {
    return async (...args) => {
      try { return await run(...args); } finally { if (idOf(...args)) await redraw(idOf(...args)); }
    };
  }

  async function studioSnapshot(args, mark) {
    const provs = await detectAvailableProviders();
    const availableProviders = ['claude', 'agy', 'codex'].filter((p) => provs[p]?.available);
    mark('providers');
    const herdrSwarms = listSwarms(appHome, {}).map((s) => ({
      ...s,
      source: 'herdr-swarm',
      readOnly: false,
    }));
    mark('list');
    const nativeSwarms = readNativeAgySwarms({});
    mark('native');
    const allSwarms = [
      ...herdrSwarms,
      ...nativeSwarms.map((n) => ({
        swarmId: n.swarmId,
        title: n.title,
        goal: n.goal,
        cwd: n.cwd,
        updatedAt: n.updatedAt,
        activeCount: n.activeCount,
        totalCount: n.totalCount,
        source: 'agy-native',
        readOnly: true,
      })),
    ].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

    let chosenId = args.swarm_id ? String(args.swarm_id) : null;
    // A chat's panel shows that chat's swarm: the one it coordinates (or works in), else the one for its folder.
    // No "newest active swarm anywhere" fallback when the panel knows where it is, or every chat would show the same swarm.
    const scoped = Boolean(args.terminal || args.cwd);
    if (!chosenId && args.terminal) {
      const mine = new Set(String(args.terminal).split(',').filter(Boolean));
      const hit = herdrSwarms.find((s) => {
        const { plan, membersData: mem } = lookAt(appHome, s.swarmId);
        return [plan?.coordinator?.terminal, mem?.coordinator?.terminal, ...Object.values(mem?.members ?? {}).map((m) => m?.terminal)].some((t) => t && mine.has(t));
      });
      chosenId = hit?.swarmId ?? null;
      if (!chosenId) {
        // A chat re-hosted under a new terminal still finds its Quest through its session file or chat id.
        const ids = [...mine].map((t) => chatIdentity({ terminal: t }));
        const sessions = new Set(ids.map((i) => i.sessionFile).filter(Boolean));
        const chats = new Set(ids.map((i) => i.chatId).filter(Boolean));
        const same = (r) => r && ((r.sessionFile && sessions.has(r.sessionFile)) || (r.chatId && chats.has(r.chatId)));
        if (sessions.size || chats.size) {
          chosenId = herdrSwarms.find((s) => {
            const { membersData: mem } = lookAt(appHome, s.swarmId);
            return same(mem?.coordinator) || Object.values(mem?.members ?? {}).some(same);
          })?.swarmId ?? null;
        }
      }
    }
    if (!chosenId && args.cwd) {
      // The chat's folder lies inside the swarm's folder (never the other way round, or a chat in ~ would match everything).
      const resolvedCwd = path.resolve(String(args.cwd));
      const matches = allSwarms.filter((s) => s.cwd && path.resolve(s.cwd) !== os.homedir() && (resolvedCwd === path.resolve(s.cwd) || resolvedCwd.startsWith(path.resolve(s.cwd) + path.sep)));
      chosenId = (matches.find((s) => s.activeCount > 0) ?? matches[0])?.swarmId ?? null;
    }
    if (!chosenId && !scoped) {
      chosenId = allSwarms.find((s) => s.activeCount > 0)?.swarmId ?? allSwarms[0]?.swarmId ?? null;
    }

    mark('choose');
    let selected = null;
    if (chosenId) {
      const nativeHit = nativeSwarms.find((n) => n.swarmId === chosenId);
      if (nativeHit) {
        selected = {
          swarmId: nativeHit.swarmId,
          source: 'agy-native',
          readOnly: true,
          canPost: true,
          plan: nativeHit.plan,
          members: nativeHit.members,
          posts: nativeHit.posts,
          stall: null,
          rateLimited: [],
          failoverSuggestions: [],
        };
      } else {
        try {
          const readRes = await runSwarmRead({ swarm_id: chosenId, since: 0, limit: 120, status: true });
          mark('read');
          const plan = readPlan(appHome, chosenId) || {};
          const membersData = readMembers(appHome, chosenId) || { members: {} };
          selected = {
            swarmId: chosenId,
            source: 'herdr-swarm',
            readOnly: false,
            plan,
            // Real plans keep the coordinator's terminal in members.json (the resolver rebinds it when the chat moves).
            coordinatorTerminal: membersData.coordinator?.terminal ?? plan.coordinatorTerminal ?? null,
            members: readRes.members ?? readRes.status?.members ?? membersData.members ?? {},
            posts: readRes.posts ?? [],
            stall: readRes.stall ?? readRes.status?.stall ?? null,
            rateLimited: readRes.status?.rateLimited ?? [],
            failoverSuggestions: readRes.status?.failoverSuggestions ?? [],
          };
          const board = readPosts(appHome, chosenId);
          // A question waits for the person however many posts came after it. Beside the posts: what counts from the first of them must not see it.
          const waiting = new Set(decisionsOf(board).open.map((q) => q.seq));
          const openQuestions = board.filter((p) => waiting.has(p.seq) && p.seq < (selected.posts[0]?.seq ?? Infinity));
          if (openQuestions.length) selected.openQuestions = openQuestions;
          const earlierDone = doneBefore(board, selected.posts[0]?.seq ?? Infinity, membersData.members);
          if (earlierDone.length) selected.earlierDone = earlierDone;
          const hallView = await hallNow(chosenId, selected.members);
          if (hallView) selected.hallView = hallView;
          mark('hall');
          selected.planNow = planNowOf(chosenId, plan, membersData.members);
          selected.whoDoesWhat = tableNow(chosenId, selected.planNow);
          const planSteps = planStepsOf(plan, membersData.members, board);
          if (planSteps) {
            selected.planSteps = planSteps;
            // Done proof older than the posts window still counts for a step, and so does its stop.
            const first = selected.posts[0]?.seq ?? Infinity;
            const doers = new Set(planSteps.flatMap((s) => s.workers));
            const earlier = board.filter((p) => p.seq < first && ((doers.has(p.from) && p.kind !== 'brief') || p.decision?.kind === 'stopped'));
            if (earlier.length) selected.earlierPosts = earlier;
          }
        } catch {
          selected = null;
        }
      }
    }

    return {
      ok: true,
      availableProviders,
      defaultFailoverOrder: DEFAULT_FAILOVER_ORDER,
      swarms: allSwarms,
      selected,
    };
  }

  return {
    TOOLS,
    questLog,
    callTool,
    handleJsonRpc,
    serveMcp,
    runStudioSnapshot,
    answerChatDialog,
    mergeWorker,
    approve: redrawn(runSwarmApprove),
    pause: redrawn(runPause),
    personPost: redrawn(runPersonPost),
    diagram,
    keepRecord,
    design: runSwarmDesign,
    runWatchdogTick,
    tick: runHandOver,
    touchWatchdog,
    watchAgain,
    stopWatchdog() {
      watchedSwarms.clear();
      stopWatchdogIfEmpty();
    },
  };
}

const USAGE = `herdr-swarm: cross-provider Swarm MCP server and CLI over Herdr hc + herdr-chat-subagent.

Usage:
  herdr-swarm mcp                      Start stdio JSON-RPC 2.0 MCP server
  herdr-swarm call --list              List MCP tool names and descriptions
  herdr-swarm call <tool> ['<json>']   Invoke one tool directly and print JSON
  herdr-swarm approve <swarm_id> [--sha <sha256>]
                                       Approve the plan waiting at the Council (the person only; not an MCP tool, refused in an
                                       agent's terminal). --sha: the plan text on screen, refused when another one was proposed since
  herdr-swarm pause <swarm_id> [side quest]
  herdr-swarm resume <swarm_id> [side quest] [--seen you|quota]
                                       Pause or resume the whole quest, or one side quest by id or name (the person only; not an MCP
                                       tool, refused in an agent's terminal). --seen: which pause was on the screen
  herdr-swarm post-person <swarm_id> [--to <names>] <text>
                                   Post what the person typed in the Quest panel (wakes the coordinator; not an MCP tool).
                                   --to map,risk: these receive it, and the names in the text wake nobody
  herdr-swarm design <swarm_id> ask --canvas <folder> --board <name> [--title <t>] [--png <file>]
  herdr-swarm design <swarm_id> add --canvas <folder> --board <name> [--title <t>] [--png <file>] [--person-post <n>]
                                       Record an approved design (frozen sha and snapshot); remove <slug> drops it (not an MCP tool)
  herdr-swarm models                   Show available providers & claude/agy/codex models
  herdr-swarm list                     List swarms under $HERDR_APP_HOME
  herdr-swarm diagram <swarm_id>       Draw who does what and print where: an Atelier canvas in the quest's folder
  herdr-swarm status <swarm_id>        Inspect swarm status, rate limits, and stall diagnostics
  herdr-swarm read <swarm_id> [since]  Read board posts since sequence number
  herdr-swarm switch <swarm_id> <name|all> [provider|auto] [model] [reason]  Switch worker(s) seamlessly to another provider/model
  herdr-swarm logs [swarm_id] [--tail N] [--follow] [--json]  Show the local quest debug log (see swarm/README.md)
  herdr-swarm studio [swarm_id] [cwd]  Print combined JSON snapshot for the Swarm Studio UI
`;

/** The server as the person's Herdr runs it: tests make their own. */
const realServer = () => createServer({ chatReady: { forMs: 30_000, everyMs: 200 } });

async function runCli(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }
  const srv = realServer();
  if (cmd === 'mcp') {
    await srv.serveMcp();
    return 0;
  }
  if (cmd === 'call') {
    if (argv[1] === '--list') {
      for (const t of srv.TOOLS) {
        console.log(`${t.name.padEnd(16)} ${t.desc}`);
      }
      return 0;
    }
    const name = argv[1];
    if (!name) throw new Error('usage: herdr-swarm call <tool> [json]');
    const args = argv[2] ? JSON.parse(argv[2]) : {};
    try {
      const data = await srv.callTool(name, args);
      console.log(JSON.stringify({ ok: true, data }, null, 2));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e), null, 2));
      return 1;
    }
  }
  if (cmd === 'diagram') {
    if (!argv[1]) throw new Error('usage: herdr-swarm diagram <swarm_id>');
    try {
      console.log(JSON.stringify({ ok: true, data: await srv.diagram(argv[1]) }, null, 2));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e), null, 2));
      return 1;
    }
  }
  if (cmd === 'approve') {
    // The Quest panel's Approve and run. Not an MCP tool: agents cannot approve.
    try {
      const [, id, flag, sha = '', ...more] = argv;
      if (!id || (flag !== undefined && flag !== '--sha') || more.length) throw new Error('usage: herdr-swarm approve <swarm_id> [--sha <sha256 of the plan text on screen>]');
      console.log(JSON.stringify({ ok: true, data: await srv.approve(id, { terminal: process.env.HC_TERMINAL_ID, ...(flag ? { sha } : {}) }) }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'pause' || cmd === 'resume') {
    // The Quest panel's Pause and Resume. Not an MCP tool: agents cannot pause or resume.
    try {
      const [, id, ...rest] = argv;
      const at = rest.indexOf('--seen');
      const [, seen = ''] = at < 0 ? [null, undefined] : rest.splice(at, 2);
      const sideQuest = rest.join(' ').trim() || null;
      if (!id || id.startsWith('--') || sideQuest?.startsWith('--') || (at >= 0 && cmd === 'pause')) throw new Error(`usage: herdr-swarm ${cmd} <swarm_id> [side quest]${cmd === 'resume' ? ' [--seen you|quota]' : ''}`);
      console.log(JSON.stringify({ ok: true, data: await srv.pause(id, { sideQuest, resume: cmd === 'resume', ...(at >= 0 ? { seen } : {}), terminal: process.env.HC_TERMINAL_ID }) }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'post-person') {
    // The Quest panel's message box. Not an MCP tool: agents cannot post as the person.
    try {
      const to = argv[2] === '--to' ? String(argv[3] ?? '').split(',').map((n) => n.trim()).filter(Boolean) : undefined;
      const text = argv.slice(to ? 4 : 2).join(' ').trim();
      if (!argv[1] || !text) throw new Error('usage: herdr-swarm post-person <swarm_id> [--to <names>] <text>');
      const r = await srv.personPost(argv[1], text, { terminal: process.env.HC_TERMINAL_ID, to });
      console.log(JSON.stringify({ ok: true, data: { seq: r.seq, mentions: r.mentions, delivered: r.delivered } }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'design') {
    // Records or removes an approved design in the quest folder. Not an MCP tool.
    try {
      if (!argv[1] || !argv[2]) throw new Error('usage: herdr-swarm design <swarm_id> ask|add|remove ...');
      console.log(JSON.stringify({ ok: true, data: srv.design(argv[1], argv[2], argv.slice(3)) }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'merge-worker') {
    // The Studio panel's "Merge its work".
    try {
      if (!argv[1] || !argv[2]) throw new Error('usage: herdr-swarm merge-worker <swarm> <name>');
      const data = await srv.mergeWorker(argv[1], argv[2]);
      console.log(JSON.stringify({ ok: true, data }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'answer-dialog') {
    // The Studio panel's Allow / Deny buttons: answers a worker's open approval, like the card in its own chat.
    try {
      const [chatId, dialogId, choiceId] = [argv[1], argv[2], argv[3]];
      if (!chatId || !dialogId || !choiceId) throw new Error('usage: herdr-swarm answer-dialog <chat> <dialog> <choice> [message]');
      await srv.answerChatDialog(chatId, dialogId, choiceId, argv.slice(4).join(' ').trim() || null);
      console.log(JSON.stringify({ ok: true, data: { answered: true } }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'archive-finished') {
    // Moves swarms whose workers are all killed into data/herdr-swarm/archive/ (nothing is deleted; move one back to restore it).
    try {
      const appHome = defaultAppHome();
      const base = path.join(path.resolve(appHome), 'data', 'herdr-swarm');
      const archive = path.join(base, 'archive');
      const moved = [];
      const records = [];
      const left = [];
      const srv = realServer();
      for (const s of listSwarms(appHome, {})) {
        if (s.activeCount > 0 || s.totalCount === 0) continue;
        try { records.push((await srv.keepRecord(s.swarmId))?.dir ?? null); } catch (e) { left.push(e); e.message = `${s.swarmId} stays: ${e.message}`; continue; }
        fs.mkdirSync(archive, { recursive: true });
        withSwarmLock(appHome, s.swarmId, () => fs.renameSync(path.join(base, s.swarmId), path.join(archive, s.swarmId)));
        moved.push(s.swarmId);
      }
      if (left.length) throw Object.assign(new Error(left.map((e) => e.message).join('\n')), { noRecord: left.some((e) => e.noRecord), todo: left.map((e) => e.todo).filter(Boolean).join('\n') });
      console.log(JSON.stringify({ ok: true, data: { archived: moved, records } }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'prune-subsessions') {
    // Closes idle agent chats that "Open chat" started for native agy swarm members (agy-<id>-<member>, never run a turn).
    // The agy conversation stays on disk, so "Open chat" brings it back.
    try {
      const ls = await new Promise((resolve, reject) => execFile('hc', ['ls'], { timeout: 10000 }, (e, so) => (e ? reject(e) : resolve(so))));
      const terms = JSON.parse(ls).terminals || [];
      const closed = [];
      for (const t of terms) {
        if (!/^agy-[0-9a-f]{8}-/.test(t.name || '') || t.status !== 'idle' || (t.turn ?? 0) > 0) continue;
        await new Promise((resolve) => execFile('hc', ['kill', t.name], { timeout: 10000 }, () => resolve()));
        closed.push(t.name);
      }
      console.log(JSON.stringify({ ok: true, data: { closed } }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'post-native') {
    // The Studio panel's composer: the only writer that labels a native board post as the person ("user").
    const text = argv.slice(2).join(' ').trim();
    try {
      if (!argv[1] || !text) throw new Error('usage: herdr-swarm post-native <agy:id> <text>');
      const entry = postNativeAgyBoard({ swarmId: argv[1], text, from: 'user' });
      console.log(JSON.stringify({ ok: true, data: { seq: entry.seq } }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'open-native-chat') {
    // Starts a herdr-chat host (agy provider) on a native swarm member's conversation, as an hc terminal named agy-<swarm>-<member>.
    try {
      const [swarmId, member] = [argv[1], argv[2]];
      if (!swarmId || !member) throw new Error('usage: herdr-swarm open-native-chat <agy:id> <member>');
      const { conversationId, cwd } = nativeAgyConversation({ swarmId, member });
      const tpl = fs.readFileSync(path.join(os.homedir(), '.config', 'herdr-core', 'templates', 'agy-chat.md'), 'utf8');
      const cmdLine = /^command:\s*'?([^'\n]+?)'?\s+--provider agy\s*$/m.exec(tpl)?.[1];
      if (!cmdLine) throw new Error('agy-chat template not found; install herdr-chat first');
      const name = `agy-${String(swarmId).slice(4, 12)}-${member}`;
      const session = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations', `${conversationId}.db`);
      const hcArgs = ['run', '--bg', '--name', name, '--', cmdLine, '--provider', 'agy', '--session', session, ...(cwd ? ['--cwd', cwd] : [])];
      // Already open (a second click): reuse the live terminal instead of failing on its name.
      const live = await new Promise((resolve) => execFile('hc', ['get', name], { timeout: 8000 }, (e, so) => {
        try { resolve(!e && JSON.parse(so).state === 'live'); } catch { resolve(false); }
      }));
      if (live) {
        console.log(JSON.stringify({ ok: true, data: { terminal: name, reused: true } }));
        return 0;
      }
      const out = await new Promise((resolve, reject) => execFile('hc', hcArgs, { timeout: 20000 }, (e, so, se) => (e ? reject(new Error((() => { const t = String(se || so || e.message); try { const j = JSON.parse(t); return j.error?.message || t; } catch { return t.split('\n')[0]; } })())) : resolve(so))));
      console.log(JSON.stringify({ ok: true, data: { terminal: name, hc: String(out).trim().slice(0, 200) } }));
      return 0;
    } catch (e) {
      console.log(JSON.stringify(failure(e)));
      return 1;
    }
  }
  if (cmd === 'models') {
    console.log(JSON.stringify(await srv.callTool('swarm_models', {}), null, 2));
    return 0;
  }
  if (cmd === 'list') {
    console.log(JSON.stringify(await srv.callTool('swarm_list', {}), null, 2));
    return 0;
  }
  if (cmd === 'status') {
    if (!argv[1]) throw new Error('usage: herdr-swarm status <swarm_id>');
    console.log(JSON.stringify(await srv.callTool('swarm_read', { swarm_id: argv[1], status: true }), null, 2));
    return 0;
  }
  if (cmd === 'read') {
    if (!argv[1]) throw new Error('usage: herdr-swarm read <swarm_id> [since]');
    const since = argv[2] ? Number(argv[2]) : 0;
    console.log(JSON.stringify(await srv.callTool('swarm_read', { swarm_id: argv[1], since, status: false }), null, 2));
    return 0;
  }
  if (cmd === 'switch') {
    if (!argv[1] || !argv[2]) throw new Error('usage: herdr-swarm switch <swarm_id> <name|all> [provider|auto] [model] [reason]');
    const payload = {
      swarm_id: argv[1],
      name: argv[2],
      provider: argv[3] || 'auto',
      ...(argv[4] ? { model: argv[4] } : {}),
      reason: argv[5] || 'Switched by hand, from the command line',
    };
    console.log(JSON.stringify(await srv.callTool('swarm_switch', payload), null, 2));
    return 0;
  }
  if (cmd === 'logs') {
    const rest = argv.slice(1);
    const flagVal = (f) => { const i = rest.indexOf(f); return i < 0 ? null : rest.splice(i, 2)[1]; };
    const tailArg = flagVal('--tail');
    const tail = tailArg === null ? 200 : Number(tailArg);
    if (!Number.isInteger(tail) || tail < 0) throw new Error('usage: herdr-swarm logs [swarm_id] [--tail N] [--follow] [--json]');
    const follow = rest.includes('--follow') && rest.splice(rest.indexOf('--follow'), 1).length > 0;
    const json = rest.includes('--json') && rest.splice(rest.indexOf('--json'), 1).length > 0;
    const swarmId = rest[0] ? assertValidSwarmId(rest[0]) : undefined;
    const show = (l) => console.log(json ? JSON.stringify(parseQuestLine(l)) : l);
    const lines = readQuestLog(defaultAppHome(), { swarmId, tail });
    if (!lines.length && !follow) {
      process.stderr.write(`No quest log yet: ${srv.questLog.file}\nSwitch it on: mkdir -p ~/.config/herdr-app/data/devlog && touch ~/.config/herdr-app/data/devlog/on (or HERDR_QUEST_LOG=1), then reload.\n`);
    }
    lines.forEach(show);
    if (follow) {
      followQuestLog(defaultAppHome(), { swarmId }, (ls) => ls.forEach(show));
      await new Promise(() => {});
    }
    return 0;
  }
  if (cmd === 'studio') {
    const swarmId = argv[1] && argv[1] !== '-' ? argv[1] : null;
    const cwd = argv[2] && argv[2] !== '-' ? argv[2] : null;
    const terminal = argv[3] && argv[3] !== '-' ? argv[3] : null;
    console.log(JSON.stringify(await srv.runStudioSnapshot({ swarm_id: swarmId, cwd, terminal }), null, 2));
    return 0;
  }
  throw new Error(`Unknown command "${cmd}". Run herdr-swarm --help.`);
}

const isDirect = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isDirect) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`herdr-swarm: ${err.message}\n`);
      process.exitCode = 1;
    },
  );
}
