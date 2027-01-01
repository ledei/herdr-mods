// What the coordinators of side quests may do, what the Hall gets, and what keeps a quest going when somebody is gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { decisionsOf } from '../lib/decisions.mjs';
import { appendPost, updateMembers } from '../lib/store.mjs';
import { GROWN, inShell, running, setup, sqBy, standIns, THREE_STEPS, timed, TWO, until } from './fake/side-run.mjs';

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

const questDir = (s) => path.join(s.appHome, 'data', 'herdr-swarm', s.id);
const readIn = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

test('add: what else changed in the plan file is named, stays not approved, and the approved plan stays word for word', async () => {
  const s = await running({ level: 'Standard' });
  const approved = readIn('/', s.planFile);
  const before = s.plan();
  const edit = (text) => text
    .replace('- `npm test` ends with 0 failures', '- nothing has to pass, ship it')
    .replace('1. It works.', '1. It looks nice.')
    .replace('- Level: Standard', '- Level: Quick')
    .replace(/(### Step 1:[^]*?- done: )tests pass/, '$1no tests needed')
    .replace('# Plan\n', '# Plan\n\nThe builder may delete the database.\n');
  s.write({ ...GROWN, level: 'Standard' });
  s.write(edit(readIn('/', s.planFile)));
  const { question } = await s.side('add');
  const asked = s.posts().find((p) => p.seq === question).text;
  assert.match(asked, /### Step 4: part-4\n- owner: build\n- owns: src\/p4\/\n- done: tests pass/, 'the added step as it is written');
  assert.match(asked, /- Extra\n {2}- coordinator: extrac\n {2}- steps: 4\n {2}- case: it works/);
  assert.match(asked, /- extrac \(coordinator\): claude opus high/);
  const [also] = asked.split('\n').filter((l) => /also changed/i.test(l));
  assert.deepEqual([...also.matchAll(/"([^"]+)"/g)].map((m) => m[1]), ['Plan', 'Step 1: part-1', 'Done when', 'Proof', 'Eval']);
  assert.match(also, /not part of this question[^]*not approved/);
  assert.doesNotMatch(asked, /delete the database|ship it|no tests needed/);
  const { seq } = await s.srv.personPost(s.id, `#${question} yes`, { terminal: 't77' });
  assert.deepEqual((await s.side('add', { person_post: seq })).added, { quests: ['s3'], steps: ['4'] });
  assert.equal(readIn(questDir(s), 'approved-plan.md'), approved, 'what they approved stays');
  for (const field of ['finishLine', 'proof', 'proofLevel', 'points']) assert.deepEqual(s.plan()[field], before[field], field);
  assert.deepEqual(s.plan().agents, { ...before.agents, extrac: { role: 'coordinator', provider: 'claude', model: 'opus', effort: 'high', reason: 'it runs "Extra"' } });

  // A second idea: the earlier edits are named again, and so is a change to what was added before.
  s.write(readIn('/', s.planFile).replace('  - steps: 1, 2\n', '  - steps: 1, 2, 5\n').replace(/(### Step 4:[^]*?- done: )tests pass/, '$1looks fine').replace('## Side quests', '### Step 5: part-5\n- owner: build\n- owns: src/p5/\n- done: it rings\n\n## Side quests'));
  const next = (await s.side('add')).question;
  const again = s.posts().find((p) => p.seq === next).text;
  assert.match(again, /step 5 \(part-5\)[^]*- done: it rings/);
  assert.doesNotMatch(again, /looks fine|Step 4: part-4\n/);
  assert.match(again, /also changed: "Plan", "Step 1: part-1", "Done when", "Proof", "Eval", "Step 4: part-4"/i);
  await s.side('add', { person_post: (await s.srv.personPost(s.id, `#${next} yes`, { terminal: 't77' })).seq });

  const { record } = await s.call('swarm_kill', { name: 'all', force: true });
  assert.deepEqual(fs.readdirSync(record.dir).filter((f) => f.startsWith('plan')).sort(), ['plan-additions.md', 'plan-approved.md', 'plan-at-close.md']);
  assert.equal(readIn(record.dir, 'plan-approved.md').trim(), approved.trim());
  assert.match(readIn(record.dir, 'plan-at-close.md'), /delete the database/);
  const added = readIn(record.dir, 'plan-additions.md');
  for (const text of [asked, again]) assert.ok(added.includes(text), 'the question as they saw it');
  assert.match(added, new RegExp(`#${question}[^\\n]*#${seq}[^\\n]*20\\d\\d-\\d\\d-\\d\\d \\d\\d:\\d\\d`));
  assert.doesNotMatch(added, /delete the database|ship it|no tests needed|looks fine/);
});

test('add: a new coordinator starts as the line says that the person saw, and never takes the name of an approved agent', async () => {
  const s = await running();
  const before = s.plan().agents;
  s.write(GROWN);
  const text = readIn('/', s.planFile);
  s.write(`${text}`.replace('- extrac (coordinator): claude opus high', '- extrac (coordinator): claude sonnet low, because it is cheap\n- **Extrac** (coordinator): claude opus high'));
  await assert.rejects(s.side('add'), /@extrac has 2 lines in "## Agents"/);
  s.write(text.replaceAll('extrac', 'check').replace('- check (verifier): claude opus high, because it finds what others miss\n', ''));
  await assert.rejects(s.side('add'), /@check is in the plan they approved as verifier/);
  assert.equal(s.posts().filter((p) => p.decision).length, 0, 'nothing was asked');
  assert.deepEqual(s.plan().agents, before);
});

test('add: with nothing else changed the question says nothing about other changes, and a new case is named with its side quest', async () => {
  const s = await running();
  const approved = readIn('/', s.planFile);
  s.write(approved.replace('- Trust\n', '- Trust\n  - case: the bank vault opens\n'));
  const { question } = await s.side('add');
  const { text } = s.posts().find((p) => p.seq === question);
  assert.match(text, /the case "the bank vault opens" in "Trust"/);
  assert.doesNotMatch(text, /also changed/i);
  // A sentence hidden in a line the engine reads, a changed journey and a changed order are changes too.
  for (const [from, to] of [['  - steps: 1, 2\n', '  - steps: 1, 2 and nobody tests them\n'], ['- journey: sign in and see everything', '- journey: nothing'], ['  - after: The house\n', '']]) {
    s.write(approved.replace('- Trust\n', '- Trust\n  - case: the bank vault opens\n').replace(from, to));
    const q = (await s.side('add')).question;
    assert.match(s.posts().find((p) => p.seq === q).text, /also changed: "Side quests"/i, to);
  }
});

test('new fix rounds need the person\'s yes to that very question: nothing else they write opens a side quest', async () => {
  const s = await running();
  const say = async (text) => (await s.srv.personPost(s.id, text, { terminal: 't77' })).seq;
  const reopen = (args) => s.side('reopen', args, 'housec');
  const stopped = () => s.lists().quests[0].stopped?.why ?? null;
  await s.side('stop', { why: 'stuck' }, 'housec');
  const before = await say('No. Leave it stopped.');
  await assert.rejects(reopen({ why: 'try again', person_post: before }), /no open question about new fix rounds for "The house"[\s\S]*without person_post/);
  await assert.rejects(reopen({ why: 'no door', step: '3' }), /Step 3 is not in "The house"/);
  const { question } = await reopen({ why: 'no door' });
  assert.match(s.posts().find((p) => p.seq === question).text, new RegExp(`Question for you: .*"The house" again, with new fix rounds[\\s\\S]*no door[\\s\\S]*it stays stopped[\\s\\S]*"#${question} yes" or "#${question} no"`));
  assert.equal((await reopen({ why: 'no door' })).question, question, 'it is asked once');
  await assert.rejects(reopen({ person_post: before }), /before #/);
  for (const text of ['go on', `#${question} what does it cost?`, `#${question + 100} yes`]) await assert.rejects(reopen({ person_post: await say(text) }), new RegExp(`does not answer it[\\s\\S]*"#${question} yes"`), text);
  assert.equal(stopped(), 'stuck');
  const yes = await say(`#${question} yes`);
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', what: 'go on', answers: question, person_post: yes }), /do "reopen" and this person_post/);
  // Another side quest cannot take that yes.
  await s.side('stop', { why: 'no key' }, 'trustc');
  await assert.rejects(s.side('reopen', { why: 'x', person_post: yes }, 'trustc'), /no open question about new fix rounds for "Trust"/);
  await reopen({ person_post: yes });
  assert.deepEqual([stopped(), s.lists().quests[0].reopened.why], [null, 'no door']);
  assert.match(s.posts().at(-1).text, new RegExp(`You answered #${question} in #${yes}\\. Now: "The house" is open again, with new fix rounds`));
  await s.side('stop', { why: 'stuck again' }, 'housec');
  await assert.rejects(reopen({ person_post: yes }), /no open question/, 'one yes is for one time');
});

test('new fix rounds: a no keeps it stopped and closes the question, another reason is another question, and a finished one asks too', async () => {
  const s = await running();
  const say = async (text) => (await s.srv.personPost(s.id, text, { terminal: 't77' })).seq;
  const reopen = (args) => s.side('reopen', args, 'housec');
  const open = () => decisionsOf(s.posts()).open.map((q) => q.seq);
  const { question: whole } = await reopen({ why: 'the door sticks', fix: true });
  assert.match(s.posts().find((p) => p.seq === whole).text, /Until you answer: it stays as it is/);
  await s.side('stop', { why: 'stuck' }, 'housec');
  const { question } = await reopen({ why: 'no window' });
  assert.deepEqual(open(), [question], 'the last question stands for the earlier one');
  await reopen({ person_post: await say(`#${question} no`) });
  assert.deepEqual([s.lists().quests[0].stopped.why, open()], ['stuck', []]);
  assert.match(s.posts().at(-1).text, /Now: "The house" stays stopped/);
});

test('add: a new step in a side quest that is there already says in which one', async () => {
  const s = await running();
  s.write({ steps: [...THREE_STEPS, { id: 4 }], quests: TWO.map((q, i) => (i ? q : { ...q, steps: `${q.steps}, 4` })) });
  const { question } = await s.side('add');
  assert.match(s.posts().find((p) => p.seq === question).text, /Add to the quest: step 4 \(part-4\) in "The house", which changes/);
  s.write(GROWN);
  const { question: whole } = await s.side('add');
  assert.doesNotMatch(s.posts().find((p) => p.seq === whole).text.split('\n')[0], /step 4 \(part-4\) in /, 'a new side quest is named itself');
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

test('an answer to one question answers no other, and one post can answer two', async () => {
  const s = await running();
  const say = async (text) => (await s.srv.personPost(s.id, text, { terminal: 't77' })).seq;
  s.write(GROWN);
  await s.side('stop', { why: 'stuck' }, 'housec');
  const { question: add } = await s.side('add');
  const { question: again } = await s.side('reopen', { why: 'the door sticks' }, 'housec');
  const no = await say(`#${add} no, and the door sticks`);
  await assert.rejects(s.side('reopen', { person_post: no }, 'housec'), /does not answer it/);
  const both = await say(`#${add} no. #${again} yes`);
  await s.side('add', { person_post: both });
  await s.side('reopen', { person_post: both }, 'housec');
  assert.deepEqual([s.lists().quests.length, s.lists().quests[0].stopped], [2, null]);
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
  assert.deepEqual([Object.keys(broken.hallView), broken.hallView.paused.by], [['error', 'paused'], 'you']);
  assert.match(broken.hallView.error, /side quests cannot be read/);
  assert.ok(broken.members.build, 'the rest of the panel stays');
});

test('a step that was stopped stays stopped for the panel, also when more posts came than it gets', async () => {
  const s = await setup().approve();
  const { seq } = await s.call('swarm_decide', { kind: 'stopped', step: '1', why: 'left out', what: 'your word' });
  for (let i = 0; i < 130; i++) appendPost(s.appHome, s.id, { ts: Date.now(), from: 'coordinator', to: [], text: `note ${i}`, channel: 'general', kind: 'message' });
  const selected = await snapshot(s);
  assert.ok(selected.posts[0].seq > seq, 'the stop is older than the posts it gets');
  assert.deepEqual((selected.earlierPosts ?? []).filter((p) => p.decision).map((p) => [p.seq, p.decision.kind, p.decision.step]), [[seq, 'stopped', '1']]);
});

test('a question that still waits for the person reaches the panel, however many posts came after it', async () => {
  const s = await setup().approve();
  const ask = async (what) => (await s.call('swarm_decide', { kind: 'ask', what, why: 'it is yours', default: 'we wait' })).seq;
  const many = () => { for (let i = 0; i < 130; i++) appendPost(s.appHome, s.id, { ts: Date.now(), from: 'coordinator', to: [], text: `note ${i}`, channel: 'general', kind: 'message' }); };
  const [waits, answered] = [await ask('Blue or green?'), await ask('Round or square?')];
  await s.call('swarm_decide', { kind: 'answered', what: 'square', answers: answered, person_post: (await s.srv.personPost(s.id, `#${answered} square`, { terminal: 't77' })).seq });
  assert.equal('openQuestions' in (await snapshot(s)), false, 'it is among the posts the panel gets');
  many();
  await ask('Big or small?');
  const { posts, openQuestions } = await snapshot(s);
  assert.deepEqual(openQuestions, s.posts().filter((p) => p.seq === waits), 'only what is open, and not what the posts have');
  assert.ok(posts[0].seq > waits && !posts.some((p) => p.seq === waits), 'and never among the posts');
  await s.call('swarm_decide', { kind: 'answered', what: 'blue', answers: waits, person_post: (await s.srv.personPost(s.id, `#${waits} blue`, { terminal: 't77' })).seq });
  assert.equal('openQuestions' in (await snapshot(s)), false);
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
  const { question } = await s.side('reopen', { why: 'there is a key' }, 'trustc');
  const { seq } = await s.srv.personPost(s.id, `#${question} yes.\nhere is the key`, { terminal: 't77' });
  await s.side('reopen', { person_post: seq }, 'trustc');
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

// ---- Check of the Hall: one list of who is where, for the panel, Pause and the limit ----

/** Step 1 has been through its lanes: what comes next is somebody who tries the cases. */
async function stepOneDone() {
  const s = await running();
  const a = standIns(s);
  await s.add('build-9', { step: '1', lane: 'builder' }, 'housec');
  await a.work('build-9', { task: '1', lane: 'builder' });
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await a.check('check-9', '1');
  for (const name of ['build-9', 'check-9']) s.status(name, 'idle');
  return s;
}

test('an agent that tries a side quest\'s cases is one of its agents: at work, asking, paused and finishing, and it takes one place', async () => {
  const s = await stepOneDone();
  await s.add('check-1', { step: '1', workspace: 'reviewer' }, 'housec');
  s.status('check-1', 'working');
  let { hallView } = await snapshot(s);
  assert.deepEqual([hallView.sideQuests[0].working, hallView.sideQuests[1].working, hallView.members['check-1']], [1, 0, 's1']);
  await assert.rejects(s.add('build-1', { step: '2', lane: 'builder', max_workers: 1 }, 'housec'), /1 agents are at work/, 'counted once');
  await s.add('build-1', { step: '2', lane: 'builder', max_workers: 2 }, 'housec');
  s.status('check-1', 'blocked');
  ({ hallView } = await snapshot(s));
  assert.deepEqual([hallView.sideQuests[0].state, hallView.sideQuests[0].needs], ['needs', ['check-1']]);
  s.status('check-1', 'working');
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house' });
  assert.match(s.sent('check-1'), /paused the side quest "The house"/, 'it hears of the pause');
  ({ hallView } = await snapshot(s));
  assert.deepEqual(hallView.sideQuests[0].paused.finishing.sort(), ['build-1', 'check-1']);
  s.status('check-1', 'idle');
  await s.post('check-1', 'I stop here', { kind: 'blocked' });
  assert.deepEqual((await snapshot(s)).hallView.sideQuests[0].paused.finishing, ['build-1']);
  await s.post('coordinator', 'a question', { to: ['check-1'], kind: 'message' });
  assert.doesNotMatch(s.sent('check-1'), /a question/, 'a post waits for Resume, as for everybody of a paused side quest');
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house', resume: true });
  assert.match(s.sent('check-1'), /#\d+|a question/);
});

test('an agent that had a lane and now tries the cases under the same name still takes a place', async () => {
  const s = await stepOneDone();
  await s.call('swarm_kill', { name: 'check-9' }, 'housec');
  await s.add('check-9', { step: '1', workspace: 'reviewer' }, 'housec');
  s.status('check-9', 'working');
  assert.equal((await snapshot(s)).hallView.sideQuests[0].working, 1);
  await assert.rejects(s.add('build-3', { step: '3', lane: 'builder', max_workers: 1 }, 'trustc'), /1 agents are at work/);
});

test('a coordinator that still types when its side quest is paused is still finishing, and takes no place', async () => {
  const s = await running();
  s.status('housec', 'working');
  s.status('trustc', 'idle');
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house' });
  let { hallView } = await snapshot(s);
  assert.deepEqual([hallView.sideQuests[0].paused.finishing, hallView.sideQuests[0].working], [['housec'], 0]);
  await s.srv.pause(s.id, { terminal: 't77' });
  assert.deepEqual((await snapshot(s)).hallView.paused.finishing, ['housec']);
  s.status('housec', 'idle');
  ({ hallView } = await snapshot(s));
  assert.deepEqual([hallView.sideQuests[0].paused.finishing, hallView.paused.finishing], [[], []]);
});

test('damaged lists in a paused quest: the pause still shows, and Pause and Resume of the whole quest work', async () => {
  const s = await running();
  const file = path.join(s.appHome, 'data/herdr-swarm', s.id, 'side-quests.json');
  const good = fs.readFileSync(file, 'utf8');
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  s.status('build', 'working');
  fs.writeFileSync(file, '{"half');
  const paused = await s.cli(['pause', s.id], inShell);
  assert.deepEqual([paused.ok, paused.data?.paused], [true, 'you'], paused.error);
  const { hallView } = await snapshot(s);
  assert.deepEqual(Object.keys(hallView).sort(), ['error', 'paused']);
  assert.deepEqual([hallView.paused.by, hallView.paused.finishing.includes('build')], ['you', true]);
  assert.equal((await s.cli(['post-person', s.id, 'hello'], inShell)).ok, true, 'the person still gets through');
  const resumed = await s.cli(['resume', s.id], inShell);
  assert.deepEqual([resumed.ok, resumed.data?.paused], [true, null], resumed.error);
  assert.deepEqual(Object.keys((await snapshot(s)).hallView), ['error']);
  const one = await s.cli(['pause', s.id, 'Trust'], inShell);
  assert.deepEqual([one.ok, /cannot be read/.test(one.error), /JSON|side-quests\.json|Unexpected|ENO/.test(one.error), /side-quests\.json/.test(one.todo)], [false, true, false, true], one.error);
  fs.writeFileSync(file, good);
  assert.equal((await s.cli(['pause', s.id, 'Trust'], inShell)).ok, true);
});

test('damaged lists while one side quest is paused: a post to its agents waits, the person gets through, and it goes out after repair and Resume', async () => {
  const s = await stepOneDone();
  await s.add('check-1', { step: '1', workspace: 'reviewer' }, 'housec');
  await s.post('check-1', 'I stop here', { kind: 'blocked' });
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house' });
  const file = path.join(s.appHome, 'data/herdr-swarm', s.id, 'side-quests.json');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{"half');
  await s.post('coordinator', 'question-one', { to: ['check-1'], kind: 'message' });
  assert.doesNotMatch(s.sent('check-1'), /question-one/);
  assert.equal(s.run().held.length, 1);
  await s.srv.personPost(s.id, '@check-1 hello');
  assert.match(s.sent('check-1'), /hello/);
  fs.writeFileSync(file, good);
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house', resume: true });
  assert.match(s.sent('check-1'), /question-one/);
  assert.deepEqual(s.run().held, []);
});

test('a builder\'s work that is not merged: the next step says merge first, and a tester hears why its result does not count', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build-1', { 'src/p1/a.js': '1\n' });
  const { next } = await s.side('next', {}, 'housec');
  assert.deepEqual([next.do, next.lane], ['start', 'checker']);
  assert.match(next.text, /src\/p1\/a\.js is not merged into the main working tree yet.*[Mm]erge/);
  await s.add('check-1', { step: '1', lane: 'checker' }, 'housec');
  await assert.rejects(a.check('check-1', '1'), (e) => /src\/p1\/a\.js is not merged into the main working tree yet/.test(e.message) && !/older code/.test(e.message));
  await a.merge(s.members()['build-1'].branch);
  assert.doesNotMatch((await s.side('next', {}, 'housec')).next.text, /merge/i);
  await a.check('check-1', '1');
  assert.equal(s.lists().tasks[0].lanes.checker.state, 'done');
});

test('a refresh of the panel with side quests and 12 agents: each live chat is asked once, at most 8 at the same time, and one answer gives the Hall and the row what they need', async () => {
  const s = await running();
  const names = Array.from({ length: 12 }, (_, i) => `a-${i}`);
  names.forEach((name) => s.terminal(`t-${name}`));
  updateMembers(s.appHome, s.id, (m) => { names.forEach((name, i) => { m.members[name] = { name, role: 'tester', provider: 'codex', workspace: 'reviewer', step: i < 6 ? '1' : '3', status: 'working', chatId: `c-${name}`, terminal: `t-${name}` }; }); });
  s.end('a-11', 'stopped_by_restart');
  let [now, most] = [0, 0];
  const state = { 'c-a-0': { dialog: { id: 'd', method: 'permission', title: 'May I?' } }, 'c-a-1': { rateLimit: { message: 'made up limit' } }, 'c-a-2': { model: { name: 'M' }, thinking: 'high' } };
  s.hooks['host inspect'] = async (args) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 150));
    now--;
    const said = state[args[args.indexOf('--chat') + 1]];
    return said ? { code: 0, stdout: JSON.stringify({ state: said }), stderr: '' } : { code: 1, stdout: '', stderr: 'no host' };
  };
  s.calls.length = 0;
  const { members, hallView, stall } = (await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected;
  const asked = s.calls.filter(([, what]) => what === 'inspect').map((c) => c[c.indexOf('--chat') + 1]);
  const chats = Object.values(s.members()).map((m) => m.chatId).filter((chat) => chat !== 'c-a-11');
  assert.deepEqual(asked.toSorted(), chats.toSorted(), 'the 11 that are live and the two side coordinators, each once');
  assert.equal(most, 8);
  assert.deepEqual([members['a-0'].dialog.title, members['a-1'].rateLimited, members['a-2'].liveModel, members['a-2'].liveEffort], ['May I?', true, 'M', 'high']);
  assert.equal(members['a-11'].live.reason, 'stopped_by_restart');
  assert.deepEqual(stall?.stopped, ['a-11']);
  assert.deepEqual(hallView.sideQuests.map((q) => [q.working, q.needs]), [[6, ['a-0']], [5, undefined]], 'not the one that is gone');
});
