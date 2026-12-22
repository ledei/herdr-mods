// The Council round: the researchers discuss their findings with each other before a plan can be proposed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readPlan, readPosts } from '../lib/store.mjs';

const GOOD = '# Plan\n\n### Step 1: core\n- owner: core-dev\n- owns: src/core/\n- done: tests pass\n';

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-council-'));
  const appHome = path.join(tmp, 'app');
  const sent = [];
  const live = new Map([['t1', { address: 't1', state: 'live', status: 'idle', labels: {} }]]);
  let n = 10;
  const exec = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file === 'hc') {
      if (args[0] === 'run') {
        const a = `t${++n}`;
        live.set(a, { address: a, state: 'live', status: 'idle', labels: {} });
        return { code: 0, stdout: JSON.stringify({ address: a }), stderr: '' };
      }
      if (args[0] === 'send') sent.push({ to: args[1], text: args[2] });
      if (args[0] === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
      if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const make = (terminal) => createServer({ appHome, exec, platform: 'darwin', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: terminal } });
  const srv = make('t1');
  const planFile = path.join(tmp, 'my-plan.md');
  fs.writeFileSync(planFile, GOOD);
  let id;
  const call = (tool, args = {}) => srv.callTool(tool, { swarm_id: id, ...args });
  const start = async (names, plan = {}) => {
    ({ swarmId: id } = await srv.callTool('swarm_plan', { title: 'Q', cwd: tmp, coordinator_terminal: 't1', plan_file: planFile, ...plan }));
    for (const name of names) await add(name);
    return id;
  };
  const add = (name) => call('swarm_add', { name, provider: 'claude', workspace: 'reviewer', role: 'researcher', brief: 'read', task: 'read' });
  const say = (from, to, kind = 'message') => call('swarm_post', { from, to: [].concat(to), text: `${from} says`, kind });
  const report = async (...names) => { for (const name of names) await say(name, 'coordinator', 'done'); };
  return { tmp, sent, make, planFile, call, start, add, say, report, plan: () => readPlan(appHome, id), posts: () => readPosts(appHome, id) };
}

const discuss = async (s, a, b) => { await s.say(a, b); await s.say(b, a); await s.report(a, b); };

test('separate reports to the coordinator are not enough: propose asks for a Council round', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  const r = await s.call('swarm_propose');
  assert.equal(r.ok, false);
  assert.match(r.failures.join('\n'), /swarm_council/);
  assert.equal(s.plan().stage, 'archive');
});

test('swarm_council seats and wakes every researcher with the findings, before any plan is proposed', async () => {
  const s = setup();
  await s.start(['map', 'risk'], { plan_file: '' });
  await s.report('map', 'risk');
  const seqs = s.posts().filter((p) => p.kind === 'done').map((p) => p.seq);
  s.sent.length = 0;
  const r = await s.call('swarm_council', { topic: 'one queue or two' });
  assert.equal(r.stage, 'council');
  assert.deepEqual(r.members, ['map', 'risk']);
  assert.equal(s.plan().stage, 'council');
  assert.equal(s.plan().council.state, 'drafting', 'nothing to approve yet');
  assert.deepEqual(s.sent.map((x) => x.to).sort(), ['t11', 't12'], 'both researchers wake');
  for (const seq of seqs) assert.match(s.sent[0].text, new RegExp(`\\b${seq}\\b`));
  assert.match(s.sent[0].text, /one queue or two/);
  await assert.rejects(s.call('swarm_add', { name: 'w', provider: 'claude', workspace: 'worktree', brief: 'b' }), /not approved/);
});

test('propose waits until each one has spoken to a teammate and signed off', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.report('map', 'risk');
  const quiet = await s.call('swarm_propose');
  assert.match(quiet.failures.join('\n'), /@map.*@risk.*teammate/s, 'signing off without talking does not count');
  await s.say('map', 'risk');
  await s.say('risk', 'map');
  await s.report('map');
  const open = (await s.call('swarm_propose')).failures.join('\n');
  assert.match(open, /@risk/);
  assert.doesNotMatch(open, /@map/);
  assert.equal(s.plan().council.state, 'drafting');
  await s.report('risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
  assert.equal(s.plan().council.state, 'awaiting_approval');
});

test('the coordinator can file the plan while the Council meets; nobody is sent away', async () => {
  const s = setup();
  await s.start(['map', 'risk'], { plan_file: '' });
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.call('swarm_plan', { title: 'Q', plan_file: s.planFile });
  assert.equal(s.plan().stage, 'council');
  await discuss(s, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('a small edit to a proposed plan needs no second round; a new researcher does', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.call('swarm_propose');
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, GOOD);
  await s.call('swarm_plan', { title: 'Q', plan_file: other });
  assert.equal(s.plan().council.state, 'drafting');
  assert.equal((await s.call('swarm_propose')).ok, true);
  await s.add('ux');
  assert.equal(s.plan().stage, 'archive');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /swarm_council/);
  await s.report('ux');
  assert.deepEqual((await s.call('swarm_council')).members, ['map', 'risk', 'ux']);
});

test('the Council waits for every report, and a dead researcher can be left out by name', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'dead']);
  await s.report('map', 'risk');
  await assert.rejects(s.call('swarm_council'), /@dead/);
  await assert.rejects(s.call('swarm_council', { without: ['nobody'] }), /nobody/);
  assert.deepEqual((await s.call('swarm_council', { without: ['dead'] })).members, ['map', 'risk']);
  await discuss(s, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('calling again during a round reports who is missing and wakes nobody; without drops one mid round', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.say('map', 'risk');
  await s.report('map');
  s.sent.length = 0;
  const count = s.posts().length;
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['risk']);
  assert.equal(s.sent.length, 0);
  assert.equal(s.posts().length, count);
  await s.call('swarm_council', { without: ['risk'] });
  assert.equal((await s.call('swarm_propose')).ok, true, 'one researcher left has nobody to talk to');
});

test('the round is bounded: four posts to teammates each, then only the sign-off', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  for (let i = 0; i < 4; i++) await s.say('map', 'risk');
  await assert.rejects(s.say('map', 'risk'), /kind="done"/);
  await assert.rejects(s.say('map', 'all'), /kind="done"/);
  await s.report('map');
  await s.say('risk', 'map');
});

test('only the coordinator opens the Council, and only before approval', async () => {
  const s = setup();
  const id = await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await assert.rejects(s.make('t11').callTool('swarm_council', { swarm_id: id }), /coordinator/);
  const off = setup();
  await off.start([], { approval: false });
  await assert.rejects(off.call('swarm_council'), /approv/);
});

test('one researcher: no round is asked for', async () => {
  const s = setup();
  await s.start(['map']);
  await s.report('map');
  assert.equal((await s.call('swarm_council')).needed, false);
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('a name used again after a kill has to join the discussion itself', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.call('swarm_kill', { name: 'risk' });
  await s.add('risk');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /swarm_council/);
});

test('dropping one mid round keeps what the others already said to it; a new topic opens another round', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council');
  await s.say('map', 'ux');
  await s.say('risk', 'map');
  await s.report('map', 'risk');
  assert.deepEqual((await s.call('swarm_council', { without: ['ux'] })).waitingFor, []);
  assert.equal((await s.call('swarm_propose')).ok, true);
  const again = await s.call('swarm_council', { topic: 'the person wants it offline too' });
  assert.deepEqual(again.waitingFor, ['map', 'risk']);
  assert.equal(s.plan().council.state, 'drafting', 'the old proposal cannot be approved while they talk');
  assert.equal((await s.call('swarm_propose')).ok, false);
});

test('a researcher that joins after a finished round and dies can be left out; spawned again, it takes part', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.add('ux');
  await s.call('swarm_council', { without: ['ux'] });
  assert.equal((await s.call('swarm_propose')).ok, true);
  await s.call('swarm_kill', { name: 'ux' });
  await s.add('ux');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /swarm_council/);
});
