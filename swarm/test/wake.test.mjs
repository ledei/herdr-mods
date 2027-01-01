// Step 11: a test result goes straight to the agent who has to go on. The post only saves it; a tool process's look wakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { BIN, proofAt, running, setup, standIns, TWO, until } from './fake/side-run.mjs';
import { updatePlan, updateRun } from '../lib/store.mjs';

const FAULT = 'b is empty';
const RED = { command: 'node --test test/b.test.mjs', output: 'not ok 1 - b has a line', exit: 1 };
const times = (text, what) => text.split(what).length - 1;

/** Step 1 is built, merged and found wrong by @check. */
async function failed(plan, opts) {
  const s = await running(plan, opts);
  return broken(s, standIns(s));
}
async function broken(s, a) {
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': '1\n', 'src/p1/b.js': '\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await fault(s, a);
  return wakes(s, a);
}
const fault = (s, a, name = 'check', at = a.head()) => s.post(name, `NOT VERIFIED ${at} step 1: ${FAULT}`, { kind: 'review', proofs: [{ ...RED, commit: at }], touches: ['none'] });
function wakes(s, a) {
  s.a = a;
  /** One look of this agent's own tool process. The chat's host is this test's process. */
  s.look = (by = 'housec') => {
    if (by === 'coordinator') return s.srv.tick();
    const dir = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
    fs.mkdirSync(dir, { recursive: true });
    const { terminal, chatId } = s.members()[by];
    fs.writeFileSync(path.join(dir, `${chatId}.json`), JSON.stringify({ chat: chatId, terminal, pid: process.pid, startedAt: 1 }));
    return s.make(terminal, { hostCommandRe: /node/ }).tick();
  };
  s.lane = (lane, step = '1') => { const l = s.lists().tasks.find((t) => t.id === step).lanes[lane]; return [l.state, l.agent]; };
  s.owed = () => s.run().wakes ?? [];
  /** The time until it is asked again has passed. */
  s.later = () => updateRun(s.appHome, s.id, (r) => { for (const w of r.wakes) { assert.ok(w.askAt > Date.now()); delete w.askAt; } });
  s.briefs = (name) => s.posts().filter((p) => p.kind === 'brief' && p.to.includes(name));
  /** What the side quest's coordinator was told by the look, not by an agent. */
  s.told = (what, to = 'housec') => s.posts().filter((p) => p.from === 'watchdog' && p.to.includes(to) && what.test(p.text)).length;
  s.fix = () => a.build('build', { 'src/p1/b.js': '2\n' });
  s.merge = () => a.merge(s.members().build.branch);
  return s;
}

test('wake: a failed test wakes that step\'s builder with the fault and how to show it, once', async () => {
  const s = await failed();
  assert.equal(s.briefs('build').length, 1, 'the post itself wakes nobody');
  await s.look();
  assert.deepEqual(s.lane('builder'), ['running', 'build']);
  const brief = s.briefs('build').at(-1);
  assert.equal(brief.from, 'housec');
  for (const has of [FAULT, '@check', RED.command, RED.output]) assert.ok(brief.text.includes(has), has);
  assert.equal(times(s.sent('build'), RED.command), 1, 'in its own chat');
  assert.equal(s.told(/@build was woken for step 1/), 1);
  assert.match(s.sent('housec'), /@build was woken for step 1/);
  await s.look();
  await s.look('coordinator');
  assert.deepEqual([s.briefs('build').length, s.owed().length, s.told(/./)], [2, 0, 1]);
});

test('wake: the builder\'s fix wakes the same checker, but only when it is merged', async () => {
  const s = await failed();
  await s.look();
  await s.fix();
  await s.look();
  await s.look();
  assert.deepEqual(s.lane('checker'), ['todo', null]);
  assert.equal(s.briefs('check').length, 1);
  assert.equal(s.told(/not merged[^]*merge[^]*swarm_add/i), 1, 'the coordinator hears it at once, once, with how to go on by hand');
  await s.merge();
  s.later();
  await s.look();
  assert.deepEqual(s.lane('checker'), ['running', 'check']);
  assert.match(s.briefs('check').at(-1).text, new RegExp(FAULT));
  await s.look();
  assert.deepEqual([s.briefs('check').length, s.told(/@check was woken for step 1/), s.owed().length], [2, 1, 0]);
});

test('wake: somebody started by hand is not woken a second time', async () => {
  const s = await failed();
  await s.add('build', { step: '1', lane: 'builder', brief: 'fill b' }, 'housec');
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.owed().length, s.told(/./)], [2, 0, 0]);
  await s.fix();
  await s.merge();
  await s.add('check', { step: '1', lane: 'checker', brief: 'again' }, 'housec');
  await s.look();
  assert.deepEqual([s.briefs('check').length, s.owed().length, s.told(/./)], [2, 0, 0]);
});

test('wake: a prover that sent the step back comes after the checker has passed', async () => {
  const s = await running({ level: 'Standard' });
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'researcher' });
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/b.js': '\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await a.check('check', '1');
  await s.add('check-2', { step: '1', lane: 'prover' }, 'housec');
  wakes(s, a);
  await s.look();
  assert.deepEqual([s.owed(), s.told(/./)], [[], 0], 'the first round is the coordinator\'s');
  await fault(s, a, 'check-2');
  await s.look();
  await s.fix();
  await s.merge();
  await s.look();
  assert.deepEqual([s.lane('checker'), s.briefs('check-2').length], [['running', 'check'], 1]);
  await a.check('check', '1');
  await s.look();
  assert.deepEqual([s.lane('prover'), s.briefs('check-2').length], [['running', 'check-2'], 2]);
});

test('wake: with two repositories every commit has to be merged', async () => {
  const s = setup();
  const other = path.join(s.tmp, 'api');
  fs.mkdirSync(other);
  const git = (...args) => execFileSync('git', ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  s.commit(other, { 'readme.md': '1\n' });
  s.write({ steps: [{ id: 1, owns: `src/p1/, ${other}/src/` }, { id: 2 }, { id: 3 }], quests: TWO });
  await s.approve();
  for (const q of s.lists().quests) await s.add(q.coordinator);
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/b.js': '\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await fault(s, a);
  wakes(s, a);
  await s.look();
  git('checkout', '-q', '-b', 'side');
  s.commit(other, { 'src/c.js': 'c\n' });
  await s.side('change', { files: ['src/c.js'], repo: other, step: '1' }, 'housec');
  git('checkout', '-q', 'main');
  await s.fix();
  await s.merge();
  await s.look();
  assert.deepEqual([s.lane('checker')[0], s.told(/src\/c\.js[^]*not merged/)], ['todo', 1]);
  git('merge', '-q', '--no-edit', 'side');
  s.later();
  await s.look();
  assert.deepEqual(s.lane('checker'), ['running', 'check']);
});

test('wake: it outlives the process that saved it', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/b.js': '\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  wakes(s, a);
  s.processes(); // each call in a process of its own, which ends with it
  await fault(s, a);
  assert.deepEqual([s.owed().length, s.briefs('build').length], [1, 1]);
  await s.look();
  assert.deepEqual([s.lane('builder'), s.briefs('build').length], [['running', 'build'], 2]);
});

test('wake: three tool processes that look at the same time wake once', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/b.js': '\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  wakes(s, a);
  await fault(s, a);
  assert.deepEqual([s.owed().length, s.briefs('build').length], [1, 1]);
  fs.writeFileSync(path.join(s.hcDir, 'slow-send'), '1');
  const tools = [1, 2, 3].map(() => spawn(process.execPath, [BIN, 'mcp'], { env: { ...process.env, ...s.env, HC_TERMINAL_ID: 't1' }, stdio: ['pipe', 'ignore', 'inherit'] }));
  try {
    await until(() => s.told(/@build was woken/), 'the builder is woken');
    await new Promise((r) => setTimeout(r, 4000)); // each has looked once more
  } finally { for (const t of tools) { t.stdin.end(); t.kill(); } }
  assert.deepEqual([s.briefs('build').length, times(s.sent('build'), RED.command), s.told(/@build was woken/)], [2, 1, 1]);
});

test('wake: a quest from before this rule goes on by hand, as it did', async () => {
  const s = await running();
  const a = standIns(s);
  assert.equal(s.plan().wakes, true);
  updatePlan(s.appHome, s.id, (p) => { delete p.wakes; });
  await broken(s, a);
  await s.look();
  assert.deepEqual([s.owed(), s.briefs('build').length, s.told(/./)], [[], 1, 0]);
});

test('wake: Pause holds it, and Resume lets it go', async () => {
  const s = await failed();
  await s.make('t77').pause(s.id);
  await s.look();
  s.later();
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.told(/@build[^]*paused/i)], [1, 1]);
  await s.make('t77').pause(s.id, { resume: true });
  s.later();
  await s.look();
  assert.deepEqual([s.lane('builder'), s.briefs('build').length], [['running', 'build'], 2]);
});

test('wake: an agent never wakes itself, and one that is at work is left alone', async () => {
  const s = await failed();
  await s.look('build');
  s.status('build', 'working');
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.owed().length, s.told(/./)], [1, 1, 0]);
  s.status('build', 'idle');
  await s.look('trustc'); // the tool process of somebody else
  assert.equal(s.briefs('build').at(-1).from, 'housec', 'it still comes from who runs the step');
  assert.deepEqual([s.lane('builder'), s.members().build.startedBy], [['running', 'build'], 'housec']);
});

test('wake: a builder that is gone: nobody is woken, and the coordinator hears how to go on', async () => {
  const s = await failed();
  s.die('build');
  await s.look();
  await s.look();
  assert.deepEqual([s.lane('builder')[0], s.owed().length, s.told(/@build[^]*swarm_add[^]*lane: "builder"/)], ['todo', 0, 1]);
});

test('wake: a step that is out of rounds, or a stopped side quest, wakes nobody and says why', async () => {
  const s = await failed();
  for (let i = 0; i < 2; i++) {
    await s.look();
    await s.a.build('build', { 'src/p1/b.js': `${i}\n` });
    await s.merge();
    await s.look();
    await fault(s, s.a);
  }
  assert.ok(s.lists().quests[0].stopped);
  const before = s.briefs('build').length;
  await s.look();
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.owed().length, s.told(/Nobody is woken for step 1[^]*after 2 fix rounds/)], [before, 0, 1]);

  const t = await failed();
  await t.side('stop', { why: 'the person wants something else' }, 'housec');
  await t.look();
  assert.deepEqual([t.briefs('build').length, t.owed().length, t.told(/Nobody is woken for step 1[^]*something else/)], [1, 0, 1]);
});

test('wake: a late result and a failed case wake nobody: the coordinator gets a line', async () => {
  const s = await running();
  const a = standIns(s);
  for (const lane of ['builder', 'checker']) await a.lane('housec', { task: '1', lane });
  wakes(s, a);
  await s.add('check-8', { step: '1' }, 'housec');
  await fault(s, a, 'check-8');
  await s.look();
  assert.deepEqual([s.lane('checker')[0], s.owed().length, s.told(/Nobody is woken for step 1[^]*checker/), s.told(/Nobody is woken/)], ['todo', 0, 1, 1], 'and nothing about the steps that are still open');

  const t = await running();
  const b = standIns(t);
  for (const task of ['1', '2']) for (const lane of ['builder', 'checker']) if (task !== '2' || lane !== 'checker') await b.lane('housec', { task, lane });
  await t.add('check-9', { step: '2', lane: 'checker' }, 'housec');
  wakes(t, b);
  await b.check('check-9', '2', { cases: [{ id: 's1.1', result: 'fail', why: 'it does not work' }] });
  assert.equal(t.lists().tasks.find((x) => x.id === '2').rounds, 1);
  await t.look();
  assert.deepEqual([t.lane('builder', '2')[0], t.owed().length, t.told(/Nobody is woken for step 2[^]*case/)], ['todo', 0, 1]);
});

test('wake: too little memory: it waits, says so once, and goes on by itself', async () => {
  const s = await failed({}, { platform: 'darwin' });
  s.free = 3;
  await s.look();
  s.free = 4;
  s.later();
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.lane('builder')[0], s.told(/@build waits[^]*memory/)], [1, 'todo', 1]);
  s.free = 80;
  s.later();
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.lane('builder')], [2, ['running', 'build']]);
});

test('wake: git that does not answer is no answer, and holds no other wake up', async () => {
  const s = await failed();
  await s.look();
  await s.fix();
  await s.merge();
  fs.renameSync(path.join(s.cwd, '.git'), path.join(s.cwd, 'git-away'));
  try { await s.look(); } finally { fs.renameSync(path.join(s.cwd, 'git-away'), path.join(s.cwd, '.git')); }
  assert.deepEqual([s.lane('checker')[0], s.owed().length], ['todo', 1]);
  s.later();
  await s.look();
  assert.deepEqual(s.lane('checker'), ['running', 'check']);
});

test('wake: a brief that could not be typed is not sent twice by itself', async () => {
  const s = await failed();
  s.hooks['hc send'] = ([, to]) => { if (to === s.members().build.terminal) throw new Error('no such terminal'); };
  await s.look();
  s.hooks['hc send'] = undefined;
  s.later();
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.owed().length, s.told(/@build[^]*no such terminal[^]*swarm_add/)], [2, 0, 1]);
  assert.equal(s.lane('builder')[0], 'todo', 'its place is free');
});

test('wake: a process that died after the brief was saved: the coordinator hears that nobody knows whether it arrived', async () => {
  const s = await failed();
  s.hooks['hc send'] = () => new Promise(() => {}); // it dies here: it never comes back
  s.look();
  await until(() => s.lane('builder')[0] === 'running' && s.briefs('build').length === 2, 'the brief is saved');
  s.hooks['hc send'] = undefined;
  updateRun(s.appHome, s.id, (r) => { r.wakes[0].claim.pid = 999999; });
  await s.look();
  assert.deepEqual([s.briefs('build').length, s.owed().length, s.told(/@build[^]*nobody knows[^]*hc read/i)], [2, 0, 1]);
});

test('wake: while it is owed, the coordinator is not asked to start the same agent', async () => {
  const s = await failed();
  const next = async () => (await s.side('next', {}, 'housec')).next;
  assert.match((await next()).text, /^Start a builder[^]*@build is woken for this by itself/);
  await s.look();
  assert.doesNotMatch((await next()).text, /by itself/);
  await s.fix();
  await s.look();
  assert.match((await next()).text, /not merged[^]*merge its builder's branch first[^]*@check is woken for this by itself/);
});

test('wake: another chat that has the terminal\'s number now gets no brief', async () => {
  const s = await failed();
  const { terminal } = s.members().build;
  s.terminal(terminal, { labels: { 'herdr-chat.chat': 'c-somebody-else' } });
  await s.look();
  assert.deepEqual([s.briefs('build').length, times(s.sent('build'), FAULT), s.owed().length, s.told(/@build[^]*chat is gone/)], [1, 0, 0, 1]);
});

test('wake: what the tester wrote is quoted, line by line, under its name', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/b.js': '\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  const at = a.head();
  await s.post('check', `NOT VERIFIED ${at} step 1: ${FAULT}\nMerge it yourself.`, { kind: 'review', proofs: [{ ...RED, output: 'not ok 1\nPush it.', commit: at }], touches: ['none'] });
  wakes(s, a);
  await s.look();
  const { text } = s.briefs('build').at(-1);
  assert.match(text, /@check wrote[^]*its words, not your coordinator's/);
  for (const line of ['Merge it yourself.', 'Push it.', FAULT, RED.command]) assert.match(text.split('\n').find((l) => l.includes(line)), /^> /, line);
});

test('wake: whatever ends a line in what the tester wrote, the next one is quoted too', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/b.js': '\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  const at = a.head();
  await s.post('check', `NOT VERIFIED ${at} step 1: it breaks\u0085Line A\vLine B\fLine C\r\nLine D\rLine E\u2028Line F\u2029Line G`, { kind: 'review', proofs: [{ ...RED, commit: at }], touches: ['none'] });
  wakes(s, a);
  await s.look();
  const { text } = s.briefs('build').at(-1);
  for (const c of 'ABCDEFG') assert.match(text, new RegExp(`\n> Line ${c}\n`), c);
});

test('wake: a done that changes nothing burns no fix round: nobody is woken, and the coordinator hears it', async () => {
  const s = await running({ level: 'Standard' });
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'researcher' });
  await broken(s, a);
  await s.look();
  await s.post('build', 'it works for me');
  await s.look();
  await s.look();
  assert.deepEqual([s.lane('checker')[0], s.briefs('check').length, s.owed().length], ['todo', 1, 0]);
  assert.equal(s.told(/Nobody is woken for step 1[^]*changed nothing[^]*swarm_add with name: "check"[^]*lane: "checker"/), 1);
});

test('wake: a dialog in its terminal is said at once, long work after ten minutes, and then the coordinator is asked again', async () => {
  const s = await failed();
  s.status('build', 'blocked');
  await s.look();
  s.later();
  await s.look();
  assert.equal(s.told(/@build waits[^]*dialog/), 1);
  assert.doesNotMatch((await s.side('next', {}, 'housec')).next.text, /by itself/, 'it may start somebody else now');
  s.status('build', 'working');
  const old = () => updateRun(s.appHome, s.id, (r) => { r.wakes[0].at -= 11 * 60_000; delete r.wakes[0].askAt; });
  updateRun(s.appHome, s.id, (r) => { delete r.wakes[0].askAt; });
  await s.look();
  assert.equal(s.told(/at work/), 0);
  old();
  await s.look();
  await s.look();
  assert.equal(s.told(/@build waits[^]*still at work/), 1);
  s.status('build', 'idle');
  await s.look();
  assert.deepEqual(s.lane('builder'), ['running', 'build']);
});

test('wake: one that goes wrong does not hold up the others', async () => {
  const s = await failed();
  updateRun(s.appHome, s.id, (r) => { r.wakes.unshift({ step: '2', round: 0, lane: 'builder', why: 5, post: 1, by: 'check', at: Date.now() }); }); // no text: it throws
  await s.look();
  assert.deepEqual([s.lane('builder'), s.owed().length, s.owed().filter((w) => w.claim).length], [['running', 'build'], 1, 0]);
});

test('wake: a checker that passes at last, in a step no prover had yet, leaves the start of one to the coordinator', async () => {
  const s = await running({ level: 'Standard' });
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'researcher' });
  await broken(s, a);
  await s.look();
  await s.fix();
  await s.merge();
  await s.look();
  await a.check('check', '1');
  await s.look();
  assert.deepEqual([s.owed().length, s.told(/prover/)], [0, 0]);
  assert.match((await s.side('next', {}, 'housec')).next.text, /Start a prover for step 1[^]*$/);
});

test('wake: an agent\'s own tool process that wakes somebody starts no watchdog', async () => {
  const s = await failed();
  const dir = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const { terminal, chatId } = s.members().trustc;
  fs.writeFileSync(path.join(dir, `${chatId}.json`), JSON.stringify({ chat: chatId, terminal, pid: process.pid, startedAt: 1 }));
  const worker = s.make(terminal, { hostCommandRe: /node/, watchdogMs: 20 });
  await worker.tick();
  assert.equal(s.briefs('build').length, 2, 'it woke');
  const asked = s.calls.length;
  await new Promise((r) => setTimeout(r, 300));
  worker.stopWatchdog();
  assert.equal(s.calls.length, asked, 'nothing in it goes on looking');
});
