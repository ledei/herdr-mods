// The recipes in a running quest: what the tools do with them. The rules themselves are in recipes.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { updatePlan } from '../lib/store.mjs';
import { planText, setup } from './fake/side-run.mjs';

const ANSWER = '## Answer\nIt saves twice, because the button has two listeners.\n\n## Sources\n- src/save.js:12: the second listener\n\n## Recommendation\nTake the second one away. I am sure of the cause.';
const NO_FILE = { plan_file: '' }; // a question has no plan of its own
const question = (args = {}) => setup().start({ recipe: 'question', ...NO_FILE, ...args });
const reads = (s, name, args = {}) => s.add(name, { role: 'researcher', workspace: 'reviewer', provider: 'claude', ...args });
const replan = (s, args) => s.call('swarm_plan', { title: 'Q', ...args });
const last = (s) => s.posts().at(-1).text;
const approvedFile = (s) => JSON.parse(fs.readFileSync(path.join(s.appHome, 'data/herdr-swarm', s.id, 'approved.json')));

// ---- The recipe of a quest ----

test('recipe: named when the quest starts, kept with what is approved, and a quest without one has no such field', async () => {
  const s = await setup().start({ recipe: 'bug' });
  assert.equal(s.plan().recipe, 'bug');
  await replan(s, { goal_line: 'x' });
  assert.equal(s.plan().recipe, 'bug');
  assert.equal(approvedFile(s).recipe, 'bug');
  const before = await setup().start();
  assert.ok(!('recipe' in before.plan()) && !('recipe' in approvedFile(before)));
  await assert.rejects(replan(s, { recipe: 'soup' }), /none of build, bug, question/);
  await assert.rejects(setup().start({ recipe: 'build', approval: false }), /approval switched off/);
});

test('recipe: only the coordinator changes it, and a plan that waits for the person goes back to drafting', async () => {
  const s = await setup().start();
  await reads(s, 'map');
  await assert.rejects(s.call('swarm_plan', { title: 'Q', recipe: 'bug' }, 'map'), /coordinator only/);
  assert.equal((await s.call('swarm_propose')).ok, true);
  await replan(s, { recipe: 'question' });
  assert.deepEqual([s.plan().stage, s.plan().council.state], ['archive', 'drafting']);
  await assert.rejects(s.srv.approve(s.id), /not awaiting approval/);
  const t = await setup().approve();
  await assert.rejects(replan(t, { recipe: 'question' }), /recipe cannot change any more/);
});

// ---- A question ----

test('question: nobody gets a place to write in, at any stage, and there is no plan to propose', async () => {
  const s = await question();
  for (const stage of ['summons', 'archive', 'council', 'forge', 'keep']) {
    updatePlan(s.appHome, s.id, (p) => { p.stage = stage; });
    for (const workspace of [undefined, 'worktree', 'split', 'inherit']) await assert.rejects(s.add('dev', { workspace }), /is a question, so no agent can change files/, `${stage} ${workspace}`);
  }
  updatePlan(s.appHome, s.id, (p) => { p.stage = 'archive'; });
  assert.deepEqual(s.started(), []);
  await assert.rejects(s.call('swarm_propose'), /a question has no plan to approve.*swarm_report/);
  const build = await setup().approve();
  await build.add('build', { step: '1' });
  assert.deepEqual(build.started(), ['build'], 'any other quest builds as before');
});

test('question: ends at the Keep with an answer that has its sources and a recommendation', async () => {
  const s = await question();
  await reads(s, 'map');
  await assert.rejects(s.call('swarm_report', { text: 'It saves twice.' }), /Not answered yet.*"## Answer" is missing.*"## Sources".*"## Recommendation"/s);
  assert.equal(s.plan().stage, 'archive');
  await s.call('swarm_report', { text: ANSWER });
  assert.equal(s.plan().stage, 'keep');
  assert.equal(s.posts().at(-1).kind, 'report');
  assert.ok(last(s).startsWith('## Needs you\n- Nothing.') && last(s).includes(ANSWER));
  await assert.rejects(s.call('swarm_report', { text: ANSWER }), /answered already/);
});

test('question: two researchers meet at the Council first, and what they still dispute stands in the answer', async () => {
  const s = await question();
  await reads(s, 'map');
  await reads(s, 'risk');
  await s.post('map', 'The save button has two listeners in save.js');
  await s.post('risk', 'The server takes both saves without a check');
  await assert.rejects(s.call('swarm_report', { text: ANSWER }), /have not discussed their findings/);
  await s.call('swarm_council');
  const seq = (from) => s.posts().find((p) => p.from === from).seq;
  const cite = (name, quote) => `#${seq(name)} "${quote}": I read the same lines and it also happens on a slow line`;
  await s.post('map', cite('risk', 'takes both saves'), { to: ['risk'], kind: 'message' });
  await s.post('risk', cite('map', 'has two listeners'), { to: ['map'], kind: 'message' });
  await s.post('map', 'Agreed.\nDisputed: none');
  await assert.rejects(s.call('swarm_report', { text: ANSWER }), /@risk has not signed off/);
  await s.post('risk', 'Mostly agreed.\nDisputed: the server has to check too, @map does not think so');
  assert.match((await s.call('swarm_council')).next, /swarm_report/, 'the Council does not send it to write a plan');
  await s.call('swarm_report', { text: ANSWER });
  assert.match(last(s), /## Still disputed\n- @risk: the server has to check too/);
});

test('question: what the person writes at the Keep opens it again without letting anybody write, and it is answered again', async () => {
  const s = await question();
  await s.call('swarm_report', { text: ANSWER });
  await s.srv.personPost(s.id, 'And on a phone?', { terminal: 't77' });
  assert.equal(s.plan().stage, 'archive');
  await assert.rejects(s.add('dev'), /is a question/);
  await reads(s, 'map');
  await s.call('swarm_report', { text: ANSWER.replace('twice', 'twice on a phone too') });
  assert.equal(s.plan().stage, 'keep');
  assert.match(last(s), /on a phone too/);
});

test('question: turned into a build, from any stage, it needs its own plan and approval before anybody writes', async () => {
  for (const answered of [false, true]) {
    const s = await question();
    await reads(s, 'map');
    if (answered) await s.call('swarm_report', { text: ANSWER });
    await replan(s, { recipe: 'build', plan_file: s.planFile });
    assert.deepEqual([s.plan().recipe, s.plan().stage, s.plan().council.state], ['build', 'archive', 'drafting'], `answered: ${answered}`);
    await assert.rejects(s.add('build', { step: '1' }), /not approved yet/);
    await assert.rejects(s.call('swarm_report', { text: ANSWER }), /stage forge/);
    s.write(planText().replace('## Done when', '## Recipe\n- kind: build\n- others depend on: none\n\n## Done when'));
    assert.deepEqual((await s.call('swarm_propose')).failures ?? [], []);
    await s.srv.approve(s.id);
    await s.add('build', { step: '1' });
    assert.deepEqual(s.started(), ['map', 'build']);
  }
});

test('question: its answer is copied when it closes, also after the person opened it again or wanted it built', async () => {
  const again = {
    'at the Keep': () => {},
    'opened again': (s) => s.srv.personPost(s.id, 'And on a phone?', { terminal: 't77' }),
    'to be built': (s) => replan(s, { recipe: 'build' }),
  };
  for (const [when, change] of Object.entries(again)) {
    const s = await question();
    await s.call('swarm_report', { text: ANSWER });
    await change(s);
    const { record } = await s.call('swarm_kill', { name: 'all' });
    assert.match(fs.readFileSync(path.join(record.dir, 'report.md'), 'utf8'), /two listeners/, when);
  }
  const s = await question();
  assert.equal((await s.call('swarm_kill', { name: 'all' })).record ?? null, null, 'nothing was answered, so nothing is kept');
});
