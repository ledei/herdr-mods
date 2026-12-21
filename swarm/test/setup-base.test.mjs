import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from '../bin/herdr-swarm.mjs';

const run = (file, args, opts = {}) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { cwd: opts.cwd, timeout: opts.timeout ?? 15000 }, (err, stdout, stderr) => {
      const res = { code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) };
      if (!err || opts.allowFail) return resolve(res);
      reject(new Error(`${file} ${args.join(' ')} failed: ${stderr || stdout}`));
    });
  });

function setup(extraEnv = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-setup-base-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo }).toString().trim();
  g('init', '-b', 'main');
  g('config', 'user.email', 't@e.x');
  g('config', 'user.name', 'T');
  fs.writeFileSync(path.join(repo, 'a.txt'), '1\n');
  g('add', '.'); g('commit', '-m', 'one');
  g('branch', 'feature');
  fs.writeFileSync(path.join(repo, 'b.txt'), '2\n');
  g('add', '.'); g('commit', '-m', 'two');
  const sub = path.join(tmp, 'sub');
  fs.writeFileSync(sub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const wtFile = path.join(tmp, 'worktrees.md');
  fs.writeFileSync(wtFile, 'Last checked: x\n| Repo | Branch | Path | Base | Ports | Task | Status | PR |\n|---|---|---|---|---|---|---|---|\n| old | b | ~/p | main | - | t | active | |\n');
  const sent = [];
  let n = 10;
  const exec = async (file, args, opts = {}) => {
    if (file === 'git' || file === 'sh') return run(file, args, opts);
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 60%\n', stderr: '' };
    if (file === 'hc') {
      if (args[0] === 'run') return { code: 0, stdout: JSON.stringify({ address: `t${++n}` }), stderr: '' };
      if (args[0] === 'send') sent.push(args);
      return { code: 0, stdout: '', stderr: '' };
    }
    throw new Error(`unexpected ${file}`);
  };
  const srv = createServer({
    appHome: path.join(tmp, 'app'), exec, platform: 'darwin', watchdogMs: 0,
    env: { ...process.env, HC_TERMINAL_ID: 't99', HERDR_CHAT_SUBAGENT: sub, NOVA_WORKTREES_FILE: wtFile, ...extraEnv },
  });
  return { tmp, repo, g, srv, wtFile, sent };
}

test('base, worktree_root, setup success, registry row and kill', async () => {
  const { tmp, repo, g, srv, wtFile, sent } = setup();
  try {
    const root = path.join(tmp, 'wt');
    const plan = await srv.callTool('swarm_plan', { approval: false, swarm_id: 's1', title: 'T', cwd: repo, worktree_root: root, setup: 'touch ready.txt && echo ready.txt >> $(git rev-parse --git-path info/exclude)', base: 'feature' });
    const add = await srv.callTool('swarm_add', { swarm_id: 's1', name: 'w1', provider: 'claude', brief: 'do it' });
    assert.equal(add.worktreePath, path.join(root, 'w1'));
    assert.equal(add.baseSha, g('rev-parse', 'feature'));
    assert.ok(fs.existsSync(path.join(root, 'w1', 'ready.txt')));
    assert.ok(!fs.existsSync(path.join(root, 'w1', 'b.txt')));
    assert.equal(sent.length, 1);
    const md = fs.readFileSync(wtFile, 'utf8');
    assert.ok(md.startsWith('Last checked: x\n'));
    assert.match(md, /\| repo \| swarm\/s1-w1 \| .*w1 \| feature \| - \| do it \| active \|  \|/);
    assert.match(md, /\| old \| b \|/);
    await srv.callTool('swarm_kill', { swarm_id: 's1', name: 'w1' });
    const after = fs.readFileSync(wtFile, 'utf8');
    assert.match(after, /\| repo \| swarm\/s1-w1 \| .* \| merged \|/);
    assert.ok(plan.plan.worktreeRoot === root);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('killing one worker keeps the quest; killing all cleanly removes it', async () => {
  const { tmp, repo, srv } = setup();
  try {
    await srv.callTool('swarm_plan', { approval: false, swarm_id: 's9', title: 'T', cwd: repo });
    await srv.callTool('swarm_add', { swarm_id: 's9', name: 'w1', provider: 'claude', brief: 'x' });
    await srv.callTool('swarm_add', { swarm_id: 's9', name: 'w2', provider: 'claude', brief: 'y' });
    const dir = path.join(tmp, 'app', 'data', 'herdr-swarm', 's9');
    const one = await srv.callTool('swarm_kill', { swarm_id: 's9', name: 'w1' });
    assert.equal(one.removed, undefined);
    assert.ok(fs.existsSync(dir), 'one worker stopped: the quest stays');
    const all = await srv.callTool('swarm_kill', { swarm_id: 's9', name: 'all' });
    assert.equal(all.removed, true);
    assert.equal(fs.existsSync(dir), false, 'every worker stopped: the quest is removed');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('setup failure posts blocked and does not wake the worker; per-worker override; no base keeps HEAD', async () => {
  const { tmp, repo, g, srv, sent } = setup();
  try {
    await srv.callTool('swarm_plan', { approval: false, swarm_id: 's2', title: 'T', cwd: repo, setup: 'exit 3' });
    const add = await srv.callTool('swarm_add', { swarm_id: 's2', name: 'w1', provider: 'claude', brief: 'x' });
    assert.equal(add.blocked, true);
    assert.equal(sent.length, 0);
    assert.equal(add.baseSha, g('rev-parse', 'HEAD'));
    const read = await srv.callTool('swarm_read', { swarm_id: 's2', reader: 'coordinator' });
    assert.ok(read.posts.some((p) => p.kind === 'blocked' && /setup/.test(p.text)));
    const ok = await srv.callTool('swarm_add', { swarm_id: 's2', name: 'w2', provider: 'claude', brief: 'y', setup: 'true', base: 'feature' });
    assert.equal(ok.blocked, undefined);
    assert.equal(ok.baseSha, g('rev-parse', 'feature'));
    assert.equal(sent.length, 1);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('blocked worker gets its brief on first wake; bad base rejected; setup timeout cap', async () => {
  const { tmp, repo, srv, sent } = setup();
  try {
    await srv.callTool('swarm_plan', { approval: false, swarm_id: 's3', title: 'T', cwd: repo });
    await assert.rejects(
      srv.callTool('swarm_add', { swarm_id: 's3', name: 'bad', provider: 'claude', brief: 'x', base: '--output=/tmp/x' }),
      /must not start with/,
    );
    const add = await srv.callTool('swarm_add', { swarm_id: 's3', name: 'w1', provider: 'claude', brief: 'x', setup: 'exit 1' });
    assert.equal(add.blocked, true);
    assert.equal(sent.length, 0);
    await srv.callTool('swarm_post', { swarm_id: 's3', from: 'coordinator', text: '@w1 retry' });
    assert.equal(sent.length, 2);
    assert.match(sent[0][2], /Assignment|w1/);
    assert.match(sent[1][2], /retry/);
    const m = await srv.callTool('swarm_list', {});
    assert.ok(m);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('setup timeout returns blocked', async () => {
  const { tmp, repo, srv, sent } = setup({ SWARM_SETUP_TIMEOUT_MS: '300' });
  try {
    await srv.callTool('swarm_plan', { approval: false, swarm_id: 's4', title: 'T', cwd: repo });
    const add = await srv.callTool('swarm_add', { swarm_id: 's4', name: 'w1', provider: 'claude', brief: 'x', setup: 'exec sleep 2' });
    assert.equal(add.blocked, true);
    assert.match(add.setupError, /timed out/);
    assert.equal(sent.length, 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kill all never deletes the quest while a worktree is kept on disk (also on a second press)', async () => {
  const { tmp, repo, srv } = setup();
  try {
    await srv.callTool('swarm_plan', { approval: false, swarm_id: 'k1', title: 'T', cwd: repo });
    const add = await srv.callTool('swarm_add', { swarm_id: 'k1', name: 'w1', provider: 'claude', brief: 'x' });
    const dir = path.join(tmp, 'app', 'data', 'herdr-swarm', 'k1');
    fs.mkdirSync(path.join(add.worktreePath, 'logs'));
    fs.writeFileSync(path.join(add.worktreePath, 'logs', 'run.log'), 'precious');
    fs.writeFileSync(path.join(dir, 'artifacts'), 'a file, so the artifact copy fails');
    const first = await srv.callTool('swarm_kill', { swarm_id: 'k1', name: 'all' });
    assert.notEqual(first.removed, true);
    assert.match(first.failed[0].error, /worktree kept at/);
    const second = await srv.callTool('swarm_kill', { swarm_id: 'k1', name: 'all' });
    assert.equal(second.removed, false);
    assert.deepEqual(second.kept, [add.worktreePath]);
    assert.ok(fs.existsSync(dir), 'quest folder stays');
    assert.equal(fs.readFileSync(path.join(add.worktreePath, 'logs', 'run.log'), 'utf8'), 'precious');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
