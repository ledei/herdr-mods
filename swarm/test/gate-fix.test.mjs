// Regression tests for the verifier's gate findings (B2, G1-G5): each failed before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readPlan, readPosts } from '../lib/store.mjs';
import { checkPlanFile, parseSteps } from '../lib/gate.mjs';
import { hideChat, postText, unreadCount } from '../mod/chat-state.js';

const step = (n, name, owner, owns, done, after) =>
  `### Step ${n}: ${name}\n${owner ? `- owner: ${owner}\n` : ''}${owns ? `- owns: ${owns}\n` : ''}${done ? `- done: ${done}\n` : ''}${after ? `- after: ${after}\n` : ''}\n`;
const GOOD = `# Plan\n\n${step(1, 'core', 'core-dev', 'src/core/', 'tests pass')}${step(2, 'ui', 'ui-dev', 'src/ui/', 'ok')}`;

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
  assert.equal((await s.srv.callTool('swarm_propose', { swarm_id: id })).ok, false);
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
