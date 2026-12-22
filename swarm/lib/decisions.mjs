// The record of decisions: board posts of kind "decision" that only swarm_decide writes, each with a `decision` object.
// The report is built from them, so no choice made for the person can be left out of it.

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
  return { kind: args.kind, ...Object.fromEntries(Object.keys(needs).map((k) => [k, typeof args[k] === 'number' ? args[k] : String(args[k]).trim()])) };
}

/** All decisions on the board: { made, open, answered, stopped }, each entry { seq, ts, ...decision }. An answered question carries its `question`. */
export function decisionsOf(posts) {
  const all = posts.filter((p) => p.kind === 'decision' && p.decision).map((p) => ({ seq: p.seq, ts: p.ts, ...p.decision }));
  const of = (kind) => all.filter((d) => d.kind === kind);
  const answered = of('answered').map((d) => ({ ...d, question: all.find((q) => q.seq === d.answers) }));
  return { made: of('made'), open: of('ask').filter((q) => !answered.some((a) => a.answers === q.seq)), answered, stopped: of('stopped') };
}

/** The open question `d` answers. Throws unless the person has written since it was asked. */
export function answeredQuestion(d, posts) {
  const question = decisionsOf(posts).open.find((q) => q.seq === d.answers);
  if (!question) throw new Error(`#${d.answers} is no open question. Open: ${decisionsOf(posts).open.map((q) => `#${q.seq}`).join(', ') || 'none'}.`);
  const reply = posts.find((p) => p.seq === d.person_post);
  if (!reply?.as_person) throw new Error(`#${d.person_post} is not a post by the person. Only they answer #${question.seq}; until then its default holds: ${question.default}`);
  if (reply.seq < question.seq) throw new Error(`#${reply.seq} was written before #${question.seq} was asked. Wait for an answer that comes after it.`);
  return { question, reply };
}

/** The board post for a decision; `seq` is the number it gets. */
export function decisionText(d, seq) {
  if (d.kind === 'made') return `Decided: ${d.what}\nWhy: ${d.why}\nEvidence: ${d.evidence}\nUndo: ${d.undo}`;
  if (d.kind === 'ask') return `Question for you: ${d.what}\nWhy it is yours: ${d.why}\nUntil you answer: ${d.default}\nThe work goes on around it. To answer, write #${seq} and what you want in the Quest panel.`;
  if (d.kind === 'answered') return `You answered #${d.answers} in #${d.person_post}. Now: ${d.what}`;
  return `Stopped ${/^\d+$/.test(d.step) ? `step ${d.step}` : d.step}: ${d.why}\nNeeded: ${d.what}`;
}

/** The report's two lists: what needs the person, and what was decided for them. */
export function decisionBlocks(posts, { stopped = decisionsOf(posts).stopped } = {}) {
  const { made, open, answered } = decisionsOf(posts);
  return {
    needsYou: [
      ...open.map((q) => `- #${q.seq} ${flat(q.what)} Why it is yours: ${flat(q.why)}. Until you answer: ${flat(q.default)}`),
      ...stopped.map((d) => `- Stopped: ${/^\d+$/.test(d.step) ? `step ${d.step}` : flat(d.step)} (#${d.seq}). ${flat(d.why)}. Needed: ${flat(d.what)}`),
    ],
    decided: made.map((d) => `- #${d.seq} ${flat(d.what)} Why: ${flat(d.why)}. Evidence: ${flat(d.evidence)}. Undo: ${flat(d.undo)}`),
    answered: answered.map((d) => `- #${d.answers} ${flat(d.question?.what)} You answered in #${d.person_post}. ${flat(d.what)}`),
  };
}
