// Step 12: the drawing of who does what. `diagram <id>` makes it in <quest folder>/drawing from the plan and the agents' state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setup, running, standIns, planText, THREE_STEPS, TWO } from './fake/side-run.mjs';
import * as decisions from '../lib/decisions.mjs';
import { swarmPaths } from '../lib/store.mjs';

// ---- The data the board is drawn from ----

/** The board's own data, as its script gets it. */
export const dataIn = (html) => JSON.parse(/^ *const D = (.*);$/m.exec(html)[1]);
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
  assert.deepEqual([n.maker, n.model, n.effort, n.by, n.post, n.why], ['claude', 'sonnet', 'low', 'person', seq, 'It is faster.']);
  assert.deepEqual(n.waiting, { words: 'Sonnet · low', reason: 'turn' });
});

test('diagram: a box says the model and effort in words, and an agy id gives its effort', async () => {
  const d = await drawn(await quest(['size: large', 'build (builder): claude opus high, because it builds', 'ui (builder): codex default default, because it draws', 'second (reviewer): agy gemini-4-neon-high high, because it reads']));
  const said = (key) => [node(d, key).modelName, node(d, key).effort];
  assert.deepEqual([said('build'), said('ui'), said('second')], [['Opus', 'high'], ['default model', ''], ['gemini-4-neon', 'high']]);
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
  assert.equal(state(), 'waiting', 'after a kill');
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
