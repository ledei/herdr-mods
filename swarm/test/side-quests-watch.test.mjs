// What nobody sees by itself: an agent whose start was cut off, one that rests without a word, a watch that is gone, and git or a limit that says no.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recordOf } from '../lib/closing.mjs';
import * as sq from '../lib/side-quests.mjs';
import { appendPost, updateMembers, updateRun, writeLists } from '../lib/store.mjs';
import { emptyOwners, pause, refused, resume, used } from '../mod/owners.js';
import { MIN, running, setup, standIns, timed } from './fake/side-run.mjs';

const said = (s, name, words) => s.sent(name).split(words).length - 1;

// ---- A start that was cut off ----

test('a crash before the agent was saved: its post says that it did not count, and later the lane is free and the agent stopped', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const { terminal } = s.members()['build-1'];
  updateMembers(s.appHome, s.id, (m) => { delete m.members['build-1']; });
  const { note } = await s.make(terminal).callTool('swarm_post', { swarm_id: s.id, from: 'build-1', to: ['housec'], text: 'built it', kind: 'done' });
  assert.match(note ?? '', /nothing was recorded in the lists.*@build-1/i);
  assert.equal(s.posts().at(-1).text, 'built it', 'it is posted all the same');
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running', 'its start may still be going on');
  s.later(16);
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
  assert.equal(fs.existsSync(path.join(s.hcDir, `${terminal}.json`)), false, 'two builders of one step would work against each other');
  assert.equal((await s.side('next', {}, 'housec')).next.do, 'start');
});

test('an agent whose lane was taken back is told that its work did not count; one that writes in between is not', async () => {
  const s = await running();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  assert.equal((await s.post('build-1', 'halfway', { kind: 'message' })).note, undefined);
  const lists = s.lists();
  writeLists(s.appHome, s.id, sq.leave(lists, { agent: 'build-1' }));
  assert.match((await s.post('build-1', 'built it')).note ?? '', /nothing was recorded in the lists.*@build-1 has no step/i);
  assert.equal((await s.post('housec', 'all good')).note, undefined, 'a coordinator has none');
});

test('who is woken for a fix has its brief on the board before its lane runs', async () => {
  let watch = () => {};
  const s = await running({}, { now: () => { watch(); return Date.now(); } });
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check-9', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  const early = [];
  let looks = 0; // while its place is taken and its lane does not run yet
  watch = () => {
    const text = fs.readFileSync(path.join(s.appHome, 'data/herdr-swarm', s.id, 'side-quests.json'), 'utf8');
    const { state } = JSON.parse(text).tasks[0].lanes.builder;
    if (state === 'starting') looks++;
    if (state === 'running') early.push(s.posts().some((p) => p.kind === 'brief' && /mend it/.test(p.text)));
  };
  const r = await s.call('swarm_add', { name: 'build-1', brief: 'mend it', task: 't', step: '1', lane: 'builder' }, 'housec');
  watch = () => {};
  assert.equal(r.again, true);
  assert.ok(looks, 'the test looked');
  assert.equal(early.includes(false), false);
  assert.ok(s.posts().some((p) => p.kind === 'brief' && /mend it/.test(p.text)));
});

// ---- A terminal that ended, in every way hc knows ----

for (const reason of ['stopped_by_restart', 'holder_lost', 'exited', 'killed', 'spawn_failed']) test(`ended with ${reason}: nobody counts as there, the places are free, and builder and coordinator are started again under their names`, async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  s.status('build-1', 'working');
  s.status('housec', 'working');
  for (const name of ['build-1', 'housec', 'trustc']) s.end(name, reason);
  s.later(16);
  await s.tick();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
  assert.match(s.sent('coordinator'), /@coordinator Your next step: "The house" has no coordinator at work: start @housec/);
  assert.equal(s.posts().some((p) => /rests without|All workers idle/.test(p.text)), false);
  const old = s.members().housec.terminal;
  await s.add('housec');
  assert.notEqual(s.members().housec.terminal, old);
  assert.deepEqual((({ do: what, task }) => [what, task])((await s.side('next', {}, 'housec')).next), ['start', '1']);
  assert.equal((await s.add('build-1', { step: '1', lane: 'builder' }, 'housec')).again, undefined, 'a new terminal, not a message to the old one');
});

// ---- Rest without a word ----

test('an agent that ends its turn without a post: its own coordinator hears which one, not at once, and once more after half an hour, then the orchestrator once', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const words = '@build-1 rests without';
  await s.tick();
  s.later(1);
  await s.tick();
  assert.equal(said(s, 'housec', words), 0, 'it may only just have its brief');
  s.later(3);
  await s.tick();
  assert.equal(said(s, 'housec', words), 1);
  assert.match(s.sent('housec'), /@build-1 rests without having posted a result for step 1/);
  assert.equal(said(s, 'coordinator', words) + said(s, 'trustc', words), 0);
  s.later(5);
  await s.tick();
  assert.equal(said(s, 'housec', words), 1);
  s.later(31);
  await s.tick();
  assert.equal(said(s, 'housec', words), 2);
  s.status('build-1', 'working');
  s.later(31);
  await s.tick();
  s.status('build-1', 'idle');
  s.later(1);
  await s.tick();
  assert.equal(said(s, 'coordinator', words), 0, 'it only just rests again');
  s.later(4);
  await s.tick();
  assert.equal(said(s, 'housec', words), 2, 'work without a word does not start the count again');
  assert.equal(said(s, 'coordinator', '@build-1 rests without having posted a result for step 1, and @housec'), 1);
  for (let i = 0; i < 10; i++) { s.later(31); await s.tick(); }
  assert.deepEqual([said(s, 'housec', words), said(s, 'coordinator', words)], [2, 1], 'then nobody');
  await s.post('build-1', 'I go on with the second half', { kind: 'message', to: [] });
  for (let i = 0; i < 2; i++) { s.later(4); await s.tick(); }
  assert.equal(said(s, 'housec', words), 3, 'it said something, so this is another silence');
});

/** Eight hours with a look every ten minutes: { posts, stalls, woken: { <name>: times }, failed }. hc is asked without a process, so a night takes seconds. */
async function night(s, { each = () => {}, deaf = () => false, by = [s.srv], hours = 8 } = {}) {
  const names = { t1: 'coordinator', ...Object.fromEntries(Object.entries(s.members()).map(([name, m]) => [m.terminal, name])) };
  const from = s.posts().length;
  const got = { posts: 0, stalls: 0, woken: {}, failed: 0 };
  s.hooks['hc ls'] = () => ({ code: 0, stderr: '', stdout: JSON.stringify({ terminals: fs.readdirSync(s.hcDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(s.hcDir, f)))) }) });
  s.hooks['hc send'] = ([, to]) => {
    if (deaf(names[to])) { got.failed++; return { code: 1, stdout: '', stderr: 'no' }; }
    got.woken[names[to]] = (got.woken[names[to]] ?? 0) + 1;
    return { code: 0, stdout: '', stderr: '' };
  };
  for (let i = 0; i < hours * 6; i++) { s.later(10); each(i); for (const srv of by) await s.tick(srv); }
  delete s.hooks['hc ls'];
  delete s.hooks['hc send'];
  const posts = s.posts().slice(from);
  return { ...got, posts: posts.length, stalls: posts.filter((p) => p.kind === 'stall').length };
}
const withBuilder = async () => { const s = await timed(); await s.add('build-1', { step: '1', lane: 'builder' }, 'housec'); return s; };

test('a night in which nobody answers: the side coordinator twice, the orchestrator once, then quiet', async () => {
  assert.deepEqual(await night(await withBuilder()), { posts: 3, stalls: 0, woken: { coordinator: 1, housec: 2 }, failed: 0 }, 'no stall over a brief to somebody else');
  const s = await withBuilder();
  assert.deepEqual(await night(s, { each: (i) => s.status('build-1', i % 3 === 2 ? 'working' : 'idle') }), { posts: 3, stalls: 0, woken: { coordinator: 1, housec: 2 }, failed: 0 }, 'short work in between');
  const idle = await timed();
  const steps = await night(idle);
  assert.deepEqual([steps.woken, steps.stalls], [{ housec: 2, coordinator: 1 }, 0], 'a side coordinator that does not take its next step');
  assert.match(idle.posts().at(-1).text, /^@coordinator @housec was told twice[^]*step 1/);
});

/** How often the watchdog said since `from` that build-1 rests: [to its side coordinator, to the orchestrator]. */
const quietSaid = (s, from) => ['housec', 'coordinator'].map((name) => s.posts().filter((p) => p.seq > from && p.from === 'watchdog' && p.to[0] === name && p.text.includes('@build-1 rests without')).length);

test('a silence is a new one after somebody wrote to the agent, or after half an hour of work: then it is told again, with the same end', async () => {
  const goOn = (s) => s.post('housec', '@build-1 go on', { kind: 'message', to: ['build-1'] });
  const cases = [
    ['nothing happens', async () => {}, [0, 0]],
    ['it works 6 minutes', (s) => work(s, 6), [0, 0]],
    ['it works 30 minutes', (s) => work(s, 30), [2, 1]],
    ['it works 3 hours', (s) => work(s, 180), [2, 1]],
    ['its coordinator writes, and nothing moves', goOn, [2, 1]],
    ['its coordinator writes, and it works 30 minutes', async (s) => { await goOn(s); await work(s, 30); }, [2, 1]],
    ['the watchdog writes to it', async (s) => { appendPost(s.appHome, s.id, { ts: s.now(), from: 'watchdog', to: ['build-1'], text: 'x', channel: 'system', kind: 'message' }); }, [0, 0]],
  ];
  const work = async (s, minutes) => { s.status('build-1', 'working'); for (let i = 0; i * 3 < minutes; i++) { s.later(3); await s.tick(); } s.status('build-1', 'idle'); };
  await Promise.all(cases.map(async ([what, happens, want]) => {
    const s = await withBuilder();
    await night(s, { hours: 3 });
    assert.deepEqual(quietSaid(s, 0), [2, 1], what);
    const from = s.posts().at(-1).seq;
    await happens(s);
    await night(s);
    assert.deepEqual(quietSaid(s, from), want, what);
  }));
});

test('a side coordinator that writes "go on" again and again to an agent that never moves: the alerts do not outrun its posts, and come at most every half hour', async () => {
  for (const often of ['after each alert', 'between all looks']) {
    const s = await withBuilder();
    let heard = 0;
    let wrote = 0;
    const from = s.posts().at(-1).seq;
    await night(s, { each: () => {
      const [n] = quietSaid(s, from);
      if (often === 'after each alert' && n === heard) return; // nothing new to answer
      heard = n;
      wrote++;
      appendPost(s.appHome, s.id, { ts: s.now() - 5 * 60_000, from: 'housec', to: ['build-1'], text: '@build-1 go on', channel: 'general', kind: 'message' });
    } });
    const all = s.posts().filter((p) => p.seq > from && p.from === 'watchdog').length;
    assert.deepEqual({ wrote, alerts: quietSaid(s, from), all }, { wrote: often === 'after each alert' ? 16 : 48, alerts: [16, 0], all: 16 }, often);
  }
});

test('a next step that comes back after something happened in between is told again, from the beginning', async () => {
  const s = await timed();
  const told = (name, words) => s.posts().filter((p) => p.to[0] === name && p.text.includes(words)).length;
  const words = 'Your next step: Start';
  await night(s);
  assert.equal(told('housec', words), 2);
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  s.status('build-1', 'working');
  s.later(5);
  await s.tick();
  await s.call('swarm_kill', { name: 'build-1' }, 'housec');
  const again = await night(s);
  assert.equal(told('housec', words), 4, JSON.stringify(again));
  assert.equal(told('coordinator', '@housec was told twice'), 2);
});

test('the watchdog\'s own posts are nothing to be told about: a question that nobody answers is one alert', async () => {
  const s = await withBuilder();
  s.hooks['hc send'] = () => ({ code: 1, stdout: '', stderr: 'no' }); // housec does not hear it now
  await s.post('build-1', 'Which colour should it be?', { to: ['housec'], kind: 'message' });
  const got = await night(s, { deaf: (name) => name === 'housec' });
  assert.ok(s.posts().some((p) => p.from === 'watchdog' && p.kind === 'message' && /Which colour should it be\?/.test(p.text)), 'its own post has the question in it');
  assert.equal(got.stalls, 1, s.posts().map((p) => `${p.kind} ${p.to}: ${p.text}`).join('\n'));
});

test('a step that had to wait for memory is told again as soon as it can go on, but not each time the memory comes and goes', async () => {
  const clock = { at: Date.UTC(2026, 0, 5, 9) };
  const s = await running({}, { platform: 'darwin', now: () => clock.at });
  const look = async (free) => { s.free = free; clock.at += 5 * 60_000; s.srv.touchWatchdog(s.id); await s.srv.runWatchdogTick(); };
  const words = 'Your next step: Start';
  await look(80);
  assert.equal(said(s, 'housec', words), 1);
  await look(5);
  assert.equal(said(s, 'housec', words), 1);
  await look(80);
  assert.equal(said(s, 'housec', words), 2, 'not only after half an hour');
  for (let i = 0; i < 8; i++) { await look(5); await look(80); }
  assert.deepEqual([said(s, 'housec', words), said(s, 'coordinator', '@housec was told twice')], [2, 1]);
});

test('a night in which somebody cannot be reached: tried a few times, then quiet', async () => {
  const one = await night(await withBuilder(), { deaf: (name) => name === 'housec' });
  assert.deepEqual(one, { posts: 3, stalls: 0, woken: { coordinator: 1 }, failed: 2 });
  const all = await night(await withBuilder(), { deaf: () => true });
  assert.ok(all.posts <= 5 && all.failed <= 5, JSON.stringify(all));
});

test('a last word that asks something is no silence: who has to answer hears it once, and after the answer silence counts again', async () => {
  for (const [kind, text] of [['blocked', 'I cannot reach the server'], ['message', 'Shall I use the old names?'], ['review', 'look at my work']]) {
    const heard = await withBuilder();
    await heard.post('build-1', text, { kind, to: ['housec'] });
    const reached = await night(heard, { hours: 3 });
    assert.equal(reached.woken.housec, undefined, `${kind}: the post itself woke them`);
    assert.ok(reached.posts <= 1, JSON.stringify(reached));
    const alone = await withBuilder();
    alone.hooks['hc send'] = () => ({ code: 1, stdout: '', stderr: 'no' });
    await alone.post('build-1', text, { kind, to: ['housec'] });
    assert.equal((await night(alone, { hours: 3 })).woken.housec, 1, `${kind}: the post itself did not arrive`);
    assert.ok(alone.posts().some((p) => p.to[0] === 'housec' && p.text.includes('@build-1 waits for an answer') && p.text.includes(text)));
  }
  const s = await withBuilder();
  await s.post('build-1', 'Shall I?', { kind: 'message', to: ['housec'] });
  await s.post('housec', 'Go on', { kind: 'message', to: ['build-1'] });
  assert.equal((await night(s)).woken.housec, 2, 'answered, and then nothing');
});

test('a night with ended terminals, or with two processes that both take over the watch: each thing is said once', async () => {
  const s = await withBuilder();
  s.end('build-1', 'exited');
  const ended = await night(s);
  assert.deepEqual([ended.stalls, ended.woken], [1, { coordinator: 2, housec: 2 }], 'the alert, and its coordinator\'s next step like any other');
  const two = await withBuilder();
  const by = ['housec', 'trustc'].map((name) => two.make(two.members()[name].terminal, { now: two.now }));
  await two.tick();
  assert.deepEqual(await night(two, { by }), { posts: 3, stalls: 0, woken: { coordinator: 1, housec: 2 }, failed: 0 });
  assert.equal(two.posts().filter((p) => p.kind === 'stall').length, 0, 'nor one over the brief before they took over');
  const plain = await setup().approve();
  await plain.add('build', { step: '1' });
  await plain.post('build', 'I need a decision', { kind: 'blocked' });
  plain.later = () => {};
  plain.tick = (srv = plain.srv) => { srv.touchWatchdog(plain.id); return srv.runWatchdogTick(); };
  const { stalls } = await night(plain, { by: [plain.srv, plain.make('t1')], each: (i) => { if (i % 5 === 3) plain.call('swarm_post', { from: 'coordinator', to: [], text: 'still here', kind: 'message' }); } });
  assert.equal(stalls, 1, 'an ordinary quest: not again after every post, and not by each process');
});

test('rest without a word: nobody is woken during a pause, and with its coordinator gone the orchestrator hears it', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const words = '@build-1 rests without';
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house' });
  for (let i = 0; i < 3; i++) { await s.tick(); s.later(5); }
  assert.equal(said(s, 'housec', words), 0);
  await s.srv.pause(s.id, { terminal: 't77', sideQuest: 'The house', resume: true });
  s.die('housec');
  for (let i = 0; i < 2; i++) { await s.tick(); s.later(5); }
  assert.equal(said(s, 'coordinator', words), 1);
});

test('a quest without side quests: the coordinator hears once that an agent rests without a result, and nothing about one that said something or is paused', async () => {
  let at = Date.now();
  const s = await setup({}, { now: () => at }).approve();
  for (const name of ['build', 'build-2', 'build-3', 'build-4']) await s.add(name, { workspace: 'split', step: '1' });
  await s.post('build-2', 'I need a decision', { kind: 'blocked' });
  await s.post('build-3', 'finished', { kind: 'done' });
  const words = (name) => s.posts().filter((p) => p.from === 'watchdog' && p.text.includes(`@${name} rests without having posted a result`)).length;
  const hours = async (n) => { for (let i = 0; i < n * 6; i++) { at += 10 * 60_000; s.srv.touchWatchdog(s.id); await s.srv.runWatchdogTick(); } };
  for (const name of ['build', 'build-4']) s.status(name, 'working');
  await hours(1);
  assert.equal(words('build'), 0, 'it works');
  for (const name of ['build', 'build-2', 'build-3', 'build-4']) s.status(name, 'idle');
  await s.srv.pause(s.id, { terminal: 't77' });
  await hours(1);
  assert.equal(words('build'), 0, 'the person paused it');
  await s.srv.pause(s.id, { terminal: 't77', resume: true });
  await s.post('build-4', 'Shall I use the old names?', { kind: 'message' });
  s.status('build-4', 'idle');
  await hours(8);
  assert.deepEqual(['build', 'build-2', 'build-3', 'build-4'].map(words), [1, 0, 0, 0]);
  assert.equal(s.posts().filter((p) => /waits for an answer/.test(p.text)).length, 0, 'what an ordinary quest hears about questions stays as it was');
  assert.ok(s.sent('coordinator').includes('@build rests without'), 'it wakes the coordinator');
});

// ---- An agent that the person holds in the Browser, the Simulator or Atelier ----

const ownersFile = (s) => path.join(s.appHome, 'data', 'panel', 'owners.json');
const saveOwners = (s, text) => { fs.mkdirSync(path.dirname(ownersFile(s)), { recursive: true }); fs.writeFileSync(ownersFile(s), text); };
const DEVICE = 'simulator:ABC';
/** Pauses this agent by the panel's own rules, on the device it used or on more ({ <key>: why }); it tried to act there, so it was told to end its turn and wait. Returns Continue, for all of them or for one. */
const hold = (s, name, { told = true, on = { [DEVICE]: 'person' } } = {}) => {
  let owners = emptyOwners();
  for (const [key, why] of Object.entries(on)) {
    const who = { key, by: s.members()[name].terminal };
    ({ owners } = pause(used(owners, who, s.now()).owners, { key, why, at: s.now() }, { now: s.now() }));
    if (told) ({ owners } = refused(owners, { ...who, at: s.now() }));
  }
  const save = () => saveOwners(s, JSON.stringify(owners));
  save();
  return (keys = Object.keys(on)) => { ({ owners } = resume(owners, Object.fromEntries(keys.map((key) => [key, owners.paused[key].at])), s.now())); save(); };
};

test('an agent that the person holds is not silent: nobody hears of it, and after Continue its silence counts from there, with all its alerts', async () => {
  for (const [what, before, how] of [['held at once', 0, {}], ['held after all its alerts', 3, {}]]) {
    const s = await withBuilder();
    if (before) await night(s, { hours: before });
    let from = s.posts().at(-1).seq;
    const goOn = hold(s, 'build-1', how);
    await night(s, { hours: 3 });
    assert.deepEqual(quietSaid(s, from), [0, 0], what);
    s.later(2); // the last look was before Continue: that time does not count
    goOn();
    from = s.posts().at(-1).seq;
    await s.tick();
    s.later(2);
    await s.tick();
    assert.deepEqual(quietSaid(s, from), [0, 0], `${what}: not at once after Continue`);
    s.later(2);
    await s.tick();
    assert.deepEqual(quietSaid(s, from), [1, 0], `${what}: then as any other`);
    await night(s);
    assert.deepEqual(quietSaid(s, from), [2, 1], what);
  }
});

test('held or not: one that was never told to wait is silent as ever, and a question that waits for an answer is told', async () => {
  const s = await withBuilder();
  hold(s, 'build-1', { told: false });
  await night(s);
  assert.deepEqual(quietSaid(s, 0), [2, 1], 'it used the device, but nothing stopped it');
  const asks = await withBuilder();
  await asks.post('build-1', 'Shall I keep the old names?', { kind: 'message', to: [] });
  hold(asks, 'build-1');
  await night(asks);
  assert.equal(asks.posts().filter((p) => /@build-1 waits for an answer/.test(p.text)).length, 1);
});

test('a pause that the panel made because the agent was stuck is not the person\'s: its silence is told, and what frees it', async () => {
  const s = await withBuilder();
  hold(s, 'build-1', { on: { [DEVICE]: 'stuck' } });
  await night(s);
  assert.deepEqual(quietSaid(s, 0), [2, 1]);
  const told = s.posts().filter((p) => p.from === 'watchdog' && /@build-1 rests without/.test(p.text));
  for (const { text } of told) assert.match(text, /paused as stuck in the Simulator.*only the person's Continue there/);
  const free = await withBuilder();
  await night(free, { hours: 1 });
  assert.equal(free.posts().some((p) => /as stuck/.test(p.text)), false);
});

test('held in two tabs, by the person and as stuck: it is the person\'s until they press Continue in theirs', async () => {
  for (const on of [{ [DEVICE]: 'person', 'atelier:c1': 'stuck' }, { 'atelier:c1': 'stuck', [DEVICE]: 'person' }]) {
    const s = await withBuilder();
    const from = s.posts().at(-1).seq;
    const goOn = hold(s, 'build-1', { on });
    await night(s, { hours: 3 });
    assert.deepEqual(quietSaid(s, from), [0, 0]);
    goOn([DEVICE]);
    await night(s);
    assert.deepEqual(quietSaid(s, from), [2, 1]);
    assert.match(s.posts().findLast((p) => /@build-1 rests without/.test(p.text)).text, /paused as stuck in Atelier/);
  }
});

test('a missing or damaged owners.json holds nobody and stops nothing', async () => {
  await Promise.all([null, '', '{"paused": {"simu', 'null', '7', '[]', '{}', '{"paused":7}', '{"paused":{"x":null}}', '{"paused":{"x":{"held":7}}}', '{"paused":{"x":{"held":[null]}}}'].map(async (text) => {
    const s = await withBuilder();
    if (text !== null) saveOwners(s, text);
    await night(s);
    assert.deepEqual(quietSaid(s, 0), [2, 1], String(text));
  }));
});

test('a quest without side quests: an agent that the person holds is not silent, nor idle with something unread, until Continue', async () => {
  let at = Date.now();
  const s = await setup({}, { now: () => at }).approve();
  s.now = () => at;
  await s.add('build', { workspace: 'split', step: '1' });
  const hours = async (n) => { for (let i = 0; i < n * 6; i++) { at += 10 * MIN; s.srv.touchWatchdog(s.id); await s.srv.runWatchdogTick(); } };
  const alerts = (from) => s.posts().filter((p) => p.seq > from && p.from === 'watchdog').map((p) => (/rests without/.test(p.text) ? 'silent' : /unread mentions for @build/.test(p.text) ? 'unread' : p.text));
  const goOn = hold(s, 'build');
  const { seq } = await s.post('coordinator', 'Is the first half ready?', { kind: 'message', to: ['build'] });
  const stalled = async () => (await s.call('swarm_read')).stall?.unreadMentions ?? null;
  await hours(3);
  assert.deepEqual(alerts(seq), []);
  assert.equal(await stalled(), null, 'and who reads the board is not told either');
  goOn();
  const free = hold(s, 'build', { on: { [DEVICE]: 'stuck' } });
  assert.deepEqual(await stalled(), { build: [seq] }, 'as stuck it is told');
  free();
  await hours(8);
  assert.deepEqual(alerts(seq).sort(), ['silent', 'unread']);
});

test('what is unread by an agent that is held is told after Continue, also when an alert about something else came in between', async () => {
  let at = Date.now();
  const s = await setup({}, { now: () => at }).approve();
  s.now = () => at;
  for (const name of ['read', 'read-2']) { await s.add(name, { workspace: 'reviewer' }); await s.post(name, 'read all of it'); } // done, so no silence is told either
  await s.call('swarm_read', { reader: 'coordinator' });
  const tick = () => { at += 10 * MIN; s.srv.touchWatchdog(s.id); return s.srv.runWatchdogTick(); };
  const goOn = hold(s, 'read');
  for (const name of ['read', 'read-2']) await s.post('coordinator', `Is it ready, ${name}?`, { kind: 'message', to: [name] });
  await tick();
  const stalls = () => s.posts().filter((p) => p.kind === 'stall').map((p) => p.text);
  assert.deepEqual([stalls().length, /@read-2 \(/.test(stalls()[0]), /@read \(/.test(stalls()[0])], [1, true, false], stalls()[0]);
  goOn();
  await tick();
  await tick();
  assert.deepEqual([stalls().length, /@read \(/.test(stalls()[1])], [2, true], stalls()[1]);
});

test('a side coordinator that the person holds is not told its next step, and its orchestrator hears nothing; after Continue it is told', async () => {
  const s = await timed();
  const from = s.posts().at(-1).seq;
  const goOn = hold(s, 'housec');
  const steps = () => ['housec', 'coordinator'].map((name) => s.posts().filter((p) => p.seq > from && p.from === 'watchdog' && p.to[0] === name && /next step/.test(p.text)).length);
  await night(s, { hours: 3 });
  assert.deepEqual(steps(), [0, 0]);
  goOn();
  await night(s);
  assert.deepEqual(steps(), [2, 1]);
});

// ---- The watch ----

test('the orchestrator is alive but keeps no watch: after a while a side coordinator does, and only one of them', async () => {
  const s = await timed();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  s.die('build-1');
  const [house, trust] = ['housec', 'trustc'].map((name) => s.make(s.members()[name].terminal, { now: s.now }));
  const lane = () => s.lists().tasks[0].lanes.builder.state;
  await s.tick();
  for (let i = 0; i < 6; i++) { s.later(3); await s.tick(); await s.tick(trust); }
  assert.equal(lane(), 'todo');
  await s.add('build-2', { step: '1', lane: 'builder' }, 'housec');
  s.die('build-2');
  s.later(3);
  await s.tick(trust);
  assert.equal(s.run().watchedAt, s.now() - 3 * 60_000, 'three minutes after the orchestrator\'s own look nobody takes over');
  s.later(16);
  await s.tick(trust);
  assert.equal(lane(), 'todo', 'nobody had looked for a quarter of an hour');
  assert.equal(s.run().watchedAt, s.now());
  let asked = 0;
  s.hooks['hc ls'] = () => { asked++; };
  await s.tick(house);
  assert.equal(asked, 1, 'the other one was late too, but only looked who watches');
  s.later(16);
  await s.tick(house);
  assert.ok(asked > 2, 'a real look asks more');
});

// ---- Git and the quota limit say no ----

test('do "change" leaves out a file whose newest content is not merged yet, and names it', async () => {
  const s = await running();
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  const commit = s.commit(s.members()['build-1'].worktreePath, { 'src/p1/a.js': 'a fix\n' });
  const lists = s.lists();
  lists.files[0].commits.push(commit);
  writeLists(s.appHome, s.id, lists);
  s.commit(s.cwd, { 'src/p2/a.js': 'by hand\n' });
  const r = await s.side('change', {}, 'housec');
  assert.deepEqual([r.recorded, r.unmerged], [['src/p2/a.js'], ['src/p1/a.js']]);
  assert.equal(s.lists().files.find((f) => f.path === 'src/p1/a.js').commits.at(-1), commit);
});

test('git that fails is never "nothing changed": finish, change and the end refuse, and a builder posts again', async () => {
  const s = await running({ steps: [{ id: 1 }, { id: 2 }] , quests: [{ name: 'The house', coordinator: 'housec', steps: '1' }, { name: 'Trust', coordinator: 'trustc', steps: '2' }] });
  const a = standIns(s);
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const { worktreePath, branch } = s.members()['build-1'];
  s.commit(worktreePath, { 'src/p1/a.js': 'x\n' });
  const fails = (which) => { s.hooks['git -C'] = (args) => (which(args) ? { code: 124, stdout: '', stderr: '' } : undefined); };
  const names = (args) => args.includes('diff') && args.includes('--name-only');
  // The list has the file already, from an earlier round, so git has to say whether this content is the same.
  const lists = s.lists();
  const start = s.git('rev-parse', 'HEAD');
  writeLists(s.appHome, s.id, sq.recordChange(lists, { task: '1', by: 'build-1', commit: start, repo: s.cwd, files: ['src/p1/a.js'] }));
  let n = 0;
  fails((args) => names(args) && ++n === 2);
  await assert.rejects(s.post('build-1', 'built it'), /git (cannot compare|did not answer)/);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running');
  delete s.hooks['git -C'];
  assert.match((await s.post('build-1', 'built it')).note, /1 changed file/);
  await a.merge(branch);
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await a.check('check-9', '1', { cases: [{ id: 's1.1', result: 'pass' }] });
  for (const which of [names, (args) => args.includes('log') && args.includes('--name-only')]) {
    fails(which);
    await assert.rejects(s.side('finish', {}, 'housec'), /changed files are not known/);
    await assert.rejects(s.side('change', {}, 'housec'), /git did not answer/);
  }
  delete s.hooks['git -C'];
  await s.side('finish', {}, 'housec');
  a.n = 20;
  await a.lead('trustc');
  assert.equal((await a.lead('coordinator')).do, 'final');
  fails(names);
  await assert.rejects(a.report(), /changed files are not known|git (cannot|did not)/);
  delete s.hooks['git -C'];
  assert.equal((await s.side('next')).next.do, 'final');
});

test('git that fails for one side quest: the other coordinators are woken all the same, and silent agents are named', async () => {
  // Two side quests that may both go on; the first one's next step needs an answer from git.
  const s = await timed({ quests: [{ name: 'The house', coordinator: 'housec', steps: '1, 2' }, { name: 'Trust', coordinator: 'trustc', steps: '3' }] });
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  s.commit(s.cwd, { 'other.md': 'x\n' }); // so git has to compare
  await s.add('read-9', { workspace: 'reviewer' }); // the orchestrator's own, it never says a word
  s.hooks['git -C'] = (args) => (args.includes('--name-only') ? { code: 124, stdout: '', stderr: '' } : undefined);
  await assert.rejects(s.side('next', {}, 'housec'), /git did not answer/);
  const told = () => ['housec', 'trustc'].map((name) => said(s, name, 'Your next step'));
  const [house, trust] = told(); // when their steps were new
  for (const minutes of [31, 4]) { s.later(minutes); await s.tick(); }
  assert.deepEqual(told(), [house, trust + 1]);
  assert.equal(said(s, 'coordinator', '@read-9 rests without'), 1);
  delete s.hooks['git -C'];
  await s.tick();
  assert.deepEqual(told(), [house + 1, trust + 1], 'its turn comes as soon as git answers');
});

test('a commit that is gone from git: the answer says so and what to do, and doing that helps', async () => {
  const s = await running();
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  const lists = s.lists();
  lists.files[0].commits.push('a'.repeat(40));
  writeLists(s.appHome, s.id, lists);
  const words = /the commit aaaaaaa with the newest src\/p1\/a\.js does not exist in git any more[^]*do "change" and files \["src\/p1\/a\.js"\]/;
  const says = (e) => { assert.match(e.message, words); assert.doesNotMatch(e.message, /in a moment/); return true; };
  await assert.rejects(s.side('next', {}, 'housec'), says);
  await assert.rejects(s.side('change', {}, 'housec'), says);
  await s.add('check-8', { step: '1', lane: 'checker' }, 'housec');
  await assert.rejects(a.check('check-8', '1'), says);
  await s.call('swarm_kill', { name: 'check-8', force: true }, 'housec');
  await s.side('change', { files: ['src/p1/a.js'] }, 'housec');
  const { next } = await s.side('next', {}, 'housec');
  assert.deepEqual([next.do, next.task, next.lane], ['start', '1', 'checker']);
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await a.check('check-9', '1');
});

test('recording a file as it is there: a builder\'s work that nobody merged yet stays the newest, also when a commit after it is gone', async () => {
  for (const after of [[], ['a'.repeat(40), 'b'.repeat(40)]]) {
    const s = await running();
    const a = standIns(s);
    await s.side('change', { files: ['src/p1/a.js'], step: '1' }, 'housec'); // the list has what is checked out now
    await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
    await a.build('build-1', { 'src/p1/a.js': 'x\n' });
    const lists = s.lists();
    const [here, built] = lists.files[0].commits;
    assert.equal(here, a.head());
    lists.files[0].commits.push(...after);
    writeLists(s.appHome, s.id, lists);
    await s.side('change', { files: ['src/p1/a.js'] }, 'housec');
    assert.deepEqual(s.lists().files[0].commits, [here, built], 'only what is gone is taken out');
    await assert.rejects(s.add('check-1', { step: '1', lane: 'checker' }, 'housec').then(() => a.check('check-1', '1')), /not merged into the main working tree yet/);
  }
});

test('git that fails after a change was saved: the answer says so, and an earlier builder\'s branch is never forgotten', async () => {
  const s = await running();
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  const cases = s.lists().cases.length;
  s.hooks['git -C'] = (args) => (args.includes('rev-parse') && s.lists().cases.length > cases ? { code: 124, stdout: '', stderr: '' } : undefined);
  const { next } = await s.side('case', { text: 'one more', quest: 'The house' }, 'housec');
  assert.equal(s.lists().cases.length, cases + 1);
  assert.match(next.text, /"case" is saved, so do not send it again[\s\S]*git did not answer/);
  await assert.rejects(s.side('next', {}, 'housec'), /git did not answer/);
  delete s.hooks['git -C'];
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check-9', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  s.commit(s.members()['build-1'].worktreePath, { 'src/p1/a.js': 'half a fix\n' });
  await s.call('swarm_kill', { name: 'build-1', force: true }, 'housec');
  s.hooks['git -C'] = (args) => (args.includes('--is-ancestor') ? { code: 124, stdout: '', stderr: '' } : undefined);
  await assert.rejects(s.add('build-2', { step: '1', lane: 'builder' }, 'housec'), /git did not answer/);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo');
});

test('the quota limit is reached while an agent without a lane is being started: it never gets its brief', async () => {
  const s = await running({ limit: 'agent runs: 9' });
  s.hooks['hc run'] = () => { updateRun(s.appHome, s.id, (r) => { r.runs = 9; }); };
  await assert.rejects(s.add('check-9', { workspace: 'reviewer' }), /not started: .*(quota limit|9 agent runs)/);
  assert.equal(s.members()['check-9'], undefined);
  assert.equal(s.run().pause?.quota?.why !== undefined, true);
});

// ---- The copy at close ----

test('the copy of the lists is valid JSON also when a reason holds a key and a quote', () => {
  const lists = JSON.stringify({ quests: [{ stopped: { why: 'API_KEY=abcdefgh12345678"} and so on', n: 2 } }] });
  const files = recordOf({ plan: { id: 'q', title: 'Q', createdAt: 1, council: { state: 'approved' } }, posts: [{ seq: 1, kind: 'approved', text: '' }], lists });
  const { why, n } = JSON.parse(files['side-quests.json']).quests[0].stopped;
  assert.doesNotMatch(why, /abcdefgh/);
  assert.match(why, /REDACTED/);
  assert.equal(n, 2);
});

test('closing keeps the plan the person approved; one that was changed since is kept beside it under a name that says so', async () => {
  for (const edited of [false, true]) {
    const s = await setup().approve();
    const approved = fs.readFileSync(s.planFile, 'utf8');
    if (edited) fs.writeFileSync(s.planFile, `${approved}\nnobody approved this\n`);
    const { record } = await s.call('swarm_kill', { name: 'all', force: true });
    const kept = fs.readdirSync(record.dir).filter((f) => f.startsWith('plan')).sort();
    assert.deepEqual(kept, edited ? ['plan-approved.md', 'plan-at-close.md'] : ['plan.md']);
    const text = (f) => fs.readFileSync(path.join(record.dir, f), 'utf8');
    assert.equal(text(kept[0]).trim(), approved.trim());
    if (edited) assert.match(text(kept[1]), /nobody approved this/);
  }
});

test('after a restart of the Mac the alert names who stopped and says how to start them again, with and without side quests', async () => {
  const s = await setup().approve();
  await s.add('build-2', { step: '2' });
  await s.post('build-2', 'finished'); // it stays, so the quest is watched all the time
  await s.call('swarm_read', { reader: 'coordinator' });
  await s.add('build', { step: '1' });
  s.end('build', 'stopped_by_restart');
  s.srv.touchWatchdog(s.id);
  await s.srv.runWatchdogTick();
  const alerts = () => s.posts().filter((p) => p.kind === 'stall').map((p) => p.text);
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0], /@build stopped[\s\S]*swarm_kill[\s\S]*swarm_add/);
  assert.doesNotMatch(alerts()[0], /idle|Nudge/);
  await s.post('coordinator', 'I go on without it', { kind: 'message', to: [] });
  await s.srv.runWatchdogTick();
  assert.equal(alerts().length, 1, 'said once, not after every new post');
  await s.call('swarm_kill', { name: 'build', force: true });
  await s.add('build', { step: '1' });
  s.end('build', 'exited');
  await s.call('swarm_read', { reader: 'coordinator' }); // nothing else is left to tell
  await s.srv.runWatchdogTick();
  assert.equal(alerts().length, 2, 'it was started again and is gone again');
  assert.doesNotMatch(alerts()[1], /unaddressed|unread/);
  const q = await timed();
  await q.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  q.end('build-1', 'stopped_by_restart');
  await q.tick();
  const [text] = q.posts().filter((p) => p.kind === 'stall').map((p) => p.text);
  assert.match(text, /@build-1 stopped[\s\S]*do="next"/);
  assert.doesNotMatch(text, /All workers idle|swarm_kill/);
});
