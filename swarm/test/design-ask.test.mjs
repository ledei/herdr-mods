// Step 11: the person approves a design from the panel, with their own "#N yes", before they approve the plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setup } from './fake/side-run.mjs';
import { decisionBlocks, decisionsOf } from '../lib/decisions.mjs';
import { readDesigns } from '../lib/designs.mjs';
import { swarmPaths } from '../lib/store.mjs';

const png = (what) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(what)]);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A quest whose plan is not approved yet, and a canvas with two boards. */
async function drawn() {
  const s = await setup({}).start();
  s.dir = swarmPaths(s.appHome, s.id).dir;
  s.canvas = path.join(s.tmp, 'canvas');
  s.shots = path.join(s.canvas, '.atelier', 'shots');
  fs.mkdirSync(s.shots, { recursive: true });
  fs.writeFileSync(path.join(s.canvas, 'canvas.json'), '{}');
  s.n = 0;
  s.draw = (what, board = 'Home') => {
    fs.writeFileSync(path.join(s.canvas, `${board}.dc.html`), what);
    fs.writeFileSync(path.join(s.shots, `2026-12-26T09-00-0${s.n++}-${board}.png`), png(what));
  };
  s.draw('one');
  s.draw('other', 'Menu');
  s.design = (action, board = 'Home', ...more) => s.srv.design(s.id, action, ['--canvas', s.canvas, '--board', board, ...more]);
  s.ask = (board, ...more) => s.design('ask', board, '--title', `The ${board ?? 'Home'} screen`, ...more);
  s.add = (n, board, ...more) => s.design('add', board, '--person-post', String(n), ...more);
  s.says = async (text) => (await s.make('t77').personPost(s.id, text, { terminal: 't77', to: ['coordinator'] })).seq;
  s.saved = () => readDesigns(s.dir);
  s.ready = async () => (await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected.planNow.designReady;
  s.questions = () => s.posts().filter((p) => p.decision?.kind === 'ask');
  return s;
}

test('design: a question freezes the board and its picture, saves no design, and the panel knows it', async () => {
  const s = await drawn();
  assert.equal(await s.ready(), null);
  const { question, picture } = s.ask();
  assert.deepEqual(s.saved(), []);
  assert.match(s.posts().find((p) => p.seq === question).text, new RegExp(`The Home screen[^]*"#${question} yes" or "#${question} no"`));
  s.draw('two');
  assert.deepEqual(fs.readFileSync(picture), png('one'), 'what they look at stays as it was');
  assert.deepEqual(await s.ready(), { title: 'The Home screen', board: 'Home.dc.html', canvas: s.canvas, picture, question });
});

test('design: the person\'s own "#N yes" approves exactly the board and the picture they were asked about', async () => {
  const s = await drawn();
  const { question } = s.ask();
  const yes = await s.says(`#${question} yes`);
  fs.writeFileSync(path.join(s.shots, '2026-12-26T10-00-00-Home.png'), png('a newer shot of the same board'));
  const { design } = s.add(yes);
  assert.deepEqual([design.title, design.sha, design.late, design.personPost], ['The Home screen', sha('one'), undefined, yes]);
  assert.deepEqual(fs.readFileSync(path.join(s.dir, design.snapshot)), png('one'));
  assert.equal(await s.ready(), null, 'the question is answered');
  assert.throws(() => s.add(yes), /no open question/i);
});

test('design: nobody else\'s yes approves it', async () => {
  const s = await drawn();
  const early = await s.says('#2 yes, #3 yes, #4 yes');
  const { question } = s.ask();
  const mine = (await s.call('swarm_post', { from: 'coordinator', to: ['coordinator'], text: `#${question} yes` })).seq;
  assert.throws(() => s.add(mine), /not a post by the person/);
  assert.throws(() => s.add(early), /before/);
  assert.throws(() => s.add(await0(s)), /not a post by the person/);
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', answers: question, in_chat: 'yes, do it', what: 'approved' }), /own answer/);
  const yes = await s.says(`#${question} yes`);
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', answers: question, person_post: yes, what: 'approved' }), /design [^]*add/);
  assert.equal((await s.ready()).question, question, 'it stays open');
  assert.deepEqual(s.saved(), []);
});
const await0 = (s) => s.posts().at(-1).seq + 50; // a post that is not there

test('design: a board that changed since the question is refused, and nothing is saved', async () => {
  const s = await drawn();
  const { question, picture } = s.ask();
  const yes = await s.says(`#${question} yes`);
  s.draw('two');
  assert.throws(() => s.add(yes), /The design has changed, ask again/);
  s.draw('one');
  fs.writeFileSync(picture, png('another picture'));
  assert.throws(() => s.add(yes), /The design has changed, ask again/);
  assert.deepEqual(s.saved(), []);
  assert.throws(() => s.add(yes, 'Menu'), /no open question/i, 'and it is about that board alone');
});

test('design: an answer that is no yes saves nothing, and reaches the coordinator as text', async () => {
  const s = await drawn();
  const { question } = s.ask();
  const other = await s.says(`#${question} make the button blue`);
  assert.throws(() => s.add(other), /does not answer it/);
  assert.match(s.sent('coordinator'), /make the button blue/);
  const no = await s.says(`#${question} no`);
  assert.throws(() => s.add(no), /said no/);
  assert.throws(() => s.add(other), /latest answer/);
  assert.deepEqual(s.saved(), []);
  await s.call('swarm_decide', { kind: 'answered', answers: question, person_post: no, what: 'it is drawn again' });
  assert.equal(await s.ready(), null);
});

test('design: asking twice is one question, and a new version closes the old one', async () => {
  const s = await drawn();
  const first = s.ask();
  assert.equal(s.ask().question, first.question);
  assert.equal(s.questions().length, 1);
  const yes = await s.says(`#${first.question} yes`);
  s.draw('two');
  const second = s.ask();
  assert.notEqual(second.question, first.question);
  assert.deepEqual([(await s.ready()).question, fs.readFileSync(second.picture)], [second.question, png('two')]);
  assert.throws(() => s.add(yes), /before/, 'their yes was about the old one');
  const menu = s.ask('Menu');
  assert.equal((await s.ready()).question, menu.question, 'the newest question');
  assert.ok(s.add(await s.says(`#${second.question} yes`)).design);
  assert.equal((await s.ready()).question, menu.question, 'each board has its own');
});

test('design: it holds nothing up: the plan is approved without an answer, and a late yes says why it does not count', async () => {
  const s = await drawn();
  assert.equal(s.design('add', 'Menu').design.personPost, undefined, 'add as it was');
  const { question } = s.ask();
  assert.deepEqual((await s.call('swarm_propose')).failures ?? [], []);
  assert.equal(decisionsOf(s.posts()).open.length, 1);
  await s.srv.approve(s.id);
  assert.equal(await s.ready(), null);
  assert.deepEqual([decisionsOf(s.posts()).open, decisionBlocks(s.posts()).needsYou], [[], []], 'nothing is left to answer, also in the report');
  const yes = await s.says(`#${question} yes`);
  assert.throws(() => s.add(yes), /plan was approved[^]*without --person-post/);
  assert.throws(() => s.ask('Menu'), /plan is approved/);
  assert.deepEqual(s.saved().map((d) => d.board), ['Menu.dc.html']);
  const after = s.design('add', 'Home').design;
  assert.equal(after.late, true, 'it can come later, as today');
});

test('design: a yes while the plan waits for the approval does not send the plan back', async () => {
  const s = await drawn();
  const { question } = s.ask();
  assert.deepEqual((await s.call('swarm_propose')).failures ?? [], []);
  const yes = await s.says(`#${question} yes`);
  assert.equal(s.add(yes, 'Home', '--title', 'Something else').design.title, 'The Home screen', 'the title they saw');
  await s.srv.approve(s.id);
  assert.equal(s.plan().stage, 'forge');

  const team = await drawn(); // with an agent, so the plan has versions, each with the designs the team saw
  await team.call('swarm_add', { name: 'read', role: 'researcher', workspace: 'reviewer', provider: 'claude', model: 'sonnet', effort: 'low', brief: 'read', task: 't' });
  const about = team.ask().question;
  assert.deepEqual((await team.call('swarm_propose')).failures ?? [], []);
  assert.ok((await team.call('swarm_read', {})).versions);
  team.add(await team.says(`#${about} yes`));
  await team.srv.approve(team.id);
  assert.equal(team.plan().stage, 'forge');

  const t = await drawn();
  const q = t.ask().question;
  await t.call('swarm_propose');
  t.design('add', 'Menu'); // one they have not seen
  t.add(await t.says(`#${q} yes`));
  await assert.rejects(t.srv.approve(t.id), /a saved design changed/, 'that one still does');
});

test('design: only the coordinator asks the person', async () => {
  const s = await drawn();
  await s.call('swarm_add', { name: 'read', role: 'researcher', workspace: 'reviewer', provider: 'claude', brief: 'read', task: 't' });
  assert.throws(() => s.as('read').design(s.id, 'ask', ['--canvas', s.canvas, '--board', 'Home']), /coordinator only/);
  assert.deepEqual(s.questions(), []);
});
