// The Council as an open chat: who gets a post, when it arrives, what is held back and what the alarm counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import * as gate from '../lib/gate.mjs';
import { running, standIns } from './fake/side-run.mjs';
import { diagnoseStall, readMembers, readPlan, readPosts, readRun, updatePlan } from '../lib/store.mjs';

const BIN = path.join(import.meta.dirname, '..', 'bin', 'herdr-swarm.mjs');
const FAKE = path.join(import.meta.dirname, 'fake');
const STEPS = '# Plan\n\n### Step 1: core\n- owner: core-dev\n- owns: src/core/\n- done: tests pass\n\n## Done when\n- `npm test` ends with 0 failures\n\n## Agents\n- size: medium\n- core-dev (builder): claude opus high, because it is the riskiest part\n- check (verifier): claude opus high, because it has to find what others missed\n\n## Proof\n- Level: Quick\n- Touches: none\n\n## Eval\n1. It works.\n\n## What the Council settled\n- Agreed: one queue is enough (@map, @risk)\n- Disputed: none\n';

/** A quest in a home of its own with a made-up hc, a clock the test moves, and one server per terminal. */
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-chat-'));
  const appHome = path.join(tmp, 'app');
  const sent = [];
  const live = new Map([['t1', { address: 't1', state: 'live', status: 'idle', labels: {} }]]);
  // exit[terminal]: what `hc send` there ends with. hang: it never ends. turns: what is sent starts a turn.
  const hc = { answers: true, exit: {}, hang: false, turns: false, tries: {} };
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
        hc.tries[args[1]] = (hc.tries[args[1]] ?? 0) + 1;
        if (hc.onSend) { const then = hc.onSend; hc.onSend = null; await then(); }
        const code = hc.exit[args[1]] ?? 0;
        if (code) return { code, stdout: '', stderr: 'nothing was typed' };
        if (hc.hang) return new Promise(() => {});
        sent.push({ to: args[1], text: args[2] });
        if (hc.turns && live.has(args[1])) live.get(args[1]).status = 'working';
      }
      if (args[0] === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
      if (args[0] === 'ls' && hc.onLs) { const then = hc.onLs; hc.onLs = null; await then(); }
      if (args[0] === 'ls') return hc.answers ? { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: '' } : { code: 1, stdout: '', stderr: 'no answer' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const make = (terminal, options) => createServer({ appHome, exec, platform: 'darwin', watchdogMs: 0, earlyPassMs: [], now: () => at, ...options, env: { ...process.env, HC_TERMINAL_ID: terminal } });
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
  /** `name`'s turn runs, and its tool process is there. */
  const busy = async (...names) => { for (const name of names) { status('working', name); await of(name).tick(); } };
  /** `name`'s turn ends, and its tool process looks. */
  const rests = async (...names) => { for (const name of names) { status('done', name); await of(name).tick(); } };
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
    tmp, appHome, sent, live, hc, srv, make, of, busy, rests, planFile, call, add, start, council, post, posts, status, got, terminal,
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

test('rules 1: a post to the coordinator alone does not use up one of the 4', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  s.edit((p) => { p.rules = 1; });
  for (const name of ['map', 'risk']) await s.post(name, 'coordinator', `${name} found it`, 'done');
  await s.call('swarm_council');
  await s.post('map', 'coordinator', 'a note for you');
  for (let i = 0; i < 4; i++) await s.post('map', 'risk', `post ${i}`);
  await assert.rejects(s.post('map', 'risk'), /4 Council posts/);
});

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
  const boss = await s.post('map', 'coordinator', 'the lock is one file too');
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

/** How often `mark` was typed to `name`. */
const times = (s, name, mark) => s.got(name).join('\n').split(mark).length - 1;
/** In a Council of three, each takes up a teammate's finding, so that a sign-off counts. */
const discuss = async (s) => {
  for (const [a, b] of [['map', 'risk'], ['risk', 'ux'], ['ux', 'map']]) {
    const seq = s.posts().find((p) => p.from === b).seq;
    await s.post(a, b, `#${seq} "the ${b} finding holds" only for new quests, because old ones have no stage field at all.`);
  }
};
const agree = async (s, ...names) => { for (const name of names) await s.post(name, 'coordinator', `${name} agrees\nDisputed: none`, 'done'); };
const PLAN_WITH_RECIPE = `${STEPS}\n## Recipe\n- kind: bug\n- others depend on: none\n- fails: npm test ends with 1 failure\n`;
const seqsIn = (text) => [...text.matchAll(/seq="#(\d+)"/g)].map(([, n]) => Number(n));
const waiting = (s) => s.run().waiting.map((w) => `${w.seq}>${w.to}`);

test('waiting: what comes while an agent works is handed over together when its turn ends', async () => {
  const s = await table();
  await s.busy('risk');
  const seqs = [];
  for (const text of ['one', 'two', 'three']) seqs.push((await s.post('map', 'risk', text)).seq);
  const answer = await s.post('ux', 'risk', 'four');
  seqs.push(answer.seq);
  assert.deepEqual(s.got('risk'), []);
  assert.deepEqual(answer.delivered.find((d) => d.target === 'risk'), { target: 'risk', terminal: s.terminal('risk'), waits: 'waits until @risk has finished its turn' });
  assert.equal(answer.skipped.length, 0, 'waiting counts as arrived');
  await s.of('risk').tick();
  assert.deepEqual(s.got('risk'), [], 'its turn still runs');
  await s.rests('risk');
  assert.equal(s.got('risk').length, 1, 'one send');
  assert.deepEqual(seqsIn(s.got('risk')[0]), seqs, 'all of them, in the order of the board');
  assert.match(s.got('risk')[0], /asked to answer/);
  await s.rests('risk');
  assert.equal(s.got('risk').length, 1, 'nothing twice');
  assert.deepEqual(waiting(s).filter((w) => w.endsWith('>risk')), []);
});

test('waiting: without a tool process that lives and has just said so, a working agent is sent to at once', async () => {
  const s = await table();
  s.status('working', 'risk');
  await s.post('map', 'risk', 'no tool process');
  assert.equal(s.got('risk').length, 1);
  await s.busy('risk');
  s.wait(16_000);
  await s.post('map', 'risk', 'its sign of life is old');
  assert.equal(s.got('risk').length, 2);
  const gone = spawnSync('true').pid; // a process that has ended
  await s.make(s.terminal('risk'), { pid: gone }).tick();
  await s.post('map', 'risk', 'its process is gone');
  assert.equal(s.got('risk').length, 3);
});

test('waiting: a resting or failed agent is sent to at once, also with a tool process', async () => {
  const s = await table();
  await s.of('risk').tick();
  for (const status of ['idle', 'done', 'error']) {
    s.status(status, 'risk');
    s.sent.length = 0;
    await s.post('map', 'risk', status);
    assert.equal(s.got('risk').length, 1, status);
  }
});

test('waiting: a dialog open keeps it, with no tool process alive; the next post sends both', async () => {
  const s = await table();
  s.status('blocked', 'risk');
  const first = await s.post('map', 'risk', 'one');
  assert.match(first.delivered.find((d) => d.target === 'risk').waits, /@risk/);
  assert.deepEqual(s.got('risk'), []);
  s.status('done', 'risk');
  const second = await s.post('ux', 'map', 'two');
  assert.deepEqual(seqsIn(s.got('risk').join('\n')), [first.seq, second.seq]);
  assert.equal(s.got('risk').length, 1);
});

test('waiting: a dialog open keeps it until the watchdog looks', async () => {
  const s = await table();
  s.status('blocked', 'risk');
  await s.post('map', 'risk', 'one');
  await s.srv.runWatchdogTick();
  assert.deepEqual(s.got('risk'), []);
  s.status('done', 'risk');
  await s.srv.runWatchdogTick();
  assert.equal(s.got('risk').length, 1);
});

test('waiting: the coordinator is a receiver like the others; on the command line it is sent to at once', async () => {
  const s = await table();
  s.status('working', 'coordinator');
  await s.post('map', 'coordinator', 'no tool process there');
  assert.equal(s.got('coordinator').length, 1);
  await s.busy('coordinator');
  await s.post('map', 'coordinator', 'now one');
  assert.equal(s.got('coordinator').length, 1);
  await s.rests('coordinator');
  assert.equal(s.got('coordinator').length, 2);
});

test('waiting: when hc gives no answer, a tool process keeps it waiting and none sends it', async () => {
  const s = await table();
  await s.busy('risk');
  s.hc.answers = false;
  await s.post('map', 'risk', 'one');
  assert.equal(s.got('risk').length, 0);
  assert.equal(s.got('ux').length, 1);
});

test('nothing lost: when its tool process is gone, another member\'s hands it over', async () => {
  const s = await table();
  await s.busy('risk');
  await s.post('map', 'risk', 'one');
  await s.of('ux').tick();
  assert.deepEqual(s.got('risk'), [], 'its own process is there');
  s.wait(16_000);
  await s.of('ux').tick();
  assert.equal(s.got('risk').length, 1);
});

test('nothing lost: a send that fails puts it back, and it goes later', async () => {
  const s = await table();
  s.hc.exit[s.terminal('risk')] = 9;
  const r = await s.post('map', 'risk', 'one');
  assert.match(r.delivered.find((d) => d.target === 'risk').waits, /@risk/);
  assert.deepEqual(waiting(s), [`${r.seq}>risk`]);
  assert.equal(s.run().waiting[0].claim, undefined);
  delete s.hc.exit[s.terminal('risk')];
  await s.of('ux').tick();
  assert.equal(s.got('risk').length, 1);
  assert.deepEqual(waiting(s), []);
});

test('nothing lost: a tool process that dies between claim and send loses nothing; its claim is taken over later', async () => {
  const s = await table();
  await s.busy('risk');
  const { seq } = await s.post('map', 'risk', 'one');
  s.status('done', 'risk');
  s.hc.hang = true;
  s.of('risk').tick(); // claims, and never comes back
  await new Promise((resolve) => setImmediate(resolve));
  s.hc.hang = false;
  assert.ok(s.run().waiting[0]?.claim, 'claimed');
  await s.of('ux').tick();
  assert.deepEqual(s.got('risk'), [], 'the claim is fresh');
  s.wait(100_000);
  await s.of('ux').tick();
  assert.deepEqual(seqsIn(s.got('risk').join('\n')), [seq]);
});

test('nothing lost: after a restart a new process on the same home hands over what waits, once', async () => {
  const s = await table();
  await s.busy('risk');
  await s.post('map', 'risk', 'one');
  s.status('done', 'risk');
  const again = s.make(s.terminal('risk'));
  await again.tick();
  await again.tick();
  await s.make(s.terminal('risk')).tick();
  assert.equal(s.got('risk').length, 1);
});

test('a chat that only got the terminal number of a seat takes no seat there', async () => {
  const s = await table();
  await s.busy('ux');
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const risk = s.terminal('risk');
  fs.writeFileSync(path.join(chats, 'c-other.json'), JSON.stringify({ chat: 'c-other', terminal: risk, pid: process.pid, startedAt: 1 }));
  const members = path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'members.json');
  const data = JSON.parse(fs.readFileSync(members, 'utf8'));
  data.members.risk.chatId = 'c-risk';
  fs.writeFileSync(members, JSON.stringify(data));
  await s.make(risk, { hostCommandRe: /./ }).tick(); // the chat's host is this process
  assert.equal(fs.existsSync(path.join(path.dirname(members), 'alive-risk.json')), false);
});

/** Says that `terminal` hosts the chat `chat`, whose host is this process. */
const hosts = (s, terminal, chat, sessionFile) => {
  const dir = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${chat}.json`), JSON.stringify({ chat, terminal, sessionFile, pid: process.pid, startedAt: 1 }));
};
const knownAs = (s, name, chatId, sessionFile) => {
  const members = path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'members.json');
  const data = JSON.parse(fs.readFileSync(members, 'utf8'));
  Object.assign(data.members[name], { chatId }, sessionFile && { sessionFile });
  fs.writeFileSync(members, JSON.stringify(data));
};

test('a caller that cannot be identified takes no seat that names a chat', async () => {
  const s = await table();
  knownAs(s, 'risk', 'c-risk');
  await s.make(s.terminal('risk')).tick();
  assert.equal(fs.existsSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'alive-risk.json')), false);
});

test('what waits is never typed into a terminal that another chat has by now', async () => {
  const s = await table();
  s.status('blocked', 'risk');
  const { seq } = await s.post('map', 'risk', 'one');
  knownAs(s, 'risk', 'c-risk');
  hosts(s, s.terminal('risk'), 'c-other');
  s.status('done', 'risk');
  await s.make(s.terminal('ux'), { hostCommandRe: /./ }).tick();
  assert.deepEqual(s.got('risk'), []);
  assert.deepEqual(waiting(s), [`${seq}>risk`, `${seq + 1}>map`], 'and whoever wrote it is told that it was not delivered');
  fs.rmSync(path.join(s.appHome, 'data', 'herdr-chat', 'chats', 'c-other.json'));
  await s.make(s.terminal('ux'), { hostCommandRe: /./ }).tick();
  assert.deepEqual(s.got('risk'), [], 'and not into one that nothing says is that chat');
  s.live.get(s.terminal('risk')).labels['herdr-chat.chat'] = 'c-risk'; // the chat labels its terminal
  await s.make(s.terminal('ux'), { hostCommandRe: /./ }).tick();
  assert.equal(s.got('risk').length, 1);
});

for (const [what, now, want] of [
  ['the same session under a new chat id, as after a Herdr restart, still gets what waits', '/s/risk.jsonl', 1],
  ['another session in its old terminal gets nothing that waits', '/s/other.jsonl', 0],
]) {
  test(`waiting: ${what}`, async () => {
    const s = await table();
    s.status('blocked', 'risk');
    await s.post('map', 'risk', 'for this chat');
    knownAs(s, 'risk', 'c-risk', '/s/risk.jsonl');
    hosts(s, s.terminal('risk'), 'c-new', now);
    s.status('done', 'risk');
    await s.make(s.terminal('ux'), { hostCommandRe: /./ }).tick(); // the chat's host is this process
    assert.equal(times(s, 'risk', 'for this chat'), want);
  });
}

test('dropped: a killed member and what is older than a newcomer\'s brief; reading the board drops nothing', async () => {
  const s = await table();
  await s.busy('risk', 'ux');
  await s.post('map', 'risk', 'one');
  await s.of('risk').callTool('swarm_read', { swarm_id: s.id(), reader: 'risk', status: false });
  await s.rests('risk');
  assert.equal(s.got('risk').length, 1, 'read, and still handed over');
  await s.busy('risk');
  await s.post('map', 'risk', 'two');
  await s.call('swarm_kill', { name: 'risk' });
  s.sent.length = 0;
  await s.of('ux').tick();
  assert.deepEqual(waiting(s).filter((w) => w.endsWith('>risk')), []);
  assert.equal(s.sent.filter((x) => x.text.includes('two')).length, 0);
});

test('one that joins in the middle gets what is posted from then on; one that stopped keeps its queue for when it is back', async () => {
  const s = await table();
  const before = await s.post('map', [], 'before late');
  await s.add('late');
  s.sent.length = 0;
  await s.busy('late');
  const after = await s.post('map', [], 'after late');
  await s.rests('late');
  assert.deepEqual(seqsIn(s.got('late').join('\n')), [after.seq]);
  assert.notEqual(before.seq, after.seq);
  s.live.get(s.terminal('ux')).state = 'exited';
  const r = await s.post('map', 'ux', 'are you there?');
  assert.match(r.delivered.find((d) => d.target === 'ux').waits, /gone/);
  await s.of('map').tick();
  assert.ok(waiting(s).includes(`${r.seq}>ux`));
  s.live.get(s.terminal('ux')).state = 'live';
  await s.of('map').tick();
  assert.ok(!waiting(s).includes(`${r.seq}>ux`));
});

test('pause comes first, then the queue', async () => {
  const s = await table();
  await s.busy('risk');
  await s.srv.pause(s.id(), {});
  s.status('done', 'risk');
  s.sent.length = 0;
  await s.post('map', 'risk', 'one');
  assert.deepEqual(s.got('risk'), []);
  assert.deepEqual(waiting(s).filter((w) => w.endsWith('>risk')), [], 'held by the pause');
  s.status('working', 'risk');
  await s.of('risk').tick();
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual(s.got('risk').filter((t) => t.includes('one')), [], 'it works: the queue has it');
  await s.rests('risk');
  assert.equal(s.got('risk').filter((t) => t.includes('one')).length, 1);
});

test('pause: a post that it holds for one agent takes nothing that waits for another out of the queue', async () => {
  const s = await table();
  await s.busy('risk');
  await s.post('map', 'risk', 'written before the pause');
  await s.srv.pause(s.id(), {});
  await s.post('map', 'ux', 'written as the turn ends');
  await s.srv.pause(s.id(), { resume: true });
  await s.rests('risk');
  assert.equal(times(s, 'risk', 'written before the pause'), 1);
});

test('pause: a second post to the same agent, held by it, does not take the first out of the queue', async () => {
  const s = await table();
  await s.busy('risk');
  await s.post('map', 'risk', 'written before the pause');
  await s.srv.pause(s.id(), {});
  s.status('done', 'risk');
  await s.post('map', 'risk', 'written after it');
  await s.srv.pause(s.id(), { resume: true });
  await s.rests('risk');
  assert.deepEqual([times(s, 'risk', 'written before the pause'), times(s, 'risk', 'written after it')], [1, 1]);
});

test('pause: one post for an agent that works and one that rests reaches each of them once', async () => {
  const s = await table();
  await discuss(s);
  await agree(s, 'ux');
  await s.busy('risk');
  s.status('done', 'ux');
  await s.srv.pause(s.id(), {});
  s.sent.length = 0;
  await s.post('map', ['risk', 'ux'], 'for both');
  const before = [times(s, 'risk', 'for both'), times(s, 'ux', 'for both')];
  await s.srv.pause(s.id(), { resume: true });
  await s.rests('risk');
  assert.deepEqual([before, times(s, 'risk', 'for both'), times(s, 'ux', 'for both')], [[0, 0], 1, 1]);
});

test('after the approval a post goes at once into a working chat, and what still waits is handed over', async () => {
  const s = await table();
  await s.busy('risk');
  await s.post('map', 'risk', 'from the Council');
  s.edit((p) => { p.stage = 'forge'; });
  await s.post('coordinator', 'risk', 'stop, do not merge');
  assert.deepEqual(s.got('risk').map((t) => /stop, do not merge/.test(t)), [true]);
  await s.rests('risk');
  assert.equal(s.got('risk').length, 2);
  assert.match(s.got('risk')[1], /from the Council/);
});

test('a post that still waits when the person approves is handed over when the turn ends', async () => {
  const s = await table();
  await discuss(s);
  await agree(s, 'map', 'risk', 'ux');
  fs.writeFileSync(s.planFile, PLAN_WITH_RECIPE);
  const proposed = await s.call('swarm_propose');
  assert.equal(proposed.ok, true, JSON.stringify(proposed.failures));
  await s.busy('risk');
  await s.post('map', 'risk', 'still waiting');
  assert.equal(times(s, 'risk', 'still waiting'), 0);
  await s.srv.approve(s.id());
  await s.rests('risk');
  assert.equal(times(s, 'risk', 'still waiting'), 1);
});

test('a small job and older rules keep nothing waiting', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.busy('risk');
  s.sent.length = 0;
  await s.post('map', 'risk', 'before any Council');
  assert.equal(s.got('risk').length, 1);
  assert.deepEqual(s.run().waiting, []);
});

test('measured: five researchers discuss and sign off while the others work: nine turns for them and one for the coordinator', async () => {
  const s = setup();
  const five = ['map', 'risk', 'ux', 'data', 'api'];
  await s.council(five);
  s.hc.turns = true;
  await s.busy(...five, 'coordinator');
  for (const [i, name] of five.entries()) {
    const other = five[(i + 1) % five.length];
    const found = s.posts().find((p) => p.from === other && p.text.includes('finding holds'));
    await s.of(name).callTool('swarm_post', { swarm_id: s.id(), from: name, to: [other], text: `#${found.seq} "the ${other} finding holds" only for new quests, because old ones have no stage field at all.` });
    await s.of(name).callTool('swarm_post', { swarm_id: s.id(), from: name, to: ['coordinator'], kind: 'done', text: `${name} agrees\nDisputed: none` });
    await s.rests(name);
  }
  for (let again = 0; again < 3; again++) await s.rests(...five.filter((n) => s.live.get(s.terminal(n)).status === 'working'));
  await s.rests('coordinator');
  assert.deepEqual(waiting(s), []);
  // Besides the opening, which is one turn each. Sent one by one it would be 8 turns each, and 5 for the coordinator.
  assert.deepEqual(five.map((n) => s.got(n).length), [2, 2, 2, 2, 1]);
  assert.equal(s.got('coordinator').length, 1);
  for (const name of five) assert.equal(seqsIn(s.got(name).join('\n')).length, 8, `${name} hears the 8 posts of the four others once`);
});

/** The quest of `s` for real processes: the made-up hc of test/fake, which keeps every terminal in a file. */
function processes(s) {
  const HC_DIR = path.join(s.tmp, 'hc');
  fs.mkdirSync(HC_DIR);
  const write = (name, status) => fs.writeFileSync(path.join(HC_DIR, `${s.terminal(name)}.json`), JSON.stringify({ address: s.terminal(name), state: 'live', status, labels: {} }));
  const env = { ...process.env, HC_DIR, HERDR_APP_HOME: s.appHome, PATH: `${FAKE}${path.delimiter}${process.env.PATH}` };
  const sentTo = (name) => { try { return fs.readFileSync(path.join(HC_DIR, `sent-${s.terminal(name)}`), 'utf8'); } catch { return ''; } };
  /** One `herdr-swarm call swarm_post` in `from`'s terminal. */
  const post = (from, to, text) => new Promise((resolve) => {
    const kid = spawn(process.execPath, [BIN, 'call', 'swarm_post', JSON.stringify({ swarm_id: s.id(), from, to: [to], text })], { env: { ...env, HC_TERMINAL_ID: s.terminal(from) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const stream of [kid.stdout, kid.stderr]) stream.on('data', (d) => { out += d; });
    kid.on('exit', (code) => resolve({ code, out }));
  });
  return { env, write, post, sentTo };
}

test('two posts at the same moment, from two processes, both wait and arrive together', async () => {
  const s = await table();
  const p = processes(s);
  for (const name of ['map', 'risk', 'ux', 'coordinator']) p.write(name, name === 'risk' ? 'blocked' : 'idle');
  const both = await Promise.all([p.post('map', 'risk', 'from map'), p.post('ux', 'risk', 'from ux')]);
  assert.deepEqual(both.map((r) => r.code), [0, 0], both.map((r) => r.out).join('\n'));
  assert.equal(s.run().waiting.filter((w) => w.to === 'risk').length, 2);
  assert.equal(p.sentTo('risk'), '');
  p.write('risk', 'done');
  const third = await p.post('map', 'risk', 'third');
  assert.equal(third.code, 0, third.out);
  const heard = p.sentTo('risk');
  assert.equal(seqsIn(heard).length, 3);
  assert.deepEqual(seqsIn(heard), [...seqsIn(heard)].sort((a, b) => a - b));
  assert.deepEqual(waiting(s).filter((w) => w.endsWith('>risk')), []);
});

test('a tool process without HC_TERMINAL_ID, as under Codex, finds its seat by the chat above it', async (t) => {
  const s = await table();
  const p = processes(s);
  p.write('risk', 'working');
  const go = path.join(s.tmp, 'go');
  const env = { ...p.env };
  delete env.HC_TERMINAL_ID;
  const chat = spawn(process.execPath, [path.join(FAKE, 'herdr-chat-parent.mjs'), '/bin/sh', '-c', `until [ -f "${go}" ]; do sleep 0.05; done; exec "${process.execPath}" "${BIN}" mcp`], { env, stdio: ['pipe', 'ignore', 'ignore'] });
  t.after(() => chat.stdin.end()); // the server ends with its input, and the two above it with the server
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, 'c-risk.json'), JSON.stringify({ chat: 'c-risk', terminal: s.terminal('risk'), pid: chat.pid, startedAt: 1 }));
  fs.writeFileSync(go, '');
  const beat = path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'alive-risk.json');
  for (let i = 0; i < 200 && !fs.existsSync(beat); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(beat), 'its first look says that it is there');
});

/** A Council of two researchers, with challengers beside them. */
const challenged = async (...challengers) => {
  const s = setup();
  await s.council(['map', 'risk'], { recipe: 'bug' });
  for (const name of challengers) await s.add(name, { role: 'challenger' });
  s.sent.length = 0;
  return s;
};
/** `from` hands in findings, from its own terminal. */
const finds = (s, from, to = 'coordinator', found = [], text = `${from} looked`) => s.of(from).callTool('swarm_post', { swarm_id: s.id(), from, to: [to], text, findings: found });
const heard = (s, name) => seqsIn(s.got(name).join('\n'));
const reads = async (s, name, reader = name) => s.of(name).callTool('swarm_read', { swarm_id: s.id(), reader, status: false });

test('challengers: what one finds goes to the coordinator alone while another still looks, and the author is told', async () => {
  const s = await challenged('doubt', 'poke');
  const first = await finds(s, 'doubt', 'map', [{ what: 'the lock is missing' }]);
  assert.match(first.note, /Held/);
  assert.match(first.note, /@poke/);
  const entry = s.last();
  assert.deepEqual([entry.held, entry.to, entry.also], [true, ['map'], undefined]);
  const plain = await s.post('doubt', 'map', 'in plain words: no lock');
  assert.equal(s.last().held, true, 'a finding in plain text would leak too');
  assert.deepEqual(heard(s, 'coordinator'), [first.seq, plain.seq]);
  assert.deepEqual(['map', 'risk', 'poke'].flatMap((n) => heard(s, n)), []);
});

test('challengers: once every one has answered, what was held goes to the others together, the named one asked', async () => {
  const s = await challenged('doubt', 'poke');
  const held = [(await finds(s, 'doubt', 'map', [{ what: 'the lock is missing' }])).seq, (await s.post('doubt', 'coordinator', 'also the queue')).seq];
  s.status('blocked', 'map', 'risk', 'poke');
  const answer = await finds(s, 'poke');
  assert.equal(answer.note ?? '', '');
  assert.equal(s.last().held, undefined, 'the last answer itself is not held');
  s.status('done', 'map', 'risk', 'poke');
  await s.of('map').tick();
  assert.equal(s.got('map').length, 1, 'together');
  assert.deepEqual(heard(s, 'map'), [...held, answer.seq]);
  assert.match(s.got('map')[0].split('<swarm ')[1], /asked to answer/);
  assert.deepEqual(heard(s, 'risk'), [...held, answer.seq]);
  assert.match(s.got('risk')[0].split('<swarm ')[1], /For your information/);
  assert.deepEqual(heard(s, 'poke'), held);
  assert.deepEqual(heard(s, 'doubt'), [answer.seq]);
  await s.of('map').tick();
  assert.equal(s.got('map').length, 1, 'once');
});

test('challengers: an empty list and a sign-off are answers; one challenger alone is held for nobody', async () => {
  const one = await challenged('doubt');
  await finds(one, 'doubt', 'map', [{ what: 'a hole' }]);
  assert.equal(one.last().held, undefined);
  assert.equal(heard(one, 'map').length, 1);
  const two = await challenged('doubt', 'poke');
  await finds(two, 'doubt');
  await two.post('poke', 'coordinator', 'nothing to add', 'done');
  assert.equal(two.last().held, undefined);
  assert.equal(heard(two, 'map').length, 2);
});

test('challengers: one that joins in the middle neither gets nor reads the others\' until it has answered', async () => {
  const s = await challenged('doubt');
  await s.add('late', { role: 'challenger' });
  s.sent.length = 0;
  const found = await finds(s, 'doubt', 'late', [{ what: 'a hole' }]);
  assert.equal(s.last().held, true);
  const seen = await reads(s, 'late');
  assert.equal(seen.posts.filter((p) => p.from === 'doubt').length, 0);
  assert.equal(seen.withheld, 1);
  await finds(s, 'late');
  assert.deepEqual(heard(s, 'late'), [found.seq]);
  assert.equal((await reads(s, 'late')).posts.filter((p) => p.seq === found.seq).length, 1);
});

test('challengers: swarm_read leaves held posts out for members, not for their author or the coordinator', async () => {
  const s = await challenged('doubt', 'poke');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  const has = async (name, reader) => (await reads(s, name, reader)).posts.some((p) => p.seq === seq);
  assert.equal(await has('map'), false);
  assert.equal(await has('map', 'coordinator'), false, 'the terminal says who reads, not the name it gives');
  assert.equal(await has('poke'), false);
  assert.equal(await has('doubt'), true);
  assert.equal(await has('coordinator'), true);
  assert.equal((await reads(s, 'map')).withheld, 1);
  assert.equal((await reads(s, 'coordinator')).withheld, undefined);
});

test('challengers: swarm_read without a reader shows one that still looks no held finding', async () => {
  const s = await challenged('doubt', 'poke');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  const read = await s.of('poke').callTool('swarm_read', { swarm_id: s.id(), status: false });
  assert.ok(!read.posts.some((p) => p.seq === seq));
});

test('challengers: one that joins after the release does not read the others\' findings before it has answered', async () => {
  const s = await challenged('doubt');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  await s.add('late', { role: 'challenger' });
  assert.ok(!(await reads(s, 'late')).posts.some((p) => p.seq === seq));
});

for (const [how, lose] of [
  ['killed', (s) => s.call('swarm_kill', { name: 'poke' })],
  ['gone', (s) => { s.live.get(s.terminal('poke')).state = 'exited'; }],
]) {
  test(`challengers: one that is ${how} is not waited for, and a tool process notices`, async () => {
    const s = await challenged('doubt', 'poke');
    const { seq } = await finds(s, 'doubt');
    await lose(s);
    s.sent.length = 0;
    await s.of('map').tick();
    assert.deepEqual(heard(s, 'map'), [seq]);
  });
}

test('challengers: nobody is gone when hc gives no answer, and time releases nothing', async () => {
  const s = await challenged('doubt', 'poke');
  await finds(s, 'doubt');
  s.live.get(s.terminal('poke')).state = 'exited';
  s.hc.answers = false;
  await s.of('map').tick();
  assert.deepEqual(s.run().released, []);
  s.hc.answers = true;
  s.live.get(s.terminal('poke')).state = 'live';
  s.wait(24 * 3_600_000);
  await s.of('map').tick();
  assert.deepEqual(s.run().released, []);
});

test('challengers: a caller nobody can place, who gives a reader\'s name, reads what that reader may read', async () => {
  const s = await challenged('doubt', 'poke');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  const nobody = s.make(undefined, { hostCommandRe: /node/, parentPids: () => [] });
  const has = async (reader) => (await nobody.callTool('swarm_read', { swarm_id: s.id(), reader, status: false })).posts.some((p) => p.seq === seq);
  assert.deepEqual([await has('map'), await has('poke'), await has('doubt')], [false, false, true]);
});

test('challengers: when the last one answers while hc is silent, what was held is let go all the same', async () => {
  const s = await challenged('doubt', 'poke');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  s.hc.answers = false;
  await finds(s, 'poke');
  assert.deepEqual(s.run().released, [seq]);
  s.hc.answers = true;
  await s.of('map').tick();
  assert.ok(heard(s, 'map').includes(seq));
});

test('challengers: swarm_council excuses a silent one with a reason, and says until then what is held', async () => {
  const s = await challenged('doubt', 'poke');
  const { seq } = await finds(s, 'doubt');
  const before = await s.call('swarm_council');
  assert.match(before.held, /held/);
  assert.match(before.held, /@poke/);
  await assert.rejects(s.call('swarm_council', { without: ['poke'] }), /reason/);
  const round = s.plan().council.round;
  s.sent.length = 0;
  const r = await s.call('swarm_council', { without: ['poke'], reason: 'it hangs' });
  assert.equal(r.held, undefined);
  assert.deepEqual(s.plan().council.round.without, round.without, 'it opens no round and leaves nobody out');
  assert.equal(s.plan().council.round.seq, round.seq);
  assert.deepEqual(heard(s, 'map'), [seq]);
  assert.deepEqual(heard(s, 'poke'), [], 'it still looks');
  await s.call('swarm_switch', { name: 'poke', provider: 'agy' });
  assert.equal(s.run().excusedChallengers.length, 1);
  s.sent.length = 0;
  await finds(s, 'poke');
  assert.deepEqual(heard(s, 'poke'), [seq]);
});

test('challengers: the excuse is only for one that still looks, in an open chat', async () => {
  const s = await challenged('doubt', 'poke');
  await finds(s, 'doubt');
  await assert.rejects(s.call('swarm_council', { without: ['doubt'], reason: 'x' }), /not an active member/);
  const small = setup();
  await small.start(['map'], { recipe: 'bug' });
  await small.add('doubt', { role: 'challenger' });
  await assert.rejects(small.call('swarm_council', { without: ['doubt'], reason: 'x' }), /not an active member/);
});

test('challengers: a silent one can still be excused once the plan has a version', async () => {
  const s = await challenged('doubt', 'poke');
  const found = s.posts().find((p) => p.from === 'risk').seq;
  const mine = s.posts().find((p) => p.from === 'map').seq;
  await s.post('map', 'risk', `#${found} "the risk finding holds" only for new quests, because old ones have no stage field at all.`);
  await s.post('risk', 'map', `#${mine} "the map finding holds" only for new quests, because old ones have no stage field at all.`);
  await agree(s, 'map', 'risk');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  fs.writeFileSync(s.planFile, PLAN_WITH_RECIPE);
  const proposed = await s.call('swarm_propose');
  assert.equal(proposed.ok, true, JSON.stringify(proposed.failures));
  const r = await s.call('swarm_council', { without: ['poke'], reason: 'silent' });
  assert.equal(r.held, undefined, JSON.stringify(r));
  assert.ok(s.run().released.includes(seq));
});

test('challengers: the approval releases what is left, saved for all to read, and wakes nobody', async () => {
  const s = await challenged('doubt', 'poke');
  const found = s.posts().find((p) => p.from === 'risk').seq;
  const mine = s.posts().find((p) => p.from === 'map').seq;
  await s.post('map', 'risk', `#${found} "the risk finding holds" only for new quests, because old ones have no stage field at all.`);
  await s.post('risk', 'map', `#${mine} "the map finding holds" only for new quests, because old ones have no stage field at all.`);
  for (const name of ['map', 'risk']) await s.post(name, 'coordinator', `${name} agrees\nDisputed: none`, 'done');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  fs.writeFileSync(s.planFile, `${STEPS}\n## Recipe\n- kind: bug\n- others depend on: none\n- fails: npm test ends with 1 failure\n`);
  const proposed = await s.call('swarm_propose');
  assert.equal(proposed.ok, true, JSON.stringify(proposed.failures));
  s.sent.length = 0;
  await s.srv.approve(s.id());
  assert.ok(s.run().released.includes(seq));
  await s.of('map').tick();
  assert.ok(![...heard(s, 'map'), ...heard(s, 'risk'), ...heard(s, 'poke')].includes(seq));
  assert.ok((await reads(s, 'map')).posts.some((p) => p.seq === seq));
  await finds(s, 'poke', 'map', [{ what: 'in the code' }]);
  assert.equal(s.last().held, undefined, 'after the approval as today');
});

/** A Council of three that has nothing open, and what the stall alarm says of what is unread. */
const quiet = async (names = ['map', 'risk', 'ux'], plan = {}) => {
  const s = setup();
  await s.council(names, plan);
  for (const name of names) await s.post(name, 'coordinator', 'seen');
  const stall = async () => (await s.call('swarm_read', { reader: 'nobody', limit: 1 })).stall;
  await s.call('swarm_read'); // the coordinator is up to date
  return { s, stall, unread: async () => (await stall())?.unreadMentions ?? {}, open: async () => (await stall())?.unaddressedSeqs ?? [] };
};

test('alarm: thanks need no answer, a request and a question do, and only from whom they name', async () => {
  const { s, unread, open } = await quiet();
  await s.post('map', 'risk', 'I agree. Thanks for the review.');
  await s.post('map', 'risk', 'see https://example.com/a?b=1 for the run');
  assert.deepEqual(await unread(), {});
  const asks = [];
  for (const text of ['Please fix line 4', 'is that right?', 'can you look', 'could you run it', 'this needs you', 'I need you here']) asks.push((await s.post('map', 'risk', text)).seq);
  const blocked = await s.post('map', 'risk', 'stuck here', 'blocked');
  assert.deepEqual(await unread(), { risk: [...asks, blocked.seq] }, 'not ux, who only gets them for information');
  assert.deepEqual(await open(), [], 'the coordinator only when it is named');
  const boss = await s.post('map', 'coordinator', 'which one?');
  assert.deepEqual(await open(), [boss.seq]);
});

test('alarm: not after it was read, nor after a post made since it was handed over', async () => {
  const { s, unread } = await quiet();
  await s.busy('risk');
  await s.post('map', 'risk', 'one?');
  assert.deepEqual(await unread(), {}, 'it waits');
  await s.rests('risk');
  s.status('idle', 'risk');
  assert.equal((await unread()).risk?.length, 1);
  await s.post('risk', 'map', 'yes');
  assert.deepEqual(await unread(), {});
  await s.post('map', 'risk', 'two?');
  await s.of('risk').callTool('swarm_read', { swarm_id: s.id(), reader: 'risk', status: false });
  assert.deepEqual(await unread(), {});
});

test('alarm: a held post counts for the coordinator alone, and after its release for whom it named', async () => {
  const s = await challenged('doubt', 'poke');
  for (const name of ['map', 'risk']) await s.post(name, 'coordinator', 'seen');
  await s.call('swarm_read');
  const stall = async () => (await s.call('swarm_read', { reader: 'nobody', limit: 1 })).stall;
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }], 'is the lock there?');
  assert.deepEqual((await stall()).unaddressedSeqs, [seq]);
  assert.deepEqual((await stall()).unreadMentions, {});
  await finds(s, 'poke');
  assert.deepEqual((await stall()).unreadMentions, { map: [seq] });
});

test('alarm: a fine answer about a version never counts, and older rules count as before', async () => {
  const answer = { from: 'map', seq: 3, to: ['coordinator'], kind: 'message', text: 'v2 fine, can you see that I ran it?', version: { n: 2, verdict: 'fine' } };
  const members = { map: { status: 'working', terminal: 't11' }, risk: { status: 'working', terminal: 't12' } };
  const chat = { waiting: [], held: [], handed: [], released: [] };
  assert.equal(diagnoseStall({ members, posts: [answer], chat }), null);
  const thanks = { from: 'map', seq: 4, to: ['risk'], kind: 'message', text: 'Thanks for the review.' };
  assert.equal(diagnoseStall({ members, posts: [thanks], coordinatorLastReadSeq: 4, chat }), null);
  assert.deepEqual(diagnoseStall({ members, posts: [thanks], coordinatorLastReadSeq: 4 })?.unreadMentions, { risk: [4] });
});

test('alarm: the watchdog of a rules 2 quest says nothing about thanks', async () => {
  const { s } = await quiet();
  await s.post('map', 'risk', 'I agree. Thanks for the review.');
  const before = s.posts().length;
  await s.srv.runWatchdogTick();
  assert.deepEqual(s.posts().slice(before).filter((p) => p.kind === 'stall'), []);
});

const QUOTED = 'Step 2 says "@risk checks the lock". Is @ux sure?';

test("the person's receiver: given beside the text it replaces the names in it, and the coordinator always hears", async () => {
  for (const rules of [2, undefined]) {
    const s = await table();
    s.edit((p) => { p.rules = rules; });
    s.status('working', 'map', 'coordinator');
    const to = async (receivers) => {
      s.sent.length = 0;
      await s.srv.personPost(s.id(), QUOTED, receivers ? { to: receivers } : {});
      return [s.last().to, s.sent.map((x) => x.to), s.last().also];
    };
    const t = (...names) => names.map(s.terminal);
    assert.deepEqual(await to(['coordinator']), [['coordinator'], t('coordinator'), undefined]);
    assert.deepEqual(await to(['@Map']), [['coordinator', 'map'], t('coordinator', 'map'), undefined]);
    assert.deepEqual((await to(['all']))[0], ['coordinator', 'map', 'risk', 'ux', 'doubter']);
    assert.deepEqual((await to(null))[0], ['coordinator', 'ux'], 'not given: the names in the text, as before');
  }
});

test("the person's receiver: one that nobody has, or none, is refused with the names there are and the text, and nothing is saved", async () => {
  const s = await table();
  await s.call('swarm_kill', { name: 'ux' });
  const before = s.posts().length;
  s.sent.length = 0;
  for (const to of [['nobody'], ['map', 'nobody'], ['ux'], [], 'map']) {
    await assert.rejects(s.srv.personPost(s.id(), QUOTED, { to }), (e) => /coordinator, map, risk, doubter, or all/.test(e.message) && e.message.endsWith(QUOTED), JSON.stringify(to));
  }
  assert.deepEqual([s.posts().length, s.sent.length], [before, 0]);
});

test('post-person --to on the command line: the receivers beside the text', async () => {
  const s = await table();
  const p = processes(s);
  for (const name of ['map', 'risk', 'ux', 'coordinator']) p.write(name, 'idle');
  const cli = (...args) => JSON.parse(spawnSync(process.execPath, [BIN, 'post-person', s.id(), ...args], { env: { ...p.env, HC_TERMINAL_ID: 't77' }, encoding: 'utf8' }).stdout);
  assert.deepEqual(cli('--to', 'map, @risk', QUOTED).data.mentions, ['coordinator', 'map', 'risk']);
  assert.equal(s.last().text, QUOTED);
  const no = cli('--to', '', 'keep this');
  assert.equal(no.ok, false);
  assert.match(no.error, /coordinator, map, risk, ux, doubter[\s\S]*keep this/);
});

test('the brief tells a researcher of a rules 2 quest that they are the expert on what they read', async () => {
  for (const [rules, role, told] of [[2, 'researcher', true], [2, 'reviewer', false], [1, 'researcher', false]]) {
    const s = setup();
    await s.start([]);
    s.edit((p) => { p.rules = rules; });
    await s.add('map', { role });
    assert.equal(/you are the expert on what you read[^\n]*correct/i.test(s.got('map')[0]), told, `rules ${rules}, ${role}`);
    assert.match(s.got('map')[0], /never use Atelier in the person's window: look at a board headless/);
  }
});

test('the Council opening of a rules 2 quest says how the open chat works; an older quest reads as before', async () => {
  for (const rules of [2, 1]) {
    const s = setup();
    await s.start(['map', 'risk']);
    s.edit((p) => { p.rules = rules; });
    for (const name of ['map', 'risk']) await s.post(name, 'coordinator', `${name} found it`, 'done');
    s.sent.length = 0;
    await s.call('swarm_council');
    const [opening] = s.got('map');
    if (rules === 1) assert.match(opening, /At most 4 posts to teammates each\./);
    else {
      assert.match(opening, /At most 10 posts to the others each, of at most 80 words/);
      assert.match(opening, /Everyone gets every post/);
    }
    assert.equal(/Everyone gets every post/.test(opening), rules === 2);
  }
});

test('a quest that was running before the open chat has a run.json without its fields: posts still wait and arrive', async () => {
  const s = await table();
  const file = path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'run.json');
  fs.writeFileSync(file, JSON.stringify({ pause: null, limit: null, runs: 0, starting: {}, held: [], told: {} }));
  await s.busy('risk');
  await s.post('map', 'risk', 'one?');
  assert.deepEqual(s.got('risk'), []);
  await s.srv.runWatchdogTick();
  await s.call('swarm_read', { reader: 'nobody', limit: 1 });
  await s.rests('risk');
  assert.equal(s.got('risk').length, 1);
});

test("alarm: what an agent asks of nobody by name is the coordinator's: a question, a please, a blocked post", async () => {
  const { s, unread, open } = await quiet();
  await s.post('map', [], 'Thanks, all done.');
  assert.deepEqual(await open(), []);
  const asks = [];
  for (const [text, kind] of [['which one?'], ['please look at it'], ['I cannot go on without a key', 'blocked']]) asks.push((await s.post('map', [], text, kind)).seq);
  assert.deepEqual(await open(), asks);
  assert.deepEqual(await unread(), {}, 'nobody else is asked');
  s.edit((p) => { p.stage = 'forge'; });
  assert.deepEqual(await open(), asks, 'after the approval too');
  const members = { map: { status: 'working', terminal: 't11' } };
  const chat = { waiting: [], held: [], handed: [], released: [] };
  assert.equal(diagnoseStall({ members, posts: [{ from: 'council', seq: 4, to: [], kind: 'message', text: 'Please wait.' }], chat }), null, 'only an agent');
});

test('alarm: what the person writes needs an answer by the words that counted before, so thanks need none', async () => {
  const { s, unread, open } = await quiet();
  await s.srv.personPost(s.id(), 'Thank you all, good work.');
  assert.deepEqual([await unread(), await open()], [{}, []]);
  const { seq } = await s.srv.personPost(s.id(), 'Fix step 3', { to: ['map'] });
  assert.deepEqual(await unread(), { map: [seq] });
  assert.deepEqual(await open(), [seq]);
});

test("alarm: a change to a version needs the coordinator's answer, whatever words it uses; a fine one needs none", () => {
  const members = { map: { status: 'working', terminal: 't11' } };
  const chat = { waiting: [], held: [], handed: [], released: [] };
  const answer = (verdict) => ({ from: 'map', seq: 3, to: ['coordinator'], kind: 'message', text: `v2 ${verdict}, step 2 is wrong`, version: { n: 2, verdict } });
  assert.deepEqual(diagnoseStall({ members, posts: [answer('change')], chat })?.unaddressedSeqs, [3]);
  assert.equal(diagnoseStall({ members, posts: [answer('fine')], chat }), null);
});

test('nothing lost: a process killed between saving a post and sending it loses nothing', async (t) => {
  const s = await table();
  const p = processes(s);
  for (const name of ['map', 'risk', 'ux', 'coordinator']) p.write(name, 'idle');
  // An hc that never comes back from `ls`: the first thing asked once the post is saved.
  const bin = path.join(s.tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'hc'), `#!/bin/sh\nif [ "$1" = ls ]; then echo $$ > "$HC_DIR/hung"; exec sleep 30; fi\nexec "${path.join(FAKE, 'hc')}" "$@"\n`, { mode: 0o755 });
  const before = s.posts().length;
  const kid = spawn(process.execPath, [BIN, 'call', 'swarm_post', JSON.stringify({ swarm_id: s.id(), from: 'map', to: ['risk'], text: 'one?' })], { env: { ...p.env, PATH: `${bin}${path.delimiter}${p.env.PATH}`, HC_TERMINAL_ID: s.terminal('map') }, stdio: 'ignore' });
  const gone = new Promise((resolve) => kid.on('exit', resolve));
  const hung = path.join(p.env.HC_DIR, 'hung');
  const hc = () => { try { return Number(fs.readFileSync(hung, 'utf8')); } catch { return 0; } };
  t.after(() => { kid.kill('SIGKILL'); try { if (hc()) process.kill(hc()); } catch {} }); // also the hc it leaves behind
  for (let i = 0; i < 1200 && !hc(); i++) await new Promise((resolve) => setTimeout(resolve, 50)); // a busy machine starts it late
  assert.ok(hc(), 'it came as far as asking hc');
  kid.kill('SIGKILL');
  await gone;
  assert.equal(s.posts().length, before + 1, 'saved');
  assert.equal(p.sentTo('risk'), '', 'and not sent');
  await s.of('ux').tick();
  for (const name of ['risk', 'ux', 'doubter']) assert.deepEqual(heard(s, name), [s.last().seq], name);
});

test('nothing twice: a tool process that hands a post over while its author still sends it', async () => {
  const s = await table();
  await s.busy('ux');
  s.hc.onLs = () => s.of('ux').tick(); // between saving and sending
  await s.post('map', 'risk', 'one?');
  assert.equal(heard(s, 'risk').length, 1);
});

/** A quest of real processes with three posts to risk that the pause holds, and a wrapper round the made-up hc. */
async function heldThree(script) {
  const s = await table();
  const p = processes(s);
  for (const name of ['map', 'risk', 'ux', 'doubter', 'coordinator']) p.write(name, 'idle');
  await s.srv.pause(s.id(), {});
  const seqs = [];
  for (const n of [1, 2, 3]) seqs.push((await s.post('map', 'risk', `finding ${n}?`)).seq);
  const bin = path.join(s.tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'hc'), `#!/bin/sh\n${script}\nexec "${path.join(FAKE, 'hc')}" "$@"\n`, { mode: 0o755 });
  const resume = (env = p.env) => spawn(process.execPath, [BIN, 'resume', s.id()], { env: { ...env, HC_TERMINAL_ID: 't77' }, stdio: 'ignore' });
  const ended = (kid) => new Promise((resolve) => kid.on('exit', (code, signal) => resolve(signal ?? code)));
  const wrapped = { ...p.env, PATH: `${bin}${path.delimiter}${p.env.PATH}` };
  /** Resume is pressed again, what a dead process had claimed is old, and another tool process looks. Returns what risk was not sent. */
  const lost = async () => {
    await ended(resume());
    const file = path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'run.json');
    const run = s.run();
    for (const w of run.waiting) if (w.claim) w.claim.at = 0;
    fs.writeFileSync(file, JSON.stringify(run));
    await s.of('ux').tick();
    const got = new Set([...seqsIn(p.sentTo('risk')), ...heard(s, 'risk')]);
    return seqs.filter((seq) => !got.has(seq));
  };
  return { s, p, seqs, wrapped, resume, ended, lost };
}

test('nothing lost: Resume killed at any of its calls to hc loses no held post', async () => {
  let killed = 0;
  for (let at = 1; ; at++) {
    const q = await heldThree('n=$(($(cat "$HC_DIR/calls" 2>/dev/null || echo 0)+1)); echo $n > "$HC_DIR/calls"\n[ "$n" = "$KILL_AT" ] && { kill -9 $PPID; exit 1; }');
    const how = await q.ended(q.resume({ ...q.wrapped, KILL_AT: String(at) }));
    assert.deepEqual(await q.lost(), [], `killed at call ${at} to hc`);
    if (how !== 'SIGKILL') break;
    killed++;
  }
  assert.ok(killed >= 2, `killed ${killed} times`);
});

test('nothing lost: a Resume that is ended while its send takes long loses no held post', async (t) => {
  const q = await heldThree('[ "$1 $2" = "send $HANG" ] && { echo $$ > "$HC_DIR/hung"; exec sleep 30; }');
  const hung = path.join(q.p.env.HC_DIR, 'hung');
  const hc = () => { try { return Number(fs.readFileSync(hung, 'utf8')); } catch { return 0; } };
  const kid = q.resume({ ...q.wrapped, HANG: q.s.terminal('risk') });
  t.after(() => { kid.kill('SIGKILL'); try { if (hc()) process.kill(hc()); } catch {} });
  const gone = q.ended(kid);
  for (let i = 0; i < 1200 && !hc(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(hc(), 'it came as far as sending');
  kid.kill('SIGKILL'); // as the panel does after 65 s
  await gone;
  assert.deepEqual(await q.lost(), []);
});

test('resume: what may not wait for a turn to end is sent although the receiver works, not into a dialog, and a new pause still wins', async () => {
  const s = await table();
  s.edit((p) => { p.stage = 'forge'; });
  const got = () => s.got('risk').join('\n').match(/^(one|two)\?$/gm) ?? [];
  /** A post that the pause holds: its receiver rests while it is saved. */
  const held = async (text) => { s.status('idle', 'risk'); await s.srv.pause(s.id(), {}); await s.post('map', 'risk', text); };
  await held('one?');
  await s.busy('risk');
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual(got(), ['one?'], 'approved: a post goes at once');
  await held('two?');
  s.status('blocked', 'risk');
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual(got(), ['one?'], 'a dialog is open');
  await s.srv.pause(s.id(), {});
  s.status('idle', 'risk'); // the dialog is closed, and it rests
  await s.of('ux').tick();
  assert.deepEqual(got(), ['one?'], 'paused again');
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual(got(), ['one?', 'two?']);
});

test('resume in an open chat: what waits for a turn to end still waits, and arrives in one', async () => {
  const s = await table();
  await s.srv.pause(s.id(), {});
  await s.post('map', 'risk', 'one?');
  await s.post('ux', 'risk', 'two?');
  s.sent.length = 0;
  await s.busy('risk');
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual(heard(s, 'risk'), []);
  await s.rests('risk');
  assert.equal(s.got('risk').filter((t) => /one\?|two\?/.test(t)).length, 1);
});

/** A quest under older rules, or none, whose three agents rest while the person's pause holds. */
const pausedQuest = async (rules) => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  s.edit((p) => { p.rules = rules; });
  for (const name of ['map', 'risk', 'ux']) await s.post(name, 'coordinator', `${name} is done`, 'done');
  s.status('done', 'map', 'risk', 'ux');
  await s.srv.pause(s.id(), {});
  s.sent.length = 0;
  return s;
};
for (const rules of [1, undefined]) {
  test(`rules ${rules ?? 'none'}: what a pause held is sent at Resume, to whom it named`, async () => {
    const s = await pausedQuest(rules);
    await s.post('map', 'risk', 'held for risk');
    assert.equal(times(s, 'risk', 'held for risk'), 0);
    await s.srv.pause(s.id(), { resume: true });
    assert.deepEqual([times(s, 'risk', 'held for risk'), times(s, 'ux', 'held for risk')], [1, 0]);
  });
  test(`rules ${rules ?? 'none'}: two posts held for one agent both arrive`, async () => {
    const s = await pausedQuest(rules);
    await s.post('map', 'risk', 'the first');
    await s.post('ux', 'risk', 'the second');
    await s.srv.pause(s.id(), { resume: true });
    assert.deepEqual([times(s, 'risk', 'the first'), times(s, 'risk', 'the second')], [1, 1]);
  });
  test(`rules ${rules ?? 'none'}: a post held for two agents reaches both`, async () => {
    const s = await pausedQuest(rules);
    await s.post('map', ['risk', 'ux'], 'held for both');
    await s.srv.pause(s.id(), { resume: true });
    assert.deepEqual([times(s, 'risk', 'held for both'), times(s, 'ux', 'held for both')], [1, 1]);
  });
}

test('rules 1: what was sent at one Resume is not sent again at the next', async () => {
  const s = await pausedQuest(1);
  await s.post('map', 'risk', 'the first');
  await s.post('map', 'ux', 'the second');
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual(s.run().held, []);
  await s.srv.pause(s.id(), {});
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual([times(s, 'risk', 'the first'), times(s, 'ux', 'the second')], [1, 1]);
});

test('resume in an open chat: a post held for two agents reaches both', async () => {
  const s = await table();
  await discuss(s);
  await agree(s, 'map', 'risk', 'ux');
  s.status('done', 'map', 'risk', 'ux');
  await s.srv.pause(s.id(), {});
  s.sent.length = 0;
  await s.post('map', ['risk', 'ux'], 'held for both');
  assert.deepEqual([times(s, 'risk', 'held for both'), times(s, 'ux', 'held for both')], [0, 0], 'held by the pause');
  await s.srv.pause(s.id(), { resume: true });
  assert.deepEqual([times(s, 'risk', 'held for both'), times(s, 'ux', 'held for both')], [1, 1]);
});

test('waiting: two authors at once and a slow send, and no tool process: the second post does not stay behind', async () => {
  const s = await table();
  let second;
  s.hc.onSend = async () => { second = await s.post('ux', 'risk', 'two?'); }; // saved while the first is being sent
  await s.post('map', 'risk', 'one?');
  assert.equal(heard(s, 'risk').length, 2);
  assert.deepEqual(waiting(s), []);
  assert.doesNotMatch(second.delivered.find((d) => d.target === 'risk').waits ?? '', /finished its turn/);
});

test('waiting: a send that keeps failing is tried once by each caller, not again and again', async () => {
  const s = await table();
  s.hc.exit[s.terminal('risk')] = 1;
  s.hc.tries = {};
  const r = await s.post('map', 'risk', 'one?');
  assert.equal(s.hc.tries[s.terminal('risk')], 1);
  assert.doesNotMatch(r.delivered.find((d) => d.target === 'risk').waits, /finished its turn/);
});

test("alarm: a question whose only receivers are killed, or its own author, is the coordinator's", async () => {
  const { s, unread, open } = await quiet();
  await s.call('swarm_kill', { name: 'ux' });
  await s.call('swarm_read'); // the coordinator is up to date
  const gone = (await s.post('map', 'ux', 'is b.js right?')).seq;
  const self = (await s.post('map', 'map', 'is c.js right?')).seq;
  assert.deepEqual(await open(), [gone, self]);
  await s.post('map', ['ux', 'risk'], 'is d.js right?');
  assert.deepEqual([await open(), Object.keys(await unread())], [[gone, self], ['risk']], 'one of them is there to hear it');
});

test('challengers: whoever joins while a finding is held gets it on release, although it is older than their brief', async () => {
  const s = await challenged('doubt', 'poke');
  const { seq } = await finds(s, 'doubt', 'map', [{ what: 'a hole' }]);
  await s.add('late');
  s.sent.length = 0;
  await finds(s, 'poke');
  for (const name of ['map', 'risk', 'poke', 'late']) assert.equal(heard(s, name).filter((n) => n === seq).length, 1, name);
});

test('rules 1 and none never read run.json for the queue: a damaged one breaks no post that names nobody', async () => {
  for (const rules of [1, undefined]) {
    const s = await table();
    s.edit((p) => { p.rules = rules; });
    fs.writeFileSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'run.json'), '{"half');
    await s.post('map', [], 'a note for the board');
    assert.equal(s.last().text, 'a note for the board', `rules ${rules}`);
  }
});

test('waiting: a sign of life dated far ahead, as after a clock jump, is none', async () => {
  const s = await table();
  s.status('working', 'risk');
  fs.writeFileSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id(), 'alive-risk.json'), JSON.stringify({ pid: process.pid, at: 10 ** 13 }));
  await s.post('map', 'risk', 'one?');
  assert.equal(heard(s, 'risk').length, 1);
});

/**
 * After the approval, with side quests: the builder of step 1 rests and its step failed the check, so it gets another round
 * in the chat it has. While the person's pause holds, its coordinator writes to it.
 */
async function heldBeforeNextRound(rules = 2) {
  const clock = { at: Date.now() };
  const s = await running({}, { now: () => clock.at });
  const a = standIns(s);
  let builder;
  for (let tested = false; !tested;) {
    const { next } = await s.side('next', {}, 'housec');
    tested = next.lane === 'checker';
    const name = await a.start('housec', next);
    if (next.lane === 'builder') builder = name;
    if (tested) await s.post(name, `NOT VERIFIED ${a.head()} step ${next.task}\nit breaks`); else await a.work(name, next);
  }
  s.status(builder, 'done');
  s.status('housec', 'done');
  const { next } = await s.side('next', {}, 'housec');
  if (rules !== 2) updatePlan(s.appHome, s.id, (p) => { delete p.rules; }); // only now: the step's round is set up the same way
  await s.srv.pause(s.id, { terminal: 't77' });
  await s.call('swarm_post', { from: 'housec', to: [builder], text: 'N1. keep the old name', kind: 'message' }, 'housec');
  const tools = [s.make(s.members().housec.terminal), s.make(s.members()[builder].terminal), s.make('t1')];
  const resume = () => s.srv.pause(s.id, { resume: true, terminal: 't77' });
  return {
    s, builder, clock, resume,
    got: () => s.sent(builder).split('N1.').length - 1,
    nextRound: () => s.add(builder, { step: next.task, lane: next.lane }, 'housec'),
    look: async () => { for (const tool of tools) await tool.tick?.(); },
    /** Resume, and hc types nothing into the builder's terminal. */
    async refused() {
      const its = s.members()[builder].terminal;
      s.hooks['hc send'] = (x) => (x[1] === its ? { code: 9, stdout: '', stderr: 'blocked' } : undefined);
      await resume();
      s.hooks = {};
    },
    /** A call whose process dies at its first send of a text that `at` matches. */
    async dies(at, call = resume) {
      let hit;
      const dead = new Promise((r) => { hit = r; });
      s.hooks['hc send'] = (x) => (at.test(x[2]) ? (hit(), new Promise(() => {})) : undefined);
      await Promise.race([call(), dead]);
      s.hooks = {};
    },
  };
}

const BEFORE_IT_IS_SENT = {
  'a dialog is open at Resume and the brief comes before the next look': async (q) => {
    q.s.status(q.builder, 'blocked');
    await q.refused();
    q.s.status(q.builder, 'idle');
    assert.equal((await q.nextRound()).again, true);
  },
  'the brief is given while Resume still tells the others': async (q) => {
    const other = q.s.members().trustc.terminal;
    let round;
    q.s.hooks['hc send'] = async (x) => { if (x[1] === other && /resumed/.test(x[2])) round ??= await q.nextRound(); };
    await q.resume();
    q.s.hooks = {};
    assert.equal(round?.again, true);
  },
  'Resume dies while it tells the coordinators': async (q) => {
    await q.dies(/resumed/);
    assert.equal((await q.nextRound()).again, true);
    await q.look();
    await q.resume();
  },
  'Resume dies while it sends the post': async (q) => {
    await q.dies(/N1\./);
    assert.equal((await q.nextRound()).again, true);
    q.clock.at += 100_000; // what the dead process had claimed is free again
  },
  'Resume dies, and two next briefs come before it is pressed again': async (q) => {
    await q.dies(/resumed/);
    assert.equal((await q.nextRound()).again, true);
    q.s.status(q.builder, 'done');
    assert.equal((await q.nextRound()).again, true);
    await q.resume();
  },
};
for (const [way, happens] of Object.entries(BEFORE_IT_IS_SENT)) {
  test(`next brief: a held post still reaches the agent in the same chat: ${way}`, async () => {
    const q = await heldBeforeNextRound();
    await happens(q);
    await q.look();
    q.s.status(q.builder, 'done');
    await q.look();
    assert.deepEqual([q.got(), q.s.run().waiting, q.s.run().held], [1, [], []]);
  });
}

test('next brief: cut off before the new brief is saved, the held post still arrives', async () => {
  const q = await heldBeforeNextRound();
  await q.dies(/resumed/);
  await q.dies(/do it/, q.nextRound);
  await q.resume();
  await q.look();
  assert.equal(q.got(), 1);
});

test('next brief: a new agent under an old name gets no old post, also not after its second brief', async () => {
  for (const stays of [(q) => q.refused(), (q) => q.dies(/resumed/)]) { // in the queue, and still held by the pause
    const q = await heldBeforeNextRound();
    await stays(q);
    q.s.die(q.builder);
    assert.notEqual((await q.nextRound()).again, true, 'a new agent');
    q.s.status(q.builder, 'done');
    assert.equal((await q.nextRound()).again, true, 'its second brief');
    await q.look();
    await q.s.srv.pause(q.s.id, { terminal: 't77' });
    await q.resume();
    await q.look();
    assert.equal(q.got(), 0);
  }
});

test('next brief: without the open chat what a pause holds is saved as before', async () => {
  const q = await heldBeforeNextRound(0);
  await q.dies(/resumed/);
  const held = q.s.run().held;
  assert.equal(held.length, 1);
  assert.equal((await q.nextRound()).again, true);
  assert.deepEqual(q.s.run().held, held);
});
