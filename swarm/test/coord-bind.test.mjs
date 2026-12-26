import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readMembers, readPlan, readPosts, writeMembers } from '../lib/store.mjs';

// A fake hc with a settable live set, a temp herdr-chat registry and a recorded send log.
function setup() {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-bind-'));
  const chats = path.join(appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const live = new Set();
  const sends = [];
  const cwds = {};
  const reg = (chat, terminal, sessionFile, startedAt = 1, extra = {}) =>
    fs.writeFileSync(path.join(chats, `${chat}.json`), JSON.stringify({ v: 1, chat, terminal, sessionFile, pid: process.pid, cwd: '/w', startedAt, ...extra }));
  const exec = async (file, args) => {
    if (file === 'hc' && args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live].map((address) => ({ address, state: 'live', cwd: cwds[address] })) }), stderr: '' };
    if (file !== 'hc') throw new Error(`unexpected ${file}`);
    if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live].map((address) => ({ address, state: 'live' })) }), stderr: '' };
    if (args[0] === 'send') { sends.push(args[1]); return { code: live.has(args[1]) ? 0 : 1, stdout: '', stderr: live.has(args[1]) ? '' : 'no such terminal' }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  const mk = (term) => createServer({ appHome, exec, watchdogMs: 0, hostCommandRe: /node/, env: { HC_TERMINAL_ID: term, HOME: appHome } });
  return { appHome, live, sends, cwds, reg, mk };
}

const SESSION = '/s/a.jsonl';

test('live coordinator terminal is used unchanged', async () => {
  const t = setup();
  t.live.add('t117');
  t.reg('c-6618e64e', 't117', SESSION);
  const srv = t.mk('t117');
  const plan = await srv.callTool('swarm_plan', { title: 'Q' });
  const m = readMembers(t.appHome, plan.swarmId);
  assert.equal(m.coordinator.chatId, 'c-6618e64e');
  assert.equal(m.coordinator.sessionFile, SESSION);
  const r = await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'hi', to: ['coordinator'] });
  assert.deepEqual(r.delivered, [{ target: 'coordinator', terminal: 't117' }]);
  assert.equal(readPosts(t.appHome, plan.swarmId).some((p) => p.kind === 'system'), false);
});

test('dead coordinator terminal rebinds through the session file and persists once', async () => {
  const t = setup();
  t.live.add('t117');
  t.reg('c-6618e64e', 't117', SESSION);
  const plan = await t.mk('t117').callTool('swarm_plan', { title: 'Q' });
  // herdr restart: old terminal gone, same session hosted under a new chat and terminal.
  t.live.delete('t117');
  t.live.add('t11j');
  t.reg('c-50431b92', 't11j', SESSION, 2);
  const srv = t.mk('t11j');
  const r = await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'wake', to: ['coordinator'] });
  assert.deepEqual(r.delivered, [{ target: 'coordinator', terminal: 't11j' }]);
  const m = readMembers(t.appHome, plan.swarmId);
  assert.equal(m.coordinator.terminal, 't11j');
  assert.equal(m.coordinator.chatId, 'c-50431b92');
  await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'again', to: ['coordinator'] });
  const moved = readPosts(t.appHome, plan.swarmId).filter((p) => p.kind === 'system');
  assert.equal(moved.length, 1);
  assert.equal(moved[0].text, 'coordinator moved t117 -> t11j');
  // The re-hosted chat's own process is still the coordinator process (watchdog gate).
  assert.deepEqual(t.sends.slice(-2), ['t11j', 't11j']);
});

test('no registry match reports unresolved instead of delivering', async () => {
  const t = setup();
  t.live.add('t5');
  const plan = await t.mk('t5').callTool('swarm_plan', { title: 'Q' }); // registry empty: no identity
  t.live.delete('t5');
  t.live.add('t6');
  const r = await t.mk('t6').callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'wake', to: ['coordinator'] });
  assert.equal(r.delivered.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].unresolved, /not live/);
});

test('watchdog alert rebinds the coordinator and member terminals', async () => {
  const t = setup();
  t.live.add('t1'); t.live.add('t2');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  t.reg('c-bbbb2222', 't2', '/s/work.jsonl');
  const srv = t.mk('t1');
  const plan = await srv.callTool('swarm_plan', { title: 'Q' });
  const md = readMembers(t.appHome, plan.swarmId);
  md.members.w = { name: 'w', role: 'implementer', provider: 'claude', status: 'working', terminal: 't2', chatId: 'c-bbbb2222', sessionFile: '/s/work.jsonl', lastReadSeq: 0 };
  writeMembers(t.appHome, plan.swarmId, md);
  t.live.clear(); t.live.add('t8'); t.live.add('t9');
  t.reg('c-cccc3333', 't8', '/s/coord.jsonl', 5);
  t.reg('c-dddd4444', 't9', '/s/work.jsonl', 5);
  const post = await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'hey', to: ['w'] });
  assert.deepEqual(post.delivered, [{ target: 'w', terminal: 't9' }]);
  const after = readMembers(t.appHome, plan.swarmId);
  assert.equal(after.members.w.terminal, 't9');
  assert.equal(after.members.w.chatId, 'c-dddd4444');
  assert.equal(after.coordinator.terminal, 't1'); // only touched when woken
  await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'w', text: 'done', to: ['coordinator'] });
  assert.equal(readMembers(t.appHome, plan.swarmId).coordinator.terminal, 't8');
});

test('studio finds a re-hosted chat Quest by session file', async () => {
  const t = setup();
  t.live.add('t1');
  t.reg('c-aaaa1111', 't1', SESSION);
  const plan = await t.mk('t1').callTool('swarm_plan', { title: 'Q' });
  t.live.clear(); t.live.add('t2');
  t.reg('c-eeee5555', 't2', SESSION, 9);
  const snap = await t.mk('t2').runStudioSnapshot({ terminal: 't2' });
  assert.equal(snap.selected?.swarmId, plan.swarmId);
});

const mkMembers = (t, id, members) => {
  const md = readMembers(t.appHome, id);
  md.members = members;
  writeMembers(t.appHome, id, md);
};
const worker = (o) => ({ name: 'w', role: 'implementer', provider: 'claude', status: 'working', lastReadSeq: 0, ...o });
const DEAD_PID = 2 ** 30;

test('verified path backfills a missing identity once, newest entry for a reused address', async () => {
  const t = setup();
  t.live.add('t1'); t.live.add('t6q');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  const srv = t.mk('t1');
  const plan = await srv.callTool('swarm_plan', { title: 'Q' });
  // Older record: no identity at all. Two registries name t6q; the newer one is the live chat.
  t.reg('c-51dee043', 't6q', '/s/old.jsonl', 1);
  t.reg('c-a9d7fc9a', 't6q', '/s/new.jsonl', 7);
  mkMembers(t, plan.swarmId, { w: worker({ terminal: 't6q', chatId: null }) });
  const md = readMembers(t.appHome, plan.swarmId);
  delete md.coordinator.chatId; delete md.coordinator.sessionFile;
  writeMembers(t.appHome, plan.swarmId, md);
  const srv2 = t.mk('t1');
  await srv2.runWatchdogTick(); // no watched swarm: nothing yet
  await srv2.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'go', to: ['w', 'coordinator'] });
  const after = readMembers(t.appHome, plan.swarmId);
  assert.equal(after.members.w.chatId, 'c-a9d7fc9a');
  assert.equal(after.members.w.sessionFile, '/s/new.jsonl');
  assert.equal(after.coordinator.sessionFile, '/s/coord.jsonl');
  assert.equal(readPosts(t.appHome, plan.swarmId).some((p) => p.kind === 'system'), false);
});

test('registry trust: dead pid and pid-with-cwd-match are rejected, pid-less entries use the folder', async () => {
  const t = setup();
  t.live.add('t1');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  const plan = await t.mk('t1').callTool('swarm_plan', { title: 'Q' });
  mkMembers(t, plan.swarmId, { w: worker({ terminal: 't2', chatId: null }) });
  t.live.add('t2');
  t.reg('c-stale000', 't2', '/s/stranger.jsonl', 3, { pid: DEAD_PID, cwd: '/elsewhere' });
  t.cwds.t2 = '/elsewhere'; // cwd matches, but a pid is recorded and dead: never trusted
  const srv = t.mk('t1');
  await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'x', to: ['w'] });
  assert.equal(readMembers(t.appHome, plan.swarmId).members.w.sessionFile, undefined);
  // The same entry without a pid falls back to the folder match.
  t.reg('c-stale000', 't2', '/s/stranger.jsonl', 3, { pid: null, cwd: '/elsewhere' });
  await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'y', to: ['w'] });
  assert.equal(readMembers(t.appHome, plan.swarmId).members.w.sessionFile, '/s/stranger.jsonl');
});

test('EPERM pid and a live pid that is not a herdr-chat host are not trusted', async () => {
  for (const [pid, re] of [[1, /./], [process.pid, /herdr-chat/]]) {
    const t = setup();
    t.live.add('t1'); t.live.add('t2');
    t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
    const plan = await t.mk('t1').callTool('swarm_plan', { title: 'Q' });
    mkMembers(t, plan.swarmId, { w: worker({ terminal: 't2', chatId: null }) });
    t.reg('c-recyc000', 't2', '/s/x.jsonl', 3, { pid, cwd: '/nowhere' });
    const srv = createServer({ appHome: t.appHome, exec: async (f, a) => (a[0] === 'ls' ? { code: 0, stdout: JSON.stringify({ terminals: [{ address: 't1', state: 'live' }, { address: 't2', state: 'live' }] }), stderr: '' } : { code: 0, stdout: '', stderr: '' }), watchdogMs: 0, hostCommandRe: re, env: { HC_TERMINAL_ID: 't1' } });
    await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: 'x', to: ['w'] });
    assert.equal(readMembers(t.appHome, plan.swarmId).members.w.sessionFile, undefined, `pid ${pid}`);
  }
});

test('swarm_add keeps concurrent patches and both records of two simultaneous adds', async () => {
  const t = setup();
  const bin = path.join(t.appHome, 'stub');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  t.live.add('t1');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  let n = 20;
  let plan;
  const base = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file !== 'hc') return { code: 0, stdout: '{}', stderr: '' };
    if (args[0] === 'run') {
      const addr = `t${++n}`;
      t.live.add(addr);
      await new Promise((r) => setTimeout(r, 80));
      // Another process patches members.json while this spawn is in flight.
      const md = readMembers(t.appHome, plan.swarmId);
      md.coordinator.lastReadSeq = 77;
      writeMembers(t.appHome, plan.swarmId, md);
      return { code: 0, stdout: JSON.stringify({ address: addr }), stderr: '' };
    }
    if (args[0] === 'get') return { code: 0, stdout: JSON.stringify({ labels: { 'herdr-chat.chat': `c-${args[1]}` } }), stderr: '' };
    if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...t.live].map((address) => ({ address, state: 'live' })) }), stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const srv = createServer({ appHome: t.appHome, exec: base, watchdogMs: 0, earlyPassMs: [], hostCommandRe: /node/, env: { HC_TERMINAL_ID: 't1', HERDR_CHAT_SUBAGENT: bin, HERDR_CHAT_HOST: bin } });
  plan = await srv.callTool('swarm_plan', { title: 'Q' });
  await Promise.all(['a1', 'a2'].map((name) => srv.callTool('swarm_add', { swarm_id: plan.swarmId, name, provider: 'claude', workspace: 'reviewer', brief: `b ${name}` })));
  const md = readMembers(t.appHome, plan.swarmId);
  assert.deepEqual(Object.keys(md.members).sort(), ['a1', 'a2']);
  assert.equal(md.coordinator.lastReadSeq, 77);
  assert.deepEqual(Object.keys(readPlan(t.appHome, plan.swarmId).tasks).sort(), ['a1', 'a2']);
});

test('a chat whose registry has no sessionFile is not rescanned', async () => {
  const t = setup();
  t.live.add('t1'); t.live.add('t2');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  t.reg('c-nosf0000', 't2', undefined);
  const plan = await t.mk('t1').callTool('swarm_plan', { title: 'Q' });
  mkMembers(t, plan.swarmId, { w: worker({ terminal: 't2', chatId: 'c-nosf0000' }) });
  const srv = t.mk('t1');
  let reads = 0;
  const orig = fs.readdirSync;
  fs.readdirSync = (...a) => { if (String(a[0]).endsWith('chats')) reads++; return orig(...a); };
  try {
    await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: '1', to: ['w'] });
    const first = reads;
    await srv.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'x', text: '2', to: ['w'] });
    assert.equal(reads, first + 1, 'one read, to see whose number it is now, and no search for the session file');
  } finally { fs.readdirSync = orig; }
});

test('a concurrent members.json change is not lost and a duplicate move is not posted', async () => {
  const t = setup();
  t.live.add('t1');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  const plan = await t.mk('t1').callTool('swarm_plan', { title: 'Q' });
  mkMembers(t, plan.swarmId, { w: worker({ terminal: 't2', chatId: 'c-bbbb2222', sessionFile: '/s/w.jsonl' }), k: worker({ name: 'k', terminal: 't3', status: 'killed', chatId: 'c-kkkk', sessionFile: '/s/k.jsonl' }), n: worker({ name: 'n', terminal: 't4' }) });
  t.live.delete('t2'); t.live.add('t9'); t.live.add('t8');
  t.reg('c-cccc3333', 't9', '/s/w.jsonl', 5);
  t.reg('c-kkkk9999', 't8', '/s/k.jsonl', 5);
  const a = t.mk('t1');
  const b = t.mk('t1');
  const stale = readMembers(t.appHome, plan.swarmId); // process A read before B rebinds
  const terminals = [...t.live].map((address) => ({ address, state: 'live' }));
  await b.runWatchdogTick(); // nothing watched: no-op
  // B rebinds w; meanwhile another writer changed lastReadSeq on the file.
  const md = readMembers(t.appHome, plan.swarmId);
  md.members.n.lastReadSeq = 42;
  writeMembers(t.appHome, plan.swarmId, md);
  const r1 = await a.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'coordinator', text: 'one', to: ['w', 'k', 'n'] });
  assert.equal(r1.delivered.find((d) => d.target === 'w').terminal, 't9');
  assert.equal(r1.skipped.some((s) => s.target === 'k'), true); // killed: not active
  const after = readMembers(t.appHome, plan.swarmId);
  assert.equal(after.members.n.lastReadSeq, 42);
  assert.equal(after.members.k.terminal, 't3'); // killed member never rebound
  // A second process still holding the old copy resolves the same move: no second write, no second post.
  stale.members.w.terminal = 't2';
  await b.callTool('swarm_post', { swarm_id: plan.swarmId, from: 'coordinator', text: 'two', to: ['w'] });
  assert.equal(readPosts(t.appHome, plan.swarmId).filter((p) => p.kind === 'system' && /w moved/.test(p.text)).length, 1);
  assert.ok(terminals.length > 0 && stale);
});

test('member without a sessionFile still rebinds by chatId', async () => {
  const t = setup();
  t.live.add('t1');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  const plan = await t.mk('t1').callTool('swarm_plan', { title: 'Q' });
  mkMembers(t, plan.swarmId, { w: worker({ terminal: 't2', chatId: 'c-bbbb2222' }) });
  t.live.add('t7');
  t.reg('c-bbbb2222', 't7', '/s/w.jsonl', 4);
  const r = await t.mk('t1').callTool('swarm_post', { swarm_id: plan.swarmId, from: 'coordinator', text: 'x', to: ['w'] });
  assert.deepEqual(r.delivered, [{ target: 'w', terminal: 't7' }]);
  assert.equal(readMembers(t.appHome, plan.swarmId).members.w.sessionFile, '/s/w.jsonl');
});

test('swarm_plan warns about missing tasks, plan_file and threads, writes plan.md and opens the Quest panel once', async () => {
  const t = setup();
  t.live.add('t1');
  const srv = createServer({ appHome: t.appHome, exec: async () => ({ code: 0, stdout: '{}', stderr: '' }), watchdogMs: 0, earlyPassMs: [], env: { HC_TERMINAL_ID: 't1' } });
  const plan = await srv.callTool('swarm_plan', { title: 'Q', goal_line: 'ship it' });
  assert.equal(plan.warnings.length, 3);
  assert.equal(plan.plan.planFile, path.join(plan.path, 'plan.md'));
  assert.match(fs.readFileSync(plan.plan.planFile, 'utf8'), /# Q\n\nship it/);
  assert.equal(plan.panelOpened, true);
  const ask = JSON.parse(fs.readFileSync(path.join(t.appHome, 'data', 'panel', 'ask.json'), 'utf8'));
  assert.deepEqual({ op: ask.op, id: ask.id, terminal: ask.terminal }, { op: 'open', id: 'swarm', terminal: 't1' });
  assert.equal(typeof ask.at, 'number');
  // An update with tasks and threads: no panel again, the generated plan.md follows, only the plan_file warning stays.
  const again = await srv.callTool('swarm_plan', { swarm_id: plan.swarmId, title: 'Q', tasks: { a: 'Build it' }, threads: [{ title: 'Pill works' }] });
  assert.equal(again.panelOpened, false);
  assert.equal(again.warnings.length, 1);
  assert.match(again.warnings[0], /plan_file/);
  assert.match(fs.readFileSync(again.plan.planFile, 'utf8'), /\*\*a\*\*: Build it/);
  // A plan_file of the coordinator's is kept and nothing is generated.
  const own = path.join(t.appHome, 'mine.md');
  fs.writeFileSync(own, '# mine\n');
  const withFile = await srv.callTool('swarm_plan', { swarm_id: plan.swarmId, title: 'Q', plan_file: own });
  assert.equal(withFile.plan.planFile, own);
  assert.equal(withFile.warnings, undefined);
  // The Quest panel can be switched off.
  const quiet = setup();
  const s2 = createServer({ appHome: quiet.appHome, exec: async () => ({ code: 0, stdout: '{}', stderr: '' }), watchdogMs: 0, earlyPassMs: [], env: { HC_TERMINAL_ID: 't1', HERDR_SWARM_NO_PANEL: '1' } });
  const p2 = await s2.callTool('swarm_plan', { title: 'Q2' });
  assert.equal(p2.panelOpened, false);
  assert.equal(fs.existsSync(path.join(quiet.appHome, 'data', 'panel', 'ask.json')), false);
});

test('swarm_add keeps the step title from swarm_plan or its task argument, and derives a short one from the brief otherwise', async () => {
  const t = setup();
  const bin = path.join(t.appHome, 'stub');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  t.live.add('t1');
  t.reg('c-aaaa1111', 't1', '/s/coord.jsonl');
  let n = 40;
  const exec = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file !== 'hc') return { code: 0, stdout: '{}', stderr: '' };
    if (args[0] === 'run') { const addr = `t${++n}`; t.live.add(addr); return { code: 0, stdout: JSON.stringify({ address: addr }), stderr: '' }; }
    if (args[0] === 'get') return { code: 0, stdout: JSON.stringify({ labels: { 'herdr-chat.chat': `c-${args[1]}` } }), stderr: '' };
    if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...t.live].map((address) => ({ address, state: 'live' })) }), stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const srv = createServer({ appHome: t.appHome, exec, watchdogMs: 0, earlyPassMs: [], hostCommandRe: /node/, env: { HC_TERMINAL_ID: 't1', HERDR_SWARM_NO_PANEL: '1', HERDR_CHAT_SUBAGENT: bin, HERDR_CHAT_HOST: bin } });
  const plan = await srv.callTool('swarm_plan', { title: 'Q', tasks: { a1: 'Build the pill' } });
  const add = (name, extra) => srv.callTool('swarm_add', { swarm_id: plan.swarmId, name, provider: 'claude', workspace: 'reviewer', ...extra });
  const r1 = await add('a1', { brief: 'Repo: /Users/x/repo\nA very long brief that used to become the step title' });
  const r2 = await add('a2', { brief: 'Repo: /Users/x/repo\nImplement the layout installer\nMore detail' });
  const r3 = await add('a3', { brief: 'whatever', task: 'Verify it' });
  const tasks = readPlan(t.appHome, plan.swarmId).tasks;
  assert.equal(tasks.a1, 'Build the pill');
  assert.equal(r1.warnings, undefined);
  assert.equal(tasks.a2, 'Implement the layout installer');
  assert.match(r2.warnings[0], /no step title for @a2/);
  assert.equal(tasks.a3, 'Verify it');
  assert.equal(r3.warnings, undefined);
});
