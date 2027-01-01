import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  appendPost,
  buildSubagentLaunch,
  bypassModeFor,
  diagnoseStall,
  parseAgyModels,
  parseMemoryPressure,
  parseMentions,
  pickFallbackProvider,
  readMembers,
  readPlan,
  readPosts,
  resolveSwitchTargets,
  updateMembers,
  updatePlan,
  validateName,
  withSwarmLock,
} from '../lib/store.mjs';
import { createServer } from '../bin/herdr-swarm.mjs';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const SWARM_BIN = path.join(REPO, 'swarm', 'bin', 'herdr-swarm.mjs');

const AGY_MODELS_FIXTURE = [
  'Fetching available models...',
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
  'gemini-4-carbon-high\tGemini 4 Carbon (High)',
  'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
  'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
  'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  'gemini-pro-orchestrator-argon\tOrchestrator (Argon)',
  'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  'claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)',
  'claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)',
  'claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)',
].join('\n');

function mkTmp(prefix = 'herdr-swarm-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function realExec(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd: opts.cwd, timeout: opts.timeout ?? 15000 }, (err, stdout, stderr) => {
      const res = {
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      };
      if (!err || opts.allowFail) return resolve(res);
      const e = new Error(`${file} ${args.join(' ')} failed: ${stderr || stdout || err.message}`);
      e.code = res.code;
      reject(e);
    });
  });
}

test('parseAgyModels preserves all 20 models including Orchestrator and Claude 5.5', () => {
  const models = parseAgyModels(AGY_MODELS_FIXTURE);
  assert.equal(models.length, 20);
  assert.equal(models.find((m) => m.id === 'gemini-pro-orchestrator')?.tier, 'orchestrator');
  assert.equal(models.find((m) => m.id === 'gemini-pro-orchestrator-argon')?.tier, 'orchestrator');
  assert.equal(models.find((m) => m.id === 'gemini-4-carbon-high')?.tier, 'flagship');
  assert.equal(models.find((m) => m.id === 'claude-opus-5-5-high')?.tier, 'flagship');
  assert.equal(models.find((m) => m.id === 'gemini-4-neon-high')?.tier, 'fast');
  assert.equal(models.find((m) => m.id === 'gemini-4-neon-low')?.tier, 'lightweight');
});

test('validateName enforces roster rules and parseMentions resolves @all, @coordinator, groups, and skips emails', () => {
  for (const good of ['a', 'auth-fix', 'fix_1', 'worker-24']) {
    assert.equal(validateName(good), good);
  }
  for (const bad of ['', 'all', 'coordinator', 'coordinator-1', '-lead', 'BadCase', '@at', 'x'.repeat(25)]) {
    assert.throws(() => validateName(bad));
  }

  const members = {
    'fix-1': { status: 'working' },
    'fix-2': { status: 'idle' },
    'fix-3': { status: 'killed' },
    verifier: { status: 'idle' },
  };
  assert.deepEqual(
    parseMentions('Ping @fix and @verifier; ignore dev@example.com, check @coordinator.', members),
    ['fix-1', 'fix-2', 'verifier', 'coordinator'],
  );
  assert.deepEqual(parseMentions('@all update', members), ['coordinator', 'fix-1', 'fix-2', 'verifier']);
});

test('parseMemoryPressure and buildSubagentLaunch handle all three providers cleanly', () => {
  assert.equal(parseMemoryPressure('File I/O:\nSystem-wide memory free percentage: 58%\n'), 58);
  assert.equal(parseMemoryPressure('no stats'), null);

  const c = buildSubagentLaunch({ provider: 'claude', model: 'opus', bypass: true, subagentBin: '/bin/sub', cwd: '/repo' });
  assert.deepEqual(c.argv, ['/bin/sub', '--provider', 'claude', '--cwd', '/repo', '--', '--model', 'opus', '--dangerously-skip-permissions']);
  assert.equal(c.postReadyCommand, null);

  const x = buildSubagentLaunch({ provider: 'codex', model: 'gpt-5', bypass: true, subagentBin: '/bin/sub', cwd: '/repo' });
  assert.deepEqual(x.argv, ['/bin/sub', '--provider', 'codex', '--cwd', '/repo', '--', '-c', 'model=gpt-5', '--dangerously-bypass-approvals-and-sandbox']);
  assert.equal(x.postReadyCommand, null);

  const a = buildSubagentLaunch({ provider: 'agy', model: 'gemini-4-neon-high', bypass: true, subagentBin: '/bin/sub', cwd: '/repo' });
  assert.deepEqual(a.argv, ['/bin/sub', '--provider', 'agy', '--cwd', '/repo', '--', '--dangerously-skip-permissions']);
  assert.equal(a.postReadyCommand, '/model agy/gemini-4-neon-high');
});

test('watchdog: only the coordinator process watches; an early pass after swarm_add auto-fails over once', async () => {
  const tmp = mkTmp();
  try {
    const appHome = path.join(tmp, 'herdr-app');
    const repoRoot = path.join(tmp, 'repo');
    fs.mkdirSync(repoRoot, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: repoRoot });
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'init\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot });
    const sub = path.join(tmp, 'sub');
    const host = path.join(tmp, 'host');
    fs.writeFileSync(sub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(host, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    let n = 80;
    let rateLimit = null;
    const delays = [];
    const live = new Map();
    const switches = [];
    const fakeExec = async (file, args, opts = {}) => {
      if (file === 'git') return realExec(file, args, opts);
      if (file === 'which') return args[0] === 'agy' ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
      if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
      if (file === host) {
        if (args[0] === 'op' && args.includes('switch_provider')) {
          switches.push(JSON.parse(args.at(-1)).provider);
          await new Promise((r) => setTimeout(r, delays.length ? delays.shift() : 60));
          return { code: 0, stdout: '{}', stderr: '' };
        }
        return { code: 0, stdout: JSON.stringify({ state: { phase: 'idle', rateLimit } }), stderr: '' };
      }
      if (file === 'hc') {
        const sub2 = args[0];
        if (sub2 === 'run') {
          const addr = `t${++n}`;
          live.set(addr, { address: addr, state: 'live', status: 'working', labels: { 'herdr-chat.chat': `c-${addr}` } });
          return { code: 0, stdout: JSON.stringify({ address: addr }), stderr: '' };
        }
        if (sub2 === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
        if (sub2 === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()].map(({ labels: _l, ...r }) => r) }), stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      }
      throw new Error(`Unexpected ${file} ${args.join(' ')}`);
    };
    const mk = (extra = {}) => createServer({
      appHome, exec: fakeExec, platform: 'darwin', watchdogMs: 0,
      env: { ...process.env, NOVA_WORKTREES_FILE: path.join(tmp, 'wt.md'), HC_TERMINAL_ID: 't99', HERDR_CHAT_SUBAGENT: sub, HERDR_CHAT_HOST: host },
      ...extra,
    });
    const coord = mk({ earlyPassMs: [40] });
    const plan = await coord.callTool('swarm_plan', { approval: false, title: 'W', cwd: repoRoot, failover: ['claude'], auto_failover: true });
    const w = await coord.callTool('swarm_add', { swarm_id: plan.swarmId, name: 'cx', provider: 'codex', workspace: 'reviewer', brief: 'go' });
    // The worker fails within seconds, long before the first 180s tick.
    live.get(w.terminal).status = 'idle';
    rateLimit = { provider: 'codex', message: "You've hit your usage limit" };
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(switches, ['claude']);

    // A worker's process (fresh server) never watches; the coordinator's does.
    rateLimit = { provider: 'claude', message: 'usage limit again' };
    const worker = mk();
    await worker.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'cx', text: 'status' });
    await worker.callTool('swarm_read', { swarm_id: plan.swarmId, reader: 'cx' });
    assert.deepEqual(await worker.runWatchdogTick(), []);
    const alerted = path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'watchdog.json');
    const before = fs.readFileSync(alerted, 'utf8');
    fs.linkSync(alerted, `${alerted}.link`);
    await worker.callTool('swarm_read', { swarm_id: plan.swarmId, reader: 'coordinator' });
    assert.equal((await worker.runWatchdogTick()).some((a) => a.kind === 'rate-limit'), true);
    // Replaced whole, never written over: whoever reads it in the middle, or after a crash, has the old one or the new one.
    assert.match(fs.readFileSync(alerted, 'utf8'), /claude:usage limit again/);
    assert.equal(fs.readFileSync(`${alerted}.link`, 'utf8'), before);

    // A worker process reading with no reader does not start a watchdog.
    rateLimit = { provider: 'claude', message: 'usage limit third' };
    const worker2 = createServer({
      appHome, exec: fakeExec, platform: 'darwin', watchdogMs: 0,
      env: { ...process.env, HC_TERMINAL_ID: 't777', HERDR_CHAT_SUBAGENT: sub, HERDR_CHAT_HOST: host },
    });
    await worker2.callTool('swarm_read', { swarm_id: plan.swarmId });
    assert.deepEqual(await worker2.runWatchdogTick(), []);

    // Overlap: B (all) is slow on its first member; A switches the second member meanwhile; B must then skip it.
    const plan2 = await coord.callTool('swarm_plan', { approval: false, title: 'W2', cwd: repoRoot, failover: ['claude'], auto_failover: false });
    await coord.callTool('swarm_add', { swarm_id: plan2.swarmId, name: 'zz', provider: 'claude', workspace: 'reviewer', brief: 'a' });
    await coord.callTool('swarm_add', { swarm_id: plan2.swarmId, name: 'cx2', provider: 'claude', workspace: 'reviewer', brief: 'b' });
    delays.push(250, 10);
    const bP = coord.callTool('swarm_switch', { swarm_id: plan2.swarmId, name: 'all', provider: 'codex' });
    await new Promise((r) => setTimeout(r, 40));
    const aR = await coord.callTool('swarm_switch', { swarm_id: plan2.swarmId, name: 'cx2', provider: 'codex' });
    const bR = await bP;
    assert.equal(aR.switched.length, 1);
    assert.deepEqual(bR.switched.map((x) => x.name), ['zz']);
    assert.ok(bR.skipped.some((x) => x.name === 'cx2' && /already switched/.test(x.reason)));

    // Concurrent switches for one member run once.
    const cur = JSON.parse(fs.readFileSync(path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'members.json'), 'utf8')).members.cx.provider;
    const other = cur === 'claude' ? 'codex' : 'claude';
    const [a, b] = await Promise.all([
      coord.callTool('swarm_switch', { swarm_id: plan.swarmId, name: 'cx', provider: other }),
      coord.callTool('swarm_switch', { swarm_id: plan.swarmId, name: 'cx', provider: other }),
    ]);
    assert.equal(a.switched.length + b.switched.length, 1);
    assert.ok([...a.skipped, ...b.skipped].some((x) => /in progress/.test(x.reason)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseMentions ignores names inside backticks, double quotes and fenced blocks', () => {
  const members = { other: { status: 'idle' } };
  assert.deepEqual(parseMentions('see `@other` here', members), []);
  assert.deepEqual(parseMentions('he said "@other will do it"', members), []);
  assert.deepEqual(parseMentions('x\n```\n@other\n```\ny', members), []);
  assert.deepEqual(parseMentions('real @other and `@other`', members), ['other']);
});

test('swarm_kill reports an artifact copy failure and keeps the worktree', async () => {
  const tmp = mkTmp();
  try {
    const appHome = path.join(tmp, 'herdr-app');
    const repoRoot = path.join(tmp, 'repo');
    fs.mkdirSync(repoRoot, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: repoRoot });
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'init\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot });
    const sub = path.join(tmp, 'sub');
    fs.writeFileSync(sub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    let n = 60;
    const fakeExec = async (file, args, opts = {}) => {
      if (file === 'git') return realExec(file, args, opts);
      if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
      if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
      if (file === 'hc') return { code: 0, stdout: args[0] === 'run' ? JSON.stringify({ address: `t${++n}` }) : '', stderr: '' };
      throw new Error(`Unexpected ${file}`);
    };
    const reg = path.join(tmp, 'worktrees.md');
    const srv = createServer({
      appHome, exec: fakeExec, platform: 'darwin', watchdogMs: 0,
      env: { ...process.env, NOVA_WORKTREES_FILE: reg, HC_TERMINAL_ID: 't99', HERDR_CHAT_SUBAGENT: sub },
    });
    const plan = await srv.callTool('swarm_plan', { approval: false, title: 'K', cwd: repoRoot });
    await srv.callTool('swarm_add', { swarm_id: plan.swarmId, name: 'cx', provider: 'claude', workspace: 'worktree', brief: 'w' });
    const wt = JSON.parse(fs.readFileSync(path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'members.json'), 'utf8')).members.cx.worktreePath;
    fs.mkdirSync(path.join(wt, 'logs'));
    fs.writeFileSync(path.join(wt, 'logs', 'a.log'), 'x');
    // A file where the artifacts directory should go makes the copy fail.
    fs.mkdirSync(path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'artifacts'), { recursive: true });
    fs.writeFileSync(path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'artifacts', 'cx'), 'blocker');
    const r = await srv.callTool('swarm_kill', { swarm_id: plan.swarmId, name: 'cx' });
    assert.equal(r.failed?.[0]?.name, 'cx');
    assert.ok((await srv.callTool('swarm_read', { swarm_id: plan.swarmId })).posts.some((p) => p.kind === 'blocked' && p.text.includes('kept its worktree')));
    assert.ok(fs.existsSync(wt));
    assert.ok(fs.readFileSync(reg, 'utf8').includes('cx') || fs.readFileSync(reg, 'utf8').includes(path.basename(wt)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('diagnoseStall ignores done/review/info posts and VERIFIED text', () => {
  const members = { verifier: { terminal: 't12', status: 'idle', lastReadSeq: 0 } };
  const liveMap = { t12: { state: 'live', status: 'done' } };
  const posts = [
    { seq: 1, from: 'w', to: ['verifier'], kind: 'done', text: '@verifier TOUCHED: a.js' },
    { seq: 2, from: 'w', to: ['verifier'], kind: 'review', text: '@verifier please review?' },
    { seq: 3, from: 'w', to: ['verifier'], kind: 'info', text: '@verifier fyi' },
    { seq: 4, from: 'w', to: ['verifier'], kind: 'message', text: 'VERIFIED @verifier all green' },
  ];
  assert.equal(diagnoseStall({ members, liveMap, posts, coordinatorLastReadSeq: 0 }), null);
  const asks = [...posts, { seq: 5, from: 'w', to: ['verifier'], kind: 'message', text: '@verifier can you check this?' }];
  assert.deepEqual(diagnoseStall({ members, liveMap, posts: asks, coordinatorLastReadSeq: 0 }).unreadMentions, { verifier: [5] });
});

test('swarm_post `to` skips body parsing; codex usage-limit error auto-fails over; kill saves logs/ and shots/', async () => {
  const tmp = mkTmp();
  try {
    const appHome = path.join(tmp, 'herdr-app');
    const repoRoot = path.join(tmp, 'repo');
    fs.mkdirSync(repoRoot, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: repoRoot });
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'init\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot });
    const subagentBin = path.join(tmp, 'sub');
    const hostBin = path.join(tmp, 'host');
    fs.writeFileSync(subagentBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(hostBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    let nextSeq = 40;
    let rateLimit = null;
    const live = new Map();
    const sends = [];
    const switched = [];
    const fakeExec = async (file, args, opts = {}) => {
      if (file === 'git') return realExec(file, args, opts);
      if (file === 'which') return args[0] === 'agy' ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
      if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
      if (file === hostBin) {
        if (args[0] === 'op' && args.includes('switch_provider')) {
          switched.push(JSON.parse(args.at(-1)).provider);
          return { code: 0, stdout: JSON.stringify({ checkpointPrepared: true }), stderr: '' };
        }
        return { code: 0, stdout: JSON.stringify({ state: { phase: 'idle', rateLimit } }), stderr: '' };
      }
      if (file === 'hc') {
        const sub = args[0];
        if (sub === 'run') {
          const addr = `t${++nextSeq}`;
          live.set(addr, { address: addr, state: 'live', status: 'working', labels: { 'herdr-chat.chat': `c-${addr}` } });
          return { code: 0, stdout: JSON.stringify({ address: addr }), stderr: '' };
        }
        if (sub === 'send') { sends.push(args[1]); return { code: 0, stdout: '', stderr: '' }; }
        if (sub === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
        if (sub === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()].map(({ labels: _l, status_detail: _s, ...r }) => r) }), stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      }
      throw new Error(`Unexpected ${file} ${args.join(' ')}`);
    };
    const srv = createServer({
      appHome, exec: fakeExec, platform: 'darwin', watchdogMs: 0,
      env: { ...process.env, NOVA_WORKTREES_FILE: path.join(tmp, 'worktrees.md'), HC_TERMINAL_ID: 't99', HERDR_CHAT_SUBAGENT: subagentBin, HERDR_CHAT_HOST: hostBin },
    });
    const plan = await srv.callTool('swarm_plan', { approval: false, title: 'Mix', cwd: repoRoot, failover: ['claude'], auto_failover: true });
    const w = await srv.callTool('swarm_add', { swarm_id: plan.swarmId, name: 'cx', provider: 'codex', workspace: 'worktree', bypass: true, brief: 'work' });
    await srv.callTool('swarm_add', { swarm_id: plan.swarmId, name: 'other', provider: 'claude', workspace: 'reviewer', brief: 'x' });

    // `to` given: backticked @other in the body wakes nobody.
    sends.length = 0;
    const quoted = await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'coordinator', text: 'the mention `@other` is just text', to: [] });
    assert.deepEqual(quoted.mentions, []);
    assert.equal(sends.length, 0);
    const addressed = await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'coordinator', text: 'hello', to: ['other'] });
    assert.deepEqual(addressed.mentions, ['other']);

    // codex stops idle with a usage-limit message (not status error): watchdog switches it.
    const t = live.get(w.terminal);
    t.status = 'idle';
    rateLimit = { provider: 'codex', message: "You've hit your usage limit. Try again at Jan 16th." };
    const alerts = await srv.runWatchdogTick();
    assert.ok(alerts.some((a) => a.kind === 'rate-limit' && a.worker === 'cx' && a.autoSwitched));
    assert.deepEqual(switched, ['claude']);
    // The alerted key is on disk: a fresh server (MCP restart) does not alert again for the same limit.
    assert.ok(fs.existsSync(path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'watchdog.json')));

    // kill: untracked logs/ and shots/ are saved aside, source changes still refuse.
    const members = JSON.parse(fs.readFileSync(path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'members.json'), 'utf8'));
    const wt = members.members.cx.worktreePath;
    fs.mkdirSync(path.join(wt, 'logs'));
    fs.writeFileSync(path.join(wt, 'logs', 'a.log'), 'noise');
    fs.mkdirSync(path.join(wt, 'shots'));
    fs.writeFileSync(path.join(wt, 'shots', 'a.png'), 'png');
    fs.writeFileSync(path.join(wt, 'src.txt'), 'real work');
    await assert.rejects(srv.callTool('swarm_kill', { swarm_id: plan.swarmId, name: 'cx' }), /uncommitted/);
    fs.rmSync(path.join(wt, 'src.txt'));
    await srv.callTool('swarm_kill', { swarm_id: plan.swarmId, name: 'cx' });
    const art = path.join(appHome, 'data', 'herdr-swarm', plan.swarmId, 'artifacts', 'cx');
    assert.equal(fs.readFileSync(path.join(art, 'logs', 'a.log'), 'utf8'), 'noise');
    assert.ok(fs.existsSync(path.join(art, 'shots', 'a.png')));
    assert.equal(fs.existsSync(wt), false);
    await srv.callTool('swarm_kill', { swarm_id: plan.swarmId, name: 'all', force: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('diagnoseStall: whoever is gone is not idle but stopped, unless it had finished; hc that does not answer says nothing', () => {
  const members = { build: { terminal: 't1' }, check: { terminal: 't2' }, done: { terminal: 't3' } };
  const posts = [{ seq: 1, from: 'done', to: ['coordinator'], kind: 'done', text: 'x' }, { seq: 2, from: 'check', to: ['build', 'done'], kind: 'message', text: 'can you look?' }];
  const ended = { state: 'finished', status: null, reason: 'stopped_by_restart' };
  const of = (liveMap, read = 2) => diagnoseStall({ members, liveMap, posts, coordinatorLastReadSeq: read });
  const all = of({ t1: ended, t2: ended, t3: ended });
  assert.deepEqual([all.stopped, all.unreadMentions], [['build', 'check'], {}]);
  assert.match(all.reason, /^@build, @check stopped/);
  assert.doesNotMatch(all.reason, /idle|@done/);
  assert.match(of({ t1: ended, t2: ended, t3: ended }, 1).reason, /unaddressed posts #2/);
  assert.doesNotMatch(of({ t1: ended, t2: ended, t3: ended }, 1).reason, /idle/);
  const some = of({ t1: ended, t2: { state: 'live', status: 'idle' }, t3: { state: 'live', status: 'idle' } });
  assert.deepEqual([some.stopped, some.unreadMentions], [['build'], { done: [2] }]);
  assert.equal(of({ t1: ended, t2: { state: 'live', status: 'working' }, t3: ended }), null, 'as long as somebody works');
  assert.deepEqual(of({}).stopped, [], 'hc did not answer');
});
test('diagnoseStall stays quiet while active and pinpoints unread mentions when idle', () => {
  const members = {
    'auth-fix': { terminal: 't11', status: 'working', lastReadSeq: 1 },
    verifier: { terminal: 't12', status: 'idle', lastReadSeq: 1 },
  };
  const posts = [
    { seq: 1, from: 'coordinator', to: ['auth-fix'], kind: 'brief' },
    { seq: 2, from: 'auth-fix', to: ['verifier'], kind: 'message', text: '@verifier can you review?' },
  ];

  // Active worker -> not stalled
  assert.equal(
    diagnoseStall({
      members,
      liveMap: { t11: { state: 'live', status: 'working' }, t12: { state: 'live', status: 'done' } },
      posts,
      coordinatorLastReadSeq: 2,
    }),
    null,
  );

  // All workers idle with unaddressed post #2 & unread mention for @verifier
  const d = diagnoseStall({
    members,
    liveMap: { t11: { state: 'live', status: 'done' }, t12: { state: 'live', status: 'done' } },
    posts,
    coordinatorLastReadSeq: 1,
  });
  assert.equal(d.stalled, true);
  assert.deepEqual(d.unaddressedSeqs, [2]);
  assert.deepEqual(d.unreadMentions, { verifier: [2] });
});

test('MCP lifecycle, worktree safety guard, 0-token watchdog, and nested /swarm launch', async () => {
  const tmp = mkTmp();
  try {
    const appHome = path.join(tmp, 'herdr-app');
    const repoRoot = path.join(tmp, 'repo');
    fs.mkdirSync(repoRoot, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoRoot });
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'init\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot });

    const subagentBin = path.join(tmp, 'herdr-chat-subagent');
    fs.writeFileSync(subagentBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    let nextSeq = 10;
    let memFreePct = 60;
    const hcCalls = [];
    const liveTerminals = new Map();

    const fakeExec = async (file, args, opts = {}) => {
      if (file === 'git') return realExec(file, args, opts);
      if (file === 'agy' && args[0] === 'models') return { code: 0, stdout: AGY_MODELS_FIXTURE, stderr: '' };
      if (file === 'memory_pressure') return { code: 0, stdout: `System-wide memory free percentage: ${memFreePct}%\n`, stderr: '' };
      if (file === 'hc') {
        hcCalls.push(args);
        const sub = args[0];
        if (sub === 'run') {
          const addr = `t${++nextSeq}`;
          const nameIdx = args.indexOf('--name');
          const name = nameIdx >= 0 ? args[nameIdx + 1] : addr;
          liveTerminals.set(addr, { address: addr, name, state: 'live', status: 'working', turn: 0 });
          return { code: 0, stdout: JSON.stringify({ address: addr, name }), stderr: '' };
        }
        if (sub === 'wait') return { code: 0, stdout: 'sub-agent chat\n', stderr: '' };
        if (sub === 'send') return { code: 0, stdout: '', stderr: '' };
        if (sub === 'kill') {
          const t = liveTerminals.get(args[1]);
          if (t) { t.state = 'killed'; t.status = 'exited'; }
          return { code: 0, stdout: '', stderr: '' };
        }
        if (sub === 'ls') {
          return { code: 0, stdout: JSON.stringify({ terminals: [...liveTerminals.values()] }), stderr: '' };
        }
      }
      throw new Error(`Unexpected command ${file} ${args.join(' ')}`);
    };

    const srv = createServer({
      appHome,
      exec: fakeExec,
      platform: 'darwin',
      watchdogMs: 0,
      env: { ...process.env, NOVA_WORKTREES_FILE: path.join(tmp, 'worktrees.md'), HC_TERMINAL_ID: 't99', HERDR_CHAT_SUBAGENT: subagentBin },
    });

    // JSON-RPC handshake + tools/list
    const init = await srv.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    assert.equal(init.result.serverInfo.name, 'herdr-swarm');
    const tools = await srv.handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.deepEqual(
      tools.result.tools.map((t) => t.name),
      ['swarm_models', 'swarm_list', 'swarm_plan', 'swarm_council', 'swarm_propose', 'swarm_decide', 'swarm_report', 'swarm_add', 'swarm_side_quest', 'swarm_post', 'swarm_read', 'swarm_switch', 'swarm_kill'],
    );

    // 1. swarm_plan
    const planCall = await srv.handleJsonRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'swarm_plan', arguments: { approval: false, title: 'Auth Fix', goal_line: 'Lock refresh once', cwd: repoRoot } },
    });
    const planData = JSON.parse(planCall.result.content[0].text);
    const swarmId = planData.swarmId;
    assert.equal(planData.coordinator.terminal, 't99');

    // 2. swarm_add (agy worktree + model override)
    const addAuth = await srv.callTool('swarm_add', {
      swarm_id: swarmId,
      name: 'auth-fix',
      provider: 'agy',
      model: 'gemini-4-neon-high',
      workspace: 'worktree',
      bypass: true,
      brief: 'Fix refresh race in src/auth.ts',
    });
    assert.equal(addAuth.terminal, 't11');
    assert.ok(fs.existsSync(addAuth.worktreePath));
    // Verify /model agy/gemini-4-neon-high sent before brief
    const authSends = hcCalls.filter((c) => c[0] === 'send' && c[1] === 't11').map((c) => c[2]);
    assert.equal(authSends[0], '/model agy/gemini-4-neon-high');
    assert.match(authSends[1], /<swarm id="/);

    // 3. swarm_add (nested_swarm agy slice puts /swarm at index 0)
    const addNested = await srv.callTool('swarm_add', {
      swarm_id: swarmId,
      name: 'ui-slice',
      provider: 'agy',
      workspace: 'worktree',
      nested_swarm: true,
      brief: 'Update cards',
    });
    const nestedSends = hcCalls.filter((c) => c[0] === 'send' && c[1] === addNested.terminal).map((c) => c[2]);
    assert.ok(nestedSends[0].startsWith('/swarm '), 'expected /swarm at index 0 for nested_swarm');

    // 4. swarm_add (codex reviewer)
    const addVer = await srv.callTool('swarm_add', {
      swarm_id: swarmId,
      name: 'verifier',
      provider: 'codex',
      role: 'verifier',
      workspace: 'reviewer',
      brief: 'Verify auth-fix worktree changes',
    });
    assert.equal(addVer.terminal, 't13');

    // Memory guard triggers when free RAM < 25%
    memFreePct = 18;
    await assert.rejects(
      () => srv.callTool('swarm_add', { swarm_id: swarmId, name: 'docs', provider: 'claude', workspace: 'split', brief: 'Docs' }),
      /memory_pressure free is 18%/,
    );
    memFreePct = 60;

    // 5. swarm_post wakes @verifier via hc send
    const postRes = await srv.callTool('swarm_post', {
      swarm_id: swarmId,
      from: 'auth-fix',
      text: '@verifier Lock ready, check race?',
    });
    assert.deepEqual(postRes.mentions, ['verifier']);
    assert.equal(postRes.delivered.length, 1);
    assert.equal(postRes.delivered[0].terminal, 't13');

    // 6. Watchdog pings coordinator once when all live workers go idle with unread post
    for (const t of liveTerminals.values()) t.status = 'done';
    const alerts1 = await srv.runWatchdogTick();
    assert.equal(alerts1.length, 1);
    assert.equal(alerts1[0].delivered, true);
    const coordPings = hcCalls.filter((c) => c[0] === 'send' && c[1] === 't99' && c[2].includes('[stall]'));
    assert.equal(coordPings.length, 1);
    const alerts2 = await srv.runWatchdogTick();
    assert.equal(alerts2.length, 0);

    // 7. swarm_kill safety guard: blocks dirty tree and unmerged commit, allows after merge or force
    fs.writeFileSync(path.join(addAuth.worktreePath, 'auth.ts'), 'export const locked = true;\n');
    await assert.rejects(() => srv.callTool('swarm_kill', { swarm_id: swarmId, name: 'auth-fix' }), (e) => /uncommitted changes/.test(e.message) && !/\/\w/.test(e.message) && /Commit and merge.*auth-fix/s.test(e.todo));

    execFileSync('git', ['add', 'auth.ts'], { cwd: addAuth.worktreePath });
    execFileSync('git', ['commit', '-m', 'add lock'], { cwd: addAuth.worktreePath });
    await assert.rejects(() => srv.callTool('swarm_kill', { swarm_id: swarmId, name: 'auth-fix' }), /unmerged commit/);

    // Merge auth-fix branch into main repo -> clean swarm_kill succeeds without force
    execFileSync('git', ['merge', '--ff-only', addAuth.branch], { cwd: repoRoot });
    const killClean = await srv.callTool('swarm_kill', { swarm_id: swarmId, name: 'auth-fix' });
    assert.equal(killClean.killed.length, 1);
    assert.equal(fs.existsSync(addAuth.worktreePath), false);

    // Force-kill remaining workers
    const killAll = await srv.callTool('swarm_kill', { swarm_id: swarmId, name: 'all', force: true });
    assert.equal(killAll.remainingActive, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('herdr-swarm stdio MCP responds cleanly to initialize + tools/list + call', () => {
  const tmp = mkTmp();
  try {
    const reqs = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'swarm_list', arguments: {} } }),
    ].join('\n') + '\n';
    const r = spawnSync(process.execPath, [SWARM_BIN, 'mcp'], {
      input: reqs,
      encoding: 'utf8',
      env: { ...process.env, HERDR_APP_HOME: tmp },
    });
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.equal(lines[1].result.tools.length, 13);
    assert.deepEqual(JSON.parse(lines[2].result.content[0].text), { swarms: [] });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('failover helpers pickFallbackProvider, bypassModeFor, and resolveSwitchTargets handle any provider subset', () => {
  assert.equal(bypassModeFor('claude'), 'bypassPermissions');
  assert.equal(bypassModeFor('codex'), 'full');
  assert.equal(bypassModeFor('agy'), 'auto');
  assert.equal(bypassModeFor('unknown'), null);

  assert.equal(pickFallbackProvider({ currentProvider: 'agy', availableProviders: ['claude', 'codex'] }), 'claude');
  assert.equal(pickFallbackProvider({ currentProvider: 'agy', availableProviders: ['codex'] }), 'codex');
  assert.equal(
    pickFallbackProvider({ currentProvider: 'agy', availableProviders: ['claude', 'codex'], failover: ['codex', 'claude'] }),
    'codex',
  );
  assert.equal(
    pickFallbackProvider({ currentProvider: 'agy', availableProviders: ['claude', 'codex'], tried: ['claude'] }),
    'codex',
  );
  assert.equal(pickFallbackProvider({ currentProvider: 'claude', availableProviders: ['claude'] }), null);

  const members = {
    'fix-1': { status: 'working', provider: 'agy' },
    'fix-2': { status: 'idle', provider: 'claude' },
    'fix-3': { status: 'killed', provider: 'agy' },
    verifier: { status: 'idle', provider: 'codex' },
  };
  assert.deepEqual(resolveSwitchTargets(members, 'all'), ['fix-1', 'fix-2', 'verifier']);
  assert.deepEqual(resolveSwitchTargets(members, 'all', 'agy'), ['fix-1']);
  assert.deepEqual(resolveSwitchTargets(members, '@fix'), ['fix-1', 'fix-2']);
  assert.deepEqual(resolveSwitchTargets(members, 'fix', 'agy'), ['fix-1']);
  assert.deepEqual(resolveSwitchTargets(members, 'verifier'), ['verifier']);
});

test('zero-agy mode, swarm_switch failover, rate-limit detection, and watchdog auto_failover', async () => {
  const tmp = mkTmp();
  try {
    const appHome = path.join(tmp, 'herdr-app');
    const repoRoot = path.join(tmp, 'repo');
    fs.mkdirSync(repoRoot, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoRoot });
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'init\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot });

    const subagentBin = path.join(tmp, 'herdr-chat-subagent');
    const hostBin = path.join(tmp, 'herdr-chat-host');
    fs.writeFileSync(subagentBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(hostBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    let nextSeq = 20;
    let agyInstalled = false;
    const liveTerminals = new Map();
    const rateLimitedChats = new Map();
    const hostCalls = [];
    const hcCalls = [];

    const fakeExec = async (file, args, opts = {}) => {
      if (file === 'git') return realExec(file, args, opts);
      if (file === 'which') {
        const bin = args[0];
        if (bin === 'claude') return { code: 0, stdout: '/usr/local/bin/claude\n', stderr: '' };
        if (bin === 'codex') return { code: 0, stdout: '/usr/local/bin/codex\n', stderr: '' };
        if (bin === 'agy' && agyInstalled) return { code: 0, stdout: '/usr/local/bin/agy\n', stderr: '' };
        return { code: 1, stdout: '', stderr: '' };
      }
      if (file === 'agy' && args[0] === 'models') {
        if (!agyInstalled) return { code: 127, stdout: '', stderr: 'agy: command not found' };
        return { code: 0, stdout: AGY_MODELS_FIXTURE, stderr: '' };
      }
      if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
      if (file === hostBin) {
        hostCalls.push(args);
        const cmd = args[0];
        const chatIdx = args.indexOf('--chat');
        const chatId = chatIdx >= 0 ? args[chatIdx + 1] : null;
        if (cmd === 'inspect') {
          const waitIdx = args.indexOf('--wait');
          if (waitIdx >= 0) return { code: 0, stdout: JSON.stringify({ state: { phase: 'idle' } }), stderr: '' };
          const rl = rateLimitedChats.get(chatId) ?? null;
          return { code: 0, stdout: JSON.stringify({ state: { phase: 'idle', rateLimit: rl } }), stderr: '' };
        }
        if (cmd === 'op' && args.includes('abort')) {
          return { code: 0, stdout: JSON.stringify({ aborted: true }), stderr: '' };
        }
        if (cmd === 'op' && args.includes('switch_provider')) {
          const payload = JSON.parse(args[args.length - 1]);
          rateLimitedChats.delete(chatId);
          return {
            code: 0,
            stdout: JSON.stringify({ provider: payload.provider, checkpointPrepared: true, checkpointPath: `/tmp/${chatId}.md` }),
            stderr: '',
          };
        }
      }
      if (file === 'hc') {
        hcCalls.push(args);
        const sub = args[0];
        if (sub === 'run') {
          const addr = `t${++nextSeq}`;
          const nameIdx = args.indexOf('--name');
          const name = nameIdx >= 0 ? args[nameIdx + 1] : addr;
          const chatId = `c-${addr}`;
          liveTerminals.set(addr, {
            address: addr,
            name,
            state: 'live',
            status: 'working',
            turn: 0,
            labels: { 'herdr-chat.chat': chatId },
          });
          return { code: 0, stdout: JSON.stringify({ address: addr, name }), stderr: '' };
        }
        if (sub === 'wait') return { code: 0, stdout: 'sub-agent chat\n', stderr: '' };
        if (sub === 'send') return { code: 0, stdout: '', stderr: '' };
        if (sub === 'label') return { code: 0, stdout: '', stderr: '' };
        if (sub === 'kill') {
          const t = liveTerminals.get(args[1]);
          if (t) { t.state = 'killed'; t.status = 'exited'; }
          return { code: 0, stdout: '', stderr: '' };
        }
        if (sub === 'get') {
          const t = liveTerminals.get(args[1]);
          return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: 'not found' };
        }
        if (sub === 'ls') {
          // Real `hc ls --all --json` omits labels; `hc get <addr> --json` provides them
          const summary = [...liveTerminals.values()].map(({ labels: _omit, ...rest }) => rest);
          return { code: 0, stdout: JSON.stringify({ terminals: summary }), stderr: '' };
        }
      }
      throw new Error(`Unexpected command ${file} ${args.join(' ')}`);
    };

    const srv = createServer({
      appHome,
      exec: fakeExec,
      platform: 'darwin',
      watchdogMs: 0,
      env: { ...process.env, NOVA_WORKTREES_FILE: path.join(tmp, 'worktrees.md'), HC_TERMINAL_ID: 't99', HERDR_CHAT_SUBAGENT: subagentBin, HERDR_CHAT_HOST: hostBin },
    });

    // 1. Zero-agy mode: swarm_models reports agyAvailable: false and only claude/codex
    const mNoAgy = await srv.callTool('swarm_models', {});
    assert.equal(mNoAgy.agyAvailable, false);
    assert.deepEqual(mNoAgy.availableProviders, ['claude', 'codex']);
    assert.equal(mNoAgy.recommendations.workers.agy, null);

    // swarm_plan without agy + swarm_add with omitted/auto provider picks claude cleanly
    const p1 = await srv.callTool('swarm_plan', { approval: false, title: 'No Agy Team', cwd: repoRoot, failover: ['claude', 'codex'], auto_failover: false });
    const wAuto = await srv.callTool('swarm_add', {
      swarm_id: p1.swarmId,
      name: 'api-fix',
      workspace: 'worktree',
      bypass: true,
      brief: 'Fix endpoint',
    });
    assert.equal(wAuto.provider, 'claude');
    assert.equal(wAuto.chatId, 'c-t21');

    // 2. Manual failover + rate-limit surfacing when agy IS installed and exhausts quota
    agyInstalled = true;
    const p2 = await srv.callTool('swarm_plan', { approval: false, title: 'Mixed Team', cwd: repoRoot, failover: ['claude', 'codex'], auto_failover: false });
    const w1 = await srv.callTool('swarm_add', {
      swarm_id: p2.swarmId,
      name: 'fix-1',
      provider: 'agy',
      workspace: 'worktree',
      bypass: true,
      brief: 'Work 1',
    });
    const w2 = await srv.callTool('swarm_add', {
      swarm_id: p2.swarmId,
      name: 'fix-2',
      provider: 'agy',
      workspace: 'worktree',
      bypass: false,
      brief: 'Work 2',
    });
    const w3 = await srv.callTool('swarm_add', {
      swarm_id: p2.swarmId,
      name: 'verifier',
      provider: 'codex',
      workspace: 'reviewer',
      brief: 'Verify',
    });

    // Simulate fix-1 hitting agy rate limit
    liveTerminals.get(w1.terminal).status = 'error';
    rateLimitedChats.set(w1.chatId, { provider: 'agy', message: 'Quota exhausted. Resets in 39m.' });

    const readRl = await srv.callTool('swarm_read', { swarm_id: p2.swarmId });
    assert.equal(readRl.members['fix-1'].rateLimited, true);
    assert.equal(readRl.members['fix-1'].failoverSuggestion.provider, 'claude');
    assert.equal(readRl.members['fix-2'].rateLimited, false);

    // Watchdog (auto_failover: false) alerts @coordinator once
    const manualAlerts = await srv.runWatchdogTick();
    assert.equal(manualAlerts.some((a) => a.kind === 'rate-limit' && a.worker === 'fix-1' && !a.autoSwitched), true);

    // swarm_switch all remaining agy workers (only_provider: 'agy') with abort + auto failover -> claude
    const swGroup = await srv.callTool('swarm_switch', {
      swarm_id: p2.swarmId,
      name: 'all',
      only_provider: 'agy',
      provider: 'auto',
      abort: true,
      reason: 'agy quota exhausted',
    });
    assert.equal(swGroup.switched.length, 2);
    assert.equal(swGroup.skipped.length, 0);
    assert.equal(swGroup.switched[0].to, 'claude');

    const fix1Payload = JSON.parse(
      hostCalls.find((c) => c[0] === 'op' && c.includes(w1.chatId) && c.includes('switch_provider')).at(-1),
    );
    assert.deepEqual(fix1Payload, { provider: 'claude', continueNow: true, mode: 'bypassPermissions' });
    const fix2Payload = JSON.parse(
      hostCalls.find((c) => c[0] === 'op' && c.includes(w2.chatId) && c.includes('switch_provider')).at(-1),
    );
    assert.deepEqual(fix2Payload, { provider: 'claude', continueNow: true });
    assert.ok(hostCalls.some((c) => c[0] === 'op' && c.includes(w1.chatId) && c.includes('abort')));
    assert.ok(hcCalls.some((c) => c[0] === 'label' && c[1] === w1.terminal && c[2] === 'herdr-chat.provider=claude'));

    const postSwitchRead = await srv.callTool('swarm_read', { swarm_id: p2.swarmId });
    assert.equal(postSwitchRead.members['fix-1'].provider, 'claude');
    assert.equal(postSwitchRead.members['fix-1'].switchHistory.length, 1);
    assert.equal(postSwitchRead.members.verifier.provider, 'codex');
    assert.ok(postSwitchRead.posts.some((p) => p.kind === 'switched' && p.text.includes('same worktree & context preserved')));

    // 3. Watchdog auto_failover: true switches worker automatically without coordinator intervention
    const p3 = await srv.callTool('swarm_plan', { approval: false, title: 'Auto Team', cwd: repoRoot, failover: ['claude', 'codex'], auto_failover: true });
    const wAutoFail = await srv.callTool('swarm_add', {
      swarm_id: p3.swarmId,
      name: 'ui-fix',
      provider: 'agy',
      workspace: 'worktree',
      bypass: true,
      brief: 'Fix UI',
    });
    liveTerminals.get(wAutoFail.terminal).status = 'done';
    rateLimitedChats.set(wAutoFail.chatId, { provider: 'agy', message: '429 RESOURCE_EXHAUSTED' });
    const autoAlerts = await srv.runWatchdogTick();
    const af = autoAlerts.find((a) => a.swarmId === p3.swarmId && a.kind === 'rate-limit');
    assert.ok(af && af.autoSwitched);
    assert.equal(af.autoSwitched.from, 'agy');
    assert.equal(af.autoSwitched.to, 'claude');

    await srv.callTool('swarm_kill', { swarm_id: p1.swarmId, name: 'all', force: true });
    await srv.callTool('swarm_kill', { swarm_id: p2.swarmId, name: 'all', force: true });
    await srv.callTool('swarm_kill', { swarm_id: p3.swarmId, name: 'all', force: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- One lock per quest: real processes write at the same moment ----
// Every child gets a fake exec: a real one would type into the person's own terminals.

const STORE = path.join(REPO, 'swarm', 'lib', 'store.mjs');
const childCode = `
  import fs from 'node:fs';
  const store = await import(${JSON.stringify(STORE)});
  const { createServer } = await import(${JSON.stringify(SWARM_BIN)});
  const [appHome, id, who, n] = process.argv.slice(1);
  const calls = Number(n);
  const exec = async (file, args) => ({ code: 0, stdout: args[0] === 'ls' ? '{"terminals":[]}' : '{}', stderr: '' });
  const srv = createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], env: { HOME: appHome, HC_TERMINAL_ID: 't1' } });
  const start = async () => { process.stdout.write('ready\\n'); await new Promise((r) => process.stdin.once('data', r)); };
`;

/** Runs one child per body, all let go at the same moment once every one is ready. Resolves with their exit signals or codes. */
async function race(appHome, id, bodies, n = 0) {
  const kids = bodies.map((body, i) => {
    const kid = spawn(process.execPath, ['--input-type=module', '-e', `${childCode}\n${body}\nprocess.exit(0);`, appHome, id, `w${i + 1}`, String(n)], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    kid.stderr.on('data', (d) => { err += d; });
    return {
      kid,
      ready: new Promise((resolve) => { kid.stdout.once('data', resolve); kid.once('exit', resolve); }),
      done: new Promise((resolve) => kid.once('exit', (code, signal) => resolve({ end: signal ?? code, err }))),
    };
  });
  await Promise.all(kids.map((k) => k.ready));
  for (const k of kids) k.kid.stdin.write('go\n');
  return Promise.all(kids.map((k) => k.done));
}

/** A quest at the Council, awaiting approval, with read-only members and no real terminals. `hook` sees every hc and host call first. */
async function questAtCouncil(names, hook = async () => null) {
  const tmp = mkTmp('swarm-lock-');
  const appHome = path.join(tmp, 'app');
  const planFile = path.join(tmp, 'p.md');
  fs.writeFileSync(planFile, '# Plan\n\n### Step 1: core\n- owner: core-dev\n- owns: src/core/\n- done: tests pass\n');
  const live = [];
  const terminal = (address) => ({ address, state: 'live', status: 'idle', labels: { 'herdr-chat.chat': `c-${address}` } });
  const exec = async (file, args) => {
    await hook(file, args);
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'hc' && args[0] === 'run') { live.push(`t${live.length + 11}`); return { code: 0, stdout: JSON.stringify({ address: live.at(-1) }), stderr: '' }; }
    if (file === 'hc' && args[0] === 'get') return { code: 0, stdout: JSON.stringify(terminal(args[1])), stderr: '' };
    if (file === 'hc' && args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: live.map(terminal) }), stderr: '' };
    return { code: 0, stdout: '{}', stderr: '' };
  };
  const srv = createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], env: { HOME: tmp, HC_TERMINAL_ID: 't1' } });
  const { swarmId: id } = await srv.callTool('swarm_plan', { title: 'Q', cwd: tmp, coordinator_terminal: 't1', plan_file: planFile });
  for (const name of names) await srv.callTool('swarm_add', { swarm_id: id, name, provider: 'claude', workspace: 'reviewer', role: 'researcher', brief: 'read' });
  const propose = () => updatePlan(appHome, id, (p) => { p.stage = 'council'; p.council = { state: 'awaiting_approval' }; });
  return { tmp, appHome, id, srv, propose, plan: () => readPlan(appHome, id), posts: () => readPosts(appHome, id), cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('lock: separate processes that post, read and change the plan at once lose nothing and number every post once', async () => {
  const q = await questAtCouncil(['w1', 'w2']);
  try {
    const before = q.posts().length;
    const N = 40;
    const post = `await start(); for (let i = 0; i < calls; i++) { await srv.callTool('swarm_post', { swarm_id: id, from: who, to: ['coordinator'], text: who + ' ' + i }); await srv.callTool('swarm_read', { swarm_id: id, reader: who, status: false }); }`;
    const plan = `await start(); for (let i = 0; i < calls; i++) store.updatePlan(appHome, id, (p) => { p.count = (p.count ?? 0) + 1; });`;
    const members = `await start(); for (let i = 0; i < calls; i++) store.updateMembers(appHome, id, (m) => { m.members.w1.count = (m.members.w1.count ?? 0) + 1; });`;
    for (const r of await race(q.appHome, q.id, [post, post, plan, plan, members, members], N)) assert.deepEqual(r, { end: 0, err: '' });
    const seqs = q.posts().map((p) => p.seq);
    assert.equal(seqs.length - before, 2 * N, 'no post is lost');
    assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'every number once, in order');
    assert.equal(q.plan().count, 2 * N, 'no plan write is lost');
    assert.equal(readMembers(q.appHome, q.id).members.w1.count, 2 * N, 'no member write is lost');
  } finally { q.cleanup(); }
});

test('lock: a holder that is killed blocks nobody, and only one process takes over from it', async () => {
  const q = await questAtCouncil(['w1']);
  try {
    const die = `await start(); store.withSwarmLock(appHome, id, () => process.kill(process.pid, 'SIGKILL'));`;
    const add = `await start(); for (let i = 0; i < calls; i++) store.updatePlan(appHome, id, (p) => { p.count = (p.count ?? 0) + 1; });`;
    for (let round = 1; round <= 4; round++) {
      const ends = await race(q.appHome, q.id, [die, die, add, add, add, add, add, add], 10);
      assert.deepEqual(ends.map((r) => r.end), ['SIGKILL', 'SIGKILL', 0, 0, 0, 0, 0, 0], ends.map((r) => r.err).join('\n'));
      assert.equal(q.plan().count, round * 60);
    }
  } finally { q.cleanup(); }
});

test('lock: a stale lock is taken over by its own name, so a slow second process cannot remove the new holder', async () => {
  const q = await questAtCouncil(['w1']);
  try {
    const lock = path.join(q.appHome, 'data', 'herdr-swarm', '.locks', q.id);
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, `${gone}-dead`), '');
    withSwarmLock(q.appHome, q.id, () => {
      const [mine] = fs.readdirSync(lock);
      assert.match(mine, new RegExp(`^${process.pid}-`));
      // The late process does what it decided while the dead holder's lock was there.
      assert.throws(() => fs.unlinkSync(path.join(lock, `${gone}-dead`)), /ENOENT/);
      assert.throws(() => fs.rmdirSync(lock), /ENOTEMPTY/);
      assert.deepEqual(fs.readdirSync(lock), [mine]);
    });
    assert.equal(fs.existsSync(lock), false, 'released');
    // A reused pid: the number belongs to a living process, but one that started long after the lock was taken.
    fs.mkdirSync(lock, { recursive: true });
    const reused = path.join(lock, `${process.pid}-reused`);
    fs.writeFileSync(reused, '');
    fs.utimesSync(reused, 1000, 1000);
    assert.equal(withSwarmLock(q.appHome, q.id, () => 'mine'), 'mine');
  } finally { q.cleanup(); }
});

test('lock: a living holder is never pushed out; the others get an error in words', async () => {
  const q = await questAtCouncil(['w1']);
  const lock = path.join(q.appHome, 'data', 'herdr-swarm', '.locks', q.id);
  try {
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, `${process.pid}-busy`), '');
    assert.throws(() => withSwarmLock(q.appHome, q.id, () => {}, { waitMs: 1500 }), /busy.*try again/i);
    assert.deepEqual(fs.readdirSync(lock), [`${process.pid}-busy`]);
    assert.deepEqual(fs.readdirSync(path.dirname(lock)), [q.id], 'the waiting process leaves nothing behind');
    fs.rmSync(lock, { recursive: true });
    assert.throws(() => withSwarmLock(q.appHome, q.id, async () => {}), /await/, 'never held across an await');
    assert.equal(fs.existsSync(lock), false);
  } finally { q.cleanup(); }
});

for (const verb of ['switch', 'kill']) {
  test(`an approval given by another process during a ${verb} survives`, async () => {
    let armed = false;
    const q = await questAtCouncil(['map', 'risk'], async (file, args) => {
      if (!armed || !(verb === 'switch' ? args.includes('switch_provider') : file === 'hc' && args[0] === 'kill')) return;
      armed = false;
      const [r] = await race(q.appHome, q.id, ['await start(); await srv.approve(id);']);
      assert.deepEqual(r, { end: 0, err: '' });
    });
    try {
      q.propose();
      armed = true;
      const r = await q.srv.callTool(`swarm_${verb}`, { swarm_id: q.id, name: 'risk', ...(verb === 'switch' ? { provider: 'agy' } : {}) });
      assert.equal((r.switched ?? r.killed).length, 1);
      assert.equal(armed, false, 'the approval ran in the middle');
      assert.equal(q.plan().stage, 'forge');
      assert.equal(q.plan().council.state, 'approved');
      assert.ok(q.posts().some((p) => p.kind === 'approved'));
    } finally { q.cleanup(); }
  });
}

test('an approval and its post are saved also when the coordinator cannot be woken', async () => {
  let down = false;
  const q = await questAtCouncil(['w1'], async () => { if (down) throw new Error('hc is gone'); });
  try {
    q.propose();
    down = true;
    await q.srv.approve(q.id).catch(() => {});
    assert.equal(q.plan().council.state, 'approved');
    assert.deepEqual(q.posts().filter((p) => p.kind === 'approved').map((p) => p.to), [['coordinator']]);
  } finally { q.cleanup(); }
});

test('stopping everyone keeps the quest when an agent joined meanwhile, and removes it whole otherwise', async () => {
  let join = null;
  const q = await questAtCouncil(['w1'], async (file, args) => { if (file === 'hc' && args[0] === 'kill') join?.(); });
  try {
    join = () => updateMembers(q.appHome, q.id, (m) => { m.members.late = { name: 'late', status: 'working' }; });
    const kept = await q.srv.callTool('swarm_kill', { swarm_id: q.id, name: 'all' });
    assert.equal(kept.removed, undefined);
    assert.equal(kept.remainingActive, 1);
    assert.equal(readMembers(q.appHome, q.id).members.late.status, 'working');
    join = null;
    assert.equal((await q.srv.callTool('swarm_kill', { swarm_id: q.id, name: 'all' })).removed, true);
    assert.deepEqual(fs.readdirSync(path.join(q.appHome, 'data', 'herdr-swarm')).sort(), ['.locks', 'index.json']);
  } finally { q.cleanup(); }
});

test('an approval racing posts, reads, a re-plan and a second propose is never undone', async () => {
  const q = await questAtCouncil(['w1', 'w2']);
  try {
    const post = `await start(); for (let i = 0; i < calls; i++) { await srv.callTool('swarm_post', { swarm_id: id, from: who, to: ['coordinator'], text: who + i }); }`;
    const replan = `await start(); for (let i = 0; i < calls; i++) await srv.callTool('swarm_plan', { swarm_id: id, title: 'Q' + i });`;
    const approve = `await start(); await srv.approve(id);`;
    for (let i = 0; i < 4; i++) {
      q.propose();
      for (const r of await race(q.appHome, q.id, [post, post, replan, approve], 8)) assert.deepEqual(r, { end: 0, err: '' });
      assert.equal(q.plan().stage, 'forge');
      assert.equal(q.plan().council.state, 'approved');
    }
  } finally { q.cleanup(); }
});

/**
 * Runs `first` in one process and holds it right after it has read `file`, so between its check and its write; then runs
 * `second` in another. The first goes on when the second has ended, or after 4 s: with the lock the second waits for it.
 * `skip`: how often it reads `file` before it takes the lock.
 */
async function overlap(q, file, first, second, skip = 0) {
  const done = path.join(q.tmp, 'second-ended');
  const held = `const real = fs.readFileSync; let armed = true, skip = ${skip};
    fs.readFileSync = function (...a) {
      const out = real.apply(this, a);
      if (armed && String(a[0]).endsWith(${JSON.stringify(file)}) && !skip--) {
        armed = false;
        fs.writeSync(1, 'held\\n');
        const nap = new Int32Array(new SharedArrayBuffer(4));
        for (let t = Date.now(); !fs.existsSync(${JSON.stringify(done)}) && Date.now() - t < 4000;) Atomics.wait(nap, 0, 0, 10);
      }
      return out;
    };`;
  const kid = spawn(process.execPath, ['--input-type=module', '-e', `${childCode}\n${held}\n${first}\nprocess.exit(0);`, q.appHome, q.id, 'first', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise((resolve) => kid.once('exit', resolve));
  await new Promise((resolve) => { kid.stdout.on('data', (d) => String(d).includes('held') && resolve()); kid.once('exit', resolve); });
  const other = race(q.appHome, q.id, [`await start(); ${second}`]).then(([r]) => { fs.writeFileSync(done, ''); return r.end; });
  return Promise.all([ended, other]);
}

const approvedPosts = (q) => q.posts().filter((p) => p.kind === 'approved').length;

test('lock: what approve, propose, a post and the Council decide still holds when they write, with another process in between', async (t) => {
  const cases = {
    'two approvals at once give one approved post': async () => {
      const q = await questAtCouncil(['w1']);
      q.propose();
      const ends = await overlap(q, 'p.md', 'await srv.approve(id);', 'await srv.approve(id);', 1);
      assert.equal(approvedPosts(q), 1);
      assert.deepEqual(ends.sort(), [0, 1], 'one of them is told there is nothing to approve');
      return q;
    },
    'an approval during a second propose is not taken back': async () => {
      const q = await questAtCouncil(['w1']);
      q.propose();
      assert.deepEqual(await overlap(q, 'p.md', `await srv.callTool('swarm_propose', { swarm_id: id });`, 'await srv.approve(id);', 1), [0, 0]);
      assert.deepEqual([q.plan().stage, q.plan().council.state, approvedPosts(q)], ['forge', 'approved', 1]);
      return q;
    },
    'two posts at once cannot pass the cap together': async () => {
      const q = await questAtCouncil(['w1', 'w2']);
      const post = `await srv.callTool('swarm_post', { swarm_id: id, from: 'w1', to: ['w2'], text: 'more' });`;
      for (let i = 0; i < 9; i++) await q.srv.callTool('swarm_post', { swarm_id: q.id, from: 'w1', to: ['w2'], text: 'more' });
      assert.deepEqual((await overlap(q, 'board.jsonl', post, post)).sort(), [0, 1]);
      assert.equal(q.posts().filter((p) => p.from === 'w1').length, 10);
      return q;
    },
    'two swarm_council calls at once open one round': async () => {
      const q = await questAtCouncil(['w1', 'w2']);
      for (const from of ['w1', 'w2']) await q.srv.callTool('swarm_post', { swarm_id: q.id, from, to: ['coordinator'], text: 'found it', kind: 'done' });
      const call = `await srv.callTool('swarm_council', { swarm_id: id });`;
      assert.deepEqual(await overlap(q, 'board.jsonl', call, call), [0, 0]);
      assert.equal(q.posts().filter((p) => p.from === 'council').length, 1);
      return q;
    },
  };
  await Promise.all(Object.entries(cases).map(([name, run]) => t.test(name, async () => (await run()).cleanup())));
});

test('a quest removed while another process waits for it is not brought back as an empty folder', async () => {
  for (const act of ['report', 'post', 'appendPost']) {
    const q = await questAtCouncil(['w1']);
    updatePlan(q.appHome, q.id, (p) => { p.stage = 'forge'; });
    const base = path.join(q.appHome, 'data', 'herdr-swarm');
    const real = fs.renameSync;
    fs.renameSync = (from, to) => { // the moment it gets the lock
      if (to === path.join(base, '.locks', q.id)) { fs.renameSync = real; real(path.join(base, q.id), path.join(q.tmp, 'gone')); }
      return real(from, to);
    };
    try {
      await assert.rejects(async () => {
        if (act === 'report') await q.srv.callTool('swarm_report', { swarm_id: q.id, text: 'final' });
        if (act === 'post') await q.srv.callTool('swarm_post', { swarm_id: q.id, from: 'w1', to: ['coordinator'], text: 'hi' });
        if (act === 'appendPost') appendPost(q.appHome, q.id, { from: 'watchdog', to: [], text: '[stall]' });
      }, /Unknown swarm_id/, act);
      assert.equal(fs.existsSync(path.join(base, q.id)), false, act);
    } finally { fs.renameSync = real; q.cleanup(); }
  }
});

test('a board line cut in the middle of a write does not swallow the next post', async () => {
  const q = await questAtCouncil(['w1']);
  try {
    const board = path.join(q.appHome, 'data', 'herdr-swarm', q.id, 'board.jsonl');
    fs.appendFileSync(board, '{"seq":99,"from":"w1","text":"half');
    const seqs = [];
    for (const text of ['one', 'two']) seqs.push((await q.srv.callTool('swarm_post', { swarm_id: q.id, from: 'w1', to: ['coordinator'], text })).seq);
    assert.deepEqual(q.posts().slice(-2).map((p) => [p.seq, p.text]), [[seqs[0], 'one'], [seqs[1], 'two']]);
    assert.equal(fs.readFileSync(board, 'utf8').includes('\n\n'), false, 'no empty lines when nothing was cut');
  } finally { q.cleanup(); }
});

test('the server changes plan.json, members.json and the board only through the locked helpers', () => {
  const src = fs.readFileSync(SWARM_BIN, 'utf8');
  const uses = (name) => src.split('\n').filter((l) => l.includes(`${name}(`)).length;
  assert.equal(uses('writePlan'), 1, 'only swarm_plan creates the file; change a plan with updatePlan');
  assert.equal(uses('writeMembers'), 1, 'only swarm_plan creates the file; change members with updateMembers');
  assert.doesNotMatch(src, /paths?\.(plan|members|board)\b/);
});
