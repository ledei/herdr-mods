// The team hears a changed plan before the person does: versions, answers, and what still stands in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { changedLines, lostLines, readAnswer, showLines, teamState } from '../lib/plan-versions.mjs';
import { appendPost, readMembers, readPlan, readPosts, updateMembers, updatePlan, updateRun } from '../lib/store.mjs';

// ---- The pure part ----

test('readAnswer: the verdict stands at the start of the post, for the number it names', () => {
  assert.deepEqual(readAnswer('v3 fine, I read the send path'), { n: 3, verdict: 'fine', says: true });
  assert.deepEqual(readAnswer('@coordinator **V12 change**: step 2 has no test\nmore lines'), { n: 12, verdict: 'change', says: true });
  assert.equal(readAnswer('v3 change').says, false, 'nothing about what is wrong');
  assert.equal(readAnswer('v3 fine.').says, false);
  assert.equal(readAnswer('v3 fine\nI read the send path').says, true, 'on the next line');
  for (const text of ['I think v3 fine', 'v3 is fine', 'v3 changes nothing here', 'v3 finest', 'fine', '', undefined, 'v3.1 fine by me']) assert.equal(readAnswer(text), null, String(text));
  for (const text of ['v3 fine? I have not read it yet', 'v3 **fine**? not sure', 'v3 fine ? not sure', 'v3 fine-print: step 1 is wrong', 'v3 fine/change, step 1', 'v3 change-log looks good here']) assert.equal(readAnswer(text).says, false, `${text}: no clear answer`);
  for (const text of ['v3 fine: I read it', 'v3 **fine**, I read it', 'v3 fine - I read it', 'v3 fine (I read it)', 'v3 fine. Is step 2 yours? I read it', 'v3 fine — I read it']) assert.equal(readAnswer(text).says, true, text);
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

test('lostLines: whole lines with their indentation, and each copy counts; a line that only moved is not lost', () => {
  const lost = (a, b) => lostLines(a, b).map((l) => `${l.at} ${l.text}`);
  assert.deepEqual(lost('a\nb\nc', 'c\na\nb'), []);
  assert.deepEqual(lost('one\n- after: Step 1\ntwo\n- after: Step 1\nend', 'one\n- after: Step 1\ntwo\nend'), ['4 - after: Step 1']);
  assert.deepEqual(lost('one\n  - note', 'one\n- note'), ['2   - note']);
  assert.deepEqual(lost('one\n\ntwo', 'one\ntwo'), [], 'an empty line is nothing to lose');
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
  s.report = async (...names) => { for (const name of names) await s.post(name, `the ${name} finding holds\nDisputed: none`, { kind: 'done' }); };
  /** `names` take up a finding of the next one and sign off. */
  s.discuss = async (names, all = names) => {
    for (const name of names) {
      const mate = all[(all.indexOf(name) + 1) % all.length];
      const found = s.posts().findLast((p) => p.from === mate && p.text.startsWith(`the ${mate} finding holds`));
      await s.post(name, `#${found.seq} "the ${mate} finding holds" only for new quests, because old ones have no stage field at all.`, { to: [mate] });
    }
    for (const name of names) await s.post(name, 'Disputed: none', { kind: 'done' });
  };
  /** A new agent under the name of one that stopped. */
  s.replace = async (...names) => { for (const name of names) { await s.call('swarm_kill', { name }); await s.add(name); await s.report(name); } };
  /** Two researchers who have held their Council. */
  s.council = async (names = ['map', 'risk'], args = {}) => {
    await s.start(names, args);
    await s.report(...names);
    await s.call('swarm_council');
    await s.discuss(names);
    return s;
  };
  /** What a process leaves that is killed at once after it renamed a file for which `at` is true, while `f` runs. */
  s.killed = async (at, f) => {
    const rename = fs.renameSync;
    const aside = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-killed-'));
    let done = false;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (done || !at(from, to)) return;
      done = true;
      fs.cpSync(tmp, aside, { recursive: true });
    };
    try { await f(); } finally { fs.renameSync = rename; }
    assert.ok(done, 'it came to that point');
    for (const x of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, x), { recursive: true });
    fs.cpSync(aside, tmp, { recursive: true });
    fs.rmSync(aside, { recursive: true });
    fs.rmSync(path.join(appHome, 'data', 'herdr-swarm', '.locks'), { recursive: true, force: true }); // of a dead process, so it counts for nothing
  };
  /** The same at once after the new text got the name of the plan file ('linked'), after the call's own post ('posted'), or after a post by the agent `when` names. */
  s.killedAt = async (when, f) => {
    const [name, hit] = when === 'linked' ? ['linkSync', (from, to) => to === planFile && from.endsWith('.new')] : ['appendFileSync', (file, data) => path.basename(String(file)) === 'board.jsonl' && String(data).includes(`"from":"${when === 'posted' ? 'council' : when}"`)];
    const real = fs[name];
    const aside = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-killed-'));
    let done = false;
    fs[name] = (...args) => { real(...args); if (!done && hit(...args)) { done = true; fs.cpSync(tmp, aside, { recursive: true }); } };
    try { await f(); } finally { fs[name] = real; }
    assert.ok(done, 'it came to that point');
    for (const x of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, x), { recursive: true });
    fs.cpSync(aside, tmp, { recursive: true });
    fs.rmSync(aside, { recursive: true });
    fs.rmSync(path.join(appHome, 'data', 'herdr-swarm', '.locks'), { recursive: true, force: true });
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

// ---- Sending a version ----

/** A quest whose plan was accepted once, so version 1 exists, and a file of the coordinator's own to change it in. */
async function proposed(names = ['map', 'risk'], args = {}) {
  const s = setup();
  await (names.length === 2 ? s.council(names, args) : s.start(names, args));
  assert.equal(await s.failures(), '');
  return withDraft(s);
}
function withDraft(s) {
  s.draft = path.join(s.tmp, 'draft.md');
  s.send = (text, args = {}) => {
    fs.writeFileSync(s.draft, text);
    return s.call('swarm_plan', { title: 'Q', change: 'the queue is written twice, because a crash lost one', change_file: s.draft, ...args });
  };
  s.plans = (args) => s.call('swarm_plan', { title: 'Q', ...args });
  s.to = (name) => s.sent.filter((x) => x.to === (name === 'coordinator' ? 't1' : s.member(name).terminal)).map((x) => x.text);
  s.design = (html) => {
    const canvas = path.join(s.tmp, 'canvas');
    fs.mkdirSync(canvas, { recursive: true });
    fs.writeFileSync(path.join(canvas, 'canvas.json'), '{}');
    fs.writeFileSync(path.join(canvas, 'Home.dc.html'), html);
    s.srv.design(s.id, 'add', ['--canvas', canvas, '--board', 'Home']);
  };
  s.beside = () => fs.readdirSync(s.tmp).filter((f) => f.startsWith('my-plan.')).sort();
  return s;
}
const LINE = 'The queue is written once.';
const NEW = 'The queue is written twice.';

test('send: every agent gets the lines that changed, the plan file has the new text, and the quest is drafted again', async () => {
  const s = await proposed(['map', 'risk'], { recipe: 'build' });
  await s.add('doubt', { role: 'challenger' });
  await s.fine(['doubt', 1]);
  assert.equal(await s.failures(), '');
  s.sent.length = 0;
  const text = `${TWICE}\n${BUILD}`;
  const r = await s.send(text, { on: 1 });
  assert.equal(r.version, 2);
  assert.equal(s.read(), text);
  assert.deepEqual([s.plan().stage, s.plan().council.state], ['archive', 'drafting']);
  assert.ok(s.plan().council.round, 'the finished Council stays');
  assert.equal(s.plan().title, 'Q');
  for (const name of ['map', 'risk', 'doubt']) {
    const [text, ...more] = s.to(name);
    assert.deepEqual(more, [], name);
    assert.match(text, new RegExp(`v2: the queue is written twice, because a crash lost one[^]*- ${LINE}[^]*\\+ ${NEW}[^]*v2 fine[^]*v2 change`));
  }
  assert.deepEqual(s.to('coordinator'), []);
  assert.deepEqual(r.versions.not_answered, ['map', 'risk', 'doubt']);
  assert.match(await s.failures(), /@map, @risk, @doubt have not answered v2/);
  await s.fine(['map', 2], ['risk', 2], ['doubt', 2]);
  assert.equal(await s.failures(), '');
  assert.equal((await s.srv.approve(s.id)).stage, 'forge');
  assert.deepEqual(s.beside(), ['my-plan.md'], 'nothing is left beside the plan');
});

test('send: two changes before anyone has answered: only the newest is asked for, with all lines since the last answer', async () => {
  const s = await proposed();
  await s.send(TWICE, { on: 1 });
  await s.fine(['map', 2]);
  s.sent.length = 0;
  await s.send(TWICE.replace('# Plan', '# Plan\n\nA second line.'), { on: 2, change: 'say more' });
  assert.match(s.to('map')[0], /since v2:/);
  assert.doesNotMatch(s.to('map')[0], /written twice/, 'it knows that already');
  assert.match(s.to('risk')[0], /v2: the queue[^]*v3: say more[^]*A second line[^]*written twice/);
  const { note } = await s.post('risk', 'v2 fine, I read the send path');
  assert.match(note, /does not count for v3/);
  assert.match(await s.failures(), /@map, @risk have not answered v3/);
  await s.fine(['map', 3], ['risk', 3]);
  assert.equal(await s.failures(), '');
});

test('send: the first version may come before any proposal, and lines of the plan file that would go are shown first', async () => {
  const s = withDraft(await setup().start());
  s.write(PLAN.replace(LINE, `${LINE}\nOnly on Mondays.`));
  await assert.rejects(s.send(TWICE), (e) => {
    s.mark = /took: "([0-9a-f]+)"/.exec(e.message)[1];
    return /may have written them[^]*- The queue is written once\.\n[^\n]*- Only on Mondays\./.test(e.message);
  });
  assert.match(s.read(), /Only on Mondays/);
  assert.equal(fs.existsSync(path.join(s.dir(), 'versions.json')), false);
  s.sent.length = 0;
  const r = await s.send(TWICE, { took: s.mark });
  assert.equal(r.version, 1);
  assert.deepEqual(r.left_out, [LINE, 'Only on Mondays.']);
  assert.match(fs.readFileSync(r.kept, 'utf8'), /Only on Mondays/);
  assert.match(s.to('map')[0], /before it was first sent[^]*- Only on Mondays\./);
  assert.match(await s.failures(), /@map has not answered v1/);
  await s.fine(['map', 1]);
  assert.equal(await s.failures(), '');
});

test('send: a first version that only adds lines needs no second look', async () => {
  const s = withDraft(await setup().start());
  assert.equal((await s.send(PLAN.replace(LINE, `${LINE}\nAnd read once.`))).version, 1);
  assert.match(s.read(), /And read once/);
});

test('send: a version does not take the place of a Council that was not finished, whoever joined when', async () => {
  const never = /have not discussed their findings/;
  const text = `${PLAN}\nMore.\n`;
  const all = async (s, names, n) => { for (const name of names) await s.post(name, `v${n} fine, I read it all`); return s.failures(); };

  const before = withDraft(await setup().start(['map', 'risk']));
  await before.report('map', 'risk');
  await before.send(text);
  assert.match(await all(before, ['map', 'risk'], 1), never, 'both were there before it was sent');

  const after = withDraft(await setup().start([]));
  await after.send(text);
  for (const name of ['map', 'risk']) { await after.add(name); await after.report(name); }
  assert.match(await all(after, ['map', 'risk'], 1), never, 'both joined after it');
  await after.call('swarm_council');
  await after.discuss(['map', 'risk']);
  assert.equal(await after.failures(), '');

  for (const which of [['risk'], ['map', 'risk']]) {
    const s = withDraft(await setup().start(['map', 'risk']));
    await s.report('map', 'risk');
    await s.send(text);
    await s.replace(...which);
    assert.match(await all(s, ['map', 'risk'], 1), never, `${which} replaced after it`);
  }

  const second = await proposed(['map']);
  await second.add('risk');
  await second.report('risk');
  assert.match(await all(second, ['risk'], 1), never, 'the first one was alone when its plan was accepted');
});

test('send: a round that was open when somebody was replaced is not a Council that was held', async () => {
  for (const spoken of [[], ['map']]) {
    const s = withDraft(await setup().start(['map', 'risk', 'ux']));
    await s.report('map', 'risk', 'ux');
    await s.call('swarm_council');
    await s.discuss(spoken, ['map', 'risk', 'ux']);
    await s.send(`${PLAN}\nMore.\n`);
    await s.replace('risk');
    await s.fine(['map', 1], ['risk', 1], ['ux', 1]);
    assert.match(await s.failures(), /have not discussed their findings/);
    assert.deepEqual((await s.call('swarm_council')).members.toSorted(), ['map', 'risk', 'ux']);
    await s.discuss(['map', 'risk', 'ux']);
    assert.equal(await s.failures(), '');
  }
});

test('send: who skips the Council is decided by how it stood when the agent joined', async () => {
  const never = /have not discussed their findings/;
  const joins = async (s, name) => { await s.add(name); await s.report(name); };
  const cases = {
    'the silent one of two is replaced': [2, never, async (s) => { await s.discuss(['map'], ['map', 'risk']); await s.replace('risk'); }],
    'the silent one of three is replaced': [3, never, async (s) => { await s.discuss(['map', 'risk'], ['map', 'risk', 'ux']); await s.replace('ux'); }],
    'the silent one of three is stopped, and somebody else joins': [3, never, async (s) => { await s.discuss(['map', 'risk'], ['map', 'risk', 'ux']); await s.call('swarm_kill', { name: 'ux' }); await joins(s, 'late'); }],
    'somebody joins while it goes on, and the others finish it': [2, never, async (s) => { await joins(s, 'late'); await s.discuss(['map', 'risk']); }],
    'one had signed off when somebody joined, the other signs off later': [2, never, async (s) => { await s.discuss(['map'], ['map', 'risk']); await joins(s, 'late'); await s.discuss(['risk'], ['map', 'risk']); }],
    'one of two finished and the other was left out': [2, never, async (s) => { await s.discuss(['map'], ['map', 'risk']); await s.call('swarm_council', { without: ['risk'], reason: 'silent' }); await joins(s, 'late'); }],
    'the silent one is replaced, and the new one is left out': [3, never, async (s) => { await s.discuss(['map', 'risk'], ['map', 'risk', 'ux']); await s.replace('ux'); await s.call('swarm_council', { without: ['ux'], reason: 'silent' }); await joins(s, 'late'); }],
    'a round about another topic goes on': [2, never, async (s) => { await s.discuss(['map', 'risk']); await s.call('swarm_council', { topic: 'one queue or two' }); await joins(s, 'late'); await s.discuss(['map', 'risk']); }],
    'two finished and the third was left out': [3, /^$/, async (s) => { await s.discuss(['map', 'risk'], ['map', 'risk', 'ux']); await s.call('swarm_council', { without: ['ux'], reason: 'silent' }); await joins(s, 'late'); }],
    'one who had finished was replaced': [2, /^$/, async (s) => { await s.discuss(['map', 'risk']); await s.replace('risk'); }],
    'who joined while it went on is left out, and then somebody joins': [2, /^$/, async (s) => { await joins(s, 'ux'); await s.discuss(['map', 'risk']); await s.call('swarm_council', { without: ['ux'], reason: 'silent' }); await joins(s, 'late'); }],
    'one who joined while it went on is left out after another had joined': [2, /^$/, async (s) => { await joins(s, 'ux'); await s.discuss(['map', 'risk']); await joins(s, 'late'); await s.call('swarm_council', { without: ['ux'], reason: 'silent' }); }],
  };
  const bothWays = ['somebody joins while it goes on, and the others finish it', 'one who had finished was replaced']; // the version before and after it
  for (const [what, [size, says, happens]] of Object.entries(cases)) for (const early of bothWays.includes(what) ? [true, false] : [true]) {
    const names = ['map', 'risk', 'ux'].slice(0, size);
    const s = withDraft(await setup().start(names));
    await s.report(...names);
    await s.call('swarm_council');
    const version = () => s.send(`${PLAN}\nMore.\n`);
    if (early) await version();
    await happens(s);
    if (!early) await version();
    const alive = Object.keys(s.members()).filter((name) => s.member(name).status !== 'killed');
    await s.fine(...alive.map((name) => [name, 1]));
    assert.match(await s.failures(), says, `${what}, ${early ? 'after' : 'before'} the version`);
    if (says !== never) continue;
    assert.deepEqual((await s.call('swarm_council')).members.toSorted(), alive.filter((name) => !(s.plan().council.round.without[name])).toSorted(), what);
    const seats = s.plan().council.round.members;
    await s.discuss(seats);
    assert.equal(await s.failures(), '', what);
  }
});

test('send: leaving somebody out counts from the first time, and only for who joins after it', async () => {
  const start = async () => {
    const s = withDraft(await setup().start(['map', 'risk', 'ux']));
    await s.report('map', 'risk', 'ux');
    await s.call('swarm_council');
    await s.send(`${PLAN}\nMore.\n`);
    return s;
  };
  const joins = async (s, name) => { await s.add(name); await s.report(name); };
  const all = ['map', 'risk', 'ux'];

  const again = await start();
  await again.call('swarm_council', { without: ['ux'], reason: 'silent' });
  await joins(again, 'mid');
  await again.discuss(['map', 'risk'], all);
  await joins(again, 'late');
  await again.call('swarm_council', { without: ['ux', 'mid'], reason: 'silent' });
  await again.fine(['map', 1], ['risk', 1], ['late', 1]);
  assert.equal(await again.failures(), '', 'when late joined, the round waited for nobody');

  const after = await start();
  await after.discuss(['map', 'risk'], all);
  await joins(after, 'late');
  await after.call('swarm_council', { without: ['ux'], reason: 'silent' });
  await after.fine(['map', 1], ['risk', 1], ['late', 1]);
  assert.match(await after.failures(), /@map, @risk, @late has not signed off/, 'the round still waited for ux when late joined');
});

test('send: who was left out stays left out of the next rounds, and no Council is asked for because of them', async () => {
  const s = withDraft(await setup().start(['map', 'risk', 'ux']));
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council');
  await s.send(`${PLAN}\nMore.\n`);
  await s.add('late');
  await s.report('late');
  await s.call('swarm_council', { without: ['ux'], reason: 'silent' });
  const seated = ['late', 'map', 'risk'];
  await s.fine(...seated.map((name) => [name, 1]));
  for (const args of [null, { topic: 'one queue or two' }, { topic: 'one lock or two' }]) {
    if (args) await s.call('swarm_council', args);
    assert.deepEqual(s.plan().council.round.members.toSorted(), seated);
    await s.discuss(seated);
    assert.equal(await s.failures(), '');
  }
  await s.add('later');
  await s.fine(['later', 1]);
  assert.equal(await s.failures(), '', 'and whoever joins now does not have to meet them either');
});

/** A Council of `names` in a quest with a version, where only `speak` have signed off, and who joins it later. */
async function roundOf(names, speak) {
  const s = withDraft(await setup().start(names));
  await s.report(...names);
  await s.call('swarm_council');
  await s.discuss(speak, names);
  await s.send(`${PLAN}\nMore.\n`);
  s.join = async (name) => { await s.add(name); await s.report(name); };
  s.leaveOut = (...without) => s.call('swarm_council', { without, reason: 'silent' });
  s.asked = async () => {
    const alive = Object.keys(s.members()).filter((name) => s.member(name).status !== 'killed');
    await s.fine(...alive.map((name) => [name, 1]));
    return /have not discussed|has not taken up|has not signed off|has not taken part/.test(await s.failures());
  };
  return s;
}

test('send: a member that was left out stays so for who joins later, also when a later agent of its name is left out', async () => {
  const s = await roundOf(['map', 'risk', 'ux', 'dev'], ['map', 'risk']);
  await s.leaveOut('ux');
  await s.replace('ux');
  await s.leaveOut('ux', 'dev');
  for (const name of ['late', 'later']) {
    await s.join(name);
    assert.equal(await s.asked(), false, name);
  }
});

test('send: what a member of the round did stands, whatever a later agent of its name or a second sign-off adds', async () => {
  const s = await roundOf(['map', 'risk', 'ux'], ['map', 'risk']);
  await s.leaveOut('ux');
  await s.replace('ux');
  await s.leaveOut('ux');
  s.live.get(s.member('ux').terminal).labels['herdr-chat.chat'] = 'c-ux';
  assert.equal((await s.call('swarm_switch', { name: 'ux', provider: 'agy' })).switched.length, 1);
  await s.join('late');
  for (const name of ['map', 'risk']) await s.post(name, 'Disputed: none', { kind: 'done' });
  assert.equal(await s.asked(), false);
});

test('send: a member that is left out, back, and left out again counts from the second time', async () => {
  const s = await roundOf(['map', 'risk', 'ux'], ['map', 'risk']);
  await s.leaveOut('ux');
  s.live.get(s.member('ux').terminal).labels['herdr-chat.chat'] = 'c-ux';
  assert.equal((await s.call('swarm_switch', { name: 'ux', provider: 'agy' })).switched.length, 1);
  await s.join('late');
  await s.leaveOut('ux');
  assert.equal(await s.asked(), true, 'the round was going on when late joined');
});

test('send: one that was left out when the round opened, is back and had finished before it was seated keeps that', async () => {
  const s = withDraft(await setup().start(['map', 'risk', 'ux']));
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council', { without: ['ux'] });
  s.live.get(s.member('ux').terminal).labels['herdr-chat.chat'] = 'c-ux';
  assert.equal((await s.call('swarm_switch', { name: 'ux', provider: 'agy' })).switched.length, 1);
  await s.discuss(['map', 'risk'], ['map', 'risk']);
  await s.discuss(['ux'], ['map', 'risk', 'ux']);
  await s.send(`${PLAN}\nMore.\n`);
  assert.deepEqual((await s.call('swarm_council')).members, ['map', 'risk', 'ux']);
  await s.add('late');
  await s.report('late');
  await s.fine(['map', 1], ['risk', 1], ['ux', 1], ['late', 1]);
  assert.doesNotMatch(await s.failures(), /have not discussed|has not taken part/);
});

test('send: one that was left out when the round opened and comes back without a word has not finished', async () => {
  const s = withDraft(await setup().start(['map', 'risk', 'ux']));
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council', { without: ['ux'] });
  await s.discuss(['map', 'risk'], ['map', 'risk']);
  s.live.get(s.member('ux').terminal).labels['herdr-chat.chat'] = 'c-ux';
  assert.equal((await s.call('swarm_switch', { name: 'ux', provider: 'agy' })).switched.length, 1);
  await s.call('swarm_council');
  await s.send(`${PLAN}\nMore.\n`);
  await s.add('late');
  await s.report('late');
  await s.call('swarm_council', { without: ['ux'], reason: 'silent' });
  await s.fine(['map', 1], ['risk', 1], ['late', 1]);
  assert.match(await s.failures(), /have not discussed|@late has not taken up/);
});

test('send: a member that finishes after it was left out has finished', async () => {
  const s = withDraft(await setup().start(['map', 'risk']));
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.discuss(['map'], ['map', 'risk']);
  await s.call('swarm_council', { without: ['risk'] });
  await s.discuss(['risk'], ['map', 'risk']);
  await s.send(`${PLAN}\nMore.\n`);
  await s.add('late');
  await s.report('late');
  await s.fine(['map', 1], ['risk', 1], ['late', 1]);
  assert.doesNotMatch(await s.failures(), /have not discussed/);
});

test('send: a brief on the board to those who finished makes nobody new of them', async () => {
  const s = await roundOf(['map', 'risk'], ['map', 'risk']);
  await s.call('swarm_post', { from: 'coordinator', to: ['map', 'risk'], text: 'Read the second file too.', channel: 'brief', kind: 'brief' });
  await s.join('late');
  assert.equal(await s.asked(), false);
});

test('send: only a word with the round\'s own agent is a discussion for who joins later', async () => {
  for (const [times, asked] of [[0, false], [1, true], [2, true]]) {
    const s = await roundOf(['map', 'risk', 'ux'], ['risk']);
    const word = async () => {
      const found = s.posts().findLast((p) => p.from === 'ux' && p.text.startsWith('the ux finding holds'));
      await s.post('map', `#${found.seq} "the ux finding holds" only for new quests, because old ones have no stage field at all.`, { to: ['ux'] });
    };
    await s.leaveOut('ux');
    if (!times) await word();
    await s.replace('ux');
    if (times) await word();
    if (times > 1) await s.replace('ux');
    await s.post('map', 'Disputed: none', { kind: 'done' });
    await s.leaveOut('ux');
    await s.join('late');
    assert.equal(await s.asked(), asked, `map took up a finding after ux was replaced, ${times} times`);
  }
});

test('send: killed after a sign-off was saved and before it was noted on the round, a Council is asked for and a new round ends it', async () => {
  const s = await roundOf(['map', 'risk'], ['map']);
  await s.killedAt('risk', () => s.discuss(['risk'], ['map', 'risk']));
  await s.killedAt('risk', () => s.post('risk', 'Disputed: none', { kind: 'done' })).catch(() => {});
  await s.discuss(['risk'], ['map', 'risk']);
  assert.equal(await s.asked(), false, 'signed off once more, and nothing is missing');
  await s.join('late');
  assert.equal(await s.asked(), false);

  const lost = await roundOf(['map', 'risk'], ['map']);
  const found = lost.posts().findLast((p) => p.from === 'map' && p.text.startsWith('the map finding holds'));
  await lost.post('risk', `#${found.seq} "the map finding holds" only for new quests, because old ones have no stage field at all.`, { to: ['map'] });
  await lost.killedAt('risk', () => lost.post('risk', 'Disputed: none', { kind: 'done' }));
  await lost.join('late');
  assert.equal(await lost.asked(), true, 'once too often, never too seldom');
  await lost.call('swarm_council');
  await lost.discuss(['map', 'risk', 'late']);
  assert.equal(await lost.asked(), false);
  await lost.join('later');
  assert.equal(await lost.asked(), false);
});

test('send: a quest with the older rules gets no notes on its round', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  s.edit((p) => { p.rules = 1; });
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council');
  await s.discuss(['map', 'risk'], ['map', 'risk', 'ux']);
  await s.call('swarm_council', { without: ['ux'] });
  assert.deepEqual(Object.keys(s.plan().council.round).sort(), ['cites', 'first', 'members', 'seq', 'without']);
});

test('send: after a finished Council whoever joins only answers, as long as one of it is there', async () => {
  const s = await proposed();
  await s.replace('risk');
  await s.add('ux');
  await s.report('ux');
  await s.fine(['risk', 1], ['ux', 1]);
  assert.equal(await s.failures(), '');
  await s.replace('map');
  await s.fine(['map', 1]);
  assert.match(await s.failures(), /have not discussed their findings/, 'nobody is left who was there');
  // A new round of all who are there now, which one of them has not finished when another joins.
  await s.call('swarm_council', { topic: 'one queue or two' });
  await s.discuss(['map', 'risk'], ['map', 'risk', 'ux']);
  await s.replace('map');
  await s.fine(['map', 1]);
  assert.match(await s.failures(), /have not discussed their findings/);
});

test('excuse: a call that is refused excuses nobody', async () => {
  const s = withDraft(await setup().start(['map', 'risk', 'dead']));
  await s.send(`${PLAN}\nMore.\n`);
  await assert.rejects(s.call('swarm_council', { without: ['dead'], reason: 'it never started' }), /@map, @risk has not reported yet/);
  const { versions } = await s.call('swarm_read', { status: false });
  assert.deepEqual([versions.excused, versions.not_answered], [[], ['map', 'risk', 'dead']]);
});

test('your line: a first send shows a second copy of a line, and one that was only indented', async () => {
  for (const [yours, shown] of [
    [PLAN.replace('- owner: core-dev\n', '- owner: core-dev\n- size: medium\n'), '- size: medium'], // it stands under Agents too
    [PLAN.replace(LINE, `  ${LINE}`), `  ${LINE}`],
  ]) {
    const s = withDraft(await setup().start());
    s.write(yours);
    let mark;
    await assert.rejects(s.send(`${PLAN}\nMore.\n`), (e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)?.[1]; return e.message.includes(` - ${shown}\n`); });
    assert.equal(s.read(), yours);
    assert.deepEqual((await s.send(`${PLAN}\nMore.\n`, { took: mark })).left_out, [shown]);
  }
});

test('your line: a call that was killed while the plan file was being changed: the next one says where the file is', async () => {
  const swap = (from, to) => to.includes('.kept-') && path.dirname(from) === path.dirname(to);
  const kill = async (link) => {
    const s = setup();
    const real = path.join(s.tmp, 'real.md');
    if (link) { fs.renameSync(s.planFile, real); fs.symlinkSync(real, s.planFile); }
    await s.start();
    withDraft(s);
    assert.equal(await s.failures(), '');
    const yours = `${PLAN}\nMine.\n`;
    s.write(yours);
    let mark;
    await assert.rejects(s.send(TWICE, { on: 1 }), (e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)[1]; return true; });
    await s.killed(swap, () => s.send(TWICE, { on: 1, took: mark }));
    assert.equal(fs.existsSync(s.planFile), false);
    s.kept = path.join(s.tmp, fs.readdirSync(s.tmp).find((f) => f.includes('.kept-')));
    assert.equal(fs.readFileSync(s.kept, 'utf8'), yours);
    return s;
  };
  for (const link of [false, true]) {
    const s = await kill(link);
    assert.ok((await s.failures()).includes(s.kept), 'proposing says so');
    let mark;
    await assert.rejects(s.send(TWICE, { on: 1 }), (e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)?.[1]; return e.message.includes(s.kept) && /\+ Mine\./.test(e.message); });
    assert.equal(fs.existsSync(s.planFile), false, 'nothing is written before it was seen');
    const r = await s.send(TWICE, { on: 1, took: mark });
    assert.deepEqual([r.version, r.kept, r.left_out.includes('Mine.'), s.read()], [2, s.kept, true, TWICE]);
    assert.match(fs.readFileSync(s.kept, 'utf8'), /Mine\./);
  }
  const s = await kill(false);
  const r = await s.plans({ restore: true });
  assert.deepEqual([r.kept, s.read()], [s.kept, PLAN]);
  assert.match(s.posts().at(-1).text, /\+ Mine\./);
  await s.send(TWICE, { on: 1 });
  fs.rmSync(s.planFile);
  assert.ok(!(await s.failures()).includes('kept-'), 'what was settled is not said again');
});

test('send: killed after the plan file was written and before the version was saved, the next call shows it and goes on', async () => {
  const s = await proposed(['map']);
  await s.killed((from, to) => path.basename(to) === 'v2.md', () => s.send(TWICE, { on: 1 }));
  assert.equal(s.read(), TWICE);
  let mark;
  await assert.rejects(s.send(TWICE, { on: 1 }), (e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)?.[1]; return /\+ The queue is written twice\./.test(e.message); });
  assert.equal((await s.send(TWICE, { on: 1, took: mark })).version, 2);
  await s.fine(['map', 2]);
  assert.equal(await s.failures(), '');
});

test('your line: a call that was killed when the new text was in place: the coordinator\'s next call names the kept file, once', async () => {
  const YOURS = `${PLAN}\nMine.\n`;
  /** `kill` puts the disk back as it was right after the new text got its name, or right after the post. */
  const cut = async (what, when) => {
    const s = await proposed(['map']);
    s.write(YOURS);
    const call = what === 'restore' ? () => s.plans({ restore: true }) : (() => { let mark; return async () => { if (!mark) await s.send(TWICE, { on: 1 }).catch((e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)[1]; }); return s.send(TWICE, { on: 1, took: mark }); }; })();
    await s.killedAt(when, call);
    s.kept = path.join(s.tmp, fs.readdirSync(s.tmp).find((f) => f.includes('.kept-')));
    assert.equal(fs.readFileSync(s.kept, 'utf8'), YOURS);
    assert.equal(s.read(), what === 'restore' ? PLAN : TWICE);
    return s;
  };
  const told = async (f) => { try { return JSON.stringify(await f()); } catch (e) { return e.message; } };
  const next = {
    restore: (s) => s.plans({ restore: true }),
    change: (s) => s.send(TWICE, { on: 1 }),
    propose: (s) => s.propose(),
    read: (s) => s.call('swarm_read', { status: false }),
  };
  const back = (s) => s.posts().filter((p) => p.from === 'council' && /put v1 of the plan back/.test(p.text));
  for (const what of ['restore', 'change']) for (const when of ['linked', 'posted']) for (const [name, f] of Object.entries(next)) {
    const label = `${what} killed when ${when}, then ${name}`;
    const s = await cut(what, when);
    const agent = await s.call('swarm_read', { status: false, reader: 'map', limit: 1 }, s.make(s.member('map').terminal));
    assert.ok(!('cut_off' in agent), `${label}: an agent's reading does not use it up`);
    assert.ok((await told(() => f(s))).includes(s.kept), label);
    if (what === 'restore' && !(name === 'change' && when === 'linked')) { // there the team got the new version instead
      assert.equal(back(s).length, 1, `${label}: the team is told once`);
      assert.ok(back(s)[0].text.includes(s.kept) && /\+ Mine\./.test(back(s)[0].text));
    }
    assert.ok(!(await told(() => s.call('swarm_read', { status: false, limit: 1 }))).includes('cut_off'), `${label}: once is enough`);
    fs.rmSync(s.planFile);
    assert.ok(!/cut off|kept-/.test(await s.failures()), `${label}: a plan file that somebody deletes later was not cut off`);
  }
  // Two in a row, and then a call that goes through: its own file under kept, the other one as cut off.
  const s = await cut('restore', 'linked');
  s.write(`${PLAN}\nMine too.\n`);
  const r = await s.plans({ restore: true });
  assert.ok(r.cut_off.includes(s.kept) && !r.cut_off.includes(r.kept) && r.kept !== s.kept);
  assert.ok(!('cut_off' in await s.plans({ no: { post: 1, why: 'x' } }).catch(() => ({}))));
  s.write(YOURS);
  assert.ok(!('cut_off' in await s.plans({ restore: true })), 'a call that was not cut off says nothing of the kind');
});

test('your line: after a call that was cut off, a kept file that cannot be read stops the next one', async () => {
  const s = await proposed(['map']);
  await s.killed((from, to) => to.includes('.kept-') && path.dirname(from) === path.dirname(to), () => s.send(TWICE, { on: 1 }));
  const kept = path.join(s.tmp, fs.readdirSync(s.tmp).find((f) => f.includes('.kept-')));
  fs.chmodSync(kept, 0o000);
  for (const call of [() => s.send(TWICE, { on: 1 }), () => s.plans({ restore: true })]) await assert.rejects(call(), (e) => e.message.includes(kept) && /cannot be read/.test(e.message));
  assert.ok((await s.failures()).includes(kept));
  assert.equal(fs.existsSync(s.planFile), false);
  fs.chmodSync(kept, 0o600);
  assert.equal((await s.send(TWICE, { on: 1 })).kept, kept);
});

test('your line: a plan file that is a link to nothing is said to be one', async () => {
  const s = setup();
  fs.rmSync(s.planFile);
  fs.symlinkSync(path.join(s.tmp, 'gone.md'), s.planFile);
  await s.start();
  await assert.rejects(withDraft(s).send(PLAN), /is a link to .*gone\.md, and there is no such file/);
});

test('your line: a refusal that cannot show every line names a file that has them all', async () => {
  const many = Array.from({ length: 900 }, (_, i) => `Mine, line ${i} of many.`);
  const s = await proposed(['map']);
  s.write(`${PLAN}\n${many.join('\n')}\n`);
  let mark;
  const has = (message) => {
    mark = /took: "([0-9a-f]+)"/.exec(message)?.[1];
    const file = /All \d+ of them: (\S+\.md)/.exec(message)?.[1];
    const all = fs.readFileSync(file, 'utf8');
    return path.dirname(file) === path.join(s.dir(), 'versions') && many.every((l) => all.includes(`+ ${l}\n`) || all.includes(`- ${l}\n`));
  };
  await assert.rejects(s.send(TWICE, { on: 1 }), (e) => has(e.message));
  assert.ok(has(await s.failures()));
  const { left_out } = await s.send(TWICE, { on: 1, took: mark });
  assert.equal(left_out.length, 1);
  assert.match(left_out[0], /^901 lines: /, 'and the line that TWICE changes');
  assert.ok(many.every((l) => fs.readFileSync(left_out[0].slice(11), 'utf8').includes(l)));
});

test('send: a very big change arrives', async () => {
  const s = await proposed(['map']);
  const r = await s.send(PLAN + Array.from({ length: 200_000 }, (_, i) => `\`a\` \`\`b\`\` ${i}\n`).join(''), { on: 1 });
  assert.equal(r.version, 2);
  assert.match(s.to('map').at(-1), /too many for one message/);
});

test('send: killed after the version was saved and before anybody was told, the same call heals it', async () => {
  const saved = (n) => (from, to) => path.basename(to) === 'versions.json' && JSON.parse(fs.readFileSync(to, 'utf8')).list.at(-1)?.n === n;
  const s = await proposed(['map']);
  await s.killed(saved(2), () => s.send(TWICE, { on: 1 }));
  s.sent.length = 0;
  assert.equal(s.plan().council.state, 'awaiting_approval');
  assert.equal((await s.send(TWICE, { on: 1 })).sent_again, 2, 'the very same call');
  assert.match(s.to('map')[0], /written twice/);
  assert.equal(s.plan().council.state, 'drafting');
  await assert.rejects(s.send(`${TWICE}\nMore.\n`, { on: 1 }), /on has to be 2/, 'another text is still an old copy');

  const first = withDraft(await setup().start());
  first.write(TWICE);
  await first.killed(saved(1), () => first.send(TWICE));
  first.sent.length = 0;
  assert.equal((await first.send(TWICE)).sent_again, 1);
  assert.equal(first.to('map').length, 1);

  const drawn = await proposed(['map']);
  drawn.design('<p>one</p>');
  await drawn.killed(saved(2), () => drawn.plans({ change: 'the home screen is drawn' }));
  drawn.sent.length = 0;
  assert.equal((await drawn.plans({ change: 'the home screen is drawn' })).sent_again, 2, 'a design too');
  assert.match(drawn.to('map')[0], /Designs that changed: home/);
});

test('answers: what is no clear fine is refused with the form', async () => {
  const s = await proposed(['map']);
  await s.send(TWICE, { on: 1 });
  for (const text of ['v2 fine? I have not read it yet', 'v2 fine-print: step 1 is wrong']) await assert.rejects(s.post('map', text), /say what you checked[^]*v2 fine, </, text);
  assert.match(await s.failures(), /@map has not answered v2/);
});

test('your line: a kept file that was written to later is named when the plan is proposed', async () => {
  const s = await proposed(['map']);
  const open = fs.openSync(s.planFile, 'a');
  const { kept } = await s.send(TWICE, { on: 1 });
  await s.fine(['map', 2]);
  assert.equal((await s.propose()).written_to_later, undefined);
  fs.writeSync(open, 'Mine, late.\n');
  fs.closeSync(open);
  const r = await s.propose();
  assert.deepEqual([r.ok, r.written_to_later], [true, [kept]]);
});

test('your line: when the plan file differs from the last version, sending shows each line and writes nothing', async () => {
  const s = await proposed(['map']);
  const yours = PLAN.replace(LINE, `${LINE}\nMine: only on Mondays.`);
  s.write(yours);
  let mark;
  await assert.rejects(s.send(TWICE, { on: 1 }), (e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)[1]; return /person may have written[^]*\+ Mine: only on Mondays\./.test(e.message); });
  assert.equal(s.read(), yours);
  assert.match(await s.failures(), /\+ Mine: only on Mondays\./, 'proposing does not take it either');
  s.write(`${yours}\nMine too.\n`);
  await assert.rejects(s.send(TWICE, { on: 1, took: mark }), /\+ Mine too\./, 'what was written after the look is shown again');
  mark = undefined;
  await assert.rejects(s.send(TWICE, { on: 1 }), (e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)[1]; return true; });
  const r = await s.send(TWICE.replace(NEW, `${NEW}\nMine: only on Mondays.`), { on: 1, took: mark });
  assert.match(s.read(), /Mine: only on Mondays/, 'taken in');
  assert.ok(r.left_out.includes('Mine too.'), 'and the one that was not is named');
  assert.equal(path.dirname(r.kept), s.tmp);
  assert.match(fs.readFileSync(r.kept, 'utf8'), /Mine too\./);
});

test('your line: a coordinator that works from an old copy cannot drop a line that came in later', async () => {
  const s = await proposed(['map']);
  const yours = PLAN.replace(LINE, `${LINE}\nMine: only on Mondays.`);
  s.write(yours);
  let mark;
  await assert.rejects(s.send(yours, { on: 1 }), (e) => { mark = /took: "([0-9a-f]+)"/.exec(e.message)[1]; return true; });
  await s.send(yours, { on: 1, took: mark });
  await assert.rejects(s.send(TWICE, { on: 1 }), /on has to be 2[^]*lines that came later would be lost/);
  await assert.rejects(s.send(TWICE), /on has to be 2/);
  assert.equal(s.read(), yours);
});

test('restore: the last version comes back, and the other text is kept beside it and told on the board', async () => {
  const s = await proposed(['map']);
  await assert.rejects(s.plans({ restore: true }), /is v1 already/);
  s.write(`\ufeff${PLAN.replace(LINE, 'Mine: only on Mondays.').replaceAll('\n', '\r\n')}`);
  const other = fs.readFileSync(s.planFile);
  const r = await s.plans({ restore: true });
  assert.equal(s.read(), `\ufeff${PLAN.replaceAll('\n', '\r\n')}`, 'in the style the file had');
  assert.deepEqual(fs.readFileSync(r.kept), other);
  assert.equal(path.dirname(r.kept), s.tmp);
  assert.match(s.posts().at(-1).text, /\+ Mine: only on Mondays\./);
  assert.equal(await s.failures(), '');
  fs.rmSync(s.planFile);
  await s.plans({ restore: true });
  assert.equal(s.read(), PLAN, 'also when it was deleted');
});

test('your line: a plan file that is a link stays a link, and keeps its rights', async () => {
  const s = setup();
  const real = path.join(s.tmp, 'real.md');
  fs.renameSync(s.planFile, real);
  fs.chmodSync(real, 0o640);
  fs.symlinkSync(real, s.planFile);
  await s.start();
  assert.equal(await s.failures(), '');
  withDraft(s);
  await s.send(TWICE, { on: 1 });
  assert.ok(fs.lstatSync(s.planFile).isSymbolicLink());
  assert.equal(fs.readFileSync(real, 'utf8'), TWICE);
  assert.equal(fs.statSync(real).mode & 0o777, 0o640);
  await assert.rejects(s.plans({ change: 'x', change_file: real, on: 2 }), /is the plan file itself/);
});

test('your line: what is written at the very moment of the change stays', async (t) => {
  const s = await proposed(['map']);
  const rename = fs.renameSync;
  t.after(() => { fs.renameSync = rename; });
  // Just before the file is moved, and just after it.
  for (const when of ['before', 'after']) {
    let once = true;
    fs.renameSync = (from, to) => {
      const hit = once && from === s.planFile;
      if (hit) once = false;
      if (hit && when === 'before') fs.writeFileSync(from, 'Mine.');
      rename(from, to);
      if (hit && when === 'after') fs.writeFileSync(from, 'Mine.');
    };
    await assert.rejects(s.send(TWICE, { on: 1 }), /at this very moment/, when);
    fs.renameSync = rename;
    assert.equal(s.read(), 'Mine.', when);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir(), 'versions.json'), 'utf8')).list.length, 1, 'no version was made');
    if (when === 'after') assert.deepEqual(s.beside().filter((f) => f !== 'my-plan.md').map((f) => fs.readFileSync(path.join(s.tmp, f), 'utf8')), [PLAN]);
    s.write(PLAN);
  }
  assert.deepEqual(fs.readdirSync(s.tmp).filter((f) => f.endsWith('.new')), []);
});

test('your line: an editor that still had the old file open is noticed at the next call', async () => {
  const s = await proposed(['map']);
  const open = fs.openSync(s.planFile, 'a');
  await s.send(TWICE, { on: 1 });
  fs.writeSync(open, 'Mine, late.\n');
  fs.closeSync(open);
  const { versions } = await s.call('swarm_read', { status: false });
  assert.match(fs.readFileSync(versions.written_to_later[0], 'utf8'), /Mine, late\./);
});

test('send: refused with the reason where nobody answers a plan, and nothing else in the same call', async () => {
  const s = await proposed(['map']);
  const before = JSON.stringify([s.plan(), s.posts().length]);
  await assert.rejects(s.send(TWICE, { on: 1, goal_line: 'x' }), /goal_line goes in a call of its own/);
  await assert.rejects(s.send(TWICE, { on: 1, restore: true }), /One thing in a call/);
  await assert.rejects(s.plans({ change_file: s.draft }), /One thing in a call/);
  await assert.rejects(s.plans({ change: 'x' }), /change_file is missing/);
  await assert.rejects(s.plans({ change: 'x', change_file: path.join(s.tmp, 'none.md'), on: 1 }), /cannot be read/);
  await assert.rejects(s.send(PLAN, { on: 1 }), /v1 says the same/);
  await assert.rejects(s.send(TWICE, { on: 1, change: 'x'.repeat(301) }), /one line/);
  await assert.rejects(s.call('swarm_plan', { title: 'Q', change: 'x', change_file: s.draft, on: 1 }, s.make(s.member('map').terminal)), /for the coordinator only/);
  assert.equal(JSON.stringify([s.plan(), s.posts().length]), before);
  await s.srv.approve(s.id);
  await assert.rejects(s.send(TWICE, { on: 1 }), /The plan is approved/);
  assert.equal(s.read(), PLAN);

  const off = withDraft(await setup().start([], { approval: false }));
  await assert.rejects(off.send(TWICE), /approval switched off/);
  const question = withDraft(await setup().start(['map'], { recipe: 'question' }));
  await assert.rejects(question.send(TWICE), /no plan to change/);
  await question.post('map', 'v1 fine, as I said');
  assert.equal(question.posts().at(-1).version, undefined, 'and there nothing is an answer');
  const none = withDraft(await setup().start(['map'], { plan_file: '' }));
  const own = fs.readFileSync(none.plan().planFile, 'utf8');
  await assert.rejects(none.send(TWICE), /no plan file yet/);
  assert.equal(fs.readFileSync(none.plan().planFile, 'utf8'), own, 'the plan.md of the engine is not touched');
  for (const rules of [1, undefined]) {
    const old = withDraft(await setup().start());
    fs.rmSync(path.join(old.dir(), 'approved.json'));
    old.edit((p) => { p.rules = rules; });
    old.sent.length = 0;
    await assert.rejects(old.send(TWICE), /older rules/);
    await old.post('map', 'v1 fine, as I said');
    assert.equal(old.posts().at(-1).version, undefined);
    assert.equal(old.to('coordinator').length, 1, 'an ordinary post, which wakes as before');
    assert.equal(fs.existsSync(path.join(old.dir(), 'versions.json')), false);
  }
});

test('send: a small job goes by the one answer of its researcher', async () => {
  const s = withDraft(await setup().start(['map'], { small_job: true }));
  const small = PLAN.replace('- size: medium', '- size: small');
  s.write(small);
  assert.equal(await s.failures(), '');
  await s.send(small.replace(LINE, NEW), { on: 1 });
  assert.match(await s.failures(), /@map has not answered v2/);
  await s.fine(['map', 2]);
  assert.equal(await s.failures(), '');
});

test('send: a call that was cut off before anybody was told can be made again', async () => {
  const s = await proposed(['map']);
  await s.send(TWICE, { on: 1 });
  s.sent.length = 0;
  const r = await s.send(TWICE, { on: 2 });
  assert.equal(r.sent_again, 2);
  assert.match(s.to('map')[0], /written twice/);
  await s.fine(['map', 2]);
  await assert.rejects(s.send(TWICE, { on: 2 }), /nobody owes an answer/);
});

// ---- Answers ----

test('answers: fine wakes nobody until the last one is in, and change wakes at once', async () => {
  const s = await proposed();
  await s.send(TWICE, { on: 1 });
  s.sent.length = 0;
  await s.post('map', 'v2 fine, I read send.mjs', { to: ['risk', 'coordinator'] });
  assert.deepEqual(s.sent, []);
  assert.deepEqual(s.posts().at(-1).to, ['coordinator'], 'it goes to the coordinator only');
  await s.post('risk', 'v2 fine, I ran it');
  assert.equal(s.sent.length, 1);
  assert.match(s.to('coordinator')[0], /last answer to v2[^]*swarm_propose/);
  assert.doesNotMatch(s.posts().at(-1).text, /last answer/, 'the board has what the agent wrote');
  await s.post('risk', 'v2 fine, once more');
  assert.equal(s.sent.length, 1);
  const { note } = await s.post('risk', 'v2 change, a crash loses both');
  assert.equal(s.sent.length, 2);
  assert.match(note, /stays open/);
  assert.match(s.to('coordinator')[1], /a crash loses both[^]*no: \{"post": \d+/);
});

test('answers: as many as it takes, also when the Council posts are used up, and none is a sign-off', async () => {
  const s = await proposed();
  await s.send(TWICE, { on: 1 });
  for (let i = 0; i < 6; i++) await s.post('map', `v2 change, point ${i} is missing`, { kind: 'done' });
  assert.ok(s.posts().slice(-6).every((p) => p.kind === 'message' && p.version.verdict === 'change'));
  await assert.rejects(s.post('map', 'v2 fine'), /say what you checked[^]*v2 fine, </);
  await assert.rejects(s.post('map', 'v2 change'), /say what is wrong/);
  await assert.rejects(s.post('map', 'v3 fine, all good here'), /there is no v3[^]*newest is v2/);
  await assert.rejects(s.post('map', 'v0 fine, all good here'), /there is no v0/);
});

test('answers: only from the agent\'s own terminal', async (t) => {
  const s = await proposed();
  await s.send(TWICE, { on: 1 });
  const says = (terminal, more) => s.call('swarm_post', { from: 'map', text: 'v2 fine, I read it all' }, s.make(terminal, more));
  await assert.rejects(says(s.member('risk').terminal), /only @map gives its own answer[^]*belongs to @risk/);
  await assert.rejects(says('t1'), /only @map[^]*belongs to @coordinator/);
  await assert.rejects(says('t99'), /only @map[^]*belongs to nobody/);
  // Codex starts its server without the id: then the chat above says who it is, and without one nobody believes it.
  await assert.rejects(says('', { parentPids: () => [] }), /only @map[^]*cannot tell which agent/);
  assert.deepEqual((await s.call('swarm_read', { status: false })).versions.not_answered, ['map', 'risk']);
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const above = (terminal) => fs.writeFileSync(path.join(chats, 'c.json'), JSON.stringify({ chat: 'c', terminal, pid: process.pid, startedAt: 1 }));
  const inChat = { parentPids: () => [process.pid], hostCommandRe: /node/ };
  above(s.member('risk').terminal);
  await assert.rejects(says('', inChat), /belongs to @risk/);
  above(s.member('map').terminal);
  await says('', inChat);
  assert.deepEqual((await s.call('swarm_read', { status: false })).versions.not_answered, ['risk']);
  await s.call('swarm_post', { from: 'map', text: 'not about a version' }, s.make('t1')); // any other post goes as before
});

test('answers: a name used again does not inherit, and who is stopped is shown to the person', async () => {
  const s = await proposed();
  await s.send(TWICE, { on: 1 });
  await s.fine(['map', 2], ['risk', 2]);
  await s.call('swarm_kill', { name: 'risk' });
  await s.add('risk');
  assert.match(s.to('risk')[0], /Read v2: [^]*v2 fine/, 'its brief says so');
  assert.match(await s.failures(), /@risk has not answered v2/);
  await s.call('swarm_kill', { name: 'risk' });
  assert.equal(await s.failures(), '');
  assert.match(s.posts().at(-1).text, /@risk was stopped and has not answered v2/);
});

test('change: it stays open until a new version, a no with a reason, or its author takes it back', async () => {
  const s = await proposed();
  await s.send(TWICE, { on: 1 });
  await s.fine(['map', 2]);
  const { seq } = await s.post('risk', 'v2 change, a crash loses both');
  assert.match(await s.failures(), new RegExp(`@risk wants a change \\(#${seq}\\): "v2 change, a crash loses both"[^]*swarm_plan`));
  await s.call('swarm_kill', { name: 'risk' });
  assert.match(await s.failures(), /@risk wants a change/, 'stopping it settles nothing');
  await assert.rejects(s.plans({ no: { post: seq, why: '' } }), /no\.why is missing/);
  await assert.rejects(s.plans({ no: { post: 1, why: 'x' } }), new RegExp(`#${seq} by @risk`));
  await s.plans({ no: { post: seq, why: 'the journal covers that' } });
  assert.equal(await s.failures(), '');
  assert.match(s.posts().at(-1).text, /a crash loses both"[^]*said no: the journal covers that/, 'the person sees both');

  const back = await proposed(['map']);
  await back.send(TWICE, { on: 1 });
  await back.post('map', 'v2 change, a crash loses both');
  back.sent.length = 0;
  await back.post('map', 'v2 fine, the journal covers it');
  assert.equal(back.to('coordinator').length, 1, 'nothing is left to wait for');
  assert.equal(await back.failures(), '');

  const again = await proposed(['map']);
  await again.send(TWICE, { on: 1 });
  await again.post('map', 'v2 change, a crash loses both');
  again.sent.length = 0;
  const r = await again.send(`${TWICE}\nThe journal covers a crash.\n`, { on: 2 });
  assert.deepEqual(r.closed.map((c) => c.from), ['map'], 'the coordinator reads what it closes');
  assert.match(again.to('map')[0], /This closes #\d+ by @map/);
  assert.match(await again.failures(), /@map has not answered v3/);
});

test('change: after the proposal it puts the quest back to drafting at once, also about the first plan', async () => {
  const s = await proposed(['map']);
  s.sent.length = 0;
  await s.post('map', 'v1 change, a crash loses both');
  assert.equal(s.plan().council.state, 'drafting');
  assert.equal(s.to('coordinator').length, 1);
  await assert.rejects(s.srv.approve(s.id), /not awaiting approval/);
  assert.match(await s.failures(), /@map wants a change/);
});

test('approve: an open change or a missing answer stops it, whoever saved it', async () => {
  for (const spoil of [
    (s) => appendPost(s.appHome, s.id, { from: 'map', to: ['coordinator'], text: 'v1 change, a crash loses both', version: { n: 1, verdict: 'change', brief: s.member('map').briefSeq } }),
    (s) => updateMembers(s.appHome, s.id, (m) => { m.members.late = { ...m.members.map, name: 'late', terminal: 't77', briefSeq: 900 }; }),
  ]) {
    const s = await proposed(['map']);
    spoil(s);
    await assert.rejects(s.srv.approve(s.id), /wants a change in this plan, or has not answered it/);
    assert.equal(s.plan().council.state, 'drafting');
    assert.match(s.to('coordinator').at(-1), /pressed Approve, but @(map wants a change|late has not answered)/);
    assert.equal(s.plan().stage, 'archive');
  }
});

// ---- Excuse, typo, designs ----

test('excuse: by name with a reason, for one version, without a new round, and the person sees it', async () => {
  const s = await proposed(['map', 'risk'], { recipe: 'build' });
  await s.add('late');
  await s.add('doubt', { role: 'challenger' });
  const round = JSON.stringify(s.plan().council.round);
  s.sent.length = 0;
  await assert.rejects(s.call('swarm_council', { without: ['late'] }), /Say why with reason/);
  await assert.rejects(s.call('swarm_council', { without: ['map'], reason: 'x' }), /@map owes no answer to v1/);
  const { versions } = await s.call('swarm_council', { without: ['late'], reason: 'out of quota' });
  assert.deepEqual([versions.excused, versions.not_answered], [['late'], ['doubt']]);
  await s.call('swarm_council', { without: ['doubt'], reason: 'it hangs' });
  assert.deepEqual(s.sent, [], 'nobody wakes');
  assert.equal(JSON.stringify(s.plan().council.round), round);
  assert.equal(await s.failures(), '');
  assert.match(s.posts().at(-1).text, /@late was excused from answering v1: out of quota\n- @doubt was excused from answering v1: it hangs/);
  await s.send(TWICE, { on: 1 });
  assert.match(await s.failures(), /@map, @risk, @late, @doubt have not answered v2/, 'asked again');
});

test('excuse: a silent agent locks neither an unfinished Council nor one that never met', async () => {
  const s = withDraft(await setup().start(['map', 'risk', 'dead']));
  for (const name of ['map', 'risk']) await s.post(name, `the ${name} finding holds`, { kind: 'done' });
  await s.send(`${PLAN}\nMore.\n`);
  const r = await s.call('swarm_council', { without: ['dead'], reason: 'it never started' });
  assert.deepEqual(r.members, ['map', 'risk'], 'the Council opens without it');
  assert.deepEqual((await s.call('swarm_read', { status: false })).versions.excused, ['dead']);
  await s.call('swarm_council', { without: ['risk'], reason: 'it stopped' });
  await s.fine(['map', 1]);
  assert.equal(await s.failures(), '');
});

test('excuse: with everybody excused a text that was not sent is still refused', async () => {
  const s = await proposed(['map']);
  await s.send(TWICE, { on: 1 });
  await s.call('swarm_council', { without: ['map'], reason: 'it hangs' });
  s.write(`${TWICE}\nMore.\n`);
  assert.match(await s.failures(), /The plan file is not v2/);
  await s.plans({ restore: true });
  assert.equal(await s.failures(), '');
});

test('typo: nobody has to answer, the team and the person see it word for word, and it closes no change', async () => {
  const s = await proposed(['map']);
  await assert.rejects(withDraft(await setup().start()).send(`${PLAN}\nx\n`, { typo: true }), /first version cannot be a typo/);
  await s.post('map', 'v1 change, a crash loses both');
  s.sent.length = 0;
  const r = await s.send(PLAN.replace('written once', 'writen once'), { on: 1, typo: true, change: 'spelling' });
  assert.equal(r.version, 2);
  assert.deepEqual(s.sent, []);
  assert.match(s.posts().at(-1).text, /- The queue is written once\.\n[^\n]*\+ The queue is writen once\./);
  assert.match(await s.failures(), /@map wants a change/);
  await s.post('map', 'v2 fine, the journal covers it');
  assert.equal(await s.failures(), '');
  assert.match(s.posts().at(-1).text, /v2 corrects a typo[^]*- The queue is written once\.\n[^\n]*\+ The queue is writen once\./);
  await s.send(PLAN, { on: 2, typo: true, change: 'spelling' });
  assert.equal(s.plan().council.state, 'drafting', 'the person approves the text they see');
  await assert.rejects(s.send(`${PLAN}\n${'long '.repeat(4000)}`, { on: 3, typo: true }), /more than a typo/);
});

test('typo: killed after it was saved and before it was posted, the same call posts it once', async () => {
  for (const at of ['versions.json', 'plan.json']) {
    const s = await proposed(['map']);
    const TYPO = PLAN.replace('written once', 'writen once');
    const call = () => s.send(TYPO, { on: 1, typo: true, change: 'spelling' });
    await s.killed((from, to) => path.basename(to) === at && JSON.parse(fs.readFileSync(path.join(s.dir(), 'versions.json'), 'utf8')).list.at(-1).n === 2, call);
    const said = () => s.posts().filter((p) => /^v2 of the plan corrects a typo/.test(p.text));
    assert.equal(said().length, 0);
    assert.equal((await call()).sent_again, 2);
    assert.match(said()[0].text, /spelling\n[^]*- The queue is written once\.\n[^\n]*\+ The queue is writen once\./);
    assert.equal(s.plan().council.state, 'drafting', 'the person approves the text they see');
    await assert.rejects(call(), /Nothing was sent/);
    assert.equal(said().length, 1);
    assert.equal(await s.failures(), '');
  }
  // Another correction on top of it brings the lost one along.
  const s = await proposed(['map']);
  await s.killed((from, to) => path.basename(to) === 'plan.json', () => s.send(PLAN.replace('written once', 'writen once'), { on: 1, typo: true }));
  await s.send(PLAN.replace('written once', 'writtn once'), { on: 2, typo: true });
  assert.deepEqual(s.posts().filter((p) => /corrects a typo/.test(p.text)).map((p) => p.text.slice(0, 2)), ['v2', 'v3']);
});

test('designs: one that is added or changed is a new version, the same one saved again is not', async () => {
  const s = await proposed(['map']);
  s.design('<p>one</p>');
  assert.match(await s.failures(), /not seen every design: home/);
  s.sent.length = 0;
  assert.equal((await s.plans({ change: 'the home screen is drawn' })).version, 2);
  assert.match(s.to('map')[0], /the home screen is drawn[^]*Designs that changed: home/);
  assert.match(await s.failures(), /@map has not answered v2/);
  await s.fine(['map', 2]);
  s.design('<p>one</p>');
  assert.equal(await s.failures(), '');
  s.design('<p>two</p>');
  await assert.rejects(s.srv.approve(s.id), /a saved design changed/);
  assert.match(await s.failures(), /not seen every design: home/);
});

// ---- Silence ----

const look = async (srv, s, minutes) => { s.clock.at += minutes * MINUTE; await srv.runWatchdogTick(); };
const reminders = (s) => s.to('coordinator').filter((t) => /@watchdog/.test(t) && /not answered v/.test(t));

test('reminder: after five to eight minutes the coordinator hears once who is silent, also over a restart', async () => {
  const s = await proposed();
  await s.call('swarm_read', { status: false }); // so that only what comes now can wake it
  await s.send(TWICE, { on: 1 });
  await s.fine(['map', 2]);
  await look(s.srv, s, 3);
  assert.deepEqual(reminders(s), []);
  const again = s.make('t1'); // the coordinator's server starts anew while the reminder waits, and no tool is called
  again.watchAgain();
  await look(again, s, 3);
  assert.equal(reminders(s).length, 1);
  assert.match(reminders(s)[0], /@risk has not answered v2[^]*swarm_council with without: \["risk"\]/);
  const later = s.make('t1');
  later.watchAgain();
  for (let i = 0; i < 6; i++) { await look(again, s, 3); await look(later, s, 3); }
  assert.equal(reminders(s).length, 1);
  assert.deepEqual(s.to('coordinator').filter((t) => /stall/.test(t)), [], 'and no other alarm about the same');
  await s.send(`${TWICE}\nMore.\n`, { on: 2 });
  await look(again, s, 6);
  assert.equal(reminders(s).length, 2, 'a new version is asked for anew');
});

test('reminder: one that did not arrive is said again, and nobody is reminded when all have answered or the quest is older', async () => {
  const s = await proposed(['map']);
  await s.send(TWICE, { on: 1 });
  s.deaf.add('t1');
  await look(s.srv, s, 6);
  s.deaf.clear();
  await look(s.srv, s, 3);
  await look(s.srv, s, 3);
  assert.equal(reminders(s).length, 1);
  const all = await proposed(['map']);
  await all.send(TWICE, { on: 1 });
  await all.fine(['map', 2]);
  await look(all.srv, all, 9);
  assert.deepEqual(reminders(all), []);
  const server = all.make('t1');
  server.watchAgain();
  assert.deepEqual(await server.runWatchdogTick(), [], 'nothing to look after');
});

test('reminder: none during a pause, and it comes after it', async () => {
  const s = await proposed(['map']);
  await s.send(TWICE, { on: 1 });
  updateRun(s.appHome, s.id, (r) => { r.pause = { you: { at: s.clock.at }, quota: null, sideQuests: {}, passed: [], runsFrom: 0 }; });
  await look(s.srv, s, 6);
  assert.deepEqual(reminders(s), []);
  updateRun(s.appHome, s.id, (r) => { r.pause = null; });
  await look(s.srv, s, 3);
  assert.equal(reminders(s).length, 1);
});

test('a damaged versions.json is an error and never "nobody has to answer"', async () => {
  const s = await proposed(['map']);
  await s.send(TWICE, { on: 1 });
  fs.writeFileSync(path.join(s.dir(), 'versions.json'), '{"list": [');
  await assert.rejects(s.propose(), /versions of the plan cannot be read/);
  await assert.rejects(s.srv.approve(s.id), /not awaiting approval/);
  await assert.rejects(s.send(PLAN, { on: 2 }), /versions of the plan cannot be read/);
  assert.equal(s.read(), TWICE);
  assert.match((await s.call('swarm_read', { status: false })).versions.damaged, /cannot be read/, 'the board stays readable');
  await look(s.srv, s, 6);
  await s.call('swarm_kill', { name: 'map' });
  assert.equal(s.member('map').status, 'killed', 'and an agent can be stopped');
  const waiting = await proposed(['map']);
  fs.writeFileSync(path.join(waiting.dir(), 'versions.json'), '{"list": [');
  await assert.rejects(waiting.srv.approve(waiting.id), /versions of the plan cannot be read/);
});

test('a coordinator on the command line: every call works, and it sees who is silent at the next one', async () => {
  const s = setup();
  const cli = () => s.make('', { parentPids: () => [] });
  s.srv = cli();
  s.id = (await s.srv.callTool('swarm_plan', { title: 'Q', cwd: s.tmp, plan_file: s.planFile })).swarmId;
  await s.add('map');
  assert.equal(await s.failures(), '');
  withDraft(s);
  s.srv = cli();
  assert.deepEqual((await s.send(TWICE, { on: 1 })).versions.not_answered, ['map']);
  s.srv = cli();
  assert.deepEqual((await s.call('swarm_read', { status: false })).versions.not_answered, ['map']);
  assert.deepEqual((await s.propose()).versions.not_answered, ['map']);
  await s.call('swarm_council', { without: ['map'], reason: 'it hangs' });
  assert.equal(await s.failures(), '');
});

test('the last one the coordinator waits for is stopped by the person: the coordinator hears it', async () => {
  const s = await proposed();
  await s.send(TWICE, { on: 1 });
  await s.fine(['map', 2]);
  s.sent.length = 0;
  await s.call('swarm_kill', { name: 'risk' }, s.make('', { parentCommand: () => '/Applications/Herdr.app/Contents/MacOS/Herdr' }));
  assert.match(s.to('coordinator')[0], /@risk was stopped, and you wait for nobody else/);
});

// ---- Any order of events ----

/** Who owes an answer, which changes are open and whether a Council is missing, worked out from what happened and not from the files of the quest. */
function owedAfter(history) {
  const owes = new Set();
  const alive = new Map(); // name -> which life of that name
  let open = [];
  let asks = 0;
  let lives = 0;
  const posted = new Set(); // lives
  const left = new Set(); // lives that were left out of the Council
  let round = { members: [], signed: new Set() }; // lives
  let opened = false; // whether the last event opened a round
  const sparedBy = new Map(); // life -> the lives that had finished the round it came after; only for a round that was held by then
  const seats = () => [...alive].filter(([name, life]) => name !== 'doubt' && !left.has(life));
  const isIn = (life) => round.members.includes(life);
  const here = (life) => [...alive.values()].includes(life);
  const meets = (life) => (isIn(life) ? !round.signed.has(life) : !(sparedBy.get(life)?.round === round && sparedBy.get(life).finished.some(here)));
  const missing = () => seats().length > 1 && seats().some(([, life]) => meets(life));
  const opens = () => { round = { members: seats().map(([, life]) => life), names: seats().map(([name]) => name), signed: new Set() }; opened = true; };
  for (const e of history) {
    opened = false;
    if (e.did === 'council' && seats().some(([, life]) => !isIn(life))) opens();
    if (e.did === 'signs') { round.signed.add(alive.get(e.name)); posted.add(alive.get(e.name)); }
    if (e.did === 'reports') posted.add(alive.get(e.name));
    if (e.did === 'excuse' && e.name !== 'doubt' && missing()) {
      const life = alive.get(e.name);
      if (!isIn(life) || !round.signed.has(life) || seats().some(([, x]) => !isIn(x) && meets(x))) left.add(life);
      if (seats().length > 1 && seats().some(([, x]) => !isIn(x) && meets(x))) opens(); // a round without it
    }
    if (e.did === 'join' && round.members.length) {
      const finished = round.members.filter((life) => round.signed.has(life));
      if (finished.length > 1 && round.members.every((life) => finished.includes(life) || left.has(life))) sparedBy.set(lives + 1, { round, finished });
    }
    if (e.did === 'join') { alive.set(e.name, ++lives); if (asks) owes.add(e.name); }
    if (e.did === 'stop') { alive.delete(e.name); owes.delete(e.name); }
    if (e.did === 'excuse') owes.delete(e.name);
    if (e.did === 'no') open = open.filter((c) => c.seq !== e.seq);
    if (e.did === 'version') {
      asks = e.n;
      open = [];
      if (!e.accepted) for (const name of alive.keys()) owes.add(name);
    }
    if (e.did === 'answer') {
      const life = alive.get(e.name);
      posted.add(life);
      if (e.n >= asks) owes.delete(e.name);
      if (e.verdict === 'change') open.push({ seq: e.seq, life, n: e.n });
      else open = open.filter((c) => c.life !== life || c.n > e.n);
    }
  }
  return { owes: [...owes].sort(), open: open.map((c) => c.seq), alive: [...alive.keys()], missing: missing(), opened, table: round.names ?? [], seats: seats().map(([name]) => name), unsigned: seats().filter(([, life]) => isIn(life) && !round.signed.has(life)).map(([name]) => name), quiet: seats().filter(([, life]) => !posted.has(life)).map(([name]) => name) };
}

/** The same numbers for the same seed. */
const randomFrom = (seed) => {
  let state = seed * 0x9e3779b9;
  return () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
};

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`random Councils ${seed}: a new round is asked for exactly when somebody has to meet, by who had signed off when they joined`, async () => {
    const random = randomFrom(seed);
    const pick = (list) => list[Math.floor(random() * list.length)];
    const s = withDraft(await setup().start([]));
    const history = [];
    const told = [];
    const did = (...events) => { history.push(...events); told.push(events.map((e) => `${e.did} ${e.name ?? e.n ?? ''}`).join(', ')); };
    let n = 0;
    const join = async (name) => { await s.add(name); await s.report(name); did({ did: 'join', name }, { did: 'reports', name }); };
    const stop = async (name) => { await s.call('swarm_kill', { name }); did({ did: 'stop', name }); };
    const events = {
      join: async () => { const name = pick(['map', 'risk', 'ux', 'late'].filter((x) => !owedAfter(history).alive.includes(x))); if (name) await join(name); },
      stop: async () => { const name = pick(owedAfter(history).alive); if (name) await stop(name); },
      replace: async () => { const { alive, unsigned } = owedAfter(history); const name = pick(unsigned.length ? unsigned : alive); if (name) { await stop(name); await join(name); } },
      sign: async () => { const { unsigned, table } = owedAfter(history); const name = pick(unsigned); if (name) { await s.discuss([name], table); did({ did: 'signs', name }); } },
      'leave out': async () => { const name = pick(owedAfter(history).owes); if (name) { await s.call('swarm_council', { without: [name], reason: 'it hangs' }); did({ did: 'excuse', name }); } },
      version: async () => { await s.send(`${PLAN}\nLine ${++n}.\n`, n > 1 ? { on: n - 1 } : {}); did({ did: 'version', n }); },
    };
    try {
      for (let round = 0; round < 6; round++) {
        for (const { alive, seats } = owedAfter(history); alive.length;) { const name = alive.pop(); if (!seats.includes(name)) await stop(name); } // who was left out before makes room
        while (owedAfter(history).seats.length < 2 + round % 2) await events.join();
        await s.call('swarm_council');
        did({ did: 'council' });
        const order = [...Array.from({ length: 6 }, () => pick(['sign', 'sign', 'join', 'replace', 'leave out', 'version', 'stop'])), 'sign', 'sign', 'sign', 'join', 'version', 'leave out'];
        for (const name of n ? order : ['version', ...order]) {
          await events[name]();
          assert.equal(/have not discussed their findings|has not taken up|has not signed off|has not taken part/.test(await s.failures()), owedAfter(history).missing);
        }
      }
    } catch (e) { e.message += `\n${told.join('\n')}`; throw e; }
  });
}

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`random order ${seed}: no plan passes with an answer owed, the coordinator always has a way on, and no line of the person is lost`, async () => {
    const random = randomFrom(seed);
    const pick = (list) => list[Math.floor(random() * list.length)];
    const s = withDraft(await setup().council(['map', 'risk'], { recipe: 'build' }));
    const history = [{ did: 'join', name: 'map' }, { did: 'join', name: 'risk' }, { did: 'council' }, { did: 'signs', name: 'map' }, { did: 'signs', name: 'risk' }];
    const told = [];
    const at = () => `\n${told.join('\n')}`;
    const texts = [null];
    const mine = []; // the lines of the person
    let [drawn, shown] = ['', '']; // the design as it is, and as the team was sent it
    let lines = 0;
    const write = (text) => text.replace('# Plan\n', `# Plan\n\nLine ${++lines} of the coordinator.\n`);
    assert.equal(await s.failures(), '');
    history.push({ did: 'version', n: 1, accepted: true });
    texts.push(s.read());

    const mark = async (f) => { try { return { ok: await f() }; } catch (e) { return { e, took: /took: "([0-9a-f]+)"/.exec(e.message)?.[1] }; } };
    const version = (n, text) => { history.push({ did: 'version', n }); texts[n] = text; shown = drawn; };
    /** Sends the newest version with a new line; `whole` takes in what the person wrote. */
    const send = async (whole, args) => {
      const on = texts.length - 1;
      const text = write(whole ? s.read() : texts[on]);
      let r = await mark(() => s.send(text, { on, ...args }));
      if (r.took) r = await mark(() => s.send(text, { on, took: r.took, ...args }));
      if (r.e) throw r.e;
      if (args?.typo) texts[r.ok.version] = text;
      else version(r.ok.version, text);
    };
    const events = {
      send: () => send(random() < 0.5),
      typo: () => (drawn === shown ? send(true, { typo: true }) : assert.rejects(send(true, { typo: true }), /more than a typo/)),
      design: () => { drawn = pick(['<p>one</p>', '<p>two</p>']); s.design(drawn); },
      'its terminal dies': () => { const name = pick(owedAfter(history).alive); if (name) s.live.delete(s.member(name).terminal); },
      'old copy': async () => {
        if (texts.length < 3) return;
        await assert.rejects(s.send(write(texts[1]), { on: 1 }), /on has to be/);
      },
      'the person writes': () => { mine.push(`Mine ${mine.length + 1}.`); s.write(s.read().replace('# Plan\n', `# Plan\n\n${mine.at(-1)}\n`)); },
      restore: () => mark(() => s.plans({ restore: true })),
      answer: async () => {
        const { alive } = owedAfter(history);
        if (!alive.length) return;
        const [name, verdict] = [pick(alive), pick(['fine', 'fine', 'change'])];
        const n = random() < 0.8 ? texts.length - 1 : pick([...texts.keys()].slice(1));
        const { seq } = await s.post(name, `v${n} ${verdict}, I read the send path`);
        history.push({ did: 'answer', name, n, verdict, seq });
        told.push(`  ${name} v${n} ${verdict}`);
      },
      join: async () => {
        const name = pick(['map', 'risk', 'ux', 'doubt'].filter((x) => !owedAfter(history).alive.includes(x)));
        if (!name) return;
        await s.add(name, name === 'doubt' ? { role: 'challenger' } : {});
        history.push({ did: 'join', name });
        told.push(`  ${name}`);
      },
      stop: async () => {
        const name = pick(owedAfter(history).alive);
        if (!name) return;
        await s.call('swarm_kill', { name });
        history.push({ did: 'stop', name });
        told.push(`  ${name}`);
      },
      'all are replaced': async () => {
        for (const name of owedAfter(history).alive) {
          await s.call('swarm_kill', { name });
          history.push({ did: 'stop', name });
        }
        for (const name of ['map', 'risk']) {
          await s.add(name);
          history.push({ did: 'join', name });
        }
      },
      excuse: async () => {
        const name = pick(owedAfter(history).owes);
        if (!name) return;
        const then = owedAfter([...history, { did: 'excuse', name }]);
        if (then.opened && then.quiet.length) return assert.rejects(s.call('swarm_council', { without: [name], reason: 'it hangs' }), /has not reported yet/);
        await s.call('swarm_council', { without: [name], reason: 'it hangs' });
        history.push({ did: 'excuse', name });
        told.push(`  ${name}`);
      },
      council: async () => {
        const { missing, quiet } = owedAfter(history);
        if (!missing) return;
        await s.report(...quiet);
        for (const name of quiet) history.push({ did: 'reports', name });
        await s.call('swarm_council');
        history.push({ did: 'council' });
        const { seats, unsigned } = owedAfter(history);
        const speak = random() < 0.5 ? unsigned : unsigned.filter(() => random() < 0.5); // some rounds are left half done
        await s.discuss(speak, seats);
        for (const name of speak) history.push({ did: 'signs', name });
        told.push(`  ${seats}, and of them ${speak} signed off`);
      },
      'one is replaced': async () => {
        const { alive, unsigned } = owedAfter(history);
        const name = pick(unsigned.length ? unsigned : alive.filter((x) => x !== 'doubt'));
        if (!name) return;
        await s.call('swarm_kill', { name });
        await s.add(name);
        history.push({ did: 'stop', name }, { did: 'join', name });
        told.push(`  ${name}`);
      },
      no: async () => {
        const seq = pick(owedAfter(history).open);
        if (!seq) return;
        await s.plans({ no: { post: seq, why: 'the journal covers it' } });
        history.push({ did: 'no', seq });
      },
      propose: async () => {
        const { owes, open, alive, missing } = owedAfter(history);
        const same = s.read() === texts.at(-1) && drawn === shown;
        const r = await s.propose();
        assert.equal(r.ok, !owes.length && !open.length && !missing && (same || !alive.length), `${r.failures ?? 'accepted'}${at()}`);
        if (r.ok && !same) version(texts.length, s.read());
      },
      'later, after a restart': async () => { s.clock.at += 6 * MINUTE; s.srv = s.make('t1'); s.srv.watchAgain(); await s.srv.runWatchdogTick(); },
    };

    /** Tries something in the quest as it stands and puts every file back. */
    const tryOut = async (f) => {
      const [aside, live] = [fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-aside-')), new Map(s.live)];
      fs.cpSync(s.tmp, aside, { recursive: true });
      try { return await f(); } finally {
        for (const x of fs.readdirSync(s.tmp)) fs.rmSync(path.join(s.tmp, x), { recursive: true });
        fs.cpSync(aside, s.tmp, { recursive: true });
        fs.rmSync(aside, { recursive: true });
        s.live.clear();
        for (const [k, v] of live) s.live.set(k, v);
      }
    };
    for (let i = 0; i < 10; i++) {
      const name = pick([...Object.keys(events), 'answer', 'answer', 'send', 'propose', 'stop', 'join', 'council', 'one is replaced']);
      told.push(name);
      s.clock.at += 1000;
      try { await events[name](); } catch (e) { e.message += at(); throw e; }
      const { owes, open, missing, seats } = owedAfter(history);
      const { versions } = await s.call('swarm_read', { status: false });
      assert.deepEqual([versions.not_answered.toSorted(), versions.changes.map((c) => c.post)], [owes, open], at());
      await tryOut(async () => assert.equal(/have not discussed their findings|has not taken up|has not signed off/.test(await s.failures()), missing, `a Council is ${missing ? '' : 'not '}missing${at()}`));
      // Rule 1, at Approve: the proposal itself is checked where it is made.
      await tryOut(async () => {
        const approved = await s.srv.approve(s.id).then(() => true, () => false);
        assert.ok(!approved || (!owes.length && !open.length), `approved with ${owes} ${open}${at()}`);
      });
      // Rule 2: with nothing but its own calls and what they tell it, the coordinator gets the plan to the person.
      await tryOut(async () => {
        for (const c of versions.changes) await s.plans({ no: { post: c.post, why: 'as the plan says' } });
        await mark(() => s.plans({ restore: true }));
        if (drawn !== shown) await s.plans({ change: 'the design as it is now' });
        const { not_answered } = (await s.call('swarm_read', { status: false })).versions;
        const silent = [...new Set([...not_answered, ...(missing ? seats : [])])];
        if (silent.length) await s.call('swarm_council', { without: silent, reason: 'silent' });
        assert.equal(await s.failures(), '', `no way on${at()}`);
      });
      const kept = fs.readdirSync(s.tmp).filter((f) => f.startsWith('my-plan')).map((f) => path.join(s.tmp, f));
      const all = [...kept, ...fs.globSync(path.join(s.dir(), 'versions', '*'))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      for (const line of mine) assert.ok(all.includes(line), `${line} is gone${at()}`);
    }
  });
}
