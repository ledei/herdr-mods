// The pipeline rules: finish line, decisions, verdicts, designs, small jobs, model and effort, quota.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readMembers, readPlan, readPosts, updatePlan } from '../lib/store.mjs';

const step = (n, name, owner, owns, after) => `### Step ${n}: ${name}\n- owner: ${owner}\n- owns: ${owns}\n- done: tests pass\n${after ? `- after: ${after}\n` : ''}\n`;
const DONE = '## Done when\n- `npm test` ends with 0 failures\n\n';
const AGENTS = '## Agents\n- size: medium\n- core-dev (builder): claude opus high, because the lock is easy to get wrong\n- ui-dev (builder): claude sonnet medium, because it is routine work\n- check (verifier): claude opus high, because it has to find what others missed\n\n';
const STEPS = step(1, 'core', 'core-dev', 'src/core/') + step(2, 'ui', 'ui-dev', 'src/ui/');
const PLAN = `# Plan\n\n${STEPS}${DONE}${AGENTS}`;
const ONE = `# Plan\n\n${step(1, 'core', 'core-dev', 'src/core/')}${DONE}${AGENTS.replace(/- ui-dev.*\n/, '')}`;

/** A quest in a temporary home with made-up terminals and chats. `git: true` runs the real git; else there is no repo. */
function setup({ git = false, chat = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-pipe-')));
  const appHome = path.join(tmp, 'app');
  const cwd = path.join(tmp, 'repo');
  fs.mkdirSync(cwd);
  const sent = [];
  const calls = [];
  const live = new Map();
  const efforts = new Map();
  let n = 10;
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const exec = async (file, args, opts = {}) => {
    calls.push([path.basename(file), ...args]);
    if (file === 'which') return ok(`/bin/${args[0]}\n`);
    if (file === 'memory_pressure') return ok('System-wide memory free percentage: 65%\n');
    if (file === 'git') {
      if (!git) return { code: 128, stdout: '', stderr: 'not a git repository' };
      try { return ok(execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); } catch (e) {
        if (opts.allowFail) return { code: e.status, stdout: String(e.stdout), stderr: String(e.stderr) };
        throw e;
      }
    }
    if (file === 'hc') {
      if (args[0] === 'run') {
        const a = `t${++n}`;
        live.set(a, { address: a, state: 'live', status: 'idle', labels: { 'herdr-chat.chat': `c-${a}` } });
        return ok(JSON.stringify({ address: a }));
      }
      if (args[0] === 'kill') live.delete(args[1]);
      if (args[0] === 'send') sent.push({ to: args[1], text: args[2] });
      if (args[0] === 'get') return live.has(args[1]) ? ok(JSON.stringify(live.get(args[1]))) : { code: 1, stdout: '', stderr: '' };
      if (args[0] === 'ls') return ok(JSON.stringify({ terminals: [...live.values()] }));
      return ok();
    }
    // The chat host: `chat` says what this one accepts.
    const id = args[args.indexOf('--chat') + 1];
    if (args[0] === 'op' && args.includes('set_thinking')) {
      const { level } = JSON.parse(args.at(-1));
      if (chat.refuse) return { code: 1, stdout: '', stderr: `herdr-chat-host: ${chat.refuse}\n` };
      if (!chat.ignore) efforts.set(id, level);
      return ok('{}');
    }
    if (args[0] === 'inspect') return ok(JSON.stringify({ state: { phase: 'idle', thinking: efforts.get(id) ?? 'medium', capabilities: { thinkingLevels: chat.levels ?? ['low', 'medium', 'high', 'xhigh', 'max'] } } }));
    return ok('{}');
  };
  const make = (terminal) => createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: terminal, NOVA_WORKTREES_FILE: path.join(tmp, 'wt.md') } });
  const srv = make('t1');
  const planFile = path.join(tmp, 'my-plan.md');
  const write = (text) => fs.writeFileSync(planFile, text);
  write(PLAN);
  const s = { tmp, appHome, cwd, sent, calls, live, srv, make, planFile, write };
  s.call = (tool, args = {}) => srv.callTool(tool, { swarm_id: s.id, ...args });
  s.start = async (args = {}) => { s.id = (await srv.callTool('swarm_plan', { title: 'Q', cwd, coordinator_terminal: 't1', plan_file: planFile, ...args })).swarmId; return s; };
  s.approve = async (args = {}) => {
    await s.start(args);
    const r = await s.call('swarm_propose');
    assert.deepEqual(r.failures ?? [], []);
    await srv.approve(s.id);
    return s;
  };
  s.replan = (args) => s.call('swarm_plan', { title: 'Q', ...args });
  s.add = (name, args = {}) => s.call('swarm_add', { name, workspace: 'split', brief: 'b', task: 't', ...args });
  s.check = (name = 'check', args = {}) => s.add(name, { workspace: 'reviewer', ...args });
  s.post = (from, text, kind = 'done', args = {}) => s.call('swarm_post', { from, to: ['coordinator'], text, kind, ...args });
  s.failures = async (text) => { if (text) write(text); return ((await s.call('swarm_propose')).failures ?? []).join('\n'); };
  s.plan = () => readPlan(appHome, s.id);
  s.members = () => readMembers(appHome, s.id).members;
  s.posts = () => readPosts(appHome, s.id);
  s.edit = (f) => updatePlan(appHome, s.id, f);
  return s;
}

// ---- Which quests follow these rules ----

test('rules: a gated quest gets the new rules when it is created, and no later swarm_plan call takes them away', async () => {
  const s = await setup().start();
  assert.equal(s.plan().rules, 1);
  const tries = [{}, { plan_file: '' }, { approval: true }, { tasks: { a: 'b' }, failover: [] }, { coordinator_terminal: 't1' }];
  for (const args of tries) { await s.replan(args); assert.equal(s.plan().rules, 1, JSON.stringify(args)); }
  await assert.rejects(s.replan({ approval: false }), /gated/);
  await assert.rejects(s.replan({ rules: 0 }), /Unknown argument/);
  await s.make('t9').callTool('swarm_plan', { swarm_id: s.id, title: 'Q', coordinator_terminal: 't9' });
  assert.equal(s.plan().rules, 1, 'a new session that takes the seat keeps them');
});

test('rules: a quest made before them stays without, and swarm_plan keeps fields it does not know', async () => {
  const s = await setup().start();
  s.edit((p) => { delete p.rules; p.fromLater = { a: 1 }; });
  await s.replan({ goal_line: 'x' });
  assert.equal(s.plan().rules, undefined);
  assert.deepEqual(s.plan().fromLater, { a: 1 });
  await s.replan({ failover: ['claude'] });
  await s.replan({ plan_file: '' });
  assert.equal(path.basename(s.plan().planFile), 'plan.md', 'a cleared plan_file does not come back');
});
