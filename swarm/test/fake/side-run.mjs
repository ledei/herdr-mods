// What the tests of side quests share: a quest in a temporary home with a real git repo and made-up terminals, and stand-in agents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from '../../bin/herdr-swarm.mjs';
import { readLists, readMembers, readPlan, readPosts, readRun } from '../../lib/store.mjs';

export const BIN = path.resolve(import.meta.dirname, '../../bin/herdr-swarm.mjs');
const FAKE = import.meta.dirname;
export const PROVEN = { proofs: [{ command: 'npm test', output: '5 pass, 0 fail', exit: 0 }], touches: ['none'] };
export const stepText = ({ id, owner = 'build', owns = `src/p${id}/`, after }) => `### Step ${id}: part-${id}\n- owner: ${owner}\n- owns: ${owns}\n- done: tests pass\n${after ? `- after: ${after}\n` : ''}\n`;
export const AGENTS = ['size: large', 'build (builder): claude opus high, because it builds', 'check (verifier): claude opus high, because it finds what others miss', 'read (researcher): claude sonnet low, because it only reads'];
/** A plan that passes the check. `quests`: [{ name, coordinator, steps, after, cases }]. */
export function planText({ steps = [{ id: 1 }, { id: 2 }], quests = null, kind = 'one goal', level = 'Quick', limit = null } = {}) {
  const side = (q) => [`- ${q.name}`, q.coordinator && `  - coordinator: ${q.coordinator}`, `  - steps: ${q.steps}`, q.after && `  - after: ${q.after}`, ...(q.cases ?? ['it works']).map((c) => `  - case: ${c}`)].filter(Boolean).join('\n');
  return ['# Plan', '',
    steps.map(stepText).join(''),
    ...(quests ? [`## Side quests\n- kind: ${kind}\n${kind === 'one goal' ? '- journey: sign in and see everything\n' : ''}${quests.map(side).join('\n')}\n`] : []),
    ...(limit ? [`## Quota limit\n- ${limit}\n`] : []),
    '## Done when\n- `npm test` ends with 0 failures\n',
    `## Agents\n${[...AGENTS, ...(quests ?? []).filter((q) => q.coordinator).map((q) => `${q.coordinator} (coordinator): claude opus high, because it runs "${q.name}"`)].map((a) => `- ${a}`).join('\n')}\n`,
    `## Proof\n- Level: ${level}\n- Touches: none\n\n## Eval\n1. It works.\n`].join('\n');
}
/**
 * A quest in a temporary home with a real git repo. Inside this process `hc` is made up; `cli` runs the real command
 * line in a process of its own, with the scripts in test/fake. Both see the same terminals: files in `hcDir`.
 */
export function setup(plan = {}, { platform = 'linux', now = undefined } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'side-run-')));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  const s = { tmp, appHome: path.join(tmp, 'app'), cwd: path.join(tmp, 'repo'), hcDir: path.join(tmp, 'hc'), planFile: path.join(tmp, 'plan-of-the-quest.md'), free: 80 };
  for (const dir of [s.appHome, s.cwd, s.hcDir]) fs.mkdirSync(dir);
  s.git = (...args) => execFileSync('git', ['-C', s.cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  s.commit = (dir, files, message = 'work') => {
    for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); }
    execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', message], { stdio: 'ignore' });
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  };
  s.git('init', '-q', '-b', 'main');
  s.commit(s.cwd, { 'readme.md': 'x\n' }, 'start');
  s.env = { HOME: tmp, PATH: `${FAKE}:/usr/bin:/bin`, HC_DIR: s.hcDir, HERDR_APP_HOME: s.appHome, HERDR_CHAT_HOST: path.join(FAKE, 'host'), NOVA_WORKTREES_FILE: path.join(tmp, 'wt.md'), NOVA_PROJECTS_DIR: path.join(tmp, 'projects'), GIT_CONFIG_GLOBAL: '/dev/null', NODE_NO_WARNINGS: '1' };
  const run = (file, args, opts = {}) => new Promise((resolve, reject) => execFile(file, args, { cwd: opts.cwd, env: { ...process.env, ...s.env }, maxBuffer: 1 << 26 }, (e, stdout, stderr) => (e && !opts.allowFail ? reject(new Error(stderr || e.message)) : resolve({ code: e ? e.code ?? 124 : 0, stdout, stderr }))));
  s.hooks = {};
  s.calls = [];
  const exec = async (file, args, opts) => {
    s.calls.push([path.basename(file), ...args]);
    const instead = await s.hooks[`${path.basename(file)} ${args[0]}`]?.(args); // what a hook returns is the answer
    if (instead) return instead;
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: `System-wide memory free percentage: ${s.free}%\n`, stderr: '' };
    return run(file, args, opts);
  };
  s.make = (terminal, more = {}) => createServer({ appHome: s.appHome, exec, platform, watchdogMs: 0, earlyPassMs: [], parentCommand: () => '', ...(now ? { now } : {}), env: { ...s.env, HC_TERMINAL_ID: terminal }, ...more });
  s.terminal = (address, more = {}) => fs.writeFileSync(path.join(s.hcDir, `${address}.json`), JSON.stringify({ address, state: 'live', status: 'idle', labels: {}, ...more }));
  s.status = (name, status) => { const file = path.join(s.hcDir, `${s.members()[name].terminal}.json`); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), status })); };
  /** Its terminal ended, for one of the reasons hc gives. */
  s.end = (name, reason) => { const file = path.join(s.hcDir, `${name === 'coordinator' ? 't1' : s.members()[name].terminal}.json`); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), state: 'finished', status: null, reason })); };
  s.die = (name) => fs.rmSync(path.join(s.hcDir, `${name === 'coordinator' ? 't1' : s.members()[name].terminal}.json`));
  s.terminal('t1');
  s.srv = s.make('t1');
  s.write = (p) => fs.writeFileSync(s.planFile, typeof p === 'string' ? p : planText(p));
  s.write(plan);
  s.as = (name) => (name === 'coordinator' ? s.srv : s.make(s.members()[name].terminal));
  s.call = (tool, args = {}, by = 'coordinator') => s.as(by).callTool(tool, { swarm_id: s.id, ...args });
  s.side = (what, args = {}, by = 'coordinator') => s.call('swarm_side_quest', { do: what, ...args }, by);
  s.start = async (args = {}) => { s.id = (await s.srv.callTool('swarm_plan', { title: 'Q', cwd: s.cwd, coordinator_terminal: 't1', plan_file: s.planFile, ...args })).swarmId; return s; };
  s.approve = async (args) => {
    await s.start(args);
    const r = await s.call('swarm_propose');
    assert.deepEqual(r.failures ?? [], []);
    await s.srv.approve(s.id);
    return s;
  };
  s.add = (name, args = {}, by) => s.call('swarm_add', { name, brief: `do it, ${name}`, task: 't', ...args }, by);
  s.post = (from, text, args = {}) => s.call('swarm_post', { from, to: ['coordinator'], text, kind: 'done', ...args }, from);
  s.cli = (args, env = {}) => new Promise((resolve) => execFile(process.execPath, [BIN, ...args], { env: { ...s.env, ...env } }, (e, stdout, stderr) => {
    let out; try { out = JSON.parse(stdout); } catch { out = { ok: false, error: stderr || stdout }; }
    resolve({ code: e?.code ?? 0, ...out });
  }));
  /** From here on every tool runs in a process of its own, as in an agent's terminal. */
  s.processes = () => {
    s.call = async (tool, args = {}, by = 'coordinator') => {
      const r = await s.cli(['call', tool, JSON.stringify({ swarm_id: s.id, ...args })], { HC_TERMINAL_ID: by === 'coordinator' ? 't1' : s.members()[by].terminal });
      if (!r.ok) throw new Error(r.error);
      return r.data;
    };
  };
  s.plan = () => readPlan(s.appHome, s.id);
  s.members = () => readMembers(s.appHome, s.id).members;
  s.posts = () => readPosts(s.appHome, s.id);
  s.run = () => readRun(s.appHome, s.id);
  s.lists = () => readLists(s.appHome, s.id);
  s.sent = (name) => { const t = name === 'coordinator' ? 't1' : s.members()[name].terminal; try { return fs.readFileSync(path.join(s.hcDir, `sent-${t}`), 'utf8'); } catch { return ''; } };
  s.started = () => { try { return fs.readFileSync(path.join(s.hcDir, 'started'), 'utf8').trim().split('\n'); } catch { return []; } };
  return s;
}
export const inShell = { HC_TERMINAL_ID: 't77' }; // the person's own terminal, which belongs to no quest
export const until = async (ready, what, ms = 20_000) => { for (const t = Date.now(); !ready(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() - t > ms) throw new Error(`never: ${what}`); };
export const TWO = [{ name: 'The house', coordinator: 'housec', steps: '1, 2' }, { name: 'Trust', coordinator: 'trustc', steps: '3', after: 'The house' }];
export const THREE_STEPS = [{ id: 1 }, { id: 2, after: 'Step 1' }, { id: 3 }];
/** An approved quest with two side quests, and the coordinator of each at work. */
export async function running(plan = {}, opts) {
  const s = await setup({ steps: THREE_STEPS, quests: TWO, ...plan }, opts).approve();
  for (const q of s.lists().quests.filter((x) => x.coordinator)) await s.add(q.coordinator);
  return s;
}
export const proofAt = (commit) => ({ proofs: [{ command: 'npm test', output: '5 pass, 0 fail', exit: 0, commit }], touches: ['none'] });
export function standIns(s) {
  const a = { merged: {}, n: 0, log: [], refused: [], most: 0, failing: {}, merging: Promise.resolve() };
  a.head = () => s.git('rev-parse', 'HEAD');
  const busy = () => { a.most = Math.max(a.most, s.lists().tasks.filter((t) => Object.values(t.lanes).some((l) => ['starting', 'running'].includes(l.state))).length); };
  /** One git command at a time in the main working tree, as the skill says. */
  a.merge = (branch, repo = s.cwd) => { a.merging = a.merging.then(() => s.git('-C', repo, 'merge', '-q', '--no-edit', branch)); return a.merging; };
  a.build = async (name, files) => {
    const m = s.members()[name];
    s.commit(m.worktreePath, files);
    return s.post(name, 'built it', { to: ['coordinator'] });
  };
  a.check = (name, step, more = {}) => { const at = a.head(); return s.post(name, `VERIFIED ${at} step ${step}`, { ...proofAt(at), ...more }); };
  a.name = (kind) => `${kind}-${++a.n}`;
  /** One step through one lane. */
  a.lane = async (lead, next) => a.work(await a.start(lead, next), next);
  a.start = async (lead, { task, lane }) => {
    const name = a.name({ builder: 'build', researcher: 'read' }[lane] ?? 'check');
    await s.add(name, { step: task, lane }, lead);
    busy();
    return name;
  };
  a.work = async (name, { task, lane }) => {
    if (lane === 'researcher') return s.post(name, 'read all of it');
    if (lane === 'builder') return a.merged[task] = a.build(name, { [a.fileOf(task)]: `${name}\n` }).then(() => a.merge(s.members()[name].branch, s.members()[name].repoRoot));
    await a.merged[task]; // who tests waits for the merge, as the skill says
    return a.check(name, task);
  };
  a.fileOf = (task) => `src/p${task}/a.js`;
  /** Somebody who built nothing tries what still needs a result. */
  a.cases = async (lead, quest) => {
    const name = a.name('check');
    const step = s.lists().tasks.findLast((t) => t.quest === quest);
    await s.add(name, { step: step.id }, lead);
    const cases = s.lists().cases.filter((c) => c.quest === quest && (!c.result || c.old || c.result === 'fail')).map((c) => ({ id: c.id, result: a.failing[c.id]?.shift() ? 'fail' : 'pass', why: 'it does not work' }));
    await a.check(name, step.id, { cases });
    await s.call('swarm_kill', { name }, lead);
  };
  a.journey = async () => {
    const name = a.name('check');
    await s.add(name, { workspace: 'reviewer' });
    const at = a.head();
    await s.post(name, `VERIFIED ${at} whole quest`, { ...proofAt(at), cases: [{ id: 'journey', result: 'pass' }] });
    await s.call('swarm_kill', { name });
  };
  /** The fresh tester of the finish line, then the report. */
  a.report = async (text = 'all of it') => {
    const name = a.name('check');
    await s.add(name, { workspace: 'reviewer' });
    const at = a.head();
    const [proof] = proofAt(at).proofs;
    await s.post(name, `VERIFIED ${at} whole quest`, { ...proofAt(at), proofs: [proof, ...['nearby', 'review', 'edges', 'app', 'break'].map((check) => ({ ...proof, check }))], answers: [{ n: 1, answer: 'yes', seen: 'I ran it' }] });
    const r = await s.call('swarm_report', { text });
    return s.posts().find((p) => p.seq === r.seq).text;
  };
  /** Does what the script says for this coordinator until it has to wait; returns that last step. */
  a.lead = async (lead) => {
    for (let i = 0; i < 100; i++) {
      const { next } = await s.side('next', {}, lead);
      a.log.push(`${lead}: ${next.do}${next.task ? ` ${next.task} ${next.lane ?? ''}` : ''}`);
      if (next.do === 'start') await a.lane(lead, next);
      else if (next.do === 'recheck') await a.cases(lead, next.quest);
      else if (next.do === 'lock') await s.side('finish', { quest: next.quest }, lead);
      else if (next.do === 'coordinator') await s.add(s.lists().quests.find((q) => q.id === next.quest).coordinator, {}, lead);
      else if (next.do === 'journey') await a.journey();
      else if (next.do === 'deliver') await s.side('deliver', { quest: next.quest, text: 'it works: 5 pass' }, lead);
      else return next;
    }
    throw new Error(`${lead} never comes to rest:\n${a.log.slice(-20).join('\n')}`);
  };
  /** Every coordinator that is alive in turn, until nobody has anything to do. */
  a.all = async (names = () => ['coordinator', ...s.lists().quests.map((q) => q.coordinator).filter((n) => s.members()[n] && s.members()[n].status !== 'killed')]) => {
    for (let i = 0; i < 50; i++) {
      const before = JSON.stringify(s.lists());
      const last = [];
      for (const name of names()) last.push([name, await a.lead(name)]);
      if (JSON.stringify(s.lists()) === before) return Object.fromEntries(last);
    }
    throw new Error('they never come to rest');
  };
  /**
   * All these coordinators at work at the same time, each with as many agents as it may start. Whoever has nothing to do
   * rests, and is there when its side quest opens again, until the orchestrator can report; without one, until every side
   * quest is finished or stopped. A refusal is part of the work: somebody else was quicker, or the quest is paused, so it asks for the next step again.
   */
  a.together = async (names) => {
    const REFUSED = /not started|paused|waits|at work|older code|changed after|already|needs its|free|still needs|not been/i;
    let over = false;
    let broken = null; // an agent that could not do its work keeps its place for ever: say it at once
    const until = Date.now() + 240_000;
    const lead = async (name) => {
      const going = new Set();
      while (Date.now() < until) {
        if (broken) throw broken;
        const { next } = await s.side('next', {}, name);
        if (next.do === 'final' || (!names.includes('coordinator') && s.lists().quests.every((q) => q.locked || q.stopped))) over = true;
        if (over && !going.size) return next;
        try {
          if (next.do === 'start') {
            const agent = await a.start(name, next);
            a.seen?.();
            const job = Promise.resolve(a.hold?.()).then(() => a.work(agent, next)).finally(() => going.delete(job));
            job.catch((e) => { broken ??= new Error(`@${agent}, ${next.task} ${next.lane}: ${e.message}`); });
            going.add(job);
          } else if (next.do === 'coordinator') await s.add(s.lists().quests.find((q) => q.id === next.quest).coordinator, {}, name);
          else if (next.do === 'recheck') await a.cases(name, next.quest);
          else if (next.do === 'lock') await s.side('finish', { quest: next.quest }, name);
          else if (next.do === 'deliver') await s.side('deliver', { quest: next.quest, text: 'it works: 5 pass' }, name);
          else if (next.do === 'journey') await a.journey();
          else if (going.size) { await Promise.race([...going, new Promise((r) => setTimeout(r, 500))]).catch(() => {}); continue; }
          else { await new Promise((r) => setTimeout(r, 100)); continue; }
          a.log.push(`${name}: ${next.do} ${next.task ?? next.quest ?? ''} ${next.lane ?? ''}`);
        } catch (e) {
          if (!REFUSED.test(e.message)) throw new Error(`${name}, ${next.do} ${next.task ?? next.quest ?? ''}: ${e.message}`);
          a.refused.push(`${name}, ${next.do} ${next.task ?? next.quest ?? ''}: ${e.message.split('\n')[0]}`);
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      over = true;
      throw new Error(`${name} never comes to rest:\n${[...a.log.slice(-20), ...a.refused.slice(-20)].join('\n')}`);
    };
    return Object.fromEntries(await Promise.all(names.map(async (n) => [n, await lead(n)])));
  };
  return a;
}
export const GROWN = { steps: [...THREE_STEPS, { id: 4 }], quests: [...TWO, { name: 'Extra', coordinator: 'extrac', steps: '4' }] };
export const MIN = 60_000;
/** A quest whose clock the test turns. */
export async function timed(plan) {
  const clock = { at: Date.UTC(2026, 0, 5, 9) };
  const s = await running(plan, { now: () => clock.at });
  s.now = () => clock.at;
  s.later = (minutes) => { clock.at += minutes * MIN; };
  s.tick = (srv = s.srv) => { srv.touchWatchdog(s.id); return srv.runWatchdogTick(); };
  s.steps = (name) => s.sent(name).split('Your next step').length - 1;
  return s;
}
export const sqBy = (s) => { const p = s.run().pause; return p?.quota ? 'quota' : p?.quest ? 'you' : null; };
