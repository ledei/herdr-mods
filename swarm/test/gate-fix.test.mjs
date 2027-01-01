// Regression tests for the verifier's gate findings (B2, G1-G5): each failed before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readMembers, readPlan, readPosts, updateMembers, updatePlan } from '../lib/store.mjs';
import { checkPlanFile, parseSteps } from '../lib/gate.mjs';
import { hideChat, postText, unreadCount } from '../mod/chat-state.js';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'herdr-swarm.mjs');
const step = (n, name, owner, owns, done, after) =>
  `### Step ${n}: ${name}\n${owner ? `- owner: ${owner}\n` : ''}${owns ? `- owns: ${owns}\n` : ''}${done ? `- done: ${done}\n` : ''}${after ? `- after: ${after}\n` : ''}\n`;
const GOOD = `# Plan\n\n${step(1, 'core', 'core-dev', 'src/core/', 'tests pass')}${step(2, 'ui', 'ui-dev', 'src/ui/', 'ok')}\n## Done when\n- \`npm test\` ends with 0 failures\n\n## Agents\n- size: medium\n- core-dev (builder): claude opus high, because it is the riskiest part\n- ui-dev (builder): claude sonnet medium, because it is routine work\n- check (verifier): claude opus high, because it has to find what others missed\n\n## Proof\n- Level: Quick\n- Touches: none\n\n## Eval\n1. It works.\n`;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-gatefix-'));
  const appHome = path.join(tmp, 'app');
  const sent = [];
  const live = new Map([['t1', { address: 't1', state: 'live', status: 'idle', labels: { 'herdr-chat.chat': 'c-t1' } }]]);
  let n = 10;
  const exec = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file === 'hc') {
      if (args[0] === 'run') {
        const a = `t${++n}`;
        live.set(a, { address: a, state: 'live', status: 'working', labels: { 'herdr-chat.chat': `c-${a}` } });
        return { code: 0, stdout: JSON.stringify({ address: a }), stderr: '' };
      }
      if (args[0] === 'send') sent.push(args[1]);
      if (args[0] === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
      if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const make = (terminal) => createServer({ appHome, exec, platform: 'darwin', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: terminal } });
  const srv = make('t1');
  const planFile = path.join(tmp, 'my-plan.md');
  fs.writeFileSync(planFile, GOOD);
  const start = (extra = {}) => srv.callTool('swarm_plan', { title: 'Q', cwd: tmp, coordinator_terminal: 't1', plan_file: planFile, ...extra });
  const add = (id, name, workspace = 'reviewer', role) => srv.callTool('swarm_add', { swarm_id: id, name, provider: 'claude', workspace, brief: 'b', task: 't', ...(role ? { role } : {}) });
  return { tmp, appHome, srv, make, sent, start, add, plan: (id) => readPlan(appHome, id), posts: (id) => readPosts(appHome, id) };
}

test('B2: the person writing at the Keep wakes the coordinator, is stored as the person, and moves the quest to the forge', async () => {
  const s = setup();
  const { swarmId: id } = await s.start({ approval: false });
  await s.srv.callTool('swarm_report', { swarm_id: id, text: 'report' });
  const r = await s.srv.personPost(id, postText('please change the colour', null, []));
  assert.deepEqual(r.delivered.map((d) => d.target), ['coordinator']);
  assert.ok(s.sent.includes('t1'), 'hc send reached the coordinator terminal');
  assert.equal(s.plan(id).stage, 'forge');
  const entry = s.posts(id).at(-1);
  assert.equal(entry.from, 'user');
  assert.equal(entry.as_person, true);
  // U1: the person's own post is not unread for them
  const boxes = hideChat({}, id, [{ seq: entry.seq - 1 }], null);
  assert.equal(unreadCount(boxes, id, s.posts(id)), 0);
});

test('B2: a chip wakes the coordinator and that agent only; an email with no chip still wakes everyone', async () => {
  const s = setup();
  const { swarmId: id } = await s.start({ approval: false });
  await s.add(id, 'rd');
  await s.add(id, 'ux');
  const chip = await s.srv.personPost(id, postText('look here', 'rd', ['rd', 'ux']));
  assert.deepEqual([...chip.mentions].sort(), ['coordinator', 'rd']);
  const mail = await s.srv.personPost(id, 'mail me at a@b.com');
  assert.deepEqual([...mail.mentions].sort(), ['coordinator', 'rd', 'ux']);
  const coordOnly = await s.srv.personPost(id, postText('@coordinator just you', null, ['rd', 'ux']));
  assert.deepEqual(coordOnly.mentions, ['coordinator'], '@coordinator alone wakes only the coordinator');
});

test('G5: agents cannot post as the person, as the council, an approval or a report; only the coordinator reports', async () => {
  const s = setup();
  const { swarmId: id } = await s.start({ approval: false });
  await s.add(id, 'rd');
  const post = (extra) => s.srv.callTool('swarm_post', { swarm_id: id, from: 'rd', text: 'hi', ...extra });
  await assert.rejects(post({ as_person: true }), /as_person/);
  await assert.rejects(post({ from: 'council' }), /reserved|person|council/i);
  await assert.rejects(post({ from: 'user' }), /reserved|person/i);
  await assert.rejects(post({ kind: 'approved' }), /kind/);
  await assert.rejects(post({ kind: 'report' }), /kind/);
  for (const kind of [' report', 'report ', ' Approved\t', '\nREPORT']) await assert.rejects(post({ kind }), /kind/, JSON.stringify(kind)); // r2 nit
  await post({ kind: ' Status ' });
  assert.equal(s.posts(id).at(-1).kind, 'status');
  const worker = s.make('t99');
  await assert.rejects(worker.callTool('swarm_report', { swarm_id: id, text: 'fake' }), /coordinator/);
  assert.equal(s.plan(id).stage, 'forge');
  await s.srv.callTool('swarm_report', { swarm_id: id, text: 'real' });
  assert.equal(s.plan(id).stage, 'keep');
});

test('G1: changing plan_file while awaiting approval sends the Council back to drafting', async () => {
  const s = setup();
  const { swarmId: id } = await s.start();
  assert.equal((await s.srv.callTool('swarm_propose', { swarm_id: id })).ok, true);
  const bad = path.join(s.tmp, 'bad.md');
  fs.writeFileSync(bad, `${step(1, 'a', 'x', 'src', 'd')}${step(2, 'b', 'y', 'src/a.js', 'd')}`);
  await s.start({ swarm_id: id, plan_file: bad });
  assert.equal(s.plan(id).council.state, 'drafting');
  assert.notEqual(s.plan(id).stage, 'council');
  await assert.rejects(s.srv.approve(id), /not awaiting approval/);
  assert.match((await s.srv.callTool('swarm_propose', { swarm_id: id })).failures.join('\n'), /both own/);
});

test('G1: the plan file edited in place after the proposal is refused at approval', async () => {
  const s = setup();
  const { swarmId: id } = await s.start();
  await s.srv.callTool('swarm_propose', { swarm_id: id });
  fs.appendFileSync(s.plan(id).planFile, step(3, 'sneak', 'z', 'src/core/x.js', 'd'));
  s.sent.length = 0;
  await assert.rejects(s.srv.approve(id), /changed since/);
  assert.equal(s.plan(id).council.state, 'drafting');
  assert.ok(s.sent.includes('t1'), 'the coordinator is woken to propose again');
  assert.match(s.posts(id).at(-1).text, /swarm_propose again/);
});

test('G2: before approval a reviewer workspace with a worker role is refused; researcher, reviewer and verifier start', async () => {
  const s = setup();
  const { swarmId: id } = await s.start();
  await assert.rejects(s.add(id, 'sneaky', 'reviewer', 'worker'), /role/);
  for (const role of ['researcher', 'reviewer', 'verifier']) await s.add(id, `r-${role}`, 'reviewer', role);
  await s.add(id, 'plain');
});

test('G3: overlap check normalises paths; self, duplicate and cyclic after are refused', () => {
  const bad = {
    dotslash: `${step(1, 'a', 'x', './swarm/mod', 'd')}${step(2, 'b', 'y', 'swarm/mod/main.js', 'd')}`,
    glob: `${step(1, 'a', 'x', 'swarm/mod/*.js', 'd')}${step(2, 'b', 'y', 'swarm/mod/main.js', 'd')}`,
    globMid: `${step(1, 'a', 'x', 'src/a*.js', 'd')}${step(2, 'b', 'y', 'src/b.js', 'd')}`,
    caseDiff: `${step(1, 'a', 'x', 'Swarm/Mod', 'd')}${step(2, 'b', 'y', 'swarm/mod', 'd')}`,
    abs: `${step(1, 'a', 'x', '/repo/src', 'd')}${step(2, 'b', 'y', 'src', 'd')}`,
    absCase: `${step(1, 'a', 'x', '/Repo/Src', 'd')}${step(2, 'b', 'y', 'src', 'd')}`,
    doubleSlash: `${step(1, 'a', 'x', 'src//ui/', 'd')}${step(2, 'b', 'y', 'src/ui/x.js', 'd')}`,
    cycle: `${step(1, 'a', 'x', 'src', 'd', '2')}${step(2, 'b', 'y', 'src', 'd', '1')}`,
    selfAfter: `${step(1, 'a', 'x', 'src', 'd', '1')}`,
    dupIds: `${step(1, 'a', 'x', 'src', 'd')}${step(1, 'b', 'y', 'lib', 'd')}`,
  };
  for (const [k, v] of Object.entries(bad)) assert.equal(checkPlanFile(v, { cwd: '/repo', platform: 'darwin' }).ok, false, k);
  const good = `${step(1, 'a', 'x', './src/core/', 'd')}${step(2, 'b', 'y', 'src/ui/*.js', 'd')}${step(3, 'c', 'z', 'src/core/a.js', 'd', '1')}`;
  assert.deepEqual(checkPlanFile(good, { cwd: '/repo', platform: 'darwin' }).failures, []);
  assert.equal(checkPlanFile(bad.caseDiff, { cwd: '/repo', platform: 'linux' }).ok, true, 'case matters off macOS');
});

test('G3 (r2): ~/ paths, quoted paths and ; lists overlap; step headers in fenced code are not steps', () => {
  const opts = { cwd: '/Users/me/dev/repo', platform: 'darwin', home: '/Users/me' };
  const bad = {
    tilde: `${step(1, 'a', 'x', '~/dev/repo/src', 'd')}${step(2, 'b', 'y', 'src', 'd')}`,
    tildeCase: `${step(1, 'a', 'x', '~/Dev/Repo/src/ui', 'd')}${step(2, 'b', 'y', 'src', 'd')}`,
    quoted: `${step(1, 'a', 'x', '"src/mod"', 'd')}${step(2, 'b', 'y', 'src/mod/main.js', 'd')}`,
    single: `${step(1, 'a', 'x', "'src/mod'", 'd')}${step(2, 'b', 'y', 'src/mod', 'd')}`,
    semicolon: `${step(1, 'a', 'x', 'src; lib', 'd')}${step(2, 'b', 'y', 'lib/x.js', 'd')}`,
  };
  for (const [k, v] of Object.entries(bad)) assert.equal(checkPlanFile(v, opts).ok, false, k);
  // ~ outside the repo stays outside it.
  assert.equal(checkPlanFile(`${step(1, 'a', 'x', '~/other/src', 'd')}${step(2, 'b', 'y', 'src', 'd')}`, opts).ok, true);
  const fenced = `${step(1, 'a', 'x', 'src/core', 'd')}\n\`\`\`md\n### Step 9: example\n- owner: z\n- owns: src/core\n\`\`\`\n\n${step(2, 'b', 'y', 'src/ui', 'd')}`;
  const r = checkPlanFile(fenced, opts);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(parseSteps(fenced).map((x) => x.id), ['1', '2']);
});

test('G4: approval:false is refused once proposed; before that it moves the quest cleanly to the forge', async () => {
  const s = setup();
  const { swarmId: id } = await s.start();
  await s.srv.callTool('swarm_propose', { swarm_id: id });
  await assert.rejects(s.start({ swarm_id: id, approval: false }), /approval/);
  assert.equal(s.plan(id).stage, 'council');
  assert.notEqual(s.plan(id).approval, false);
  await s.srv.approve(id);
  await assert.rejects(s.start({ swarm_id: id, approval: false }), /approval/);

  // A brand-new plan with approval:false runs ungated from the start.
  const fresh = setup();
  const { swarmId: f } = await fresh.start({ approval: false });
  assert.equal(fresh.plan(f).stage, 'forge');
  assert.equal(fresh.plan(f).approval, false);
  await fresh.add(f, 'any', 'reviewer', 'worker'); // no gate
  await assert.rejects(fresh.add(f, 'you'), /Reserved/);
  await fresh.start({ swarm_id: f, approval: false }); // re-plan of an ungated quest stays ungated
  assert.equal(fresh.plan(f).approval, false);

  // Once gated it stays gated, even before the first proposal.
  const early = setup();
  const { swarmId: e } = await early.start();
  await assert.rejects(early.start({ swarm_id: e, approval: false }), /approval/);
  assert.equal(early.plan(e).stage, 'summons');
  await assert.rejects(early.add(e, 'w', 'worktree'), /approv/i);
});

test('G4 (r2): propose, re-plan with another plan_file, then approval:false is refused and no writer spawns', async () => {
  const s = setup();
  const { swarmId: id } = await s.start();
  await s.add(id, 'rd', 'reviewer', 'researcher');
  await s.srv.callTool('swarm_propose', { swarm_id: id });
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, GOOD);
  await s.start({ swarm_id: id, plan_file: other });
  assert.equal(s.plan(id).stage, 'archive');
  assert.equal(s.plan(id).council.state, 'drafting');
  await assert.rejects(s.start({ swarm_id: id, approval: false, plan_file: other }), /approval/);
  assert.equal(s.plan(id).stage, 'archive');
  assert.notEqual(s.plan(id).approval, false);
  await assert.rejects(s.add(id, 'w1', 'worktree'), /approv/i);
});

// ---- Approve: which plan, and who may press ----

const shaOf = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const proposed = async () => {
  const s = setup();
  const { swarmId: id } = await s.start();
  await s.add(id, 'map');
  assert.equal((await s.srv.callTool('swarm_propose', { swarm_id: id })).ok, true);
  return { ...s, id, planFile: s.plan(id).planFile };
};

test('approve with the sha of another plan than the proposed one is refused and changes nothing', async () => {
  const s = await proposed();
  const seen = shaOf(s.planFile);
  assert.equal(seen, s.plan(s.id).council.planSha);
  const change_file = path.join(s.tmp, 'draft.md');
  fs.writeFileSync(change_file, GOOD + step(3, 'late', 'ui-dev', 'docs/', 'd'));
  await s.srv.callTool('swarm_plan', { swarm_id: s.id, title: 'Q', change: 'a step for the docs', change_file, on: 1 });
  await s.make('t11').callTool('swarm_post', { swarm_id: s.id, from: 'map', text: 'v2 fine, I read it all' });
  assert.equal((await s.srv.callTool('swarm_propose', { swarm_id: s.id })).ok, true);
  const before = [s.plan(s.id), s.posts(s.id).length];
  await assert.rejects(s.srv.approve(s.id, { sha: seen }), /changed after you opened it.*Approve again/s);
  assert.deepEqual([s.plan(s.id), s.posts(s.id).length], before, 'still waiting for the person');
  await assert.rejects(s.srv.approve(s.id, { sha: '' }), /--sha/);
  await assert.rejects(s.srv.approve(s.id, { sha: 'undefined' }), /--sha/);
  assert.equal((await s.srv.approve(s.id, { sha: shaOf(s.planFile).toUpperCase() })).stage, 'forge');
});

test('approve with a sha: a file edited after the proposal still goes back to the coordinator, so the person is not stuck', async () => {
  const s = await proposed();
  fs.appendFileSync(s.planFile, '\nedited, not proposed\n');
  await assert.rejects(s.srv.approve(s.id, { sha: shaOf(s.planFile) }), /changed since it was proposed/);
  assert.equal(s.plan(s.id).council.state, 'drafting');
  assert.ok(s.sent.includes('t1'));
});

test('approve with a sha works for a plan proposed before planSha was recorded', async () => {
  const s = await proposed();
  updatePlan(s.appHome, s.id, (p) => { delete p.council.planSha; });
  await assert.rejects(s.srv.approve(s.id, { sha: 'a'.repeat(64) }), /changed after you opened it/);
  assert.equal((await s.srv.approve(s.id, { sha: shaOf(s.planFile) })).stage, 'forge');
});

test('approve from a terminal that belongs to an agent of any quest is refused; the app itself never is', async () => {
  const s = await proposed();
  const other = await s.start();
  await s.add(other.swarmId, 'spy');
  const spy = readMembers(s.appHome, other.swarmId).members.spy.terminal;
  for (const terminal of ['t1', 't11', spy]) await assert.rejects(s.srv.approve(s.id, { terminal }), /only the person approves/i, terminal);
  assert.equal(s.plan(s.id).council.state, 'awaiting_approval');
  // An agent that was stopped has no terminal any more; its number may be the person's own shell by now.
  updateMembers(s.appHome, other.swarmId, (m) => { m.members.spy.status = 'killed'; });
  assert.equal((await s.srv.approve(s.id, { terminal: spy })).stage, 'forge');
  for (const command of ['/Applications/Herdr.app/Contents/MacOS/Herdr\n', '/usr/bin/herdr-app\n']) {
    const t = await proposed();
    // Herdr was started from an agent's terminal, so its buttons carry that terminal's id.
    const app = createServer({ appHome: t.appHome, exec: async () => ({ code: 0, stdout: '{}', stderr: '' }), watchdogMs: 0, env: {}, parentCommand: () => command });
    assert.equal((await app.approve(t.id, { terminal: 't11' })).stage, 'forge');
  }
  const u = await proposed();
  const shell = createServer({ appHome: u.appHome, exec: async () => ({ code: 0, stdout: '{}', stderr: '' }), watchdogMs: 0, env: {}, parentCommand: () => '/bin/zsh\n' });
  await assert.rejects(shell.approve(u.id, { terminal: 't11' }), /only the person approves/i);
});

test('a post as the person from an agent\'s terminal is refused; from the app or the person\'s own shell it is not', async () => {
  const s = await proposed();
  for (const terminal of ['t1', 't11']) await assert.rejects(s.srv.personPost(s.id, '#3 yes', { terminal }), /only the person posts as the person/i, terminal);
  assert.equal(s.posts(s.id).some((p) => p.as_person), false);
  await s.srv.personPost(s.id, 'mine', { terminal: 't77' });
  const app = createServer({ appHome: s.appHome, exec: async () => ({ code: 0, stdout: '{}', stderr: '' }), watchdogMs: 0, env: {}, parentCommand: () => '/Applications/Herdr.app/Contents/MacOS/Herdr\n' });
  await app.personPost(s.id, 'from the panel', { terminal: 't11' });
  assert.equal(s.posts(s.id).filter((p) => p.as_person).length, 2);
});

test('approve finds an agent that moved to another terminal by its chat', async () => {
  const s = await proposed();
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, 'c-t11.json'), JSON.stringify({ v: 1, chat: 'c-t11', terminal: 't90', pid: process.pid, startedAt: 1 }));
  updateMembers(s.appHome, s.id, (m) => { m.members.map.chatId = 'c-t11'; });
  const srv = createServer({ appHome: s.appHome, exec: async () => ({ code: 0, stdout: '{}', stderr: '' }), watchdogMs: 0, env: {}, hostCommandRe: /node/, parentCommand: () => '' });
  await assert.rejects(srv.approve(s.id, { terminal: 't90' }), /only the person approves/i);
});

test('the approve command: --sha, wrong options and the terminal it runs in', async () => {
  const s = await proposed();
  const bin = path.join(s.tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'hc'), '#!/bin/sh\necho \'{"terminals":[]}\'\n', { mode: 0o755 }); // never the real one
  const cli = (args, env = {}) => new Promise((resolve) => {
    execFile(process.execPath, [BIN, 'approve', ...args], { env: { HOME: s.tmp, PATH: `${bin}:/usr/bin:/bin`, HERDR_APP_HOME: s.appHome, ...env } }, (e, stdout) => resolve({ code: e?.code ?? 0, ...JSON.parse(stdout) }));
  });
  const sha = shaOf(s.planFile);
  const bad = await Promise.all([
    cli([s.id, '--sha', 'b'.repeat(64)]), cli([s.id, '--sha']), cli([s.id, '--sah', sha]), cli([s.id, '--sha', sha, 'x']),
    cli([s.id, '--sha', sha], { HC_TERMINAL_ID: 't11' }), cli([s.id], { HC_TERMINAL_ID: 't1' }),
  ]);
  for (const [i, re] of [/changed after you opened/, /--sha/, /usage/, /usage/, /only the person approves/i, /only the person approves/i].entries()) {
    assert.equal(bad[i].code, 1, String(i));
    assert.match(bad[i].error, re, String(i));
  }
  assert.equal(s.plan(s.id).council.state, 'awaiting_approval');
  assert.deepEqual(await cli([s.id, '--sha', sha]), { code: 0, ok: true, data: { swarmId: s.id, stage: 'forge', delivered: [{ target: 'coordinator', terminal: 't1' }] } });
});

for (const what of ['approve', 'report']) {
  test(`${what}: when its post cannot be saved nothing is, and doing it again sends the post`, async () => {
    const s = await proposed();
    if (what === 'report') {
      await s.srv.approve(s.id);
      await s.srv.callTool('swarm_decide', { swarm_id: s.id, kind: 'stopped', step: 'whole', why: 'this test has no tester', what: 'one' });
    }
    const act = () => (what === 'approve' ? s.srv.approve(s.id) : s.srv.callTool('swarm_report', { swarm_id: s.id, text: 'built' }));
    const stage = s.plan(s.id).stage;
    const real = fs.appendFileSync;
    fs.appendFileSync = (file, ...rest) => {
      if (!String(file).endsWith('board.jsonl')) return real(file, ...rest);
      fs.appendFileSync = real;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    };
    try { await assert.rejects(act(), /ENOSPC/); } finally { fs.appendFileSync = real; }
    assert.equal(s.plan(s.id).stage, stage, 'so the button is still there');
    s.sent.length = 0;
    assert.equal((await act()).stage, what === 'approve' ? 'forge' : 'keep');
    assert.equal(s.posts(s.id).filter((p) => p.kind === (what === 'approve' ? 'approved' : 'report')).length, 1);
    if (what === 'approve') assert.deepEqual(s.sent, ['t1']);
  });
}

test('approve stopped between its post and the plan: pressing again finishes it with one post, and wakes the coordinator', async () => {
  const s = await proposed();
  const real = fs.renameSync;
  fs.renameSync = (from, to) => { if (String(to).endsWith('plan.json')) throw new Error('stopped'); return real(from, to); };
  try { await assert.rejects(s.srv.approve(s.id), /stopped/); } finally { fs.renameSync = real; }
  s.sent.length = 0;
  assert.equal((await s.srv.approve(s.id)).stage, 'forge');
  assert.equal(s.posts(s.id).filter((p) => p.kind === 'approved').length, 1);
  assert.deepEqual(s.sent, ['t1']);
});

test('reused terminal numbers: the chat decides who is coordinator and who is a member, not an old record', async () => {
  const s = await proposed();
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const host = (chat, terminal, sessionFile) => fs.writeFileSync(path.join(chats, `${chat}.json`), JSON.stringify({ v: 1, chat, terminal, sessionFile, pid: process.pid, startedAt: 1 }));
  updateMembers(s.appHome, s.id, (m) => { Object.assign(m.coordinator, { terminal: 't1', chatId: 'c-t1', sessionFile: '/s/coord.jsonl' }); });
  const at11 = () => createServer({ appHome: s.appHome, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: '' }), platform: 'darwin', watchdogMs: 0, earlyPassMs: [], hostCommandRe: /node/, env: { HC_TERMINAL_ID: 't11' }, parentCommand: () => '' });
  assert.equal(s.plan(s.id).stage, 'council');
  host('c-other', 't11', '/s/map.jsonl');
  await assert.rejects(at11().callTool('swarm_propose', { swarm_id: s.id }), /coordinator only/, 'the member itself');
  fs.rmSync(path.join(chats, 'c-other.json'));
  host('c-new', 't11', '/s/coord.jsonl'); // same session, new chat, and map's old number
  assert.equal((await at11().callTool('swarm_propose', { swarm_id: s.id })).ok, true);
  await assert.rejects(at11().approve(s.id, { terminal: 't11' }), /@coordinator/, 'still an agent, so it does not approve');
  // The other way round: map's chat lives under the number the coordinator's record still holds.
  fs.rmSync(path.join(chats, 'c-new.json'));
  host('c-map', 't11', '/s/map.jsonl');
  updateMembers(s.appHome, s.id, (m) => { m.coordinator.terminal = 't11'; Object.assign(m.members.map, { terminal: 't12', chatId: 'c-map' }); });
  await assert.rejects(at11().callTool('swarm_propose', { swarm_id: s.id }), /coordinator only/);
  await assert.rejects(at11().callTool('swarm_plan', { swarm_id: s.id, title: 'Q', coordinator_terminal: 't11', plan_file: '/other.md' }), /coordinator only/);
  // And under a number another member's old record holds.
  updateMembers(s.appHome, s.id, (m) => { m.coordinator.terminal = 't1'; m.members.old = { name: 'old', status: 'working', terminal: 't11', chatId: 'c-old' }; });
  await assert.rejects(at11().callTool('swarm_propose', { swarm_id: s.id }), /coordinator only/);
});

test('a post is judged by the plan as it is when it is saved, not as it was before the lock', async () => {
  const s = await proposed();
  await s.add(s.id, 'risk');
  const post = () => s.srv.callTool('swarm_post', { swarm_id: s.id, from: 'map', to: ['risk'], text: 'more' });
  for (let i = 0; i < 10; i++) await post();
  await assert.rejects(post(), /10 .*posts/, 'the cap before approval');
  const lock = path.join(s.appHome, 'data', 'herdr-swarm', '.locks', s.id);
  const real = fs.renameSync;
  fs.renameSync = (from, to) => { // another process approves just before this one gets the lock
    if (to === lock) { fs.renameSync = real; updatePlan(s.appHome, s.id, (p) => { p.stage = 'forge'; }); }
    return real(from, to);
  };
  try { assert.ok((await post()).seq); } finally { fs.renameSync = real; }
});
