// Test results: what a tester's post says, which files changed since the commit it was for, and whether the report may go out.
import path from 'node:path';
import { isChecker } from './agents.mjs';
import { normPath } from './gate.mjs';

/** How a tester answers, in the words agents read. parseVerdict checks it. */
export const VERDICT_RULE = 'start the post with "VERIFIED <commit> step <number>", "NOT VERIFIED <commit> step <number>" or "INCONCLUSIVE <commit> step <number>", one post for each step (leave the commit out when the folder has no git). INCONCLUSIVE is for what you could not test: it is not a pass. For the finish line of everything together write "whole quest" instead of the step';

/** Every step a line names, "whole" for the whole quest: "step 1 and 2", "steps 1, 2", "steps 1-3". */
function stepsIn(line) {
  const lists = [...line.matchAll(/\bstep +(\d{1,3}(?: *(?:and|&|\+|\/) *\d{1,3})*)\b/gi), ...line.matchAll(/\bsteps +(\d{1,3}(?: *(?:and|to|&|\+|\/|,|-|\u2013) *\d{1,3})*)\b/gi)];
  return [...new Set([...lists.flatMap((m) => m[1].match(/\d+/g)), ...(/\bwhole quest\b/i.test(line) ? ['whole'] : [])])];
}

/** { result, commit, step, steps } from the first line of a post, each null when it is not there (`steps`: every one it names); null when it is no test result. */
export function parseVerdict(text) {
  const line = String(text ?? '').trimStart().split('\n', 1)[0].slice(0, 400).replace(/^(?:[\s*_`>#]|@[a-z0-9-]+[:,]?)+/i, '');
  const result = /^(NOT VERIFIED|VERIFIED|INCONCLUSIVE)\b/i.exec(line)?.[1].toUpperCase();
  if (!result) return null;
  const commit = line.match(/\b[0-9a-f]{7,40}\b/gi)?.find((hash) => /\d/.test(hash))?.toLowerCase() ?? null;
  const steps = stepsIn(line);
  return { result, commit, step: steps[0] ?? null, steps };
}

/**
 * What to save for a post by `member` on a quest under these rules: { verdict, kind, note }, all empty for a post that is
 * no test result. Throws when a tester ends without a readable one, and for one that could not be saved, by whoever: it is
 * never dropped in silence. `commit` is what git
 * said: { git, sha, repo }. `told` is false for one briefed before the approval, whose brief did not have VERDICT_RULE.
 */
export function takeVerdict(member, { text, kind }, { commit, steps, ownStep = null, told = true }) {
  const said = parseVerdict(text);
  const claims = said && (said.commit || said.step || kind === 'done' || kind === 'review');
  const tester = isChecker(member.role) && member.workspace === 'reviewer';
  if (claims && !tester) throw new Error(`Not posted: @${member.name} is here as ${member.role} (workspace ${member.workspace}), so it is no tester and this would not count as a test result. Start the post with other words, and leave the test result to a tester.`);
  if (!claims && !(tester && told && kind === 'done')) return {};
  const refuse = (why) => new Error(`Not posted: ${why}. To give a test result, ${VERDICT_RULE}.`);
  if (!said) throw refuse('a tester ends with a test result');
  if (said.steps.length > 1) throw refuse(`its first line names ${said.steps.map((s) => (s === 'whole' ? 'the whole quest' : `step ${s}`)).join(' and ')}, and a result is for one. Send one post for each`);
  if (!said.commit && commit?.git !== false) throw refuse('it does not name the commit you tested');
  const step = said.step ?? ownStep;
  if (!step) throw refuse('it does not name the step');
  if (step !== 'whole' && !steps.includes(step)) throw refuse(`step ${step} is not in the plan (${steps.join(', ')})`);
  if (commit?.git && !commit.sha) throw refuse(`git does not know the commit ${said.commit}`);
  const pass = said.result === 'VERIFIED';
  return {
    // Without git nobody can look a commit up, so none is kept.
    verdict: { result: said.result, commit: commit?.git === false ? null : commit?.sha ?? said.commit, step, repo: commit?.repo ?? null },
    ...(pass || kind !== 'done' ? {} : { kind: 'review' }),
    ...(pass ? {} : { note: `Saved: ${said.result} is not a pass, so ${step === 'whole' ? 'the quest' : `step ${step}`} stays open. Test the fix on its new commit and post again.` }),
  };
}

/** The paths of `owns` inside the repository `top`, "" for all of it. */
const inRepo = (owns, { cwd, top }) => owns.map((p) => path.relative(top, path.resolve(cwd, normPath(p, { platform: 'linux' })))).filter((p) => p !== '..' && !p.startsWith(`..${path.sep}`));
const specsOf = (paths) => (paths.includes('') ? [] : paths.map((p) => `:(top,literal,icase)${p.split(path.sep).join('/')}`));

/** `files` of the repository `where.top` that no step owns. */
export function ownedByNobody(files, steps, where) {
  const paths = inRepo(steps.flatMap((s) => [...s.owns, ...(s.addedOwns ?? [])]), where).map((p) => p.split(path.sep).join('/').toLowerCase());
  return files.filter((f) => !paths.some((p) => p === '' || f.toLowerCase() === p || f.toLowerCase().startsWith(`${p}/`)));
}

/**
 * What the checked out folder holds that its last commit does not, only for the paths the steps own: { dirty, ahead }.
 * `dirty` are uncommitted files, `ahead` branches that go on from a tested commit with changes in those paths.
 */
export async function notInHead(git, steps, tested, where) {
  const paths = inRepo(steps.flatMap((s) => [...s.owns, ...(s.addedOwns ?? [])]), where);
  if (!paths.length) return { dirty: [], ahead: [] };
  const entries = (await git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...specsOf(paths)])).stdout.split('\0').filter(Boolean);
  const newer = tested.length ? await git(['for-each-ref', '--no-merged', 'HEAD', ...tested.flatMap((c) => ['--contains', c]), '--sort=-committerdate', '--count=20', '--format=%(refname)', 'refs/heads']) : { stdout: '' };
  const ahead = [];
  for (const ref of newer.stdout.split('\n').filter(Boolean)) {
    if ((await git(['diff', '--quiet', '--no-ext-diff', `HEAD...${ref}`, '--', ...specsOf(paths)])).code === 1) ahead.push(ref.replace('refs/heads/', ''));
  }
  return { dirty: entries.map((e) => e.slice(3)), ahead };
}

/**
 * The files a step owns that differ between the tested commit and the final one; null when git cannot compare them.
 * `git(args)` runs git in the repository `top` and resolves { code, stdout }. Paths git never knew ("read only") or that
 * lie outside the repository say nothing about the step, so then every file counts.
 */
export async function changedFiles(git, { from, to, owns, cwd, top }) {
  if (from === to) return [];
  let spec = specsOf(inRepo(owns, { cwd, top }));
  if (spec.length && !(await git(['log', '-1', '--format=%H', from, to, '--', ...spec])).stdout.trim()) spec = [];
  const diff = await git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', from, to, '--', ...spec]);
  return diff.code === 0 ? diff.stdout.split('\0').filter(Boolean) : null;
}

const at = (p) => `${p.verdict.result}${p.verdict.commit ? ` at ${p.verdict.commit.slice(0, 7)}` : ''} by @${p.from} (#${p.seq})`;

/**
 * What the testers say about one step, or the whole quest, without those who built it: { last, against, left }. A tester's
 * latest word on a commit counts, but an INCONCLUSIVE takes no "no" back and is gone once anyone passed that commit. `against` is another
 * tester who said no to the commit of the last result or a newer one; that one has to be answered first. `left` are those
 * who did and are no longer in the quest: another tester's pass is then enough. `gone(post)` says whether its author is,
 * `older(a, b)` whether commit a comes before b.
 */
function resultOf(posts, id, owners, { gone = () => false, older = () => false } = {}) {
  const said = posts.filter((p) => p.verdict?.step === id && !owners.includes(p.from));
  const replaces = (q, p) => q.from === p.from && !(p.verdict.result === 'NOT VERIFIED' && q.verdict.result === 'INCONCLUSIVE');
  const words = said.filter((p, i) => !said.slice(i + 1).some((q) => replaces(q, p) && q.verdict.commit === p.verdict.commit));
  const all = words.filter((p) => p.verdict.result !== 'INCONCLUSIVE' || !words.some((q) => q.verdict.result === 'VERIFIED' && q.verdict.commit === p.verdict.commit));
  const last = all.at(-1);
  const noes = all.filter((p, i) => p !== last && p.verdict.result === 'NOT VERIFIED' && !all.slice(i + 1).some((q) => replaces(q, p))
    && (p.verdict.commit === last.verdict.commit || older(last.verdict.commit, p.verdict.commit)));
  return { last, against: noes.findLast((p) => !gone(p)), left: noes.filter(gone) };
}

/** Pairs [a, b] of commits where a passed and b failed the same thing, so that somebody has to ask git which came first. */
export function commitsToOrder(posts) {
  const results = posts.filter((p) => p.verdict?.commit);
  return results.filter((p) => p.verdict.result === 'VERIFIED').flatMap((a) => results
    .filter((b) => b.verdict.result === 'NOT VERIFIED' && b.verdict.step === a.verdict.step && b.verdict.repo === a.verdict.repo && b.verdict.commit !== a.verdict.commit)
    .map((b) => ({ repo: a.verdict.repo, a: a.verdict.commit, b: b.verdict.commit })));
}

const buildersOf = (building) => building.flatMap((s) => s.owners);

/** The results a report rests on, so the ones whose changed files have to be known: [{ post, step }]. */
export function resultsToCompare(building, posts) {
  const whole = resultOf(posts, 'whole', buildersOf(building)).last;
  return building.flatMap((step) => [resultOf(posts, step.id, step.owners).last, whole].filter(Boolean).map((post) => ({ post, step })));
}

/**
 * Whether the report may go out: { failures, lines, stopped, needs }. A building step needs a VERIFIED by someone who does not
 * own it, for the code as it is at the end, or a later VERIFIED for the whole quest, or it was stopped with a reason.
 * `final` is the final commit, null without git. `changed(post, step)` gives the changed files (see changedFiles);
 * undefined means that nobody looked yet. `stops` are the "stopped" decisions; `stopped` are those that still hold.
 * `needs` is what the person has to know first. `facts` has what resultOf asks for, and `loose(post)`: the files that no
 * step owns and that changed after that result, and `lineSince`: the post that changed the finish line, if one did.
 */
export function reportResults(building, posts, stops, final, changed, facts = {}) {
  const failures = [];
  const lines = [];
  const needs = [];
  const open = new Set(stops.map((d) => d.step));
  const loose = (post) => (post?.verdict.repo ? facts.loose?.(post) ?? [] : []);
  const some = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;
  const stopFor = (id, seq) => stops.findLast((d) => (d.step === id || d.step === 'whole') && d.seq > seq);
  const why = ({ last, against }, step) => {
    if (against) return `${at(against)}, which is no pass. It stays until @${against.from} passes it, a newer commit is passed, or @${against.from} has left the quest and another tester passes it`;
    if (last.verdict.result !== 'VERIFIED') return `${at(last)}, which is no pass`;
    if (!last.verdict.repo) return final ? `${at(last)}, but git never checked that commit` : null;
    const files = changed(last, step);
    if (files === undefined) throw new Error(`A new test result (#${last.seq}) came in while the report was being made: read it, then report again.`);
    if (files === null) return `${at(last)}, but git cannot compare that commit with the final one`;
    return files.length ? `${at(last)}, but that is older code: ${some(files)} changed since` : null;
  };
  const both = ({ left }) => left.map((p) => `. @${p.from} said ${p.verdict.result}${p.verdict.commit ? ` at ${p.verdict.commit.slice(0, 7)}` : ''} (#${p.seq}) and has left the quest`).join('');
  const whole = resultOf(posts, 'whole', buildersOf(building), facts);
  const wholeStop = stopFor('whole', whole.last?.seq ?? 0);
  const strays = new Set();
  for (const step of building) {
    const label = `step ${step.id} (${step.name})`;
    const own = resultOf(posts, step.id, step.owners, facts);
    const problem = own.last ? why(own, step) : 'no result by a tester';
    // One tester of everything covers a step that passed on its own before, never one that nobody tested or that failed.
    const mayCover = own.last && !own.against && own.last.verdict.result === 'VERIFIED' && whole.last?.seq > own.last.seq;
    const covered = problem && whole.last && mayCover && !why(whole, step);
    const stop = stopFor(step.id, own.last?.seq ?? 0);
    if (!problem || covered) {
      const by = covered ? whole.last : own.last;
      for (const file of loose(own.last)) strays.add(file);
      // Never as if the step itself was tested at the later commit.
      if (covered) lines.push(`- ${label}: ${problem}. The whole quest was tested later, at ${by.verdict.commit?.slice(0, 7) ?? 'no commit'} by @${by.from} (#${by.seq})${both(own)}`);
      else lines.push(`- ${label}: ${at(by)}${by.verdict.repo ? '' : ', no commit: this folder has no git'}${both(own)}`);
      open.delete(step.id);
    } else if (stop) lines.push(`- ${label}: stopped (#${stop.seq}). ${problem}`);
    else failures.push(`- ${label}: ${problem}`);
  }
  let unchecked = 'nobody tested the whole quest';
  if (!whole.last) lines.push('- whole quest: nobody checked the finish line on the final commit');
  else {
    const no = whole.against ?? (whole.last.verdict.result === 'VERIFIED' ? null : whole.last);
    const since = loose(whole.last);
    const problem = no ? why(whole) : building.map((step) => why(whole, step)).find(Boolean) ?? (since.length ? `${at(whole.last)}, but that is older code: ${some(since)} changed since` : null);
    if (no && !wholeStop) failures.push(`- whole quest: ${problem}`);
    else lines.push(`- whole quest: ${problem ?? at(whole.last)}${both(whole)}`);
    if (!problem && !wholeStop) open.delete('whole');
    unchecked = problem ?? (whole.last.seq < facts.lineSince ? `it changed in #${facts.lineSince}, after ${at(whole.last)}` : null);
    if (!no) for (const file of strays) if (!since.includes(file)) strays.delete(file);
  }
  if (strays.size) {
    const line = `- ${some([...strays])} changed after the steps were tested, and no step owns ${strays.size > 1 ? 'them' : 'it'}`;
    if (wholeStop) lines.push(line);
    else failures.push(`${line}: that needs a VERIFIED of the whole quest`);
  }
  if (unchecked && !wholeStop) needs.push(`- The finish line was not checked on the final code: ${unchecked}.`);
  return { failures, lines, needs, stopped: stops.filter((d, i) => open.has(d.step) && !stops.slice(i + 1).some((later) => later.step === d.step)) };
}
