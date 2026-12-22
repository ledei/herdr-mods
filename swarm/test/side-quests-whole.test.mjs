// Whole quests with side quests, from the approval to the report, with stand-in agents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inShell, running, setup, standIns, THREE_STEPS, TWO, until } from './fake/side-run.mjs';

// ---- Whole quests, from the approval to the report ----

test('one goal: everything runs to the report, and what stopped is under "Needs you"', async () => {
  const s = await running({ quests: [...TWO, { name: 'Extra', coordinator: 'extrac', steps: '4' }], steps: [...THREE_STEPS, { id: 4 }] });
  const a = standIns(s);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /every side quest has to be finished or stopped/);
  await s.side('stop', { why: 'the service it needs is gone' }, 'extrac');
  const last = await a.all();
  assert.equal(last.coordinator.do, 'final', a.log.join('\n'));
  const text = await a.report();
  const needs = text.split('\n\n')[0];
  assert.match(needs, /^## Needs you\n[\s\S]*The side quest "Extra" is not finished: the service it needs is gone/);
  assert.match(needs, /Stopped: step 4 .*the service it needs is gone/);
  assert.equal(s.plan().stage, 'keep');
  assert.equal(s.posts().filter((p) => p.decision?.kind === 'stopped').length, 1);
});

test('separate tasks: two are delivered while the third is stuck, and a one-step task has no coordinator', async () => {
  const s = setup({ steps: [{ id: 1 }, { id: 2 }, { id: 3 }], kind: 'separate tasks', quests: [{ name: 'A', steps: '1' }, { name: 'B', steps: '2' }, { name: 'C', steps: '3' }] });
  await s.approve();
  const a = standIns(s);
  a.failing['s2.1'] = [1, 1, 1];
  const last = await a.all();
  assert.deepEqual(s.lists().quests.map((q) => [Boolean(q.locked), Boolean(q.delivered), Boolean(q.stopped)]), [[true, true, false], [false, false, true], [true, true, false]], a.log.join('\n'));
  assert.equal(s.posts().filter((p) => p.kind === 'delivered').length, 2);
  assert.equal(last.coordinator.do, 'final');
  assert.match(await a.report(), /The side quest "B" is not finished: .*still fails after 2 fix rounds/);
});

test('the orchestrator is gone: the side quests finish their own work, start the next coordinator, and a fresh one with an empty chat goes on', async () => {
  const s = await setup({ steps: THREE_STEPS, quests: TWO }).approve();
  const a = standIns(s);
  await s.add('housec');
  s.die('coordinator');
  assert.equal((await a.lead('housec')).do, 'nothing');
  assert.ok(s.members().trustc, 'the first side quest started the coordinator of the next');
  assert.equal((await a.lead('trustc')).do, 'nothing');
  assert.deepEqual(s.lists().quests.map((q) => Boolean(q.locked)), [true, true]);
  s.terminal('t50');
  const fresh = s.make('t50');
  await fresh.callTool('swarm_plan', { swarm_id: s.id, title: 'Q', coordinator_terminal: 't50' });
  const { next } = await fresh.callTool('swarm_side_quest', { swarm_id: s.id, do: 'next' });
  assert.equal(next.do, 'journey');
});

test('a change to a checked file opens its side quest again, wherever it was made, and the end waits for it', async () => {
  const s = await running();
  const a = standIns(s);
  assert.equal((await a.all()).coordinator.do, 'final');
  const ahead = s.commit(s.cwd, { 'src/p1/a.js': 'not checked out\n' });
  s.git('reset', '-q', '--hard', 'HEAD~1');
  await assert.rejects(s.call('swarm_report', { text: 'x', commit: ahead }), /src\/p1\/a\.js changed after it was checked/, 'the named commit is held against the lists, not what is checked out');
  s.commit(s.cwd, { 'src/p1/a.js': 'changed behind their back\n' });
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /src\/p1\/a\.js changed after it was checked/);
  const { recorded } = await s.side('change');
  assert.deepEqual(recorded, ['src/p1/a.js']);
  assert.deepEqual(s.lists().quests.map((q) => Boolean(q.locked)), [false, true], 'only that one');
  assert.match(s.sent('housec'), /Your next step: Start a checker/);
  assert.equal((await a.all()).coordinator.do, 'final', a.log.slice(-15).join('\n'));
  await a.report();
});

/** Steps at work now whose files are the same or one inside the other. */
const clashes = (s) => {
  const at = s.lists().tasks.filter((t) => Object.values(t.lanes).some((l) => ['starting', 'running'].includes(l.state)));
  const same = (x, y) => x.repo === y.repo && (`${x.path}/`.startsWith(`${y.path}/`) || `${y.path}/`.startsWith(`${x.path}/`));
  return at.flatMap((t, i) => at.slice(i + 1).filter((u) => t.owns.some((x) => u.owns.some((y) => same(x, y)))).map((u) => `${t.id} and ${u.id}`));
};
const atWork = (s) => s.lists().tasks.flatMap((t) => Object.values(t.lanes)).filter((l) => ['starting', 'running'].includes(l.state)).length;
/** Whoever was being started when something changed is there, or is not. */
const settled = async (s) => { await nap(400); await until(() => !Object.keys(s.run().starting).length, 'the last starts'); };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

test('4 side quests with 18 steps, all at the same time, run to the report', async () => {
  const shared = { 3: 'src/shared/', 15: 'src/shared/a/' }; // house and roads take turns
  const s = await setup({
    steps: Array.from({ length: 18 }, (_, i) => ({ id: i + 1, ...(shared[i + 1] ? { owns: shared[i + 1] } : {}), ...(i + 1 === 5 ? { after: 'Step 4' } : {}) })),
    quests: [['house', '1, 2, 3, 4, 5'], ['trust', '6, 7, 8, 9'], ['trade', '10, 11, 12, 13, 14'], ['roads', '15, 16, 17, 18']].map(([name, steps], i) => ({ name, steps, coordinator: `${name}c`, cases: ['it works', 'it still works'], ...(i === 3 ? { after: 'house' } : {}) })),
  }, { platform: 'darwin' }).approve();
  const a = standIns(s);
  a.fileOf = (task) => (shared[task] ? 'src/shared/a/both.js' : `src/p${task}/a.js`);
  const wrong = [];
  let most = 0;
  a.seen = () => { wrong.push(...clashes(s)); most = Math.max(most, atWork(s)); };
  // 13 steps are ready at the start: nobody finishes before every place is taken, so the 13th has to wait.
  a.hold = () => until(() => most >= 12, 'twelve at once', 120_000);
  const starts = () => s.started().length;
  /** Nobody new while it lasts, whoever is at work finishes, and then it goes on. */
  const during = async (what, begin, end) => {
    await begin();
    await settled(s);
    const before = starts();
    await nap(1200);
    if (starts() !== before) wrong.push(`${starts() - before} agents started while ${what}`);
    await end();
  };
  const trouble = async () => {
    await until(() => starts() > 12, 'the first agents', 120_000);
    await during('the memory was full', () => { s.free = 10; }, () => { s.free = 80; });
    await until(() => starts() > 24, 'more agents', 240_000);
    await during('the quest was paused', () => s.srv.pause(s.id, { terminal: 't77' }), () => s.srv.pause(s.id, { resume: true, terminal: 't77' }));
  };
  for (const q of s.lists().quests) await s.add(q.coordinator);
  const [last] = await Promise.all([a.together(['coordinator', 'housec', 'trustc', 'tradec', 'roadsc']), trouble()]);
  assert.equal(last.coordinator.do, 'final');
  assert.deepEqual(wrong, []);
  assert.equal(most, 12);
  const lists = s.lists();
  assert.deepEqual(lists.quests.map((q) => Boolean(q.locked)), [true, true, true, true]);
  assert.deepEqual([lists.files.length, lists.files.filter((f) => !f.check || f.check.by === f.by[0]).length], [17, 0], 'every file is there and checked by somebody else');
  assert.deepEqual(lists.cases.map((c) => [c.result, c.old]), Array(9).fill(['pass', false]));
  const text = await a.report();
  assert.match(text, /^## Needs you\n- Nothing\./);
  assert.equal(text.match(/^- step \d+ .*: VERIFIED/gm).length, 18);
});

test('the same with a process of its own for every call: three at once, a pause from the person\'s own terminal, and no orchestrator until the end', async () => {
  const s = await setup({ steps: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }], quests: [{ name: 'house', coordinator: 'housec', steps: '1, 2' }, { name: 'trust', coordinator: 'trustc', steps: '3, 4' }] }).start();
  s.processes();
  assert.equal((await s.call('swarm_propose')).ok, true);
  assert.equal((await s.cli(['approve', s.id], inShell)).ok, true);
  const a = standIns(s);
  const wrong = [];
  a.seen = () => wrong.push(...clashes(s));
  await s.add('housec');
  await s.add('trustc');
  s.die('coordinator');
  const pause = (async () => {
    await until(() => s.started().length > 3, 'the first agents', 60_000);
    assert.equal((await s.cli(['pause', s.id], inShell)).ok, true);
    await settled(s);
    const before = s.started().length;
    await nap(1500);
    assert.equal(s.started().length, before, 'nobody starts during the pause');
    assert.equal((await s.cli(['resume', s.id], inShell)).ok, true);
  })();
  await Promise.all([a.together(['housec', 'trustc']), pause]);
  assert.deepEqual(wrong, []);
  assert.deepEqual(s.lists().quests.map((q) => Boolean(q.locked)), [true, true], a.log.join('\n'));
  s.terminal('t1');
  assert.equal((await a.together(['coordinator'])).coordinator.do, 'final');
  assert.match(await a.report(), /^## Needs you\n- Nothing\./);
});
