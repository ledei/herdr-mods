// Proof that grows with the risk: the level, what a proof must hold, the judge's points, and what the report says.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readMembers, readPlan, readPosts, updateMembers, updatePlan } from '../lib/store.mjs';
import { AREAS, CHECKS, LEVELS, checkEval, evalChanges, evidenceReport, gatherEvidence, missingProof, proofLevel, proofRule, readDiff, readProof, readProofPlan, stepVerdict } from '../lib/evidence.mjs';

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
  for (const more of [{ adds: undefined }, { adds: -5 }, { adds: '3' }, { adds: NaN }, { dels: null }]) assert.equal(ofPath('src/a.ts', more), 'Standard', JSON.stringify(more));
  for (const more of [{ adds: undefined }, { adds: -5 }, { adds: '3' }, { adds: NaN }, { dels: null }, {}]) {
    assert.equal(ofPath('src/a.ts', { ...more, diff: undefined }), 'Strict', `it has lines that nobody could read: ${JSON.stringify(more)}`);
    assert.equal(ofPath('art/a.png', { adds: null, dels: null, ...more, diff: undefined }), 'Standard', 'a picture has none');
  }
  assert.equal(ofPath('.gitattributes'), 'Strict', 'it can hide lines');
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
  assert.equal(ofPath('src/helpers.mjs', { diff: 'fs.writeFileSync(p)' }), 'Strict', 'a diff without a hunk is not read as harmless');
});

test('level: the clear signs of saved data are seen, and what only looks like them is not', () => {
  const ofLine = (line) => ofPath('src/a.ts', { diff: `@@ -1 +1 @@\n+${line}\n` });
  for (const line of ['await prisma.user.update({ where, data });', 'await client.delete(`/users/${id}`);', 'db.collection("users").deleteOne({ id });', 'this.db.users.update(x);', '_context.Users.Update(user);', 'await supabase.from("users").delete().eq("id", id);']) assert.equal(ofLine(line), 'Strict', line);
  for (const line of ['hash.update(text);', "createHash('sha256').update(text);", 'seen.delete(key);', 'map.delete(id);', 'setShared(HIDDEN, { [id]: true });', 'this.update();', 'updateDb(x);', 'mydb.x = map.delete(1);']) assert.equal(ofLine(line), 'Quick', line);
  for (const p of ['.env', '.env.production', 'app/.env.local']) assert.equal(ofPath(p), 'Strict', p);
  for (const p of ['src/env.ts', 'src/a.environment.ts']) assert.equal(ofPath(p), 'Quick', p);
  for (const [from, to] of [['src/auth/login.ts', 'src/door/a.ts'], ['src/door/a.ts', 'src/auth/login.ts']]) assert.equal(ofPath(to, { from, adds: 0, dels: 0, diff: '' }), 'Strict', `${from} to ${to}`);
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
  misses({ output: undefined }, /no output/);
  misses({ output: undefined, log: 'logs/checker.log' }, /log.*(empty|not found)/);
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

test('proof: a command that prints nothing and ends with 0 passed, and the report says "no output"', () => {
  const silent = readProof({ ...proof(), command: 'git diff --exit-code', output: ' \n' }, { by: 'checker' });
  assert.deepEqual(missingProof(silent, ctx()), []);
  assert.deepEqual(missingProof(readProof({ ...proof(), output: undefined, log: 'tsc.log' }, { by: 'checker', logBytes: 0 }), ctx()), []);
  assert.match(missingProof({ ...silent, exit: 1 }, ctx()).join('\n'), /exit code 1/);
  assert.match(missingProof({ ...silent, red: true, exit: 1 }, ctx()).join('\n'), /no output/, 'a test that failed says how');
  assert.match(missingProof(readProof({ ...proof(), output: undefined }, { by: 'checker' }), ctx()).join('\n'), /no output/, 'not given is not the same as nothing printed');
  assert.match(missingProof(readProof({ ...proof(), output: '', log: 'gone.log' }, { by: 'checker' }), ctx()).join('\n'), /not found/);
  const report = (p) => evidenceReport({ steps: [{ id: '1', title: 'core', result: 'VERIFIED', proofs: [p], builders: ['engine'] }], ...ctx() }).proven[0];
  assert.match(report(silent), /`git diff --exit-code` ended with 0 and no output on a1b2c3d/);
  const look = readProof({ command: 'Opened the Quest panel and pressed Approve', output: 'The card turned green', log: 'panel.png', exit: 0, commit: HEAD }, { by: 'checker', logBytes: 900 });
  assert.match(report(look), /pressed Approve` gave "The card turned green" on a1b2c3d, see panel\.png/);
  assert.match(missingProof({ ...look, command: '' }, ctx()).join('\n'), /in words what you opened and did/);
  assert.match(proofRule(), /window or a picture/);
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

test('proof: the report quotes the line that tells the result, without colours', () => {
  const quoted = (output) => /gave "(.*)" on/.exec(evidenceReport({ proofs: [readProof(proof({ output, check: 'nearby' }), { by: 'checker' })], ...ctx() }).proven[0])[1];
  for (const [output, want] of [
    ['\x1b[34mℹ tests 12\x1b[39m\n\x1b[34mℹ pass 12\x1b[39m\n\x1b[34mℹ fail 0\x1b[39m\n\x1b[34mℹ skipped 0\x1b[39m\n\x1b[34mℹ duration_ms 59.28\x1b[39m\n', 'ℹ pass 12, ℹ fail 0'],
    ['Test Suites: 1 passed, 1 total\nTests:       12 passed, 12 total\nTime: 3 s\nRan all test suites.', 'Test Suites: 1 passed, 1 total, Tests: 12 passed, 12 total'],
    ['ran:\n```\n3 pass\n```\n', '3 pass'],
    ['x\n===== 3 passed in 0.10s =====', '===== 3 passed in 0.10s ====='],
    ['Passed!  - Failed: 0, Passed: 12\n', 'Passed! - Failed: 0, Passed: 12'],
    ['# pass 4\n# fail 1\n# cancelled 0\nnot ok', '# pass 4, # fail 1'],
    ['\x1b[32mall good\x1b[0m\n---\n', 'all good'],
  ]) assert.equal(quoted(output), want, JSON.stringify(output));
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

test('step: a folder without git needs the command and its output, and no commit', () => {
  const facts = { result: 'VERIFIED', builders: ['dev'], git: false };
  assert.equal(stepVerdict({ ...facts, proofs: [proof({ commit: undefined })] }).verified, true);
  for (const more of [{ command: '' }, { output: undefined }, { exit: 1 }, { by: 'dev' }]) assert.equal(stepVerdict({ ...facts, proofs: [proof({ commit: undefined, ...more })] }).verified, false, JSON.stringify(more));
  for (const git of [true, undefined, null]) assert.equal(stepVerdict({ ...facts, git, proofs: [proof({ commit: undefined })] }).verified, false, 'only when git is known to be missing');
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
  assert.ok(got.text.includes(works) && got.notProven.every((l) => got.text.includes(l) !== got.needs.includes(l)));
});

test('report: the tests nearby ran only when every finished step has a run that counts, and a no is no final run', () => {
  const step = (id, more) => ({ id, title: 'x', result: 'VERIFIED', proofs: [proof()], builders: ['engine'], ...more });
  const nearby = (...steps) => evidenceReport({ steps, ...ctx() }).unexplained.every((l) => !l.includes('(nearby)'));
  assert.equal(nearby(step('1'), step('2')), true);
  assert.equal(nearby(step('1'), step('2', { proofs: [] })), false);
  assert.equal(nearby(step('1'), step('2', { proofs: [proof({ by: 'engine' })] })), false);
  assert.equal(nearby(step('1'), step('2', { result: 'stopped', proofs: [] })), true, 'a stopped step is told by itself');
  assert.equal(nearby(step('1', { result: 'stopped', proofs: [] })), false);
  const whole = (result, ...proofs) => gatherEvidence([{ seq: 1, verdict: { result, step: 'whole' }, evidence: { step: 'whole', proofs } }]).checks.map((c) => [c.check, c.exit]);
  assert.deepEqual(whole('VERIFIED', proof()), [['final', 0]]);
  assert.deepEqual(whole('NOT VERIFIED', proof(), proof({ exit: 1 })), [['final', 1]]);
});

test('report: a proof in a post that is not VERIFIED never counts as passed, only as failing', () => {
  const post = (result, proofs, more = {}) => ({ seq: 1, from: 'checker', evidence: { step: '1', result, proofs, answers: [], ...more } });
  const strict = { level: 'Strict', why: [], formal: [], notModelled: [] };
  const report = (posts, more = {}) => { const { checks, answers } = gatherEvidence(posts); return evidenceReport({ level: strict, proofs: checks, answers, severalModels: () => ({ ok: true }), ...ctx(), ...more }); };
  for (const result of ['INCONCLUSIVE', 'NOT VERIFIED']) {
    for (const check of ['app', 'final', 'nearby', 'challenge', 'security']) {
      const got = report([post(result, [proof({ check })])]);
      assert.deepEqual(got.proven, [], `${result} ${check}`);
      assert.match(got.unexplained.join('\n'), new RegExp(`\\(${check}\\)\\. Its proof does not count: its post says ${result}`));
      assert.deepEqual(got.challengers, []);
    }
    assert.match(report([post(result, [proof({ check: 'app', exit: 1 })])]).needs.join('\n'), /Failed: the real app/, 'a failing run in it is still told');
    const whole = { ...post(result, [proof({ check: 'app' }), proof()]), verdict: { result, step: 'whole' } };
    assert.deepEqual(report([whole]).proven, [], 'the final run');
    assert.deepEqual(report([{ ...post(undefined, [proof({ check: 'app' })]), verdict: { result, step: '1' } }]).proven, [], 'an older post: only its saved test result says so');
    const say = (a, r = result) => ({ ...post(r, []), evidence: { step: 'whole', result: r, proofs: [], answers: [answer(1, a)] } });
    const judged = (...posts) => report(posts, { points: [{ n: 1, text: 'It works.' }] });
    assert.deepEqual(judged(say({})).proven, []);
    assert.match(judged(say({})).unexplained.join('\n'), new RegExp(`point 1 does not count: its post says ${result}`));
    assert.match(judged(say({ answer: 'no' })).needs.join('\n'), /point 1 \("It works\."\): no/, 'a no still counts');
    assert.equal(judged(say({}), say({}, 'VERIFIED')).proven.length, 1, 'answered again in a post that passes');
  }
  for (const result of ['VERIFIED', undefined]) assert.equal(report([post(result, [proof({ check: 'app' })])]).proven.length, 1, 'a pass, and a post that states no result');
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

// ---- In a quest ----

const QUEST = `# Plan

### Step 1: core
- owner: core-dev
- owns: src/core/
- done: tests pass

## Done when
- \`npm test\` ends with 0 failures

## Agents
- size: medium
- core-dev (builder): claude opus high, because the lock is easy to get wrong
- check (verifier): claude opus high, because it has to find what others missed

## Proof
- Level: Quick
- Touches: none

## Eval
1. The list shows every quest.
`;
const withProof = (...lines) => QUEST.replace('- Level: Quick\n- Touches: none', lines.map((l) => `- ${l}`).join('\n'));
const SKIPPED = [...Object.values(CHECKS).flatMap((c) => Object.keys(c)), 'eval'].map((check) => ({ check, why: 'made-up quest' }));
const PASS = { what: 'the suite', command: 'npm test', output: '5 pass, 0 fail', exit: 0 };

/** A quest in a temporary home, with made-up terminals and the real git in a temporary repository. */
function quest({ git = true, text = QUEST } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-proof-')));
  const appHome = path.join(tmp, 'app');
  const cwd = path.join(tmp, 'repo');
  fs.mkdirSync(cwd);
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const live = new Map();
  const sent = [];
  const exec = async (file, args, opts) => {
    if (file === 'git') {
      s.waited?.push(opts?.timeout ?? Infinity);
      if (!git || s.gitDown) return { code: 128, stdout: '', stderr: '' };
      if (s.gitFails?.(args)) return { code: 1, stdout: '', stderr: 'timed out' };
      try { return ok(execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); } catch (e) { return { code: e.status, stdout: String(e.stdout), stderr: String(e.stderr) }; }
    }
    if (file === 'which') return ok(`/bin/${args[0]}\n`);
    if (file === 'memory_pressure') return ok('System-wide memory free percentage: 65%\n');
    if (file === 'hc' && args[0] === 'run') {
      const address = `t${live.size + 11}`;
      live.set(address, { address, state: 'live', status: 'idle', labels: { 'herdr-chat.chat': `c-${address}` } });
      return ok(JSON.stringify({ address }));
    }
    if (file === 'hc' && args[0] === 'send') sent.push(args[2]);
    if (file === 'hc' && args[0] === 'get') return live.has(args[1]) ? ok(JSON.stringify(live.get(args[1]))) : { code: 1, stdout: '', stderr: '' };
    if (file === 'hc' && args[0] === 'ls') return ok(JSON.stringify({ terminals: [...live.values()] }));
    if (args[0] === 'inspect') return ok(JSON.stringify({ state: { phase: 'idle', thinking: 'high', capabilities: { thinkingLevels: ['high'] } } }));
    return ok('{}');
  };
  const make = (terminal) => createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: terminal, NOVA_WORKTREES_FILE: path.join(tmp, 'wt.md') } });
  const srv = make('t1');
  const planFile = path.join(tmp, 'my-plan.md');
  fs.writeFileSync(planFile, text);
  const s = { tmp, appHome, cwd, srv, make, planFile, sent };
  s.git = (...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  s.commit = (files, date) => {
    for (const [name, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true }); fs.writeFileSync(path.join(cwd, name), body); }
    s.git('add', '-A');
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c'], { env: { ...process.env, ...(date ? { GIT_COMMITTER_DATE: date } : {}) } });
    return s.git('rev-parse', 'HEAD');
  };
  if (git) { s.git('init', '-q', '-b', 'main'); s.commit({ 'README.md': '1' }, '2020-01-01T00:00:00Z'); }
  s.call = (tool, args = {}) => srv.callTool(tool, { swarm_id: s.id, ...args });
  s.start = async () => { s.id = (await srv.callTool('swarm_plan', { title: 'Q', cwd, coordinator_terminal: 't1', plan_file: planFile })).swarmId; return s; };
  s.failures = async () => ((await s.call('swarm_propose')).failures ?? []).join('\n');
  s.approve = async () => { await s.start(); assert.equal(await s.failures(), ''); await srv.approve(s.id); return s; };
  s.add = (name, args = {}) => s.call('swarm_add', { name, workspace: name.startsWith('core') ? 'split' : 'reviewer', brief: 'STEP 1', task: 't', ...args });
  s.members = () => readMembers(appHome, s.id).members;
  s.post = (from, text, args = {}) => make(from === 'coordinator' ? 't1' : s.members()[from].terminal).callTool('swarm_post', { swarm_id: s.id, from, to: ['coordinator'], text, kind: 'done', ...args });
  s.verify = (commit, args = {}, what = 'step 1') => s.post('check', `VERIFIED ${commit} ${what}`, { proofs: [PASS], touches: ['none'], ...args });
  s.report = (args = {}) => s.call('swarm_report', { text: 'Built.', skipped: SKIPPED, ...args }).then(() => s.posts().at(-1).text);
  s.plan = () => readPlan(appHome, s.id);
  s.posts = () => readPosts(appHome, s.id);
  s.edit = (f) => updatePlan(appHome, s.id, f);
  s.write = (t) => fs.writeFileSync(planFile, t);
  return s;
}

test('quest: a plan is proposed only with what it touches, points to judge and a level that is high enough', async () => {
  const s = await quest({ text: QUEST.slice(0, QUEST.indexOf('## Proof')) }).start();
  assert.match(await s.failures(), /"- Touches: "[^]*"## Eval"/);
  s.write(withProof('Level: Standard', 'Touches: saved data'));
  assert.match(await s.failures(), /needs Strict.*never lowered/);
  s.write(QUEST.replace('src/core/', 'src/auth/'));
  assert.match(await s.failures(), /needs Strict/);
  s.write(withProof('Level: Strict', 'Touches: saved data'));
  assert.equal(await s.failures(), '');
  await s.srv.approve(s.id);
  assert.deepEqual([s.plan().proofLevel, s.plan().proof.touches, s.plan().proof.points.length], ['Strict', ['saved data'], 1]);
});

test('quest: a VERIFIED without a command, its output, a pass, a commit and what it touches is not saved', async () => {
  const s = await quest().approve();
  const c = s.commit({ 'src/core/a.js': '1' });
  await s.add('check');
  assert.match(s.sent.at(-1), /proofs: \[/, 'the tester is told');
  for (const [args, why] of [
    [{ proofs: undefined }, /no proof/], [{ proofs: [] }, /no proof/], [{ touches: undefined }, /touches/], [{ touches: [] }, /touches/], [{ touches: ['stuff'] }, /stuff/],
    [{ proofs: [{ ...PASS, command: '' }] }, /no command/], [{ proofs: [{ ...PASS, output: undefined }] }, /no output/], [{ proofs: [{ ...PASS, output: '', exit: 1 }] }, /did not pass/],
    [{ proofs: [{ ...PASS, exit: 1 }] }, /did not pass/], [{ proofs: [{ ...PASS, exit: undefined }] }, /exit code/],
    [{ proofs: [{ ...PASS, commit: s.git('rev-parse', 'HEAD~1') }] }, /older commit/], [{ proofs: [{ ...PASS, commit: 'abcdef1234' }] }, /git does not know/],
    [{ proofs: 'npm test' }, /list/], [{ proofs: Array(21).fill(PASS) }, /20/], [{ proofs: [null] }, /command/],
    [{ proofs: [{ ...PASS, output: '', log: '/etc/hosts' }] }, /not found/], [{ proofs: [{ ...PASS, output: '', log: '../board.jsonl' }] }, /not found/],
    [{ answers: [{ n: 1, answer: 'no', seen: 'empty list' }] }, /point 1/],
  ]) await assert.rejects(s.verify(c, args), (e) => why.test(e.message) && s.posts().every((p) => !p.verdict), JSON.stringify(args));
  await s.post('check', `INCONCLUSIVE ${c} step 1: no device`);
  await s.post('check', `NOT VERIFIED ${c} step 1: it hangs`, { proofs: [{ ...PASS, exit: 1 }] });
  assert.equal(s.posts().at(-1).evidence.proofs[0].exit, 1, 'a failing run is worth saving');
  fs.writeFileSync(path.join(s.appHome, 'data/herdr-swarm', s.id, 'logs/check.log'), 'long output');
  await s.verify(c, { proofs: [{ ...PASS, output: undefined, log: 'check.log', commit: c.slice(0, 8) }] });
  const { evidence } = s.posts().at(-1);
  assert.deepEqual([evidence.step, evidence.touches, evidence.proofs[0].commit, evidence.proofs[0].logBytes, evidence.proofs[0].by], ['1', ['none'], c, 11, 'check']);
});

test('quest: the report shows each proof with its command, output and commit, and what was not proven', async () => {
  const s = await quest().approve();
  await s.add('core-dev');
  await s.add('check');
  const base = s.git('rev-parse', 'HEAD');
  const c = s.commit({ 'src/core/a.js': '1' });
  await s.post('core-dev', 'TOUCHED: src/core/a.js', { proofs: [{ ...PASS, red: true, exit: 1, output: '1 fail', commit: base }] });
  await s.verify(c);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /everything again on the final commit \(final\). Nobody ran it[^]*the judge's answers \(eval\)[^]*skipped/);
  assert.equal(s.plan().stage, 'forge');
  await assert.rejects(s.report({ skipped: [{ check: 'nearby', why: ' ' }] }), /has no why/);
  await assert.rejects(s.report({ skipped: [{ check: 'other', why: 'x' }] }), /none of nearby/);
  const text = await s.report({ skipped: [{ check: 'eval', why: 'nothing to look at' }, { check: 'final', why: 'one commit only' }] });
  assert.match(text, /Level: Quick/);
  assert.match(text, new RegExp(`Works, with its proof:\\n- Step 1 \\(core\\): \`npm test\` gave "5 pass, 0 fail" on ${c.slice(0, 7)} \\(#\\d+\\)`));
  assert.match(text, /Skipped: everything again on the final commit. Why: one commit only/);
  assert.match(text, /point 1 has no answer/);
  assert.doesNotMatch(text, /failed before the change/, 'the builder showed it');
});

test('quest: a whole-quest pass proves the final version, and the judge\'s last word counts', async () => {
  const s = await quest().approve();
  for (const n of ['check', 'judge']) await s.add(n, n === 'judge' ? { role: 'verifier', provider: 'claude', model: 'opus', effort: 'high', reason: 'the eval' } : {});
  const c1 = s.commit({ 'src/core/a.js': '1' });
  await s.verify(c1);
  const say = (from, commit, answer) => s.post(from, 'the eval', { kind: 'review', answers: [{ n: 1, answer, seen: 'I opened the list', commit }] });
  await say('judge', c1, 'no');
  const c2 = s.commit({ 'docs/x.md': '1' });
  await s.verify(c2, {}, 'whole quest');
  await say('judge', c2, 'yes');
  const text = await s.report();
  assert.match(text, new RegExp(`Everything again on the final commit[^\\n]*on ${c2.slice(0, 7)}`));
  assert.match(text, new RegExp(`Point 1, The list shows every quest. The judge on ${c2.slice(0, 7)}`));
  await s.srv.personPost(s.id, 'go on');
  await say('check', c2, 'no');
  assert.match(await s.report(), /point 1 \("The list shows every quest."\): no/);
  await s.srv.personPost(s.id, 'go on');
  await say('judge', c2, 'yes');
  assert.match(await s.report(), /point 1 \("The list shows every quest."\): no/, 'another judge does not overrule a no on the same commit');
});

test('quest: what a post that is not VERIFIED brings along is no pass in the report, whoever wrote it', async () => {
  const s = await quest({ text: withProof('Level: Standard', 'Touches: none') }).approve();
  await s.add('check');
  await s.add('judge', { role: 'judge', provider: 'claude', model: 'opus', effort: 'high', reason: 'the eval' });
  const c = s.commit({ 'src/core/a.js': '1' });
  await s.post('check', `INCONCLUSIVE ${c} step 1`, { proofs: [{ ...PASS, command: 'opened the app', output: 'blank window', check: 'app' }, { ...PASS, command: 'half of it' }] });
  await s.verify(c);
  await s.post('judge', 'Inconclusive: no device', { kind: 'message', proofs: [{ ...PASS, command: 'read the diff', check: 'review', commit: c }], answers: [{ n: 1, answer: 'yes', seen: 'I think so', commit: c }] });
  await s.post('coordinator', 'Inconclusive, I could not finish it', { to: ['check'], kind: 'message', proofs: [{ ...PASS, command: 'tried the edges', check: 'edges', commit: c }] });
  const works = (text) => text.slice(text.indexOf('Works, with its proof:'), text.indexOf('Not proven:'));
  const text = await s.report();
  assert.doesNotMatch(works(text), /blank window|half of it|read the diff|tried the edges|Point 1/);
  assert.match(text, /a fresh reviewer[^\n]*its post says INCONCLUSIVE/);
  assert.match(text, /point 1 does not count: its post says INCONCLUSIVE/);
  await s.srv.personPost(s.id, 'go on');
  await s.post('judge', 'Looked again', { kind: 'message', proofs: [{ ...PASS, command: 'read the diff', check: 'review', commit: c }], answers: [{ n: 1, answer: 'yes', seen: 'I saw it', commit: c }] });
  assert.match(works(await s.report()), /read the diff[^]*Point 1/);
});

const TWO = QUEST.replace('## Done when', '### Step 2: panel\n- owner: core-dev\n- owns: src/panel/\n- done: tests pass\n\n## Done when');

test('quest: a tester\'s passing runs are the tests nearby for a step and the final run for the whole, without naming a check', async () => {
  const s = await quest({ text: TWO }).approve();
  await s.add('core-dev');
  await s.add('check');
  assert.match(s.sent.at(-1), /name[s]? it in check \(review, edges, app, break, challenge, security, stress\)/, 'the brief says when a proof needs a check');
  const c1 = s.commit({ 'src/core/a.js': '1' });
  await s.verify(c1);
  const c2 = s.commit({ 'src/panel/b.js': '1' });
  await s.post('core-dev', 'TOUCHED: src/panel/b.js', { proofs: [{ ...PASS, commit: c2 }] });
  await s.verify(c2, {}, 'step 2');
  const report = (...checks) => s.report({ skipped: SKIPPED.filter((x) => checks.includes(x.check)) });
  await assert.rejects(report('eval'), (e) => /\(final\)/.test(e.message) && !/\(nearby\)/.test(e.message), 'each step on its own commit');
  await s.post('check', `NOT VERIFIED ${c2} whole quest`, { proofs: [PASS] });
  await assert.rejects(report('eval'), /not verified|\(final\)/i, 'a no is no final run');
  await s.verify(c2, { proofs: [{ ...PASS, check: 'edges' }] }, 'whole quest');
  const text = await report('eval');
  assert.match(text, /- The tests nearby: a tester ran them for each step/);
  assert.match(text, new RegExp(`- Everything again on the final commit, the suite: [^\\n]*${c2.slice(0, 7)}`));
  assert.doesNotMatch(text, /core-dev built this/);
});

test('quest: a question that changes nothing is Quick, and a fresh agent can judge it', async () => {
  const text = QUEST.replace('- owner: core-dev\n- owns: src/core/', '- owner: check\n- owns: notes/').replace(/- core-dev \(builder\).*\n/, '');
  const s = await quest({ text }).approve();
  assert.deepEqual(s.plan().building, []);
  await s.add('check');
  await s.add('judge', JUDGE);
  const head = s.git('rev-parse', 'HEAD');
  const yes = { answers: [{ n: 1, answer: 'yes', seen: 'I read the answer' }] };
  await s.verify(head, yes, 'whole quest');
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /@check built this/, 'whoever gave the answer does not judge it');
  await s.post('judge', `VERIFIED ${head} whole quest`, { proofs: [PASS], touches: ['none'], ...yes });
  await s.call('swarm_report', { text: 'The answer.' });
  const report = s.posts().at(-1).text;
  assert.match(report, /Level: Quick/);
  assert.equal(needsYou(report), '## Needs you\n- Nothing.');
  await s.srv.personPost(s.id, 'go on');
  s.commit({ 'src/x.js': 'fs.writeFileSync(f, x);\n' });
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /Strict/, 'something changed after all');
  const t = await quest().approve();
  await t.add('check');
  await t.verify(t.git('rev-parse', 'HEAD'));
  assert.match(await t.report(), /Level: Quick/, 'whoever owns it, a step that changed no files built nothing');
});

test('quest: a step that changed no files built nothing, whoever owns it, and the report says so', async () => {
  const text = QUEST.replace('owner: core-dev', 'owner: finder').replace('core-dev (builder)', 'finder (researcher)');
  const s = await quest({ text }).approve();
  await s.add('check');
  await assert.rejects(s.report(), /no result by a tester/, 'git cannot tell "not yet" from "nothing to build", so a tester looks first');
  await s.verify(s.git('rev-parse', 'HEAD'));
  await assert.rejects(s.call('swarm_report', { text: 'x' }), (e) => /runs at Quick/.test(e.message) && !/nearby/.test(e.message));
  const report = await s.report();
  assert.match(report, /Level: Quick[^]*Not proven:[^]*Step 1 \(core\): it changed no files that git can see/);
  assert.doesNotMatch(report, /failed before the change|the tests nearby/, 'nobody has to make those up');
  // Beside a step that did build, and where git cannot see the files of a step.
  const two = await quest({ text: text.replace('## Done when', '### Step 2: panel\n- owner: ui\n- owns: src/panel/\n- done: x\n\n## Done when').replace('- check (', '- ui (builder): claude opus high, because it builds\n- check (') }).approve();
  await two.add('check');
  const c = two.commit({ 'src/panel/a.js': '1' });
  for (const step of [1, 2]) await two.verify(c, {}, `step ${step}`);
  const both = await two.report();
  assert.match(both, /Step 1 \(core\): it changed no files[^]*Step 2 \(panel\): no test was shown that failed/);
  assert.match(both, /the tests nearby/i);
});

/** A quest in a folder without git, with a repository `app` in it. */
async function above(owns) {
  const s = quest({ text: QUEST.replace('src/core/', owns) });
  fs.rmSync(path.join(s.cwd, '.git'), { recursive: true });
  const app = otherRepo(s, 'repo/app');
  await s.approve();
  await s.add('check');
  return { s, app };
}

const YES = { proofs: [PASS], touches: ['none'], answers: [{ n: 1, answer: 'yes', seen: 'I opened the list' }] };

for (const owns of ['app/db/', 'app/']) test(`quest: in a folder above the repositories, the ones the plan names are read, tested and no others (${owns})`, async () => {
  const { s, app } = await above(owns);
  const other = otherRepo(s, 'repo/other');
  await s.add('judge', JUDGE);
  await s.add('core-dev');
  const pass = async (c) => { await s.verify(c); await s.post('judge', `VERIFIED ${c} whole quest`, YES); return s.call('swarm_report', { text: 'x' }).then(() => s.posts().at(-1).text); };
  let text = await pass(app.commit({ 'db/a.txt': 'x\n' }));
  assert.match(text, /Level: Quick/);
  await s.srv.personPost(s.id, 'go on');
  other.commit({ 'db/1.sql': 'drop table users;\n' });
  text = await s.call('swarm_report', { text: 'x' }).then(() => s.posts().at(-1).text);
  assert.match(text, /Level: Quick/, 'somebody else works there');
  assert.equal(/Changes read for the level: (.*)/.exec(text)[1].includes(other.dir), false);
  assert.match(text, /A change in any other repository is not seen/);
  await s.srv.personPost(s.id, 'go on');
  const late = app.commit({ 'db/1.sql': 'drop table users;\n' });
  await assert.rejects(s.report(), /step 1 \(core\)[^\n]*older code: db\/1\.sql changed since/);
  await s.verify(late);
  text = await s.report();
  assert.match(text, /Level: Strict[^\n]*db\/1\.sql/);
  assert.match(needsYou(text), /finish line was not checked on the final code[^]*Skipped: everything again/, 'the whole and the judge are held against the same repository');
});

test('quest: a plan that owns a folder above the repositories says which, and one without any passes as a folder without git', async () => {
  const s = quest({ text: QUEST.replace('src/core/', './') });
  fs.rmSync(path.join(s.cwd, '.git'), { recursive: true });
  for (const name of ['app', 'other', 'group/deep']) otherRepo(s, `repo/${name}`);
  await s.start();
  assert.match(await s.failures(), /Step 1 \(core\) owns \.\/, a folder without git with repositories in it: say which one: app\/, other\/$/m);
  s.write(QUEST.replace('src/core/', 'app/, group/'));
  assert.match(await s.failures(), /owns group\/[^\n]*say which one: group\/deep\//);
  for (const owns of ['app/', 'app/db/, notes/', 'not/there/yet/']) { s.write(QUEST.replace('src/core/', owns)); assert.equal(await s.failures(), '', owns); }
  // Two levels down is not looked for, so the report claims nothing about it.
  fs.rmSync(path.join(s.cwd, 'app'), { recursive: true });
  fs.rmSync(path.join(s.cwd, 'other'), { recursive: true });
  s.write(QUEST.replace('src/core/', './'));
  assert.equal(await s.failures(), '');
  await s.srv.approve(s.id);
  await s.add('check');
  await s.post('check', 'VERIFIED step 1', { proofs: [PASS], touches: ['none'] });
  const text = await s.report();
  assert.match(needsYou(text), /no repository was found for these files, so this result was not checked/);
  assert.doesNotMatch(text, /has no git|is no git|lie in a git/);
  const inside = await quest({ text: QUEST.replace('src/core/', './') }).start();
  otherRepo(inside, 'repo/vendor');
  assert.equal(await inside.failures(), '', 'a folder with git is the repository');
});

test('quest: a commit a builder made in a repository the plan does not name is told as not tested, and asks for nothing more', async () => {
  const s = quest();
  const other = otherRepo(s);
  await s.approve();
  await s.add('check');
  await s.add('core-dev');
  const base = other.head();
  updateMembers(s.appHome, s.id, (m) => { m.members['core-two'] = { ...m.members['core-dev'], name: 'core-two', terminal: 't99', workspace: 'worktree', repoRoot: other.dir, worktreePath: other.dir, branch: 'main', baseSha: base }; });
  await s.verify(s.commit({ 'src/core/a.js': '1' }));
  assert.doesNotMatch(await s.report(), /Not tested/, 'nothing was committed there');
  await s.srv.personPost(s.id, 'go on');
  const c = other.commit({ 'db/1.sql': 'drop table users;\n' });
  await assert.rejects(s.verify(c, {}, 'whole quest'), /Test it there and name a commit of that one/, 'nor does a test there count');
  const line = (text) => needsYou(text).split('\n').filter((l) => l.includes('Not tested'));
  let text = await s.report();
  assert.deepEqual(line(text), [`- Not tested: @core-two has commit ${c.slice(0, 7)} in ${other.dir}, a repository the plan does not name.`]);
  assert.match(text, /Level: Quick/);
  // The same from a post.
  await s.srv.personPost(s.id, 'go on');
  updateMembers(s.appHome, s.id, (m) => { m.members['core-two'].baseSha = c; });
  await s.post('core-dev', 'I also changed the other one', { proofs: [{ ...PASS, commit: c }] });
  assert.match(line(await s.report()).join(), new RegExp(`@core-dev has commit ${c.slice(0, 7)} in ${other.dir}`));
});

test('quest: git that is silent about the folder the quest runs in is told, also when the steps own files elsewhere', async () => {
  const s = quest({ text: QUEST.replace('src/core/', '../other/db/') });
  const other = otherRepo(s);
  await s.approve();
  await s.add('check');
  await s.verify(other.commit({ 'db/a.txt': '1' }));
  s.gitFails = (args) => args[1] === s.cwd;
  await assert.rejects(s.report(), /git did not answer/);
  assert.match(await s.report(), /Level: Strict[^\n]*could not be read/);
});

test('quest: two commits in one post are one line for the step, each run and each point', async () => {
  const { s, both } = await twoRepos();
  const text = both.text;
  const works = text.slice(text.indexOf('Works, with its proof:'), text.indexOf('Not proven:')).split('\n');
  for (const [name, start] of [['step', '- Step 1'], ['run', '- Everything again'], ['point', '- Point 1']]) {
    const mine = works.filter((l) => l.startsWith(start));
    assert.equal(mine.length, 1, `${name}: ${works.join('\n')}`);
    for (const c of both.commits) assert.ok(mine[0].includes(c.slice(0, 7)), mine[0]);
  }
  assert.ok(s);
});

/** One post by each for both repositories. */
async function twoRepos() {
  const s = quest({ text: QUEST.replace('src/core/', 'src/core/, ../other/db/') });
  const other = otherRepo(s);
  await s.approve();
  await s.add('check');
  await s.add('judge', JUDGE);
  const commits = [s.commit({ 'src/core/a.js': '1' }), other.commit({ 'db/a.txt': '1' })];
  await s.post('check', `VERIFIED ${commits.join(', ')} step 1`, { proofs: [PASS], touches: ['none'] });
  await s.post('judge', `VERIFIED ${commits.join(', ')} whole quest`, YES);
  await s.call('swarm_report', { text: 'x' });
  return { s, both: { commits, text: s.posts().at(-1).text } };
}

test('quest: "approved under the old rules" stands only in the report of a quest the person approved', async () => {
  const s = quest();
  s.id = (await s.srv.callTool('swarm_plan', { title: 'Q', cwd: s.cwd, coordinator_terminal: 't1', plan_file: s.planFile, approval: false })).swarmId;
  await s.call('swarm_report', { text: 'Built.' });
  assert.equal(s.posts().at(-1).text, 'Built.');
});

test('quest: a step whose files git cannot see is not taken for one that changed nothing', async () => {
  const s = quest({ text: QUEST.replace('src/core/', 'app/db/, notes/') });
  fs.rmSync(path.join(s.cwd, '.git'), { recursive: true });
  const app = otherRepo(s, 'repo/app');
  await s.approve();
  await s.add('check');
  await s.verify(app.head());
  const text = await s.report();
  assert.match(text, /Level: Standard. Why: the list of changed files is empty/);
  assert.ok(/Changes read for the level: (.*)/.exec(text)[1].includes(app.dir), 'the plan names it, so the report does too');
  assert.doesNotMatch(text, /changed no files/, 'nobody can see that');
});

test('quest: a report sent before anything is built raises no level', async () => {
  for (const git of [true, false]) {
    const s = await quest({ git }).approve();
    await s.add('check');
    await assert.rejects(s.report(), /no result by a tester/);
    assert.deepEqual([s.plan().proofLevel, s.plan().proofRise], ['Quick', undefined]);
    if (!git) continue;
    await s.verify(s.commit({ 'src/core/a.js': 'export const ok = () => true;\n' }));
    const text = await s.report();
    assert.match(text, /Level: Quick/);
    assert.doesNotMatch(text, /It rose/);
  }
});

test('level: which calls and files are about saved data', () => {
  const file = (path, ...lines) => ({ path, adds: lines.length, dels: 0, diff: `diff --git a/${path} b/${path}\n@@ -0,0 +1,9 @@\n${lines.map((l) => `+${l}`).join('\n')}\n` });
  const levelOf = (...files) => proofLevel({ plan: { level: 'Quick', touches: [] }, approved: true, change: { files, touches: [], gated: [] } }).level;
  for (const line of ['await this.userRepository.delete(id);', 'orderRepository.update(x)', 'repo.delete(1)', 'dbClient.update(x)', 'prisma.user.update(x)', "client.from('users').update(x)", 'await client.user.updateMany(x)', 'client.db(a).collection(b).updateOne(x)', 'client.updateOne(x)', 'users.updateMany(x)', 'users.deleteMany(x)']) assert.equal(levelOf(file('src/a.ts', line)), 'Strict', line);
  for (const line of ['client.update(x)', 'httpClient.update(x)', 'apiClient.delete(x)', 'queryClient.update(x)', 'report.update(x)']) assert.equal(levelOf(file('src/a.ts', line)), 'Quick', line);
  for (const from of ["import { Client } from 'pg';", "const { MongoClient } = require('mongodb');", "import { PrismaClient } from '@prisma/client';"]) assert.equal(levelOf(file('src/a.ts', from, 'await client.update(x);')), 'Strict', from);
  for (const name of ['.env.example', 'app/.env.sample', '.env.local.template']) assert.equal(levelOf(file(name, 'PORT=1')), 'Quick', name);
  for (const name of ['.env', 'app/.env.local', '.env.production', '.env.example.local']) assert.equal(levelOf(file(name, 'PORT=1')), 'Strict', name);
});

/** Another repository beside the quest's own, with one commit from before the quest. */
function otherRepo(s, name = 'other') {
  const dir = path.join(s.tmp, name);
  let date = { GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' };
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', env: { ...process.env, ...date } }).trim();
  fs.mkdirSync(path.join(dir, 'db'), { recursive: true });
  git('init', '-q', '-b', 'main');
  const commit = (files) => { for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), body); git('add', '-A'); git('commit', '-qm', 'c'); return git('rev-parse', 'HEAD'); };
  commit({ r: '1' });
  date = {};
  return { dir, commit, head: () => git('rev-parse', 'HEAD') };
}

test('quest: the report names the repositories it read, also one only the plan names, and one it cannot find is Strict', async () => {
  const text = QUEST.replace('src/core/', 'src/core/, ../other/db/');
  const run = async (before, after) => {
    const s = quest({ text });
    const o = before?.(s);
    await s.approve();
    await s.add('core-dev');
    await s.add('check');
    const there = after?.(o) ?? o?.head();
    await s.verify(s.commit({ 'src/core/a.js': '1' }));
    if (there) await s.verify(there);
    return { s, o, report: await s.report() };
  };
  const { s, o, report } = await run(otherRepo, (o) => o.commit({ 'db/1.txt': 'x\n', 'db/1.sql': 'drop table users;\n' }));
  assert.match(report, /Level: Strict[^\n]*db\/1\.sql/);
  const read = /Changes read for the level: (.*)/.exec(report)[1];
  assert.ok(read.includes(s.cwd) && read.includes(o.dir), read);
  assert.match(report, /relies on what the plan and the testers said/);
  assert.match((await run(otherRepo)).report, /Level: Quick/, 'found, and nothing changed there');
  // A tester names the commit it really tested, also when that is in a repository only the plan names.
  const t = quest({ text });
  const there = otherRepo(t);
  await t.approve();
  await t.add('check');
  const c = there.commit({ 'db/1.txt': 'x\n' });
  await t.verify(c);
  assert.deepEqual([t.posts().at(-1).verdict.commit, t.posts().at(-1).verdict.repo], [c, there.dir]);
  await assert.rejects(t.verify('abcdef1234'), /git does not know the commit/);
  await assert.rejects(t.report(), (e) => e.message.includes(`step 1 (core) in ${t.cwd}: no result by a tester`));
  const here = t.git('rev-parse', 'HEAD');
  await t.verify(here);
  const both = await t.report();
  for (const commit of [c, here]) assert.match(both, new RegExp(`- Step 1 \\(core\\): [^\\n]*${commit.slice(0, 7)}`), 'the proof of each');
  there.commit({ 'db/1.txt': 'y\n' });
  await t.srv.personPost(t.id, 'go on');
  await assert.rejects(t.report(), /older code: db\/1\.txt changed since/);
  const lost = await run();
  assert.match(lost.report, /Level: Strict[^\n]*\.\.\/other\/db\/? could not be read[^]*Not found or not readable[^\n]*\.\.\/other\/db/);
});

test('quest: a commit on a worker\'s branch from before the approval counts as changed', async () => {
  const s = await quest().approve();
  await s.add('check');
  const base = s.git('rev-parse', 'HEAD');
  s.commit({ 'src/core/a.js': 'fs.writeFileSync(f, x);\n' }, '2020-02-01T00:00:00Z');
  s.edit((p) => { p.start.sha = s.git('rev-parse', 'HEAD'); });
  const file = path.join(s.appHome, 'data/herdr-swarm', s.id, 'approved.json');
  if (fs.existsSync(file)) { const kept = JSON.parse(fs.readFileSync(file, 'utf8')); kept.start.sha = s.git('rev-parse', 'HEAD'); fs.writeFileSync(file, JSON.stringify(kept)); }
  await s.verify(s.commit({ 'src/core/b.js': 'let a;\n' }));
  assert.match(await s.report(), /Level: Quick/);
  await s.srv.personPost(s.id, 'go on');
  updateMembers(s.appHome, s.id, (m) => { m.members['core-old'] = { name: 'core-old', status: 'killed', workspace: 'worktree', repoRoot: s.cwd, baseSha: base }; });
  assert.match(await s.report(), /Level: Strict[^\n]*a\.js/);
});

test('quest: a log can be named the way the brief does, and pressing Approve waits for git only briefly', async () => {
  const s = await quest().start();
  assert.equal(await s.failures(), '');
  s.waited = [];
  await s.srv.approve(s.id);
  assert.ok(s.waited.length >= 2 && s.waited.reduce((a, b) => a + b, 0) <= 10000, `git may take ${s.waited} ms, and the button gives up at 30 s`);
  await s.add('check');
  const c = s.commit({ 'src/core/a.js': '1' });
  const logs = path.join(s.appHome, 'data/herdr-swarm', s.id, 'logs');
  fs.writeFileSync(path.join(logs, 'check.log'), '12 pass\n');
  for (const log of ['logs/check.log', './logs/check.log', 'check.log', path.join(logs, 'check.log')]) await s.verify(c, { proofs: [{ ...PASS, output: undefined, log }] });
  await assert.rejects(s.verify(c, { proofs: [{ ...PASS, output: undefined, log: 'logs/../../board.jsonl' }] }), /not found/);
});

test('quest: the level follows the real change, the tester and the plan, and never comes down', async () => {
  const levelFor = async (files, args = {}) => {
    const s = await quest().approve();
    await s.add('check');
    await s.verify(s.commit(files), args);
    const text = await s.report();
    return [/Level: (\w+)/.exec(text)[1], s.plan().proofLevel];
  };
  assert.deepEqual(await levelFor({ 'src/core/a.js': 'let a;\n' }), ['Quick', 'Quick']);
  assert.deepEqual(await levelFor({ 'src/core/a.js': 'let a;\n' }, { touches: ['saved data'] }), ['Strict', 'Strict'], 'the tester says so');
  assert.deepEqual(await levelFor({ 'src/core/a.js': 'let a;\n' }, { gated: ['two approvals never both win'] }), ['Strict', 'Strict']);
  assert.deepEqual(await levelFor({ 'src/core/a.js': 'fs.writeFileSync(f, x);\n' }), ['Strict', 'Strict'], 'the change says so');
  assert.deepEqual(await levelFor({ 'src/core/a.js': 'let a;\n'.repeat(50) }), ['Standard', 'Standard']);

  const s = await quest().approve();
  await s.add('check');
  s.commit({ 'src/core/a.js': 'fs.writeFileSync(f, x);\n' });
  await s.verify(s.commit({ 'src/core/b.js': 'let a;\n' }));
  await assert.rejects(s.report({ skipped: SKIPPED.filter((x) => x.check !== 'security') }), /Strict[^]*security review/);
  await s.report();
  await s.srv.personPost(s.id, 'go on');
  await s.verify(s.commit({ 'src/core/a.js': 'let a;\n' }));
  assert.match(await s.report(), /Level: Strict/, 'once Strict, always Strict');
  s.write(QUEST.replace('Level: Quick', 'Level: Quick, really'));
  assert.equal(s.plan().proof.level, 'Quick', 'the file is not read again');
});

test('quest: a level that rose stays, also when that report is refused, and the report says from what and why', async () => {
  const s = await quest().approve();
  await s.add('check');
  await s.verify(s.commit({ 'src/core/a.js': 'fs.writeFileSync(f, x);\n' }));
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /Strict/);
  assert.equal(s.plan().proofLevel, 'Strict');
  await s.verify(s.commit({ 'src/core/a.js': 'saveJson(f, x);\n' }));
  const text = await s.report();
  assert.match(text, /Level: Strict[^\n]*\n[^\n]*rose from Quick[^\n]*src\/core\/a\.js has changed lines about saved data/);
  // Also when a missing test result is what stops the report.
  const t = await quest().approve();
  t.commit({ 'src/core/a.js': 'fs.writeFileSync(f, x);\n' });
  await assert.rejects(t.report(), /tester/);
  assert.equal(t.plan().proofLevel, 'Strict');
  const u = await quest().approve();
  await u.add('check');
  await u.verify(u.commit({ 'src/core/a.js': '1' }));
  assert.doesNotMatch(await u.report(), /rose from/);
});

test('quest: a git that fails once makes that report Strict and the next one not', async () => {
  for (const flag of ['--numstat', '-p']) {
    const s = await quest().approve();
    await s.add('check');
    await s.verify(s.commit({ 'src/core/a.js': '1' }));
    s.gitFails = (args) => args.includes(flag);
    assert.match(await s.report(), /Level: Strict[^\n]*could not be read/, flag);
    assert.equal(s.plan().proofLevel, 'Quick', flag);
    s.gitFails = null;
    await s.srv.personPost(s.id, 'go on');
    assert.match(await s.report(), /Level: Quick/, flag);
  }
});

test('quest: the judge\'s points cannot change after the approval', async () => {
  const s = await quest().approve();
  await s.add('check');
  await s.verify(s.commit({ 'src/core/a.js': '1' }));
  s.write(QUEST.replace('every quest', 'some quests'));
  await assert.rejects(s.report(), /"## Eval"[^]*point 1 was "The list shows every quest."/);
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, `${QUEST}2. One more.\n`);
  await assert.rejects(s.call('swarm_plan', { title: 'Q', plan_file: other }), /point 2/);
  s.write(QUEST);
  await s.report();
});

test('quest: a formal model counts only for a rule the approved plan names', async () => {
  const model = (rule) => ({ proofs: [{ ...PASS, check: 'model', rule }] });
  const none = await quest().approve();
  await none.add('check');
  assert.doesNotMatch(none.sent.join('\n'), /TLA|Alloy|Lean/, 'no brief asks for one');
  const c = none.commit({ 'src/core/a.js': '1' });
  await assert.rejects(none.verify(c, model('two approvals never both win')), /approved plan/);
  await none.verify(c, { gated: ['two approvals never both win'] });
  assert.match(await none.report(), /Level: Strict[^]*No formal model: Warden would normally ask/);
  const s = await quest({ text: withProof('Level: Strict', 'Touches: same time', `Formal: ${FORMAL}`) }).approve();
  await s.add('check');
  const d = s.commit({ 'src/core/a.js': '1' });
  await assert.rejects(s.verify(d, model('another rule')), /approved plan/);
  await s.verify(d, model('Two approvals never both win'));
  assert.match(await s.report(), /Level: Formal[^]*A formal model of "two approvals never both win"/);
});

test('quest: proofs come only from the sender\'s own terminal, and only on a quest whose approved plan has them', async () => {
  const s = await quest().approve();
  await s.add('core-dev');
  await s.add('check');
  const c = s.commit({ 'src/core/a.js': '1' });
  const as = (terminal, from) => s.make(terminal).callTool('swarm_post', { swarm_id: s.id, from, text: 'x', proofs: [{ ...PASS, commit: c }] });
  await assert.rejects(as(s.members()['core-dev'].terminal, 'check'), /only @check/i);
  await assert.rejects(as(s.members().check.terminal, 'coordinator'), /only @coordinator/i);
  await as('t1', 'coordinator');
  assert.equal(s.posts().at(-1).evidence.proofs[0].by, 'coordinator');
  const bare = (terminal) => s.make(terminal).callTool('swarm_post', { swarm_id: s.id, from: 'check', text: `NOT VERIFIED ${c} step 1`, kind: 'done' });
  await assert.rejects(bare(s.members()['core-dev'].terminal), /only @check gives its own test result/, 'also a result without proofs');
  await bare(s.members().check.terminal);
  // Approved before these rules, or older than all of them: everything as it was.
  for (const drop of [['proof', 'proofLevel'], ['proof', 'proofLevel', 'rules']]) {
    const old = await quest().approve();
    old.edit((p) => { for (const k of drop) delete p[k]; });
    await old.add('check');
    const e = old.commit({ 'src/core/a.js': '1' });
    await assert.rejects(old.verify(e), /without proofs/);
    await old.post('check', `VERIFIED ${e} step 1`);
    old.write(QUEST.replace('every quest', 'some quests'));
    await old.call('swarm_report', { text: 'Built.' });
    assert.doesNotMatch(old.posts().at(-1).text, /How it was proven/);
  }
});

test('quest: without git, and with a stopped quest, the report still goes out and says so', async () => {
  const s = await quest({ git: false }).approve();
  await s.add('check');
  for (const proofs of [[], [{ ...PASS, command: '' }], [{ ...PASS, output: undefined }], [{ ...PASS, exit: 1 }]]) await assert.rejects(s.verify('1234567', { proofs }), /does not count/, 'command and output are needed there too');
  await s.post('check', 'the tests nearby', { kind: 'review', proofs: [{ ...PASS, check: 'nearby' }] });
  await s.verify('1234567');
  const text = await s.report({ skipped: SKIPPED.filter((x) => x.check !== 'nearby') });
  assert.match(text, /Level: Standard[^]*Step 1 \(core\): `npm test` gave "5 pass, 0 fail"[^]*The tests nearby, the suite: `npm test` gave "5 pass, 0 fail" on no commit[^]*Not proven:[^]*No commit: no repository was found/);
  const t = await quest().approve();
  await t.call('swarm_decide', { kind: 'stopped', step: 'whole', why: 'the idea does not work', what: 'a new plan' });
  await t.call('swarm_report', { text: 'x' });
  assert.match(t.posts().at(-1).text, /Stopped[^]*Not proven:[^]*Step 1 \(core\)/);
});

test('quest: git that does not answer is not the same as a folder without git', async () => {
  const s = await quest().approve();
  await s.add('check');
  await s.verify(s.commit({ 'src/core/a.js': '1' }));
  s.gitDown = true;
  await assert.rejects(s.post('check', 'VERIFIED 1234567 step 1', { proofs: [{ ...PASS, commit: 'not a commit' }], touches: ['none'] }), /no commit: give the hash/);
  await assert.rejects(s.report(), /git did not answer/);
  const text = await s.report();
  assert.match(needsYou(text), /^## Needs you\n- Git did not answer, also at the second try\./);
  assert.match(text, /- final commit: not known, git did not answer\n/);
  assert.doesNotMatch(text, /no repository was found|Works, with its proof:\n- Step/);
});

const needsYou = (text) => text.slice(0, text.indexOf('\n\n## Finish line'));
const skips = (s) => s.posts().filter((p) => p.kind === 'decision' && p.text.startsWith('Decided: Reported at'));
const JUDGE = { role: 'verifier', provider: 'claude', model: 'opus', effort: 'high', reason: 'the eval' };

test('quest: the report opens with what failed, what the judge did not say yes to, what was skipped and how much ran', async () => {
  const s = await quest({ text: withProof('Level: Strict', 'Touches: saved data') + '2. A stopped quest says why.\n3. It opens fast.\n' }).approve();
  await s.add('check');
  await s.add('judge', JUDGE);
  const c = s.commit({ 'src/core/a.js': '1' });
  await s.verify(c);
  await s.post('check', 'x', { kind: 'review', proofs: [{ command: 'git diff HEAD~1', output: 'FOUND: passwords in clear text', exit: 1, commit: c, check: 'security' }, { ...PASS, check: 'edges', commit: c }] });
  await s.post('judge', 'the eval', { kind: 'review', answers: [{ n: 1, answer: 'no', seen: 'the list shows nothing', commit: c }, { n: 2, answer: 'unclear', seen: 'no stopped quest to look at', commit: c }] });
  await assert.rejects(s.report({ skipped: SKIPPED.filter((x) => x.check !== 'eval') }), /\(eval\)[^\n]*point 3 has no answer/, 'a point nobody answered needs a reason');
  const text = await s.report({ skipped: SKIPPED.map((x) => ({ ...x, why: `because ${x.check}` })) });
  const top = needsYou(text);
  assert.match(top, /^## Needs you\n- 2 of the 9 checks that Strict asks for passed/, 'the short answer first; the tester\'s own run is the tests nearby');
  assert.match(top, /- Failed: a security review\.[^\n]*FOUND: passwords in clear text[^\n]*because security/);
  assert.match(top, /- The judge: point 1 \("The list shows every quest."\): no. the list shows nothing/);
  assert.match(top, /- The judge: point 2 \([^\n]*unclear. no stopped quest/);
  assert.match(top, /- The judge: point 3 has no answer. Why: because eval/);
  for (const [check, name] of [['review', 'a fresh reviewer'], ['app', 'the real app'], ['stress', 'stress tests']]) assert.match(top, new RegExp(`- Skipped: ${name}[^\\n]*because ${check}`));
  assert.doesNotMatch(top, /Skipped: (edge cases|a security review)|Nothing/);
  const lines = text.split('\n').filter((l) => /^ *- (?!Nothing)/.test(l));
  assert.deepEqual(lines.filter((l, i) => lines.indexOf(l) !== i), [], 'no line is there twice');
  const notProven = text.slice(text.indexOf('Not proven:'));
  assert.doesNotMatch(notProven.slice(0, notProven.indexOf('\n\n')), /Failed:|Skipped:|Not run:|point \d/);
  assert.match(notProven, /^Not proven:\n[^]*"Needs you"/, 'and it does not look as if there was nothing');
  const made = skips(s);
  assert.equal(made.length, 1);
  assert.match(made[0].text, /stress tests[^]*because stress/);
  assert.match(text, /\n  - a fresh reviewer: because review\n/);
  assert.match(text, /## Decided for you\n[^]*- #\d+ Reported at Strict without 8 of its checks\. Why, for each:\n(  - [^\n]+\n){8}  Evidence: [^\n]*Undo: [^\n]*/);
});

test('quest: a quest without a judge needs a reason, a skip is written down once, and nothing needs the person when all of it ran', async () => {
  const s = await quest().approve();
  await s.add('check');
  const c = s.commit({ 'src/core/a.js': '1' });
  await s.verify(c);
  await assert.rejects(s.report({ skipped: SKIPPED.filter((x) => x.check !== 'eval') }), /\(eval\)[^\n]*point 1 has no answer/);
  assert.equal(skips(s).length, 0, 'a refused report decides nothing');
  assert.match(needsYou(await s.report()), /- The judge: point 1 has no answer. Why: made-up quest/);
  await s.srv.personPost(s.id, 'go on');
  await s.report();
  assert.equal(skips(s).length, 1, 'the same skips again are no new decision');
  await s.srv.personPost(s.id, 'go on');
  await s.verify(c, { answers: [{ n: 1, answer: 'yes', seen: 'I opened the list' }] }, 'whole quest');
  const text = await s.call('swarm_report', { text: 'Built.' }).then(() => s.posts().at(-1).text);
  assert.equal(needsYou(text), '## Needs you\n- Nothing.');
  await assert.rejects(s.post('check', 'x', { kind: 'review', proofs: [{ ...PASS, check: 'eval', commit: c }] }), /eval/, 'a run is not a judge');
});

test('quest: an older session cannot take the proof plan, the level or the start away, and a raised level stays raised', async () => {
  const s = await quest().approve();
  await s.add('check');
  await s.verify(s.commit({ 'src/core/a.js': 'let a;\n' }), { touches: ['saved data'] });
  await s.report();
  const { proof, start } = s.plan();
  const file = path.join(s.appHome, 'data/herdr-swarm', s.id, 'plan.json');
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of ['proof', 'start']) delete old[k];
  fs.writeFileSync(file, JSON.stringify({ ...old, proofLevel: 'Quick' }));
  assert.deepEqual([s.plan().proof, s.plan().start, s.plan().proofLevel], [proof, start, 'Strict']);
  assert.match(s.plan().putBack.text, /proof and judging points, proof level, commit at the approval/);
});

/** A quest whose step owns files in its own repository and in another, both changed since the approval, with a tester and a judge. */
async function inTwo(owns = 'src/core/, ../other/db/') {
  const s = quest({ text: QUEST.replace('src/core/', owns) });
  const other = otherRepo(s);
  await s.approve();
  await s.add('check');
  await s.add('judge', JUDGE);
  const yes = { answers: [{ n: 1, answer: 'yes', seen: 'saw it' }] };
  return { s, other, yes, a: s.commit({ 'src/core/a.js': 'export const ok = () => true;\n' }), b: other.commit({ 'db/r': '2' }), judge: (commits, more = yes) => s.post('judge', `VERIFIED ${commits} whole quest`, { proofs: [PASS], touches: ['none'], ...more }) };
}
const without = (...checks) => SKIPPED.filter((x) => !checks.includes(x.check));

test('quest: a whole-quest result, a final run and an answer in one repository say nothing about the other', async () => {
  const { s, other, a, b, judge, yes } = await inTwo();
  await assert.rejects(s.verify(b).then(() => judge(b)).then(() => s.report({ skipped: [] })), new RegExp(`step 1 \\(core\\) in ${s.cwd}: no result by a tester`));
  await s.verify(a);
  const open = without('final', 'eval');
  await assert.rejects(s.report({ skipped: open }), (e) => e.message.includes(`Nothing counts for ${s.cwd}, where nobody ran it`) && e.message.includes(`point 1 has no answer for ${s.cwd}`));
  const text = await s.report();
  assert.match(needsYou(text), new RegExp(`finish line was not checked on the final code: nobody tested it at a commit of ${s.cwd}`));
  assert.match(text, new RegExp(`- whole quest in ${s.cwd}: nobody tested it[^\\n]*\\n- whole quest in ${other.dir}: VERIFIED at ${b.slice(0, 7)}`));
  await s.srv.personPost(s.id, 'go on');

  // One post for both, one commit of each.
  await judge(`${a}, ${b}`);
  assert.deepEqual([s.posts().at(-1).verdict.repo, s.posts().at(-1).verdict.also], [s.cwd, [{ commit: b, repo: other.dir }]]);
  const both = await s.report({ skipped: open });
  assert.doesNotMatch(needsYou(both), /finish line|Skipped: everything again|judge/);
  for (const c of [a, b]) assert.match(both, new RegExp(`Everything again on the final commit[^\\n]*on ${c.slice(0, 7)}`));
  await s.srv.personPost(s.id, 'go on');

  // What changes later makes only that part old, whichever of the two it is.
  const a2 = s.commit({ 'src/core/a.js': 'throw new Error("broken");\n' });
  await assert.rejects(s.report({ skipped: [] }), /older code: src\/core\/a\.js changed since/);
  await s.verify(a2);
  await assert.rejects(s.report({ skipped: open }), (e) => e.message.includes(`Nothing counts for ${s.cwd}: it ran on ${a.slice(0, 7)}, and src/core/a.js changed since: run it again on ${a2.slice(0, 7)}`) && e.message.includes(`point 1 does not count for ${s.cwd}`) && !e.message.includes(other.dir));
  await judge(a2);
  await s.report({ skipped: open });
  await s.srv.personPost(s.id, 'go on');
  await s.verify(other.commit({ 'db/r': '3' }));
  await assert.rejects(s.report({ skipped: open }), (e) => e.message.includes(`Nothing counts for ${other.dir}: it ran on ${b.slice(0, 7)}, and db/r changed since`) && !e.message.includes(`counts for ${s.cwd}`));
  await assert.rejects(judge(`${a2}, ${a}`), /names two commits of/);
  const proofs = [{ ...PASS, commit: a2 }];
  await assert.rejects(judge(`${a2}, ${other.head()}`, { ...yes, proofs }), new RegExp(`no proof ran on ${other.head().slice(0, 7)}`));
});

test('quest: a repository that changed since the approval is part of the whole quest, also when no step owns a file in it', async () => {
  const { s, other, b, judge } = await inTwo('../other/db/');
  await s.verify(b);
  assert.match((await s.report({ skipped: SKIPPED })), new RegExp(`- final commit: [^\\n]*${s.cwd}?`));
  await s.srv.personPost(s.id, 'go on');
  await judge(b);
  await assert.rejects(s.report({ skipped: without('final', 'eval') }), (e) => e.message.includes(`Nothing counts for ${s.cwd}`));
  await judge(`${s.git('rev-parse', 'HEAD')}, ${b}`);
  assert.doesNotMatch(needsYou(await s.report({ skipped: without('final', 'eval') })), /finish line|judge/);
  await s.srv.personPost(s.id, 'go on');
  const no = { answers: [{ n: 1, answer: 'no', seen: 'it is blank' }] };
  await s.post('judge', `NOT VERIFIED ${b} whole quest`, { kind: 'review', ...no });
  await s.post('judge', `VERIFIED ${s.git('rev-parse', 'HEAD')} whole quest`, { proofs: [PASS], touches: ['none'], answers: [{ n: 1, answer: 'yes', seen: 'saw it' }] });
  await assert.rejects(s.report(), new RegExp(`whole quest: NOT VERIFIED at ${b.slice(0, 7)}`), 'a pass in one takes no "no" back in the other');
});

test('quest: a step covered by a test of the whole says so with its proof', async () => {
  const s = await quest().approve();
  await s.add('check');
  await s.verify(s.commit({ 'src/core/a.js': '1' }));
  const c = s.commit({ 'src/core/a.js': '2' });
  await s.verify(c, {}, 'whole quest');
  assert.match(await s.report(), new RegExp(`- Step 1 \\(core, tested again only with the whole quest\\): .npm test. gave "5 pass, 0 fail" on ${c.slice(0, 7)}`));
});

test('diff: each file gets its own changed lines, names with spaces and renames too, and a mismatch gives none', () => {
  const s = quest();
  const a = s.commit({ 'old name.js': 'let a;\n'.repeat(9), 'b.js': '1\n' });
  s.git('mv', 'old name.js', 'new name.js');
  const b = s.commit({ 'new name.js': 'let a;\n'.repeat(9) + 'x\n', 'b.js': 'diff --git a/x b/x\n', 'å.bin': '\0\x01' });
  const [stat, patch] = [['--numstat', '-z'], ['-p']].map((o) => execFileSync('git', ['-C', s.cwd, 'diff', '-M', ...o, a, b], { encoding: 'utf8' }));
  const files = readDiff(stat, patch);
  assert.deepEqual(files.map((f) => [f.from, f.path, f.adds, f.dels]), [[undefined, 'b.js', 1, 1], ['old name.js', 'new name.js', 1, 0], [undefined, 'å.bin', null, null]]);
  assert.match(files[1].diff, /^diff --git[^]*\+x\n$/);
  const cut = readDiff(stat, patch.slice(0, 40));
  assert.ok(cut.every((f) => f.diff === undefined));
  assert.equal(levelOf({ change: { files: cut } }), 'Strict', 'lines nobody could read');
  assert.equal(levelOf({ change: { files: [files[2]] } }), 'Strict', 'a file with hidden lines');
  assert.deepEqual(readDiff('', ''), []);
});

test('quest: a check whose proof is old, failed or by a builder needs a new run or a reason, like one nobody ran', async () => {
  const s = await quest({ text: withProof('Level: Standard', 'Touches: none') }).approve();
  await s.add('core-dev');
  await s.add('check');
  const c1 = s.commit({ 'src/core/a.js': '1' });
  await s.verify(c1);
  const edges = (from, commit, exit = 0) => s.post(from, 'edge cases', { kind: 'review', proofs: [{ ...PASS, check: 'edges', commit, exit }] });
  const report = () => s.report({ skipped: SKIPPED.filter((x) => x.check !== 'edges') });
  await edges('check', c1);
  const c2 = s.commit({ 'docs/x.md': '1' });
  await s.verify(c2, {}, 'whole quest');
  await assert.rejects(report(), /edge cases \(edges\)[^]*docs\/x\.md changed since/);
  await edges('core-dev', c2);
  await assert.rejects(report(), /@core-dev built this/);
  await edges('check', c2, 1);
  await assert.rejects(report(), /exit code 1/);
  assert.match(await s.report(), /Failed: edge cases[^\n]*made-up quest/, 'with a reason it goes out, and says that it failed');
  await s.srv.personPost(s.id, 'go on');
  await edges('check', c2);
  await report();
});

test('quest: the judge is new to the work: no builder, no coordinator, and above Quick no tester of a step', async () => {
  const s = await quest({ text: withProof('Level: Standard', 'Touches: none') }).approve();
  await s.add('check');
  await s.add('fixer', { role: 'verifier', workspace: 'split', provider: 'claude', model: 'opus', effort: 'high', reason: 'a fix' });
  const c = s.commit({ 'src/core/a.js': '1' });
  await s.verify(c);
  const answer = (from) => s.post(from, 'the eval', { kind: 'message', answers: [{ n: 1, answer: 'yes', seen: 'I opened it', commit: c }] });
  for (const from of ['coordinator', 'fixer']) {
    await answer(from);
    assert.match(await s.report(), new RegExp(`point 1 does not count: @${from} `), from);
    await s.srv.personPost(s.id, 'go on');
  }
  await s.add('reader', { role: 'researcher', provider: 'claude', model: 'opus', effort: 'high', reason: 'the eval' });
  await answer('reader');
  assert.match(await s.report(), /The judge on/, 'someone who can only read built nothing');
  await s.srv.personPost(s.id, 'go on');
  await answer('check');
  assert.match(await s.report(), /@check also tested a step/);
  await s.srv.personPost(s.id, 'go on');
  for (const check of ['review', 'nearby']) await s.post('coordinator', 'a check', { kind: 'message', proofs: [{ ...PASS, what: undefined, check, commit: c }] });
  const text = await s.report();
  assert.match(text, /a fresh reviewer. Its proof does not count: @coordinator led[^]*Works[^]*The tests nearby: `npm test`/, 'it can run tests again, not review its own quest');
  await assert.rejects(s.make(undefined).callTool('swarm_post', { swarm_id: s.id, from: 'ghost', text: 'x', touches: ['none'] }), /nobody in this quest/);
});

test('quest: the change is counted from the approval, whatever date a commit has, and a repository git cannot read is Strict', async () => {
  const s = await quest().approve();
  await s.add('check');
  assert.equal(s.plan().start.sha, s.git('rev-parse', 'HEAD'));
  s.commit({ 'src/core/a.js': 'fs.writeFileSync(f, x);\n' }, '2020-02-01T00:00:00Z');
  await s.verify(s.commit({ 'src/core/b.js': 'let a;\n' }));
  assert.match(await s.report(), /Level: Strict/);
  const t = await quest().approve();
  await t.add('check');
  t.edit((p) => { p.start.sha = 'abcdef1234567890abcdef1234567890abcdef12'; });
  await t.verify(t.commit({ 'src/core/a.js': 'let a;\n' }));
  assert.match(await t.report(), /Level: Strict/);
});

// ---- The lock: the check still holds at the write ----

test('lock: a proof plan that comes back while the report is being made asks for another try', async () => {
  const s = await quest().approve();
  await s.add('check');
  await s.verify(s.commit({ 'src/core/a.js': '1' }));
  const { proof } = s.plan();
  s.edit((p) => { delete p.proof; });
  const going = s.report();
  s.edit((p) => { p.proof = proof; });
  await assert.rejects(going, /report again/);
  await s.report();
});

/** Holds `first` in its own process at its first write to `file` until `second`, in another, has ended or 3 s have passed. */
async function between(s, file, first, second) {
  const at = (name) => JSON.stringify(path.resolve(import.meta.dirname, '..', name));
  const done = path.join(s.tmp, 'second-ended');
  const run = (body) => {
    const kid = spawn(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      const { createServer } = await import(${at('bin/herdr-swarm.mjs')});
      const [appHome, id, terminal] = process.argv.slice(1);
      const exec = async (file, args) => ({ code: file === 'git' ? 128 : 0, stdout: args[0] === 'ls' ? '{"terminals":[]}' : '{}', stderr: '' });
      const as = (t) => createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], env: { HOME: appHome, HC_TERMINAL_ID: t } });
      const call = (t, tool, args) => as(t).callTool(tool, { swarm_id: id, ...args });
      ${body}
      process.exit(0);`, s.appHome, s.id, s.members().check?.terminal ?? 't1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    kid.err = '';
    kid.stderr.on('data', (d) => { kid.err += d; });
    kid.ended = new Promise((resolve) => kid.once('exit', resolve));
    return kid;
  };
  const a = run(`let armed = true;
    const nap = new Int32Array(new SharedArrayBuffer(4));
    for (const name of ['renameSync', 'appendFileSync']) {
      const real = fs[name];
      fs[name] = function (...a) {
        if (armed && a.some((x) => typeof x === 'string' && x.endsWith(${JSON.stringify(`/${file}`)}))) {
          armed = false;
          fs.writeSync(1, 'held\\n');
          for (let t = Date.now(); !fs.existsSync(${JSON.stringify(done)}) && Date.now() - t < 3000;) Atomics.wait(nap, 0, 0, 10);
        }
        return real.apply(this, a);
      };
    }
    ${first}`);
  await new Promise((resolve) => { a.stdout.on('data', (d) => String(d).includes('held') && resolve()); a.once('exit', resolve); });
  const b = run(second);
  const endB = b.ended.then((code) => { fs.writeFileSync(done, ''); return code; });
  return { ends: await Promise.all([a.ended, endB]), err: a.err + b.err };
}

test('lock: other points for the judge cannot slip in while the plan is being approved', async () => {
  const s = await quest({ git: false }).start();
  assert.equal(await s.failures(), '');
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, QUEST.replace('every quest', 'some quests'));
  const { ends, err } = await between(s, 'plan.json', `await as('t1').approve(id);`, `await call('t1', 'swarm_plan', { title: 'Q', plan_file: ${JSON.stringify(other)} });`);
  assert.deepEqual(ends, [0, 1], err);
  assert.equal(s.plan().planFile, s.planFile);
  assert.match(s.plan().proof.points[0].text, /every quest/);
});

test('lock: a report cannot go out at a level that a tester has just raised', async () => {
  const s = await quest({ git: false }).approve();
  await s.add('check');
  await s.verify('1234567');
  const { ends, err } = await between(s, 'board.jsonl', `await call('t1', 'swarm_report', { text: 'x', skipped: ${JSON.stringify(SKIPPED)} });`,
    `await call(terminal, 'swarm_post', { from: 'check', text: 'it writes plan.json', to: ['coordinator'], touches: ['saved data'] });`);
  assert.deepEqual(ends, [0, 0], err);
  const [report, raised] = [s.posts().find((p) => p.kind === 'report'), s.posts().find((p) => p.evidence?.touches?.[0] === 'saved data')];
  assert.ok(report.seq < raised.seq, 'the report was already saved when the tester spoke');
  assert.match(report.text, /Level: Standard/);
});

test('lock: two reports at the same time write the skips down once', async () => {
  const s = await quest({ git: false }).approve();
  await s.add('check');
  await s.verify('1234567');
  const report = `await call('t1', 'swarm_report', { text: 'x', skipped: ${JSON.stringify(SKIPPED)} });`;
  const { ends, err } = await between(s, 'board.jsonl', report, report);
  assert.deepEqual(ends, [0, 1], err);
  assert.deepEqual(s.posts().filter((p) => ['decision', 'report'].includes(p.kind)).map((p) => p.kind), ['decision', 'report']);
});
