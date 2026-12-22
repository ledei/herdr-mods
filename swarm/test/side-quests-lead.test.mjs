// What the coordinators of side quests may do, what the Hall gets, and what keeps a quest going when somebody is gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GROWN, running, setup, sqBy, standIns, THREE_STEPS, timed, TWO, until } from './fake/side-run.mjs';

// ---- Who may change the lists, and with what ----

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
  s.srv.touchWatchdog(s.id);
  await s.srv.runWatchdogTick();
  assert.deepEqual([s.run().runs, sqBy(s)], [3, null], 'the last run it may have is no reason to stop');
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
  for (const name of ['housec', 'all', 'build']) await assert.rejects(s.call('swarm_kill', { name, force: true }, 'build'), /@coordinator/, `a builder stops nobody: ${name}`);
  assert.equal(s.members().build.status === 'killed', false);
  await s.call('swarm_kill', { name: 'build' }, 'housec');
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo', 'its lane is free again');
  await s.call('swarm_decide', { kind: 'made', what: 'x', why: 'y', evidence: 'z', undo: 'u' }, 'trustc');
  assert.equal(s.posts().at(-1).from, 'trustc');
  await assert.rejects(s.call('swarm_decide', { kind: 'stopped', step: '1', what: 'x', why: 'y' }, 'trustc'), /@coordinator/);
  await assert.rejects(s.call('swarm_report', { text: 'x' }, 'trustc'), /@coordinator/);
  for (const tool of ['swarm_council', 'swarm_propose']) await assert.rejects(s.call(tool, {}, 'trustc'), /coordinator only|@coordinator/, `one Council, and only the orchestrator opens it: ${tool}`);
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
