// Quest progress follows the approved plan's steps (not one row per worker); the wrap-up card's rows and its Hide rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { appendPost, readPlan, readMembers, writeMembers } from '../lib/store.mjs';
import { assignBays, deriveProgress, questSummary, wrapUpHidden, wrapUpLines, wrapUpSeen } from '../mod/view-state.js';

const PLAN = `# Plan\n\n## Steps\n\n### Step 1: core\n- owner: core-dev\n- owns: src/core/\n- done: tests pass\n\n### 2. ui: the screens (mod)\n- owner: ui-dev\n- owns: src/ui/\n- done: screenshot ok\n`;

async function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-steps-'));
  const appHome = path.join(tmp, 'app');
  const live = new Map();
  let n = 10;
  const exec = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file === 'hc') {
      if (args[0] === 'run') {
        const a = `t${++n}`;
        live.set(a, { address: a, state: 'live', status: 'working', labels: { 'herdr-chat.chat': `c-${a}` } });
        return { code: 0, stdout: JSON.stringify({ address: a }), stderr: '' };
      }
      if (args[0] === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
      if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const srv = createServer({ appHome, exec, platform: 'darwin', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: 't1', HERDR_SWARM_NO_PANEL: '1' } });
  const planFile = path.join(tmp, 'plan.md');
  fs.writeFileSync(planFile, PLAN);
  const add = (id, name, brief, extra = {}) => srv.callTool('swarm_add', { swarm_id: id, name, provider: 'claude', workspace: 'split', allow: ['x'], brief, ...extra });
  return { tmp, appHome, srv, planFile, add, live };
}

const summaryOf = async (h, id) => {
  const snap = await h.srv.runStudioSnapshot({ swarm_id: id });
  return { sel: snap.selected, q: questSummary(snap.selected, assignBays(snap.selected).workers, ['t1']) };
};

test('a quest with a plan file lists the plan steps; workers map by step arg, STEP N, or (name); others are fix work', async () => {
  const h = await setup();
  try {
    const { swarmId: id } = await h.srv.callTool('swarm_plan', { title: 'Q', cwd: h.tmp, coordinator_terminal: 't1', plan_file: h.planFile, approval: false });
    await h.add(id, 'a', 'build the core', { step: 1 });
    await h.add(id, 'b', 'You own STEP 2 (ui) of the plan. Step 1 (core) is someone else.');
    await h.add(id, 'c', 'Follow-up to (core): tidy it.');
    const fix = await h.add(id, 'fix', 'Fix round: see step 2 and the (blocker) list.');
    assert.match(fix.warnings.join('\n'), /does no plan step.*fix work/);
    await assert.rejects(h.add(id, 'z', 'x', { step: 9 }), /step 9/i);
    assert.deepEqual(Object.keys(readPlan(h.appHome, id).tasks ?? {}), [], 'workers are not appended to plan.tasks');
    assert.equal(readMembers(h.appHome, id).members.a.step, '1');

    let { sel, q } = await summaryOf(h, id);
    assert.deepEqual(sel.planSteps.map((s) => [s.id, s.title, s.workers]), [['1', 'core', ['a', 'c']], ['2', 'ui', ['b']]]);
    assert.deepEqual(q.steps.map((s) => [s.title, s.status]), [['core', 'working'], ['ui', 'working']]);
    assert.equal(q.totalCount, 2);
    assert.deepEqual(q.extra, { label: "Fix work", total: 1, running: 1 });

    appendPost(h.appHome, id, { from: 'a', to: ['coordinator'], text: 'core in', kind: 'done' });
    ({ q } = await summaryOf(h, id));
    assert.equal(q.steps[0].status, 'working', 'c still works on step 1');

    appendPost(h.appHome, id, { from: 'c', to: ['coordinator'], text: 'tidy in', kind: 'done' });
    h.live.get(readMembers(h.appHome, id).members.b.terminal).status = 'blocked';
    ({ q } = await summaryOf(h, id));
    assert.deepEqual(q.steps.map((s) => s.status), ['done', 'blocked']);
    assert.equal(q.doneCount, 1);

    // Every step done while fix work runs: the plan is not complete yet, so no Complete quest mid fix round.
    appendPost(h.appHome, id, { from: 'b', to: ['coordinator'], text: 'ui in', kind: 'done' });
    h.live.get(readMembers(h.appHome, id).members.b.terminal).status = 'idle';
    ({ q } = await summaryOf(h, id));
    assert.deepEqual([q.doneCount, q.extra.running, q.planDone, q.complete], [2, 1, false, false]);

    // b is killed after a merged proof; fix is killed too: everything done, and the fix line says so.
    await h.srv.callTool('swarm_kill', { swarm_id: id, name: 'b' }).catch(() => {});
    await h.srv.callTool('swarm_kill', { swarm_id: id, name: 'fix' }).catch(() => {});
    ({ q } = await summaryOf(h, id));
    assert.deepEqual(q.steps.map((s) => s.status), ['done', 'done']);
    assert.deepEqual(q.extra, { label: "Fix work", total: 1, running: 0 });
    // a and c have reported, but their terminals still work: somebody is at work until they rest.
    assert.equal(q.planDone, false);
    for (const name of ['a', 'c']) h.live.get(readMembers(h.appHome, id).members[name].terminal).status = 'idle';
    ({ q } = await summaryOf(h, id));
    assert.equal(q.planDone, true);
  } finally { fs.rmSync(h.tmp, { recursive: true, force: true }); }
});

test('a quest without a plan file keeps one row per worker from plan.tasks', async () => {
  const h = await setup();
  try {
    const { swarmId: id } = await h.srv.callTool('swarm_plan', { title: 'Q', cwd: h.tmp, coordinator_terminal: 't1', approval: false });
    await h.add(id, 'a', 'build', { task: 'Build it' });
    assert.equal(readPlan(h.appHome, id).tasks.a, 'Build it');
    const { sel, q } = await summaryOf(h, id);
    assert.equal(sel.planSteps, undefined);
    assert.deepEqual(q.steps.map((s) => s.title), ['Build it']);
    assert.equal(q.extra, undefined);
  } finally { fs.rmSync(h.tmp, { recursive: true, force: true }); }
});

test('deriveProgress with plan steps: a step done only by review posts is done via review; the Keep stage is flagged', () => {
  const selected = {
    swarmId: 's', plan: { stage: 'keep', title: 'Q' },
    planSteps: [{ id: '1', title: 'core', workers: ['a'] }, { id: '2', title: 'verify', workers: ['v'] }, { id: '3', title: 'docs', workers: [] }],
    members: { a: { status: 'killed' }, v: { status: 'killed', role: 'verifier' }, f: { status: 'working' } },
    posts: [{ from: 'a', kind: 'done', text: 'in' }, { from: 'v', kind: 'review', text: 'two issues' }],
  };
  const p = deriveProgress(selected, assignBays(selected).workers);
  assert.deepEqual(p.steps.map((s) => [s.status, s.via ?? null]), [['done', null], ['done', 'review'], ['pending', null]]);
  assert.deepEqual(p.extra, { label: "Fix work", total: 1, running: 1 });
  const q = questSummary(selected, assignBays(selected).workers, []);
  assert.equal(q.keep, true);
  assert.equal(q.doneCount, 2);
  assert.equal(q.totalCount, 3);
});

test('wrapUpLines: shown once every crew member is done (stopped ones too, as before); a stopped worktree with leftover work shows it', () => {
  const sel = (members) => ({ swarmId: 's', plan: { stage: 'keep' }, members, posts: [{ from: 'a', kind: 'done', text: 'ok' }, { from: 'b', kind: 'done', text: 'ok' }] });
  const lines = (s) => wrapUpLines(s, assignBays(s).workers);
  assert.deepEqual(lines(sel({ a: { status: 'killed' }, b: { status: 'killed' } })).map((l) => [l.name, l.state]), [['a', 'no worktree'], ['b', 'no worktree']]);
  const left = lines(sel({ a: { status: 'killed', landing: { dirty: true, ahead: 0, merged: true } }, b: { status: 'killed' } }));
  assert.deepEqual(left.map((l) => [l.name, l.state, l.ok]), [['a', 'uncommitted changes', false], ['b', 'no worktree', true]]);
  assert.equal(lines(sel({ a: { status: 'working', live: { state: 'live', status: 'working' } }, b: { status: 'killed' } })), null, 'not while someone works');
});

test('wrapUpHidden: a dismissal holds until a new member joins or a landing turns dirty or unmerged', () => {
  const line = (name, ok = true) => ({ name, ok });
  const seen = wrapUpSeen([line('a'), line('b', false)]);
  assert.deepEqual(seen, { names: ['a', 'b'], unmerged: ['b'] });
  assert.equal(wrapUpHidden(null, [line('a')]), false);
  assert.equal(wrapUpHidden(seen, [line('b', false), line('a')]), true);
  assert.equal(wrapUpHidden(seen, [line('a'), line('b')]), true, 'work getting merged keeps it hidden');
  assert.equal(wrapUpHidden(seen, [line('a'), line('b', false), line('c')]), false, 'a new member brings it back');
  assert.equal(wrapUpHidden(seen, [line('a', false), line('b', false)]), false, 'a landing turning dirty brings it back');
});

const LIVE = path.join(os.homedir(), '.config/herdr-app/data/herdr-swarm/quest-approval-gate');
test('the snapshot says who reported done before the newest 120 posts, for every member, with and without plan steps', async () => {
  for (const steps of [true, false]) {
    const h = await setup();
    try {
      const { swarmId: id } = await h.srv.callTool('swarm_plan', { title: 'Q', cwd: h.tmp, coordinator_terminal: 't1', approval: false, ...(steps ? { plan_file: h.planFile } : {}) });
      for (const name of ['kind', 'words', 'busy', 'late']) await h.add(id, name, 'finished means tests pass');
      const say = (from, text, kind = 'message') => appendPost(h.appHome, id, { from, to: ['coordinator'], text, kind });
      say('kind', 'first round', 'done');
      say('kind', `second round ${'x'.repeat(500)}`, 'done');
      say('kind', 'the script is finished too');
      say('words', '@coordinator words done');
      say('words', `${'x'.repeat(300)} done`);
      say('busy', 'still reading');
      for (let i = 0; i < 125; i++) say('busy', `note ${i}`);
      say('late', 'in the window', 'done');
      const { selected } = await h.srv.runStudioSnapshot({ swarm_id: id });
      assert.equal(Boolean(selected.planSteps), steps);
      assert.deepEqual(selected.earlierDone, [
        { from: 'kind', kind: 'done', text: `second round ${'x'.repeat(500)}`.slice(0, 200) },
        { from: 'words', kind: 'message', text: '@coordinator words done' },
      ]);
      assert.equal(selected.earlierPosts, undefined, 'none of them does a plan step');
    } finally { fs.rmSync(h.tmp, { recursive: true, force: true }); }
  }
  const h = await setup();
  try {
    const { swarmId: id } = await h.srv.callTool('swarm_plan', { title: 'Q', cwd: h.tmp, coordinator_terminal: 't1', approval: false });
    await h.add(id, 'a', 'b');
    appendPost(h.appHome, id, { from: 'a', to: ['coordinator'], text: 'x', kind: 'done' });
    assert.equal('earlierDone' in (await h.srv.runStudioSnapshot({ swarm_id: id })).selected, false);
  } finally { fs.rmSync(h.tmp, { recursive: true, force: true }); }
});

test('live quest-approval-gate data: 10 plan steps, all done, fix work on one extra line', { skip: !fs.existsSync(path.join(LIVE, 'approval-plan.md')) && 'live quest folder not present' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-live-'));
  try {
    const dir = path.join(tmp, 'data/herdr-swarm/quest-approval-gate');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['plan.json', 'members.json', 'board.jsonl', 'approval-plan.md']) fs.copyFileSync(path.join(LIVE, f), path.join(dir, f));
    const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));
    plan.planFile = path.join(dir, 'approval-plan.md');
    fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
    const srv = createServer({ appHome: tmp, exec: async (c, a) => (c === 'hc' && a[0] === 'ls' ? { code: 0, stdout: '[]', stderr: '' } : { code: 127, stdout: '', stderr: '' }), watchdogMs: 0, env: { ...process.env, HERDR_SWARM_NO_PANEL: '1' } });
    const snap = await srv.runStudioSnapshot({ swarm_id: 'quest-approval-gate' });
    const q = questSummary(snap.selected, assignBays(snap.selected).workers, []);
    assert.equal(q.totalCount, 10);
    assert.deepEqual(q.steps.map((s) => s.title), ['gate-core', 'council-ui', 'quest-skill', 'quest-log', 'verifier', 'plan-docs', 'rooms', 'chat', 'panel-control', 'chat-pins']);
    assert.deepEqual(q.steps.filter((s) => s.status !== 'done').map((s) => s.title), []);
    assert.equal(q.doneCount, 10);
    assert.ok(q.extra?.total >= 6, 'fix rounds are one extra line, not steps');
    assert.equal(Boolean(q.keep), plan.stage === 'keep');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('a plain "Step N done" / "STEP N (name) finished" report counts as done; a mention of another step does not', () => {
  const sel = (text) => ({ swarmId: 's', plan: {}, planSteps: [{ id: '1', title: 'core', workers: ['a'] }], members: { a: { status: 'killed' } }, posts: [{ from: 'a', text }] });
  const status = (text) => deriveProgress(sel(text)).steps[0].status;
  assert.equal(status('@coordinator Step 3 done, commit 580a446'), 'done');
  assert.equal(status('@coordinator STEP 4 (quest-log) finished against main'), 'done');
  assert.equal(status('@coordinator STEP 8 (chat) done, committed locally'), 'done');
  assert.equal(status('@coordinator step 2 is blocked; done soon'), 'pending');
});

test('at the Keep a step a reviewer finished counts as done, so Complete quest is offered to the coordinator', () => {
  const sel = (stage) => ({ swarmId: 's', coordinatorTerminal: 't1', plan: { stage }, planSteps: [{ id: '1', title: 'core', workers: ['a'] }, { id: '2', title: 'verify', workers: ['v'] }],
    members: { a: { status: 'killed' }, v: { status: 'killed', role: 'verifier' } },
    posts: [{ from: 'a', text: '@coordinator Step 1 done' }, { from: 'v', kind: 'review', text: 'PASS' }] });
  const forge = questSummary(sel('forge'), [], ['t1']);
  const keep = questSummary(sel('keep'), [], ['t1']);
  assert.equal(forge.planDone, false);
  assert.equal(keep.planDone, true);
  assert.equal(keep.complete, true);
  assert.equal(keep.reviewPending, false);
});
