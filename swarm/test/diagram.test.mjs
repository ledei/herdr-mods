// Step 12: the drawing of who does what. `diagram <id>` makes it in <quest folder>/drawing from the plan and the agents' state.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setup, running, standIns, planText, THREE_STEPS, TWO } from './fake/side-run.mjs';
import * as decisions from '../lib/decisions.mjs';
import { drawingOf, writeDrawing, drawingLock } from '../lib/diagram.mjs';
import { layout } from '../lib/diagram/layout.mjs';
import { swarmPaths, readRun, updateRun, withSwarmLock } from '../lib/store.mjs';

// ---- The data the board is drawn from ----

/** The board's own data, as its script gets it. */
const dataIn = (html) => JSON.parse(/^ *const D = (.*);$/m.exec(html)[1]);
const boardOf = (canvas) => fs.readFileSync(path.join(canvas, 'Who.dc.html'), 'utf8');
async function drawn(s) {
  const r = await s.srv.diagram(s.id);
  return { ...dataIn(boardOf(r.canvas)), canvas: r.canvas, html: boardOf(r.canvas) };
}
const node = (d, key) => d.nodes.find((n) => n.key === key);
const agentsOf = (d) => d.nodes.filter((n) => n.kind === 'agent').map((n) => n.key).sort();
const TEAM = ['size: large', 'build (builder): claude opus high, because it builds', 'ui (builder): codex default default, because it draws', 'check (tester): claude opus high, because it tries it', 'review (reviewer): claude sonnet high, because it reads all of it', 'read (researcher): claude sonnet low, because it only reads', 'tests: @check 1, 2'];
const planWith = (agents, steps = [{ id: 1 }, { id: 2, owner: 'ui', after: 'Step 1' }]) => planText({ steps }).replace(/## Agents\n[^]*?\n\n/, `## Agents\n${agents.map((a) => `- ${a}`).join('\n').replace('- tests:', 'tests:')}\n\n`);
const quest = async (agents = TEAM, steps) => { const s = setup(); s.write(planWith(agents, steps)); return s.approve(); };

test('diagram: it makes a canvas of its own in the quest, which plays its board, and says where', async () => {
  const s = await quest();
  const r = await s.srv.diagram(s.id);
  assert.equal(r.canvas, path.join(swarmPaths(s.appHome, s.id).dir, 'drawing'));
  const canvas = JSON.parse(fs.readFileSync(path.join(r.canvas, 'canvas.json'), 'utf8'));
  assert.deepEqual([canvas.v, canvas.launch], [3, { play: 'Who.dc.html' }]);
  const board = canvas.boards['Who.dc.html'];
  assert.ok(board.w >= 1986 && board.h >= 900 && board.is_interactive, JSON.stringify(board));
  assert.match(boardOf(r.canvas), /<script src="\.\/support\.js"><\/script>/);
  const out = await s.cli(['diagram', s.id]);
  assert.deepEqual([out.code, out.ok, out.data.canvas], [0, true, r.canvas]);
});

test('diagram: one box for each line of the plan, with its steps, and the other members named in it', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  await s.add('build-2', { step: '1', role: 'builder' });
  const d = await drawn(s);
  assert.deepEqual(agentsOf(d), ['build', 'check', 'read', 'review', 'ui']);
  assert.deepEqual([node(d, 'build').members, node(d, 'build').steps], [['build', 'build-2'], ['1']]);
  assert.deepEqual([node(d, 'ui').steps, node(d, 'check').check], [['2'], ['1', '2']]);
  assert.deepEqual(d.steps.map((x) => [x.id, x.name, x.after, x.builders, x.testers]), [['1', 'part-1', [], ['build'], ['check']], ['2', 'part-2', ['1'], ['ui'], ['check']]]);
  assert.deepEqual([node(d, 'build').maker, node(d, 'build').model, node(d, 'build').effort, node(d, 'build').by], ['claude', 'opus', 'high', 'plan']);
  assert.match(node(d, 'build').reason, /it builds/);
});

test('diagram: a plan with no testers, two reviewers and no side quests is drawn with what there is', async () => {
  const s = await quest(['size: large', 'build (builder): claude opus high, because it builds', 'ui (builder): codex default default, because it draws', 'first (reviewer): claude opus high, because it reads', 'second (reviewer): agy gemini-4-neon-high high, because it reads too']);
  const d = await drawn(s);
  assert.deepEqual(agentsOf(d), ['build', 'first', 'second', 'ui']);
  assert.deepEqual(d.zones, []);
  assert.deepEqual(d.steps.map((x) => x.testers), [[], []]);
  assert.deepEqual([node(d, 'first').col, node(d, 'second').col], ['last', 'last']);
  assert.ok(!d.nodes.some((n) => n.col === 'check'));
});

test('diagram: side quests are drawn from the lists, each with its lead and its steps', async () => {
  const s = await running({ steps: THREE_STEPS, quests: TWO });
  const d = await drawn(s);
  assert.deepEqual(d.zones.map((z) => [z.name, z.lead, z.steps]), [['The house', 'housec', ['1', '2']], ['Trust', 'trustc', ['3']]]);
  assert.deepEqual([node(d, 'housec').col, node(d, 'trustc').col], ['lead', 'lead']);
});

test('diagram: each agent says whether it has not started, works, waits for an answer, rests, stopped or is done', async () => {
  const s = await quest();
  const state = async (name) => node(await drawn(s), name).state;
  assert.equal(await state('build'), 'waiting');
  await s.add('build', { step: '1' });
  s.status('build', 'working');
  assert.equal(await state('build'), 'working');
  s.status('build', 'idle');
  assert.equal(await state('build'), 'resting');
  s.status('build', 'blocked');
  assert.equal(await state('build'), 'blocked');
  s.end('build', 'exited');
  assert.equal(await state('build'), 'stopped');
  s.terminal(s.members().build.terminal);
  await s.post('build', 'built it');
  assert.equal(await state('build'), 'done');
});

test('diagram: it shows the line that counts now, who chose it, and a switch that waits', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'working');
  const { seq } = await s.make('t77').personPost(s.id, decisions.switchText([{ agent: 'build', maker: 'claude', model: 'sonnet', effort: 'low', why: 'It is faster.' }]), { terminal: 't77', to: ['coordinator'] });
  await s.call('swarm_switch', { name: 'build', provider: 'claude', model: 'sonnet', effort: 'low', person_post: seq });
  const n = node(await drawn(s), 'build');
  assert.deepEqual([n.maker, n.model, n.effort, n.by, n.post, n.why], ['claude', 'opus', 'high', 'person', seq, 'It is faster.']); // what it runs until its turn ends
  assert.deepEqual(n.waiting, [{ words: 'Sonnet · low', reason: 'turn', members: ['build'] }]);
});

test('diagram: a box says the model and effort in words, and an agy id gives its effort', async () => {
  const d = await drawn(await quest(['size: large', 'build (builder): claude opus high, because it builds', 'ui (builder): codex default default, because it draws', 'second (reviewer): agy gemini-4-neon-high high, because it reads']));
  const said = (key) => [node(d, key).modelName, node(d, key).effort];
  assert.deepEqual([said('build'), said('ui'), said('second')], [['Opus', 'high'], ['Default model', ''], ['Gemini 4 Neon', 'high']]);
});

test('diagram: who has a box, and where, when a plan names only owners or a line is not who it seems', () => {
  const line = (role) => ({ role, provider: 'claude', model: 'opus', effort: 'high', by: 'plan' });
  const drawnOf = (builders, more = {}) => drawingOf({
    planNow: { steps: [{ id: '1', after: [], builders: builders[0], testers: [] }, { id: '2', after: [], builders: builders[1], testers: [] }], lines: { build: line('builder'), spare: line('tester') }, waiting: [] },
    steps: [{ id: '1', owner: 'Build', title: 'one' }, { id: '2', owner: 'spare', title: 'two' }],
    ...more,
  });
  // A plan from before the list of who builds: the owner builds, unless the owner is one who checks.
  const old = drawnOf([[], []], { members: [{ name: 'build-2', role: 'builder', state: 'working' }], lists: { quests: [{ id: 'q1', name: 'part', coordinator: 'build' }], tasks: [{ id: '1', quest: 'q1' }] } });
  assert.deepEqual([node(old, 'build').steps, node(old, 'build').members], [['1'], ['build-2']]); // only who is there is named
  assert.deepEqual([node(old, 'spare').col, node(old, '@step-2').steps], ['check', ['2']]); // a tester with nothing to test still checks
  assert.equal(old.zones[0].lead, null, 'a coordinator who builds has no second box as lead');
  // A side quest's lead is linked to its part also when it is the only lead there is.
  const one = drawnOf([['build'], []], { planNow: { steps: [{ id: '1', after: [], builders: ['build'], testers: [] }], lines: { build: line('builder'), boss: line('coordinator') }, waiting: [] }, lists: { quests: [{ id: 'q1', name: 'part', coordinator: 'boss' }], tasks: [{ id: '1', quest: 'q1' }] } });
  assert.deepEqual([one.zones[0].lead, node(one, 'boss').col], ['boss', 'lead']);
  // Of a line's members, the one most in need of a look says how the line stands.
  const two = drawnOf([['build'], []], { members: [{ name: 'build', role: 'builder', state: 'resting' }, { name: 'build-2', role: 'builder', state: 'working' }] });
  assert.deepEqual([node(two, 'build').state, node(two, 'build').members], ['working', ['build', 'build-2']]);
  // What a step waits for, in words: a run of numbers as a range, else each of them.
  const words = (after) => {
    const d = drawingOf({ planNow: { steps: [1, 2, 3, 4, 5].map((n) => ({ id: String(n), after: n === 5 ? after : [], builders: ['build'], testers: [] })), lines: { build: line('builder') }, waiting: [] }, steps: [1, 2, 3, 4, 5].map((n) => ({ id: String(n), owner: 'build', title: `s${n}` })) });
    d.nodes.find((n) => n.key === 'build').steps = ['5'];
    d.nodes.push({ key: '@step-1', kind: 'step', steps: ['1'] });
    return layout(d, (text) => text.length * 7).edges.find((e) => e.mark).mark.text;
  };
  assert.deepEqual([words(['1', '2', '3']), words(['1', '2', '4']), words(['1', '2'])], ['AFTER 1 TO 3', 'AFTER 1, 2, 4', 'AFTER 1, 2']);
  // With that list, a step it leaves empty has no builder, whoever owns it.
  assert.deepEqual(drawnOf([[], ['build']]).steps.map((x) => x.builders), [[], ['build']]);
});

// A name that looks like code, in every place a plan can put text; a plan file may not hold "<!", what the person writes may.
const CODE = '</script><img src=x onerror="window.__hit=1"> {{ 7*7 }} </x-dc> <x-dc> & "q"';

test('diagram: a name that looks like code is only data in the board: it closes no tag and opens none', async () => {
  const s = setup();
  s.write(planWith(TEAM.map((a) => a.replace('because it builds', `because ${CODE}`))).replace('### Step 1: part-1', `### Step 1: ${CODE}`));
  await s.approve({ title: CODE });
  await s.add('build', { step: '1' });
  const why = `<!-- ${CODE}`;
  const { seq } = await s.make('t77').personPost(s.id, decisions.switchText([{ agent: 'build', maker: 'claude', model: 'sonnet', effort: 'low', why }]), { terminal: 't77', to: ['coordinator'] });
  await s.call('swarm_switch', { name: 'build', provider: 'claude', model: 'sonnet', effort: 'low', person_post: seq });
  const d = await drawn(s);
  assert.equal(node(d, 'build').why, why.replaceAll('"', "'")); // the panel's post writes plain quotes
  assert.equal(d.steps[0].name, CODE);
  for (const [tag, times] of [['</x-dc>', 1], ['</script>', 2], ['<!--', 0], ['<img', 0], ['<x-dc>', 1]]) assert.equal(d.html.split(tag).length - 1, times, tag);
});

// ---- The fix round: the drawing says truthfully who does what ----

test('diagram: a box shows what its agent runs now, also after the coordinator\'s own switch, and both when a line has two', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  await s.call('swarm_switch', { name: 'build', provider: 'codex', reason: 'quota' });
  const box = async () => node(await drawn(s), 'build');
  const runs = async () => (await box()).runs.map((r) => [r.maker, r.members]);
  assert.deepEqual([(await box()).maker, await runs()], ['codex', [['codex', ['build']]]]);
  await s.add('build-2', { step: '1' }); // starts as the approved plan says: another maker than the first one runs now
  assert.deepEqual(await runs(), [['codex', ['build']], ['claude', ['build-2']]]);
  await s.call('swarm_kill', { name: 'build-2', force: true });
  assert.deepEqual(await runs(), [['codex', ['build']]], 'one that was ended is not counted');
});

test('diagram: while a switch to another maker waits, the box says what runs now', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'working');
  const { seq } = await s.make('t77').personPost(s.id, decisions.switchText([{ agent: 'build', maker: 'codex', model: 'default', effort: 'default', why: 'x' }]), { terminal: 't77', to: ['coordinator'] });
  await s.call('swarm_switch', { name: 'build', provider: 'codex', model: 'default', effort: 'default', person_post: seq });
  const b = node(await drawn(s), 'build');
  assert.deepEqual([b.maker, b.modelName, b.waiting.map((w) => w.words)], ['claude', 'Opus', ['Codex · Default model']]);
});

test('diagram: "Done." only for somebody who was there, whatever the lists say about the steps', async () => {
  const s = setup();
  const lead = (n) => `${n} (coordinator): claude opus high, because it leads`;
  const agents = [...TEAM.filter((a) => !a.startsWith('tests')), 'last (judge): claude opus high, because it uses it', lead('housec'), lead('trustc')];
  s.write(planText({ steps: THREE_STEPS, quests: TWO }).replace(/## Agents\n[^]*?\n\n/, `## Agents\n${agents.map((a) => `- ${a}`).join('\n')}\n\n`));
  await s.approve();
  for (const q of ['housec', 'trustc']) await s.add(q);
  await standIns(s).all(() => ['housec', 'trustc']);
  const d = await drawn(s);
  assert.deepEqual(['review', 'last'].map((k) => node(d, k).state), ['waiting', 'waiting']);
});

test('diagram: one that had finished and was ended is done, one ended before that is not running', async () => {
  const s = await quest();
  const state = async (name) => node(await drawn(s), name).state;
  await s.add('build', { step: '1' });
  await s.add('ui', { step: '2' });
  await s.post('build', 'built it');
  await s.call('swarm_kill', { name: 'build', force: true });
  await s.call('swarm_kill', { name: 'ui', force: true });
  assert.deepEqual([await state('build'), await state('ui')], ['done', 'stopped']);
  // Another takes the place of the one that was ended, on its step, and finishes.
  await s.add('ui-2', { step: '2' });
  await s.post('ui-2', 'drawn');
  await s.call('swarm_kill', { name: 'ui-2', force: true });
  assert.equal(await state('ui'), 'done');
});

test('diagram: a box whose agents were all ended says what they ran last, by their own names', async () => {
  const box = async (s) => { const b = node(await drawn(s), 'build'); return [b.state, b.maker, b.members, b.runs.map((r) => [r.maker, r.members])]; };
  const codex = async (s, name) => { await s.call('swarm_switch', { name, provider: 'codex', reason: 'quota' }); await s.post(name, 'built it'); await s.call('swarm_kill', { name, force: true }); };
  const s = await quest();
  await s.add('build', { step: '1' });
  await codex(s, 'build'); // switched from Claude, finished, ended
  assert.deepEqual(await box(s), ['done', 'codex', ['build'], [['codex', ['build']]]]);
  // The one that was ended unfinished was replaced: the box names the one that finished.
  const t = await quest();
  await t.add('build', { step: '1' });
  await t.call('swarm_kill', { name: 'build', force: true });
  await t.add('build-2', { step: '1' });
  await codex(t, 'build-2');
  assert.deepEqual(await box(t), ['done', 'codex', ['build-2'], [['codex', ['build-2']]]]);
});

test('diagram: of the ended agents of a line, the box names the newest finished one for each step, else the newest', () => {
  const ended = (name, provider, step, brief, state = 'done') => ({ name, role: 'builder', provider, model: 'default', effort: 'default', state, ended: true, step, brief });
  const line = { role: 'builder', provider: 'claude', model: 'opus', effort: 'high', by: 'plan' };
  const named = (...members) => node(drawingOf({ planNow: { steps: [], lines: { build: line }, waiting: [] }, members }), 'build').runs.map((r) => [r.maker, r.members]);
  assert.deepEqual(named(), [['claude', ['build']]], "nobody of the line ever started: the plan's line");
  // Listed newest first: the brief says which is newer. build-4 did not finish, so it does not stand for step 1.
  assert.deepEqual(named(ended('build-4', 'claude', '1', 4, 'stopped'), ended('build-3', 'agy', '2', 3), ended('build-2', 'codex', '1', 2), ended('build', 'claude', '1', 1)), [['codex', ['build-2']], ['agy', ['build-3']]]);
  assert.deepEqual(named(ended('build-2', 'codex', '1', 2, 'stopped'), ended('build', 'agy', '1', 1, 'stopped')), [['codex', ['build-2']]], 'none had finished');
});

test('diagram: one that had finished and was ended is done before the approval too', async () => {
  const s = setup();
  s.write(planWith(TEAM));
  await s.start(); // planned, and not approved yet
  await s.add('read', { workspace: 'reviewer' });
  await s.post('read', 'read all of it');
  await s.call('swarm_kill', { name: 'read', force: true });
  assert.equal(node(await drawn(s), 'read').state, 'done');
});

test('diagram: an agent whose chat came back in another terminal is found there', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  const { chatId } = s.members().build;
  s.end('build', 'exited');
  s.terminal('t900', { status: 'working', cwd: s.cwd, labels: { 'herdr-chat.chat': chatId } });
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, `${chatId}.json`), JSON.stringify({ chat: chatId, terminal: 't900', cwd: s.cwd, startedAt: 1 }));
  assert.equal(node(await drawn(s), 'build').state, 'working');
});

test('diagram: a look that hc answers late does not put an older drawing over a newer one, and only one process writes at a time', async () => {
  const s = await quest();
  const { canvas } = await s.srv.diagram(s.id);
  const state = () => node(dataIn(boardOf(canvas)), 'build').state;
  let hold, there, slow = true;
  const held = new Promise((r) => { hold = r; }), reached = new Promise((r) => { there = r; });
  s.hooks['hc ls'] = async () => { if (slow) { slow = false; there(); await held; } return null; };
  const old = s.srv.diagram(s.id);
  await reached;
  await s.add('build', { step: '1' });
  const newer = state();
  hold();
  await old;
  assert.equal(state(), newer);
  // Another process waits for the one that is writing; a post does not wait for its lock.
  const cli = () => spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'herdr-swarm.mjs'), 'diagram', s.id], { env: { ...s.env, HC_TERMINAL_ID: 't1' }, encoding: 'utf8', timeout: 30_000 });
  const second = withSwarmLock(s.appHome, drawingLock(s.id), cli);
  assert.notEqual(second.status, 0);
  assert.match(`${second.stdout}${second.stderr}`, /busy/);
  assert.equal(cli().status, 0);
});

test('diagram: an agent that posted that it is blocked waits for an answer until it gets one', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'idle');
  const state = async () => node(await drawn(s), 'build').state;
  await s.post('build', 'I cannot go on: which database?', { kind: 'blocked' });
  assert.equal(await state(), 'blocked');
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'the first one' });
  assert.equal(await state(), 'resting');
});

test('diagram: a canvas.json that cannot be read is put aside, never written over', async () => {
  const s = await quest();
  const { canvas } = await s.srv.diagram(s.id);
  const file = path.join(canvas, 'canvas.json');
  const half = JSON.stringify({ v: 3, boards: { 'Mine.dc.html': { x: 3000, y: 0, w: 400, h: 400 } } }).slice(0, -10);
  fs.writeFileSync(file, half);
  await s.add('build', { step: '1' });
  const aside = fs.readdirSync(canvas).filter((f) => f.startsWith('canvas.json.broken-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(canvas, aside[0]), 'utf8'), half);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).boards['Who.dc.html']);
});

test('diagram: one that works again after its done post is working', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  await s.post('build', 'built it');
  s.status('build', 'working');
  assert.equal(node(await drawn(s), 'build').state, 'working');
});

test('diagram: a board that has to grow leaves the boards the person added in canvas.json', async () => {
  const s = await quest();
  const { canvas } = await s.srv.diagram(s.id);
  const file = path.join(canvas, 'canvas.json');
  const had = JSON.parse(fs.readFileSync(file, 'utf8'));
  const mine = { x: 3000, y: 0, w: 400, h: 400, title: 'mine' };
  had.boards['Who.dc.html'].h = 900;
  had.boards['Mine.dc.html'] = mine;
  fs.writeFileSync(file, JSON.stringify(had));
  await s.srv.diagram(s.id);
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(now.boards['Who.dc.html'].h > 900, 'it grew');
  assert.deepEqual(now.boards['Mine.dc.html'], mine);
});

test('diagram: a command that fails still makes the drawing anew', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'idle');
  const { canvas } = await s.srv.diagram(s.id);
  s.status('build', 'working'); // no tool command says so
  await assert.rejects(s.call('swarm_switch', { name: 'nobody', provider: 'codex' }));
  assert.equal(node(dataIn(boardOf(canvas)), 'build').state, 'working');
});

// ---- When it is made again ----

test('diagram: it is made again when an agent changes, only once it was asked for, and not when nothing changed', async () => {
  const s = await quest();
  const dir = path.join(swarmPaths(s.appHome, s.id).dir, 'drawing');
  await s.add('build', { step: '1' });
  assert.ok(!fs.existsSync(dir), 'nobody has asked for a drawing');
  await s.srv.diagram(s.id);
  const state = () => node(dataIn(boardOf(dir)), 'build').state;
  s.status('build', 'working');
  await s.add('ui', { step: '2' });
  assert.equal(state(), 'working', 'after a start');
  s.status('build', 'idle');
  await s.post('build', 'built it');
  assert.equal(state(), 'done', 'after a post');
  const at = fs.statSync(path.join(dir, 'Who.dc.html')).mtimeMs;
  await s.srv.diagram(s.id);
  assert.equal(fs.statSync(path.join(dir, 'Who.dc.html')).mtimeMs, at, 'nothing changed, so nothing was written');
  await s.call('swarm_kill', { name: 'build' });
  assert.equal(state(), 'done', 'ended after it had finished');
});

test('diagram: a switch that waits is drawn when the tool carries it out, and nothing is drawn anew just because it looks', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'working');
  const { seq } = await s.make('t77').personPost(s.id, decisions.switchText([{ agent: 'build', maker: 'claude', model: 'sonnet', effort: 'low', why: 'faster' }]), { terminal: 't77', to: ['coordinator'] });
  await s.call('swarm_switch', { name: 'build', provider: 'claude', model: 'sonnet', effort: 'low', person_post: seq });
  const { canvas } = await s.srv.diagram(s.id);
  const box = () => node(dataIn(boardOf(canvas)), 'build');
  await s.srv.tick();
  assert.deepEqual([box().state, Boolean(box().waiting)], ['working', true]);
  s.status('build', 'idle'); // its turn ended: no tool command says so
  await s.srv.tick();
  assert.deepEqual([box().model, box().state, box().waiting], ['sonnet', 'resting', undefined]);
});

test('diagram: a wake that the tool deals with by itself makes the drawing anew', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'idle');
  const { canvas } = await s.srv.diagram(s.id);
  const state = () => node(dataIn(boardOf(canvas)), 'build').state;
  updateRun(s.appHome, s.id, (r) => { r.wakes = [{ post: 1, step: '9', lane: 'build' }]; }); // for a step no list holds: done with at the next look
  s.status('build', 'working'); // no tool command says so
  assert.equal(state(), 'resting');
  await s.srv.tick();
  assert.deepEqual([state(), readRun(s.appHome, s.id).wakes], ['working', []]);
});

test('diagram: a drawing that cannot be written stops no start, switch or end', async () => {
  const s = await quest();
  await s.srv.diagram(s.id);
  const board = path.join(swarmPaths(s.appHome, s.id).dir, 'drawing', 'Who.dc.html');
  fs.rmSync(board);
  fs.mkdirSync(path.join(board, 'in-the-way'), { recursive: true }); // nothing can be written there
  await assert.rejects(s.srv.diagram(s.id));
  await s.add('build', { step: '1' });
  await s.call('swarm_switch', { name: 'build', provider: 'claude', model: 'sonnet', reason: 'faster' });
  await s.post('build', 'built it');
  await s.call('swarm_kill', { name: 'build' });
  assert.equal(s.posts().filter((p) => p.from === 'build').length, 1);
});

test('diagram: a plan that cannot be read now is said in the drawing', async () => {
  const s = setup();
  await s.start();
  fs.rmSync(s.planFile);
  const d = await drawn(s);
  assert.ok(typeof d.error === 'string' && d.error.length > 0, JSON.stringify(d.error));
});

// ---- The explore controller of diagram-design ----

test('diagram: the explore controller and its licence are copies, word for word', () => {
  const at = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'diagram', f));
  const sha = (f) => createHash('sha256').update(at(f)).digest('hex');
  assert.equal(sha('explore.js'), 'c14bb99983d8c74564c4102e371de555621d0475cd7d3843393a89e45a626757');
  assert.equal(sha('LICENSE'), 'bb7e12e91fecef43024111123ff784cec6c485585561d8b552557c0173b3ed29');
});

// ---- In a browser: the board in Atelier's own runtime, measured ----

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const RUNTIME = process.env.ATELIER_RUNTIME || path.join(os.homedir(), '.config/herdr-app/atelier/vendor/runtime/support.js');
let shared = null; // one Chrome and one page for every test here
after(async () => { await (await shared)?.close(); });

/** A headless Chrome with one page, and a server of its own for the canvases: { open, ev, send, listeners, errors, close }. */
async function browser() {
  assert.ok(fs.existsSync(CHROME), `No Chrome at ${CHROME}, so nothing was measured. Set CHROME.`);
  assert.ok(fs.existsSync(RUNTIME), `No Atelier runtime at ${RUNTIME}, so nothing was measured. Set ATELIER_RUNTIME.`);
  const canvases = [];
  const server = http.createServer((req, res) => {
    const [, n, file] = /^\/(\d+)\/(Who\.dc\.html|support\.js)$/.exec(req.url) ?? [];
    if (!file) return res.writeHead(404).end();
    res.setHeader('content-type', file === 'support.js' ? 'text/javascript' : 'text/html; charset=utf-8');
    res.end(fs.readFileSync(file === 'support.js' ? RUNTIME : path.join(canvases[n], file)));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'who-chrome-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--use-mock-keychain', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  const close = async () => {
    server.closeAllConnections();
    server.close();
    if (chrome.exitCode === null && chrome.signalCode === null) { chrome.kill(); await once(chrome, 'exit'); }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let port;
  for (let i = 0; i < 400 && !port; i++) { await sleep(50); try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {} }
  if (!port) { await close(); assert.fail('Chrome did not start, so nothing was measured.'); }
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok) => { ws.onopen = ok; });
  let id = 0;
  const waits = new Map(), errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) return waits.get(m.id)?.(m);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  const send = (method, params = {}) => new Promise((ok, no) => { const n = ++id; waits.set(n, (m) => { waits.delete(n); if (m.error) no(new Error(m.error.message)); else ok(m.result); }); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');

  /** Opens the drawing of a canvas folder at the size canvas.json gives its board, with or without Google's fonts. */
  async function open(dir, { fonts = true } = {}) {
    const { w, h } = JSON.parse(fs.readFileSync(path.join(dir, 'canvas.json'), 'utf8')).boards['Who.dc.html'];
    errors.length = 0;
    await send('Network.setBlockedURLs', { urls: fonts ? [] : ['*fonts.googleapis.com*', '*fonts.gstatic.com*'] });
    await send('Network.setCacheDisabled', { cacheDisabled: !fonts });
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    canvases.push(dir);
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/${canvases.length - 1}/Who.dc.html` });
    const drawnNow = `location.pathname.startsWith('/${canvases.length - 1}/') && document.querySelector('[data-who]')?.whoRun >= 1 && !!document.querySelector('g[data-node]')`;
    for (let i = 0; !(await ev(drawnNow).catch(() => false)); i++) {
      assert.ok(i < 300, `The board did not draw. Its runtime loads React from the web. ${errors.join(' | ')}`);
      await sleep(100);
    }
    await ev('document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 250)))'); // and drawn again with its fonts
    if (fonts) assert.ok(await ev(`[...document.fonts].some((f) => f.family.includes('Geist') && f.status === 'loaded')`), 'Geist did not load, so the measure with the web font did not happen');
    else assert.ok(await ev(`![...document.fonts].some((f) => f.status === 'loaded')`), 'a web font loaded although it was blocked');
    return { w, h };
  }
  const listeners = async (selector) => {
    const { result } = await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
    return (await send('DOMDebugger.getEventListeners', { objectId: result.objectId })).listeners.map((l) => l.type).sort().join(',');
  };
  return { open, ev, send, listeners, errors, close };
}
const chrome = () => (shared ??= browser());

/** Runs in the page: everything that leaves its place. An empty list is a drawing that is all right. */
function problems() {
  const out = [];
  const inside = (a, b, more = 0.5) => a.x >= b.x - more && a.y >= b.y - more && a.x + a.width <= b.x + b.width + more && a.y + a.height <= b.y + b.height + more;
  const over = (a, b) => a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
  // A picture is cut to its own square, whatever its drawing reaches: that square is what is seen.
  const seen = (el) => (el.tagName === 'use' ? Object.fromEntries(['x', 'y', 'width', 'height'].map((k) => [k, Number(el.getAttribute(k))])) : el.getBBox());
  const svg = document.querySelector('svg.graph');
  const boxes = [...svg.querySelectorAll('g[data-node]')].map((g) => ({ g, key: g.dataset.node, r: g.querySelector('.node-box').getBBox() }));
  for (const { g, key, r } of boxes) {
    for (const el of g.querySelectorAll('text, use')) if (!inside(seen(el), r)) out.push(`text leaves box ${key}: ${el.textContent || el.getAttribute('href')}`);
    const texts = [...g.querySelectorAll('text, use')];
    for (const [i, a] of texts.entries()) for (const b of texts.slice(i + 1)) if (over(seen(a), seen(b)) && (a.tagName === 'use' || b.tagName === 'use')) out.push(`the picture lies on words in ${key}: ${a.textContent}${b.textContent}`);
  }
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) if (over(a.r, b.r)) out.push(`boxes overlap: ${a.key} and ${b.key}`);
  for (const path of svg.querySelectorAll('g[data-from] path:not(.under)')) {
    const length = path.getTotalLength(), { from, to } = path.parentNode.dataset;
    for (let at = 0; at <= length; at += 3) {
      const { x, y } = path.getPointAtLength(at);
      const hit = boxes.find(({ r }) => x > r.x + 1 && x < r.x + r.width - 1 && y > r.y + 1 && y < r.y + r.height - 1);
      if (hit) { out.push(`line ${from} > ${to} runs behind ${hit.key}`); break; }
    }
  }
  const whole = { x: 0, y: 0, width: svg.viewBox.baseVal.width, height: svg.viewBox.baseVal.height };
  const zones = [...svg.querySelectorAll('rect.zone')].map((z) => z.getBBox());
  for (const t of svg.querySelectorAll('text')) if (!inside(t.getBBox(), whole)) out.push(`text leaves the picture: ${t.textContent}`);
  for (const t of svg.querySelectorAll('text.zt')) if (!zones.some((z) => inside(t.getBBox(), z))) out.push(`text leaves its zone: ${t.textContent}`);
  for (const t of svg.querySelectorAll('text.edge-label, text.eye, text.zt')) {
    if (t.matches('.edge-label') && !inside(t.getBBox(), t.previousElementSibling.getBBox(), 1)) out.push(`text leaves its label: ${t.textContent}`);
    const hit = boxes.find((b) => over(t.getBBox(), b.r));
    if (hit) out.push(`words "${t.textContent}" lie on ${hit.key}`);
  }
  // The page's own words: each line of text inside the element that holds it, and inside the page.
  const walk = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
  for (let text = walk.nextNode(); text; text = walk.nextNode()) {
    const holder = text.parentElement;
    if (holder.closest('svg') || !text.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    const box = holder.getBoundingClientRect();
    for (const line of range.getClientRects()) if (line.left < box.left - 1 || line.right > box.right + 1 || line.right > innerWidth) out.push(`text leaves ${holder.tagName}: ${text.textContent.slice(0, 60)}`);
  }
  // Nothing to scroll: the whole page is inside the board, and no part of it scrolls or cuts.
  const bottom = Math.max(document.querySelector('main').getBoundingClientRect().bottom, document.documentElement.scrollHeight);
  if (bottom > innerHeight) out.push(`does not fit: ${Math.ceil(bottom)} in ${innerHeight}`);
  if (document.documentElement.scrollWidth > innerWidth) out.push(`does not fit across: ${document.documentElement.scrollWidth} in ${innerWidth}`);
  for (const el of document.querySelectorAll('main, main *')) {
    if (el.closest('svg') || !el.clientWidth) continue;
    const { overflowX, overflowY } = getComputedStyle(el);
    if ((overflowX !== 'visible' && el.scrollWidth > el.clientWidth) || (overflowY !== 'visible' && el.scrollHeight > el.clientHeight)) out.push(`scrolls or cuts: ${el.tagName}.${el.className}`);
  }
  return [...new Set(out)];
}
const measure = (page) => page.ev(`(${problems})()`);

/** A made-up quest, as drawingOf() gets it. Nothing here is from a real one. */
function facts({ steps = 1, quests = 0, leads = true, makers = 1, long = false, testers = true, also = 1, code = '' }) {
  const stretch = (text) => (long ? `${text}-${'w'.repeat(24)}`.slice(0, 24) : text);
  const models = [['claude', 'opus', 'high'], ['codex', long ? 'a-model-with-a-very-long-name-of-its-own-and-no-space-at-all' : 'default', 'default'], ['agy', 'gemini-pro-orchestrator-high', 'high']];
  const lines = {}, members = [], waiting = [];
  let n = 0;
  const add = (name, role, more = {}) => {
    const key = stretch(name), [provider, model, effort] = models[n++ % makers];
    lines[key] = { role, provider, model, effort, by: 'plan', ...more };
    return key;
  };
  const ids = Array.from({ length: steps }, (_, i) => String(i + 1));
  const testerNames = testers ? [add('test-a', 'tester'), add('test-b', 'tester')] : [];
  const planned = ids.map((id, i) => ({ id, after: i % 4 === 3 ? [String(i - 2), String(i - 1), String(i)] : i % 3 === 1 ? [String(i)] : [], builders: [add(`build-${id}`, 'builder')], testers: testers ? [testerNames[i % 2]] : [] }));
  const titles = ids.map((id) => ({ id, owner: '', title: long ? `${code} Step ${id}: everything a person could want from this part, and ${'unbrokenword'.repeat(6)}` : `Part ${id} of the thing ${code}` }));
  const zones = Array.from({ length: quests }, (_, q) => ({ id: `q${q + 1}`, name: `${code} ${long ? `A side quest with a very long name ${'N'.repeat(60)}` : `Side quest ${q + 1}`}`, coordinator: leads ? (q === 2 ? stretch('lead-1') : add(`lead-${q + 1}`, 'coordinator')) : null }));
  for (const name of ['prover', 'reviewer', 'challenger-a', 'challenger-b', 'judge']) add(name, name.replace(/-.$/, ''));
  if (!testers) add('reviewer-2', 'reviewer');
  add('read', 'researcher');
  for (let i = 0; i < also; i++) add(`designer-${i + 1}`, 'designer');
  const first = stretch('build-1');
  lines[first] = { ...lines[first], by: 'person', post: 12, why: `${code} ${'It is faster and it has done well before. '.repeat(5)}`.slice(0, 200) };
  waiting.push({ name: first, line: first, to: { provider: 'codex', model: 'default', effort: 'default' }, reason: 'turn' });
  members.push({ name: first, role: 'builder', state: 'working' }, { name: stretch('prover'), role: 'prover', state: 'blocked' });
  return {
    planNow: { steps: planned, lines, waiting },
    reasons: Object.fromEntries(Object.keys(lines).map((k) => [k, `because ${long ? 'it has to be read with care, since many things can happen at once. '.repeat(3) : 'it fits the work'}`])),
    steps: titles,
    members,
    lists: quests ? { quests: zones, tasks: ids.slice(0, steps > 3 ? steps - 2 : steps).map((id, i) => ({ id, quest: `q${(i % quests) + 1}` })) } : null,
    coordinator: { provider: 'claude' },
  };
}
function canvasOf(what, change = (f) => f) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'who-canvas-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return writeDrawing(dir, drawingOf(change(facts(what))));
}

const SHAPES = {
  'one step, one maker, no side quest': { steps: 1 },
  'ten steps, two side quests, two makers': { steps: 10, quests: 2, makers: 2 },
  'fifteen steps, longest names, no side quest, one maker': { steps: 15, long: true },
  'fifteen steps, longest names, three side quests with one lead twice, three makers, nine others': { steps: 15, quests: 3, makers: 3, long: true, also: 9 },
  'ten steps with no testers, two reviewers, side quests without a lead': { steps: 10, quests: 2, leads: false, testers: false, makers: 3 },
};

test('diagram in Chrome: each measure can fail', { timeout: 180_000 }, async () => {
  const page = await chrome();
  const dir = canvasOf({ steps: 4, quests: 1 });
  const plants = {
    'text leaves box': `document.querySelector('g[data-node] text.who').textContent = 'W'.repeat(80)`,
    'the picture lies on words': `document.querySelector('g[data-node] use').setAttribute('x', document.querySelector('g[data-node] use').closest('g').querySelector('text').getAttribute('x'))`,
    'boxes overlap': `{ const [a, b] = document.querySelectorAll('g[data-node] .node-box'); for (const k of ['x', 'y', 'width', 'height']) b.setAttribute(k, a.getAttribute(k)); }`,
    'runs behind': `{ const p = document.querySelector('g[data-from] path:not(.under)'), at = p.getPointAtLength(p.getTotalLength() / 2); const r = [...document.querySelectorAll('g[data-node] .node-box')].at(-1); r.setAttribute('x', at.x - 20); r.setAttribute('y', at.y - 20); r.setAttribute('width', 40); r.setAttribute('height', 40); }`,
    'text leaves its label': `document.querySelector('text.edge-label').textContent += ' AND MUCH MORE THAN ITS LABEL HOLDS'`,
    'text leaves its zone': `document.querySelector('text.zt').textContent = 'Z'.repeat(90)`,
    'text leaves DT': `{ const dt = document.querySelector('dt'); dt.style.whiteSpace = 'nowrap'; dt.textContent = 'W'.repeat(200); }`,
    'does not fit': `document.querySelector('main').append(Object.assign(document.createElement('div'), { style: 'height: 6000px' }))`,
    'scrolls or cuts': `document.querySelector('.map').append(Object.assign(document.createElement('div'), { style: 'width: 4000px; height: 1px' }))`,
  };
  for (const [said, plant] of Object.entries(plants)) {
    await page.open(dir);
    assert.deepEqual(await measure(page), [], `before: ${said}`);
    await page.ev(plant);
    const found = await measure(page);
    assert.ok(found.some((p) => p.includes(said)), `${said}: ${JSON.stringify(found)}`);
  }
});

for (const [shape, what] of Object.entries(SHAPES)) {
  for (const fonts of [true, false]) {
    test(`diagram in Chrome, ${fonts ? 'with' : 'without'} the web font: nothing leaves its place: ${shape}`, { timeout: 180_000 }, async () => {
      const page = await chrome();
      const { h } = await page.open(canvasOf(what), { fonts });
      assert.deepEqual(await measure(page), []);
      // The longest "why" pressed: the line under the arrows grows, and the page still fits.
      await page.ev(`{ const longest = [...document.querySelectorAll('[data-detail]')].sort((a, b) => b.textContent.length - a.textContent.length)[0].dataset.detail; [...document.querySelectorAll('g[data-node]')].find((g) => g.dataset.node === longest).dispatchEvent(new MouseEvent('click', { bubbles: true })); }`);
      assert.deepEqual(await measure(page), [], 'with a box pressed');
      const used = await page.ev(`document.querySelector('main').getBoundingClientRect().bottom`);
      console.log(`height ${shape}: board ${h}, page ${Math.round(used)}`);
      assert.ok(used > h * 0.6, `the board is ${h} high and only ${Math.round(used)} of it is used`);
      assert.deepEqual(page.errors, []);
    });
  }
}

test('diagram in Chrome: a name that looks like code is text on the screen, and nothing of it runs', { timeout: 180_000 }, async () => {
  const s = setup();
  s.write(planWith(TEAM.map((a) => a.replace('because it builds', `because ${CODE}`))).replace('### Step 1: part-1', `### Step 1: ${CODE}`));
  await s.approve({ title: CODE });
  const { canvas } = await s.srv.diagram(s.id);
  const page = await chrome();
  await page.open(canvas);
  const seen = await page.ev(`({ words: document.querySelector('main').textContent, detail: document.querySelector('[data-detail="build"] dd').textContent, imgs: document.querySelectorAll('img').length, hit: window.__hit ?? null, hosts: document.querySelectorAll('[data-who]').length })`);
  assert.ok(seen.words.includes(CODE), seen.words.slice(0, 400));
  assert.ok(seen.detail.includes(CODE.replace(/[`*@]/g, '')), seen.detail); // the plan's lines lose stars, back-ticks and @
  assert.deepEqual([seen.imgs, seen.hit, seen.hosts, page.errors], [0, null, 1, []]);
});

test('diagram in Chrome: the box and its words say how each agent stands, what waits and who chose', { timeout: 180_000 }, async () => {
  const page = await chrome();
  await page.open(canvasOf({ steps: 4 }, (f) => {
    f.members.push({ name: 'build-2', role: 'builder', state: 'resting' }, { name: 'build-3', role: 'builder', state: 'done' }, { name: 'build-4', role: 'builder', state: 'stopped' });
    return f;
  }));
  const seen = await page.ev(`({ rows: [...document.querySelectorAll('g[data-node] text.wait')].map((t) => t.closest('g').dataset.node + ': ' + t.textContent).join(' | '), said: Object.fromEntries([...document.querySelectorAll('[data-detail]')].map((r) => [r.dataset.detail, r.querySelector('dd').textContent])) })`);
  assert.match(seen.rows, /^build-1: Waits to switch to Codex/);
  assert.match(seen.said['build-1'], /^Working now\..* Waits to switch to Codex · Default model when its turn ends\. You asked for this\. Your reason: +It is faster/);
  assert.doesNotMatch(seen.said['build-1'], /Because it fits/); // the plan's reason is for the plan's choice
  assert.match(seen.said['build-2'], /^Resting\..* Because it fits the work\./);
  assert.match(seen.said['build-3'], /^Done\./);
  assert.match(seen.said['build-4'], /^Its chat is not running now\./);
  assert.match(seen.said.prover, /^Waits for an answer\./);
  assert.match(seen.said.judge, /^Not started yet\./);
  assert.deepEqual(await measure(page), []);
});

test('diagram in Chrome: "<!--" and the rest is text in a step, a side quest and a reason', { timeout: 180_000 }, async () => {
  const page = await chrome();
  const code = `<!-- ${CODE}`;
  await page.open(canvasOf({ steps: 2, quests: 1, code }, (f) => { f.reasons['build-2'] = code; return f; }));
  const seen = await page.ev(`({ step: document.querySelector('[data-detail="build-2"] dt').textContent, reason: document.querySelector('[data-detail="build-2"] dd').textContent, zone: [...document.querySelectorAll('text.zt')].map((t) => t.textContent).join(' '), imgs: document.querySelectorAll('img').length, hit: window.__hit ?? null })`);
  assert.ok(seen.step.includes(code), seen.step);
  assert.ok(seen.reason.includes(code), seen.reason);
  assert.ok(seen.zone.replaceAll(' ', '').includes(code.replaceAll(' ', '')), seen.zone);
  assert.deepEqual([seen.imgs, seen.hit, page.errors], [0, null, []]);
  assert.deepEqual(await measure(page), []);
});

test('diagram in Chrome: a plan that cannot be read is said on the board, with what there is', { timeout: 180_000 }, async () => {
  const page = await chrome();
  await page.open(canvasOf({ steps: 2 }, (f) => ({ ...f, planNow: { error: `The plan file is not there. ${'x'.repeat(300)}` } })));
  assert.match(await page.ev(`document.querySelector('.error').textContent`), /^The plan could not be read now: The plan file is not there\./);
  assert.ok((await page.ev(`document.querySelectorAll('g[data-node]').length`)) >= 3, 'you, the coordinator and the report are still there');
  assert.deepEqual([await measure(page), page.errors], [[], []]);
});

test('diagram in Chrome: the last column and the details read as on the approved board', { timeout: 180_000 }, async () => {
  const page = await chrome();
  await page.open(canvasOf({ steps: 4 }, (f) => {
    f.planNow.lines['challenger-b'] = { role: 'challenger', provider: 'agy', model: 'gemini-4-hydrogen', effort: 'xhigh', by: 'plan' };
    f.reasons['test-a'] = 'It tests steps 1 and 3.';
    return f;
  }));
  const seen = await page.ev(`({
    model: [...document.querySelectorAll('g[data-node="challenger-b"] .purpose')].map((t) => t.textContent),
    yours: [...document.querySelectorAll('g[data-node][data-role="you"]')].map((g) => g.dataset.node).sort(),
    numbers: [1, 2, 3, 4].map((n) => document.querySelector('g[data-node="build-' + n + '"] .num')?.textContent),
    named: document.querySelector('[data-detail="test-a"] dd').textContent,
    unnamed: document.querySelector('[data-detail="test-b"] dd').textContent,
  })`);
  assert.deepEqual(seen.model, ['Gemini 4 Hydrogen · xhigh'], 'the model stands on one line beside the logo');
  assert.deepEqual(seen.yours, ['@end', '@you'], 'your two boxes are outlined, and no agent is');
  assert.deepEqual(seen.numbers, ['1', '2', '3', '4'], 'each box that builds says which step');
  assert.equal(seen.named.match(/steps 1 and 3/g).length, 1, seen.named);
  assert.match(seen.unnamed, /Checks steps 2 and 4\./, 'a reason that does not name the steps leaves them to be said');
  assert.deepEqual([await measure(page), page.errors], [[], []]);
});

test('diagram in Chrome: a line with two makers says both, the top counts each agent, and an ended one is not counted', { timeout: 180_000 }, async () => {
  const page = await chrome();
  const two = (more) => canvasOf({ steps: 2 }, (f) => {
    f.planNow.waiting = [{ name: 'build-1-2', line: 'build-1', to: { provider: 'agy', model: 'default', effort: 'default' }, reason: 'turn' }];
    f.members = [{ name: 'build-1', role: 'builder', provider: 'claude', model: 'opus', effort: 'high', state: 'working' }, { name: 'build-1-2', role: 'builder', provider: 'codex', model: null, state: 'working' }, ...more];
    return f;
  });
  const seen = async () => page.ev(`({
    who: [...document.querySelectorAll('g[data-node="build-1"] .who, g[data-node="build-1"] .purpose, g[data-node="build-1"] .wait')].map((t) => t.textContent),
    logos: [...document.querySelectorAll('g[data-node="build-1"] use')].map((u) => u.getAttribute('href')),
    top: document.querySelector('.models').textContent,
    says: document.querySelector('[data-detail="build-1"] dd').textContent,
  })`);
  await page.open(two([]));
  const both = await seen();
  assert.deepEqual(both.who, ['Claude · build-1', 'Opus · high', 'Codex · build-1-2', 'Default model', 'build-1-2 waits to switch to Antigravity ·', 'Default model']);
  assert.deepEqual(both.logos, ['#logo-claude', '#logo-codex']);
  assert.match(both.says, /Claude, Opus, thinks high, as build-1\. Codex, Default model, as build-1-2\. @build-1-2 waits to switch to Antigravity · Default model when its turn ends\./);
  assert.deepEqual([await measure(page), page.errors], [[], []]);
  // An ended one counts nowhere.
  await page.open(two([{ name: 'build-1-3', role: 'builder', provider: 'agy', model: null, state: 'done', ended: true }]));
  assert.equal((await seen()).top, both.top);
  // Two of a line that run the same thing are two agents at the top, and one line in the box.
  await page.open(two([{ name: 'build-1-3', role: 'builder', provider: 'codex', model: null, state: 'working' }]));
  const codex = (top) => Number(/Codex, (\d+) agent/.exec(top)[1]);
  const three = await seen();
  assert.deepEqual([codex(three.top), three.who.slice(2, 4)], [codex(both.top) + 1, ['Codex · build-1-2 and build-1-3', 'Default model']]);
  // A line whose agents were all ended is not counted either: its box says what they ran last, and nobody is there.
  await page.open(two([{ name: 'build-2', role: 'builder', provider: 'claude', model: 'opus', state: 'done', ended: true }]));
  const claude = (top) => Number(/Claude, (\d+) agent/.exec(top)[1]);
  assert.equal(claude((await seen()).top), claude(both.top) - 1);
});

test('diagram in Chrome: there is nothing to choose or send, and all that can be pressed does something', { timeout: 180_000 }, async () => {
  for (const file of ['draw.js', 'layout.mjs']) assert.doesNotMatch(fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'diagram', file), 'utf8'), /postMessage|localStorage|sessionStorage|fetch\(|textarea/i, file);
  const page = await chrome();
  await page.open(canvasOf({ steps: 4, quests: 1 }));
  const can = await page.ev(`[...document.querySelectorAll('button, input, select, textarea, a, form, summary, [contenteditable], [tabindex], [role="button"]')].map((e) => e.matches('g[data-node]') ? 'box' : e.matches('input') ? e.type : e.tagName.toLowerCase())`);
  assert.deepEqual([...new Set(can)].sort(), ['box', 'button', 'checkbox']);
  assert.equal(can.filter((c) => c !== 'box').length, 5, 'four arrows to show or hide, and Show everything');
  // What the words count is what the plan holds.
  const said = await page.ev(`({ makers: document.querySelector('.models').textContent, two: document.querySelector('[data-detail="build-2"] dd').textContent, four: document.querySelector('[data-detail="build-4"] dd').textContent })`);
  const planned = facts({ steps: 4, quests: 1 });
  assert.equal(said.makers, `Claude, ${Object.keys(planned.planNow.lines).length + 1} agents`); // and the coordinator
  assert.match(said.two, /Waits until step 1 is done\./);
  assert.match(said.four, /Waits until steps 1, 2 and 3 are done\./);
  const silent = await page.ev(`[...document.querySelectorAll('g[data-node]')].filter((g) => {
    g.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const row = document.querySelector('[data-detail].is-selected');
    return row?.dataset.detail !== g.dataset.node || !document.querySelector('[data-status]').textContent.includes(row.querySelector('dd').textContent);
  }).map((g) => g.dataset.node)`);
  assert.deepEqual(silent, []);
  for (const kind of ['work', 'check', 'wait', 'last']) {
    const hidden = await page.ev(`{ const i = document.querySelector('input[data-filter="${kind}"]'); i.click(); }; document.querySelectorAll('g[data-from].is-filtered').length`);
    assert.ok(hidden > 0, `hiding ${kind} hid no arrow`);
    await page.ev(`document.querySelector('[data-reset]').click()`);
    assert.equal(await page.ev(`document.querySelectorAll('.is-filtered, .is-dimmed, .is-selected').length`), 0, 'Show everything');
  }
});

test('diagram in Chrome: a newer drawing swapped in keeps what was open, and stacks nothing', { timeout: 180_000 }, async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'working');
  const { canvas } = await s.srv.diagram(s.id);
  const page = await chrome();
  await page.open(canvas);
  await page.ev(`document.querySelector('g[data-node="build"]').dispatchEvent(new MouseEvent('click', { bubbles: true })); document.querySelector('input[data-filter="check"]').click(); document.querySelector('g[data-node="build"]').focus()`);
  const before = await page.listeners('g[data-node="build"]');
  s.status('build', 'idle');
  await s.srv.diagram(s.id);
  const script = /<script type="text\/x-dc" data-dc-script data-props='\{\}'>\n([\s\S]*)<\/script>/.exec(boardOf(canvas))[1];
  await page.ev(`window.__dcUpdate(window.__dcRootName(), 'js', ${JSON.stringify(script)}, false)`);
  for (let i = 0; !(await page.ev(`document.querySelector('[data-detail="build"] dd').textContent.startsWith('Resting.')`)); i++) {
    assert.ok(i < 100, `the newer drawing did not come: ${page.errors.join(' | ')}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await page.ev(`({ pressed: document.querySelector('g[aria-pressed="true"]')?.dataset.node, checking: document.querySelector('input[data-filter="check"]').checked, hidden: document.querySelectorAll('g[data-kind="check"]:not(.is-filtered)').length, focus: document.activeElement.dataset.node, drawings: document.querySelectorAll('svg.graph').length })`),
    { pressed: 'build', checking: false, hidden: 0, focus: 'build', drawings: 1 });
  assert.equal(await page.listeners('g[data-node="build"]'), before);
  await page.ev(`document.querySelector('[data-reset]').click()`);
  assert.equal(await page.ev(`document.querySelectorAll('g[aria-pressed="true"]').length`), 0);
  assert.deepEqual(page.errors, []);
});

// ---- The second fix round: who chose is said only of what runs, and finished stays finished ----

/** The words the details show, as the board itself writes them. */
const wordsOf = (d, key) => {
  const part = (name) => fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'diagram', name), 'utf8').replace(/^export /gm, '');
  return new Function('D', 'key', `${part('layout.mjs')}\n${part('draw.js')}\nreturn about(D.nodes.find((n) => n.key === key));`)(d, key);
};
const chose = async (s, name, maker, model, effort, why) => {
  const { seq } = await s.make('t77').personPost(s.id, decisions.switchText([{ agent: name, maker, model, effort, why }]), { terminal: 't77', to: ['coordinator'] });
  return s.call('swarm_switch', { name, provider: maker, model, effort, person_post: seq });
};
const asked = /You asked for|Your reason|The coordinator chose/;

test('diagram: after the coordinator\'s own switch the box no longer says that the person asked for it', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'idle'); // so that the switch is carried out at once
  await chose(s, 'build', 'claude', 'sonnet', 'default', 'Sonnet is enough.');
  assert.match(wordsOf(await drawn(s), 'build'), /Claude, Sonnet, as build\. You asked for this\. Your reason: Sonnet is enough\./);
  await s.call('swarm_switch', { name: 'build', provider: 'codex', reason: 'quota' });
  const words = wordsOf(await drawn(s), 'build');
  assert.match(words, /Codex, Default model, as build\./);
  assert.doesNotMatch(words, asked);
});

test('diagram: one that ended before the person chose does not say that they asked for what it ran', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  await s.call('swarm_kill', { name: 'build', force: true });
  await chose(s, 'build', 'codex', 'default', 'default', 'Codex reads faster.');
  const d = await drawn(s);
  assert.equal(node(d, 'build').maker, 'claude');
  assert.doesNotMatch(wordsOf(d, 'build'), asked);
});

test('diagram: who chose is said while the switch still waits', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'working');
  await chose(s, 'build', 'codex', 'default', 'default', 'Codex reads faster.');
  assert.match(wordsOf(await drawn(s), 'build'), /Claude, Opus, thinks high, as build\. Waits to switch to Codex · Default model when its turn ends\. You asked for this\. Your reason: Codex reads faster\./);
});

test('diagram: who chose is said when maker, model and effort are the line\'s, also under the model\'s full name', () => {
  const said = (line, ran) => wordsOf(drawingOf({ planNow: { steps: [], lines: { build: { role: 'builder', provider: 'claude', model: 'opus', effort: 'high', post: 7, why: 'it is faster', ...line } }, waiting: [] }, members: [{ name: 'build', role: 'builder', provider: 'claude', model: 'opus', effort: 'high', state: 'working', ...ran }] }), 'build');
  const person = /You asked for this\. Your reason: It is faster\./;
  assert.match(said({ by: 'person' }, {}), person);
  assert.match(said({ by: 'person' }, { model: 'claude-opus-5-6' }), person);
  assert.match(said({ by: 'coordinator' }, {}), /You asked for someone else, and the coordinator chose\./);
  for (const ran of [{ provider: 'codex' }, { model: 'sonnet' }, { effort: 'low' }, { model: null }]) assert.doesNotMatch(said({ by: 'person' }, ran), asked, JSON.stringify(ran));
  assert.doesNotMatch(said({ by: 'coordinator' }, { model: 'sonnet' }), asked);
  // Two of the line, and only one of them runs what was asked: it is not said of both.
  const two = drawingOf({ planNow: { steps: [], lines: { build: { role: 'builder', provider: 'claude', model: 'opus', effort: 'high', post: 7, by: 'person' } }, waiting: [] }, members: [{ name: 'build', role: 'builder', provider: 'claude', model: 'opus', effort: 'high', state: 'working' }, { name: 'build-2', role: 'builder', provider: 'codex', state: 'working' }] });
  assert.doesNotMatch(wordsOf(two, 'build'), asked);
});

test('diagram: one that said it is done stays done after one more post, until it is blocked or briefed anew', async () => {
  const s = await quest();
  const state = async () => node(await drawn(s), 'build').state;
  await s.add('build', { step: '1' });
  s.status('build', 'idle');
  await s.post('build', 'built it');
  await s.post('build', 'yes, that file too', { kind: 'message' });
  assert.equal(await state(), 'done', 'still there, after an answer');
  s.status('build', 'working');
  assert.equal(await state(), 'working');
  s.status('build', 'idle');
  await s.post('build', 'which database?', { kind: 'blocked' });
  assert.equal(await state(), 'blocked');
  await s.post('coordinator', 'the small one', { to: ['build'], kind: 'message' });
  assert.equal(await state(), 'resting', 'a blocked post undoes done, also once answered');
  await s.post('build', 'done now');
  await s.post('build', 'and tidied', { kind: 'message' });
  await s.call('swarm_kill', { name: 'build', force: true });
  assert.equal(await state(), 'done', 'ended');
  await s.add('build', { step: '1' });
  s.status('build', 'idle');
  assert.equal(await state(), 'resting', 'a new brief');
});

test('diagram: a post goes on while another process holds the drawing\'s lock', async () => {
  const s = await quest();
  await s.srv.diagram(s.id);
  const post = () => spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'herdr-swarm.mjs'), 'call', 'swarm_post', JSON.stringify({ swarm_id: s.id, from: 'coordinator', text: 'it goes on' })], { env: { ...s.env, HC_TERMINAL_ID: 't1' }, encoding: 'utf8', timeout: 30_000 });
  const r = withSwarmLock(s.appHome, drawingLock(s.id), post);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(s.posts().some((p) => p.text === 'it goes on'));
});
test('diagram: one that was ended unfinished is not done because another finished a different step', () => {
  const ended = (name, step, brief, state) => ({ name, role: 'builder', provider: 'claude', model: 'opus', effort: 'high', state, ended: true, step, brief });
  const line = { role: 'builder', provider: 'claude', model: 'opus', effort: 'high', by: 'plan' };
  const state = (...members) => node(drawingOf({ planNow: { steps: [], lines: { build: line }, waiting: [] }, members }), 'build').state;
  assert.equal(state(ended('build', '1', 1, 'stopped'), ended('build-2', '2', 2, 'done')), 'stopped');
  assert.equal(state(ended('build', '1', 1, 'stopped'), ended('build-2', '1', 2, 'done')), 'done');
});
test('diagram: a Pause makes the drawing anew, and a switch then waits for Resume', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  s.status('build', 'working');
  const { seq } = await s.make('t77').personPost(s.id, decisions.switchText([{ agent: 'build', maker: 'codex', model: 'default', effort: 'default', why: 'x' }]), { terminal: 't77', to: ['coordinator'] });
  await s.call('swarm_switch', { name: 'build', provider: 'codex', model: 'default', effort: 'default', person_post: seq });
  const { canvas } = await s.srv.diagram(s.id);
  await s.make('t77').pause(s.id, { terminal: 't77' });
  assert.equal(node(dataIn(boardOf(canvas)), 'build').waiting[0].reason, 'paused');
});

test('diagram: a number that is another chat\'s now says nothing about the agent', async () => {
  const s = await quest();
  await s.add('build', { step: '1' });
  const { chatId, terminal } = s.members().build;
  const state = async () => node(await drawn(s), 'build').state;
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const listed = (chat, at, startedAt) => fs.writeFileSync(path.join(chats, `${chat}.json`), JSON.stringify({ chat, terminal: at, cwd: s.cwd, startedAt }));
  // `hc ls` as the real one answers: no labels.
  s.hooks['hc ls'] = () => ({ code: 0, stderr: '', stdout: JSON.stringify({ terminals: fs.readdirSync(s.hcDir).filter((n) => n.endsWith('.json')).map((n) => {
    const { address, cwd, state: is, status } = JSON.parse(fs.readFileSync(path.join(s.hcDir, n), 'utf8'));
    return { address, cwd, state: is, status };
  }) }) });
  listed(chatId, terminal, 1);
  s.terminal(terminal, { status: 'working', cwd: s.cwd });
  assert.equal(await state(), 'working');
  listed('c-somebody-else', terminal, 2);
  assert.equal(await state(), 'stopped');
  s.terminal('t900', { status: 'idle', cwd: s.cwd });
  listed(chatId, 't900', 1);
  assert.equal(await state(), 'resting');
});
