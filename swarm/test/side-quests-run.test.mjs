// Side quests, Pause and the limits as they run: the real engine and the real command line, with made-up terminals.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readLists, readMembers, readPlan, readPosts, readRun, updateMembers, updatePlan, updateRun, writeLists } from '../lib/store.mjs';

const BIN = path.resolve(import.meta.dirname, '../bin/herdr-swarm.mjs');
const FAKE = path.resolve(import.meta.dirname, 'fake');
const PROVEN = { proofs: [{ command: 'npm test', output: '5 pass, 0 fail', exit: 0 }], touches: ['none'] };

const stepText = ({ id, owner = 'build', owns = `src/p${id}/`, after }) => `### Step ${id}: part-${id}\n- owner: ${owner}\n- owns: ${owns}\n- done: tests pass\n${after ? `- after: ${after}\n` : ''}\n`;
const AGENTS = ['size: large', 'build (builder): claude opus high, because it builds', 'check (verifier): claude opus high, because it finds what others miss', 'read (researcher): claude sonnet low, because it only reads'];
/** A plan that passes the check. `quests`: [{ name, coordinator, steps, after, cases }]. */
function planText({ steps = [{ id: 1 }, { id: 2 }], quests = null, kind = 'one goal', level = 'Quick', limit = null } = {}) {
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
function setup(plan = {}, { platform = 'linux', now = undefined } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'side-run-')));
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
    await s.hooks[`${path.basename(file)} ${args[0]}`]?.(args);
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: `System-wide memory free percentage: ${s.free}%\n`, stderr: '' };
    return run(file, args, opts);
  };
  s.make = (terminal, more = {}) => createServer({ appHome: s.appHome, exec, platform, watchdogMs: 0, earlyPassMs: [], parentCommand: () => '', ...(now ? { now } : {}), env: { ...s.env, HC_TERMINAL_ID: terminal }, ...more });
  s.terminal = (address, more = {}) => fs.writeFileSync(path.join(s.hcDir, `${address}.json`), JSON.stringify({ address, state: 'live', status: 'idle', labels: {}, ...more }));
  s.status = (name, status) => { const file = path.join(s.hcDir, `${s.members()[name].terminal}.json`); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), status })); };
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
  s.plan = () => readPlan(s.appHome, s.id);
  s.members = () => readMembers(s.appHome, s.id).members;
  s.posts = () => readPosts(s.appHome, s.id);
  s.run = () => readRun(s.appHome, s.id);
  s.lists = () => readLists(s.appHome, s.id);
  s.sent = (name) => { const t = name === 'coordinator' ? 't1' : s.members()[name].terminal; try { return fs.readFileSync(path.join(s.hcDir, `sent-${t}`), 'utf8'); } catch { return ''; } };
  s.started = () => { try { return fs.readFileSync(path.join(s.hcDir, 'started'), 'utf8').trim().split('\n'); } catch { return []; } };
  return s;
}
const inShell = { HC_TERMINAL_ID: 't77' }; // the person's own terminal, which belongs to no quest

// ---- Pause and Resume, for every quest ----

test('pause and resume from the command line: a plain quest, twice, and what it prints', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  s.status('build', 'working');
  const first = await s.cli(['pause', s.id], inShell);
  assert.deepEqual({ code: first.code, ok: first.ok, ...first.data, delivered: undefined }, { code: 0, ok: true, swarmId: s.id, sideQuest: null, paused: 'you', changed: true, delivered: undefined });
  assert.match(s.sent('build'), /paused[\s\S]*finish the step/i, 'whoever is at work hears it');
  assert.equal((await s.cli(['pause', s.id], inShell)).data.changed, false, 'pressing twice changes nothing');
  assert.equal(s.posts().filter((p) => p.kind === 'paused').length, 1);
  await assert.rejects(s.add('build-2', { workspace: 'split', step: '2' }), /not started: .*paused.*only the person/i);
  assert.deepEqual(s.started(), ['build']);
  const back = await s.cli(['resume', s.id], inShell);
  assert.deepEqual([back.data.paused, back.data.changed], [null, true]);
  await s.add('build-2', { workspace: 'split', step: '2' });
  assert.deepEqual(s.started(), ['build', 'build-2']);
});

test('pause and resume are the person\'s: refused from the terminal of any agent of any quest, and no agent posts as if', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  const t = s.members().build.terminal;
  for (const cmd of ['pause', 'resume']) {
    for (const HC_TERMINAL_ID of ['t1', t]) {
      const r = await s.cli([cmd, s.id], { HC_TERMINAL_ID });
      assert.equal(r.code, 1);
      assert.match(r.error, /only the person pauses and resumes/i);
    }
  }
  assert.equal(s.run().pause, null);
  assert.equal(s.srv.TOOLS.some((x) => /pause|resume/.test(x.name)), false, 'and it is no tool');
  for (const kind of ['paused', 'resumed', 'delivered']) await assert.rejects(s.post('build', 'x', { kind }), /reserved/);
  assert.match((await s.cli(['pause', s.id, 'Trust'], inShell)).error, /has no side quests/);
  assert.match((await s.cli(['resume', s.id, '--seen', 'me'], inShell)).error, /--seen/);
  assert.match((await s.cli(['pause'], inShell)).error, /usage/);
  assert.match((await s.cli(['pause', 'nope'], inShell)).error, /Unknown/);
});

test('during a pause a post is saved and wakes nobody at rest; Resume wakes them with it, once', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  await s.add('build-2', { workspace: 'split', step: '2' });
  await s.post('build-2', 'step 2 is built');
  s.status('build', 'working');
  await s.cli(['pause', s.id], inShell);
  const before = s.sent('build-2');
  const r = await s.post('build', 'please look at my change', { to: ['build-2'], kind: 'message' });
  assert.equal(s.posts().at(-1).text, 'please look at my change');
  assert.deepEqual(r.delivered, []);
  assert.match(r.skipped[0].reason, /paused/);
  assert.equal(s.sent('build-2'), before);
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'an answer for you', kind: 'message' });
  assert.match(s.sent('build'), /an answer for you/, 'who is finishing a step gets its answers');
  await s.srv.personPost(s.id, 'hello @build-2', { terminal: 't77' });
  assert.match(s.sent('build-2'), /hello @build-2/, 'the person always gets through');
  await s.cli(['resume', s.id], inShell);
  assert.equal(s.sent('build-2').match(/please look at my change/g).length, 1);
  assert.match(s.sent('coordinator'), /resumed/i);
  assert.deepEqual(s.run().held, []);
  await s.cli(['resume', s.id], inShell);
  assert.equal(s.sent('build-2').match(/please look at my change/g).length, 1);
});

test('an agent that hides or changes its terminal id is still no person: its chat is a parent of the command', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  const { terminal, chatId } = s.members().build;
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, `${chatId}.json`), JSON.stringify({ v: 1, chat: chatId, terminal, pid: process.pid, startedAt: 1 }));
  const srv = s.make(undefined, { hostCommandRe: /node/ });
  for (const hidden of [undefined, 't999']) {
    await assert.rejects(srv.pause(s.id, { terminal: hidden }), /only the person pauses and resumes/i);
    await assert.rejects(srv.approve(s.id, { terminal: hidden }), /only the person approves/i);
  }
  assert.equal(s.run().pause, null);
  const app = s.make(undefined, { hostCommandRe: /node/, parentCommand: () => '/Applications/Herdr.app/Contents/MacOS/Herdr\n' });
  assert.equal((await app.pause(s.id)).paused, 'you', 'the button works, also when Herdr was opened from an agent');
  updateMembers(s.appHome, s.id, (m) => { m.members.build.status = 'killed'; });
  assert.equal((await srv.pause(s.id, { resume: true })).paused, null, 'a chat that is in no quest is the person\'s');
  updateMembers(s.appHome, s.id, (m) => { m.members.build.status = 'working'; });
  assert.equal((await s.make(undefined, { hostCommandRe: /node/, parentPids: () => [] }).pause(s.id)).paused, 'you', 'a Mac too busy to answer does not stop the person');
});

test('an agent whose setup failed gets its first brief after Resume, not during the pause', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  updateMembers(s.appHome, s.id, (m) => { m.members.build.pendingPrompt = 'THE FIRST BRIEF'; });
  await s.cli(['pause', s.id], inShell);
  assert.doesNotMatch(s.sent('build'), /finish the step/i, 'it has no step to finish');
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'setup is fixed', kind: 'message' });
  await s.srv.personPost(s.id, 'hello @build', { terminal: 't77' });
  assert.match(s.sent('build'), /hello @build/);
  assert.doesNotMatch(s.sent('build'), /THE FIRST BRIEF|setup is fixed/);
  await s.cli(['resume', s.id], inShell);
  assert.match(s.sent('build'), /THE FIRST BRIEF[\s\S]*setup is fixed/);
  assert.equal(s.members().build.pendingPrompt, undefined);
});

test('a switch during a pause does not wake an agent at rest, and one at work goes on', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  await s.add('build-2', { workspace: 'split', step: '2' });
  await s.post('build-2', 'built');
  s.status('build', 'working');
  await s.cli(['pause', s.id], inShell);
  const wakes = async (name) => {
    const r = await s.call('swarm_switch', { name, provider: 'codex', reason: 'its limit' });
    assert.equal(r.switched?.[0]?.name, name, JSON.stringify(r));
    return [r.switched[0].continueNow, JSON.parse(s.calls.findLast((c) => c.includes('switch_provider')).at(-1)).continueNow];
  };
  assert.deepEqual(await wakes('build-2'), [false, false]);
  assert.deepEqual(await wakes('build'), [true, true]);
});

test('a plan approved during a pause stays approved, and the coordinator hears it at Resume', async () => {
  const s = await setup().start();
  await s.call('swarm_propose');
  await s.cli(['pause', s.id], inShell);
  assert.equal((await s.cli(['approve', s.id], inShell)).data.stage, 'forge');
  assert.doesNotMatch(s.sent('coordinator'), /approved the plan/);
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /paused/);
  await s.cli(['resume', s.id], inShell);
  assert.match(s.sent('coordinator'), /approved the plan/);
  await s.add('build', { workspace: 'split', step: '1' });
});

test('an older session that saves plan.json without knowing about Pause does not end one', async () => {
  const s = await setup().approve();
  await s.cli(['pause', s.id], inShell);
  updatePlan(s.appHome, s.id, (p) => { for (const k of Object.keys(p)) if (!['id', 'title', 'stage', 'cwd', 'planFile'].includes(k)) delete p[k]; });
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /paused/);
});

test('a damaged pause file starts nobody and says which file', async () => {
  const s = await setup().approve();
  fs.writeFileSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'run.json'), '{"pause":');
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /cannot be read.*run\.json/);
  assert.deepEqual(s.started(), []);
});

// ---- One gate for every start, with several real processes ----

const until = async (ready, what, ms = 20_000) => { for (const t = Date.now(); !ready(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() - t > ms) throw new Error(`never: ${what}`); };
const addCli = (s, name, args = {}) => s.cli(['call', 'swarm_add', JSON.stringify({ swarm_id: s.id, name, brief: 'b', task: 't', workspace: 'split', step: '1', ...args })], { HC_TERMINAL_ID: 't1' });

test('six starts at once in six processes never pass the most at once, and the same agent starts once', async () => {
  const s = await setup().approve();
  fs.writeFileSync(path.join(s.hcDir, 'slow'), '0.5');
  const all = await Promise.all([1, 2, 3, 4].map((n) => addCli(s, `build-${n}`, { max_workers: 2 })).concat(addCli(s, 'build-1', { max_workers: 2 }), addCli(s, 'build-1', { max_workers: 2 })));
  const ok = all.filter((r) => r.ok);
  assert.equal(ok.length, 2, all.map((r) => r.error).join('\n'));
  assert.equal(new Set(s.started()).size, s.started().length);
  assert.equal(s.started().length, 2, 'nobody was started and stopped again');
  for (const r of all.filter((x) => !x.ok)) assert.match(r.error, /2 is the most at once|being started already/);
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 2]);
});

test('Pause while an agent is being started: it is stopped before its brief, its worktree goes, and Resume starts it again', async () => {
  const s = await setup().approve();
  fs.writeFileSync(path.join(s.hcDir, 'slow'), '1.5');
  const adding = addCli(s, 'build', { workspace: 'worktree' });
  await until(() => s.run().starting.build, 'the start');
  assert.equal((await s.cli(['pause', s.id], inShell)).data.paused, 'you');
  const r = await adding;
  assert.match(r.error, /not started: the person paused the quest while it was being started/);
  assert.equal(s.members().build, undefined);
  assert.equal(fs.readdirSync(s.hcDir).filter((f) => f.startsWith('sent-t') && f !== 'sent-t1').length, 0, 'it never got its brief');
  assert.equal(s.git('worktree', 'list').split('\n').length, 1);
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 0]);
  fs.rmSync(path.join(s.hcDir, 'slow'));
  await s.cli(['resume', s.id], inShell);
  assert.equal((await addCli(s, 'build', { workspace: 'worktree' })).ok, true);
});

test('Pause, posts and Resume at the same moment in several processes: every post is saved and wakes its reader once', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  await s.add('build-2', { workspace: 'split', step: '2' });
  for (const name of ['build', 'build-2']) await s.post(name, 'built');
  const post = (n) => s.cli(['call', 'swarm_post', JSON.stringify({ swarm_id: s.id, from: 'build', to: ['build-2'], text: `news-${n}.` })], { HC_TERMINAL_ID: s.members().build.terminal });
  const all = await Promise.all([post(1), s.cli(['pause', s.id], inShell), post(2), post(3), s.cli(['resume', s.id], inShell), post(4)]);
  assert.deepEqual(all.map((r) => r.ok), all.map(() => true), JSON.stringify(all));
  await s.cli(['pause', s.id], inShell);
  await s.cli(['resume', s.id], inShell);
  for (const n of [1, 2, 3, 4]) {
    assert.equal(s.posts().filter((p) => p.text === `news-${n}.`).length, 1);
    assert.equal(s.sent('build-2').split(`news-${n}.`).length - 1, 1, `news-${n}`);
  }
  assert.deepEqual([s.run().held, s.run().pause.you], [[], null]);
});

test('a start that fails on the way gives its place back', async () => {
  const s = await setup().approve();
  s.hooks['hc run'] = () => { throw new Error('hc is gone'); };
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /hc is gone/);
  delete s.hooks['hc run'];
  s.hooks['git -C'] = (args) => { if (args.includes('worktree') && args.includes('add')) throw new Error('disk full'); };
  await assert.rejects(s.add('build', { workspace: 'worktree', step: '1' }), /disk full/);
  delete s.hooks['git -C'];
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 0]);
  await s.add('build', { step: '1' });
});

test('how many work at once follows who is at work and the free memory, up to 12', async () => {
  const s = await setup({}, { platform: 'darwin' }).approve();
  updateMembers(s.appHome, s.id, (m) => { for (let i = 0; i < 12; i++) m.members[`old-${i}`] = { name: `old-${i}`, status: 'working', terminal: `t9${i}`, briefSeq: 0 }; });
  for (let i = 0; i < 12; i++) s.terminal(`t9${i}`);
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /12 agents are at work, and 12 is the most/);
  await assert.rejects(s.add('build', { workspace: 'split', step: '1', max_workers: 40 }), /12 is the most/);
  await s.post('old-3', 'built');
  s.free = 24;
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /memory_pressure free is 24%/);
  s.free = 25;
  await s.add('build', { workspace: 'split', step: '1' });
  await assert.rejects(s.add('build-2', { workspace: 'split', step: '2' }), /12 is the most/);
  s.die('old-5');
  await s.add('build-2', { workspace: 'split', step: '2' });
});

// ---- The plan: what is asked before the person sees it, and what is saved when they approve ----

const TWO = [{ name: 'The house', coordinator: 'housec', steps: '1, 2' }, { name: 'Trust', coordinator: 'trustc', steps: '3', after: 'The house' }];
const THREE_STEPS = [{ id: 1 }, { id: 2, after: 'Step 1' }, { id: 3 }];
const proposed = async (plan, change = (t) => t) => {
  const s = setup();
  s.write(change(planText(plan)));
  await s.start();
  return { s, r: await s.call('swarm_propose') };
};

test('propose: more than 5 building steps asks for side quests or the person\'s no; a smaller quest hears nothing of them', async () => {
  const six = { steps: [1, 2, 3, 4, 5, 6].map((id) => ({ id })) };
  assert.match((await proposed(six)).r.failures.join(), /6 building steps.*side quests/);
  assert.equal((await proposed(six, (t) => `${t}\n## Side quests\n- none\n`)).r.ok, true);
  const { s, r } = await proposed({ steps: six.steps.slice(1) });
  assert.deepEqual([r.ok, /side quest/i.test(JSON.stringify(r))], [true, false]);
  await s.srv.approve(s.id);
  assert.deepEqual([s.lists(), s.plan().sideQuests, s.run().limit, fs.existsSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'side-quests.json'))], [null, undefined, null, false]);
  assert.doesNotMatch(JSON.stringify([s.plan(), s.posts()]), /side.?quest/i);
});

test('propose: everything wrong with the side quests is told before the person sees the plan', async () => {
  const bad = (plan, change) => proposed({ steps: THREE_STEPS, quests: TWO, ...plan }, change).then(({ r }) => (r.failures ?? []).join('\n'));
  assert.equal(await bad(), '');
  assert.match(await bad({ quests: [TWO[0], { ...TWO[1], steps: '7' }] }), /step 7, which is not in the plan/);
  assert.match(await bad({}, (t) => t.replace(/^- trustc.*\n/m, '')), /@trustc coordinates "Trust".*"- trustc \(coordinator\): /);
  assert.match(await bad({}, (t) => t.replace('trustc (coordinator)', 'trustc (verifier)')), /@trustc coordinates "Trust".*"- trustc \(coordinator\): /);
  assert.match(await bad({ limit: 'leave: 30%' }), /claude does not show how much quota is left.*agent runs/);
  assert.match(await bad({ limit: 'spend little' }), /not readable/);
  assert.match(await bad({ steps: [...THREE_STEPS.slice(0, 2), { id: 3, owns: '/nowhere/x' }] }), /step 3 \(part-3\) changes \/nowhere\/x, which is in no git repository/);
  assert.equal(await bad({ steps: [...THREE_STEPS.slice(0, 2), { id: 3, owns: 'src/p1/' }] }), '', 'the order of the side quests is the order of their steps');
  const s = setup({ steps: THREE_STEPS, quests: TWO });
  fs.rmSync(path.join(s.cwd, '.git'), { recursive: true });
  await s.start();
  assert.match((await s.call('swarm_propose')).failures.join(), /side quests need git/);
});

test('approve saves the lists, the level, the repos and the quota limit; the lists that are lost start nobody', async () => {
  const s = setup();
  const other = path.join(s.tmp, 'api');
  fs.mkdirSync(other);
  execFileSync('git', ['-C', other, 'init', '-q', '-b', 'main']);
  const otherSha = s.commit(other, { 'a.js': '1\n' });
  fs.mkdirSync(path.join(s.cwd, 'sub'));
  fs.symlinkSync(s.cwd, path.join(s.tmp, 'link'));
  s.write({ steps: [{ id: 1 }, { id: 2, owns: `${other}/src/`, after: 'Step 1' }, { id: 3, owns: `${s.tmp}/link/docs/` }], quests: TWO, level: 'Standard', limit: 'agent runs: 40' });
  const sha = s.git('rev-parse', 'HEAD');
  await s.approve({ cwd: path.join(s.cwd, 'sub') });
  const lists = s.lists();
  assert.deepEqual(lists.roots, [{ main: s.cwd, at: s.cwd, start: sha }, { main: other, at: other, start: otherSha }]);
  assert.deepEqual(lists.repos, [s.cwd, other]);
  assert.deepEqual(lists.tasks.map((t) => t.owns[0]), [{ repo: s.cwd, path: 'sub/src/p1' }, { repo: other, path: 'src' }, { repo: s.cwd, path: 'docs' }]);
  assert.deepEqual([Object.keys(lists.tasks[0].lanes), lists.tasks[0].level], [['researcher', 'builder', 'checker', 'prover'], 'Standard']);
  assert.deepEqual([s.run().limit, s.run().runs, s.plan().sideQuests], [{ leave: null, runs: 40 }, 0, true]);
  const planJson = path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'plan.json');
  const { sideQuests, ...older } = JSON.parse(fs.readFileSync(planJson, 'utf8'));
  fs.writeFileSync(planJson, JSON.stringify(older)); // as a session from before the update saves it
  assert.equal(s.plan().sideQuests, true, 'an older session that drops it does not turn them off');
  fs.rmSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'side-quests.json'));
  await assert.rejects(s.add('housec', { workspace: 'inherit' }), /saved side quests are gone/);
  assert.deepEqual(s.started(), []);
});

test('approve: a plan with side quests is never approved without its lists', async () => {
  const s = setup({ steps: THREE_STEPS, quests: TWO });
  await s.start();
  assert.equal((await s.call('swarm_propose')).ok, true);
  fs.renameSync(path.join(s.cwd, '.git'), path.join(s.cwd, 'git-is-away'));
  await assert.rejects(s.srv.approve(s.id), /back to drafting/);
  assert.match(s.posts().at(-1).text, /side quests cannot start: side quests need git/);
  assert.deepEqual([s.plan().stage, s.plan().sideQuests], ['summons', undefined]);
  fs.renameSync(path.join(s.cwd, 'git-is-away'), path.join(s.cwd, '.git'));
  assert.equal((await s.call('swarm_propose')).ok, true);
  let read = 0;
  s.hooks['git -C'] = (args) => { if (args.includes('--git-common-dir') && !read++) s.write(planText({ steps: THREE_STEPS, quests: [TWO[0], { ...TWO[1], cases: ['another case'] }] })); };
  await assert.rejects(s.srv.approve(s.id), /back to drafting/);
  assert.equal(s.plan().sideQuests, undefined);
});

test('approve: a quest in a worktree has its files under the main folder, and its result in the worktree', async () => {
  const s = setup();
  const wt = path.join(s.tmp, 'wt');
  s.git('worktree', 'add', '-q', '-b', 'quest', wt);
  s.write({ steps: THREE_STEPS, quests: TWO });
  await s.approve({ cwd: wt });
  assert.deepEqual([s.lists().roots[0].main, s.lists().roots[0].at], [s.cwd, wt]);
  assert.deepEqual(s.lists().tasks[0].owns, [{ repo: s.cwd, path: 'src/p1' }]);
});

// ---- Lanes: who may start whom, and when ----

/** An approved quest with two side quests, and the coordinator of each at work. */
async function running(plan = {}, opts) {
  const s = await setup({ steps: THREE_STEPS, quests: TWO, ...plan }, opts).approve();
  for (const q of s.lists().quests.filter((x) => x.coordinator)) await s.add(q.coordinator);
  return s;
}
const terminalOf = (s, name) => JSON.parse(fs.readFileSync(path.join(s.hcDir, `${s.members()[name].terminal}.json`), 'utf8'));

test('lanes: a side quest\'s own coordinator starts its agents in order, and nobody else does', async () => {
  const s = await running();
  assert.deepEqual([s.members().housec.role, s.members().housec.workspace], ['coordinator', 'inherit']);
  assert.match(s.sent('housec'), /side quest s1 from start to finish[\s\S]*swarm_side_quest/);
  const start = (name, args, by = 'housec') => s.add(name, { step: '1', ...args }, by);
  await assert.rejects(start('build', { lane: 'builder' }, 'coordinator'), /"The house" is run by @housec/);
  await assert.rejects(start('build', { lane: 'builder' }, 'trustc'), /"The house" is run by @housec/);
  await assert.rejects(start('build', {}), /needs its builder now: pass lane: "builder"/);
  await assert.rejects(start('check', { lane: 'checker' }), /builder comes first/);
  await assert.rejects(start('build', { lane: 'builder', workspace: 'inherit' }), /its own worktree/);
  await assert.rejects(s.add('build', { lane: 'builder', step: '2' }, 'housec'), /waits for step 1/);
  await assert.rejects(s.add('build', { lane: 'builder', step: '3' }, 'trustc'), /waits for the side quest "The house"/);
  await assert.rejects(s.add('build', { workspace: 'worktree' }), /step of a side quest: give its step and lane/);
  await assert.rejects(s.add('read', {}, 'housec'), /which step/);
  await start('build', { lane: 'builder' });
  await assert.rejects(start('build-2', { lane: 'builder' }, 'build'), /only the coordinators start agents/i);
  await assert.rejects(start('build-2', { lane: 'builder' }), /already has @build as its builder/);
  assert.deepEqual([s.members().build.lane, s.members().build.step, s.members().build.startedBy], ['builder', '1', 'housec']);
  assert.deepEqual([terminalOf(s, 'build').parent, terminalOf(s, 'build').outlive, terminalOf(s, 'housec').parent], [s.members().housec.terminal, true, 't1']);
  assert.match(s.sent('build'), /Your coordinator is @housec/);
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 3]);
  await s.add('read', { workspace: 'reviewer' }); // the orchestrator's own reader needs no lane
});

test('lanes: a start that fails or is paused on the way gives the lane back, and the side quest alone can be paused', async () => {
  const s = await running();
  const start = (name = 'build') => s.add(name, { step: '1', lane: 'builder' }, 'housec');
  s.hooks['hc run'] = () => { throw new Error('hc is gone'); };
  await assert.rejects(start(), /hc is gone/);
  s.hooks['hc run'] = () => { sqPause(true); };
  const sqPause = (on) => execFileSync(process.execPath, [BIN, on ? 'pause' : 'resume', s.id, 'The house'], { env: { ...s.env, ...inShell } });
  await assert.rejects(start(), /not started: the person paused this side quest while it was being started/);
  delete s.hooks['hc run'];
  assert.equal(s.lists().tasks[0].begun, null);
  await assert.rejects(start(), /paused this side quest/);
  assert.equal(s.git('worktree', 'list').split('\n').length, 1);
  sqPause(false);
  s.hooks['hc send'] = (args) => { if (args[2].includes('do it, build')) throw new Error('cannot send'); };
  await assert.rejects(start(), /cannot send/);
  delete s.hooks['hc send'];
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo', 'without its brief nobody works there');
  assert.equal(fs.readdirSync(s.hcDir).filter((f) => f.startsWith('t') && f.endsWith('.json')).length, 3);
  await start();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running');
});

test('lanes: a coordinator whose chat is gone is started again under its own name', async () => {
  const s = await running();
  await assert.rejects(s.add('housec'), /already active/);
  s.die('housec');
  const { terminal } = s.members().housec;
  await s.add('housec');
  assert.notEqual(s.members().housec.terminal, terminal);
});

test('lanes: 12 places count the agents of the side quests and the others, and no coordinator', async () => {
  const quests = [1, 2, 3, 4].map((n) => ({ name: `Q${n}`, coordinator: `c${n}`, steps: `${3 * n - 2}, ${3 * n - 1}, ${3 * n}` }));
  const s = await running({ steps: Array.from({ length: 12 }, (_, i) => ({ id: i + 1 })), quests });
  for (let i = 1; i <= 11; i++) await s.add(`build-${i}`, { step: `${i}`, lane: 'builder' }, `c${Math.ceil(i / 3)}`);
  await s.add('read', { workspace: 'reviewer' });
  await assert.rejects(s.add('build-12', { step: '12', lane: 'builder' }, 'c4'), /12 agents are at work/);
  await s.post('read', 'read it');
  await s.add('build-12', { step: '12', lane: 'builder' }, 'c4');
  await assert.rejects(s.add('read-2', { workspace: 'reviewer' }), /12 agents are at work/);
});

// ---- Stand-in agents: they do what the script says, with real commits, and post what the lists need ----

const proofAt = (commit) => ({ proofs: [{ command: 'npm test', output: '5 pass, 0 fail', exit: 0, commit }], touches: ['none'] });
function standIns(s) {
  const a = { n: 0, log: [], most: 0, failing: {}, merging: Promise.resolve() };
  a.head = () => s.git('rev-parse', 'HEAD');
  const busy = () => { a.most = Math.max(a.most, s.lists().tasks.filter((t) => Object.values(t.lanes).some((l) => ['starting', 'running'].includes(l.state))).length); };
  /** One git command at a time in the main working tree, as the skill says. */
  a.merge = (branch) => { a.merging = a.merging.then(() => s.git('merge', '-q', '--no-edit', branch)); return a.merging; };
  a.build = async (name, files) => {
    const m = s.members()[name];
    s.commit(m.worktreePath, files);
    return s.post(name, 'built it', { to: ['coordinator'] });
  };
  a.check = (name, step, more = {}) => { const at = a.head(); return s.post(name, `VERIFIED ${at} step ${step}`, { ...proofAt(at), ...more }); };
  a.name = (kind) => `${kind}-${++a.n}`;
  /** One step through one lane. */
  a.lane = async (lead, { task, lane }) => {
    const name = a.name({ builder: 'build', researcher: 'read' }[lane] ?? 'check');
    await s.add(name, { step: task, lane }, lead);
    busy();
    if (lane === 'researcher') return s.post(name, 'read all of it');
    if (lane === 'builder') { await a.build(name, { [`src/p${task}/a.js`]: `${name}\n` }); return a.merge(s.members()[name].branch); }
    return a.check(name, task);
  };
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
    await s.post(name, `VERIFIED ${at} whole quest`, { ...proofAt(at), proofs: [proof, { ...proof, check: 'nearby' }], answers: [{ n: 1, answer: 'yes', seen: 'I ran it' }] });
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
  return a;
}

test('records: a builder\'s real change, a tester\'s check and the cases reach the lists; a side quest finishes only when nothing is missing', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  const { worktreePath, branch } = s.members().build;
  fs.mkdirSync(path.join(worktreePath, 'src/p1'), { recursive: true });
  fs.writeFileSync(path.join(worktreePath, 'src/p1/a.js'), '1\n');
  await assert.rejects(s.post('build', 'built'), /Not posted: commit your work first. Not committed: src\/p1\/a\.js/);
  const c1 = s.commit(worktreePath, { 'src/p1/a.js': '1\n', 'src/p1/b.js': '1\n' });
  const posted = await s.post('build', 'built', { to: ['trustc'] });
  assert.match(posted.note, /Recorded: 2 changed files/);
  assert.match(s.sent('housec'), /built/, 'its own coordinator hears it, whoever it wrote to');
  assert.deepEqual(s.lists().files.map((f) => [f.path, f.by, f.commits, f.quests]), [['src/p1/a.js', ['build'], [c1], ['s1']], ['src/p1/b.js', ['build'], [c1], ['s1']]]);
  await a.merge(branch);
  assert.equal((await s.side('next', {}, 'housec')).next.lane, 'checker');
  await assert.rejects(s.side('finish', {}, 'housec'), /step 1 \(part-1\) still needs its checker[\s\S]*a\.js has not been checked[\s\S]*case "it works" has not been tested/);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await assert.rejects(s.post('check', `VERIFIED ${s.lists().roots[0].start} step 1`, proofAt(s.lists().roots[0].start)), /older code/);
  await a.check('check', '1');
  assert.deepEqual(s.lists().files.map((f) => f.check?.by), ['check', 'check']);
  assert.deepEqual(await a.lead('housec').then((x) => x.do), 'nothing');
  assert.equal(s.lists().quests[0].locked.commit, a.head());
  assert.equal(s.lists().cases[0].result, 'pass');
});

test('records: a check that fails sends the step back to the same builder, and only its new content counts', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': '1\n', 'src/p1/b.js': '1\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  const at = a.head();
  await s.post('check', `NOT VERIFIED ${at} step 1: b is empty`, { kind: 'review' });
  assert.deepEqual([s.lists().tasks[0].rounds, sq1(s)], [1, 'builder']);
  assert.match(s.sent('housec'), /b is empty/);
  const terminal = s.members().build.terminal;
  await s.add('build', { step: '1', lane: 'builder', brief: 'b is empty: fill it' }, 'housec');
  assert.equal(s.members().build.terminal, terminal, 'the same chat goes on');
  assert.match(s.sent('build'), /b is empty: fill it/);
  await a.build('build', { 'src/p1/b.js': '2\n' });
  assert.deepEqual(s.lists().files.map((f) => f.commits.length), [1, 2]);
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check', `INCONCLUSIVE ${a.head()} step 1`, { kind: 'review' });
  assert.equal(sq1(s), 'checker', 'no result is no pass, and holds nobody up');
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await a.check('check', '1');
  assert.equal(sq1(s), null);
});
const sq1 = (s, task = '1') => { const t = s.lists().tasks.find((x) => x.id === task); return ['researcher', 'builder', 'checker', 'prover'].find((l) => t.lanes[l] && t.lanes[l].state !== 'done') ?? null; };

test('records: a change riskier than planned adds the missing lanes', async () => {
  const s = await running();
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  s.commit(s.members().build.worktreePath, { 'src/p1/auth/login.js': 'export const password = (p) => p;\n' });
  const { note } = await s.post('build', 'built');
  assert.match(note, /The step is Strict now, because/);
  assert.deepEqual(Object.keys(s.lists().tasks[0].lanes).sort(), ['builder', 'checker', 'prover', 'researcher']);
});

// ---- Who may change the lists, and with what ----

const GROWN = { steps: [...THREE_STEPS, { id: 4 }], quests: [...TWO, { name: 'Extra', coordinator: 'extrac', steps: '4' }] };

test('only a saved test result reaches the lists: "VERIFIED" in passing, without a commit or a proof, checks nothing', async () => {
  const s = await running();
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  const before = JSON.stringify(s.lists());
  for (const name of ['check', 'build-1']) await s.post(name, 'VERIFIED so far, more to come', { kind: 'message' });
  assert.equal(JSON.stringify(s.lists()), before);
  await assert.rejects(s.post('check', 'VERIFIED so far', { kind: 'message', cases: [{ id: 's1.1', result: 'fail' }] }), /Not posted: cases/);
  assert.equal(JSON.stringify(s.lists()), before);
});

test('add: the person is asked about exactly what the plan file has new, and only "#N yes" to that question adds it', async () => {
  const s = await running();
  const person = async (text) => (await s.srv.personPost(s.id, text, { terminal: 't77' })).seq;
  s.write(GROWN);
  const early = await person('yes, good work');
  const { question } = await s.side('add');
  const asked = s.posts().find((p) => p.seq === question);
  assert.match(asked.text, /Question for you: [\s\S]*"Extra"[\s\S]*step 4 \(part-4\)[\s\S]*"it works"[\s\S]*write "#\d+ yes" or "#\d+ no"/);
  assert.equal(s.lists().quests.length, 2, 'nothing yet');
  assert.equal((await s.side('next', {}, 'housec')).next.do, 'start', 'and the rest goes on');
  assert.equal((await s.side('add')).question, question, 'asked once');
  await assert.rejects(s.side('add', { person_post: early }), /written before/);
  await assert.rejects(s.side('add', { person_post: await person('how is it going?') }), /does not answer/);
  const yes = await person(`#${question} yes`);
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', what: 'x', answers: question, person_post: yes }), /swarm_side_quest/);
  s.write({ ...GROWN, steps: [...THREE_STEPS, { id: 4, owns: 'src/' }] });
  await assert.rejects(s.side('add', { person_post: yes }), /changed after/);
  assert.equal(s.lists().quests.length, 2);
  s.write(GROWN);
  assert.deepEqual((await s.side('add', { person_post: yes })).added, { quests: ['s3'], steps: ['4'] });
  await assert.rejects(s.side('add', { person_post: yes }), /nothing new|no open question/i);
  assert.equal(s.lists().quests.length, 3);
});

test('add: a no adds nothing and closes the question', async () => {
  const s = await running();
  s.write(GROWN);
  const { question } = await s.side('add');
  const { seq } = await s.srv.personPost(s.id, `#${question} no`, { terminal: 't77' });
  assert.equal((await s.side('add', { person_post: seq })).added, null);
  assert.equal(s.lists().quests.length, 2);
  assert.equal(s.posts().filter((p) => p.decision?.kind === 'answered').length, 1);
});

test('what the person finds opens a side quest with new fix rounds, once for each of their posts, and they see that it did', async () => {
  const s = await running();
  await s.side('stop', { why: 'stuck' }, 'housec');
  await assert.rejects(s.side('reopen', { why: 'try again' }, 'housec'), /needs the person's own/);
  const { seq } = await s.srv.personPost(s.id, 'the house has no door', { terminal: 't77' });
  await s.side('reopen', { why: 'no door', person_post: seq }, 'housec');
  assert.equal(s.lists().quests[0].stopped, null);
  assert.match(s.posts().at(-1).text, new RegExp(`Decided: "The house" is open again[\\s\\S]*no door[\\s\\S]*#${seq}`));
  await s.side('stop', { why: 'stuck' }, 'housec');
  await assert.rejects(s.side('reopen', { why: 'again', person_post: seq }, 'housec'), /already used/);
});

test('add: the question names the repository when it is another one', async () => {
  const s = await running();
  const other = path.join(s.tmp, 'other');
  fs.mkdirSync(other);
  execFileSync('git', ['-C', other, 'init', '-q']);
  s.commit(other, { 'a.txt': '1\n' });
  s.write({ ...GROWN, steps: [...THREE_STEPS, { id: 4, owns: `${other}/src/` }] });
  const { question } = await s.side('add');
  assert.ok(s.posts().find((p) => p.seq === question).text.includes(`step 4 (part-4), which changes ${other}/src`));
});

test('an answer to a question is no finding, and no post counts for two things', async () => {
  const s = await running();
  const say = async (text) => (await s.srv.personPost(s.id, text, { terminal: 't77' })).seq;
  s.write(GROWN);
  const { question } = await s.side('add');
  const no = await say(`#${question} no.`);
  await s.side('stop', { why: 'stuck' }, 'housec');
  const reopen = (person_post) => s.side('reopen', { why: 'x', person_post }, 'housec');
  await assert.rejects(reopen(no), /only answers a question/);
  const both = await say(`#${question} no, and the door sticks`);
  await s.side('add', { person_post: both });
  await assert.rejects(reopen(both), /already used/);
  await reopen(await say('the door sticks'));
  assert.equal(s.lists().quests[0].stopped, null);
});

const snapshot = async (s) => (await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected;
test('the Hall gets what it shows: the side quests, who belongs to which, the pause, and words when the lists cannot be read', async () => {
  const s = await running();
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await s.add('check-2', { workspace: 'reviewer' });
  const { hallView } = await snapshot(s);
  assert.deepEqual(hallView.sideQuests.map((q) => [q.id, q.name, q.state]), [['s1', 'The house', 'working'], ['s2', 'Trust', 'waiting']]);
  assert.deepEqual(hallView.members, { build: 's1', housec: 's1', trustc: 's2' });
  await s.srv.pause(s.id, { terminal: 't77' });
  assert.equal((await snapshot(s)).hallView.paused.by, 'you');
  fs.writeFileSync(path.join(s.appHome, 'data/herdr-swarm', s.id, 'side-quests.json'), '{"half');
  const broken = await snapshot(s);
  assert.deepEqual(Object.keys(broken.hallView), ['error']);
  assert.match(broken.hallView.error, /side quests cannot be read/);
  assert.ok(broken.members.build, 'the rest of the panel stays');
});

test('the Hall of a quest without side quests has the field only while it is paused', async () => {
  const s = await setup().approve();
  assert.equal('hallView' in (await snapshot(s)), false);
  await s.srv.pause(s.id, { terminal: 't77' });
  const { hallView } = await snapshot(s);
  assert.deepEqual([Object.keys(hallView), hallView.paused.by], [['paused'], 'you']);
});

test('a coordinator changes only its own side quest; it may look at every one', async () => {
  const s = await running();
  const before = JSON.stringify(s.lists());
  for (const [what, args] of [['finish'], ['deliver', { text: 'done' }], ['case', { text: 'more' }], ['stop', { why: 'x' }], ['reopen', { why: 'x' }], ['change']]) {
    await assert.rejects(s.side(what, { quest: 's1', ...args }, 'trustc'), /is run by @housec/, what);
  }
  for (const [what, args] of [['raise', { level: 'Strict' }], ['change', { files: ['readme.md'] }]]) await assert.rejects(s.side(what, { step: '1', ...args }, 'trustc'), /Step 1 is not in "Trust"/, what);
  assert.equal(JSON.stringify(s.lists()), before);
  assert.equal((await s.side('show', { quest: 's1' }, 'trustc')).sideQuests[0].id, 's1');
});

test('a side quest that stops again is reported with its last reason', async () => {
  const s = await running();
  await s.side('stop', { why: 'no door' }, 'housec');
  await s.side('stop', { why: 'no key' }, 'trustc');
  const stops = () => s.posts().filter((p) => p.decision?.kind === 'stopped' && p.decision.step === '3').map((p) => p.decision.why);
  const report = () => s.call('swarm_report', { text: 'x' }).catch((e) => e.message);
  await report();
  await report();
  assert.equal(stops().length, 1, 'the same stop is told once');
  const { seq } = await s.srv.personPost(s.id, 'here is the key', { terminal: 't77' });
  await s.side('reopen', { why: 'there is a key', person_post: seq }, 'trustc');
  await s.side('stop', { why: 'the key is wrong' }, 'trustc');
  const said = await report();
  assert.match(stops().at(-1), /the key is wrong/, said);
});

// ---- What keeps the side quests going: the tick, and who may do what to whom ----

const MIN = 60_000;
/** A quest whose clock the test turns. */
async function timed(plan) {
  const clock = { at: Date.UTC(2026, 0, 5, 9) };
  const s = await running(plan, { now: () => clock.at });
  s.later = (minutes) => { clock.at += minutes * MIN; };
  s.tick = (srv = s.srv) => { srv.touchWatchdog(s.id); return srv.runWatchdogTick(); };
  s.steps = (name) => s.sent(name).split('Your next step').length - 1;
  return s;
}

test('tick: an agent whose terminal is gone gives its lane back, and its coordinator is woken once, then again after half an hour', async () => {
  const s = await timed();
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await s.tick();
  const before = s.steps('housec');
  s.die('build');
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running', 'not in the first minutes: a chat may still be starting');
  s.later(16);
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
  assert.equal(s.steps('housec'), before + 1);
  assert.match(s.sent('housec'), /Your next step: Start a builder/);
  await s.tick();
  assert.equal(s.steps('housec'), before + 1, 'the same step wakes nobody again');
  s.later(31);
  await s.tick();
  assert.equal(s.steps('housec'), before + 2, 'a wake that did nothing is repeated');
  s.status('housec', 'working');
  s.later(31);
  await s.tick();
  assert.equal(s.steps('housec'), before + 2, 'who is at work is left alone');
});

test('tick: when the orchestrator is gone the first side quest\'s coordinator looks after the quest, and only that one', async () => {
  const s = await timed();
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  s.die('build');
  s.later(16);
  const [house, trust] = ['housec', 'trustc'].map((name) => s.make(s.members()[name].terminal));
  await s.tick(house);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running', 'the orchestrator is there, so it does it');
  s.die('coordinator');
  await s.tick(trust);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running');
  await s.tick(house);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
});

test('quota limit by agent runs: at the limit the quest pauses itself and says why; what runs finishes, and only the person resumes', async () => {
  const s = await running({ limit: 'agent runs: 3' });
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  assert.deepEqual([s.run().runs, s.run().pause], [3, null], 'the last run it may have is no reason to stop');
  await a.build('build', { 'src/p1/a.js': '1\n' });
  assert.equal(sqBy(s), 'quota', 'now it needs a checker, and has no run left');
  assert.match(s.posts().map((p) => p.text).join('\n'), /paused[\s\S]*used the 3 agent runs the plan allows/i);
  await a.merge(s.members().build.branch);
  await assert.rejects(s.add('check', { step: '1', lane: 'checker' }, 'housec'), /paused[\s\S]*3 agent runs/);
  assert.equal((await s.side('next', {}, 'housec')).next.do, 'rest');
  await assert.rejects(s.as('housec').pause(s.id, { resume: true, terminal: s.members().housec.terminal }), /only the person/i);
  await s.srv.pause(s.id, { resume: true, terminal: 't77' });
  assert.equal(sqBy(s), null);
  await a.lane('housec', { task: '1', lane: 'checker' });
  assert.equal(s.lists().tasks[0].lanes.checker.state, 'done');
});
const sqBy = (s) => { const p = s.run().pause; return p?.quota ? 'quota' : p?.quest ? 'you' : null; };

test('quota limit by what the provider shows: the tick pauses the quest when less is left than the plan keeps', async () => {
  const s = setup({ steps: THREE_STEPS, quests: TWO, limit: 'leave: 30%' });
  const shows = (percent) => fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': { claude: { report: { status: 'ok', observedAt: Date.now() / 1000, windows: [{ id: 'five_hour', name: '5 hours', percent, resetsAt: Date.now() / 1000 + 3600 }] } } } }));
  shows(20);
  await s.approve();
  await s.add('housec');
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  shows(71);
  s.srv.touchWatchdog(s.id);
  await s.srv.runWatchdogTick();
  assert.equal(sqBy(s), 'quota');
  assert.match(s.posts().at(-1).text, /paused[\s\S]*claude[\s\S]*29%|71%/i);
  await assert.rejects(s.add('trustc'), /paused/);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running', 'nobody is stopped');
});

test('a side quest\'s coordinator stops and switches only the agents it started, and records choices under its own name', async () => {
  const s = await running();
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  for (const name of ['build', 'housec', 'all']) await assert.rejects(s.call('swarm_kill', { name, force: true }, 'trustc'), /not in your side quest/, name);
  await assert.rejects(s.call('swarm_switch', { name: 'build', provider: 'codex', reason: 'x' }, 'trustc'), /not in your side quest/);
  assert.equal(s.members().build.status === 'killed', false);
  await s.call('swarm_kill', { name: 'build' }, 'housec');
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo', 'its lane is free again');
  await s.call('swarm_decide', { kind: 'made', what: 'x', why: 'y', evidence: 'z', undo: 'u' }, 'trustc');
  assert.equal(s.posts().at(-1).from, 'trustc');
  await assert.rejects(s.call('swarm_decide', { kind: 'stopped', step: '1', what: 'x', why: 'y' }, 'trustc'), /@coordinator/);
  await assert.rejects(s.call('swarm_report', { text: 'x' }, 'trustc'), /@coordinator/);
});

test('case, raise, change by name, and show: what a coordinator adds holds up its side quest until it is done', async () => {
  const s = await running();
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  await a.lane('housec', { task: '1', lane: 'checker' });
  await s.side('case', { text: 'the door opens' }, 'housec');
  await s.side('raise', { step: '2', level: 'Strict' }, 'housec');
  await s.side('raise', { step: '2', level: 'Quick' }, 'housec'); // a level only goes up
  const show = await s.side('show', {}, 'housec');
  assert.deepEqual(show.cases.filter((c) => c.text !== 'sign in and see everything').map((c) => c.text), ['it works', 'the door opens']);
  assert.equal(show.steps.find((t) => t.step === '2').level, 'Strict');
  s.commit(s.cwd, { 'src/p1/a.js': 'by hand\n' });
  assert.deepEqual((await s.side('change', { files: ['src/p1/a.js'], step: '1' }, 'housec')).recorded, ['src/p1/a.js']);
  assert.match((await s.side('show', {}, 'housec')).sideQuests[0].missing.join('\n'), /a\.js[\s\S]*the door opens/);
  await assert.rejects(s.side('change', { files: ['src/p1/a.js'], commit: '1234567' }, 'housec'), /git does not know/);
  await assert.rejects(s.side('dance', {}, 'housec'), /do is one of/);
  for (const name of ['build-1', 'check-2']) await assert.rejects(s.side('next', {}, name), /ask your coordinator/);
});

// ---- Whole quests, from the approval to the report ----

test('one goal: everything runs to the report, and what stopped is under "Needs you"', async () => {
  const s = await running({ quests: [...TWO, { name: 'Extra', coordinator: 'extrac', steps: '4' }], steps: [...THREE_STEPS, { id: 4 }] });
  const a = standIns(s);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /every side quest has to be finished or stopped/);
  await s.side('stop', { why: 'the service it needs is gone' }, 'extrac');
  const last = await a.all();
  assert.equal(last.coordinator.do, 'final', a.log.join('\n'));
  const text = await a.report();
  const needs = text.split('\n\n')[0];
  assert.match(needs, /^## Needs you\n[\s\S]*The side quest "Extra" is not finished: the service it needs is gone/);
  assert.match(needs, /Stopped: step 4 .*the service it needs is gone/);
  assert.equal(s.plan().stage, 'keep');
  assert.equal(s.posts().filter((p) => p.decision?.kind === 'stopped').length, 1);
});

test('separate tasks: two are delivered while the third is stuck, and a one-step task has no coordinator', async () => {
  const s = setup({ steps: [{ id: 1 }, { id: 2 }, { id: 3 }], kind: 'separate tasks', quests: [{ name: 'A', steps: '1' }, { name: 'B', steps: '2' }, { name: 'C', steps: '3' }] });
  await s.approve();
  const a = standIns(s);
  a.failing['s2.1'] = [1, 1, 1];
  const last = await a.all();
  assert.deepEqual(s.lists().quests.map((q) => [Boolean(q.locked), Boolean(q.delivered), Boolean(q.stopped)]), [[true, true, false], [false, false, true], [true, true, false]], a.log.join('\n'));
  assert.equal(s.posts().filter((p) => p.kind === 'delivered').length, 2);
  assert.equal(last.coordinator.do, 'final');
  assert.match(await a.report(), /The side quest "B" is not finished: .*still fails after 2 fix rounds/);
});

test('the orchestrator is gone: the side quests finish their own work, start the next coordinator, and a fresh one with an empty chat goes on', async () => {
  const s = await setup({ steps: THREE_STEPS, quests: TWO }).approve();
  const a = standIns(s);
  await s.add('housec');
  s.die('coordinator');
  assert.equal((await a.lead('housec')).do, 'nothing');
  assert.ok(s.members().trustc, 'the first side quest started the coordinator of the next');
  assert.equal((await a.lead('trustc')).do, 'nothing');
  assert.deepEqual(s.lists().quests.map((q) => Boolean(q.locked)), [true, true]);
  s.terminal('t50');
  const fresh = s.make('t50');
  await fresh.callTool('swarm_plan', { swarm_id: s.id, title: 'Q', coordinator_terminal: 't50' });
  const { next } = await fresh.callTool('swarm_side_quest', { swarm_id: s.id, do: 'next' });
  assert.equal(next.do, 'journey');
});

test('a change to a checked file opens its side quest again, wherever it was made, and the end waits for it', async () => {
  const s = await running();
  const a = standIns(s);
  assert.equal((await a.all()).coordinator.do, 'final');
  const ahead = s.commit(s.cwd, { 'src/p1/a.js': 'not checked out\n' });
  s.git('reset', '-q', '--hard', 'HEAD~1');
  await assert.rejects(s.call('swarm_report', { text: 'x', commit: ahead }), /src\/p1\/a\.js changed after it was checked/, 'the named commit is held against the lists, not what is checked out');
  s.commit(s.cwd, { 'src/p1/a.js': 'changed behind their back\n' });
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /src\/p1\/a\.js changed after it was checked/);
  const { recorded } = await s.side('change');
  assert.deepEqual(recorded, ['src/p1/a.js']);
  assert.deepEqual(s.lists().quests.map((q) => Boolean(q.locked)), [false, true], 'only that one');
  assert.match(s.sent('housec'), /Your next step: Start a checker/);
  assert.equal((await a.all()).coordinator.do, 'final', a.log.slice(-15).join('\n'));
  await a.report();
});
