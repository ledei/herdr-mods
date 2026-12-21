import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from '../bin/herdr-swarm.mjs';
import { createQuestLog, MAX_FIELD_CHARS, MAX_LOG_BYTES, parseQuestLine, redactSecrets } from '../lib/questlog.mjs';

const SWARM_BIN = path.resolve(import.meta.dirname, '..', 'bin', 'herdr-swarm.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'questlog-'));
const devlog = (home) => path.join(home, 'data', 'devlog');
const logFile = (home) => path.join(devlog(home), 'quest.log');
const flagOn = (home) => { fs.mkdirSync(devlog(home), { recursive: true }); fs.writeFileSync(path.join(devlog(home), 'on'), ''); };
const lines = (home) => (fs.existsSync(logFile(home)) ? fs.readFileSync(logFile(home), 'utf8').split('\n').filter(Boolean) : []);
const fakeExec = async (file, args) => ({ code: file === 'hc' && args[0] === 'boom' ? 3 : 0, stdout: file === 'hc' ? JSON.stringify({ terminals: [] }) : '', stderr: args[0] === 'boom' ? 'nope' : '' });
const mk = (appHome, env = {}) => createServer({ appHome, exec: fakeExec, watchdogMs: 0, env: { HOME: appHome, ...env } });

test('off: a tool call writes nothing and creates no folder', async () => {
  const home = tmp();
  await mk(home).callTool('swarm_plan', { title: 'Q' });
  assert.equal(fs.existsSync(devlog(home)), false);
});

test('on (flag file): one tool.call and one tool.result per tool call, with swarmId, pid, ms', async () => {
  const home = tmp();
  flagOn(home);
  const srv = mk(home, { HC_TERMINAL_ID: 't9' });
  const plan = await srv.callTool('swarm_plan', { title: 'Quest one' });
  const rows = lines(home).map(parseQuestLine).filter((r) => r.event?.startsWith('tool.'));
  assert.deepEqual(rows.map((r) => r.event), ['tool.call', 'tool.result']);
  assert.equal(rows[0].tool, 'swarm_plan');
  assert.equal(rows[1].swarmId, undefined); // swarm_plan has no swarm_id argument yet
  assert.equal(rows[0].pid, process.pid);
  assert.equal(rows[0].terminal, 't9');
  assert.equal(typeof rows[1].ms, 'number');
  assert.equal(rows[1].result.swarmId, plan.swarmId);
  await srv.callTool('swarm_read', { swarm_id: plan.swarmId });
  const read = lines(home).map(parseQuestLine).filter((r) => r.tool === 'swarm_read');
  assert.deepEqual(read.map((r) => r.swarmId), [plan.swarmId, plan.swarmId]);
});

test('on (HERDR_QUEST_LOG=1) works without the flag file; errors are logged and still thrown', async () => {
  const home = tmp();
  const srv = mk(home, { HERDR_QUEST_LOG: '1' });
  await assert.rejects(srv.callTool('swarm_read', { swarm_id: 'missing' }), /Unknown swarm_id/);
  const err = lines(home).map(parseQuestLine).find((r) => r.event === 'tool.error');
  assert.match(err.error, /Unknown swarm_id/);
  assert.equal(err.swarmId, 'missing');
});

test('hc and git commands are logged with exit code and ms; other commands are not', async () => {
  const home = tmp();
  flagOn(home);
  const srv = mk(home);
  await srv.callTool('swarm_plan', { title: 'Q' });
  const ql = createQuestLog({ appHome: home });
  const wrapped = ql.wrapExec(fakeExec);
  await wrapped('hc', ['boom']);
  await wrapped('git', ['status']);
  await wrapped('sh', ['-c', 'true']);
  const ex = lines(home).map(parseQuestLine).filter((r) => r.event === 'exec');
  assert.deepEqual(ex.map((r) => r.cmd), ['hc', 'git']);
  assert.equal(ex[0].code, 3);
  assert.equal(ex[0].stderr, 'nope');
  assert.equal(typeof ex[0].ms, 'number');
});

test('stage, propose, approve, plan helpers write one line each with the swarmId', () => {
  const home = tmp();
  flagOn(home);
  const ql = createQuestLog({ appHome: home });
  ql.plan('q1', { title: 'T' });
  ql.stage('q1', { from: 'archive', to: 'council' });
  ql.propose('q1', { findings: [] });
  ql.approve('q1', { by: 'person' });
  const rows = lines(home).map(parseQuestLine);
  assert.deepEqual(rows.map((r) => r.event), ['plan', 'stage', 'propose', 'approve']);
  assert.ok(rows.every((r) => r.swarmId === 'q1' && r.pid === process.pid));
  assert.equal(rows[1].to, 'council');
});

test('secrets are redacted and long text is cut with the cut size noted', () => {
  const home = tmp();
  flagOn(home);
  const ql = createQuestLog({ appHome: home });
  const key = `sk-ant-${'a1b2c3d4e5'.repeat(4)}`;
  ql.log('post', { swarmId: 'q1', text: `use ${key} and ghp_${'x'.repeat(30)}`, headers: { token: 'supersecretvalue' }, brief: 'b'.repeat(MAX_FIELD_CHARS + 500) });
  const raw = lines(home)[0];
  assert.ok(!raw.includes('a1b2c3d4e5'));
  assert.ok(!raw.includes('supersecretvalue'));
  assert.ok(!raw.includes('ghp_'));
  assert.match(raw, /\[REDACTED\]/);
  assert.match(raw, /\[cut 500 chars\]/);
  assert.equal(raw.split('\n').length, 1);
  assert.equal(redactSecrets('Bearer abcdefghijklmnopqrstuvwxyz'), 'Bearer [REDACTED]');
});

test('a secret that straddles the 1500-char cut is still redacted', () => {
  const home = tmp();
  flagOn(home);
  const key = `-----BEGIN PRIVATE KEY-----\n${'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(80)}\n-----END PRIVATE KEY-----`;
  createQuestLog({ appHome: home }).log('post', { swarmId: 'q1', text: `${'a'.repeat(MAX_FIELD_CHARS - 20)}${key}` });
  assert.ok(!lines(home)[0].includes('MIIEvQ'));
  assert.equal(redactSecrets('x -----BEGIN RSA PRIVATE KEY-----\nMIIEvQabc'), 'x [REDACTED PRIVATE KEY]');
});

test('folder is 0700 and file 0600', () => {
  const home = tmp();
  flagOn(home);
  createQuestLog({ appHome: home }).log('plan', { swarmId: 'q1' });
  assert.equal(fs.statSync(devlog(home)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(logFile(home)).mode & 0o777, 0o600);
});

test('rotates at 5 MB to quest.log.1', () => {
  const home = tmp();
  flagOn(home);
  fs.writeFileSync(logFile(home), 'x'.repeat(MAX_LOG_BYTES));
  createQuestLog({ appHome: home }).log('plan', { swarmId: 'q1' });
  assert.equal(fs.statSync(`${logFile(home)}.1`).size, MAX_LOG_BYTES);
  assert.equal(lines(home).length, 1);
});

test('an unwritable folder does not throw and does not break the tool call', async () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, 'data'), { recursive: true });
  fs.writeFileSync(devlog(home), 'a file where the folder should be');
  const srv = mk(home, { HERDR_QUEST_LOG: '1' });
  await assert.doesNotReject(srv.callTool('swarm_plan', { title: 'Q' }));
  assert.doesNotThrow(() => createQuestLog({ appHome: home, env: { HERDR_QUEST_LOG: '1' } }).log('plan', {}));
});

test('herdr-swarm logs: filters by swarm, --tail, --json; says how to switch on when empty', () => {
  const home = tmp();
  flagOn(home);
  const ql = createQuestLog({ appHome: home });
  ql.stage('q1', { to: 'archive' });
  ql.stage('q2', { to: 'council' });
  ql.stage('q1', { to: 'council' });
  const run = (...a) => spawnSync(process.execPath, [SWARM_BIN, 'logs', ...a], { encoding: 'utf8', env: { ...process.env, HERDR_APP_HOME: home } });
  const q1 = run('q1');
  assert.equal(q1.stdout.trim().split('\n').length, 2);
  assert.ok(!q1.stdout.includes('"q2"'));
  assert.equal(run('--tail', '1').stdout.trim().split('\n').length, 1);
  const j = JSON.parse(run('q2', '--json').stdout.trim());
  assert.equal(j.event, 'stage');
  assert.equal(j.to, 'council');
  const empty = spawnSync(process.execPath, [SWARM_BIN, 'logs'], { encoding: 'utf8', env: { ...process.env, HERDR_APP_HOME: tmp() } });
  assert.match(empty.stderr, /Switch it on/);
});
