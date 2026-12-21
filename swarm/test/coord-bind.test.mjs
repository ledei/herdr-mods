import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { readMembers, readPosts, writeMembers } from '../lib/store.mjs';

// A fake hc with a settable live set, a temp herdr-chat registry and a recorded send log.
function setup() {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-bind-'));
  const chats = path.join(appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const live = new Set();
  const sends = [];
  const reg = (chat, terminal, sessionFile, startedAt = 1) =>
    fs.writeFileSync(path.join(chats, `${chat}.json`), JSON.stringify({ v: 1, chat, terminal, sessionFile, pid: null, startedAt }));
  const exec = async (file, args) => {
    if (file !== 'hc') throw new Error(`unexpected ${file}`);
    if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live].map((address) => ({ address, state: 'live' })) }), stderr: '' };
    if (args[0] === 'send') { sends.push(args[1]); return { code: live.has(args[1]) ? 0 : 1, stdout: '', stderr: live.has(args[1]) ? '' : 'no such terminal' }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  const mk = (term) => createServer({ appHome, exec, watchdogMs: 0, env: { HC_TERMINAL_ID: term, HOME: appHome } });
  return { appHome, live, sends, reg, mk };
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
