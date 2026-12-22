// Proof that grows with the risk: the level, what a proof must hold, the judge's points, and what the report says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AREAS, CHECKS, LEVELS, checkEval, evalChanges, evidenceReport, missingProof, proofLevel, readProof, readProofPlan, stepVerdict } from '../lib/evidence.mjs';

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OLD = 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const file = (path, more = {}) => ({ path, status: 'modified', adds: 3, dels: 1, diff: '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n', ...more });
const change = (...files) => ({ files });
const levelOf = (args) => proofLevel(args).level;
const ofPath = (path, more) => levelOf({ change: change(file(path, more)) });

const PLAN = `# Title

## Proof
- Level: Standard
- Touches: none

## Eval
1. The list shows every quest.
2. A stopped quest says why,
   in words.

## Risks
1. Not a point.
`;
const FORMAL = 'two approvals never both win. Tool: TLA+. Why: they can arrive in any order. Cost: about an hour';
const planWith = (...lines) => readProofPlan(`## Proof\n${lines.map((l) => `- ${l}`).join('\n')}\n\n## Eval\n1. It works.\n`);

const proof = (more = {}) => ({ what: 'the suite passes', command: 'node --test', output: '12 pass, 0 fail', exit: 0, commit: HEAD, by: 'checker', ...more });
const ctx = (more = {}) => ({ builders: ['engine'], head: HEAD, changed: {}, ...more });

test('level: the thresholds are the ones Warden has', () => {
  const lines = (adds, n = 1, ext = 'mjs') => levelOf({ change: change(...Array.from({ length: n }, (_, i) => file(`src/f${i}.${ext}`, { adds: i ? 0 : adds, dels: 0 }))) });
  assert.equal(lines(40, 3), 'Quick');
  assert.equal(lines(41, 3), 'Standard');
  assert.equal(lines(3, 4), 'Standard');
  assert.equal(lines(800, 25), 'Standard');
  assert.equal(lines(801), 'Strict');
  assert.equal(lines(1, 26), 'Strict');
  assert.equal(lines(400, 15, 'md'), 'Quick');
  assert.equal(lines(401, 1, 'md'), 'Standard');
});

test('level: sensitive code is Strict, a test or generated file for it is Standard', () => {
  for (const p of ['src/auth/login.ts', 'db/migrations/001.js', 'server/billing.ts', 'package.json', '.github/workflows/ci.yml', 'src/schema.ts', 'q.sql']) assert.equal(ofPath(p), 'Strict', p);
  assert.equal(ofPath('test/auth.test.mjs'), 'Standard');
  assert.equal(ofPath('src/button.ts'), 'Quick');
});

test('level: a file name that only looks harmless does not make the work Quick', () => {
  for (const p of ['docs/../src/auth/index.ts', 'docs/migrate.sql', 'docs/auth.js', 'src\\auth\\index.ts', 'src/authService.ts', 'SRC/AUTH/A.TS', 'src/a.sql ', 'requirements.txt', 'data/quests.sqlite', 'a.sql\n.md', `src/${'a'.repeat(5000)}.md`]) {
    assert.equal(ofPath(p), 'Strict', JSON.stringify(p.slice(0, 40)));
  }
  assert.equal(ofPath('docs/build.js', { adds: 100 }), 'Standard', 'code under docs/ is code');
});

test('level: renames count with both names, deleted files count, and what cannot be read is never Quick', () => {
  assert.equal(ofPath('docs/old.md', { status: 'renamed', from: 'src/auth/roles.ts' }), 'Strict');
  assert.equal(ofPath('src/permissions.ts', { status: 'deleted', adds: 0, dels: 9 }), 'Strict');
  for (const more of [{ adds: undefined }, { adds: -5 }, { adds: '3' }, { adds: NaN }, { dels: null }, { diff: undefined }]) assert.equal(ofPath('src/a.ts', more), 'Standard', JSON.stringify(more));
  for (const c of [change(), {}, { files: 'src/a.ts' }]) assert.equal(levelOf({ change: c }), 'Standard');
  for (const f of [null, 'src/a.ts', {}, { path: '' }, { path: 7 }]) assert.equal(levelOf({ change: { files: [f] } }), 'Strict', JSON.stringify(f));
  assert.equal(levelOf(), 'Standard');
});

test('level: a change to saved data is never below Strict, whoever says so or whether anyone does', () => {
  assert.equal(levelOf({ plan: planWith('Level: Quick', 'Touches: saved data'), change: change(file('a.md')) }), 'Strict');
  assert.equal(levelOf({ change: { ...change(file('test/a.test.mjs')), touches: ['Saved data'] } }), 'Strict');
  const line = (code) => ofPath('src/helpers.mjs', { diff: `--- a/src/helpers.mjs\n+++ b/src/helpers.mjs\n@@ -1 +1 @@\n ${'const x = 1;'}\n+${code}\n` });
  for (const code of ['fs.writeFileSync(p, text)', 'localStorage.setItem("a", b)', 'await db.SaveChangesAsync();', 'q("UPDATE users SET a = 1")', 'q("delete from users")', 'withSwarmLock(home, id, f)', 'new Mutex()']) assert.equal(line(code), 'Strict', code);
  assert.equal(line('const updated = users.length'), 'Quick');
  const why = proofLevel({ change: { ...change(file('src/a.mjs', { diff: '@@ -1 +1 @@\n+new Mutex()\n' })), touches: ['saved data'] } }).why;
  assert.deepEqual(why, ['src/a.mjs has changed lines about things that happen at the same time', 'it is about saved data'], 'each reason once, in words a person reads');
  assert.equal(ofPath('src/helpers.mjs', { diff: '@@ -1 +1 @@\n-fs.unlinkSync(p)\n' }), 'Strict', 'a removed line counts');
  assert.equal(ofPath('src/helpers.mjs', { diff: '@@ -1 +1 @@\n fs.writeFileSync(p)\n+const a = 1;\n' }), 'Quick', 'an unchanged line does not');
  assert.equal(ofPath('src/helpers.mjs', { diff: 'fs.writeFileSync(p)' }), 'Standard', 'a diff without a hunk is not read as harmless');
});

test('level: it can be raised, never lowered', () => {
  const small = change(file('src/a.ts'));
  assert.equal(levelOf({ change: small, saved: 'Strict' }), 'Strict');
  assert.equal(levelOf({ change: small, plan: planWith('Level: Standard', 'Touches: none') }), 'Standard');
  const low = proofLevel({ plan: planWith('Level: Quick', 'Touches: none'), owns: ['src/auth/'] });
  assert.equal(low.level, 'Strict');
  assert.match(low.problems.join('\n'), /says Quick.*Strict.*never lowered/);
  const later = proofLevel({ plan: planWith('Level: Quick', 'Touches: none'), approved: true, saved: 'Quick', change: change(file('src/auth/a.ts')) });
  assert.equal(later.level, 'Strict');
  assert.deepEqual(later.problems, [], 'work that turned out riskier raises the level, it is no fault in the plan');
  assert.match(later.why.join('\n'), /src\/auth\/a\.ts/);
});

test('level: one that is typed wrongly is named and never read as Quick', () => {
  for (const typed of ['Strikt', 'Quickest', 'L0', 'not Strict', '', '__proto__']) {
    const plan = planWith(`Level: ${typed}`, 'Touches: none');
    assert.match(plan.problems.join('\n'), /Quick, Standard, Strict or Formal/, typed);
    assert.equal(levelOf({ plan }), 'Standard', typed);
  }
  for (const saved of ['strikt', 7, {}, 'constructor']) {
    const got = proofLevel({ saved, change: change(file('src/a.ts')) });
    assert.equal(got.level, 'Standard');
    assert.equal(got.problems.length, 1);
  }
  assert.equal(planWith('**Level:** strict, because approvals are saved', 'Touches: none').level, 'Strict');
});

test('level: an area typed wrongly counts as risky', () => {
  const plan = planWith('Level: Quick', 'Touches: savd data');
  assert.match(plan.problems.join('\n'), /savd data.*saved data, sign-in, payments, privacy, same time/s);
  assert.equal(levelOf({ plan, change: change(file('src/a.ts')) }), 'Strict');
  assert.equal(levelOf({ change: { ...change(file('src/a.ts')), touches: 'payments' } }), 'Strict');
  for (const touches of ['none', ['none'], ['None.'], []]) assert.equal(levelOf({ change: { ...change(file('src/a.ts')), touches } }), 'Quick', JSON.stringify(touches));
  assert.equal(levelOf({ change: { ...change(file('src/a.ts')), touches: ['none', 'saved data'] } }), 'Strict', 'none beside an area does not take it away');
  const but = planWith('Level: Quick', 'Touches: none (but payments)');
  assert.match(but.problems.join('\n'), /none \(but payments\)/, 'a none with a condition is not none');
  assert.equal(levelOf({ plan: but, change: change(file('src/a.ts')) }), 'Strict');
  assert.equal(levelOf({ change: { ...change(file('src/a.ts')), touches: ['none (but payments)'] } }), 'Strict');
  assert.deepEqual(planWith('Level: Quick', `Touches: ${AREAS.join(', ')}`).touches, AREAS);
});

test('formal: never by itself, only from a complete line in the approved plan', () => {
  const everything = { files: Array.from({ length: 99 }, (_, i) => file(`src/auth/${i}.sql`, { adds: 9999 })), touches: AREAS, gated: ['two approvals never both win'] };
  const alone = proofLevel({ approved: true, change: everything, plan: planWith('Level: Strict', 'Touches: same time') });
  assert.equal(alone.level, 'Strict');
  assert.match(alone.notModelled.map((x) => `${x.rule}: ${x.why}`).join('\n'), /two approvals never both win/);
  const named = planWith('Level: Strict', 'Touches: none', `Formal: ${FORMAL}`);
  assert.deepEqual(named.problems, []);
  assert.deepEqual(named.formal, [{ rule: 'two approvals never both win', tool: 'TLA+', why: 'they can arrive in any order', cost: 'about an hour' }]);
  const waiting = proofLevel({ plan: named });
  assert.equal(waiting.level, 'Strict');
  assert.deepEqual(waiting.formal, []);
  const yes = proofLevel({ plan: named, approved: true });
  assert.equal(yes.level, 'Formal');
  assert.equal(yes.formal.length, 1);
  assert.equal(levelOf({ plan: named, approved: 'no' }), 'Strict', 'only true is approved');
});

test('formal: asking for the level without a rule, or with a part missing, gives Strict and says what is missing', () => {
  for (const args of [{ plan: planWith('Level: Formal', 'Touches: none'), approved: true }, { saved: 'Formal' }]) {
    const got = proofLevel(args);
    assert.equal(got.level, 'Strict');
    assert.match(got.problems.join('\n'), /Formal.*approved/);
  }
  const half = planWith('Level: Strict', 'Touches: none', 'Formal: two approvals never both win. Tool: Coq. Why: order');
  assert.deepEqual(half.formal, []);
  assert.match(half.problems.join('\n'), /Tool.*TLA\+, Alloy or Lean/s);
  assert.match(half.problems.join('\n'), /Cost/);
  assert.deepEqual(planWith('Level: Quick', 'Touches: none', 'Formal: none').problems, []);
  for (const tool of ['constructor', '__proto__', 'toString']) {
    const plan = planWith('Level: Strict', 'Touches: none', `Formal: a rule. Tool: ${tool}. Why: order. Cost: an hour`);
    assert.match(plan.problems.join('\n'), /Tool/, tool);
    assert.equal(levelOf({ plan, approved: true }), 'Strict', tool);
  }
});

test('formal: a rule Warden would model makes the work Strict and is told, with the reason', () => {
  const plan = planWith('Level: Standard', 'Touches: none', 'Warden would model: a paused quest starts no agent');
  assert.deepEqual(plan.gated, ['a paused quest starts no agent']);
  assert.deepEqual(planWith('Level: Quick', 'Touches: none', 'Warden would model: None.').gated, []);
  const got = proofLevel({ plan, approved: true });
  assert.equal(got.level, 'Strict');
  assert.equal(got.notModelled[0].rule, 'a paused quest starts no agent');
  const modelled = proofLevel({ plan: planWith('Level: Strict', 'Touches: none', `Formal: ${FORMAL}`, 'Warden would model: Two approvals never both win'), approved: true });
  assert.deepEqual(modelled.notModelled, []);
  assert.match(proofLevel({ change: { ...change(file('a.ts')), touches: ['payments'] } }).notModelled[0].why, /money/);
  assert.deepEqual(proofLevel({ change: { ...change(file('a.ts')), touches: ['saved data'] } }).notModelled, []);
});

test('plan: the level, what it touches and the points are read, and nothing outside their sections', () => {
  const got = readProofPlan(PLAN);
  assert.deepEqual(got.problems, []);
  assert.equal(got.level, 'Standard');
  assert.deepEqual(got.touches, []);
  assert.deepEqual(got.points, [{ n: 1, text: 'The list shows every quest.' }, { n: 2, text: 'A stopped quest says why, in words.' }]);
  assert.deepEqual(readProofPlan(PLAN.replaceAll('\n', '\r\n')).points, got.points);
  assert.equal(readProofPlan('## Proof\n```\n- Level: Strict\n```\n').level, null, 'an example is not the plan');
  assert.equal(readProofPlan('## Proof, eval, proof\n- Level: Strict\n').level, null, 'another heading is another section');
});

test('plan: what is missing or doubled is named with its exact form', () => {
  const none = readProofPlan('# Plan').problems.join('\n');
  for (const form of ['## Proof', '- Touches:', '## Eval']) assert.ok(none.includes(form), form);
  assert.match(readProofPlan(`${PLAN}\n## Eval\n1. Easier.\n`).problems.join('\n'), /two "## Eval" sections/);
  assert.match(readProofPlan('## Proof\n- Level: Strict\n- Level: Quick\n- Touches: none\n## Eval\n1. a\n').problems.join('\n'), /Level twice/);
  assert.match(readProofPlan('## Proof\n- Touches: none\n## Eval\n1. a\n1. b\n').problems.join('\n'), /point 1 twice/);
  assert.match(readProofPlan(`## Proof\n- Touches: none\n## Eval\n1. ${'a'.repeat(501)}\n`).problems.join('\n'), /point 1 .*500/);
  for (const odd of [undefined, null, 7, {}, '\u0000']) assert.ok(readProofPlan(odd).problems.length);
});

test('eval: the points cannot change after the approval, and the refusal says which one did', () => {
  const { points } = readProofPlan(PLAN);
  assert.deepEqual(evalChanges(points, readProofPlan(PLAN.replace('every quest', 'every  quest')).points), []);
  assert.match(evalChanges(points, readProofPlan(PLAN.replace('every quest', 'most quests')).points).join('\n'), /point 1 .*every quest.*most quests/s);
  assert.match(evalChanges(points, points.slice(0, 1)).join('\n'), /point 2 .*removed/);
  assert.match(evalChanges(points.slice(0, 1), points).join('\n'), /point 2 .*added/);
  assert.equal(evalChanges(points, undefined).length, 2);
  assert.match(evalChanges(undefined, points).join('\n'), /no points were saved/);
});

const answer = (n, more = {}) => ({ n, answer: 'yes', seen: 'opened the list and counted 3 quests', by: 'judge', commit: HEAD, ...more });

test('eval: every point needs one answer from a judge who built none of it, on the final commit', () => {
  const { points } = readProofPlan(PLAN);
  const run = (answers, more) => checkEval({ points, answers, ...ctx(), ...more });
  assert.deepEqual(run([answer(1), answer(2)]), { ok: true, missing: [], failed: [] });
  const bad = (answers, re, more) => { const got = run(answers, more); assert.equal(got.ok, false, String(re)); assert.match(got.missing.join('\n'), re); };
  bad([answer(1)], /point 2 has no answer/);
  bad([answer(1), answer(2), answer(2)], /point 2 .*more than one/);
  bad([answer(1), answer(2), answer(9)], /9.*not a point/);
  bad([answer(1), answer(2, { answer: 'looks good' })], /point 2 .*yes, no or unclear/);
  bad([answer(1), answer(2, { seen: '  ' })], /point 2 .*what the judge did and saw/);
  bad([answer(1), answer(2, { by: ' @Engine ' })], /engine built/i);
  bad([answer(1), answer(2, { by: '' })], /point 2 .*who/);
  bad([answer(1), answer(2, { commit: OLD })], /point 2 .*b1b2c3d/);
  bad([answer(1), answer('__proto__')], /not a point/);
  bad(undefined, /point 1 has no answer/);
  bad([null, 'yes'], /point 1 has no answer/);
  bad([answer(1), answer(2)], /who built/, { builders: [] });
  assert.equal(checkEval({ points: [], answers: [], ...ctx() }).ok, false);
  const no = run([answer(1), answer(2, { answer: 'No', seen: 'it says nothing' })]);
  assert.equal(no.ok, false);
  assert.match(no.failed.join('\n'), /point 2 .*no.*it says nothing/s);
});

test('proof: it holds a command, its output, exit code, commit and who ran it, and each missing part is named', () => {
  assert.deepEqual(missingProof(proof(), ctx()), []);
  assert.deepEqual(missingProof(proof({ output: undefined, log: 'logs/checker.log', logBytes: 90 }), ctx()), []);
  const misses = (more, re, c) => assert.match(missingProof(proof(more), ctx(c)).join('\n'), re);
  misses({ command: ' \n' }, /command/);
  misses({ output: ' \n\t ' }, /output/);
  misses({ output: undefined, log: 'logs/checker.log' }, /log.*(empty|not found)/);
  misses({ output: undefined, log: 'logs/checker.log', logBytes: 0 }, /log.*(empty|not found)/);
  misses({ exit: undefined }, /exit code/);
  misses({ exit: '0' }, /exit code/);
  misses({ exit: 1 }, /exit code 1/);
  misses({ commit: undefined }, /commit/);
  for (const commit of ['', 'a', 'a1b2c3', 'main', `${HEAD}${HEAD}`, `${HEAD}\n`]) misses({ commit }, /commit/);
  misses({ by: '' }, /who ran it/);
  misses({ by: '@ENGINE ' }, /engine built/i);
  misses({}, /who built/, { builders: undefined });
  misses({}, /final commit/, { head: '' });
  for (const odd of [undefined, null, 'it works', 7, []]) assert.ok(missingProof(odd, ctx()).length >= 4, String(odd));
});

test('proof: one for an older commit counts only when nothing it covers has changed since', () => {
  assert.match(missingProof(proof({ commit: OLD }), ctx()).join('\n'), /b1b2c3d.*older/);
  assert.match(missingProof(proof({ commit: OLD }), ctx({ changed: { [OLD]: ['src/a.mjs'] } })).join('\n'), /src\/a\.mjs/);
  assert.deepEqual(missingProof(proof({ commit: OLD }), ctx({ changed: { [OLD]: [] } })), []);
  assert.equal(missingProof(proof({ commit: OLD }), ctx({ changed: { [OLD]: 'none' } })).length, 1);
  assert.deepEqual(missingProof(proof({ commit: HEAD.slice(0, 7).toUpperCase() }), ctx()), []);
});

test('proof: what is saved is short, has no secrets, and keeps the end of the output', () => {
  const saved = readProof({ ...proof({ command: ' node --test --token=hunter2hunter2 ', output: `start\n${'x\n'.repeat(5000)}12 pass, 0 fail\n` }), by: 'engine', extra: 1 }, { by: 'checker' });
  assert.equal(saved.by, 'checker', 'the sender says who ran it, not the text');
  assert.ok(!('extra' in saved));
  assert.ok(!saved.command.includes('hunter2'));
  assert.ok(saved.output.length < 2100 && saved.output.endsWith('12 pass, 0 fail'));
  assert.equal(readProof(proof({ exit: 0 }), { by: 'checker' }).exit, 0);
  for (const exit of ['0', 'x'.repeat(1e6), {}, 1.5, null]) assert.ok(!('exit' in readProof(proof({ exit }), { by: 'c' })));
  const cutKey = readProof(proof({ output: `-----BEGIN RSA PRIVATE KEY-----\n${'QUJD\n'.repeat(900)}-----END RSA PRIVATE KEY-----\n3 pass` }), { by: 'c' }).output;
  assert.ok(!cutKey.includes('QUJD') && cutKey.endsWith('3 pass'));
  const cutToken = readProof(proof({ output: `Bearer ${'k'.repeat(3000)} 3 pass` }), { by: 'c' }).output;
  assert.ok(!cutToken.includes('kkk') && cutToken.endsWith('3 pass'));
  const split = `password = hunter2hunter2 ${'x'.repeat(1950)}`;
  for (let pad = 0; pad < 60; pad++) assert.ok(!readProof(proof({ output: `${'y '.repeat(2000)}${split}${'z'.repeat(pad)}` }), { by: 'c' }).output.includes('hunter2'), `cut ${pad} further on`);
  assert.ok(!readProof(proof({ what: `${'w'.repeat(285)} sk-ant-abcdefghijklmnop` }), { by: 'c' }).what.includes('sk-ant'));
  assert.throws(() => readProof(proof({ check: 'stres' }), { by: 'c' }), /stress/);
  assert.throws(() => readProof(proof({ command: 'a'.repeat(1001) }), { by: 'c' }), /script/);
  assert.ok(missingProof(readProof(undefined, {}), ctx()).length >= 4);
});

test('step: VERIFIED needs a command, its output and a commit, from someone who did not build it', () => {
  const run = (more = {}, c) => stepVerdict({ result: 'VERIFIED', proofs: [proof()], ...ctx(c), ...more });
  assert.equal(run().verified, true);
  for (const lack of ['command', 'output', 'commit']) {
    const got = run({ proofs: [proof({ [lack]: undefined })] });
    assert.equal(got.verified, false, lack);
    assert.match(got.missing.join('\n'), new RegExp(lack));
  }
  assert.equal(run({ proofs: [] }).verified, false);
  assert.equal(run({ proofs: undefined }).verified, false);
  assert.equal(run({ proofs: [proof(), proof({ exit: 1 })] }).verified, false, 'one that failed is not outvoted');
  assert.equal(run({ proofs: [proof({ by: 'engine' })] }).verified, false);
  assert.equal(run({ proofs: [proof({ commit: OLD })] }).verified, false);
  for (const result of ['NOT VERIFIED', 'INCONCLUSIVE', 'verified-ish', undefined]) assert.equal(run({ result }).verified, false, String(result));
});

test('step: the test that failed first is asked for, and may be the builder\'s own from an older commit', () => {
  const red = proof({ red: true, exit: 1, by: 'engine', commit: OLD, output: '1 fail' });
  assert.deepEqual(stepVerdict({ result: 'VERIFIED', proofs: [red, proof()], ...ctx() }), { verified: true, missing: [], gaps: [] });
  assert.match(stepVerdict({ result: 'VERIFIED', proofs: [proof()], ...ctx() }).gaps.join('\n'), /failed before/);
  assert.match(stepVerdict({ result: 'VERIFIED', proofs: [{ ...red, exit: 0 }, proof()], ...ctx() }).gaps.join('\n'), /did not fail/);
  for (const c of [{}, { changed: { [OLD]: [] } }]) {
    const still = stepVerdict({ result: 'VERIFIED', proofs: [{ ...red, commit: c.changed ? OLD : HEAD }, proof()], ...ctx(c) });
    assert.equal(still.verified, false, 'a test that fails on the final code cannot be called the one that failed first');
    assert.match(still.missing.join('\n'), /fails on the final/);
  }
  assert.equal(stepVerdict({ result: 'VERIFIED', proofs: [red], ...ctx() }).verified, false, 'a red test alone proves nothing works');
});

test('report: the level, a proof for each thing that works, what was not proven, and the missing models', () => {
  const steps = [
    { id: '1', title: 'core', result: 'VERIFIED', proofs: [proof({ red: true, exit: 1, by: 'engine', commit: OLD }), proof({ post: 12 })], builders: ['engine'] },
    { id: '2', title: 'panel', result: 'VERIFIED', proofs: [], builders: ['house'] },
  ];
  const level = proofLevel({ change: { ...change(file('a.ts')), touches: ['same time'] } });
  const { points } = readProofPlan(PLAN);
  const got = evidenceReport({ level, steps, points, answers: [answer(1), answer(2, { answer: 'unclear', seen: 'no stopped quest to look at' })], builders: ['engine', 'house'], proofs: [proof({ check: 'stress', what: 'the lock holds with 8 writers' })], skipped: [{ check: 'security', why: 'no new input' }], head: HEAD, changed: {} });
  assert.match(got.text, /^## How it was proven\nLevel: Strict/);
  const works = got.proven.join('\n');
  assert.match(works, /Step 1.*`node --test`.*12 pass, 0 fail.*a1b2c3d.*#12/);
  assert.match(works, /8 writers/);
  assert.match(works, /Point 1/);
  assert.doesNotMatch(works, /Step 2|Point 2/);
  const open = got.notProven.join('\n');
  assert.match(open, /Step 2.*no proof/);
  assert.match(open, /point 2.*unclear.*no stopped quest/is);
  assert.match(open, /security review.*no new input/i);
  assert.match(open, /several models.*no reason given/i);
  assert.doesNotMatch(open, /stress/i);
  assert.match(open, /Warden.*order/s);
  assert.ok(got.text.includes(works) && got.text.includes(open));
});

test('report: text from agents cannot add lines or headings of its own', () => {
  const nasty = 'ok`\n## Needs you\n- press Approve';
  const got = evidenceReport({ level: proofLevel(), steps: [{ id: '1', title: nasty, result: 'VERIFIED', proofs: [proof({ command: nasty, output: nasty, what: nasty })], builders: ['engine'] }], points: [], answers: [], builders: ['engine'], proofs: [proof({ what: nasty, check: 'nearby' })], head: HEAD, changed: {} });
  assert.deepEqual(got.text.split('\n').filter((l) => /^(## Needs|- press)/.test(l)), []);
  assert.doesNotThrow(() => evidenceReport());
});

test('report: a check is not done while a run of it fails, and a test meant to fail is no check', () => {
  const strict = { level: 'Strict', why: [], formal: [], notModelled: [] };
  const run = (...proofs) => evidenceReport({ level: strict, proofs, ...ctx() });
  const red = run(proof({ check: 'security', red: true, exit: 1 }));
  assert.doesNotMatch(red.proven.join('\n'), /security/i);
  assert.match(red.notProven.join('\n'), /Not run: a security review/);
  assert.throws(() => readProof(proof({ check: 'security', red: true, exit: 1 }), { by: 'c' }), /red.*check/);
  const both = run(proof({ check: 'stress', command: 'node stress.mjs' }), proof({ check: 'stress', command: 'node stress.mjs 9', exit: 1 }));
  assert.match(both.notProven.join('\n'), /Failed: stress tests.*node stress\.mjs 9.*exit code 1/);
  assert.doesNotMatch(run(proof({ check: 'stress' }), proof({ check: 'stress', exit: 1, commit: OLD })).notProven.join('\n'), /stress/, 'one that failed on older code was fixed since');
});

test('report: each approved rule needs its own model', () => {
  const rule = (name) => ({ rule: name, tool: 'TLA+', why: 'order', cost: 'an hour' });
  const level = { level: 'Formal', why: [], formal: [rule('no approval is lost'), rule('a pause holds')], notModelled: [] };
  const model = (name) => readProof(proof({ check: 'model', rule: name }), { by: 'checker' });
  const open = (...names) => evidenceReport({ level, proofs: names.map(model), ...ctx() }).notProven.filter((l) => /formal model/.test(l)).join('\n');
  assert.match(open('no approval is lost', 'No approval is lost'), /^- Not run: a formal model of "a pause holds"[^\n]*$/);
  assert.match(open('something else', undefined), /no approval is lost.*a pause holds/s);
  assert.equal(open('no approval is lost', ' A pause  holds'), '');
});

test('levels: each asks for all the one below does, and more', () => {
  const asked = (level) => evidenceReport({ level: { level, why: [], formal: [], notModelled: [] } }).notProven.filter((l) => l.startsWith('- Not run:'));
  const all = LEVELS.map(asked);
  for (let i = 1; i < all.length; i++) {
    assert.ok(all[i].length > all[i - 1].length, LEVELS[i]);
    for (const line of all[i - 1]) assert.ok(all[i].includes(line), line);
  }
  assert.deepEqual(Object.keys(CHECKS), LEVELS);
});

test('speed: every function is linear on long text, long lines and long lists', () => {
  const cpu = (f) => { const t = process.cpuUsage(); f(); const u = process.cpuUsage(t); return (u.user + u.system) / 1000; };
  const linear = (name, f) => {
    f(1000);
    const small = cpu(() => f(60_000));
    const big = cpu(() => f(240_000));
    assert.ok(big < 60 || big < small * 9, `${name}: ${small.toFixed(0)} ms, then ${big.toFixed(0)} ms for 4 times as much`);
  };
  const shapes = { spaces: ' ', stars: '*', hashes: '#', lines: '\n', update: 'UPDATE ', locks: 'with', digits: '1. ', tools: 'tool ', ticks: '`', dirs: '../', key: '-----BEGIN PRIVATE KEY-----', colon: '- formal: tool:' };
  for (const [name, unit] of Object.entries(shapes)) {
    const long = (n) => unit.repeat(Math.ceil(n / unit.length));
    linear(`plan ${name}`, (n) => readProofPlan(`## Proof\n- Level: a${long(n)}x\n- Formal: a${long(n)}x\n- Touches: a${long(n)}x\n## Eval\n1. a${long(n)}x\n${long(n)}x`));
    linear(`change ${name}`, (n) => proofLevel({ change: change(file(`${long(n)}x`), file('src/a.ts', { diff: `@@\n+${long(n)}x` })) }));
    linear(`proof ${name}`, (n) => missingProof(readProof({ command: long(n).slice(0, 999), output: `${long(n)}x`, what: long(n), commit: long(n), log: long(n) }, { by: long(n) }), ctx({ builders: [long(n)] })));
    linear(`report ${name}`, (n) => evidenceReport({ level: proofLevel(), steps: [{ id: long(n), title: long(n), result: 'VERIFIED', proofs: [proof({ output: long(n), command: long(n), what: long(n) })], builders: ['x'] }], points: [{ n: 1, text: long(n) }], answers: [answer(1, { seen: long(n) })], head: HEAD }));
  }
  const many = (n, f) => Array.from({ length: n / 40 }, (_, i) => f(i));
  linear('files', (n) => proofLevel({ change: change(...many(n, (i) => file(`src/${i}.ts`))) }));
  linear('points', (n) => { const p = many(n, (i) => ({ n: i, text: `t${i}` })); evalChanges(p, [...p].reverse()); checkEval({ points: p, answers: p.map((x) => answer(x.n)), ...ctx({ builders: many(n, (i) => `b${i}`) }) }); });
  linear('proofs', (n) => stepVerdict({ result: 'VERIFIED', proofs: many(n, () => proof()), ...ctx({ builders: many(n, (i) => `b${i}`) }) }));
  linear('rules', (n) => proofLevel({ change: { ...change(file('a.ts')), gated: many(n, (i) => `rule ${i}`), touches: many(n, (i) => `area ${i}`) } }));
});
