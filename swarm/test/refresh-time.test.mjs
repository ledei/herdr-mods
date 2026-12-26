// The Quest panel stops a refresh after 8 s. A worker whose chat host is gone answers nothing for 3-4 s.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';

const SLOW = 150; // stands for the 3-4 s
const WORKERS = 8;

async function quest(t, opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-time-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const calls = [];
  const asking = { now: 0, most: 0 };
  const srv = createServer({
    appHome: home,
    env: { ...process.env, HERDR_QUEST_LOG: '1', HERDR_CHAT_HOST: process.execPath },
    exec: async (cmd, args, how) => {
      if (args[0] === 'inspect') {
        calls.push(args[2]);
        asking.most = Math.max(asking.most, ++asking.now);
        await new Promise((r) => setTimeout(r, SLOW));
        asking.now--;
        return opts.reply?.(args[2], how) ?? { code: 1, stdout: '', stderr: 'no host' };
      }
      return cmd === 'hc' && args[0] === 'ls' ? { code: 0, stdout: '[]', stderr: '', ...opts.ls } : { code: 127, stdout: '', stderr: '' };
    },
    ...opts.server,
  });
  const { swarmId } = await srv.callTool('swarm_plan', { title: 'Made up', cwd: '/tmp/made-up', approval: false });
  const file = path.join(home, 'data', 'herdr-swarm', swarmId, 'members.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.members = Object.fromEntries(Array.from({ length: opts.workers ?? WORKERS }, (_, i) => [`w${i}`, { provider: 'codex', status: 'idle', chatId: `c-${i}`, terminal: `t${i}` }]));
  fs.writeFileSync(file, JSON.stringify(data));
  return { srv, swarmId, calls, asking, log: () => fs.readFileSync(srv.questLog.file, 'utf8').split('\n').filter((l) => l.includes('studio.slow')) };
}

test('a refresh asks every worker once, side by side: gone hosts cost one wait, not one each', async (t) => {
  const q = await quest(t);
  const snap = await q.srv.runStudioSnapshot({ swarm_id: q.swarmId });
  assert.equal(Object.keys(snap.selected.members).length, WORKERS);
  assert.equal(q.calls.length, WORKERS, 'one question per worker');
  assert.equal(q.asking.most, WORKERS, 'all asked at the same time');
});

test('the one answer gives the model and the usage limit', async (t) => {
  const q = await quest(t, { reply: (chat) => ({ code: 0, stdout: JSON.stringify({ state: { model: { name: 'M' }, thinking: 'high', ...(chat === 'c-3' ? { rateLimit: { message: 'made up limit' } } : {}) } }), stderr: '' }) });
  const { members } = (await q.srv.runStudioSnapshot({ swarm_id: q.swarmId })).selected;
  assert.deepEqual([members.w3.liveModel, members.w3.liveEffort, members.w3.rateLimited, members.w2.rateLimited], ['M', 'high', true, false]);
});

test('a slow refresh writes what it is waiting for before it is stopped, and how long each part took', async (t) => {
  const q = await quest(t, { server: { slowMs: 60 } });
  await q.srv.runStudioSnapshot({ swarm_id: q.swarmId });
  const [during, after] = q.log().map((l) => JSON.parse(l.slice(l.indexOf('{'))));
  assert.match(during.waitingFor[0].cmd, /inspect --chat c-0/);
  assert.equal(typeof during.late, 'number');
  assert.equal(typeof during.phases.providers, 'number');
  assert.equal(after.done, true);
  assert.ok(after.phases.read >= SLOW);
});

test('a quick refresh writes nothing', async (t) => {
  const q = await quest(t);
  await q.srv.runStudioSnapshot({ swarm_id: q.swarmId });
  assert.equal(fs.existsSync(q.srv.questLog.file) ? q.log().length : 0, 0);
});

// ---- who is asked: a question to a chat host that is gone is a process that waits 3-4 s for nothing ----

/** What `hc ls --all --json` says: it also lists the terminals that ended. */
const listed = (...terminals) => ({ stdout: JSON.stringify({ terminals: terminals.map(([address, state, status = 'idle']) => ({ address, state, status, turn: 2 })) }) });
const answer = (state) => ({ code: 0, stdout: JSON.stringify({ state }), stderr: '' });
const read = async (q) => (await q.srv.callTool('swarm_read', { swarm_id: q.swarmId })).members;

test('only a worker whose terminal is live is asked; the row of another one is what a question without an answer gives', async (t) => {
  const q = await quest(t, { workers: 3, ls: listed(['t0', 'live'], ['t1', 'finished']), reply: (chat) => (chat === 'c-0' ? answer({ model: { name: 'M' }, thinking: 'high' }) : null) });
  const members = await read(q);
  assert.deepEqual(q.calls, ['c-0']);
  assert.equal(members.w0.liveModel, 'M');
  const row = (i, more) => ({ provider: 'codex', status: 'idle', chatId: null, terminal: `t${i}`, liveState: 'unknown', liveStatus: 'idle', turn: null, live: undefined, landing: null, dialog: null, liveModel: null, liveEffort: null, rateLimited: false, rateLimit: null, ...more });
  assert.deepEqual(members.w1, row(1, { liveState: 'finished', turn: 2, live: { status: 'idle', state: 'finished', reason: undefined } }), 'ended, and still in the list');
  assert.deepEqual(members.w2, row(2), 'not in the list');
});

test('without an answer from hc ls every worker is asked', async (t) => {
  for (const ls of [{ code: 1, stdout: '' }, { stdout: 'no json' }, { stdout: '[]' }]) {
    const q = await quest(t, { workers: 3, ls });
    await read(q);
    assert.deepEqual(q.calls.sort(), ['c-0', 'c-1', 'c-2'], JSON.stringify(ls));
  }
});

test('a live agent that waits for the person still shows its question', async (t) => {
  const q = await quest(t, { workers: 2, ls: listed(['t0', 'live', 'blocked'], ['t1', 'finished']), reply: () => answer({ dialog: { id: 'd1', method: 'permission', title: 'May I?', choices: [{ id: 'y', label: 'Yes', kind: 'allow' }] } }) });
  assert.deepEqual((await read(q)).w0.dialog, { id: 'd1', method: 'permission', title: 'May I?', detail: '', choices: [{ id: 'y', label: 'Yes', kind: 'allow' }] });
});

test('at most 8 are asked at the same time, also by two reads, and one that fails or hangs only costs its own time', async (t) => {
  const limits = [];
  const q = await quest(t, {
    workers: 20,
    ls: listed(...Array.from({ length: 20 }, (_, i) => [`t${i}`, 'live'])),
    reply: (chat, how) => {
      limits.push(how?.timeout);
      if (chat === 'c-1') throw new Error('made up');
      return chat === 'c-2' ? { code: 124, stdout: '', stderr: '' } : answer({ model: { name: 'M' } });
    },
  });
  const [members] = await Promise.all([read(q), read(q)]);
  assert.equal(q.asking.most, 8);
  assert.equal(q.calls.length, 40);
  assert.deepEqual(Object.keys(members).filter((n) => members[n].liveModel !== 'M'), ['w1', 'w2']);
  assert.ok(limits.every((ms) => ms > 0 && ms <= 5000), 'each question is stopped when it hangs');
  assert.equal((await read(q)).w19.liveModel, 'M', 'and the next read asks again');
});
