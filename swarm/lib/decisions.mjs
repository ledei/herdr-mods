// The record of decisions: board posts of kind "decision" that only swarm_decide writes, each with a `decision` object.
// The report is built from them, so no choice made for the person can be left out of it.

import { EFFORTS, LEVELS, plannedName, shown } from './agents.mjs';
import { readFinishLine } from './pipeline.mjs';
import { VALID_PROVIDERS, validateName } from './store.mjs';

const NEEDS = {
  made: { what: 'what you chose', why: 'why', evidence: 'what it rests on (file and line, command, post number)', undo: 'how to undo it' },
  ask: { what: 'the question', why: 'why it is the person\'s to answer', default: 'what you do until they answer' },
  answered: { what: 'what you do now', answers: 'the number of the question', person_post: 'the number of the post where the person answered' },
  inChat: { what: 'what you do now', answers: 'the number of the question', in_chat: 'what they wrote in your chat' },
  stopped: { step: 'the step\'s number, or "whole" for the whole quest', what: 'what is needed to finish it', why: 'why it stopped' },
};

const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The decision in `args`, with only the fields its kind has. Throws with every missing one by name. */
export function readDecision(args) {
  const needs = args.kind === 'answered' && flat(args.in_chat) ? NEEDS.inChat : ['made', 'ask', 'answered', 'stopped'].includes(args.kind) ? NEEDS[args.kind] : null;
  if (needs === NEEDS.inChat && args.person_post != null) throw new Error('Not recorded. They answered in the Quest panel (person_post) or in your chat (in_chat): give one of the two.');
  if (!needs) throw new Error(`kind "${args.kind}" is not one of made, ask, answered or stopped.`);
  const missing = Object.keys(needs).filter((k) => !flat(args[k]));
  if (missing.length) throw new Error(`Not recorded. A decision of kind "${args.kind}" also needs ${missing.map((k) => `${k} (${needs[k]})`).join(', ')}.`);
  const extra = args.kind === 'ask' && flat(args.finish_line) ? { finish_line: readFinishLine(args.finish_line) } : {};
  return { kind: args.kind, ...extra, ...Object.fromEntries(Object.keys(needs).map((k) => [k, typeof args[k] === 'number' ? args[k] : String(args[k]).trim()])) };
}

const ownLine = (n) => `"#${n} yes" or "#${n} no" on a line of its own`;
/** A question that only the person's own "#N yes" or "#N no" answers: another finish line, something new, new fix rounds, or a design. */
const yesOrNo = (q) => q.finish_line || q.adds || q.reopens || q.design;
/** `adds` is about everything the plan file has new, `reopens` about one side quest and `design` about one board, so the last question stands for the earlier ones. */
const standsFor = (n, q) => n.seq > q.seq && Boolean((n.adds && q.adds) || (n.reopens && n.reopens.quest === q.reopens?.quest) || (n.design && n.design.board === q.design?.board && n.design.canvas === q.design.canvas));

/** All decisions on the board: { made, open, answered, stopped }, each entry { seq, ts, ...decision }. An answered question carries its `question`. */
export function decisionsOf(posts) {
  const all = posts.filter((p) => p.kind === 'decision' && p.decision).map((p) => ({ seq: p.seq, ts: p.ts, ...p.decision }));
  const of = (kind) => all.filter((d) => d.kind === kind);
  // Without an answer the plan was approved as it was: there is nothing left to say yes to.
  const past = (q) => q.design && posts.some((p) => p.kind === 'approved' && p.seq > q.seq);
  const answered = of('answered').map((d) => ({ ...d, question: all.find((q) => q.seq === d.answers) }));
  return { made: of('made'), open: of('ask').filter((q) => !past(q) && !answered.some((a) => a.answers === q.seq) && !of('ask').some((n) => standsFor(n, q))), answered, stopped: of('stopped') };
}

// A line that holds nothing but @names and answers: "@all #2 yes", "#2: Yes.", "#2 no. #3 yes".
const ANSWERS = /^[\s:.,!]*(?:(?:@[\w-]+|#\d+[\s:,.]{1,5}(?:yes|no|ja|nej))(?:[\s:.,!]+|$))+$/i;
/**
 * What this post of the person says to question `n`: true, false, null when that is unclear, undefined when it says nothing.
 * A yes approves something, so it has to stand on a line with nothing but names and answers. A no is found anywhere, as is a yes that is no answer.
 */
function saysTo(n, { text }) {
  const said = (part) => [...part.matchAll(new RegExp(`#${n}[\\s:,.*]{1,5}(yes|no|ja|nej)(?![\\p{L}\\p{N}])`, 'giu'))].map((m) => /^[yj]/i.test(m[1]));
  // Only a line that is read as a whole switch is left out, for its reason. What stands in any other line counts, also
  // in one that only looks like a switch, so that a no is never lost.
  const found = switchesIn(text);
  const whole = (x) => Boolean(x) && !x.problem;
  const own = oneLine(text) ? (whole(found[0]) ? '' : text) : String(text ?? '').split('\n').filter((_, i) => !whole(found[i - 1])).join('\n'); // the block begins at line 1
  const all = said(own);
  if (!all.length) return undefined;
  if (!all.includes(true)) return false;
  const clear = own.split('\n').filter((line) => ANSWERS.test(line)).flatMap(said);
  return !all.includes(false) && clear.length === all.length ? true : null;
}

/** The open question `d` answers. Throws unless the person has written since it was asked. */
export function answeredQuestion(d, posts) {
  const question = decisionsOf(posts).open.find((q) => q.seq === d.answers);
  if (!question) throw new Error(`#${d.answers} is no open question. Open: ${decisionsOf(posts).open.map((q) => `#${q.seq}`).join(', ') || 'none'}.`);
  if (d.in_chat) {
    if (yesOrNo(question)) throw new Error(`#${question.seq} needs the person's own answer: ask them to write ${ownLine(question.seq)} in the Quest panel. What they write in your chat does not count for it.`);
    return { question };
  }
  const reply = posts.find((p) => p.seq === d.person_post);
  if (!reply?.as_person) throw new Error(`#${d.person_post} is not a post by the person. Only they answer #${question.seq}; until then its default holds: ${question.default}`);
  if (reply.seq < question.seq) throw new Error(`#${reply.seq} was written before #${question.seq} was asked. Wait for an answer that comes after it.`);
  if (!yesOrNo(question)) return { question, reply };
  // This is the person's own yes or no, in their words, not the coordinator's reading of them; their latest one counts.
  const last = posts.findLast((p) => p.as_person && p.seq > question.seq && saysTo(question.seq, p) !== undefined);
  if (last && last.seq !== reply.seq) throw new Error(`The person's latest answer to #${question.seq} is #${last.seq}${saysTo(question.seq, last) === null ? `, and it is unclear: ask them to write ${ownLine(question.seq)}` : ': use that one'}.`);
  const approved = saysTo(question.seq, reply) ?? null;
  if (approved === null) throw new Error(`#${reply.seq} does not answer it. ${question.adds ? 'Something new' : question.reopens ? 'New fix rounds: that' : question.design ? 'A design' : 'A new finish line'} needs the person's own answer: ask them to write ${ownLine(question.seq)}.`);
  return { question, reply, approved };
}

/** What to say when this post of the person mentions a yes to an open question and gives none, or null: it must not vanish. */
export function unclearAnswer(post, posts) {
  const asked = decisionsOf(posts).open.filter((q) => yesOrNo(q) && q.seq < post.seq && saysTo(q.seq, post) === null);
  const forms = asked.map((q) => ownLine(q.seq)).join(', and ');
  return asked.length ? `The answer to ${asked.map((q) => `#${q.seq}`).join(' and ')} in #${post.seq} is not clear, so nothing is approved: "${flat(post.text).slice(0, 300)}". A clear one is ${forms}, with no other word on that line.` : null;
}

/** What else changed in the plan file when something was added: said, because the yes is not about that. */
const alsoText = (d) => (d.also === null ? 'The plan you approved is not saved any more, so nobody can say what else changed in the plan file. Only the text above is part of this question; the rest stays not approved.'
  : d.also?.length ? `The plan file also changed: ${d.also.map((t) => `"${t}"`).join(', ')}. That is not part of this question, and it stays not approved.` : '');

/** The board post for a decision; `seq` is the number it gets. */
export function decisionText(d, seq) {
  if (d.kind === 'made') return `Decided: ${d.what}\nWhy: ${d.why}\nEvidence: ${d.evidence}\nUndo: ${d.undo}`;
  if (d.kind === 'ask') return `Question for you: ${d.what}\nWhy it is yours: ${d.why}\n${d.finish_line ? `Finish line you approved:\n${d.was}\nNew finish line:\n${d.finish_line}\n` : ''}${d.text ? `This is what is added, word for word:\n\n${d.text}\n\n` : ''}${alsoText(d) && `${alsoText(d)}\n`}Until you answer: ${d.default}\nThe work goes on around it. To answer, write ${yesOrNo(d) ? ownLine(seq) : `#${seq} and what you want`} in the Quest panel.`;
  if (d.kind === 'answered' && d.in_chat) return `#${d.answers} was answered in the coordinator's chat. The coordinator wrote it down, so this is not a post by the person: "${d.in_chat}"\nNow: ${d.what}`;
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
      ...(switches ? posts.filter((p) => p.kind === 'switched' && !p.decision?.person_post && !made.some((d) => d.switched === p.seq)) : []).map((p) => `- #${p.seq} ${flat(p.text)}. Undo: swarm_switch back`),
    ],
    answered: answered.map(({ question: q, ...d }) => [
      `- #${d.answers} ${flat(q?.what)}`,
      ...(q?.finish_line ? [`Finish line ${d.approved ? 'changed' : 'kept'}. Before: ${flat(q.was)} Asked for: ${flat(q.finish_line)}`] : []),
      ...(alsoText(q ?? {}) ? [alsoText(q)] : []),
      d.in_chat ? `Answered in the coordinator's chat, as the coordinator wrote it down in #${d.seq}: "${flat(d.in_chat)}". ${flat(d.what)}` : `You wrote in #${d.person_post}: "${flat(posts.find((p) => p.seq === d.person_post)?.text)}". ${flat(d.what)}`,
    ].join(' ')),
  };
}

// ---- A switch in the person's own words: one line for each agent, right under "@coordinator" ----
//     switch @test-b: claude sonnet high. Why: "It reads faster."
//     switch @test-b: anyone.
// The panel and the drawing write them, and swarm_switch compares what it is asked to do with them.

const ANYONE = 'anyone';
const MOST_WHY = 200;
const MODEL = /^[A-Za-z0-9._:/\[\]-](?:[A-Za-z0-9 ._:/\[\]-]{0,78}[A-Za-z0-9._:/\[\]-])?$/;
const WHY = '. Why: "'; // the first one ends the choice: no id of a model has a quote mark

/** What was typed as one line of plain text: it can start no line of its own, end the quote or turn the text around. */
const plainWhy = (why) => String(why ?? '').replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, ' ').replace(/"/g, "'").replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim();

/** Why nobody can run so, or null. */
function choiceProblem({ provider, model, effort }) {
  if (!VALID_PROVIDERS.has(provider)) return `the maker has to be claude, codex or agy, and not "${provider}"`;
  if (!MODEL.test(model ?? '')) return 'between the maker and the effort stands the model, as its id in swarm_models';
  const levels = LEVELS[provider] ?? EFFORTS;
  if (![...levels, 'default', 'none'].includes(effort)) return `the effort has to be one of ${levels.join(', ')}, default or none, and not "${effort}"`;
  const own = provider === 'agy' ? /-([a-z]+)$/.exec(model)?.[1] : null; // Antigravity's ids end in their level
  return EFFORTS.includes(own) && own !== effort ? `${model} runs ${own}, and the line says ${effort}` : null;
}

/** One such line: { line, name, to, why, problem? }. `to` is { provider, model, effort } or "anyone", and null with a `problem`. */
function readSwitch(line) {
  const name = /^switch\s+@?([a-z0-9_-]+)/i.exec(line)?.[1].toLowerCase() ?? null; // also of a broken line: it is the newest about them
  const not = (problem) => ({ line, name, to: null, why: '', problem });
  const [, agent, rest] = /^switch @([^\s:]+): ([^]*)$/.exec(line) ?? [];
  if (agent === undefined) return not('it has to begin with "switch @<name>: "');
  try { validateName(agent); } catch { return not(agent === 'coordinator' ? 'the coordinator cannot be switched' : `"${agent}" is no name of an agent`); }
  const at = rest.indexOf(WHY);
  if (at < 0 && !rest.endsWith('.')) return not('it has to end with a period');
  const choice = at < 0 ? rest.slice(0, -1) : rest.slice(0, at);
  const why = at < 0 ? '' : rest.slice(at + WHY.length, -1);
  if (at >= 0 && (!rest.endsWith('"') || rest.length < at + WHY.length + 1 || why.includes('"'))) return not('the reason has to stand between two quote marks, with nothing after them');
  if (why.length > MOST_WHY) return not(`the reason is longer than ${MOST_WHY} characters`);
  if (choice === ANYONE) return { line, name, to: ANYONE, why: plainWhy(why) };
  const words = choice.split(' ');
  if (words[0] === ANYONE) return not('after "anyone" stands no model and no effort');
  if (words.includes('')) return not('one space stands between two words');
  const to = { provider: words[0], model: words.slice(1, -1).join(' '), effort: words.length > 1 ? words.at(-1) : '' };
  const problem = choiceProblem(to);
  return problem ? not(problem) : { line, name, to, why: plainWhy(why) };
}

/**
 * The switch of a message that is one line and nothing else, as the panel's box sends it: "@coordinator switch @x: …". Else
 * null, also with words after its end: that is ordinary text. A line that is only broken is one, and says what is wrong.
 */
function oneLine(text) {
  const line = /^@coordinator (switch @\S+:.*)$/.exec(String(text ?? ''))?.[1]; // "." takes no line break
  if (!line) return null;
  const at = line.indexOf(WHY);
  const after = at < 0 ? /\. /.test(line) : /"./.test(line.slice(at + WHY.length));
  return after ? null : line;
}

/** The switches in a message: that one line, or the unbroken block right under a first line that is exactly "@coordinator". The rest is text. */
export function switchesIn(text) {
  const one = oneLine(text);
  if (one) return [readSwitch(one)];
  const [first, ...lines] = String(text ?? '').split('\n');
  if (first !== '@coordinator') return [];
  const end = lines.findIndex((l) => !l.startsWith('switch '));
  return lines.slice(0, end < 0 ? lines.length : end).map(readSwitch);
}

/** A message without its lines that switch somebody: whom only they name is not written to. */
export const besideSwitches = (text) => (oneLine(text) ? '' : String(text ?? '').split('\n').filter((l) => !/^switch @\S+:/.test(l)).join('\n'));

/** The message that carries these changes: [{ agent, maker, model, effort, why? }]. Throws with what is wrong with one. */
export function switchText(changes) {
  if (!changes.length) throw new Error('There is no change to send.');
  return ['@coordinator', ...changes.map(({ agent, maker, model, effort, why }) => {
    const plain = plainWhy(why);
    const line = `switch @${agent}: ${maker === ANYONE ? ANYONE : `${maker} ${model} ${effort}`}${plain ? `${WHY}${plain}"` : '.'}`;
    const { problem } = line.includes('\n') ? { problem: 'it is more than one line' } : readSwitch(line);
    if (problem) throw new Error(`The change of @${agent} cannot be sent: ${problem}.`);
    return line;
  })].join('\n');
}

/**
 * The person's word behind a switch: { line, to, anyone, why, post }, `line` the name in the plan. `args` is what
 * swarm_switch is asked to do; it has to be what their newest message about this agent says, word for word, and that
 * counts once. `agents` are the lines of the plan: "pill" and "pill-2" share one. Throws with the reason when it is not so.
 */
export function personSwitch({ posts, used, agents }, { person_post, name, provider, model, effort }) {
  const lineOf = (n) => plannedName({ agents }, n) ?? n;
  const line = lineOf(name);
  const about = (p) => (p.as_person ? switchesIn(p.text).filter((x) => x.name && lineOf(x.name) === line) : []);
  const post = posts.find((p) => p.seq === person_post);
  if (!post?.as_person) throw new Error(`#${person_post} is not a post by the person. Only they decide this in the Quest panel; without it a switch is your own decision, with a reason and without person_post.`);
  const found = about(post);
  if (!found.length) throw new Error(`#${person_post} says nothing about @${name}: a switch is the whole message, "@coordinator switch @${name}: <maker> <model> <effort>.", or a line of its own right under "@coordinator".`);
  const newest = posts.findLast((p) => about(p).length);
  if (newest.seq !== post.seq) throw new Error(`#${newest.seq} is the person's newest message about @${name}, so #${post.seq} does not count any more. Use #${newest.seq}.`);
  if (found.length > 1) throw new Error(`#${post.seq} has two lines about @${line}, so nobody knows which one counts. Ask the person to choose again.`);
  if (used.includes(`${post.seq}/${line}`)) throw new Error(`#${post.seq} was used for @${line} already, and it counts once. Another switch needs a new message by the person.`);
  const [{ to, why, problem }] = found;
  if (problem) throw new Error(`#${post.seq} cannot be used for @${name}: ${problem}. An older message does not count any more, so ask the person to choose again.`);
  const wanted = { provider, model, effort };
  if (to !== ANYONE) {
    if (shown(to) !== shown(wanted)) throw new Error(`#${post.seq} says ${shown(to)} for @${name}, and you asked for ${['provider', 'model', 'effort'].map((k) => wanted[k] ?? `no ${k}`).join(' ')}. Give exactly what the person chose.`);
    return { line, to, anyone: false, why, post: post.seq };
  }
  if (!provider || provider === 'auto' || !model || !effort) throw new Error(`#${post.seq} lets you pick for @${name}: give provider, model and effort. It stands as your decision.`);
  const wrong = choiceProblem(wanted);
  if (wrong) throw new Error(`@${name} cannot run so: ${wrong}.`);
  return { line, to: wanted, anyone: true, why, post: post.seq };
}
