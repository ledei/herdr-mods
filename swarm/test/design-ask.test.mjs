// Step 11: the person approves a design from the panel, with their own "#N yes", before they approve the plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setup } from './fake/side-run.mjs';
import { answeredQuestion, decisionBlocks, decisionsOf } from '../lib/decisions.mjs';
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

test('design: a picture that is older than the board is not asked about, and nothing is asked or saved', async () => {
  const s = await drawn();
  const board = path.join(s.canvas, 'Home.dc.html');
  const shot = path.join(s.shots, fs.readdirSync(s.shots).find((f) => f.endsWith('-Home.png')));
  const own = path.join(s.tmp, 'own.png');
  fs.writeFileSync(own, png('own'));
  const at = (file, second) => fs.utimesSync(file, second, second);
  at(shot, 1000); at(own, 1000); at(board, 1001);
  assert.throws(() => s.ask(), /picture[^]*older than the board[^]*new picture/);
  assert.throws(() => s.ask('Home', '--png', own), /older than the board/);
  assert.deepEqual([s.questions(), fs.existsSync(path.join(s.dir, 'designs'))], [[], false]);
  assert.ok(s.design('add', 'Home').design.snapshot, 'add stays as it is');
  at(own, 1001);
  assert.ok(s.ask('Home', '--png', own).picture, 'one from the same moment is fine');
  fs.rmSync(shot);
  assert.equal(s.ask('Home').picture, null, 'and a board without a picture is asked about as before');
});

// ---- What counts as the person's own yes ----

const ASKED = [{ seq: 2, kind: 'decision', decision: { kind: 'ask', what: 'the button?', default: 'no', design: { board: 'Home.dc.html', canvas: '/c' } } }, { seq: 3, kind: 'decision', decision: { kind: 'ask', what: 'more?', default: 'no', adds: 'x' } }];
/** What the last of these posts by the person says to question #2 (or `to`): true, false, or the refusal. */
const answer = (texts, to = 2) => {
  const posts = [...ASKED, ...texts.map((text, i) => ({ seq: 10 + i, as_person: true, text }))];
  try { return answeredQuestion({ answers: to, person_post: 9 + texts.length }, posts).approved; } catch (e) { return e.message; }
};

test('yes: a line that holds nothing but names and answers counts, each answer for its own question', () => {
  for (const text of ['@all #2 yes', '@all #2 yes #3 yes', '#2 yes', '#2: Yes.', '#2, yes', '#2 YES', '#2 yes,', '#2 ja!', '@coordinator @build: #2 yes.', '#2 no. #3 yes', '#3 no #2 yes', '#3 nej, #2: ja', 'nice work\n#2 yes', '#2 yes\nbut make the button blue first', '#2 yes,\nbut make the button blue first', '  #2 yes.  \r\nthanks', '@all #2 yes @build']) {
    assert.equal(answer([text]), !text.startsWith('#2 no'), text);
  }
  for (const [text, three] of [['@all #2 yes #3 yes', true], ['#2 no. #3 yes', true], ['#3 no #2 yes', false]]) assert.equal(answer([text], 3), three, text);
  // The person's own lines, with their numbers.
  const says = (n, text) => answeredQuestion({ answers: n, person_post: 2000 }, [{ ...ASKED[0], seq: n }, { seq: 2000, as_person: true, text }]).approved;
  for (const [n, text] of [[265, '@all #265 yes'], [483, '@all #483 yes #507 yes'], [507, '@all #483 yes #507 yes'], [925, '@all #925 yes']]) assert.equal(says(n, text), true, text);
  assert.throws(() => says(214, '@all #214 recommended'), /does not answer it/);
});

const UNCLEAR = ['I will not say #2 yes until the button is blue', '#2 yes if it is blue', '#2 yes, but', '#2 yes, but make the button blue first', '#2 yes and #3 no', '#2 yes?', 'not #2 yes', '> #2 yes', '"#2 yes"', '#2 yes or #3 no', '#2 yes\nI said #2 yes, but only the blue one', '#2 yes\n#2 no', '#2 yes #2 no', '#2\nyes', '#2 yesno'];
test('yes: with any other word on the line it is unclear, and the refusal says what to ask for', () => {
  for (const text of UNCLEAR) assert.match(String(answer([text])), /does not answer it[^]*"#2 yes" or "#2 no" on a line of its own/, text);
});

test('yes: a no is read as widely as before, and a later mention of a yes makes an earlier one unclear', () => {
  for (const text of ['#2 no', '#2 no, not yet', 'I think #2 no', '#2 nej, vänta']) assert.equal(answer([text]), false, text);
  for (const [later, what] of [['#2 no, not yet', /latest answer to #2 is #11: use that one/], ['I will not say #2 yes until the button is blue', /latest answer to #2 is #11, and it is unclear: ask them to write "#2 yes"/]]) {
    const posts = [...ASKED, { seq: 10, as_person: true, text: '#2 yes' }, { seq: 11, as_person: true, text: later }];
    assert.throws(() => answeredQuestion({ answers: 2, person_post: 10 }, posts), what, later);
  }
  assert.equal(answer(['I will not say #2 yes yet', '#2 yes']), true, 'and a clear one after that counts');
});

test('yes: a line that switches somebody says nothing about a question', () => {
  const line = '@coordinator\nswitch @build: anyone. Why: "same as #2 yes"';
  assert.match(String(answer([line])), /does not answer it/);
  assert.equal(answer([`${line}\n#2 yes`]), true);
  const posts = [...ASKED, { seq: 10, as_person: true, text: '#2 yes' }, { seq: 11, as_person: true, text: line.replace('yes', 'no') }];
  assert.equal(answeredQuestion({ answers: 2, person_post: 10 }, posts).approved, true, 'nor is it a later answer');
});

test('yes: the question says that it has to stand on a line of its own', async () => {
  const s = await drawn();
  const { question } = s.ask();
  assert.match(s.posts().find((p) => p.seq === question).text, new RegExp(`write "#${question} yes" or "#${question} no" on a line of its own in the Quest panel`));
  const n = await s.says(`I will not say #${question} yes until the button is blue`);
  assert.throws(() => s.add(n), /does not answer it/);
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', answers: question, person_post: n, what: 'it is drawn blue' }), /does not answer it/);
  assert.deepEqual(s.saved(), []);
});

test('yes: an answer that is not clear does not vanish: the coordinator hears it at once, once for each post, with the text and how a clear one looks', async () => {
  const s = await drawn();
  await s.call('swarm_add', { name: 'read', role: 'researcher', workspace: 'reviewer', provider: 'claude', model: 'sonnet', effort: 'low', brief: 'read', task: 't' });
  const { question } = s.ask();
  const told = () => s.posts().filter((p) => /is not clear/.test(p.text));
  const heard = (name) => s.sent(name).split('is not clear').length - 1;
  const n = await s.says(`#${question} yes, but make the button blue first`);
  assert.equal(told().length, 1);
  assert.match(told()[0].text, new RegExp(`answer to #${question} in #${n} is not clear[^]*"#${question} yes, but make the button blue first"[^]*"#${question} yes" or "#${question} no" on a line of its own`));
  assert.deepEqual([told()[0].to, told()[0].as_person], [[], undefined]);
  assert.equal(heard('coordinator'), 1);
  // Written to everybody: only the coordinator hears that, and everybody the words.
  await s.make('t77').personPost(s.id, `@all I will not say #${question} yes yet`, { terminal: 't77' });
  assert.deepEqual([heard('coordinator'), heard('read')], [2, 0]);
  assert.match(s.sent('read'), /I will not say/);
  // Also during a pause, as what the person writes gets through.
  await s.make('t77').pause(s.id, { terminal: 't77' });
  await s.says(`#${question} yes?`);
  assert.equal(heard('coordinator'), 3);
  await s.make('t77').pause(s.id, { terminal: 't77', resume: true });
  for (const text of [`@all #${question} recommended`, `#${question} no, not yet`, '#999 yes, but', `#${question} yes`]) await s.says(text);
  assert.equal(told().length, 3, 'text, a no, a question nobody asked and a clear yes');
  assert.equal(s.add(s.posts().findLast((p) => p.as_person).seq).design.personPost > 0, true);
  await s.says(`#${question} yes, but`);
  assert.equal(told().length, 3, 'and one that is answered already');
});
