// The team hears a changed plan before the person does: versions, answers, and what still stands in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { changedLines, readAnswer, showLines, teamState } from '../lib/plan-versions.mjs';
import { readMembers, readPlan, readPosts, updatePlan } from '../lib/store.mjs';

// ---- The pure part ----

test('readAnswer: the verdict stands at the start of the post, for the number it names', () => {
  assert.deepEqual(readAnswer('v3 fine, I read the send path'), { n: 3, verdict: 'fine', says: true });
  assert.deepEqual(readAnswer('@coordinator **V12 change**: step 2 has no test\nmore lines'), { n: 12, verdict: 'change', says: true });
  assert.equal(readAnswer('v3 change').says, false, 'nothing about what is wrong');
  assert.equal(readAnswer('v3 fine.').says, false);
  assert.equal(readAnswer('v3 fine\nI read the send path').says, true, 'on the next line');
  for (const text of ['I think v3 fine', 'v3 is fine', 'v3 changes nothing here', 'v3 finest', 'fine', '', undefined, 'v3.1 fine by me']) assert.equal(readAnswer(text), null, String(text));
  const t0 = performance.now();
  for (const odd of ['@_', '@__ ', '> ', '@a_']) readAnswer(odd.repeat(20_000));
  assert.ok(performance.now() - t0 < 500, 'quick on long odd text: any agent writes it');
});

test('changedLines: what went and what came, with line numbers, in order', () => {
  assert.deepEqual(changedLines('a\nb\nc\n', 'a\nB\nc\nd\n'), [{ sign: '-', at: 2, text: 'b' }, { sign: '+', at: 2, text: 'B' }, { sign: '+', at: 4, text: 'd' }]);
  assert.deepEqual(changedLines('same\n', 'same\n'), []);
  assert.deepEqual(changedLines('', 'one\n').map((l) => l.sign + l.text), ['+one']);
  assert.deepEqual(changedLines('x\ny\nx\n', 'x\nx\n'), [{ sign: '-', at: 2, text: 'y' }]);
  assert.deepEqual(changedLines('a', 'a\n'), [{ sign: '+', at: 2, text: '' }], 'never an empty answer for two texts that differ');
});

test('changedLines: a very long plan stays quick and loses no line', () => {
  const many = (mark) => Array.from({ length: 20_000 }, (_, i) => `${mark} ${i}`).join('\n');
  const t0 = performance.now();
  const lines = changedLines(`top\n${many('a')}\nend`, `top\n${many('b')}\nend`);
  assert.ok(performance.now() - t0 < 2000);
  assert.deepEqual([lines.filter((l) => l.sign === '-').length, lines.filter((l) => l.sign === '+').length], [20_000, 20_000]);
});

test('showLines: in a code block that no line of the plan can close, and it says what it leaves out', () => {
  const text = showLines(changedLines('', '```sh\nnpm ci\n```'));
  assert.match(text, /^````diff\n[^]*\+ ```sh[^]*\n````$/);
  const long = showLines(changedLines('', Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n')));
  assert.ok(long.length < 14_000);
  assert.match(long, /and \d+ more changed lines/);
});

const member = (briefSeq, more = {}) => ({ briefSeq, status: 'working', ...more });
const sent = (n, seq, more = {}) => ({ n, seq, at: seq, why: 'x', ...more });
/** `brief` is which agent of that name it was: the number of its brief. */
const answer = (seq, from, n, verdict = 'fine', brief = from === 'risk' ? 2 : 1) => ({ seq, from, text: `v${n} ${verdict}, words here`, version: { n, verdict, brief } });
const state = (list, members, posts = [], more = {}) => teamState({ list, excused: [], noes: [], ...more }, members, posts);

test('teamState: without a version nobody owes anything', () => {
  const s = state([], { map: member(1) });
  assert.deepEqual([s.newest, s.owing, s.open, s.excused, s.stopped], [null, [], [], [], []]);
});

test('teamState: everyone alive owes an answer to the newest version, challengers too, and an older one does not count', () => {
  const members = { map: member(1), risk: member(2, { role: 'challenger' }), gone: member(3, { status: 'killed' }) };
  const list = [sent(0, 5), sent(1, 5), sent(2, 9)];
  const s = state(list, members, [answer(7, 'map', 1), answer(10, 'risk', 2)]);
  assert.deepEqual([s.newest.n, s.owing, s.stopped], [2, ['map'], ['gone']]);
  assert.equal(s.answered('map'), 1);
  assert.equal(s.answered('risk'), 2);
});

test('teamState: the first accepted plan asks only who joined after it', () => {
  const list = [sent(1, 5, { first: true })];
  const s = state(list, { map: member(1), late: member(6), left: member(2, { status: 'killed' }) });
  assert.deepEqual([s.owing, s.stopped], [['late'], []]);
});

test('teamState: a name that is used again answers for itself', () => {
  const s = state([sent(1, 5)], { map: member(8) }, [answer(6, 'map', 1)]);
  assert.deepEqual(s.owing, ['map']);
});

test('teamState: a typo asks nobody again and closes nothing', () => {
  const list = [sent(1, 5), sent(2, 9, { typo: true })];
  const s = state(list, { map: member(1), risk: member(2), ux: member(3) }, [answer(6, 'map', 1), answer(7, 'risk', 1, 'change')]);
  assert.deepEqual([s.newest.n, s.asks.n, s.owing], [2, 1, ['ux']]);
  assert.deepEqual(s.open.map((p) => p.seq), [7]);
});

test('teamState: a change stays open until a later version, a no, or its own author takes it back', () => {
  const members = { map: member(1), risk: member(2) };
  const change = answer(6, 'map', 1, 'change');
  const open = (list, posts, more) => state(list, members, posts, more).open.map((p) => p.seq);
  assert.deepEqual(open([sent(1, 5)], [change]), [6]);
  assert.deepEqual(open([sent(1, 5), sent(2, 9)], [change]), [], 'a new version');
  assert.deepEqual(open([sent(1, 5)], [change], { noes: [{ post: 6, why: 'x' }] }), [], 'a no');
  assert.deepEqual(open([sent(1, 5)], [change, answer(7, 'map', 1)]), [], 'taken back');
  assert.deepEqual(open([sent(1, 5)], [change, answer(7, 'risk', 1)]), [6], 'not by somebody else');
  assert.deepEqual(open([sent(1, 5), sent(2, 5)], [answer(6, 'map', 2, 'change'), answer(7, 'map', 1)]), [6], 'not by a late word on an older version');
  assert.deepEqual(open([sent(1, 5), sent(2, 5)], [change]), [6], 'also when it is about an older version');
  assert.deepEqual(state([sent(1, 5)], { map: member(8) }, [change, answer(9, 'map', 1, 'fine', 8)]).open.map((p) => p.seq), [6], 'not by the next agent of that name');
  assert.deepEqual(state([sent(1, 5)], { map: member(1, { status: 'killed' }) }, [change]).open.map((p) => p.seq), [6], 'stopping an agent does not settle what it said');
});

test('teamState: an excuse counts for its version and its agent only', () => {
  const excused = [{ n: 1, name: 'map', briefSeq: 1, reason: 'out of quota' }];
  const at = (list, m, posts = []) => { const s = state(list, { map: m }, posts, { excused }); return [s.owing, s.excused.map((e) => e.reason)]; };
  assert.deepEqual(at([sent(1, 5)], member(1)), [[], ['out of quota']]);
  assert.deepEqual(at([sent(1, 5), sent(2, 7, { typo: true })], member(1)), [[], ['out of quota']], 'a typo asks nobody');
  assert.deepEqual(at([sent(1, 5), sent(2, 9)], member(1)), [['map'], []]);
  assert.deepEqual(at([sent(1, 5)], member(8)), [['map'], []], 'somebody new under the name');
  assert.deepEqual(at([sent(1, 5)], member(1), [answer(6, 'map', 1)]), [[], []], 'it answered after all');
});

// ---- In a quest ----

const STEP = (n, name, owner, owns) => `### Step ${n}: ${name}\n- owner: ${owner}\n- owns: ${owns}\n- done: tests pass\n\n`;
const TAIL = '## Done when\n- `npm test` ends with 0 failures\n\n## Agents\n- size: medium\n- core-dev (builder): claude opus high, because it is the riskiest part\n- check (verifier): claude opus high, because it has to find what others missed\n\n## Proof\n- Level: Quick\n- Touches: none\n\n## Eval\n1. It works.\n\n## What the Council settled\n- Disputed: none\n';
const PLAN = `# Plan\n\nThe queue is written once.\n\n${STEP(1, 'core', 'core-dev', 'src/core/')}${TAIL}`;
const BUILD = '## Recipe\n- kind: build\n- others depend on: none\n'; // what a quest with that recipe has to say in its plan
const TWICE = PLAN.replace('written once', 'written twice');
const MINUTE = 60_000;

/** A quest in a temporary home with made-up terminals and a clock of its own. t1 is the coordinator's. */
function setup() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-versions-')));
  const appHome = path.join(tmp, 'app');
  const planFile = path.join(tmp, 'my-plan.md');
  fs.writeFileSync(planFile, PLAN);
  const clock = { at: Date.UTC(2026, 0, 5, 9) };
  const live = new Map([['t1', { address: 't1', state: 'live', status: 'idle', labels: {} }]]);
  const s = { tmp, appHome, planFile, clock, live, sent: [], deaf: new Set() };
  let n = 10;
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const exec = async (file, args) => {
    if (file === 'which') return ok(`/bin/${args[0]}\n`);
    if (file === 'git') return { code: 128, stdout: '', stderr: 'not a git repository' };
    if (file !== 'hc') return ok('{}');
    if (args[0] === 'run') {
      const address = `t${++n}`;
      live.set(address, { address, state: 'live', status: 'idle', labels: {} });
      return ok(JSON.stringify({ address }));
    }
    if (args[0] === 'kill') live.delete(args[1]);
    if (args[0] === 'send') {
      if (s.deaf.has(args[1])) return { code: 1, stdout: '', stderr: 'no' };
      s.sent.push({ to: args[1], text: args[2] });
    }
    if (args[0] === 'get') return live.has(args[1]) ? ok(JSON.stringify(live.get(args[1]))) : { code: 1, stdout: '', stderr: '' };
    if (args[0] === 'ls') return ok(JSON.stringify({ terminals: [...live.values()] }));
    return ok();
  };
  const env = { PATH: process.env.PATH, HOME: tmp, NOVA_WORKTREES_FILE: path.join(tmp, 'wt.md') };
  s.make = (terminal, more = {}) => createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], now: () => clock.at, env: { ...env, HC_TERMINAL_ID: terminal }, ...more });
  s.srv = s.make('t1');
  s.call = (tool, args = {}, srv = s.srv) => srv.callTool(tool, { swarm_id: s.id, ...args });
  s.plan = () => readPlan(appHome, s.id);
  s.members = () => readMembers(appHome, s.id).members;
  s.member = (name) => s.members()[name];
  s.posts = () => readPosts(appHome, s.id);
  s.dir = () => path.join(appHome, 'data', 'herdr-swarm', s.id);
  s.read = () => fs.readFileSync(planFile, 'utf8');
  s.write = (text) => fs.writeFileSync(planFile, text);
  s.edit = (f) => updatePlan(appHome, s.id, f);
  s.add = (name, args = {}) => s.call('swarm_add', { name, provider: 'claude', workspace: 'reviewer', role: 'researcher', brief: 'read', task: 'read', ...args });
  s.post = (from, text, args = {}) => s.call('swarm_post', { from, to: ['coordinator'], text, ...args }, s.make(s.member(from)?.terminal ?? 't1'));
  s.fine = async (...list) => { for (const [name, v] of list) await s.post(name, `v${v} fine, I read the send path again`); };
  s.propose = () => s.call('swarm_propose');
  s.failures = async () => ((await s.propose()).failures ?? []).join('\n');
  s.start = async (names = ['map'], args = {}) => {
    if (args.recipe) s.write(`${PLAN}\n${BUILD}`);
    s.id = (await s.srv.callTool('swarm_plan', { title: 'Q', cwd: tmp, coordinator_terminal: 't1', plan_file: planFile, ...args })).swarmId;
    for (const name of names) await s.add(name);
    return s;
  };
  /** Two researchers who have held their Council. */
  s.council = async (names = ['map', 'risk'], args = {}) => {
    await s.start(names, args);
    for (const name of names) await s.post(name, `the ${name} finding holds`, { kind: 'done' });
    await s.call('swarm_council');
    for (const [i, name] of names.entries()) {
      const mate = names[(i + 1) % names.length];
      const found = s.posts().find((p) => p.from === mate && p.text.includes('finding holds'));
      await s.post(name, `#${found.seq} "the ${mate} finding holds" only for new quests, because old ones have no stage field at all.`, { to: [mate] });
    }
    for (const name of names) await s.post(name, 'Disputed: none', { kind: 'done' });
    return s;
  };
  return s;
}

test('propose: the first plan after a Council needs no extra round, and is version 1 once it is accepted', async () => {
  const s = await setup().council();
  s.write('# Not a plan');
  assert.notEqual(await s.failures(), '');
  assert.equal(fs.existsSync(path.join(s.dir(), 'versions.json')), false, 'a refused plan is no version');
  s.write(PLAN);
  const before = s.posts().length;
  assert.equal(await s.failures(), '');
  assert.equal(s.posts().length, before, 'nothing to tell');
  assert.equal(await s.failures(), '', 'and the same plan again');
  assert.equal(fs.readFileSync(path.join(s.dir(), 'versions', 'v1.md'), 'utf8'), PLAN);
});

test('propose: a text the team was not sent is refused with its lines while somebody lives, and is a version when nobody does', async () => {
  const s = await setup().start();
  assert.equal(await s.failures(), '');
  s.write(TWICE);
  const said = await s.failures();
  assert.match(said, /not v1[^]*- The queue is written once\.[^]*\+ The queue is written twice\.[^]*swarm_plan[^]*change_file/);
  assert.equal(s.plan().council.state, 'awaiting_approval', 'a refusal changes nothing');
  await s.call('swarm_kill', { name: 'map' });
  assert.equal(await s.failures(), '');
  assert.match(s.posts().at(-1).text, /@map was stopped and has not answered v2/, 'the person sees who never said anything');
  assert.deepEqual([s.posts().at(-1).from, s.posts().at(-1).to], ['council', []]);
});

test('propose: a line ending or a byte order mark is no new text, and neither is another path', async () => {
  const s = await setup().start();
  await s.propose();
  s.write(`\ufeff${PLAN.replaceAll('\n', '\r\n')}`);
  assert.equal(await s.failures(), '');
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, PLAN);
  await s.call('swarm_plan', { title: 'Q', plan_file: other });
  assert.equal(await s.failures(), '');
});

test('propose: who joins after a plan was accepted has to answer, a challenger too, without a new round', async () => {
  const s = await setup().council(undefined, { recipe: 'build' });
  assert.equal(await s.failures(), '');
  await s.add('late');
  await s.add('doubt', { role: 'challenger' });
  const said = await s.failures();
  assert.match(said, /@late, @doubt ha(s|ve) not answered v1/);
  assert.match(said, /swarm_council with without: \["late"\][^\n]*reason/, 'and there is a way on');
  assert.doesNotMatch(said, /discussed their findings/);
});

test('propose: a quest with the older rules, or none, goes on as before', async () => {
  for (const change of [(p) => { p.rules = 1; }, (p) => { delete p.rules; }]) {
    const s = await setup().start();
    fs.rmSync(path.join(s.dir(), 'approved.json'));
    s.edit(change);
    assert.equal(await s.failures(), '');
    s.write(TWICE);
    assert.equal(await s.failures(), '');
    assert.equal(fs.existsSync(path.join(s.dir(), 'versions.json')), false);
    await s.srv.approve(s.id);
    assert.equal(s.plan().stage, 'forge');
  }
});
