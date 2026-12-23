// The team hears a changed plan before the person does: versions, answers, and what still stands in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedLines, readAnswer, showLines, teamState } from '../lib/plan-versions.mjs';

// ---- The pure part ----

test('readAnswer: the verdict stands at the start of the post, for the number it names', () => {
  assert.deepEqual(readAnswer('v3 fine, I read the send path'), { n: 3, verdict: 'fine', says: true });
  assert.deepEqual(readAnswer('@coordinator **V12 change**: step 2 has no test\nmore lines'), { n: 12, verdict: 'change', says: true });
  assert.equal(readAnswer('v3 change').says, false, 'nothing about what is wrong');
  assert.equal(readAnswer('v3 fine.').says, false);
  assert.equal(readAnswer('v3 fine\nI read the send path').says, true, 'on the next line');
  for (const text of ['I think v3 fine', 'v3 is fine', 'v3 changes nothing here', 'v3 finest', 'fine', '', undefined, 'v3.1 fine by me']) assert.equal(readAnswer(text), null, String(text));
  const t0 = performance.now();
  for (const odd of ['@_', '@__ ', '> ', '@a_']) readAnswer(odd.repeat(20_000));
  assert.ok(performance.now() - t0 < 500, 'quick on long odd text: any agent writes it');
});

test('changedLines: what went and what came, with line numbers, in order', () => {
  assert.deepEqual(changedLines('a\nb\nc\n', 'a\nB\nc\nd\n'), [{ sign: '-', at: 2, text: 'b' }, { sign: '+', at: 2, text: 'B' }, { sign: '+', at: 4, text: 'd' }]);
  assert.deepEqual(changedLines('same\n', 'same\n'), []);
  assert.deepEqual(changedLines('', 'one\n').map((l) => l.sign + l.text), ['+one']);
  assert.deepEqual(changedLines('x\ny\nx\n', 'x\nx\n'), [{ sign: '-', at: 2, text: 'y' }]);
  assert.deepEqual(changedLines('a', 'a\n'), [{ sign: '+', at: 2, text: '' }], 'never an empty answer for two texts that differ');
});

test('changedLines: a very long plan stays quick and loses no line', () => {
  const many = (mark) => Array.from({ length: 20_000 }, (_, i) => `${mark} ${i}`).join('\n');
  const t0 = performance.now();
  const lines = changedLines(`top\n${many('a')}\nend`, `top\n${many('b')}\nend`);
  assert.ok(performance.now() - t0 < 2000);
  assert.deepEqual([lines.filter((l) => l.sign === '-').length, lines.filter((l) => l.sign === '+').length], [20_000, 20_000]);
});

test('showLines: in a code block that no line of the plan can close, and it says what it leaves out', () => {
  const text = showLines(changedLines('', '```sh\nnpm ci\n```'));
  assert.match(text, /^````diff\n[^]*\+ ```sh[^]*\n````$/);
  const long = showLines(changedLines('', Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n')));
  assert.ok(long.length < 14_000);
  assert.match(long, /and \d+ more changed lines/);
});

const member = (briefSeq, more = {}) => ({ briefSeq, status: 'working', ...more });
const sent = (n, seq, more = {}) => ({ n, seq, at: seq, why: 'x', ...more });
/** `brief` is which agent of that name it was: the number of its brief. */
const answer = (seq, from, n, verdict = 'fine', brief = from === 'risk' ? 2 : 1) => ({ seq, from, text: `v${n} ${verdict}, words here`, version: { n, verdict, brief } });
const state = (list, members, posts = [], more = {}) => teamState({ list, excused: [], noes: [], ...more }, members, posts);

test('teamState: without a version nobody owes anything', () => {
  const s = state([], { map: member(1) });
  assert.deepEqual([s.newest, s.owing, s.open, s.excused, s.stopped], [null, [], [], [], []]);
});

test('teamState: everyone alive owes an answer to the newest version, challengers too, and an older one does not count', () => {
  const members = { map: member(1), risk: member(2, { role: 'challenger' }), gone: member(3, { status: 'killed' }) };
  const list = [sent(0, 5), sent(1, 5), sent(2, 9)];
  const s = state(list, members, [answer(7, 'map', 1), answer(10, 'risk', 2)]);
  assert.deepEqual([s.newest.n, s.owing, s.stopped], [2, ['map'], ['gone']]);
  assert.equal(s.answered('map'), 1);
  assert.equal(s.answered('risk'), 2);
});

test('teamState: the first accepted plan asks only who joined after it', () => {
  const list = [sent(1, 5, { first: true })];
  const s = state(list, { map: member(1), late: member(6), left: member(2, { status: 'killed' }) });
  assert.deepEqual([s.owing, s.stopped], [['late'], []]);
});

test('teamState: a name that is used again answers for itself', () => {
  const s = state([sent(1, 5)], { map: member(8) }, [answer(6, 'map', 1)]);
  assert.deepEqual(s.owing, ['map']);
});

test('teamState: a typo asks nobody again and closes nothing', () => {
  const list = [sent(1, 5), sent(2, 9, { typo: true })];
  const s = state(list, { map: member(1), risk: member(2), ux: member(3) }, [answer(6, 'map', 1), answer(7, 'risk', 1, 'change')]);
  assert.deepEqual([s.newest.n, s.asks.n, s.owing], [2, 1, ['ux']]);
  assert.deepEqual(s.open.map((p) => p.seq), [7]);
});

test('teamState: a change stays open until a later version, a no, or its own author takes it back', () => {
  const members = { map: member(1), risk: member(2) };
  const change = answer(6, 'map', 1, 'change');
  const open = (list, posts, more) => state(list, members, posts, more).open.map((p) => p.seq);
  assert.deepEqual(open([sent(1, 5)], [change]), [6]);
  assert.deepEqual(open([sent(1, 5), sent(2, 9)], [change]), [], 'a new version');
  assert.deepEqual(open([sent(1, 5)], [change], { noes: [{ post: 6, why: 'x' }] }), [], 'a no');
  assert.deepEqual(open([sent(1, 5)], [change, answer(7, 'map', 1)]), [], 'taken back');
  assert.deepEqual(open([sent(1, 5)], [change, answer(7, 'risk', 1)]), [6], 'not by somebody else');
  assert.deepEqual(open([sent(1, 5), sent(2, 5)], [answer(6, 'map', 2, 'change'), answer(7, 'map', 1)]), [6], 'not by a late word on an older version');
  assert.deepEqual(open([sent(1, 5), sent(2, 5)], [change]), [6], 'also when it is about an older version');
  assert.deepEqual(state([sent(1, 5)], { map: member(8) }, [change, answer(9, 'map', 1, 'fine', 8)]).open.map((p) => p.seq), [6], 'not by the next agent of that name');
  assert.deepEqual(state([sent(1, 5)], { map: member(1, { status: 'killed' }) }, [change]).open.map((p) => p.seq), [6], 'stopping an agent does not settle what it said');
});

test('teamState: an excuse counts for its version and its agent only', () => {
  const excused = [{ n: 1, name: 'map', briefSeq: 1, reason: 'out of quota' }];
  const at = (list, m, posts = []) => { const s = state(list, { map: m }, posts, { excused }); return [s.owing, s.excused.map((e) => e.reason)]; };
  assert.deepEqual(at([sent(1, 5)], member(1)), [[], ['out of quota']]);
  assert.deepEqual(at([sent(1, 5), sent(2, 7, { typo: true })], member(1)), [[], ['out of quota']], 'a typo asks nobody');
  assert.deepEqual(at([sent(1, 5), sent(2, 9)], member(1)), [['map'], []]);
  assert.deepEqual(at([sent(1, 5)], member(8)), [['map'], []], 'somebody new under the name');
  assert.deepEqual(at([sent(1, 5)], member(1), [answer(6, 'map', 1)]), [[], []], 'it answered after all');
});
