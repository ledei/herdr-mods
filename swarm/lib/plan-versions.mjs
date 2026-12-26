// The team hears a changed plan before the person does. Every text the coordinator sends is a version; each agent answers
// it with one line, and until then the plan is not proposed. Nothing here reads a file: the engine does, under the lock.
import { beforeApproval } from './gate.mjs';

/** Only quests made since these rules, and only until the approval: after it side coordinators add to the plan file. */
export const teamAnswers = (plan) => plan?.rules >= 2 && plan.approval !== false && plan.recipe !== 'question' && beforeApproval(plan);

const ANSWER = /^(?:[\s*_`>#]|@[a-z0-9_-]+(?![a-z0-9_-])[:,]?)*v(\d{1,6})[ \t*_`]+(fine|change)\b([^]*)$/i;
// What may follow the word: "fine?" and "fine-print" are no answer.
const CLEAR = /^[*_`]*(?:$|[\s,.:;!()\u2013\u2014])(?![\s\p{P}]*\?)/u;
/** An answer about a version: { n, verdict, says }, null for any other post. `says` is false when it is not clear, or nothing stands beside the verdict. */
export function readAnswer(text) {
  const [, n, verdict, rest] = ANSWER.exec(String(text ?? '')) ?? [];
  return n === undefined ? null : { n: Number(n), verdict: verdict.toLowerCase(), says: CLEAR.test(rest) && (rest.match(/[\p{L}\p{N}]+/gu) ?? []).length > 1 };
}

const MOST_CELLS = 4_000_000;
/** The lines that went and came between two texts, in order: [{ sign, at, text }], `at` the line number in its own text. */
export function changedLines(before, after) {
  const [a, b] = [before.split('\n'), after.split('\n')];
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let end = 0;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [rows, cols] = [a.length - top - end, b.length - top - end];
  // shortcut: a rewrite of thousands of lines is shown as all of the old and then all of the new, because this runs under the lock.
  const small = rows * cols <= MOST_CELLS;
  const wide = cols + 1;
  const same = small ? new Uint32Array((rows + 1) * wide) : null; // how many lines the rest of both have in common
  for (let i = rows - 1; small && i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) same[i * wide + j] = a[top + i] === b[top + j] ? same[(i + 1) * wide + j + 1] + 1 : Math.max(same[(i + 1) * wide + j], same[i * wide + j + 1]);
  }
  const out = [];
  for (let i = 0, j = 0; i < rows || j < cols;) {
    if (small && i < rows && j < cols && a[top + i] === b[top + j]) { i++; j++; continue; }
    if (j >= cols || (i < rows && (!small || same[(i + 1) * wide + j] >= same[i * wide + j + 1]))) out.push({ sign: '-', at: top + ++i, text: a[top + i - 1] });
    else out.push({ sign: '+', at: top + ++j, text: b[top + j - 1] });
  }
  return out;
}

/** The lines that went and of which the new text has fewer copies, indentation included: a line that only moved is not lost. */
export const lostLines = (before, after) => {
  const fewer = new Map();
  for (const l of before.split('\n')) fewer.set(l, (fewer.get(l) ?? 0) + 1);
  for (const l of after.split('\n')) fewer.set(l, (fewer.get(l) ?? 0) - 1);
  return changedLines(before, after).filter((l) => l.sign === '-' && l.text.trim() && fewer.get(l.text) > 0);
};

const MOST_SHOWN = 12_000; // characters: a message to an agent travels as one argument of a command
/** Whether showLines leaves nothing out. */
export const fitsWhole = (lines) => lines.reduce((sum, l) => sum + l.text.length + 12, 0) <= MOST_SHOWN;
/** Changed lines as a block for a post, or all of them with `most` Infinity, in a fence that no line of the plan closes. */
export function showLines(lines, most = MOST_SHOWN) {
  const shown = [];
  let size = 0;
  for (const l of lines) {
    size += l.text.length + 12;
    if (size > most) break;
    shown.push(`${String(l.at).padStart(4)} ${l.sign} ${l.text}`);
  }
  const fence = '`'.repeat(shown.reduce((long, l) => (l.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), long), 2) + 1);
  return [`${fence}diff`, ...shown, fence, ...(shown.length < lines.length ? [`and ${lines.length - shown.length} more changed lines, too many for one message.`] : [])].join('\n');
}

/**
 * Where the team stands. `list` holds the versions, oldest first: { n, seq, why, first, typo, switched }, `seq` the newest post when it was made.
 * `first` is the plan that was proposed before anything was sent: it asks only who joined after it. A typo asks nobody, and
 * neither does `switched`, where the person chose another model for the agent it names.
 * An answer is a post with `version` { n, verdict, brief }, `brief` telling two agents of one name apart.
 * Returns { newest, asks, answered(name), owing, open, excused, stopped }: `asks` the version that waits for answers, `open` the
 * posts that want a change and got neither a later version nor a no.
 */
export function teamState({ list, excused, noes }, members, posts) {
  const newest = list.at(-1) ?? null;
  const asks = list.findLast((v) => !v.typo && !v.switched) ?? null;
  const answers = posts.filter((p) => p.version);
  const answered = (name) => answers.reduce((n, p) => (p.from === name && p.version.brief === members[name].briefSeq ? Math.max(n ?? 0, p.version.n) : n), null);
  const asked = asks ? Object.keys(members).filter((name) => !asks.first || members[name].briefSeq > asks.seq) : [];
  const silent = asked.filter((name) => !(answered(name) >= asks.n));
  const alive = (name) => members[name].status !== 'killed';
  const excuseOf = (name) => excused.find((e) => e.n === asks.n && e.name === name && e.briefSeq === members[name].briefSeq);
  const takenBack = (change) => answers.some((p) => p.seq > change.seq && p.from === change.from && p.version.brief === change.version.brief && p.version.verdict === 'fine' && p.version.n >= change.version.n);
  return {
    newest,
    asks,
    answered,
    owing: silent.filter((name) => alive(name) && !excuseOf(name)),
    open: answers.filter((p) => p.version.verdict === 'change' && !(asks?.seq >= p.seq) && !noes.some((no) => no.post === p.seq) && !takenBack(p)),
    excused: silent.filter(alive).map(excuseOf).filter(Boolean),
    stopped: silent.filter((name) => !alive(name)),
  };
}
