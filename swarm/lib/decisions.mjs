// The record of decisions: board posts of kind "decision" that only swarm_decide writes, each with a `decision` object.
// The report is built from them, so no choice made for the person can be left out of it.

import { readFinishLine } from './pipeline.mjs';

const NEEDS = {
  made: { what: 'what you chose', why: 'why', evidence: 'what it rests on (file and line, command, post number)', undo: 'how to undo it' },
  ask: { what: 'the question', why: 'why it is the person\'s to answer', default: 'what you do until they answer' },
  answered: { what: 'what you do now', answers: 'the number of the question', person_post: 'the number of the post where the person answered' },
  stopped: { step: 'the step\'s number, or "whole" for the whole quest', what: 'what is needed to finish it', why: 'why it stopped' },
};

const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The decision in `args`, with only the fields its kind has. Throws with every missing one by name. */
export function readDecision(args) {
  const needs = Object.hasOwn(NEEDS, args.kind) ? NEEDS[args.kind] : null;
  if (!needs) throw new Error(`kind "${args.kind}" is not one of made, ask, answered or stopped.`);
  const missing = Object.keys(needs).filter((k) => !flat(args[k]));
  if (missing.length) throw new Error(`Not recorded. A decision of kind "${args.kind}" also needs ${missing.map((k) => `${k} (${needs[k]})`).join(', ')}.`);
  const extra = args.kind === 'ask' && flat(args.finish_line) ? { finish_line: readFinishLine(args.finish_line) } : {};
  return { kind: args.kind, ...extra, ...Object.fromEntries(Object.keys(needs).map((k) => [k, typeof args[k] === 'number' ? args[k] : String(args[k]).trim()])) };
}

/** A question that only the person's own "#N yes" or "#N no" answers: another finish line, something new, or new fix rounds. */
const yesOrNo = (q) => q.finish_line || q.adds || q.reopens;
/** `adds` is about everything the plan file has new and `reopens` about one side quest, so the last question stands for the earlier ones. */
const standsFor = (n, q) => n.seq > q.seq && Boolean((n.adds && q.adds) || (n.reopens && n.reopens.quest === q.reopens?.quest));

/** All decisions on the board: { made, open, answered, stopped }, each entry { seq, ts, ...decision }. An answered question carries its `question`. */
export function decisionsOf(posts) {
  const all = posts.filter((p) => p.kind === 'decision' && p.decision).map((p) => ({ seq: p.seq, ts: p.ts, ...p.decision }));
  const of = (kind) => all.filter((d) => d.kind === kind);
  const answered = of('answered').map((d) => ({ ...d, question: all.find((q) => q.seq === d.answers) }));
  return { made: of('made'), open: of('ask').filter((q) => !answered.some((a) => a.answers === q.seq) && !of('ask').some((n) => standsFor(n, q))), answered, stopped: of('stopped') };
}

/** The open question `d` answers. Throws unless the person has written since it was asked. */
export function answeredQuestion(d, posts) {
  const question = decisionsOf(posts).open.find((q) => q.seq === d.answers);
  if (!question) throw new Error(`#${d.answers} is no open question. Open: ${decisionsOf(posts).open.map((q) => `#${q.seq}`).join(', ') || 'none'}.`);
  const reply = posts.find((p) => p.seq === d.person_post);
  if (!reply?.as_person) throw new Error(`#${d.person_post} is not a post by the person. Only they answer #${question.seq}; until then its default holds: ${question.default}`);
  if (reply.seq < question.seq) throw new Error(`#${reply.seq} was written before #${question.seq} was asked. Wait for an answer that comes after it.`);
  if (!yesOrNo(question)) return { question, reply };
  // This is the person's own yes or no, in their words, not the coordinator's reading of them; their latest one counts.
  const answer = new RegExp(`#${question.seq}[\\s:,.*]{1,5}(yes|no|ja|nej)(?![\\p{L}\\p{N}])`, 'giu');
  const saidIn = (p) => new Set([...p.text.matchAll(answer)].map((m) => /^[yj]/i.test(m[1])));
  const last = posts.findLast((p) => p.as_person && p.seq > question.seq && saidIn(p).size);
  if (last && last.seq !== reply.seq) throw new Error(`The person's latest answer to #${question.seq} is #${last.seq}: use that one.`);
  const said = saidIn(reply);
  if (said.size !== 1) throw new Error(`#${reply.seq} does not answer it. ${question.adds ? 'Something new' : question.reopens ? 'New fix rounds: that' : 'A new finish line'} needs the person's own answer: ask them to write "#${question.seq} yes" or "#${question.seq} no".`);
  return { question, reply, approved: [...said][0] };
}

/** What else changed in the plan file when something was added: said, because the yes is not about that. */
const alsoText = (d) => (d.also === null ? 'The plan you approved is not saved any more, so nobody can say what else changed in the plan file. Only the text above is part of this question; the rest stays not approved.'
  : d.also?.length ? `The plan file also changed: ${d.also.map((t) => `"${t}"`).join(', ')}. That is not part of this question, and it stays not approved.` : '');

/** The board post for a decision; `seq` is the number it gets. */
export function decisionText(d, seq) {
  if (d.kind === 'made') return `Decided: ${d.what}\nWhy: ${d.why}\nEvidence: ${d.evidence}\nUndo: ${d.undo}`;
  if (d.kind === 'ask') return `Question for you: ${d.what}\nWhy it is yours: ${d.why}\n${d.finish_line ? `Finish line you approved:\n${d.was}\nNew finish line:\n${d.finish_line}\n` : ''}${d.text ? `This is what is added, word for word:\n\n${d.text}\n\n` : ''}${alsoText(d) && `${alsoText(d)}\n`}Until you answer: ${d.default}\nThe work goes on around it. To answer, write ${yesOrNo(d) ? `"#${seq} yes" or "#${seq} no"` : `#${seq} and what you want`} in the Quest panel.`;
  if (d.kind === 'answered') return `You answered #${d.answers} in #${d.person_post}. Now: ${d.what}`;
  return `Stopped ${/^\d+$/.test(d.step) ? `step ${d.step}` : d.step}: ${d.why}\nNeeded: ${d.what}`;
}

/** The report's two lists: what needs the person, and what was decided for them. */
export function decisionBlocks(posts, { stopped = decisionsOf(posts).stopped, switches = false } = {}) {
  const { made, open, answered } = decisionsOf(posts);
  return {
    needsYou: [
      ...open.map((q) => `- #${q.seq} ${flat(q.what)} Why it is yours: ${flat(q.why)}. ${alsoText(q) && `${alsoText(q)} `}Until you answer: ${flat(q.default)}`),
      ...stopped.map((d) => `- Stopped: ${/^\d+$/.test(d.step) ? `step ${d.step}` : flat(d.step)} (#${d.seq}). ${flat(d.why)}. Needed: ${flat(d.what)}`),
    ],
    decided: [
      ...made.map((d) => `- #${d.seq} ${flat(d.what)} Why: ${flat(d.why)}. Evidence: ${flat(d.evidence)}. Undo: ${flat(d.undo)}`),
      // One that left the approved plan is a decision already.
      ...(switches ? posts.filter((p) => p.kind === 'switched' && !made.some((d) => d.switched === p.seq)) : []).map((p) => `- #${p.seq} ${flat(p.text)}. Undo: swarm_switch back`),
    ],
    answered: answered.map(({ question: q, ...d }) => [
      `- #${d.answers} ${flat(q?.what)}`,
      ...(q?.finish_line ? [`Finish line ${d.approved ? 'changed' : 'kept'}. Before: ${flat(q.was)} Asked for: ${flat(q.finish_line)}`] : []),
      ...(alsoText(q ?? {}) ? [alsoText(q)] : []),
      `You wrote in #${d.person_post}: "${flat(posts.find((p) => p.seq === d.person_post)?.text)}". ${flat(d.what)}`,
    ].join(' ')),
  };
}
