// The Council as an open chat: who gets a post, when it arrives, what is held back and what the alarm counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import * as gate from '../lib/gate.mjs';
import { readMembers, readPlan, readPosts, readRun, updatePlan } from '../lib/store.mjs';

const STEPS = '# Plan\n\n### Step 1: core\n- owner: core-dev\n- owns: src/core/\n- done: tests pass\n\n## Done when\n- `npm test` ends with 0 failures\n\n## Agents\n- size: medium\n- core-dev (builder): claude opus high, because it is the riskiest part\n- check (verifier): claude opus high, because it has to find what others missed\n\n## Proof\n- Level: Quick\n- Touches: none\n\n## Eval\n1. It works.\n\n## What the Council settled\n- Agreed: one queue is enough (@map, @risk)\n- Disputed: none\n';

/** A quest in a home of its own with a made-up hc, a clock the test moves, and one server per terminal. */
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-chat-'));
  const appHome = path.join(tmp, 'app');
  const sent = [];
  const live = new Map([['t1', { address: 't1', state: 'live', status: 'idle', labels: {} }]]);
  const hc = { answers: true, exit: {} }; // exit[terminal]: what `hc send` there ends with
  let n = 10;
  let at = 1_000_000;
  const exec = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file === 'hc') {
      if (args[0] === 'run') {
        const a = `t${++n}`;
        live.set(a, { address: a, state: 'live', status: 'idle', labels: {} });
        return { code: 0, stdout: JSON.stringify({ address: a }), stderr: '' };
      }
      if (args[0] === 'send') {
        const code = hc.exit[args[1]] ?? 0;
        if (code) return { code, stdout: '', stderr: 'nothing was typed' };
        sent.push({ to: args[1], text: args[2] });
      }
      if (args[0] === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
      if (args[0] === 'ls') return hc.answers ? { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: '' } : { code: 1, stdout: '', stderr: 'no answer' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const make = (terminal) => createServer({ appHome, exec, platform: 'darwin', watchdogMs: 0, earlyPassMs: [], now: () => at, env: { ...process.env, HC_TERMINAL_ID: terminal } });
  const srv = make('t1');
  const planFile = path.join(tmp, 'my-plan.md');
  fs.writeFileSync(planFile, STEPS);
  let id;
  const call = (tool, args = {}) => srv.callTool(tool, { swarm_id: id, ...args });
  const add = (name, more = {}) => call('swarm_add', { name, provider: 'claude', workspace: 'reviewer', role: 'researcher', brief: 'read', task: 'read', ...more });
  const start = async (names, plan = {}) => {
    ({ swarmId: id } = await srv.callTool('swarm_plan', { title: 'Q', cwd: tmp, coordinator_terminal: 't1', plan_file: planFile, ...plan }));
    for (const name of names) await add(name);
    return id;
  };
  const post = (from, to, text = `${from} found something`, kind = 'message', extra = {}) => call('swarm_post', { from, ...(to === null ? {} : { to: [].concat(to) }), text, kind, ...extra });
  const posts = () => readPosts(appHome, id);
  const terminal = (name) => (name === 'coordinator' ? 't1' : readMembers(appHome, id).members[name].terminal);
  /** The server that runs in `name`'s own terminal, as its tool process does. One per name: it is one process. */
  const own = new Map();
  const of = (name) => { if (!own.has(name)) own.set(name, make(terminal(name))); return own.get(name); };
  const status = (what, ...names) => { for (const name of names) live.get(terminal(name)).status = what; };
  const got = (name) => sent.filter((x) => x.to === terminal(name)).map((x) => x.text);
  /** A Council that is open: everyone has reported and swarm_council has seated them. */
  const council = async (names, plan) => {
    await start(names, plan);
    for (const name of names) await post(name, 'coordinator', `${name} says the ${name} finding holds`, 'done');
    await call('swarm_council');
    sent.length = 0;
  };
  return {
    tmp, appHome, sent, live, hc, srv, make, of, call, add, start, council, post, posts, status, got, terminal,
    id: () => id,
    wait: (ms) => { at += ms; },
    edit: (f) => updatePlan(appHome, id, f),
    plan: () => readPlan(appHome, id),
    run: () => readRun(appHome, id),
    last: () => posts().at(-1),
  };
}

test('NEW is rules 2; OPEN is NEW during a Council of two or more, before the approval', () => {
  const round = (members) => ({ round: { seq: 1, members } });
  assert.equal(gate.newChat({ rules: 2 }), true);
  assert.equal(gate.newChat({ rules: 1 }), false);
  assert.equal(gate.newChat({}), false);
  assert.equal(gate.openChat({ rules: 2, stage: 'council', council: round(['a', 'b']) }), true);
  assert.equal(gate.openChat({ rules: 2, stage: 'archive', council: round(['a', 'b']) }), true, 'a new version sends the stage back');
  assert.equal(gate.openChat({ rules: 2, stage: 'council', recipe: 'question', council: round(['a', 'b']) }), true, 'question quests too');
  assert.equal(gate.openChat({ rules: 2, stage: 'council', council: round(['a']) }), false, 'a round with one is saved when somebody is left out');
  assert.equal(gate.openChat({ rules: 2, stage: 'archive' }), false, 'no Council');
  assert.equal(gate.openChat({ rules: 2, stage: 'forge', council: round(['a', 'b']) }), false, 'approved');
  assert.equal(gate.openChat({ rules: 1, stage: 'council', council: round(['a', 'b']) }), false);
});

for (const rules of [1, undefined]) {
  test(`rules ${rules ?? 'none'}: 4 posts, to as addressed, sent at once into a working chat`, async () => {
    const s = setup();
    await s.start(['map', 'risk', 'ux']);
    s.edit((p) => { p.rules = rules; });
    for (const name of ['map', 'risk', 'ux']) await s.post(name, 'coordinator', `${name} found it`, 'done');
    await s.call('swarm_council');
    s.sent.length = 0;
    s.status('working', 'map', 'risk', 'ux', 'coordinator');
    for (let i = 0; i < 4; i++) await s.post('map', 'risk', 'word '.repeat(200));
    await assert.rejects(s.post('map', 'risk'), /4 Council posts/);
    assert.equal(s.got('risk').length, 4);
    assert.equal(s.got('ux').length, 0);
    assert.deepEqual([s.last().also, s.last().held], [undefined, undefined]);
    assert.doesNotMatch(s.got('risk')[0], /for your information|asked to answer/i);
  });
}

test('a small job has no open chat: a post reaches whom it names, at once, and nothing is held', async () => {
  const s = setup();
  await s.start(['map'], { recipe: 'bug' });
  await s.add('doubter', { role: 'challenger' });
  s.sent.length = 0;
  s.status('working', 'map', 'doubter');
  await s.post('map', 'coordinator', 'done here', 'done');
  await s.post('doubter', 'map', 'look at this');
  assert.deepEqual(s.sent.map((x) => x.to), ['t1', s.terminal('map')]);
  assert.deepEqual([s.last().also, s.last().held], [undefined, undefined]);
});

const words = (n) => 'word '.repeat(n).trim();

test('rules 2: 10 posts to the others in a round; whom the author named is what counts', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  for (let i = 0; i < 12; i++) await s.post('map', 'coordinator'); // to the coordinator alone: free
  for (let i = 0; i < 4; i++) await s.post('map', 'risk'); // before the round, as today's cap
  const names = [['risk'], [], ['map'], ['coordinator', 'risk'], ['nobody-by-that-name']];
  for (let i = 0; i < 6; i++) await s.post('map', names[i % names.length]);
  await assert.rejects(s.post('map', 'risk'), /10 Council posts/);
  await assert.rejects(s.post('map', []), /10 Council posts/, 'naming nobody counts');
  await s.post('map', 'coordinator'); // still free
});

test('rules 2: a sign-off that names nobody is counted, also after the coordinator was added to it', async () => {
  const s = setup();
  await s.council(['map', 'risk']);
  const found = s.posts().find((p) => p.from === 'risk').seq;
  await s.post('map', 'risk', `#${found} "the risk finding holds" only for new quests, because old ones have no stage field at all.`);
  await s.post('map', [], 'all said\nDisputed: none', 'done');
  assert.deepEqual(s.last().to, ['coordinator']);
  for (let i = 0; i < 8; i++) await s.post('map', 'risk');
  await assert.rejects(s.post('map', 'risk'), /10 Council posts/);
});

test('rules 2: 80 words to the others, 81 are refused before anything is saved, and the refusal says how to shorten', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.post('map', 'risk', `${words(78)} src/a.mjs:12 #12`); // a path and a number are one word each
  const before = s.posts().length;
  await assert.rejects(s.post('map', 'risk', words(81)), (e) => {
    assert.match(e.message, /81 words/);
    assert.match(e.message, /80/);
    assert.match(e.message, /file:line/);
    assert.match(e.message, /logs\/map\.log/);
    return true;
  });
  await assert.rejects(s.post('map', [], words(81)), /81 words/, 'naming nobody is a post to the others');
  assert.equal(s.posts().length, before);
  await s.post('map', 'coordinator', words(200)); // not counted, so any length
  s.edit((p) => { p.stage = 'forge'; });
  await s.post('map', 'risk', words(200)); // after the approval, as today
});

test('rules 2: a challenger has the same limits', async () => {
  const s = setup();
  await s.start(['map'], { recipe: 'bug' });
  await s.add('doubter', { role: 'challenger' });
  await assert.rejects(s.post('doubter', 'map', words(81)), /81 words/);
  for (let i = 0; i < 10; i++) await s.post('doubter', 'map');
  await assert.rejects(s.post('doubter', 'map'), /10 Council posts/);
});

const ASKED = /You are asked to answer/;
const INFO = /For your information/;
/** Who got post number `seq`, and as what. */
const reached = (s, seq, ...names) => Object.fromEntries(names.map((name) => {
  const text = s.got(name).join('\n').split('<swarm ').find((part) => part.includes(`seq="#${seq}"`));
  return [name, !text ? '-' : ASKED.test(text) ? 'asked' : INFO.test(text) ? 'info' : 'plain'];
}));
const ALL = ['coordinator', 'map', 'risk', 'ux', 'doubter'];
/** A Council of three, with a challenger beside it. */
const table = async () => {
  const s = setup();
  await s.council(['map', 'risk', 'ux'], { recipe: 'bug' });
  await s.add('doubter', { role: 'challenger' });
  s.sent.length = 0;
  return s;
};

test('open chat: the named one is asked, everyone else gets it for information, challengers too', async () => {
  const s = await table();
  const { seq } = await s.post('map', 'risk', 'is the queue enough?');
  assert.deepEqual(reached(s, seq, ...ALL), { coordinator: '-', map: '-', risk: 'asked', ux: 'info', doubter: 'info' });
  assert.deepEqual([s.last().to, s.last().also], [['risk'], ['ux', 'doubter']]);
});

test('open chat: a post that names nobody, or only the coordinator, reaches the others too', async () => {
  const s = await table();
  const nobody = await s.post('map', [], 'the queue is one file');
  const boss = await s.post('map', 'coordinator', 'done\nDisputed: none', 'done');
  assert.deepEqual(reached(s, nobody.seq, ...ALL), { coordinator: '-', map: '-', risk: 'info', ux: 'info', doubter: 'info' });
  assert.deepEqual(reached(s, boss.seq, ...ALL), { coordinator: 'plain', map: '-', risk: 'info', ux: 'info', doubter: 'info' });
});

test('open chat: a quote with names in it asks nobody', async () => {
  const s = await table();
  const { seq } = await s.post('map', null, 'the notes say "ask @ux about it" and I disagree');
  assert.deepEqual(reached(s, seq, 'risk', 'ux'), { risk: 'info', ux: 'info' });
});

test('open chat: a coordinator post reaches the others when it names somebody; a line to the person wakes nobody', async () => {
  const s = await table();
  const named = await s.post('coordinator', 'ux', 'look at the labels');
  assert.deepEqual(reached(s, named.seq, ...ALL), { coordinator: '-', map: 'info', risk: 'info', ux: 'asked', doubter: 'info' });
  s.sent.length = 0;
  await s.post('coordinator', [], 'I will ask the team');
  assert.deepEqual(s.sent, []);
});

test('open chat: not for the person, the engine, a brief, or before a Council', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.post('map', 'risk');
  assert.equal(s.last().also, undefined, 'no round yet');
  await s.post('map', 'coordinator', 'found', 'done');
  await s.post('risk', 'coordinator', 'found', 'done');
  await s.call('swarm_council');
  assert.equal(s.last().also, undefined, 'the opening is the engine');
  await s.srv.personPost(s.id(), '@map look');
  assert.equal(s.last().also, undefined);
  await s.post('coordinator', 'map', 'a short brief', 'brief', { channel: 'brief' });
  assert.equal(s.last().also, undefined);
});

test('open chat: not who was killed or left out; a newcomer under that name is in it', async () => {
  const s = await table();
  await s.call('swarm_kill', { name: 'risk' });
  await s.call('swarm_council', { without: ['ux'] });
  await s.post('map', [], 'one');
  assert.deepEqual(s.last().also, ['doubter']);
  await s.call('swarm_kill', { name: 'ux' });
  await s.add('ux');
  await s.add('late');
  await s.post('map', [], 'two');
  assert.deepEqual(s.last().also.sort(), ['doubter', 'late', 'ux']);
});

test('open chat: after ten posts to the coordinator alone, the next ones go to the coordinator alone and say so', async () => {
  const s = await table();
  for (let i = 0; i < 10; i++) await s.post('map', 'coordinator');
  assert.deepEqual(s.last().also, ['risk', 'ux', 'doubter'], 'the tenth still reaches the others');
  const r = await s.post('map', 'coordinator');
  assert.match(r.note ?? '', /coordinator alone/);
  assert.deepEqual(s.last().also, []);
  assert.deepEqual(r.delivered.map((d) => d.target), ['coordinator']);
});
