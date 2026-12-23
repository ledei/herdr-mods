// Who calls the engine: Codex starts its MCP server without HC_TERMINAL_ID, so the chat above it has to say it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { readMembers } from '../lib/store.mjs';
import { BIN, PROVEN, proofAt, running, setup } from './fake/side-run.mjs';

const PARENT = path.join(import.meta.dirname, 'fake', 'herdr-chat-parent.mjs');
const chatFile = (s, chat, more) => {
  const dir = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${chat}.json`), JSON.stringify({ v: 1, chat, startedAt: 1, ...more }));
};
/** A swarm server as Codex starts it in the chat of `name`: no terminal id, its host above it. `known`: the chat is in the registry. `hosts`: a file that gets the pids of its host and of one more around that. */
function codex(t, s, name, { known = true, hosts = null } = {}) {
  const child = spawn(process.execPath, [...(hosts ? [PARENT, process.execPath] : []), PARENT, process.execPath, BIN, 'mcp'], { env: { ...s.env, ...(hosts ? { HOST_PIDS: hosts } : {}) }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.stdin.end());
  const { terminal, chatId } = s.members()[name];
  if (known) chatFile(s, chatId, { terminal, pid: child.pid });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  return async (tool, args = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: tool, arguments: { swarm_id: s.id, ...args } } })}\n`);
    const { result } = JSON.parse((await lines.next()).value);
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
}

test('a side coordinator in Codex runs its side quest: its server finds the chat above it', async (t) => {
  const s = await running();
  const call = codex(t, s, 'housec');
  const { next } = await call('swarm_side_quest', { do: 'next' });
  assert.deepEqual([next.do, next.task, next.lane], ['start', '1', 'builder'], next.text);
  await call('swarm_add', { name: 'build-1', brief: 'build it', task: 't', step: '1', lane: 'builder' });
  assert.equal(s.members()['build-1'].startedBy, 'housec');
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.hcDir, `${s.members()['build-1'].terminal}.json`))).parent, s.members().housec.terminal, 'it is its child, as from any other coordinator');
  await assert.rejects(call('swarm_side_quest', { do: 'stop', quest: 'Trust', why: 'x' }), /run by @trustc/);
});

test('a chat inside another chat: the nearest one calls, also when the other started earlier or later', async (t) => {
  const s = await running();
  const hosts = path.join(s.appHome, 'hosts');
  const call = codex(t, s, 'housec', { known: false, hosts });
  await call('swarm_read'); // by now both hosts run
  const [around, nearest] = fs.readFileSync(hosts, 'utf8').trim().split('\n').map(Number);
  chatFile(s, s.members().housec.chatId, { terminal: s.members().housec.terminal, pid: nearest, startedAt: 5 });
  for (const startedAt of [1, 9]) {
    chatFile(s, s.members().trustc.chatId, { terminal: s.members().trustc.terminal, pid: around, startedAt });
    await assert.rejects(call('swarm_side_quest', { do: 'stop', quest: 'Trust', why: 'x' }), /run by @trustc/, `housec asks, also around a chat that started at ${startedAt}`);
  }
});

test('a builder in Codex is no coordinator, and its own post counts', async (t) => {
  const s = await running();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const call = codex(t, s, 'build-1');
  for (const [tool, args] of [['swarm_side_quest', { do: 'stop', quest: 's1', why: 'x' }], ['swarm_kill', { name: 'housec' }], ['swarm_report', { text: 'x' }], ['swarm_decide', { kind: 'made', what: 'x', why: 'y' }]]) {
    await assert.rejects(call(tool, args), /for the coordinator only/, tool);
  }
  await assert.rejects(call('swarm_add', { name: 'build-2', brief: 'x', task: 't', step: '3', lane: 'builder' }), /only the coordinators start agents/);
  assert.equal(s.lists().quests[0].stopped ?? null, null);
  s.commit(s.members()['build-1'].worktreePath, { 'src/p1/a.js': 'x\n' });
  assert.match((await call('swarm_post', { from: 'build-1', to: ['housec'], text: 'built it', kind: 'done' })).note, /Recorded: 1 changed file/);
});

test('nobody can tell who calls: what is for coordinators is refused, with the command to run instead', async (t) => {
  const s = await running();
  const call = codex(t, s, 'housec', { known: false });
  const args = { do: 'raise', step: '1', level: 'Strict', why: "it's risky" };
  const e = await call('swarm_side_quest', args).then(() => null, (e) => e);
  assert.match(e?.message ?? 'let through', /cannot tell which agent is calling/);
  const [command] = /\S*herdr-swarm'? call swarm_side_quest '.*'(?=\n|$|\. )/.exec(e.message) ?? assert.fail(e.message);
  const said = await new Promise((resolve) => { let out = ''; const sh = spawn('/bin/sh', ['-c', `set -- ${command.slice(command.indexOf(' call '))}; printf %s "$3"`]); sh.stdout.on('data', (d) => { out += d; }); sh.on('close', () => resolve(out)); });
  assert.deepEqual(JSON.parse(said), { swarm_id: s.id, ...args }, 'the same call, quoted for a shell');
  for (const [tool, args] of [['swarm_add', { name: 'build-1', brief: 'x', task: 't', step: '1', lane: 'builder' }], ['swarm_kill', { name: 'housec' }], ['swarm_report', { text: 'x' }], ['swarm_switch', { name: 'housec', provider: 'claude' }], ['swarm_decide', { kind: 'made', what: 'x', why: 'y' }]]) {
    await assert.rejects(call(tool, args), /cannot tell which agent is calling/, tool);
  }
  assert.equal((await call('swarm_side_quest', { do: 'next' }).catch((e) => e)) instanceof Error, true);
  assert.ok((await call('swarm_read', {})).swarmId ?? true, 'reading is for everybody');
  const cli = await s.cli(['call', 'swarm_side_quest', JSON.stringify({ swarm_id: s.id, do: 'next' })]);
  assert.deepEqual([cli.ok, /herdr-swarm/.test(cli.error), /call swarm_side_quest/.test(cli.todo)], [false, false, true], 'the person reads no command');
  assert.match(cli.error, /Are you a person\? Use the buttons in the Quest panel, or the coordinator's terminal inside Herdr\.$/, 'and what helps a person');
  assert.equal((await s.cli(['call', 'swarm_side_quest', JSON.stringify({ swarm_id: s.id, do: 'next' })], { HC_TERMINAL_ID: s.members().housec.terminal })).ok, true);
});

test('the panel has no terminal id either: its buttons work in a quest with side quests', async () => {
  const s = await running();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const app = s.make(undefined, { parentCommand: () => '/Applications/Herdr.app/Contents/MacOS/Herdr\n' });
  await app.callTool('swarm_kill', { swarm_id: s.id, name: 'build-1' });
  assert.equal(s.members()['build-1'].status, 'killed');
  await app.callTool('swarm_kill', { swarm_id: s.id, name: 'all' });
});

test('a quest without side quests goes by the terminal id alone, as before', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  const { terminal, chatId } = s.members().build;
  chatFile(s, chatId, { terminal, pid: process.pid });
  const bare = s.make(undefined, { hostCommandRe: /node/ });
  await bare.callTool('swarm_decide', { swarm_id: s.id, kind: 'made', what: 'x', why: 'y', evidence: 'z', undo: 'w' });
  assert.equal(s.posts().at(-1).kind, 'decision');
});

test('nobody can tell who posts: a result or finished work is refused with the command to run, a plain message is not', async (t) => {
  const s = await running();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  s.commit(s.members()['build-1'].worktreePath, { 'src/p1/a.js': 'x\n' });
  const call = codex(t, s, 'build-1', { known: false });
  const post = (text, more = {}) => call('swarm_post', { from: 'build-1', to: ['housec'], text, ...more });
  await assert.rejects(post('built it', { kind: 'done' }), /own work.*cannot tell which agent is calling[\s\S]*call swarm_post /);
  await s.add('check-9', { workspace: 'reviewer' });
  const tester = codex(t, s, 'check-9', { known: false });
  await assert.rejects(tester('swarm_post', { from: 'check-9', to: ['coordinator'], text: `VERIFIED ${s.git('rev-parse', 'HEAD')} step 2`, kind: 'review', ...proofAt(s.git('rev-parse', 'HEAD')) }), /own test result.*cannot tell which agent is calling[\s\S]*call swarm_post /);
  assert.equal(s.posts().some((p) => ['done', 'review'].includes(p.kind)), false);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running');
  assert.equal((await post('halfway')).seq > 0, true);
});

test('findings: only the terminal of who sends them, and one that nobody can tell is refused with the command to run', async (t) => {
  const s = await running();
  await s.add('check-9', { workspace: 'reviewer' });
  const findings = [{ what: 'A lost post in src/p1/a.js', shown: 'it is gone' }];
  const post = (call, more = {}) => call('swarm_post', { from: 'check-9', to: ['coordinator'], text: 'read it', findings, ...more });
  await assert.rejects(post(codex(t, s, 'check-9', { known: false })), /own findings.*cannot tell which agent is calling[\s\S]*call swarm_post /);
  await assert.rejects(post(codex(t, s, 'housec')), /own findings, from its own terminal, and this one .* belongs to @housec/);
  assert.equal(s.posts().some((p) => p.findings), false);
  const { seq } = await post(codex(t, s, 'check-9'));
  assert.equal(s.posts().find((p) => p.seq === seq).findings.found.length, 1);
  // The answer too, or anybody could let a finding go in the name of the coordinator.
  await assert.rejects(codex(t, s, 'check-9', { known: false })('swarm_post', { from: 'coordinator', to: ['check-9'], text: 'no', findings: [{ same: [`${seq}.1`], outcome: 'dismissed', why: 'x', checked: 'y' }] }), /own findings.*cannot tell which agent is calling/);
});

test('a new session that takes the coordinator\'s seat while an agent is being started keeps it, without the chat of the old one', async (t) => {
  const s = await setup().approve();
  const host = spawn(process.execPath, [PARENT, 'sleep', '60'], { env: s.env, stdio: ['pipe', 'ignore', 'ignore'] });
  t.after(() => host.kill());
  await new Promise((r) => host.once('spawn', r));
  chatFile(s, 'c-old', { terminal: 't1', pid: host.pid, sessionFile: '/old.jsonl' });
  s.terminal('t2');
  let took = null;
  s.hooks['hc send'] = async () => { took ??= await s.make('t2').callTool('swarm_plan', { swarm_id: s.id, title: 'Q', coordinator_terminal: 't2' }); };
  await s.add('build', { workspace: 'split', step: '1' });
  assert.ok(took, 'the seat was taken in the middle');
  const { coordinator, members } = readMembers(s.appHome, s.id);
  assert.deepEqual([coordinator.terminal, coordinator.chatId, coordinator.sessionFile, members.build.status], ['t2', undefined, undefined, 'working']);
});

// ---- A quest whose list of agents is damaged, beside the one the person approves ----

/** A quest that waits for the approval, beside one whose list of agents is `list`, and the running host of the chat in t51. */
async function besideDamaged(t, list = '{"half":') {
  const s = await setup().start();
  await s.call('swarm_propose');
  const other = path.join(s.appHome, 'data', 'herdr-swarm', 'old-quest-0000');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'plan.json'), JSON.stringify({ id: 'old-quest-0000', title: 'Old', stage: 'forge' }));
  fs.writeFileSync(path.join(other, 'members.json'), list);
  const host = spawn(process.execPath, [PARENT, 'sleep', '60'], { env: s.env, stdio: 'ignore' });
  t.after(() => host.kill());
  await new Promise((r) => host.once('spawn', r));
  chatFile(s, 'c-51', { terminal: 't51', pid: host.pid });
  return { s, host };
}
const asPerson = (s, srv, terminal) => [['approve', () => srv.approve(s.id, { terminal })], ['pause', () => srv.pause(s.id, { terminal })], ['post', () => srv.personPost(s.id, 'hello', { terminal })], ['resume', () => srv.pause(s.id, { terminal, resume: true })]];

test('the agents of a quest whose list is damaged are still no person: what comes from a chat is refused, and the quest is named', async (t) => {
  const { s, host } = await besideDamaged(t);
  const inChat = { parentCommand: () => 'node', parentPids: () => [process.pid, host.pid] };
  const outside = { parentCommand: () => 'node', parentPids: () => [process.pid] };
  for (const [who, terminal, more] of [['by its terminal', 't51', outside], ['by the chat above it, without a terminal id', undefined, inChat], ['by the chat above it, with another terminal id', 't77', inChat]]) {
    for (const [what, act] of asPerson(s, s.make(terminal, more), terminal)) {
      await assert.rejects(act(), (e) => /^Only the person .*list of agents of quest "old-quest-0000" cannot be read.*A person uses the Quest panel\.$/.test(e.message) && /old-quest-0000\/members\.json/.test(e.todo), `${what}, ${who}`);
    }
  }
  const cli = await s.cli(['approve', s.id], { HC_TERMINAL_ID: 't51' });
  assert.deepEqual([cli.ok, /"old-quest-0000" cannot be read/.test(cli.error)], [false, true], cli.error);
  assert.deepEqual([s.plan().stage, s.run().pause, s.posts().filter((p) => p.text === 'hello')], ['council', null, []], 'and nothing happened');
});

test('a damaged list of agents never stops the person: the button, a plain shell and a Mac too busy to answer get through', async (t) => {
  for (const [who, terminal, more] of [
    ['the button, in a Herdr opened from the terminal of an agent', 't51', (pid) => ({ parentCommand: () => '/Applications/Herdr.app/Contents/MacOS/Herdr\n', parentPids: () => [process.pid, pid] })],
    ['a shell in Herdr', 't77', () => ({ parentCommand: () => '-zsh', parentPids: () => [process.pid] })],
    ['a shell outside Herdr', undefined, () => ({ parentCommand: () => '-zsh', parentPids: () => [process.pid] })],
    ['ps says nothing at all', 't51', () => ({ parentCommand: () => '', parentPids: () => [], hostCommandRe: /(?!)/ })],
    ['ps does not say who started this', 't51', (pid) => ({ parentCommand: () => '', parentPids: () => [process.pid, pid] })],
  ]) {
    const { s, host } = await besideDamaged(t);
    for (const [what, act] of asPerson(s, s.make(terminal, more(host.pid)), terminal)) await assert.doesNotReject(act(), `${what}, ${who}`);
    assert.deepEqual([s.plan().stage, s.run().pause.you], ['forge', null], who);
  }
});

test('with every list readable a chat goes by its seat alone, as before', async (t) => {
  const { s } = await besideDamaged(t, JSON.stringify({ coordinator: { terminal: 't50' }, members: {} }));
  const srv = s.make('t51', { parentCommand: () => 'node', parentPids: () => [process.pid] });
  for (const [what, act] of asPerson(s, srv, 't51')) await assert.doesNotReject(act(), what);
});
