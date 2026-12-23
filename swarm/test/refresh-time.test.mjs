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
    exec: async (cmd, args) => {
      if (args[0] === 'inspect') {
        calls.push(args[2]);
        asking.most = Math.max(asking.most, ++asking.now);
        await new Promise((r) => setTimeout(r, SLOW));
        asking.now--;
        return opts.reply?.(args[2]) ?? { code: 1, stdout: '', stderr: 'no host' };
      }
      return cmd === 'hc' && args[0] === 'ls' ? { code: 0, stdout: '[]', stderr: '' } : { code: 127, stdout: '', stderr: '' };
    },
    ...opts.server,
  });
  const { swarmId } = await srv.callTool('swarm_plan', { title: 'Made up', cwd: '/tmp/made-up', approval: false });
  const file = path.join(home, 'data', 'herdr-swarm', swarmId, 'members.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.members = Object.fromEntries(Array.from({ length: WORKERS }, (_, i) => [`w${i}`, { provider: 'codex', status: 'idle', chatId: `c-${i}`, terminal: `t${i}` }]));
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
