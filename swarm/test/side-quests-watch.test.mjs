// What nobody sees by itself: an agent whose start was cut off, one that rests without a word, a watch that is gone, and git or a limit that says no.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recordOf } from '../lib/closing.mjs';
import * as sq from '../lib/side-quests.mjs';
import { updateMembers, updateRun, writeLists } from '../lib/store.mjs';
import { running, setup, standIns, timed } from './fake/side-run.mjs';

const said = (s, name, words) => s.sent(name).split(words).length - 1;

// ---- A start that was cut off ----

test('a crash before the agent was saved: its post says that it did not count, and later the lane is free and the agent stopped', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const { terminal } = s.members()['build-1'];
  updateMembers(s.appHome, s.id, (m) => { delete m.members['build-1']; });
  const { note } = await s.make(terminal).callTool('swarm_post', { swarm_id: s.id, from: 'build-1', to: ['housec'], text: 'built it', kind: 'done' });
  assert.match(note ?? '', /nothing was recorded in the lists.*@build-1/i);
  assert.equal(s.posts().at(-1).text, 'built it', 'it is posted all the same');
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running', 'its start may still be going on');
  s.later(16);
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
  assert.equal(fs.existsSync(path.join(s.hcDir, `${terminal}.json`)), false, 'two builders of one step would work against each other');
  assert.equal((await s.side('next', {}, 'housec')).next.do, 'start');
});

test('an agent whose lane was taken back is told that its work did not count; one that writes in between is not', async () => {
  const s = await running();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  assert.equal((await s.post('build-1', 'halfway', { kind: 'message' })).note, undefined);
  const lists = s.lists();
  writeLists(s.appHome, s.id, sq.leave(lists, { agent: 'build-1' }));
  assert.match((await s.post('build-1', 'built it')).note ?? '', /nothing was recorded in the lists.*@build-1 has no step/i);
  assert.equal((await s.post('housec', 'all good')).note, undefined, 'a coordinator has none');
});

test('who is woken for a fix has its brief on the board before its lane runs', async () => {
  let watch = () => {};
  const s = await running({}, { now: () => { watch(); return Date.now(); } });
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check-9', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  const early = [];
  let looks = 0; // while its place is taken and its lane does not run yet
  watch = () => {
    const text = fs.readFileSync(path.join(s.appHome, 'data/herdr-swarm', s.id, 'side-quests.json'), 'utf8');
    const { state } = JSON.parse(text).tasks[0].lanes.builder;
    if (state === 'starting') looks++;
    if (state === 'running') early.push(s.posts().some((p) => p.kind === 'brief' && /mend it/.test(p.text)));
  };
  const r = await s.call('swarm_add', { name: 'build-1', brief: 'mend it', task: 't', step: '1', lane: 'builder' }, 'housec');
  watch = () => {};
  assert.equal(r.again, true);
  assert.ok(looks, 'the test looked');
  assert.equal(early.includes(false), false);
  assert.ok(s.posts().some((p) => p.kind === 'brief' && /mend it/.test(p.text)));
});

// ---- A terminal that ended, in every way hc knows ----

for (const reason of ['stopped_by_restart', 'holder_lost', 'exited', 'killed', 'spawn_failed']) test(`ended with ${reason}: nobody counts as there, the places are free, and builder and coordinator are started again under their names`, async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  s.status('build-1', 'working');
  s.status('housec', 'working');
  for (const name of ['build-1', 'housec', 'trustc']) s.end(name, reason);
  s.later(16);
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
  assert.match(s.sent('coordinator'), /@coordinator Your next step: "The house" has no coordinator at work: start @housec/);
  assert.equal(s.posts().some((p) => /rests without|All workers idle/.test(p.text)), false);
  const old = s.members().housec.terminal;
  await s.add('housec');
  assert.notEqual(s.members().housec.terminal, old);
  assert.deepEqual((({ do: what, task }) => [what, task])((await s.side('next', {}, 'housec')).next), ['start', '1']);
  assert.equal((await s.add('build-1', { step: '1', lane: 'builder' }, 'housec')).again, undefined, 'a new terminal, not a message to the old one');
});

// ---- Rest without a word ----

test('an agent that ends its turn without a post: its own coordinator hears which one, not at once, and again after half an hour', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const words = '@build-1 rests without';
  await s.tick();
  s.later(1);
  await s.tick();
  assert.equal(said(s, 'housec', words), 0, 'it may only just have its brief');
  s.later(3);
  await s.tick();
  assert.equal(said(s, 'housec', words), 1);
  assert.match(s.sent('housec'), /@build-1 rests without having posted a result for step 1/);
  assert.equal(said(s, 'coordinator', words) + said(s, 'trustc', words), 0);
  s.later(5);
  await s.tick();
  assert.equal(said(s, 'housec', words), 1);
  s.later(31);
  await s.tick();
  assert.equal(said(s, 'housec', words), 2);
  s.status('build-1', 'working');
  s.later(31);
  await s.tick();
  s.status('build-1', 'idle');
  s.later(1);
  await s.tick();
  assert.equal(said(s, 'housec', words), 2, 'it worked again, so the time begins anew');
  s.later(4);
  await s.tick();
  assert.equal(said(s, 'housec', words), 3);
});

test('rest without a word: nobody is woken during a pause, and with its coordinator gone the orchestrator hears it', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const words = '@build-1 rests without';
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house' });
  for (let i = 0; i < 3; i++) { await s.tick(); s.later(5); }
  assert.equal(said(s, 'housec', words), 0);
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house', resume: true });
  s.die('housec');
  for (let i = 0; i < 2; i++) { await s.tick(); s.later(5); }
  assert.equal(said(s, 'coordinator', words), 1);
});

// ---- The watch ----

test('the orchestrator is alive but keeps no watch: after a while a side coordinator does, and only one of them', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  s.die('build-1');
  const [house, trust] = ['housec', 'trustc'].map((name) => s.make(s.members()[name].terminal, { now: s.now }));
  const lane = () => s.lists().tasks[0].lanes.builder.state;
  await s.tick();
  for (let i = 0; i < 6; i++) { s.later(3); await s.tick(); await s.tick(trust); }
  assert.equal(lane(), 'todo');
  await s.add('build-2', { step: '1', lane: 'builder' }, 'housec');
  s.die('build-2');
  s.later(3);
  await s.tick(trust);
  assert.equal(s.run().watchedAt, s.now() - 3 * 60_000, 'three minutes after the orchestrator\'s own look nobody takes over');
  s.later(16);
  await s.tick(trust);
  assert.equal(lane(), 'todo', 'nobody had looked for a quarter of an hour');
  assert.equal(s.run().watchedAt, s.now());
  let asked = 0;
  s.hooks['hc ls'] = () => { asked++; };
  await s.tick(house);
  assert.equal(asked, 1, 'the other one was late too, but only looked who watches');
  s.later(16);
  await s.tick(house);
  assert.ok(asked > 2, 'a real look asks more');
});

// ---- Git and the quota limit say no ----

test('do "change" leaves out a file whose newest content is not merged yet, and names it', async () => {
  const s = await running();
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  const commit = s.commit(s.members()['build-1'].worktreePath, { 'src/p1/a.js': 'a fix\n' });
  const lists = s.lists();
  lists.files[0].commits.push(commit);
  writeLists(s.appHome, s.id, lists);
  s.commit(s.cwd, { 'src/p2/a.js': 'by hand\n' });
  const r = await s.side('change', {}, 'housec');
  assert.deepEqual([r.recorded, r.unmerged], [['src/p2/a.js'], ['src/p1/a.js']]);
  assert.equal(s.lists().files.find((f) => f.path === 'src/p1/a.js').commits.at(-1), commit);
});

test('git that fails is never "nothing changed": finish, change and the end refuse, and a builder posts again', async () => {
  const s = await running({ steps: [{ id: 1 }, { id: 2 }] , quests: [{ name: 'The house', coordinator: 'housec', steps: '1' }, { name: 'Trust', coordinator: 'trustc', steps: '2' }] });
  const a = standIns(s);
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const { worktreePath, branch } = s.members()['build-1'];
  s.commit(worktreePath, { 'src/p1/a.js': 'x\n' });
  const fails = (which) => { s.hooks['git -C'] = (args) => (which(args) ? { code: 124, stdout: '', stderr: '' } : undefined); };
  const names = (args) => args.includes('diff') && args.includes('--name-only');
  // The list has the file already, from an earlier round, so git has to say whether this content is the same.
  const lists = s.lists();
  const start = s.git('rev-parse', 'HEAD');
  writeLists(s.appHome, s.id, sq.recordChange(lists, { task: '1', by: 'build-1', commit: start, repo: s.cwd, files: ['src/p1/a.js'] }));
  let n = 0;
  fails((args) => names(args) && ++n === 2);
  await assert.rejects(s.post('build-1', 'built it'), /git (cannot compare|did not answer)/);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running');
  delete s.hooks['git -C'];
  assert.match((await s.post('build-1', 'built it')).note, /1 changed file/);
  await a.merge(branch);
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await a.check('check-9', '1', { cases: [{ id: 's1.1', result: 'pass' }] });
  for (const which of [names, (args) => args.includes('log') && args.includes('--name-only')]) {
    fails(which);
    await assert.rejects(s.side('finish', {}, 'housec'), /changed files are not known/);
    await assert.rejects(s.side('change', {}, 'housec'), /git did not answer/);
  }
  delete s.hooks['git -C'];
  await s.side('finish', {}, 'housec');
  a.n = 20;
  await a.lead('trustc');
  assert.equal((await a.lead('coordinator')).do, 'final');
  fails(names);
  await assert.rejects(a.report(), /changed files are not known|git (cannot|did not)/);
  delete s.hooks['git -C'];
  assert.equal((await s.side('next')).next.do, 'final');
});

test('git that fails after a change was saved: the answer says so, and an earlier builder\'s branch is never forgotten', async () => {
  const s = await running();
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  const cases = s.lists().cases.length;
  s.hooks['git -C'] = (args) => (args.includes('rev-parse') && s.lists().cases.length > cases ? { code: 124, stdout: '', stderr: '' } : undefined);
  const { next } = await s.side('case', { text: 'one more', quest: 'The house' }, 'housec');
  assert.equal(s.lists().cases.length, cases + 1);
  assert.match(next.text, /"case" is saved, so do not send it again[\s\S]*git did not answer/);
  await assert.rejects(s.side('next', {}, 'housec'), /git did not answer/);
  delete s.hooks['git -C'];
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check-9', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  s.commit(s.members()['build-1'].worktreePath, { 'src/p1/a.js': 'half a fix\n' });
  await s.call('swarm_kill', { name: 'build-1', force: true }, 'housec');
  s.hooks['git -C'] = (args) => (args.includes('--is-ancestor') ? { code: 124, stdout: '', stderr: '' } : undefined);
  await assert.rejects(s.add('build-2', { step: '1', lane: 'builder' }, 'housec'), /git did not answer/);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
});

test('the quota limit is reached while an agent without a lane is being started: it never gets its brief', async () => {
  const s = await running({ limit: 'agent runs: 9' });
  s.hooks['hc run'] = () => { updateRun(s.appHome, s.id, (r) => { r.runs = 9; }); };
  await assert.rejects(s.add('check-9', { workspace: 'reviewer' }), /not started: .*(quota limit|9 agent runs)/);
  assert.equal(s.members()['check-9'], undefined);
  assert.equal(s.run().pause?.quota?.why !== undefined, true);
});

// ---- The copy at close ----

test('the copy of the lists is valid JSON also when a reason holds a key and a quote', () => {
  const lists = JSON.stringify({ quests: [{ stopped: { why: 'API_KEY=abcdefgh12345678"} and so on', n: 2 } }] });
  const files = recordOf({ plan: { id: 'q', title: 'Q', createdAt: 1, council: { state: 'approved' } }, posts: [{ seq: 1, kind: 'approved', text: '' }], lists });
  const { why, n } = JSON.parse(files['side-quests.json']).quests[0].stopped;
  assert.doesNotMatch(why, /abcdefgh/);
  assert.match(why, /REDACTED/);
  assert.equal(n, 2);
});

test('closing keeps the plan the person approved; one that was changed since is kept beside it under a name that says so', async () => {
  for (const edited of [false, true]) {
    const s = await setup().approve();
    const approved = fs.readFileSync(s.planFile, 'utf8');
    if (edited) fs.writeFileSync(s.planFile, `${approved}\nnobody approved this\n`);
    const { record } = await s.call('swarm_kill', { name: 'all', force: true });
    const kept = fs.readdirSync(record.dir).filter((f) => f.startsWith('plan')).sort();
    assert.deepEqual(kept, edited ? ['plan-approved.md', 'plan-at-close.md'] : ['plan.md']);
    const text = (f) => fs.readFileSync(path.join(record.dir, f), 'utf8');
    assert.equal(text(kept[0]).trim(), approved.trim());
    if (edited) assert.match(text(kept[1]), /nobody approved this/);
  }
});

test('after a restart of the Mac the alert names who stopped and says how to start them again, with and without side quests', async () => {
  const s = await setup().approve();
  await s.add('build-2', { step: '2' });
  await s.post('build-2', 'finished'); // it stays, so the quest is watched all the time
  await s.call('swarm_read', { reader: 'coordinator' });
  await s.add('build', { step: '1' });
  s.end('build', 'stopped_by_restart');
  s.srv.touchWatchdog(s.id);
  await s.srv.runWatchdogTick();
  const alerts = () => s.posts().filter((p) => p.kind === 'stall').map((p) => p.text);
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0], /@build stopped[\s\S]*swarm_kill[\s\S]*swarm_add/);
  assert.doesNotMatch(alerts()[0], /idle|Nudge/);
  await s.post('coordinator', 'I go on without it', { kind: 'message', to: [] });
  await s.srv.runWatchdogTick();
  assert.equal(alerts().length, 1, 'said once, not after every new post');
  await s.call('swarm_kill', { name: 'build', force: true });
  await s.add('build', { step: '1' });
  s.end('build', 'exited');
  await s.call('swarm_read', { reader: 'coordinator' }); // nothing else is left to tell
  await s.srv.runWatchdogTick();
  assert.equal(alerts().length, 2, 'it was started again and is gone again');
  assert.doesNotMatch(alerts()[1], /unaddressed|unread/);
  const q = await timed();
  await q.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  q.end('build-1', 'stopped_by_restart');
  await q.tick();
  const [text] = q.posts().filter((p) => p.kind === 'stall').map((p) => p.text);
  assert.match(text, /@build-1 stopped[\s\S]*do="next"/);
  assert.doesNotMatch(text, /All workers idle|swarm_kill/);
});
