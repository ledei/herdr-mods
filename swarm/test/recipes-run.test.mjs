// The recipes in a running quest: what the tools do with them. The rules themselves are in recipes.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { usedUp } from '../lib/quota.mjs';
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

test('refused in words for the person, who can start an agent in the panel too; what an agent does about it is apart', async () => {
  const forPerson = (words, todo) => (e) => {
    assert.match(e.message, words);
    assert.doesNotMatch(e.message, /workspace|recipe:|swarm_/);
    assert.match(e.todo, todo);
    return true;
  };
  await assert.rejects((await question()).add('dev'), forPerson(/@dev was not started: this quest is a question, so no agent can change files\./, /workspace: "reviewer"[^]*swarm_plan with recipe: "build"/));
  const s = await setup(planOf(LINKED, CHALLENGERS)).approve({ recipe: 'build' });
  await assert.rejects(s.add('red'), forPerson(/@red was not started: it looks for what is wrong, so it only reads\./, /workspace: "reviewer"/));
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
  s.srv = s.make('t1', { env: { ...s.env, HC_TERMINAL_ID: 't1', HERDR_QUEST_LOG: '1' } });
  await s.call('swarm_report', { text: ANSWER });
  await s.srv.personPost(s.id, 'And on a phone?', { terminal: 't77' });
  assert.equal(s.plan().stage, 'archive');
  const moves = fs.readFileSync(s.srv.questLog.file, 'utf8').split('\n').filter((l) => / quest stage /.test(l)).map((l) => JSON.parse(l.slice(l.indexOf('{'))));
  assert.deepEqual(moves.slice(-2).map((m) => [m.from, m.to]), [['summons', 'keep'], ['keep', 'archive']]);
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

// ---- The plan ----

const DEPENDS = '- others depend on: the board format that the app reads';
/** A plan that passes, with this "## Recipe" and these extra agents. */
const planOf = (lines, { agents = [], ...more } = {}) => planText({ steps: [{ id: 1 }], ...more })
  .replace('## Agents\n', `## Recipe\n${lines.join('\n')}\n\n## Agents\n${agents.map((a) => `- ${a}\n`).join('')}`);
const NORMAL = ['- kind: build', '- others depend on: none'];
const LINKED = ['- kind: build', DEPENDS];
const STRICT = planOf(NORMAL).replace('- Level: Quick\n- Touches: none', '- Level: Strict\n- Touches: payments');

test('plan: a bug says how it fails, or it is not proposed; what the plan says about its recipe is kept with the approval', async () => {
  const s = await setup().start({ recipe: 'bug' });
  assert.match((await s.call('swarm_propose')).failures.join(), /started as "bug", and the plan has no "## Recipe" section/);
  s.write(planOf(['- kind: bug', '- others depend on: none']));
  assert.match((await s.call('swarm_propose')).failures.join(), /make it fail/);
  s.write(planOf(['- kind: bug', '- others depend on: none', '- fails: `npm test` saves twice']));
  assert.equal((await s.call('swarm_propose')).ok, true);
  await s.srv.approve(s.id);
  assert.equal(s.plan().recipePlan.fails, '`npm test` saves twice');
  assert.deepEqual(approvedFile(s).recipePlan, s.plan().recipePlan);
});

test('plan: why it needs a challenge is in the answer to swarm_propose, also when the plan is refused', async () => {
  const proposed = async (text) => { const s = await setup(text).start(); return s.call('swarm_propose'); };
  assert.deepEqual((await proposed(planOf(LINKED))).challenge.why, ['other code depends on it: the board format that the app reads']);
  assert.match((await proposed(STRICT)).challenge.why.join(), /payments|money/);
  const refused = await proposed(planOf(LINKED).replace('- done: tests pass', ''));
  assert.deepEqual([refused.ok, refused.challenge.why.length], [false, 1]);
  assert.ok(!('challenge' in await proposed(planOf(NORMAL))));
});

test('no recipe: the plan is proposed, approved and saved as before, also when it is Strict', async () => {
  const s = await setup(planText().replace('- Level: Quick\n- Touches: none', '- Level: Strict\n- Touches: payments')).start();
  const r = await s.call('swarm_propose');
  assert.deepEqual(Object.keys(r).sort(), ['next', 'ok', 'stage', 'swarmId', 'warnings']);
  await s.srv.approve(s.id);
  assert.deepEqual(s.plan().approvedFields, ['finishLine', 'size', 'agents', 'building', 'proof', 'proofLevel', 'start']);
  assert.deepEqual(s.plan().building[0].owners, ['build']);
  s.hooks['hc run'] = () => { throw new Error('opus is not answering'); };
  await assert.rejects(s.add('build', { step: '1' }), /not answering/);
  assert.ok(!('failedStarts' in s.plan()));
});

test('no recipe: the roles that recipes add mean nothing there, before and after the approval', async () => {
  const s = await setup().start();
  await assert.rejects(s.add('red', { role: 'challenger', workspace: 'reviewer' }), /before approval only role researcher, reviewer or verifier \(/);
  const t = await setup().approve();
  const own = { step: '1', provider: 'claude', model: 'opus', effort: 'high', reason: 'one more' };
  await t.add('red', { role: 'challenger', workspace: 'split', ...own });
  await t.add('green', { role: 'rival', workspace: 'split', ...own });
  assert.deepEqual(t.started(), ['red', 'green']);
  assert.doesNotMatch(t.sent('red'), /Your findings/);
  assert.equal((await t.call('swarm_switch', { name: 'green', model: 'sonnet', reason: 'it is slow' })).switched.length, 1);
});

const RIVALS = [...NORMAL, '- rivals: how posts are stored. Agents: red, blue. Judge: umpire. Why: every quest reads the format. Cost: about three times one builder'];
const TEAM = { agents: ['red (builder): claude opus high, because it is the hard part', 'blue (builder): claude sonnet high, because it sees it another way', 'umpire (judge): claude haiku high, because it made none of them'], steps: [{ id: 1, owner: 'red' }] };

test('plan: everyone who makes a version counts as a builder of that step', async () => {
  const s = await setup(planOf(RIVALS, TEAM)).approve({ recipe: 'build' });
  assert.deepEqual(s.plan().building.map((b) => b.owners), [['red', 'blue']]);
  const two = await setup(planOf(RIVALS, { ...TEAM, steps: [{ id: 1, owner: 'red' }, { id: 2 }] })).approve();
  assert.deepEqual(two.plan().building.map((b) => b.owners), [['red', 'blue'], ['build']], 'and of no other step');
});

// ---- A challenge ----

const challenger = (s, name, model, args = {}) => s.add(name, { role: 'challenger', workspace: 'reviewer', provider: 'claude', model, ...args });
const found = (s, name, findings, text = 'I read the plan') => s.post(name, text, { kind: 'review', findings });
const answer = (s, ...findings) => s.call('swarm_post', { from: 'coordinator', to: [], text: 'what we do with them', findings });
const report = (s, args = {}) => s.call('swarm_report', { text: 'all of it', ...args });

/** An approved quest with everything built and tested on the final commit, up to its report. */
async function built(text, { smallJob } = {}) {
  const s = await setup(text).approve({ recipe: 'build', ...(smallJob ? { small_job: true } : {}) });
  s.commit(s.cwd, { 'src/p1/a.js': 'a\n' });
  await s.add('check', { workspace: 'reviewer' });
  const at = s.git('rev-parse', 'HEAD');
  const proof = { command: 'npm test', output: '5 pass, 0 fail', exit: 0, commit: at };
  s.proof = (check) => ({ ...proof, check });
  await s.post('check', `VERIFIED ${at} step 1`, { proofs: [proof], touches: ['none'] });
  await s.post('check', `VERIFIED ${at} whole quest`, { proofs: [proof, s.proof('nearby')], touches: ['none'], answers: [{ n: 1, answer: 'yes', seen: 'I ran it' }] });
  return s;
}

test('challenge: the plan is challenged before the approval, without a seat at the Council, and also in a small job', async () => {
  const s = await setup(planOf(LINKED)).start({ recipe: 'build', small_job: true });
  await reads(s, 'map');
  await assert.rejects(reads(s, 'risk'), /small job has one researcher/);
  await challenger(s, 'red', 'opus');
  await challenger(s, 'blue', 'sonnet');
  await assert.rejects(s.add('green', { role: 'challenger' }), /not approved yet/, 'it only reads');
  s.write(planOf(LINKED).replace('size: large', 'size: small'));
  assert.deepEqual((await s.call('swarm_propose')).failures ?? [], []);
  assert.equal((await s.call('swarm_council')).needed, false);
  const t = await setup().start({ recipe: 'build' });
  await reads(t, 'map');
  await challenger(t, 'red', 'opus');
  await replan(t, { small_job: true });
  assert.equal(t.plan().smallJob, true, 'it is no second researcher');
  const u = await setup().start({ recipe: 'build', small_job: true });
  await challenger(u, 'red', 'opus');
  await reads(u, 'map');
  assert.deepEqual(u.started(), ['red', 'map'], 'nor does it take the place of the first');
});

test('challenge: a finding carries the model that found it, from the list of agents, and a number to answer it by', async () => {
  const s = await setup(planOf(LINKED)).start({ recipe: 'build' });
  await challenger(s, 'red', 'opus');
  await challenger(s, 'blue');
  const r = await found(s, 'red', [{ what: 'The lock is never freed', shown: '`node lock.js` hangs' }, { what: 'Two names for one thing' }]);
  assert.match(last(s), new RegExp(`#${r.seq}\\.1: The lock is never freed\\. Shown: .node lock\\.js. hangs[^]*#${r.seq}\\.2: Two names`));
  assert.deepEqual(s.posts().at(-1).findings.by, { provider: 'claude', model: 'opus' });
  await found(s, 'blue', []);
  assert.deepEqual(s.posts().at(-1).findings.by, { provider: 'claude', model: 'default' });
  assert.match(last(s), /Findings: none/);
  const before = s.posts().length;
  await assert.rejects(s.call('swarm_post', { from: 'red', text: 'x', findings: [{ what: 'x' }] }), /own terminal/);
  await assert.rejects(answer(s, { what: 'I found something' }), /same.*outcome/);
  await assert.rejects(found(s, 'red', [{ what: ' ' }]), /what/);
  await assert.rejects(found(s, 'red', 'the lock'), /has to be a list/);
  await assert.rejects(answer(s, { same: ['99.1'], outcome: 'acted on' }), /no finding #99\.1/);
  await assert.rejects(answer(s, { same: [`${r.seq}.1`], outcome: 'dismissed', why: 'it is fine' }), /shown failing.*checked/);
  await assert.rejects(answer(s, { same: [`${r.seq}.2`], outcome: 'later' }), /acted on or dismissed/);
  await assert.rejects(s.call('swarm_post', { from: 'coordinator', text: 'x', findings: [{ same: [`${r.seq}.2`], outcome: 'acted on' }] }, 'blue'), /own terminal/, 'no agent answers in the coordinator\'s name');
  assert.equal(s.posts().length, before, 'nothing half is saved');
  const old = await setup().start({ approval: false });
  await reads(old, 'map');
  await assert.rejects(found(old, 'map', []), /rules/);
  const running = await setup().approve();
  await running.add('build', { step: '1', workspace: 'split' });
  await assert.rejects(found(running, 'build', []), /only reads/, 'whoever builds does not challenge the work');
});

test('challenge: the report shows what was acted on and what was dismissed with why, first what most models found', async () => {
  const s = await built(planOf(LINKED));
  await challenger(s, 'red', 'opus', { effort: 'high', reason: 'it challenges the code' });
  await challenger(s, 'blue', 'sonnet', { effort: 'high', reason: 'it challenges the code' });
  const a = await s.post('red', 'I read the change', { kind: 'review', proofs: [s.proof('challenge')], findings: [{ what: 'A name is unclear' }, { what: 'The lock stays' }] });
  const b = await found(s, 'blue', [{ what: 'Nobody frees the lock' }, { what: 'The key is readable', security: true }]);
  await answer(s, { same: [`${a.seq}.1`], outcome: 'dismissed', why: 'the whole file uses it' });
  await assert.rejects(report(s), new RegExp(`Not reported yet[^]*#${b.seq}\\.2[^]*The key is readable`));
  await assert.rejects(report(s), (e) => !/lock/.test(e.message), 'one model without anything shown holds nothing back');
  await answer(s, { same: [`#${a.seq}.2`, `${b.seq}.1`], outcome: 'acted on' }, { same: [`${b.seq}.2`], outcome: 'dismissed', why: 'it is the public one', checked: 'read keys.js:4' });
  await report(s);
  const [, block] = /## Challenge\n([^]*?)(\n\n|$)/.exec(last(s));
  const lines = block.split('\n');
  assert.match(lines[0], /^- 2 models looked for what is wrong: claude opus and claude sonnet come from the same maker \(Claude\)/);
  assert.match(lines[1], /Acted on, found by 2 models: The lock stays/);
  assert.match(block, /Dismissed, found by 1 model, security: The key is readable\. Why: it is the public one\. Checked: read keys\.js:4/);
  assert.match(block, /Dismissed, found by 1 model: A name is unclear\. Why: the whole file uses it/);
});

test('challenge: an unanswered finding that blocks nothing is told, and a later answer takes the place of an earlier one', async () => {
  const s = await built(planOf(NORMAL));
  await challenger(s, 'red', 'opus', { effort: 'high', reason: 'it challenges the code' });
  const { seq } = await found(s, 'red', [{ what: 'A name is unclear' }, { what: 'Too slow' }]);
  await answer(s, { same: [`${seq}.2`], outcome: 'dismissed', why: 'it runs once a day' });
  await answer(s, { same: [`${seq}.2`], outcome: 'acted on' });
  await report(s);
  assert.match(last(s), /Only claude opus looked for what is wrong/);
  assert.match(last(s), new RegExp(`Not answered, found by 1 model: A name is unclear \\(#${seq}\\.1\\)`));
  assert.match(last(s), /Acted on, found by 1 model: Too slow/);
  assert.doesNotMatch(last(s), /once a day/);
});

test('challenge: a quest that stops with a finding that blocks still ends, and says so', async () => {
  const s = await built(planOf(NORMAL));
  await challenger(s, 'red', 'opus', { effort: 'high', reason: 'it challenges the code' });
  await found(s, 'red', [{ what: 'The key is readable', security: true }]);
  await assert.rejects(report(s), /The key is readable/);
  await s.call('swarm_decide', { kind: 'stopped', step: 'whole', why: 'nobody can say whether the key is public', what: 'your word on the key' });
  await report(s);
  assert.match(last(s), /^## Needs you\n- Stopped/);
  assert.match(last(s), /Not answered, found by 1 model, security: The key is readable/);
});

test('challenge: asked for below Strict too when other code depends on the work, and only then', async () => {
  const s = await built(planOf(LINKED));
  await assert.rejects(report(s), /a challenge by several models, since other code depends on it \(challenge\)\. Nobody ran it/);
  await report(s, { skipped: [{ check: 'challenge', why: 'no quota for a second model' }] });
  assert.match(last(s), /a challenge by several models.*no quota for a second model/);
  assert.match(last(s), /^## Needs you\n- 2 of the 3 checks that Quick and the plan's recipe ask for passed\./, 'counted with those of the level');
  const t = await built(planOf(NORMAL));
  await report(t);
  assert.doesNotMatch(last(t), /challenge/i);
  const both = await built(STRICT.replace('- others depend on: none', DEPENDS));
  const asked = await report(both).then(() => '', (e) => e.message);
  assert.equal(asked.match(/\(challenge\)/g).length, 1, 'Strict asks for it already');
});

test('challenge: in two repositories a finding counts once, a proof may be about either, and a refused report saves no decision', async () => {
  const s = setup(planOf(LINKED, { steps: [{ id: 1, owns: 'src/p1/, ../other/db/' }] }));
  const other = path.join(s.tmp, 'other');
  fs.mkdirSync(other);
  execFileSync('git', ['-C', other, 'init', '-q', '-b', 'main']);
  s.commit(other, { 'db/r': '1' });
  await s.approve({ recipe: 'build' });
  const [a, b] = [s.commit(s.cwd, { 'src/p1/a.js': 'a\n' }), s.commit(other, { 'db/r': '2' })];
  await s.add('check', { workspace: 'reviewer' });
  await challenger(s, 'red', 'sonnet', { effort: 'high', reason: 'it challenges the code' });
  const proof = { command: 'npm test', output: '5 pass, 0 fail', exit: 0 };
  await s.post('check', `VERIFIED ${a}, ${b} step 1`, { proofs: [proof], touches: ['none'] });
  await s.post('red', 'I read both', { kind: 'review', proofs: [{ ...proof, commit: b, check: 'challenge' }], findings: [] });
  // The last look at the whole: one post, one commit of each, and something it found.
  const { seq } = await s.post('check', `VERIFIED ${a}, ${b} whole quest`, { proofs: [proof, { ...proof, check: 'nearby' }], touches: ['none'], findings: [{ what: 'The key is readable', security: true }] });
  const decisions = () => s.posts().filter((p) => p.kind === 'decision').length;
  const before = decisions();
  await assert.rejects(report(s, { skipped: [{ check: 'eval', why: 'nobody was there to judge' }] }), (e) => e.message.match(new RegExp(`#${seq}\\.1`, 'g')).length === 1);
  assert.equal(decisions(), before);
  await answer(s, { same: [`${seq}.1`], outcome: 'dismissed', why: 'it is the public one', checked: 'read keys.js:4' });
  await report(s, { skipped: [{ check: 'eval', why: 'nobody was there to judge' }] });
  assert.equal(decisions(), before + 1);
  assert.equal(last(s).match(/The key is readable/g).length, 1);
  assert.match(last(s), /Dismissed, found by 1 model, security: The key is readable/);
  assert.match(last(s), /## Challenge\n- 2 models looked/);
});

// ---- Rivals, and which models ----

/** What the usage panel saved: these providers have nothing left. */
const usedUpNow = (s, ...providers) => {
  const sec = Date.now() / 1000;
  const bucket = (percent) => ({ installed: true, report: { status: 'ok', observedAt: sec - 60, windows: [{ id: 'week', short: 'week', long: 'week', percent, resetsAt: sec + 3600 }] } });
  fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': Object.fromEntries(['claude', 'codex', 'antigravity'].map((p) => [p, bucket(providers.includes(p) ? 100 : 10)])) }));
};
const CHALLENGERS = { agents: ['red (challenger): claude opus high, because it finds what others miss', 'blue (challenger): claude sonnet high, because it sees it another way'] };

test('models: with only Claude left, two different Claude models are picked, and the report says that they share a maker', async () => {
  const s = await built(planOf(LINKED, CHALLENGERS));
  usedUpNow(s, 'codex', 'antigravity');
  const { different } = await s.call('swarm_models');
  assert.deepEqual(different.picks, [{ provider: 'claude', model: 'opus' }, { provider: 'claude', model: 'sonnet' }]);
  assert.match(different.note, /same maker/);
  await s.add('red', { workspace: 'reviewer' });
  await s.add('blue', { workspace: 'reviewer' });
  await s.post('red', 'I read the change', { kind: 'review', proofs: [s.proof('challenge')], findings: [] });
  await s.post('blue', 'I read it too', { kind: 'review', proofs: [s.proof('challenge')], findings: [] });
  await report(s);
  assert.match(last(s), /## Challenge\n- 2 models looked for what is wrong: claude opus and claude sonnet come from the same maker \(Claude\), and models from one maker tend to miss the same things\.\n- They found nothing\./);
});

test('models: one that did not start in this quest is not picked again until it starts', async () => {
  const s = await setup(planOf(LINKED)).start({ recipe: 'build' });
  usedUpNow(s, 'codex', 'antigravity');
  s.hooks['hc run'] = () => { throw new Error('opus is not answering'); };
  await assert.rejects(challenger(s, 'red', 'opus'), /not answering/);
  s.hooks = {};
  const picks = async (args = {}) => (await s.call('swarm_models', args)).different.picks.map((p) => p.model);
  assert.deepEqual(await picks(), ['sonnet', 'haiku']);
  assert.match((await s.call('swarm_models', { count: 3 })).different.problem, /2 of 3.*opus did not start: .*not answering/s);
  assert.deepEqual(await picks({ count: 1, not: [{ provider: 'claude', model: 'sonnet' }] }), ['haiku'], 'the judge is on none of the rivals\' models');
  await challenger(s, 'red', 'opus');
  assert.deepEqual(await picks(), ['opus', 'sonnet']);
  s.hooks['hc run'] = () => { throw new Error('claude is not answering'); };
  await assert.rejects(challenger(s, 'blue'), /not answering/);
  assert.deepEqual(await picks(), [], 'not even its default model starts');
  for (const args of [{ count: 0 }, { count: 4 }, { count: 1.5 }]) await assert.rejects(s.call('swarm_models', args), /1, 2 or 3/);
  for (const not of [[{ provider: 'claude' }], [null], 'opus']) await assert.rejects(s.call('swarm_models', { not }), /list of \{ provider, model \}/);
});

test('rivals: the judge never runs on the model of a rival, not at the start and not after a switch', async () => {
  const s = await setup(planOf(RIVALS, TEAM)).approve({ recipe: 'build' });
  await s.add('red', { step: '1' });
  await s.add('blue', { step: '1' });
  usedUpNow(s, 'claude');
  await assert.rejects(s.add('umpire', { workspace: 'reviewer', model: 'opus', reason: 'haiku has no quota' }), /judge has to be on another model.*claude opus/);
  assert.deepEqual(s.started(), ['red', 'blue']);
  usedUpNow(s);
  await s.add('umpire', { workspace: 'reviewer' });
  const to = async (name, model) => s.call('swarm_switch', { name, model, reason: 'it is slow' });
  const clash = await to('umpire', 'sonnet');
  assert.deepEqual(clash.switched, []);
  assert.match(clash.skipped[0].reason, /judge has to be on another model/);
  assert.match((await to('blue', 'haiku')).skipped[0].reason, /judge has to be on another model/, 'nor a rival onto the judge\'s');
  assert.equal(s.members().umpire.model, 'haiku');
  await assert.rejects(s.add('green', { role: 'rival', step: '1', provider: 'claude', model: 'fable', effort: 'high', reason: 'one more' }), /names red, blue/);
  const t = await setup(planOf(NORMAL)).approve({ recipe: 'build' });
  await assert.rejects(t.add('green', { role: 'rival', step: '1', provider: 'claude', model: 'fable', effort: 'high', reason: 'one more' }), /names no rivals/);
});

test('rivals: none of them can test the step, and the report says who made a version, who judged and whether they share a maker', async () => {
  const s = await setup(planOf(RIVALS, TEAM)).approve({ recipe: 'build' });
  await s.add('red', { step: '1' });
  await s.add('blue', { step: '1' });
  await s.add('umpire', { workspace: 'reviewer' });
  s.commit(s.cwd, { 'src/p1/a.js': 'a\n' });
  await s.add('check', { workspace: 'reviewer' });
  const at = s.git('rev-parse', 'HEAD');
  const proof = { command: 'npm test', output: '5 pass, 0 fail', exit: 0, commit: at };
  await assert.rejects(s.post('blue', `VERIFIED ${at} step 1`, { proofs: [proof], touches: ['none'] }), /no tester/);
  await s.post('check', `VERIFIED ${at} step 1`, { proofs: [proof], touches: ['none'] });
  await s.post('check', `VERIFIED ${at} whole quest`, { proofs: [proof, { ...proof, check: 'nearby' }], touches: ['none'], answers: [{ n: 1, answer: 'yes', seen: 'I ran it' }] });
  await report(s);
  assert.match(last(s), /## Rivals\n- @red \(claude opus\) and @blue \(claude sonnet\) each made their own version of "how posts are stored"\. @umpire \(claude haiku\) judged them\. claude opus, claude sonnet and claude haiku come from the same maker/);
});

test('models: the quota of Antigravity for other makers counts for every model of theirs, Fable and Codex too', () => {
  const sec = Date.now() / 1000;
  const window = (id, percent) => ({ id, short: id, long: id, percent, resetsAt: sec + 3600 });
  const usage = { antigravity: { report: { status: 'ok', observedAt: sec, windows: [window('gemini-weekly', 5), window('3p-weekly', 100)] } } };
  for (const model of ['claude-fable-5-high', 'codex-large', 'claude-opus-5-5-high', 'gpt-oss-120b']) assert.ok(usedUp(usage, 'agy', model, Date.now()), model);
  for (const model of ['gemini-4-neon-high', null, undefined]) assert.equal(usedUp(usage, 'agy', model, Date.now()), null, String(model));
});

test('challenge: a challenger hears how to send what it found, signs off with it, and never works in a place to write or gives a test result', async () => {
  const s = await built(planOf(LINKED, CHALLENGERS));
  await assert.rejects(s.add('red'), /it only reads/);
  await assert.rejects(s.add('third', { role: 'Challenger of the code', provider: 'claude', model: 'haiku', effort: 'high', reason: 'one more' }), /it only reads/);
  const old = await setup().start({ approval: false });
  await old.add('red', { role: 'challenger', workspace: 'split' });
  assert.deepEqual(old.started(), ['red'], 'a quest from before these rules goes on as it was');
  await s.add('red', { workspace: 'reviewer' });
  const brief = s.sent('red');
  assert.match(brief, /Your findings: send findings: \[\{ what, security, shown \}\]/);
  assert.doesNotMatch(brief, /Your test result|test failing before your change/);
  await s.post('red', 'I read all of it', { findings: [] });
  assert.equal(s.posts().at(-1).kind, 'done');
  await assert.rejects(s.post('red', `VERIFIED ${s.git('rev-parse', 'HEAD')} step 1`, { proofs: [s.proof()], touches: ['none'] }), /no tester/);
});

test('rivals: a plan with side quests cannot have them, since a step there has one builder at a time', async () => {
  const quests = [{ name: 'The house', coordinator: 'housec', steps: '1' }, { name: 'Trust', coordinator: 'trustc', steps: '2' }];
  const s = await setup(planOf(RIVALS, { agents: TEAM.agents, steps: [{ id: 1, owner: 'red' }, { id: 2 }], quests })).start({ recipe: 'build' });
  assert.deepEqual((await s.call('swarm_propose')).failures.map((f) => f.slice(0, 49)), ['rivals do not work in a quest with side quests, w']);
});
