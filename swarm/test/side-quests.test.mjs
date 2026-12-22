import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkPlanFile } from '../lib/gate.mjs';
import * as sq from '../lib/side-quests.mjs';

const REPO = '/w/app';
const API = '/w/api';
const WHERE = { repos: [REPO, API], home: '/home/x', platform: 'darwin' };
const LANES = ['researcher', 'builder', 'checker', 'prover'];
const json = (x) => JSON.parse(JSON.stringify(x));
/** True when JSON gives the same back: no undefined, NaN, Infinity or anything that is not plain. */
const isPlain = (x) => x === null || ['string', 'boolean'].includes(typeof x) || Number.isFinite(x)
  || (Array.isArray(x) ? x.every(isPlain) : typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype && Object.values(x).every(isPlain));

const stepText = ({ id, name = `part ${id}`, owns = `src/p${id}/`, after = '' }) =>
  `### Step ${id}: ${name}\n- owner: dev-${id}\n- owns: ${owns}\n- done: tests pass\n${after ? `- after: ${after}\n` : ''}\n`;
const planText = (steps, section) => `# Plan\n\n## Goal\nx\n\n## Steps\n\n${steps.map(stepText).join('')}${section}\n\n## Risks\n- none\n`;
const questText = ({ name, coordinator, steps, after, cases = ['it works'] }) => [
  `- ${name}`, coordinator && `  - coordinator: ${coordinator}`, `  - steps: ${steps}`, after && `  - after: ${after}`, ...cases.map((c) => `  - case: ${c}`),
].filter(Boolean).join('\n');
const sideText = (quests, { kind = 'one goal', journey = 'sign in, check in, see the streak' } = {}) =>
  `## Side quests\n- kind: ${kind}\n${journey ? `- journey: ${journey}\n` : ''}${quests.map(questText).join('\n')}`;

const STEPS = [1, 2, 3, 4].map((id) => ({ id }));
const TWO = [{ name: 'The house', coordinator: 'house', steps: '1, 2' }, { name: 'Trust', coordinator: 'trust', steps: '3, 4' }];
const read = (text, extra = {}) => sq.readSideQuests(text, { ...WHERE, ...extra });
/** A saved quest from a plan that has to be right. */
function begin(steps = STEPS, quests = TWO, opts = {}) {
  const text = planText(steps, sideText(quests, opts));
  assert.deepEqual(checkPlanFile(text, { cwd: REPO, ...WHERE }).failures, [], 'the plan check of today accepts the plan');
  const plan = read(text);
  assert.deepEqual(plan.problems, []);
  return sq.newSideQuests(plan, { level: opts.level ?? 'Quick' });
}
const go = (state, task, lane, agent, now = {}) => {
  const claimed = sq.claim(state, { task, lane, agent, at: 1 }, now);
  const r = sq.confirm(claimed, { task, lane, agent }, now);
  assert.equal(r.go, true, r.why);
  return r.state;
};
const end = (state, task, lane, agent, more = {}) => sq.endLane(state, { task, lane, agent, result: 'pass', ...more });
/** One Quick step from start to finish, with its file changed and checked. */
function finishStep(state, task, commit = `c${task}`, file = `src/p${task}/a.js`) {
  let s = go(state, task, 'builder', `b${task}`);
  s = sq.recordChange(s, { task, by: `b${task}`, commit, repo: REPO, files: [file] });
  s = end(s, task, 'builder', `b${task}`);
  s = go(s, task, 'checker', `k${task}`);
  s = sq.recordCheck(s, { by: `k${task}`, commit, repo: REPO, files: [file], behind: [] });
  return end(s, task, 'checker', `k${task}`);
}
function finishQuest(state, id, commit = `lock-${id}`) {
  let s = state;
  for (const t of s.tasks.filter((x) => x.quest === id)) s = finishStep(s, t.id);
  for (const c of s.cases.filter((x) => x.quest === id)) s = sq.recordCase(s, { id: c.id, result: 'pass', commit, by: 'tester', behind: [] });
  return sq.lock(s, { quest: id, commit });
}
const whyOf = (state, task, now = {}) => sq.schedule(state, now).wait.find((w) => w.task === task)?.why ?? null;
const startsOf = (state, now = {}) => sq.schedule(state, now).start.map((s) => `${s.task}:${s.lane}`);

test('pure: the module reads no clock, files, process or random numbers', () => {
  const source = fs.readFileSync(new URL('../lib/side-quests.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /Date\.now|new Date\(\)|Math\.random|process\.|node:(fs|os|child_process)|\bimport\(/);
});

// ---- The plan ----

test('plan: a quest without the section has no side quests at all', () => {
  assert.equal(read(planText(STEPS, '')), null);
  assert.equal(read(planText(STEPS, '## Side quests\n- none')), null);
  assert.equal(read(planText(STEPS, '```md\n## Side quests\n- kind: one goal\n```')), null, 'an example in a code block is no section');
});

test('plan: kind, order, coordinator, steps and cases are read', () => {
  const p = read(planText(STEPS, sideText([TWO[0], { ...TWO[1], after: 'The house', cases: ['a', 'b: with a colon'] }])));
  assert.deepEqual(p.problems, []);
  assert.equal(p.kind, 'goal');
  assert.equal(p.journey, 'sign in, check in, see the streak');
  assert.deepEqual(p.quests.map((q) => [q.id, q.name, q.coordinator, q.steps, q.after, q.direct]), [
    ['s1', 'The house', 'house', ['1', '2'], [], false], ['s2', 'Trust', 'trust', ['3', '4'], ['s1'], false]]);
  assert.deepEqual(p.quests[1].cases, ['a', 'b: with a colon']);
});

test('plan: what is wrong with it is said in words', () => {
  const problems = (steps, section, extra) => read(planText(steps, section), extra).problems.join('\n');
  assert.match(problems(STEPS, sideText([{ ...TWO[0], steps: '1, 2, 3, 4' }])), /2 to 5/);
  const six = [1, 2, 3, 4, 5, 6].map((id) => ({ id }));
  assert.match(problems(six, sideText(six.map(({ id }) => ({ name: `Q${id}`, coordinator: `c${id}`, steps: `${id}` })))), /2 to 5/);
  assert.match(problems(STEPS, sideText(TWO, { kind: 'many things' })), /kind/);
  assert.match(problems(STEPS, sideText(TWO, { journey: '' })), /- journey:/);
  assert.match(problems(STEPS, `${sideText(TWO)}\n  - Smaller one\n    - steps: 4`), /never gets side quests of its own/);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], steps: '3' }])), /step 4.*no side quest/i);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], steps: '2, 3, 4' }])), /step 2.*two side quests/i);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], steps: '3, 4, 9' }])), /step 9/i);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], coordinator: '' }])), /Trust.*coordinator/);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], coordinator: 'house' }])), /@house/);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], coordinator: 'dev-3' }])), /@dev-3/);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], cases: [] }])), /Trust.*case/);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], after: 'Nobody' }])), /"Nobody"/);
  assert.match(problems(STEPS, sideText([TWO[0], { ...TWO[1], name: 'the HOUSE' }])), /twice/);
  assert.match(problems(STEPS, sideText([{ ...TWO[0], after: 'Trust' }, { ...TWO[1], after: 'The house' }])), /wait for each other/);
});

test('plan: a final proof step may stay with the orchestrator, a building step may not', () => {
  const p = read(planText(STEPS, sideText([TWO[0], { ...TWO[1], steps: '3' }])), { building: ['1', '2', '3'] });
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.main, ['4']);
});

test('plan: side quests that change the same files need an order, also through another repo', () => {
  const clash = (a, b, quests = TWO) => read(planText([{ id: 1, owns: a }, { id: 2 }, { id: 3, owns: b }, { id: 4 }], sideText(quests))).problems.join('\n');
  assert.match(clash('src/core/', 'src/core/deep/file.js'), /The house.*Trust.*after/s);
  assert.match(clash('../api/src/', `${API}/src/x.js`), /both change/);
  assert.match(clash('SRC/Core/', 'src/core/'), /both change/, 'macOS paths compare without case');
  assert.equal(clash('src/core/', `${API}/src/core/`), '', 'the same path in another repo is another file');
  assert.equal(clash(`${API}/`, 'src/x/'), '', 'a whole repo is only that repo');
  assert.match(clash(`${API}/`, `${API}/src/x/`), /both change/);
  assert.equal(clash('src/core/', 'src/core2/'), '');
  assert.equal(clash('src/core/', 'src/core/', [TWO[0], { ...TWO[1], after: 'The house' }]), '');
});

test('plan: an order between steps of two side quests is an order between the side quests', () => {
  const p = read(planText([{ id: 1 }, { id: 2 }, { id: 3, after: 'Step 2' }, { id: 4 }], sideText(TWO)));
  assert.deepEqual(p.quests[1].after, ['s1']);
  const both = read(planText([{ id: 1, after: 'Step 4' }, { id: 2 }, { id: 3, after: 'Step 2' }, { id: 4 }], sideText(TWO)));
  assert.match(both.problems.join('\n'), /wait for each other/);
});

test('plan: a separate task of one step gets no house and no coordinator', () => {
  const list = [{ name: 'Fix the date', steps: '1' }, { name: 'Dark mode', coordinator: 'dark', steps: '2, 3' }, { name: 'Typo', steps: '4' }];
  const p = read(planText(STEPS, sideText(list, { kind: 'separate tasks', journey: '' })));
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.quests.map((q) => q.direct), [true, false, true]);
  const named = read(planText(STEPS, sideText([{ ...list[0], coordinator: 'x' }, list[1], list[2]], { kind: 'separate tasks' })));
  assert.match(named.problems.join('\n'), /Fix the date.*no coordinator/);
});

test('plan: side quests are suggested above 5 building steps or when it is too much to read, never pushed', () => {
  assert.equal(sq.suggestSideQuests({ building: 5 }), null);
  assert.match(sq.suggestSideQuests({ building: 6 }), /6 building steps.*2 to 5 side quests/);
  assert.match(sq.suggestSideQuests({ building: 2, tooMuchToRead: true }), /too much for one agent to read/);
  assert.equal(sq.suggestSideQuests({ building: 9, tooMuchToRead: true, answered: true }), null);
});

test('plan: the examples in the skill page are read as they stand, and pass the plan check', () => {
  const page = fs.readFileSync(new URL('../skill/quest/side-quests.md', import.meta.url), 'utf8');
  const [sides, quota] = [...page.matchAll(/```md\n([\s\S]*?)```/g)].map((m) => m[1]);
  const steps = [1, 2, 3, 4, 5].map((id) => ({ id }));
  assert.deepEqual(checkPlanFile(planText(steps, sides), { cwd: REPO, ...WHERE }).failures, []);
  const plan = read(planText(steps, sides));
  assert.deepEqual([plan.problems, plan.quests.map((q) => [q.name, q.steps.length, q.after])], [[], [['The daily check-in', 3, []], ['The streak', 2, ['s1']]]]);
  assert.deepEqual(sq.readQuotaLimit(quota), { leave: 30, runs: 40, problems: [] });
});

// ---- Lanes ----

test('lanes: four for Standard and Strict, builder and checker for Quick, and an unreadable level gets all four', () => {
  assert.deepEqual(sq.lanesFor('Quick'), ['builder', 'checker']);
  for (const level of ['Standard', 'Strict', 'Formal', 'odd', null]) assert.deepEqual(sq.lanesFor(level), LANES);
  assert.deepEqual(sq.lanesFor('Standard', { direct: true }), ['builder', 'checker']);
  assert.deepEqual(sq.lanesFor('Strict', { direct: true }), LANES);
});

test('lanes: they run in order, each by its own agent', () => {
  let s = begin(undefined, undefined, { level: 'Standard' });
  assert.throws(() => sq.claim(s, { task: '1', lane: 'builder', agent: 'a', at: 1 }), /researcher comes first/);
  s = end(go(s, '1', 'researcher', 'a'), '1', 'researcher', 'a');
  assert.throws(() => sq.claim(s, { task: '1', lane: 'builder', agent: 'a', at: 1 }), /@a .*researcher.*own agent/);
  s = go(s, '1', 'builder', 'b');
  assert.throws(() => sq.claim(s, { task: '3', lane: 'researcher', agent: 'b', at: 1 }), /@b is still at work on step 1/);
  assert.throws(() => sq.claim(s, { task: '1', lane: 'builder', agent: 'c', at: 1 }), /@b/);
});

test('lanes: a higher level adds the missing ones and asks for a new check; a lower one changes nothing', () => {
  let s = finishStep(begin(), '1');
  assert.deepEqual(startsOf(s), ['2:builder', '3:builder', '4:builder']);
  s = sq.raiseLevel(s, { task: '1', level: 'Strict' });
  assert.deepEqual(startsOf(s)[0], '1:researcher');
  s = end(go(s, '1', 'researcher', 'r'), '1', 'researcher', 'r');
  assert.equal(startsOf(s)[0], '1:checker', 'the builder is not asked again');
  s = end(go(s, '1', 'checker', 'k1'), '1', 'checker', 'k1');
  assert.equal(startsOf(s)[0], '1:prover');
  assert.deepEqual(sq.raiseLevel(s, { task: '1', level: 'Quick' }), s);
  assert.throws(() => sq.raiseLevel(s, { task: '1', level: 'odd' }), /odd/);
});

test('lanes: raising the level of a finished side quest opens it again', () => {
  const s = sq.raiseLevel(finishQuest(begin(), 's1'), { task: '2', level: 'Standard' });
  assert.equal(s.quests[0].locked, null);
  assert.match(sq.missing(s, 's1').join('\n'), /step 2/);
});

test('lanes: after two fix rounds the side quest stops with the reason', () => {
  let s = end(go(begin(), '1', 'builder', 'b'), '1', 'builder', 'b');
  for (let round = 1; round <= 3; round++) {
    s = go(s, '1', 'checker', 'k');
    s = sq.endLane(s, { task: '1', lane: 'checker', agent: 'k', result: 'fail', why: 'the date is wrong' });
    if (round <= 2) s = end(go(s, '1', 'builder', 'b'), '1', 'builder', 'b');
  }
  assert.match(s.quests[0].stopped.why, /step 1.*2 fix rounds.*the date is wrong/);
  assert.match(whyOf(s, '1'), /stopped/);
  assert.deepEqual(startsOf(s), ['3:builder', '4:builder'], 'the other side quest goes on');
});

// ---- The two lists ----

test('lists: nothing finishes with a file or a case missing', () => {
  let s = begin();
  assert.throws(() => sq.lock(s, { quest: 's1', commit: 'c' }), /step 1/);
  s = finishStep(finishStep(s, '1'), '2');
  assert.throws(() => sq.lock(s, { quest: 's1', commit: 'c' }), /case "it works" has not been tested/);
  const id = s.cases.find((c) => c.quest === 's1').id;
  s = sq.recordCase(s, { id, result: 'fail', commit: 'c', by: 'tester', behind: [] });
  assert.throws(() => sq.lock(s, { quest: 's1', commit: 'c' }), /"it works" failed/);
  s = sq.recordCase(s, { id, result: 'pass', commit: 'c', by: 'tester', behind: [] });
  const more = sq.recordChange(s, { task: '2', by: 'b2', commit: 'late', repo: REPO, files: ['src/p2/new.js'] });
  assert.throws(() => sq.lock(more, { quest: 's1', commit: 'c' }), /src\/p2\/new\.js has not been checked/);
  assert.throws(() => sq.lock(more, { quest: 's1', commit: 'c' }), /"it works" was tested on older code/);
  assert.equal(sq.lock(s, { quest: 's1', commit: 'c' }).quests[0].locked.commit, 'c');
});

test('lists: a check is by somebody else and for the code as it is now', () => {
  const s = sq.recordChange(begin(), { task: '1', by: 'b1', commit: 'c2', repo: REPO, files: ['src/p1/a.js'] });
  const check = (more) => () => sq.recordCheck(s, { by: 'k1', commit: 'c2', repo: REPO, files: ['src/p1/a.js'], behind: [], ...more });
  assert.throws(check({ by: 'b1' }), /@b1 changed src\/p1\/a\.js/);
  assert.throws(check({ commit: 'c1', behind: ['src/p1/a.js'] }), /older code/);
  assert.throws(check({ commit: 'c1', behind: null }), /git cannot compare/);
  assert.throws(check({ commit: '' }), /commit/);
  assert.throws(check({ files: ['src/p1/other.js'] }), /src\/p1\/other\.js is not on the list/);
  assert.deepEqual(check({ commit: 'c1', behind: ['src/p3/x.js'] })().files[0].check, { by: 'k1', commit: 'c1' });
  assert.throws(() => sq.recordCase(s, { id: s.cases[0].id, result: 'pass', commit: 'c1', by: 'k', behind: ['src/p1/a.js'] }), /older code/);
  assert.throws(() => sq.recordCase(s, { id: s.cases[0].id, result: 'pass', commit: 'c2', by: 'b1', behind: [] }), /@b1/);
});

test('lists: the same change told twice, or an old one again, undoes no check', () => {
  const change = (s, commit) => sq.recordChange(s, { task: '1', by: 'b1', commit, repo: REPO, files: ['src/p1/a.js'] });
  let s = change(change(begin(), 'c1'), 'c2');
  s = sq.recordCheck(s, { by: 'k1', commit: 'c2', repo: REPO, files: ['src/p1/a.js'], behind: [] });
  assert.deepEqual(change(change(s, 'c2'), 'c1'), s);
  assert.equal(change(s, 'c3').files[0].check, null);
});

test('lists: a later change to a file opens the finished side quest it belongs to, and only that one', () => {
  let s = finishQuest(finishQuest(begin(), 's1'), 's2');
  s = sq.recordChange(s, { task: '3', by: 'b3', commit: 'later', repo: REPO, files: ['src/p1/a.js', 'src/p1/b.js'] });
  assert.equal(s.quests[0].locked, null);
  assert.match(s.quests[0].reopened.why, /src\/p1\/a\.js changed/);
  assert.deepEqual(startsOf(s), ['1:checker'], 'somebody checks it again');
  assert.match(sq.missing(s, 's1').join('\n'), /a\.js.*\n.*b\.js/);
  // Step 3 changed them too, so they are on both lists; its own side quest opens as well.
  assert.equal(s.quests[1].locked, null);
  const outside = sq.recordChange(finishQuest(finishQuest(begin(), 's1'), 's2'), { by: 'merger', commit: 'm', repo: REPO, files: ['src/p1/a.js'] });
  assert.deepEqual(outside.quests.map((q) => Boolean(q.locked)), [false, true]);
});

test('lists: the quest ends only when the real change is on the list and checked', () => {
  let s = finishQuest(finishQuest(begin(), 's1'), 's2');
  const changed = [{ repo: REPO, files: ['src/p1/a.js', 'src/p2/a.js', 'src/p3/a.js', 'src/p4/a.js'] }];
  assert.match(sq.mayFinish(s, { changed }).missing.join('\n'), /journey/);
  s = sq.recordCase(s, { id: 'journey', result: 'pass', commit: 'z', by: 'tester', behind: [] });
  assert.deepEqual(sq.mayFinish(s, { changed }), { ok: true, missing: [], stopped: [] });
  assert.match(sq.mayFinish(s, { changed: null }).missing.join('\n'), /changed files/);
  assert.match(sq.mayFinish(s, { changed: [{ repo: REPO, files: ['README.md'] }] }).missing.join('\n'), /README\.md.*no side quest/);
  assert.match(sq.mayFinish(s, { changed: [{ repo: API, files: ['src/p1/a.js'] }] }).missing.join('\n'), /src\/p1\/a\.js/, 'the same name in another repo is another file');
  const orphan = sq.recordChange(s, { by: 'merger', commit: 'm', repo: REPO, files: ['README.md'] });
  assert.match(sq.mayFinish(orphan, { changed }).missing.join('\n'), /README\.md/);
});

test('lists: every finished side quest asks for the journey again', () => {
  let s = finishQuest(begin(), 's1');
  assert.equal(sq.nextStep(s, { who: null }).do, 'journey');
  s = sq.recordCase(s, { id: 'journey', result: 'pass', commit: 'c', by: 'tester', behind: [] });
  assert.notEqual(sq.nextStep(s, { who: null }).do, 'journey');
  assert.equal(sq.nextStep(finishQuest(s, 's2'), { who: null }).do, 'journey');
});

test('lists: a case found on the way joins the list, also in a finished side quest', () => {
  const s = sq.addCase(finishQuest(begin(), 's1'), { quest: 's1', text: 'midnight in another time zone' });
  assert.equal(s.quests[0].locked, null);
  assert.match(sq.missing(s, 's1').join('\n'), /midnight/);
});

// ---- Who may start ----

test('lists: work that a stopped side quest left in the result still has to be checked', () => {
  let s = sq.recordChange(go(begin(), '1', 'builder', 'b1'), { task: '1', by: 'b1', commit: 'c', repo: REPO, files: ['src/p1/a.js'] });
  s = sq.stopSideQuest(end(s, '1', 'builder', 'b1'), { quest: 's1', why: 'x' });
  assert.match(sq.mayFinish(s, { changed: [{ repo: REPO, files: ['src/p1/a.js'] }] }).missing.join('\n'), /src\/p1\/a\.js has not been checked/);
  assert.doesNotMatch(sq.mayFinish(s, { changed: [] }).missing.join('\n'), /a\.js/, 'work that was not merged is not in the result');
});

test('lists: finishing a side quest makes the journey old, also when it was tested just before', () => {
  let s = finishStep(finishStep(finishQuest(begin(), 's1'), '3'), '4');
  for (const id of ['s2.1', 'journey']) s = sq.recordCase(s, { id, result: 'pass', commit: 'c4', by: 'tester', behind: [] });
  assert.match(sq.nextStep(sq.lock(s, { quest: 's2', commit: 'c4' }), { who: null }).text, /older code/);
});

test('lists: on macOS another spelling of a path is the same file', () => {
  let s = sq.recordChange(begin(), { task: '3', by: 'b', commit: 'c1', repo: `${REPO}/`, files: ['SRC/P1/A.js'] });
  s = sq.recordChange(s, { task: '3', by: 'b', commit: 'c2', repo: '/W/App', files: ['src/p1/a.js'] });
  assert.deepEqual(s.files.map((f) => [f.path, f.quests, f.commits]), [['SRC/P1/A.js', ['s1', 's2'], ['c1', 'c2']]]);
});

test('lanes: a check that was running when the level went up does not count for the new level', () => {
  let s = go(end(go(begin(), '1', 'builder', 'b'), '1', 'builder', 'b'), '1', 'checker', 'k');
  s = end(sq.raiseLevel(s, { task: '1', level: 'Strict' }), '1', 'checker', 'k');
  s = end(go(s, '1', 'researcher', 'r'), '1', 'researcher', 'r');
  assert.equal(startsOf(s)[0], '1:checker');
});

test('schedule: everything that is ready starts, and each waiting task says why in one sentence', () => {
  const steps = [{ id: 1 }, { id: 2, after: 'Step 1' }, { id: 3 }, { id: 4 }];
  const s = begin(steps, [TWO[0], { ...TWO[1], after: 'The house' }]);
  assert.deepEqual(startsOf(s), ['1:builder']);
  assert.equal(whyOf(s, '2'), 'It waits for step 1 (part 1).');
  assert.equal(whyOf(s, '3'), 'It waits for the side quest "The house".');
  assert.equal(sq.newSideQuests(read(planText(STEPS, sideText(TWO))), { level: 'Quick' }).quests[0].delivered, null);
  assert.equal(whyOf(s, '1', { approved: false }), 'It waits for you to approve the plan.');
});

test('schedule: tasks that share files take turns, and an older one that waits is not passed', () => {
  const steps = [{ id: 1, owns: 'src/a/' }, { id: 2, owns: 'src/a/x.js, src/b/', after: 'Step 1' }, { id: 3 }, { id: 4 }];
  let s = begin(steps, TWO);
  // A builder that also changed a file outside its own paths holds that one too.
  s = sq.recordChange(go(s, '3', 'builder', 'b3'), { task: '3', by: 'b3', commit: 'c', repo: REPO, files: ['src/a/x.js'] });
  assert.match(whyOf(s, '1'), /same files as step 3 \(part 3\)/);
  assert.throws(() => sq.claim(s, { task: '1', lane: 'builder', agent: 'b1', at: 1 }), /same files/);
});

test('schedule: within a side quest a file outside the plan makes two started steps take turns', () => {
  let s = go(go(begin(), '1', 'builder', 'b1'), '2', 'builder', 'b2');
  s = sq.recordChange(s, { task: '1', by: 'b1', commit: 'c', repo: REPO, files: ['src/p2/x.js'] });
  s = end(end(s, '1', 'builder', 'b1'), '2', 'builder', 'b2');
  assert.ok(startsOf(s).includes('1:checker'), 'the one that started first goes on');
  assert.match(whyOf(s, '2'), /same files as step 1/);
});

/** A saved quest from a plan the gate would still question: steps that share files without an order between them. */
const beginLoose = (steps, quests = TWO) => {
  const plan = read(planText(steps, sideText(quests)));
  assert.deepEqual(plan.problems, []);
  return sq.newSideQuests(plan, { level: 'Quick' });
};
const SHARED = [{ id: 1, owns: 'src/a/' }, { id: 2, owns: 'src/a/, src/b/' }, { id: 3, owns: 'src/b/' }, { id: 4 }];
const THREE = [{ ...TWO[0], steps: '1, 2, 3' }, { ...TWO[1], steps: '4' }];

test('schedule: a step between two agents still holds its files, also when its next agent cannot start', () => {
  const s = end(go(beginLoose(SHARED, THREE), '1', 'builder', 'b1'), '1', 'builder', 'b1');
  const now = { noQuota: (task) => (task === '1' ? 'the quota of codex is used up' : null) };
  assert.match(whyOf(s, '1', now), /codex/);
  assert.match(whyOf(s, '2', now), /same files as step 1/);
});

test('schedule: a younger step does not pass an older one that waits for files, but does pass one without quota', () => {
  const s = go(beginLoose(SHARED, THREE), '1', 'builder', 'b1');
  assert.match(whyOf(s, '2'), /same files as step 1/);
  assert.match(whyOf(s, '3'), /same files as step 2/);
  const now = { noQuota: (task) => (task === '2' ? 'the quota of codex is used up' : null) };
  assert.ok(startsOf(s, now).includes('3:builder'), 'nobody is using those files, and the quota may take weeks');
  const passed = go(s, '3', 'builder', 'b3', now);
  assert.match(whyOf(end(passed, '1', 'builder', 'b1'), '2'), /same files as step [13]/);
  const alone = go(beginLoose(SHARED, THREE), '3', 'builder', 'b3', { noQuota: (task) => (task === '3' ? null : 'x') });
  assert.match(whyOf(alone, '2'), /same files as step (1|3)/);
  assert.throws(() => sq.claim(alone, { task: '2', lane: 'builder', agent: 'b2', at: 1 }, { noQuota: (task) => (task === '1' ? 'x' : null) }), /same files as step 3/);
});

test('schedule: a side quest that cannot go on does not hold up one that shares its files', () => {
  const quests = [{ name: 'A', coordinator: 'a', steps: '1' }, { name: 'B', coordinator: 'b', steps: '2, 3', after: 'A' }, { name: 'C', coordinator: 'c', steps: '4' }];
  let s = finishStep(finishQuest(begin(STEPS, quests), 's1'), '2');
  s = sq.recordChange(s, { task: '2', by: 'b2', commit: 'x', repo: REPO, files: ['src/p4/x.js'] });
  assert.match(whyOf(s, '4'), /"B" changes the same files and goes first/);
  s = sq.stopSideQuest(sq.reopen(s, { quest: 's1', why: 'broken' }), { quest: 's1', why: 'no login' });
  assert.match(whyOf(s, '3'), /"A", which stopped/);
  assert.deepEqual(startsOf(s), ['4:builder']);
});

test('schedule: two side quests that share a file never run at once, also when one opens again', () => {
  const steps = [{ id: 1, owns: 'src/s/' }, { id: 2 }, { id: 3, owns: 'src/s/x.js', after: 'Step 1' }, { id: 4 }];
  let s = begin(steps, [TWO[0], { ...TWO[1], after: 'The house' }]);
  s = finishStep(finishStep(s, '1', 'c1', 'src/s/x.js'), '2');
  s = sq.recordCase(s, { id: s.cases[0].id, result: 'pass', commit: 'c', by: 't', behind: [] });
  s = go(sq.lock(s, { quest: 's1', commit: 'c' }), '3', 'builder', 'b3');
  s = sq.recordChange(s, { task: '3', by: 'b3', commit: 'c3', repo: REPO, files: ['src/s/x.js'] });
  assert.equal(s.quests[0].locked, null);
  assert.match(whyOf(s, '1'), /"Trust"|step 3/);
  assert.ok(startsOf(s).includes('4:builder'), 'what builds on it goes on');
  s = end(s, '3', 'builder', 'b3');
  assert.ok(startsOf(s).includes('3:checker') && !startsOf(s).includes('1:checker'));
});

test('schedule: never more than 12 agents, whoever else is at work, and nobody else is counted', () => {
  const steps = Array.from({ length: 15 }, (_, i) => ({ id: i + 1 }));
  const quests = [0, 1, 2].map((q) => ({ name: `Q${q}`, coordinator: `c${q}`, steps: steps.slice(q * 5, q * 5 + 5).map((s) => s.id).join(', ') }));
  const s = begin(steps, quests);
  assert.equal(startsOf(s).length, 12);
  assert.equal(startsOf(s, { others: 3 }).length, 9);
  assert.match(whyOf(s, '15'), /free places go to steps before it/);
  assert.match(whyOf(s, '1', { others: 12 }), /12 agents are at work/);
  assert.equal(startsOf(s, { others: 12 }).length, 0);
});

test('schedule: a free place goes to whoever comes for it, so a coordinator that is silent holds up nobody', () => {
  const steps = Array.from({ length: 14 }, (_, i) => ({ id: i + 1 }));
  const quests = [{ name: 'Silent', coordinator: 'a', steps: steps.slice(0, 13).map((s) => s.id).join(', ') }, { name: 'Awake', coordinator: 'b', steps: '14' }];
  const s = begin(steps, quests);
  assert.equal(whyOf(s, '14'), 'It waits because the free places go to steps before it: 12 agents at once is the most.');
  assert.match(whyOf(s, '3', { quota: { left: 2 } }), /last agent runs .* go to steps before it/);
  assert.equal(sq.claim(s, { task: '14', lane: 'builder', agent: 'b14', at: 1 }).tasks[13].lanes.builder.state, 'starting');
  assert.throws(() => sq.claim(s, { task: '14', lane: 'builder', agent: 'b14', at: 1 }, { others: 12 }), /12 agents are at work/);
});

test('schedule: low memory or quota starts nobody, unknown memory does not block', () => {
  const s = begin();
  assert.equal(startsOf(s, { memory: { free: 24 } }).length, 0);
  assert.match(whyOf(s, '1', { memory: { free: 24 } }), /24% of the memory is free/);
  assert.equal(startsOf(s, { memory: { free: 25 } }).length, 4);
  assert.equal(startsOf(s, { memory: { free: null } }).length, 4);
  assert.equal(startsOf(s, { quota: { left: 2 } }).length, 2);
  assert.match(whyOf(s, '3', { quota: { left: 2 } }), /agent runs/);
  assert.match(whyOf(s, '1', { quota: { wait: 'the quota of claude is not shown' } }), /not shown/);
  const now = { noQuota: (task) => (task === '1' ? 'the quota of codex is used up' : null) };
  assert.deepEqual(startsOf(s, now), ['2:builder', '3:builder', '4:builder']);
  assert.match(whyOf(s, '1', now), /codex is used up/);
});

test('schedule: when a side quest stops, those that build on it wait and the others go on', () => {
  const quests = [{ name: 'A', coordinator: 'a', steps: '1' }, { name: 'B', coordinator: 'b', steps: '2', after: 'A' }, { name: 'C', coordinator: 'c', steps: '3, 4' }];
  const s = sq.stopSideQuest(begin(STEPS, quests), { quest: 's1', why: 'no login' });
  assert.deepEqual(startsOf(s), ['3:builder', '4:builder']);
  assert.equal(whyOf(s, '2'), 'It waits for the side quest "A", which stopped: no login.');
  const done = sq.recordCase(finishQuest(s, 's3'), { id: 'journey', result: 'pass', commit: 'z', by: 't', behind: [] });
  const r = sq.mayFinish(done, { changed: [{ repo: REPO, files: ['src/p3/a.js', 'src/p4/a.js'] }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.stopped.map((x) => x.name), ['A', 'B']);
  assert.match(sq.mayFinish(done, { changed: [{ repo: REPO, files: ['src/p1/half.js'] }] }).missing.join(), /half\.js/, 'unchecked work of a stopped one is not let in');
});

// ---- Pause ----

const YOU = { by: 'you', at: 5 };
test('pause: only the person pauses and resumes, and pressing twice changes nothing', () => {
  const p = sq.pause(null, YOU);
  assert.deepEqual(sq.pause(p, { ...YOU, at: 9 }), p);
  assert.throws(() => sq.resume(p, { by: 'coordinator' }), /Only the person/);
  assert.throws(() => sq.pause(null, { by: 'trust', at: 1 }), /Only the person/);
  const r = sq.resume(p, YOU);
  assert.equal(sq.pausedBy(r, 's1'), null);
  assert.deepEqual(sq.resume(r, YOU), r);
});

test('pause: a side quest paused inside a paused quest stays paused when the quest goes on', () => {
  let p = sq.pause(sq.pause(null, { ...YOU, sideQuest: 's1' }), YOU);
  p = sq.resume(p, YOU);
  assert.equal(sq.pausedBy(p, 's1'), 'you');
  assert.equal(sq.pausedBy(p, 's2'), null);
  p = sq.resume(sq.pause(p, YOU), { ...YOU, sideQuest: 's1' });
  assert.equal(sq.pausedBy(p, 's1'), 'you', 'the whole quest is still paused');
  assert.equal(sq.pausedBy(sq.resume(p, YOU), 's1'), null);
});

test('pause: agents finish their step, their result is kept, and nobody new starts until Resume', () => {
  let s = go(begin(), '1', 'builder', 'b1');
  const pause = sq.pause(null, YOU);
  assert.deepEqual(sq.schedule(s, { pause }).start, []);
  assert.match(whyOf(s, '2', { pause }), /paused/);
  assert.throws(() => sq.claim(s, { task: '2', lane: 'builder', agent: 'b2', at: 1 }, { pause }), /paused/);
  assert.deepEqual(sq.finishing(sq.agentsOf(s), pause), ['b1']);
  s = sq.recordChange(s, { task: '1', by: 'b1', commit: 'c1', repo: REPO, files: ['src/p1/a.js'] });
  s = end(s, '1', 'builder', 'b1');
  assert.deepEqual(sq.finishing(sq.agentsOf(s), pause), []);
  assert.deepEqual(startsOf(s, { pause }), []);
  assert.equal(startsOf(s, { pause: sq.resume(pause, YOU) })[0], '1:checker', 'it goes on from the same place');
});

test('pause: one side quest rests while the other works', () => {
  const pause = sq.pause(null, { ...YOU, sideQuest: 's1' });
  assert.deepEqual(startsOf(begin(), { pause }), ['3:builder', '4:builder']);
});

test('pause: an agent that was being started when Pause came is not woken, and its place is free again', () => {
  const before = begin();
  const claimed = sq.claim(before, { task: '1', lane: 'builder', agent: 'b1', at: 1 });
  const r = sq.confirm(claimed, { task: '1', lane: 'builder', agent: 'b1' }, { pause: sq.pause(null, YOU) });
  assert.equal(r.go, false);
  assert.match(r.why, /paused/);
  assert.deepEqual(r.state.tasks, before.tasks);
});

test('pause: an approval at the same moment is kept and still starts nobody', () => {
  const s = begin();
  const pause = sq.pause(null, YOU);
  assert.equal(startsOf(s, { approved: true, pause }).length, 0);
  assert.equal(startsOf(s, { approved: true, pause: sq.resume(pause, YOU) }).length, 4);
});

test('pause: a post wakes only those who may still work; the person always gets through', () => {
  const agents = [{ name: 'b1', quest: 's1', busy: true }, { name: 'k1', quest: 's1', busy: false }, { name: 'house', quest: 's1', coordinator: true }, { name: 'trust', quest: 's2', coordinator: true }, { name: 'b3', quest: 's2', busy: false }];
  const pause = sq.pause(null, { ...YOU, sideQuest: 's1' });
  const holds = (to, extra = {}) => sq.holdsWake(pause, extra.agents ?? agents, { to, ...extra });
  assert.deepEqual(['b1', 'k1', 'house', 'trust', 'b3'].map((n) => holds(n)), [false, true, false, false, false]);
  assert.equal(holds('k1', { fromPerson: true }), false);
  assert.equal(holds('house', { agents: agents.map((a) => ({ ...a, busy: false })) }), true, 'nobody is finishing any more');
  assert.equal(sq.holdsWake(null, agents, { to: 'k1' }), false);
});

test('restart: an agent that is gone gives its step back with what was done, one being started gets time', () => {
  let s = go(finishStep(begin(), '1'), '2', 'builder', 'b2');
  s = sq.claim(s, { task: '3', lane: 'builder', agent: 'b3', at: 1000 });
  const same = sq.recover(s, { live: ['b2'], at: 1500, startMs: 1000 });
  assert.deepEqual(same, s);
  const r = sq.recover(s, { live: [], at: 2001, startMs: 1000 });
  assert.deepEqual(startsOf(r), ['2:builder', '3:builder', '4:builder']);
  assert.match(sq.nextStep(r, { who: 's1' }).text, /step 2.*@b2/s);
  assert.equal(r.files.length, 1);
  assert.deepEqual(startsOf(r, { pause: sq.pause(null, YOU) }), []);
});

// ---- The quota limit ----

const shown = (usedPercent, resetsAt = 9000) => ({ shown: true, windows: [{ id: '5h', name: '5 hours', usedPercent, resetsAt }] });
test('quota: the limit in the plan is a share to leave, a number of agent runs, or both', () => {
  const readLimit = (body) => sq.readQuotaLimit(`# P\n\n## Quota limit\n${body}\n\n## Risks\n`);
  assert.equal(sq.readQuotaLimit('# P'), null);
  assert.deepEqual(readLimit('- leave: 30%\n- agent runs: 40'), { leave: 30, runs: 40, problems: [] });
  assert.deepEqual(readLimit('- leave: 30%').runs, null);
  for (const odd of ['- leave: 0%', '- leave: 100%', '- leave: lots', '- agent runs: 0', 'soon']) assert.equal(readLimit(odd).problems.length, 1, odd);
  assert.match(sq.limitProblems({ leave: 30, runs: null }, { codex: { shown: false } }).join(), /codex does not show.*agent runs/);
  assert.deepEqual(sq.limitProblems({ leave: 30, runs: 40 }, { codex: { shown: false } }), []);
});

test('quota: at the limit the quest pauses itself, says why and when it comes back', () => {
  const limit = { leave: 30, runs: null };
  assert.deepEqual(sq.checkQuota(null, { providers: { claude: shown(99) }, runs: 9, at: 1 }), { over: [], left: null, wait: null });
  assert.deepEqual(sq.checkQuota(limit, { providers: { claude: shown(69) }, runs: 9, at: 1 }).over, []);
  const hit = sq.checkQuota(limit, { providers: { claude: shown(70), codex: shown(10) }, runs: 9, at: 1 });
  assert.match(hit.over[0].why, /claude has 30% left.*the plan leaves 30%/);
  const p = sq.quotaPause(null, { over: hit.over, runs: 9, at: 1 });
  assert.equal(sq.pausedBy(p, 's1'), 'quota');
  assert.equal(p.quota.until, 9000);
  assert.deepEqual(sq.checkQuota(limit, { providers: { claude: shown(99, 1000) }, runs: 9, at: 1001 }).over, [], 'that window is over');
});

test('quota: agent runs count where the provider shows nothing', () => {
  const both = { leave: 30, runs: 10 };
  const none = { claude: { shown: false } };
  assert.equal(sq.checkQuota(both, { providers: none, runs: 7, at: 1 }).left, 3);
  assert.match(sq.checkQuota(both, { providers: none, runs: 10, at: 1 }).over[0].why, /10 agent runs/);
  assert.equal(sq.checkQuota(both, { providers: { claude: shown(5) }, runs: 50, at: 1 }).left, null, 'the share counts while it is shown');
  assert.match(sq.checkQuota({ leave: 30, runs: null }, { providers: none, runs: 1, at: 1 }).wait, /claude does not show/);
  assert.equal(sq.checkQuota({ leave: null, runs: 10 }, { providers: { claude: shown(99) }, runs: 2, at: 1 }).left, 8);
});

test('quota: only the person resumes, that window is then theirs to spend, and the next one is guarded again', () => {
  const limit = { leave: 30, runs: null };
  const check = (p, used, at, resetsAt) => sq.checkQuota(limit, { providers: { claude: shown(used, resetsAt) }, runs: 1, at, pause: p }).over.length;
  const paused = sq.quotaPause(null, { over: sq.checkQuota(limit, { providers: { claude: shown(75) }, runs: 1, at: 1 }).over, runs: 1, at: 1 });
  const seenYou = sq.resume(sq.pause(paused, YOU), { ...YOU, seen: 'you' });
  assert.equal(sq.pausedBy(seenYou), 'quota', 'they pressed Resume before the quota pause was on their screen');
  const p = sq.resume(paused, { ...YOU, seen: 'quota' });
  assert.equal(sq.pausedBy(p), null);
  assert.equal(check(p, 80, 2), 0);
  assert.equal(check(p, 80, 9001, 20000), 1);
  const runs = { leave: null, runs: 10 };
  const again = sq.resume(sq.quotaPause(null, { over: sq.checkQuota(runs, { runs: 10, at: 1 }).over, runs: 12, at: 1 }), { ...YOU, seen: 'quota' });
  assert.equal(sq.checkQuota(runs, { runs: 12, at: 2, pause: again }).left, 10);
});

// ---- A fresh coordinator, and the Hall ----

test('next step: a fresh coordinator gets it from the saved lists alone', () => {
  const next = (s, opts = {}) => sq.nextStep(json(s), { who: 's1', ...opts });
  let s = begin();
  assert.deepEqual([next(s).do, next(s).task, next(s).lane], ['start', '1', 'builder']);
  s = go(go(s, '1', 'builder', 'b1'), '2', 'builder', 'b2');
  assert.equal(next(s).do, 'wait');
  assert.match(next(s).text, /@b1.*step 1/);
  assert.equal(next(s, { pause: sq.pause(null, YOU) }).do, 'rest');
  s = end(end(s, '1', 'builder', 'b1'), '2', 'builder', 'b2');
  for (const t of ['1', '2']) s = end(go(s, t, 'checker', `k${t}`), t, 'checker', `k${t}`);
  s = sq.recordChange(s, { task: '1', by: 'b1', commit: 'x', repo: REPO, files: ['src/p1/a.js'] });
  assert.equal(next(s).do, 'recheck');
  assert.match(next(s).text, /src\/p1\/a\.js/);
  s = sq.reopen(s, { quest: 's1', why: 'a file was not checked' });
  assert.deepEqual([next(s).do, next(s).lane], ['start', 'checker']);
  assert.equal(next(finishQuest(begin(), 's1')).do, 'nothing');
  assert.equal(next(sq.stopSideQuest(begin(), { quest: 's1', why: 'x' })).do, 'stopped');
  let ready = finishStep(finishStep(begin(), '1'), '2');
  ready = sq.recordCase(ready, { id: ready.cases[0].id, result: 'pass', commit: 'c', by: 't', behind: [] });
  assert.equal(next(ready).do, 'lock');
});

test('next step: the orchestrator orders, replaces a lost coordinator and ends with one final test', () => {
  const next = (s, opts = {}) => sq.nextStep(json(s), { who: null, ...opts });
  const s = begin();
  assert.equal(next(s, { live: ['trust'] }).do, 'coordinator');
  assert.equal(next(s, { live: ['trust'] }).quest, 's1');
  assert.equal(next(s, { live: ['trust', 'house'] }).do, 'wait');
  assert.equal(next(s, { approved: false }).do, 'wait');
  const done = sq.recordCase(finishQuest(finishQuest(s, 's1'), 's2'), { id: 'journey', result: 'pass', commit: 'z', by: 't', behind: [] });
  assert.equal(next(done).do, 'final');
  const list = begin(STEPS, [{ name: 'A', steps: '1' }, { name: 'B', coordinator: 'b', steps: '2, 3' }, { name: 'C', steps: '4' }], { kind: 'separate tasks', journey: '' });
  assert.deepEqual([next(list, { live: ['b'] }).do, next(list, { live: ['b'] }).task], ['start', '1'], 'a task without a coordinator is started from the main hall');
});

test('orchestrator gone: whoever has finished starts what became ready, and every side quest still ends', () => {
  const quests = [{ name: 'A', coordinator: 'a', steps: '1, 2' }, { name: 'B', coordinator: 'b', steps: '3, 6', after: 'A' }, { name: 'C', coordinator: 'c', steps: '4, 7', after: 'B' }, { name: 'Typo', steps: '5', after: 'A' }];
  let s = begin([1, 2, 3, 4, 5, 6, 7].map((id) => ({ id })), quests, { kind: 'separate tasks', journey: '' });
  // It started one coordinator and stopped. From here only coordinators ask for the next step.
  const live = ['a'];
  let agents = 0;
  for (let n = 0; n < 300 && s.quests.some((q) => !q.locked); n++) {
    s = json(s);
    const awake = s.quests.filter((q) => live.includes(q.coordinator)).map((q) => sq.nextStep(s, { who: q.id, live }));
    const step = awake.find((x) => !['wait', 'nothing'].includes(x.do));
    if (step?.do === 'coordinator') { live.push(s.quests.find((q) => q.id === step.quest).coordinator); continue; }
    if (step?.do === 'start') { s = go(s, step.task, step.lane, `w${++agents}`); continue; }
    if (step?.do === 'lock') { s = sq.lock(s, { quest: step.quest, commit: 'c' }); continue; }
    const t = s.tasks.find((x) => LANES.some((l) => x.lanes[l]?.state === 'running'));
    assert.ok(t, `nobody goes on: ${JSON.stringify(awake)}`);
    const lane = LANES.find((l) => t.lanes[l]?.state === 'running');
    if (lane === 'checker') for (const c of s.cases.filter((x) => x.quest === t.quest)) s = sq.recordCase(s, { id: c.id, result: 'pass', commit: 'c', by: t.lanes[lane].agent, behind: [] });
    s = end(s, t.id, lane, t.lanes[lane].agent);
  }
  assert.deepEqual(s.quests.map((q) => Boolean(q.locked)), [true, true, true, true]);
  assert.deepEqual(live, ['a', 'b', 'c']);
});

test('orchestrator gone: a coordinator only takes over when it has nothing to do itself', () => {
  const next = (s, opts = {}) => sq.nextStep(json(s), { who: 's1', live: ['house'], ...opts });
  assert.equal(next(begin()).do, 'start', 'its own work comes first');
  const done = finishQuest(begin(), 's1');
  assert.deepEqual([next(done).do, next(done).quest], ['coordinator', 's2']);
  assert.match(next(done).text, /start @trust/);
  assert.equal(next(done, { live: ['house', 'trust'] }).do, 'nothing');
  assert.equal(next(done, { live: undefined }).do, 'nothing', 'who is awake is not known, so nobody is started twice');
  assert.equal(next(done, { pause: sq.pause(null, YOU) }).do, 'nothing');
  assert.equal(next(done, { pause: sq.pause(null, { ...YOU, sideQuest: 's2' }) }).do, 'nothing');
  assert.equal(next(sq.stopSideQuest(begin(), { quest: 's1', why: 'x' })).do, 'coordinator', 'also when its own side quest stopped');
  // The house waits for files that Trust holds, and Trust has lost its coordinator.
  let s = sq.recordChange(go(begin(), '3', 'builder', 'b3'), { task: '3', by: 'b3', commit: 'c', repo: REPO, files: ['src/p1/x.js', 'src/p2/x.js'] });
  assert.equal(next(s).do, 'coordinator');
  s = go(go(begin(), '1', 'builder', 'b1'), '2', 'builder', 'b2');
  assert.equal(next(s).do, 'wait', 'somebody works for it, so it stays with its own');
});

test('hall: exactly the fields side-view reads, and what is not known is left out', () => {
  let s = go(begin(), '1', 'builder', 'b1');
  assert.deepEqual(sq.hallView(null, {}), { sideQuests: [] });
  assert.deepEqual(sq.hallView(s, {}), { sideQuests: [
    { id: 's1', name: 'The house', state: 'working', steps: { done: 0, total: 2 } }, { id: 's2', name: 'Trust', state: 'waiting', steps: { done: 0, total: 2 } }] });
  const pause = sq.pause(sq.pause(null, { ...YOU, sideQuest: 's1' }), YOU);
  const v = sq.hallView(s, { live: ['b1'], needs: ['b1', 'trust', 'stranger'], pause });
  assert.deepEqual(v.paused, { by: 'you', finishing: ['b1'] });
  assert.deepEqual(v.sideQuests[0], { id: 's1', name: 'The house', state: 'needs', working: 1, needs: ['b1'], steps: { done: 0, total: 2 }, paused: { by: 'you', finishing: ['b1'] } });
  assert.deepEqual([v.sideQuests[1].state, v.sideQuests[1].working, 'paused' in v.sideQuests[1]], ['needs', 0, false]);
  assert.equal(sq.hallView(s, { live: [] }).sideQuests[0].working, 0, 'a crashed agent is not at work');
  const quota = sq.quotaPause(null, { over: [{ key: 'claude:5h', why: 'w', until: 77 }], runs: 1, at: 1 });
  assert.deepEqual(sq.hallView(s, { pause: quota }).paused, { by: 'quota', until: 77 });
  s = sq.stopSideQuest(finishQuest(begin(STEPS, [TWO[0], { ...TWO[1], after: 'The house' }]), 's1'), { quest: 's2', why: 'no login' });
  assert.deepEqual(sq.hallView(s, {}).sideQuests.map((q) => [q.state, q.reason, q.steps.done]), [['done', undefined, 2], ['stopped', 'no login', 0]]);
  const ordered = sq.hallView(begin(STEPS, [TWO[0], { ...TWO[1], after: 'The house' }]), {});
  assert.equal(ordered.sideQuests[1].waitsFor, 's1');
});

test('hall: a task without a house has no tab, and a list of only such tasks shows none', () => {
  const list = begin(STEPS.slice(0, 3), [1, 2, 3].map((n) => ({ name: `T${n}`, steps: `${n}` })), { kind: 'separate tasks', journey: '' });
  assert.deepEqual(sq.hallView(list, { live: [] }).sideQuests, []);
});

// ---- Whole quests, with stand-in agents ----

/** mulberry32: the same seed gives the same quest. */
function randomFrom(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n) => Math.floor(next() * n), chance: (p) => next() < p, pick: (l) => l[Math.floor(next() * l.length)] };
}
const inside = (a, b) => a.repo === b.repo && (a.path === '' || b.path === '' || a.path === b.path || a.path.startsWith(`${b.path}/`) || b.path.startsWith(`${a.path}/`));
const share = (a, b) => a.owns.some((x) => b.owns.some((y) => inside(x, y)));
const busy = (t) => LANES.filter((l) => ['starting', 'running'].includes(t.lanes[l]?.state));
const isDone = (state, id) => Boolean(state.quests.find((q) => q.id === id).locked);

function randomPlan(r) {
  const places = ['src/a/', 'src/a/deep/', 'src/b/', 'lib/', `${API}/src/`, `${API}/src/x.js`, 'docs/', 'src/a/deep/f.js'];
  const separate = r.chance(0.3);
  const wide = r.chance(0.3); // many steps that can all run at once
  const count = 2 + r.int(4);
  const steps = [];
  const quests = [];
  for (let q = 0; q < count; q++) {
    const mine = [];
    for (let n = 1 + r.int(5) + (wide ? 2 : 0); n > 0; n--) {
      const id = steps.length + 1;
      const owns = r.chance(wide ? 0.1 : 0.3) ? r.pick(places) : `own/p${id}/`;
      const after = mine.length && r.chance(wide ? 0 : 0.4) ? `Step ${r.pick(mine)}` : '';
      steps.push({ id, owns, after });
      mine.push(id);
    }
    const direct = separate && mine.length === 1;
    quests.push({ name: `Quest ${'ABCDE'[q]}`, coordinator: direct ? '' : `coord-${q}`, steps: mine.join(', '), after: q && r.chance(wide ? 0.05 : 0.25) ? `Quest ${'ABCDE'[r.int(q)]}` : '', cases: ['one', 'two'].slice(r.int(2)) });
  }
  return { steps, quests, kind: separate ? 'separate tasks' : 'one goal' };
}

/** Adds the order the check asks for wherever two side quests share files, as a coordinator would. */
function readRandom(r) {
  const { steps, quests, kind } = randomPlan(r);
  for (;;) {
    const plan = read(planText(steps, sideText(quests, { kind })));
    if (!plan.problems.length) return plan;
    const clash = /"(Quest [A-E])" and "(Quest [A-E])" both change/.exec(plan.problems[0]);
    assert.ok(clash, plan.problems.join('\n'));
    const [first, second] = [clash[1], clash[2]].sort();
    const later = quests.find((q) => q.name === second);
    later.after = [later.after, first].filter(Boolean).join(', ');
  }
}

/** Runs one quest with agents that start, work, fail, crash and are paused, and checks the rules after every event. */
function run(seed, seen) {
  const r = randomFrom(seed);
  const plan = readRandom(r);
  let s = sq.newSideQuests(plan, { level: r.pick(['Quick', 'Standard', 'Strict']) });
  let pause = null;
  let commit = 0;
  const stubborn = r.chance(0.3) ? r.pick(s.tasks).id : null; // no fix helps this step
  const forgetful = r.pick([0, 0, 0.5]); // a checker that says "pass" and tested no case
  let calm = false; // the second half: no new trouble, so the quest has to reach its end
  let free = 60;
  const real = new Map(); // what "git" says changed: repo + path -> [repo, path]
  const now = () => ({ pause, memory: { free } });
  const at = (n) => `seed ${seed}, event ${n}`;
  const alive = () => s.tasks.flatMap((t) => busy(t).map((lane) => ({ t, lane, agent: t.lanes[lane].agent })));

  const check = (n, before) => {
    assert.ok(isPlain(s), `${at(n)}: what is saved comes back the same`);
    const working = s.tasks.filter((t) => busy(t).length);
    assert.ok(alive().length <= 12, `${at(n)}: ${alive().length} agents`);
    if (alive().length === 12) seen.full++;
    for (const t of working) assert.equal(busy(t).length, 1, `${at(n)}: one lane at a time in step ${t.id}`);
    for (const [i, a] of working.entries()) {
      for (const b of working.slice(i + 1)) {
        assert.ok(!share(a, b), `${at(n)}: steps ${a.id} and ${b.id} share files and run at once`);
        if (a.quest === b.quest) continue;
        const [qa, qb] = [a, b].map((x) => s.tasks.filter((t) => t.quest === x.quest));
        assert.ok(!qa.some((x) => qb.some((y) => share(x, y))), `${at(n)}: ${a.quest} and ${b.quest} share files and run at once`);
      }
    }
    for (const q of s.quests.filter((x) => x.locked)) {
      assert.ok(s.tasks.filter((t) => t.quest === q.id).every((t) => LANES.every((l) => !t.lanes[l] || t.lanes[l].state === 'done')), `${at(n)}: ${q.id} finished with a lane open`);
      assert.ok(s.files.filter((f) => f.quests.includes(q.id)).every((f) => f.check && !f.by.includes(f.check.by)), `${at(n)}: ${q.id} finished with a file unchecked`);
      assert.ok(s.cases.filter((c) => c.quest === q.id).every((c) => c.result === 'pass' && !c.old), `${at(n)}: ${q.id} finished with a case untested`);
    }
    // Under a pause the agents at work can only become fewer, and nothing on the lists goes away.
    const wasBusy = new Set(before.tasks.flatMap((t) => busy(t).map((l) => `${t.id}:${l}`)));
    for (const { t, lane } of alive()) {
      if (sq.pausedBy(pause, t.quest)) assert.ok(wasBusy.has(`${t.id}:${lane}`), `${at(n)}: step ${t.id} started during a pause`);
    }
    assert.ok(s.files.length >= before.files.length && s.cases.length >= before.cases.length, `${at(n)}: a list got shorter`);
    const plan2 = sq.schedule(s, now());
    const told = new Set([...plan2.start, ...plan2.wait].map((x) => x.task));
    for (const t of s.tasks) {
      const open = LANES.some((l) => t.lanes[l] && t.lanes[l].state !== 'done');
      assert.equal(told.has(t.id), open && !busy(t).length, `${at(n)}: step ${t.id} either works, is done, may start or says why it waits`);
    }
    for (const w of plan2.wait) assert.match(w.why, /^It waits .+\.$/, at(n));
    if (pause?.you || pause?.quota) assert.equal(plan2.start.length, 0, at(n));
    // Nobody passes an older step that is ready and wants the same file.
    for (const st of plan2.start) {
      const me = s.tasks.find((t) => t.id === st.task);
      const passed = plan2.wait.find((w) => { const o = s.tasks.find((t) => t.id === w.task); return w.code === 'files' && o.quest === me.quest && o.begun === null && me.begun === null && s.tasks.indexOf(o) < s.tasks.indexOf(me) && share(o, me); });
      assert.ok(!passed, `${at(n)}: step ${me.id} passed step ${passed?.task}`);
    }
  };

  const work = ({ t, lane, agent }) => {
    if (t.lanes[lane].state === 'starting') {
      const c = sq.confirm(s, { task: t.id, lane, agent }, now());
      s = c.state;
      if (!c.go) seen.pausedStart++;
      return;
    }
    if (lane === 'builder') {
      const spots = t.owns.map((o) => ({ repo: o.repo, path: o.path.endsWith('.js') ? o.path : `${o.path}/f${r.int(3)}.js` }));
      if (!calm && r.chance(0.08)) { const other = r.pick(s.tasks).owns[0]; spots.push({ repo: other.repo, path: other.path.endsWith('.js') ? other.path : `${other.path}/f0.js` }); }
      const c = `c${++commit}`;
      for (const { repo, path } of spots) {
        const lockedBefore = s.quests.filter((q) => q.locked).length;
        s = sq.recordChange(s, { task: t.id, by: agent, commit: c, repo, files: [path] });
        real.set(`${repo}:${path}`, [repo, path]);
        if (s.quests.filter((q) => q.locked).length < lockedBefore) seen.reopened++;
      }
    }
    if (lane === 'checker') {
      if (t.id === stubborn || (!calm && r.chance(0.15))) { seen.failed++; s = sq.endLane(s, { task: t.id, lane, agent, result: 'fail', why: 'x' }); return; }
      // The checker reads what is open in its side quest, on the newest commit.
      for (const f of s.files.filter((x) => x.quests.includes(t.quest) && !x.check && !x.by.includes(agent))) s = sq.recordCheck(s, { by: agent, commit: `c${commit}`, repo: f.repo, files: [f.path], behind: [] });
      if (!r.chance(forgetful)) for (const c of s.cases.filter((x) => x.quest === t.quest)) s = sq.recordCase(s, { id: c.id, result: 'pass', commit: `c${commit}`, by: agent, behind: [] });
    }
    s = sq.endLane(s, { task: t.id, lane, agent, result: 'pass' });
  };

  let names = 0;
  let n = 0;
  for (; n < 4000; n++) {
    const before = s;
    if (n === 250) calm = true;
    if (calm) { pause = null; free = 60; }
    const dice = r.next();
    if (!calm && dice < 0.04) {
      const sideQuest = r.chance(0.5) ? r.pick(s.quests).id : null;
      const on = sideQuest ? pause?.sideQuests[sideQuest] : pause?.you;
      if (!on && alive().length) seen.pausedMidStep++;
      pause = on ? sq.resume(pause, { by: 'you', sideQuest }) : sq.pause(pause, { by: 'you', sideQuest, at: n });
    } else if (!calm && dice < 0.06) {
      const over = [{ key: 'claude:5h', why: 'w', until: null }];
      pause = pause?.quota ? sq.resume(pause, { by: 'you', seen: 'quota' }) : sq.quotaPause(pause, { over, runs: 1, at: n });
    } else if (!calm && dice < 0.09) free = r.pick([10, 24, 25, 60]);
    else if (!calm && dice < 0.12 && alive().length) {
      // The Mac restarts: some agents are gone.
      seen.crashed++;
      s = sq.recover(s, { live: alive().filter(() => r.chance(0.5)).map((a) => a.agent), at: n + 10, startMs: 1 });
    } else if (!calm && dice < 0.13) s = sq.raiseLevel(s, { task: r.pick(s.tasks).id, level: 'Strict' });
    else {
      const starts = sq.schedule(s, now()).start;
      const at12 = alive();
      if (starts.length && (r.chance(0.6) || !at12.length)) {
        const open = s.tasks.filter((t) => !busy(t).length && LANES.some((l) => t.lanes[l] && t.lanes[l].state !== 'done'));
        const own = r.chance(0.2) && r.pick(open); // a coordinator that does not ask first
        if (own) {
          const lane = LANES.find((l) => own.lanes[l] && own.lanes[l].state !== 'done');
          try { s = sq.claim(s, { task: own.id, lane, agent: `a${++names}`, at: n }, now()); seen.unasked++; } catch (e) { assert.match(e.message, /cannot start\. It waits/, at(n)); }
          check(n, before);
          continue;
        }
        const st = r.pick(starts);
        s = sq.claim(s, { task: st.task, lane: st.lane, agent: `a${++names}`, at: n }, now());
      } else if (at12.length) work(r.pick(at12));
      else {
        const next = s.quests.filter((q) => !q.locked && !q.stopped && !sq.pausedBy(pause, q.id)).map((q) => ({ q, step: sq.nextStep(json(s), { who: q.id, ...now() }) })).find(({ step }) => ['lock', 'recheck'].includes(step.do));
        if (next?.step.do === 'lock') s = sq.lock(s, { quest: next.q.id, commit: `c${commit}` });
        else if (next) { seen.recheck++; s = sq.reopen(s, { quest: next.q.id, why: 'not all of it was checked' }); }
        else if (calm) break;
      }
    }
    check(n, before);
  }
  assert.ok(n < 4000, `seed ${seed}: the quest never came to rest`);
  if (s.tasks.some((a, i) => s.tasks.slice(i + 1).some((b) => share(a, b)))) seen.shared++;
  for (const q of s.quests) {
    if (q.locked) { seen.finished++; continue; }
    const wait = sq.schedule(s, now()).wait.filter((w) => w.quest === q.id);
    assert.ok(q.stopped || wait.some((w) => /stopped/.test(w.why)), `seed ${seed}: ${q.id} never finished: ${JSON.stringify(sq.nextStep(s, { who: q.id }))}`);
    seen.stopped++;
  }
  if (s.kind === 'tasks') for (const q of s.quests.filter((x) => x.locked)) s = sq.deliver(s, { quest: q.id, post: 1 });
  if (s.quests.some((q) => q.locked)) s = sq.recordCase(s, { id: 'journey', result: 'pass', commit: `c${commit}`, by: 'last', behind: [] });
  const changed = [...real.values()].filter(([repo, path]) => s.files.find((f) => f.repo === repo && f.path === path)?.quests.some((id) => isDone(s, id))).map(([repo, path]) => ({ repo, files: [path] }));
  const last = sq.mayFinish(s, { changed });
  assert.equal(last.ok, true, `seed ${seed}: ${last.missing.join('\n')}`);
}

// SEEDS=61-1000 runs other ones; several ranges can run side by side.
const [FIRST, LAST] = (process.env.SEEDS ?? '1-60').split('-').map(Number);
test('lists: a separate task that is finished has not reached the person until it is delivered', () => {
  const quests = [{ name: 'A', steps: '1' }, { name: 'B', coordinator: 'b', steps: '2, 3, 4' }];
  const s = finishQuest(finishQuest(begin(STEPS, quests, { kind: 'separate tasks', journey: '' }), 's1'), 's2');
  assert.match(sq.mayFinish(s, { changed: [] }).missing.join('\n'), /"A" is finished, and the person has not got its report/);
});

test('random quests: they keep every rule at every step and come to an end', () => {
  const seen = { shared: 0, full: 0, pausedMidStep: 0, pausedStart: 0, reopened: 0, crashed: 0, failed: 0, recheck: 0, unasked: 0, finished: 0, stopped: 0 };
  for (let seed = FIRST; seed <= LAST; seed++) run(seed, seen);
  // Without these the rules above would hold because nothing happened.
  for (const [what, times] of Object.entries(seen)) assert.ok(times >= 3, `too few runs had: ${what} (${JSON.stringify(seen)})`);
});

test('a quest with 4 side quests and 18 steps runs to its end from the saved lists alone', () => {
  const steps = Array.from({ length: 18 }, (_, i) => ({ id: i + 1, ...(i % 8 === 1 ? { after: `Step ${i}` } : {}) }));
  const groups = [[1, 5], [6, 10], [11, 14], [15, 18]];
  const quests = groups.map(([a, b], q) => ({ name: `Q${q + 1}`, coordinator: `c${q + 1}`, steps: steps.slice(a - 1, b).map((s) => s.id).join(', '), after: q === 3 ? 'Q1' : '' }));
  // Step 5 and 6 are in different side quests and step 6 may not build on it: keep the order inside each one.
  for (const [a] of groups) delete steps[a - 1].after;
  let s = begin(steps, quests, { level: 'Standard' });
  let most = 0;
  let files = [];
  for (let n = 0, agents = 0; n < 2000; n++) {
    s = json(s); // every turn is a fresh coordinator with an empty chat
    const todo = s.quests.map((q) => ({ q, step: sq.nextStep(s, { who: q.id }) })).find(({ step }) => ['start', 'lock', 'recheck'].includes(step.do));
    if (todo?.step.do === 'start') { s = go(s, todo.step.task, todo.step.lane, `a${++agents}`); most = Math.max(most, sq.agentsOf(s).filter((a) => a.busy).length); continue; }
    if (todo?.step.do === 'lock') { s = sq.lock(s, { quest: todo.q.id, commit: 'c' }); continue; }
    assert.notEqual(todo?.step.do, 'recheck');
    const t = s.tasks.find((x) => busy(x).length);
    if (!t) break;
    const [lane] = busy(t);
    const agent = t.lanes[lane].agent;
    if (lane === 'builder') { const f = `src/p${t.id}/a.js`; files.push(f); s = sq.recordChange(s, { task: t.id, by: agent, commit: 'c', repo: REPO, files: [f] }); }
    if (lane === 'checker') {
      s = sq.recordCheck(s, { by: agent, commit: 'c', repo: REPO, files: [`src/p${t.id}/a.js`], behind: [] });
      for (const c of s.cases.filter((x) => x.quest === t.quest)) s = sq.recordCase(s, { id: c.id, result: 'pass', commit: 'c', by: agent, behind: [] });
    }
    s = end(s, t.id, lane, agent);
  }
  assert.equal(sq.nextStep(s, { who: null }).do, 'journey');
  s = sq.recordCase(s, { id: 'journey', result: 'pass', commit: 'c', by: 'last', behind: [] });
  assert.equal(sq.nextStep(s, { who: null }).do, 'final');
  assert.deepEqual(sq.mayFinish(s, { changed: [{ repo: REPO, files }] }), { ok: true, missing: [], stopped: [] });
  assert.equal(files.length, 18);
  assert.equal(most, 12);
});

test('a list of three separate tasks delivers two while the third is stuck', () => {
  let s = begin(STEPS, [{ name: 'A', steps: '1' }, { name: 'B', coordinator: 'b', steps: '2, 3' }, { name: 'C', steps: '4' }], { kind: 'separate tasks', journey: '' });
  s = go(s, '4', 'builder', 'stuck');
  s = finishQuest(finishQuest(s, 's1'), 's2');
  for (const id of ['s1', 's2']) {
    const step = sq.nextStep(json(s), { who: null });
    assert.deepEqual([step.do, step.quest], ['deliver', id], 'a fresh orchestrator sees which one the person has not got yet');
    s = sq.deliver(s, { quest: id, post: 40 });
  }
  assert.throws(() => sq.deliver(s, { quest: 's3', post: 41 }), /"C" is not finished/);
  assert.equal(sq.nextStep(s, { who: null }).do, 'wait');
  const found = sq.reopen(s, { quest: 's1', why: 'the date is wrong', fix: true });
  assert.deepEqual(found.quests.map((q) => Boolean(q.locked && q.delivered)), [false, true, false], 'what the person finds opens that one only');
  const changed = [1, 2, 3].map((n) => ({ repo: REPO, files: [`src/p${n}/a.js`] }));
  assert.equal(sq.mayFinish(s, { changed }).ok, false);
  s = sq.stopSideQuest(s, { quest: 's3', why: 'it needs a login' });
  assert.match(sq.mayFinish(s, { changed }).missing.join(), /@stuck is still at work/);
  s = sq.recover(s, { live: [], at: 9, startMs: 1 });
  assert.deepEqual(sq.mayFinish(s, { changed }), { ok: true, missing: [], stopped: [{ id: 's3', name: 'C', why: 'it needs a login' }] });
});
