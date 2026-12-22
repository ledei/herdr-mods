// Quest log wired into the real gate code: plan, stage, propose (with findings), approve, spawn, status, kill, design, panel events.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from '../bin/herdr-swarm.mjs';
import { parseQuestLine } from '../lib/questlog.mjs';

const SWARM_BIN = path.resolve(import.meta.dirname, '..', 'bin', 'herdr-swarm.mjs');
const step = (n, name, owner, owns, done) => `### Step ${n}: ${name}\n${owner ? `- owner: ${owner}\n` : ''}${owns ? `- owns: ${owns}\n` : ''}${done ? `- done: ${done}\n` : ''}\n`;
const GOOD = `# Plan\n\n## Goal\nx\n\n${step(1, 'core', 'core-dev', 'src/core/', 'tests pass')}${step(2, 'ui', 'ui-dev', 'src/ui/', 'screenshot ok')}\n## Done when\n- \`npm test\` ends with 0 failures\n\n## Agents\n- size: medium\n- core-dev (builder): claude opus default, because it is the riskiest part\n- ui-dev (builder): claude sonnet default, because it is routine work\n- check (verifier): claude opus default, because it has to find what others missed\n\n## Proof\n- Level: Quick\n- Touches: none\n\n## Eval\n1. It works.\n`;

async function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'questlog-gate-'));
  const appHome = path.join(tmp, 'app');
  fs.mkdirSync(path.join(appHome, 'data', 'devlog'), { recursive: true });
  fs.writeFileSync(path.join(appHome, 'data', 'devlog', 'on'), '');
  const live = new Map();
  let n = 10;
  const exec = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file === 'hc') {
      if (args[0] === 'run') { const a = `t${++n}`; live.set(a, { address: a, state: 'live', status: 'working', labels: { 'herdr-chat.chat': `c-${a}` } }); return { code: 0, stdout: JSON.stringify({ address: a }), stderr: '' }; }
      if (args[0] === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
      if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const srv = createServer({ appHome, exec, platform: 'darwin', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: 't1' } });
  const planFile = path.join(tmp, 'my-plan.md');
  fs.writeFileSync(planFile, GOOD);
  const rows = (event) => {
    const f = path.join(appHome, 'data', 'devlog', 'quest.log');
    const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(parseQuestLine) : [];
    return event ? all.filter((r) => r.event === event) : all;
  };
  return { tmp, appHome, srv, planFile, rows, live };
}

test('plan, spawn, propose with findings, approve, report, person change: each logs with the swarmId', async () => {
  const h = await setup();
  const { swarmId } = await h.srv.callTool('swarm_plan', { title: 'Q', cwd: h.tmp, coordinator_terminal: 't1', plan_file: h.planFile });
  assert.equal(h.rows('plan')[0].stage, 'summons');
  await h.srv.callTool('swarm_add', { swarm_id: swarmId, name: 'rd', provider: 'claude', model: 'opus', workspace: 'reviewer', brief: 'read', task: 'read' });
  const spawn = h.rows('spawn')[0];
  assert.equal(spawn.name, 'rd');
  assert.equal(spawn.provider, 'claude');
  assert.equal(spawn.model, 'opus');
  assert.equal(spawn.workspace, 'reviewer');
  assert.equal(spawn.setup, 'none');
  assert.ok(spawn.terminal);
  assert.deepEqual(h.rows('stage').map((r) => [r.from, r.to]), [['summons', 'archive']]);

  fs.writeFileSync(h.planFile, `${step(1, 'a', null, null, null)}`);
  await h.srv.callTool('swarm_propose', { swarm_id: swarmId });
  const bad = h.rows('propose')[0];
  assert.equal(bad.ok, false);
  assert.match(bad.failures.join('\n'), /owner/);
  fs.writeFileSync(h.planFile, GOOD);
  await h.srv.callTool('swarm_propose', { swarm_id: swarmId });
  assert.equal(h.rows('propose')[1].ok, true);
  await h.srv.approve(swarmId);
  assert.equal(h.rows('approve')[0].swarmId, swarmId);
  await h.srv.callTool('swarm_decide', { swarm_id: swarmId, kind: 'stopped', step: 'whole', why: 'this test has no tester', what: 'one' });
  await h.srv.callTool('swarm_report', { swarm_id: swarmId, text: 'done' });
  await h.srv.personPost(swarmId, 'change');
  assert.deepEqual(h.rows('stage').map((r) => `${r.from}>${r.to}`), ['summons>archive', 'archive>council', 'council>forge', 'forge>keep', 'keep>forge']);
  assert.ok(h.rows('stage').every((r) => r.swarmId === swarmId));
  assert.ok(h.rows('post').length >= 3);
});

test('watchdog logs a status change once, and kill logs what was kept', async () => {
  const h = await setup();
  const { swarmId } = await h.srv.callTool('swarm_plan', { title: 'Q', cwd: h.tmp, coordinator_terminal: 't1', plan_file: h.planFile });
  await h.srv.callTool('swarm_add', { swarm_id: swarmId, name: 'rd', provider: 'claude', workspace: 'reviewer', brief: 'read', task: 'read' });
  h.srv.touchWatchdog(swarmId);
  await h.srv.runWatchdogTick();
  await h.srv.runWatchdogTick();
  const st = h.rows('status').filter((r) => r.name === 'rd');
  assert.equal(st.length, 1);
  assert.equal(st[0].hc, 'working');
  await h.srv.callTool('swarm_kill', { swarm_id: swarmId, name: 'rd' });
  const kill = h.rows('kill')[0];
  assert.equal(kill.swarmId, swarmId);
  assert.ok(Array.isArray(kill.kept));
  h.srv.stopWatchdog();
});

test('design add and remove are logged', async () => {
  const h = await setup();
  const { swarmId } = await h.srv.callTool('swarm_plan', { title: 'Q', cwd: h.tmp, coordinator_terminal: 't1', plan_file: h.planFile });
  const canvas = path.join(h.tmp, 'canvas');
  fs.mkdirSync(canvas, { recursive: true });
  fs.writeFileSync(path.join(canvas, 'canvas.json'), '{}');
  fs.writeFileSync(path.join(canvas, 'Board.dc.html'), '<html></html>');
  fs.writeFileSync(path.join(canvas, 'Board.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const added = h.srv.design(swarmId, 'add', ['--canvas', canvas, '--board', 'Board', '--png', path.join(canvas, 'Board.png')]);
  h.srv.design(swarmId, 'remove', [added.design.slug]);
  assert.deepEqual(h.rows('design').map((r) => r.action), ['add', 'remove']);
});

test('herdr-swarm logs includes the side panel events of the quest, ordered by time, without the panel importing swarm', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'questlog-panel-'));
  fs.mkdirSync(path.join(home, 'data', 'devlog'), { recursive: true });
  fs.mkdirSync(path.join(home, 'data', 'panel'), { recursive: true });
  const t0 = Date.UTC(2026, 11, 21, 10, 0, 0);
  fs.writeFileSync(path.join(home, 'data', 'devlog', 'quest.log'), `${new Date(t0 + 1000).toISOString()} quest stage {"swarmId":"q1","to":"forge"}\n`);
  fs.writeFileSync(path.join(home, 'data', 'panel', 'events.jsonl'), [
    { type: 'take', tab: 'browser:1', kind: 'browser', by: 'rd', agent: 'rd', quest: 'q1', at: t0 },
    { type: 'take_back', tab: 'browser:1', kind: 'browser', by: 'rd', agent: 'rd', quest: 'q1', at: t0 + 2000 },
    { type: 'take', tab: 'browser:2', kind: 'browser', by: 'zz', agent: 'zz', quest: 'other', at: t0 },
  ].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n');
  const out = spawnSync(process.execPath, [SWARM_BIN, 'logs', 'q1', '--json'], { encoding: 'utf8', env: { ...process.env, HERDR_APP_HOME: home } });
  const rows = out.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.event), ['panel.take', 'stage', 'panel.take_back']);
  assert.ok(rows.every((r) => r.swarmId === 'q1'));
  assert.equal(rows[0].agent, 'rd');
  assert.ok(!fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'panel', 'lib', 'qlog.js'), 'utf8').includes('swarm/'));
});
