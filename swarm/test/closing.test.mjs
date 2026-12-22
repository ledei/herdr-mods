// Closing a quest: what it learned is copied to the project's own notes first, or it does not close.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from '../bin/herdr-swarm.mjs';
import { projectIn, recordOf, saveRecord } from '../lib/closing.mjs';
import { appendPost, updatePlan } from '../lib/store.mjs';

const BIN = path.resolve(import.meta.dirname, '../bin/herdr-swarm.mjs');
const KEY = `sk-ant-${'a1B2'.repeat(6)}`;
const TABLE = '# Lessons Router\n\n| Workflow | Index | Lessons |\n|---|---|---|\n| my-app | x | y |\n| shop (shop-web, repo canvas) | x | y |\n| ../out (evil) | x | y |\n';

/** A quest at the end of its work, in a temporary home. `projects`: the table of the project notes, null for no notes at all. */
async function quest({ projects = TABLE, plan = '# Plan\n\nThe key is ' + KEY + '\n', learned = true, env = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'closing-')));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  const q = { tmp, appHome: path.join(tmp, 'app'), cwd: path.join(tmp, 'repo'), notes: path.join(tmp, 'notes'), planFile: path.join(tmp, 'plan.md') };
  for (const dir of [q.appHome, q.cwd]) fs.mkdirSync(dir);
  execFileSync('git', ['-C', q.cwd, 'init', '-q']);
  if (projects !== null) { fs.mkdirSync(q.notes); fs.writeFileSync(path.join(q.notes, 'README.md'), projects); }
  if (plan !== null) fs.writeFileSync(q.planFile, plan);
  q.env = { HOME: tmp, PATH: process.env.PATH, HERDR_APP_HOME: q.appHome, HC_TERMINAL_ID: 't1', NOVA_WORKTREES_FILE: path.join(tmp, 'wt.md'), NOVA_PROJECTS_DIR: q.notes, ...env };
  q.killed = [];
  const exec = (file, args) => new Promise((resolve) => {
    if (file === 'hc') { if (args[0] === 'kill') q.killed.push(args[1]); return resolve({ code: 0, stdout: '[]', stderr: '' }); }
    execFile(file, args, (e, stdout, stderr) => resolve({ code: e ? e.code ?? 1 : 0, stdout, stderr }));
  });
  q.srv = createServer({ appHome: q.appHome, exec, platform: 'linux', env: q.env, watchdogMs: 0, earlyPassMs: [], parentCommand: () => '' });
  q.id = (await q.srv.callTool('swarm_plan', { title: 'The shop', cwd: q.cwd, coordinator_terminal: 't1', ...(plan === null ? {} : { plan_file: q.planFile }) })).swarmId;
  q.dir = path.join(q.appHome, 'data/herdr-swarm', q.id);
  fs.writeFileSync(path.join(q.dir, 'members.json'), JSON.stringify({ members: { build: { name: 'build', role: 'builder', workspace: 'inherit', status: 'idle', terminal: 't2', cwd: q.cwd } } }));
  q.put = (post) => appendPost(q.appHome, q.id, { ts: 1, from: 'coordinator', to: [], channel: 'general', kind: 'message', ...post });
  q.stage = (stage) => updatePlan(q.appHome, q.id, (p) => Object.assign(p, { stage }));
  q.stage('keep');
  if (learned) {
    q.put({ kind: 'decision', text: `Decided: use ${KEY}\nWhy: cheap`, decision: { kind: 'made', what: 'x', why: 'cheap', evidence: 'e', undo: 'u' } });
    q.put({ from: 'you', as_person: true, text: '#9 yes, please' });
    q.put({ from: 'check', kind: 'review', text: 'NOT VERIFIED abcdef1 step 1\nthe door sticks', verdict: { result: 'NOT VERIFIED', commit: 'abcdef1', step: '1' }, evidence: { step: '1', proofs: [{ command: 'npm test', output: `1 fail, token ${KEY}`, exit: 1, commit: 'abcdef1' }] } });
    q.put({ text: 'just talk between agents' });
    q.put({ kind: 'report', text: 'the first report' });
    q.put({ kind: 'report', text: 'the last report' });
  }
  q.close = (args = {}) => q.srv.callTool('swarm_kill', { swarm_id: q.id, name: 'all', ...args });
  q.open = () => fs.existsSync(q.dir);
  q.saved = path.join(q.notes, 'shop/quests', q.id);
  q.back = path.join(q.appHome, 'data/quest-records', q.id);
  return q;
}
const all = (dir) => Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));

test('the project is the row of the table that names the repository; nothing else is', () => {
  assert.equal(projectIn(TABLE, 'my-app'), 'my-app');
  assert.equal(projectIn(TABLE, 'Shop-Web'), 'shop');
  assert.equal(projectIn(TABLE, 'repo'), 'shop');
  for (const repo of ['canvas', 'evil', 'Workflow', '---', '', 'sho']) assert.equal(projectIn(TABLE, repo), null, repo);
});

test('closing copies the plan, the report, the decisions and the test results to the project\'s notes, without secrets, and says where', async () => {
  const q = await quest();
  const r = await q.close();
  assert.equal(r.removed, true);
  assert.equal(r.record.dir, q.saved);
  assert.equal(r.record.note, undefined);
  assert.equal(q.open(), false);
  const files = all(q.saved);
  assert.deepEqual(Object.keys(files), ['decisions.md', 'plan.md', 'report.md', 'tests.md']);
  assert.match(files['report.md'], /^# The shop\n[\s\S]*the last report/);
  assert.match(files['decisions.md'], /#1 [\s\S]*Why: cheap/);
  assert.match(files['tests.md'], /#3 @check[\s\S]*NOT VERIFIED abcdef1 step 1\nthe door sticks[\s\S]*`npm test` ended with 1 on abcdef1[\s\S]*1 fail/);
  const text = Object.values(files).join('');
  assert.doesNotMatch(text, /sk-ant-a1B2/);
  assert.match(text, /REDACTED/);
  assert.doesNotMatch(text, /just talk|the first report/);
});

test('a long plan is copied whole, and a secret at its end is still taken out', async () => {
  const q = await quest({ plan: `# Plan\n\n${'a line of the plan\n'.repeat(5000)}\nThe key is ${KEY}\nthe last line\n` });
  await q.close();
  const text = all(q.saved)['plan.md'];
  assert.equal(text.split('a line of the plan').length - 1, 5000);
  assert.match(text, /REDACTED\]\nthe last line\n$/);
  assert.doesNotMatch(text, /sk-ant-a1B2/);
});

test('side quests, what was delivered and what the person wrote as an answer are in the copy', async () => {
  const q = await quest();
  fs.writeFileSync(path.join(q.dir, 'side-quests.json'), '{"quests":[{"id":"s1"}]}');
  q.put({ kind: 'delivered', text: '"Trust" is finished.\nit works' });
  q.put({ kind: 'decision', text: 'You answered #9 in #2. Now: added', decision: { kind: 'answered', answers: 9, person_post: 2, what: 'added' } });
  await q.close();
  const files = all(q.saved);
  assert.match(files['side-quests.json'], /"s1"/);
  assert.match(files['report.md'], /"Trust" is finished\.\nit works/);
  assert.match(files['decisions.md'], /You wrote in #2: "#9 yes, please"/);
});

test('no project folder, or no notes at all: the copy goes next to the app, and the answer says where and why', async () => {
  for (const projects of [null, '| other (x) | a | b |\n']) {
    const q = await quest({ projects });
    const r = await q.close();
    assert.deepEqual([r.removed, r.record.dir], [true, q.back]);
    assert.match(r.record.note, projects === null ? /no project notes/ : /no project .*for repo/);
    assert.match(all(q.back)['report.md'], /the last report/);
  }
});

test('the project folder cannot be written: the fallback takes it; when both fail the quest stays open with everyone at work, and only withoutRecord closes it, and says what is lost', async () => {
  const q = await quest();
  fs.writeFileSync(path.join(q.notes, 'shop'), 'a file in the way');
  const saved = await quest();
  fs.writeFileSync(path.join(saved.notes, 'shop'), 'a file in the way');
  const r = await saved.close();
  assert.equal(r.record.dir, saved.back);
  assert.match(r.record.note, /shop.*could not be written/s);
  fs.writeFileSync(path.join(q.appHome, 'data/quest-records'), 'a file in the way');
  for (const args of [{}, { force: true }]) await assert.rejects(q.close(args), (e) => e.noRecord === true && /Not closed: [\s\S]*could not be saved[\s\S]*Nobody was stopped/.test(e.message) && /without saving loses its plan, report, decisions and test results for good/.test(e.message) && !/withoutRecord|EEXIST|ENOTDIR/.test(e.message) && /withoutRecord: true/.test(e.todo)
    && /the notes of the project shop could not be written: .*Herdr's own folder could not be written/.test(e.message) && !/\/\w/.test(e.message) && e.todo.includes(path.join(q.notes, 'shop')) && e.todo.includes(path.join(q.appHome, 'data/quest-records')), 'the person reads places, an agent the paths');
  assert.equal(q.open(), true);
  assert.deepEqual(q.killed, []);
  const forced = await q.close({ withoutRecord: true });
  assert.doesNotMatch(forced.notSaved, /\/\w/);
  assert.equal(forced.removed, true);
  assert.match(forced.notSaved, /report\.md[\s\S]*plan\.md/);
  assert.equal(forced.record, undefined);
});

test('an existing copy is never overwritten without a word: the same one is used again, another one stays', async () => {
  const q = await quest();
  fs.mkdirSync(q.saved, { recursive: true });
  fs.writeFileSync(path.join(q.saved, 'report.md'), 'mine');
  const r = await q.close();
  assert.equal(r.record.dir, `${q.saved}-2`);
  assert.match(r.record.note, /the notes of the project shop already had another copy/);
  assert.equal(fs.readFileSync(path.join(q.saved, 'report.md'), 'utf8'), 'mine');
  const files = all(r.record.dir);
  assert.equal(saveRecord([{ base: path.dirname(q.saved) }], q.id, files).dir, r.record.dir, 'pressed twice is one copy');
  assert.deepEqual(fs.readdirSync(path.dirname(q.saved)).sort(), [q.id, `${q.id}-2`], 'nothing half is left');
});

test('nothing to copy closes as it always did: no approved plan yet, or a quest that decided and tested nothing', async () => {
  const early = await quest();
  early.stage('council');
  const empty = await quest({ plan: null, learned: false });
  for (const q of [early, empty]) {
    const r = await q.close();
    assert.equal(r.removed, true);
    assert.equal(r.record, undefined);
    assert.equal(fs.existsSync(q.back), false);
    assert.equal(fs.existsSync(path.join(q.notes, 'shop')), false);
  }
  assert.equal(recordOf({ plan: { stage: 'council' }, posts: [], planText: 'x' }), null);
  assert.deepEqual(Object.keys(recordOf({ plan: { title: 't', id: 'q' }, posts: [{ seq: 1, kind: 'approved', text: '' }], planText: 'x' })), ['report.md', 'plan.md']);
});

test('one agent less is no closing, and no copy', async () => {
  const q = await quest();
  assert.equal((await q.srv.callTool('swarm_kill', { swarm_id: q.id, name: 'build' })).record, undefined);
  assert.equal(fs.existsSync(q.saved), false);
});

test('Clear finished quests copies first too; what cannot be saved stays where it is, and it says why', async () => {
  const q = await quest();
  await q.srv.callTool('swarm_kill', { swarm_id: q.id, name: 'build' });
  const cli = () => new Promise((resolve) => execFile(process.execPath, [BIN, 'archive-finished'], { env: q.env }, (e, stdout) => resolve(JSON.parse(stdout))));
  fs.writeFileSync(path.join(q.notes, 'shop'), 'x');
  fs.writeFileSync(path.join(q.appHome, 'data/quest-records'), 'x');
  const no = await cli();
  assert.deepEqual([no.ok, no.noRecord], [false, true]);
  assert.match(no.error, new RegExp(`${q.id}[\\s\\S]*could not be saved`));
  assert.equal(q.open(), true);
  fs.rmSync(path.join(q.notes, 'shop'));
  const yes = await cli();
  assert.deepEqual([yes.ok, yes.data.archived, yes.data.records], [true, [q.id], [q.saved]]);
  assert.match(all(q.saved)['report.md'], /the last report/);
  assert.equal(q.open(), false);
});

test('unmerged work and a copy that fails are two things: each has its own way past it, and neither opens the other', async () => {
  const q = await quest();
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  git(q.cwd, 'commit', '-q', '--allow-empty', '-m', 'start');
  const tree = path.join(q.tmp, 'tree');
  git(q.cwd, 'worktree', 'add', '-q', '-b', 'work', tree);
  const file = path.join(q.dir, 'members.json');
  const members = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(members.members.build, { workspace: 'worktree', worktreePath: tree, cwd: tree, branch: 'work', repoRoot: q.cwd, baseSha: git(q.cwd, 'rev-parse', 'HEAD') });
  fs.writeFileSync(file, JSON.stringify(members));
  fs.writeFileSync(path.join(tree, 'new.txt'), 'not committed');
  fs.writeFileSync(path.join(q.notes, 'shop'), 'in the way');
  fs.writeFileSync(path.join(q.appHome, 'data/quest-records'), 'in the way');
  await assert.rejects(q.close({ withoutRecord: true }), (e) => !e.noRecord && /uncommitted changes/.test(e.message));
  await assert.rejects(q.close({ force: true }), (e) => e.noRecord === true);
  assert.deepEqual([q.open(), q.killed, fs.existsSync(path.join(tree, 'new.txt'))], [true, [], true]);
  const cli = (args) => new Promise((resolve) => execFile(process.execPath, [BIN, 'call', 'swarm_kill', JSON.stringify({ swarm_id: q.id, name: 'all', ...args })], { env: q.env }, (e, stdout) => resolve(JSON.parse(stdout))));
  assert.equal((await cli({ force: true })).noRecord, true, 'the panel reads the mark, not the words');
  assert.equal('noRecord' in (await cli({ withoutRecord: true })), false);
  assert.equal((await q.close({ force: true, withoutRecord: true })).removed, true);
});
