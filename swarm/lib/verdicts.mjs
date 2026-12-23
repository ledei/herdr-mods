// Test results: what a tester's post says, which files changed since the commit it was for, and whether the report may go out.

import { isChecker } from './agents.mjs';
import { passLacks, proofRule } from './evidence.mjs';
import { within } from './repos.mjs';

/** How a tester answers, in the words agents read. parseVerdict checks it. */
export const VERDICT_RULE = 'start the post with "VERIFIED <commit> step <number>", "NOT VERIFIED <commit> step <number>" or "INCONCLUSIVE <commit> step <number>", one post for each step (leave the commit out when the folder has no git). INCONCLUSIVE is for what you could not test: it is not a pass. For the finish line of everything together write "whole quest" instead of the step. Work in several repositories: name one commit of each, with commas: "VERIFIED <commit>, <commit> whole quest"';

/** Every step a line names, "whole" for the whole quest: "step 1 and 2", "steps 1, 2", "steps 1-3". */
function stepsIn(line) {
  const lists = [...line.matchAll(/\bstep +(\d{1,3}(?: *(?:and|&|\+|\/) *\d{1,3})*)\b/gi), ...line.matchAll(/\bsteps +(\d{1,3}(?: *(?:and|to|&|\+|\/|,|-|\u2013) *\d{1,3})*)\b/gi)];
  return [...new Set([...lists.flatMap((m) => m[1].match(/\d+/g)), ...(/\bwhole quest\b/i.test(line) ? ['whole'] : [])])];
}

const firstLine = (text) => String(text ?? '').trimStart().split('\n', 1)[0].slice(0, 400);

/** { result, commit, commits, unread, step, steps } from the first line of a post, commit and step null when they are not there (`commits` and `steps`: every one it names, `unread`: other commits on that line, which count for nothing); null when it is no test result. */
export function parseVerdict(text) {
  const line = firstLine(text).replace(/^(?:[\s*_`>#]|@[a-z0-9-]+[:,]?)+/i, '');
  const result = /^(NOT VERIFIED|VERIFIED|INCONCLUSIVE)\b/i.exec(line)?.[1].toUpperCase();
  if (!result) return null;
  const hashes = (text) => text?.match(/\b[0-9a-f]{7,40}\b/gi) ?? [];
  // One short hash in a thousand has no digit: it is one where a commit stands, elsewhere it may be a word.
  const listed = hashes(/^(?:NOT VERIFIED|VERIFIED|INCONCLUSIVE)[\s:*`]+([0-9a-f]{7,40}\b(?:[`*]*(?: *[,&+] *| +and +)[`*]*[0-9a-f]{7,40}\b)*)/i.exec(line)?.[1]);
  const other = hashes(line).find((hash) => /\d/.test(hash)) ?? /\b(?:at|commit)[ `]+([0-9a-f]{7,40})\b/i.exec(line)?.[1];
  const commits = [...new Set((listed.length ? listed : [other]).filter(Boolean).map((hash) => hash.toLowerCase()))];
  const unread = [...new Set(hashes(line).map((hash) => hash.toLowerCase()))].filter((hash) => /\d/.test(hash) && !commits.some((c) => c.startsWith(hash) || hash.startsWith(c)));
  const steps = stepsIn(line);
  return { result, commit: commits[0] ?? null, commits, unread, step: steps[0] ?? null, steps };
}

/** The result the first line of a post states, by whoever and also where it is no test result to save; null when it states none. */
export const resultSaid = (text) => parseVerdict(text)?.result ?? /\b(?:NOT VERIFIED|INCONCLUSIVE)\b/.exec(firstLine(text))?.[0] ?? null;

/**
 * What to save for a post by `member` on a quest under these rules: { verdict, kind, note }, all empty for a post that is
 * no test result. Throws when a tester ends without a readable one, and for one that could not be saved, by whoever: it is
 * never dropped in silence. `commits` is what git said about each commit in the repositories of that step: { git, sha,
 * repo, repos, elsewhere }, with git false when its paths lie in none and null when git did not answer; one entry without
 * sha when the post names none. `needed` are the repositories it needs a result in.
 * `evidence` is what the post brings along on a quest whose approved plan asks for proof,
 * null on an older one. `recipe` is the quest's. `told` is false for one briefed before the approval, whose brief did not have VERDICT_RULE.
 */
export function takeVerdict(member, { text, kind }, { commits = [], needed = [], steps, ownStep = null, told = true, recipe = null, evidence = null }) {
  const [commit] = commits;
  const said = parseVerdict(text);
  const claims = said && (said.commit || said.step || kind === 'done' || kind === 'review');
  const tester = isChecker(member.role) && member.workspace === 'reviewer';
  if (claims && !tester) throw new Error(`Not posted: @${member.name} is here as ${member.role} (workspace ${member.workspace}), so it is no tester and this would not count as a test result. Start the post with other words, and leave the test result to a tester. Was it started to test? Then stop it and start it again with role "tester" and workspace "reviewer".`);
  const refuse = (why) => new Error(`Not posted: ${why}. To give a test result, ${VERDICT_RULE}.`);
  // Read as a "no" by whoever reads it, and saved as nothing: that would be lost in silence.
  if (tester && told && !claims && /\b(?:NOT VERIFIED|INCONCLUSIVE)\b/.test(firstLine(text))) throw new Error(`${refuse(said ? 'it names no step and no commit' : 'its first line has a test result in it, but does not start with it').message} Not a result? Write it without those words in capitals.`);
  if (!claims && !(tester && told && kind === 'done')) return {};
  if (!said) throw refuse('a tester ends with a test result');
  if (said.steps.length > 1) throw refuse(`its first line names ${said.steps.map((s) => (s === 'whole' ? 'the whole quest' : `step ${s}`)).join(' and ')}, and a result is for one. Send one post for each`);
  if (!said.commit && commit?.git !== false) throw refuse('it does not name the commit you tested');
  const step = said.step ?? ownStep;
  if (!step) throw refuse('it does not name the step');
  if (step !== 'whole' && !steps.includes(step)) throw refuse(`step ${step} is not in the plan (${steps.join(', ')})`);
  const what = step === 'whole' ? 'the whole quest' : `step ${step}`;
  for (const [i, { git, sha, repo, repos, elsewhere }] of commits.entries()) {
    if (elsewhere) throw refuse(`the commit ${said.commits[i]} is in ${elsewhere}, and the files of ${what} lie in ${repos.join(' and ')}. Test it there and name a commit of ${repos.length > 1 ? 'one of those' : 'that one'}`);
    if (git && !sha) throw refuse(`git does not know the commit ${said.commits[i]}`);
    if (repo && commits.findIndex((c) => c.repo === repo) !== i) throw refuse(`it names two commits of ${repo}. Give one for each repository`);
  }
  const pass = said.result === 'VERIFIED';
  const spots = said.commits.map((name, i) => ({ commit: commits[i]?.sha ?? name, repo: commits[i]?.repo ?? null }));
  const lacks = pass && evidence ? passLacks(spots.map((s) => s.commit), evidence) : [];
  if (lacks.length) throw new Error(`Not posted: this VERIFIED does not count yet: ${lacks.join('; ')}. ${proofRule(recipe)}.`);
  const named = spots.map((s) => s.repo).filter(Boolean);
  const rest = pass && named.length ? needed.filter((r) => !named.includes(r)) : [];
  const notes = [
    ...(pass ? [] : [`Saved: ${said.result} is not a pass, so ${step === 'whole' ? 'the quest' : `step ${step}`} stays open. Test the fix on its new commit and post again.`]),
    ...(said.unread.length ? [`Not counted as tested: ${said.unread.join(' and ')}. More than one commit goes right after the result, with commas: "${said.result} <commit>, <commit> ${step === 'whole' ? 'whole quest' : `step ${step}`}". Did you test ${said.unread.length > 1 ? 'those' : 'that one'} too? Post it again so.`] : []),
    ...(rest.length ? [`Saved for ${named.join(' and ')}. The files of ${what} also lie in ${rest.join(' and ')}: that needs a result at a commit there too.`] : []),
    ...(commits.some((c) => c.git === null) ? ['Git did not answer, so the commit is saved as you wrote it and looked up when the coordinator reports.'] : []),
  ];
  return {
    // A commit git did not show is kept as the tester wrote it, without a repository: the report says that nobody checked it.
    // The first commit as in every post; `also` has those of the other repositories.
    verdict: { result: said.result, commit: spots[0]?.commit ?? null, step, repo: spots[0]?.repo ?? null, ...(spots.length > 1 ? { also: spots.slice(1) } : {}) },
    ...(pass || kind !== 'done' ? {} : { kind: 'review' }),
    ...(notes.length ? { note: notes.join(' ') } : {}),
  };
}

const specsOf = (paths) => (paths.includes('') ? [] : paths.map((p) => `:(top,literal,icase)${p}`));

/** The files that none of `paths` holds, all inside one repository. */
export function ownedByNobody(files, paths) {
  const owned = paths.map((p) => p.toLowerCase());
  return files.filter((f) => !owned.some((p) => p === '' || f.toLowerCase() === p || f.toLowerCase().startsWith(`${p}/`)));
}

/**
 * What is not in the final commit `sha`, only for `paths`, those the steps own in this checkout: { dirty, ahead,
 * unknown }. `dirty` are uncommitted files, `ahead` branches that go on from a tested commit with changes in those paths,
 * `unknown` what git did not say.
 */
export async function notInFinal(git, sha, paths, tested) {
  const found = { dirty: [], ahead: [], unknown: [] };
  if (!paths.length) return found;
  const status = await git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...specsOf(paths)]);
  if (status.code === 0) found.dirty = status.stdout.split('\0').filter(Boolean).map((e) => e.slice(3));
  else found.unknown.push('uncommitted changes');
  const newer = tested.length ? await git(['for-each-ref', '--no-merged', sha, ...tested.flatMap((c) => ['--contains', c]), '--sort=-committerdate', '--count=20', '--format=%(refname)', 'refs/heads']) : { code: 0, stdout: '' };
  let sure = newer.code === 0;
  for (const ref of newer.stdout.split('\n').filter(Boolean)) {
    const since = await git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', `${sha}...${ref}`, '--', ...specsOf(paths)]);
    const files = since.stdout.split('\0').filter(Boolean);
    // Squashed or picked into the final commit, its files are the same there: then nothing is left out.
    const { code } = since.code === 0 && files.length ? await git(['diff', '--quiet', '--no-ext-diff', sha, ref, '--', ...(files.length > 500 ? specsOf(paths) : files.map((f) => `:(top,literal)${f}`))]) : since;
    if (code === 1) found.ahead.push(ref.replace('refs/heads/', ''));
    else if (code !== 0) sure = false;
  }
  if (!sure) found.unknown.push('newer changes on another branch');
  return found;
}

/**
 * The files under `paths` that differ between the tested commit and the final one; null when git cannot compare them.
 * `git(args)` runs git in the repository and resolves { code, stdout }. Paths git never knew ("read only") say nothing
 * about the step, so then every file counts, as with no paths at all.
 */
export async function changedFiles(git, { from, to, paths }) {
  if (from === to) return [];
  let spec = specsOf(paths);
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

/** Pairs [a, b] of commits where a passed and b failed the same thing, so that somebody has to ask git which came first. `repo` is null when git never showed one of them. */
export function commitsToOrder(posts) {
  const results = posts.filter((p) => p.verdict?.commit);
  return results.filter((p) => p.verdict.result === 'VERIFIED').flatMap((a) => results
    .filter((b) => b.verdict.result === 'NOT VERIFIED' && b.verdict.step === a.verdict.step && (b.verdict.repo === a.verdict.repo || !b.verdict.repo || !a.verdict.repo) && b.verdict.commit !== a.verdict.commit)
    .map((b) => ({ repo: a.verdict.repo && b.verdict.repo, a: a.verdict.commit, b: b.verdict.commit })));
}

/** The posts that can speak about a repository, null for no repository: those about it, and those whose commit git never showed, unless it can only be in another one. */
const about = (posts, repo) => posts.filter(({ verdict: v }) => (v?.repo ? v.repo === repo : !v?.unsure || v.unsure.includes(repo)));

/**
 * The repositories a step needs a result in, [null] when its paths lie in none. Those are where its paths lead now, and
 * each other one where a tester said no or whose result cannot be held against anything any more: neither goes away with a path.
 * A path git said nothing about stands as null too, unless it is in a repository known by an earlier result.
 */
function reposToPass(step, posts, { repos, silent }) {
  const unheard = silent(step.id);
  const homes = repos(step.id);
  const others = posts.filter(({ from, verdict: v }) => v?.step === step.id && v.repo && !homes.includes(v.repo) && !step.owners.includes(from) && (unheard.length || v.gone || v.result === 'NOT VERIFIED')).map((p) => p.verdict.repo);
  const all = [...new Set([...homes, ...others])];
  const open = unheard.some((dir) => !others.some((repo) => within(dir, repo))) || (unheard.length > 0 && posts.some(({ verdict: v }) => v?.step === step.id && v.unsure?.includes(null)));
  return all.length && !open ? all : [...all, null];
}

const buildersOf = (building) => building.flatMap((s) => s.owners);

/** What the testers say about the whole quest, for each repository: a commit in one says nothing about the code in another. */
const wholeByRepo = (building, posts, facts) => [...new Set(posts.filter((p) => p.verdict?.step === 'whole').map((p) => p.verdict.repo))]
  .map((repo) => resultOf(posts.filter((p) => p.verdict?.repo === repo), 'whole', buildersOf(building), facts));

/** The results a report rests on, so the ones whose changed files have to be known: [{ post, step }]. */
export function resultsToCompare(building, posts, facts) {
  const wholes = wholeByRepo(building, posts).map((w) => w.last);
  // A quest that only answers a question has no building step, and its result for the whole is compared all the same.
  if (!building.length) return wholes.filter(Boolean).map((post) => ({ post, step: { id: 'whole', owners: [], owns: [] } }));
  return building.flatMap((step) => [...reposToPass(step, posts, facts).map((repo) => resultOf(about(posts, repo), step.id, step.owners).last), ...wholes].filter(Boolean).map((post) => ({ post, step })));
}

/**
 * Whether the report may go out: { failures, lines, stopped, passed, needs }. A building step needs a VERIFIED by someone who does not
 * own it in each repository its paths lie in, for the code as it is at the end, or a later VERIFIED for the whole quest,
 * or it was stopped with a reason. `changed(post, step)` gives the changed files (see changedFiles);
 * undefined means that nobody looked yet. `stops` are the "stopped" decisions; `stopped` are those that still hold.
 * `passed` has the results each step passed with, by step id: its own, or the one of the whole quest that covers it.
 * `needs` is what the person has to know first. `facts` has what resultOf asks for, and `loose(post)`: the files that no
 * step owns and that changed after that result, null when git cannot compare; `lineSince`: the post that changed the
 * finish line, if one did; `repos(id)` and `bare(id)`: the repositories of a step or "whole", and its paths that lie in
 * none; `cover`: the repositories the whole quest is in, each of which needs a commit in a result for all of it;
 * `here`: the repository of the quest's folder. When git does not answer and the report goes out all the same,
 * `silent(id)` has the folders of a step it said nothing about and `quiet(repo)` is true for such a repository; `unsure` on a verdict lists
 * the repositories that did not say whether they have its commit. Only what git left open there is let through.
 */
export function reportResults(building, posts, stops, changed, facts) {
  const failures = [];
  const lines = [];
  const passed = new Map();
  const needs = [];
  const unseen = []; // results that git could not hold against anything
  const open = new Set(stops.map((d) => d.step));
  const loose = (post) => (post.verdict.repo ? facts.loose(post) ?? null : []);
  const some = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;
  const stopFor = (id, seq) => stops.findLast((d) => (d.step === id || d.step === 'whole') && d.seq > seq);
  const why = ({ last, against }, step, unit = null) => {
    const { repo, gone, unsure } = last.verdict;
    if (against) return `${at(against)}, which is no pass. It stays until @${against.from} passes it, a newer commit is passed, or @${against.from} has left the quest and another tester passes it`;
    if (last.verdict.result !== 'VERIFIED') return `${at(last)}, which is no pass`;
    if (!repo) return !unsure?.includes(unit) && (unit || facts.repos(last.verdict.step).length) ? `${at(last)}, but git never checked that commit` : null;
    if (gone) return `${at(last)}, but ${repo} was moved or deleted, or has lost that commit. Moved? Add its new path to the step's owns in the plan file`;
    const files = changed(last, step);
    if (files === undefined && !facts.quiet(repo)) throw new Error(`A new test result (#${last.seq}) came in while the report was being made: read it, then report again.`);
    if (!files) return facts.quiet(repo) ? null : `${at(last)}, but git cannot compare that commit with the final one`;
    return files.length ? `${at(last)}, but that is older code: ${some(files)} changed since` : null;
  };
  const both = ({ left }) => left.map((p) => `. @${p.from} said ${p.verdict.result}${p.verdict.commit ? ` at ${p.verdict.commit.slice(0, 7)}` : ''} (#${p.seq}) and has left the quest`).join('');
  const whole = resultOf(posts, 'whole', buildersOf(building), facts);
  const wholeStop = stopFor('whole', whole.last?.seq ?? 0);
  const wholes = wholeByRepo(building, posts, facts);
  const passes = wholes.filter((w) => !w.against && w.last?.verdict.result === 'VERIFIED').map((w) => w.last);
  const passIn = (repo) => passes.find((p) => p.verdict.repo === repo);

  const strays = new Map(); // repository -> files that no step owns, changed since a step was tested; null among them: git cannot say
  const noRepo = ({ commit, unsure }) => (unsure ? ', and git did not answer' : commit ? ', but no repository was found to check that commit in' : ', no commit: no repository was found');
  for (const step of building) {
    const units = reposToPass(step, posts, facts);
    const results = units.map((unit) => {
      const label = `step ${step.id} (${step.name})${unit && (units.length > 1 || unit !== facts.here) ? ` in ${unit}` : !unit && units.length > 1 ? ' where git did not answer' : ''}`;
      const own = resultOf(about(posts, unit), step.id, step.owners, facts);
      const problem = own.last ? why(own, step, unit) : 'no result by a tester';
      // One tester of everything covers a step that passed on its own before, never one that nobody tested or that failed.
      const mayCover = own.last && !own.against && own.last.verdict.result === 'VERIFIED';
      const cover = mayCover ? passIn(own.last.verdict.repo) : null;
      const covered = problem && cover && cover.seq > own.last.seq && !why({ last: cover }, step, unit);
      const stop = stopFor(step.id, own.last?.seq ?? 0);
      if (!problem || covered) {
        const by = covered ? cover : own.last;
        const { repo, commit, unsure } = own.last.verdict;
        if (repo) strays.set(repo, new Set([...(strays.get(repo) ?? []), ...(loose(own.last) ?? [null])]));
        // Never as if the step itself was tested at the later commit.
        if (covered) lines.push(`- ${label}: ${problem}. The whole quest was tested later, at ${by.verdict.commit?.slice(0, 7) ?? 'no commit'} by @${by.from} (#${by.seq})${both(own)}`);
        else lines.push(`- ${label}: ${at(by)}${repo ? '' : noRepo(by.verdict)}${both(own)}`);
        if (!repo && !unsure) unseen.push(`- Step ${step.id}, ${commit ? `tested at ${commit.slice(0, 7)} ` : ''}by @${own.last.from}: no repository was found for these files, so this result was not checked.`);
        return by;
      }
      if (stop) lines.push(`- ${label}: stopped (#${stop.seq}). ${problem}`);
      else failures.push(`- ${label}: ${problem}`);
      return null;
    });
    const bare = units[0] ? facts.bare(step.id) : [];
    if (bare.length) lines.push(`- step ${step.id} (${step.name}): no repository was found for ${some(bare)}, so nothing shows which version of ${bare.length > 1 ? 'those' : 'it'} was tested`);
    if (results.includes(null)) continue;
    passed.set(step.id, results);
    open.delete(step.id);
  }
  let unchecked = 'nobody tested the whole quest';
  if (!whole.last) lines.push('- whole quest: nobody checked the finish line on the final commit');
  else {
    // A pass in one repository takes no "no" back in another.
    const no = [whole, ...wholes.filter((w) => w.last?.verdict.repo)].find((w) => w.against || w.last.verdict.result !== 'VERIFIED');
    const strayed = (last) => {
      const since = loose(last);
      if (since?.length) return `${at(last)}, but that is older code: ${some(since)} changed since`;
      return since || facts.quiet(last.verdict.repo) ? null : `${at(last)}, but git cannot compare that commit with the final one`;
    };
    // A commit in one repository says nothing about the code in another.
    const parts = no ? [] : (facts.cover.length ? facts.cover : [whole.last.verdict.repo]).map((repo) => {
      const of = wholes.find((w) => w.last?.verdict.repo === repo);
      const problem = of ? building.filter((step) => !repo || reposToPass(step, posts, facts).includes(repo)).map((step) => why(of, step)).find(Boolean) ?? strayed(of.last) : `nobody tested it at a commit of ${repo}`;
      return { problem, line: `- whole quest${repo && (facts.cover.length > 1 || repo !== facts.here) ? ` in ${repo}` : ''}: ${problem ?? at(of.last)}${of ? both(of) : ''}` };
    });
    const problem = no ? why(no) : parts.map((p) => p.problem).filter(Boolean).join('; ') || null;
    if (no && !wholeStop) failures.push(`- whole quest: ${problem}`);
    else lines.push(...(no ? [`- whole quest: ${problem}${both(whole)}`] : parts.map((p) => p.line)));
    if (!problem && !wholeStop) open.delete('whole');
    unchecked = problem ?? (whole.last.seq < facts.lineSince ? `it changed in #${facts.lineSince}, after ${at(whole.last)}` : null);
  }
  for (const [repo, files] of strays) {
    const since = passIn(repo) ? loose(passIn(repo)) : null;
    // Whatever changed before the whole quest passed was tested with it.
    const left = since ? [...files].filter((f) => (f === null ? since.length : since.includes(f))) : [...files];
    if (!left.length || (facts.quiet(repo) && left.every((f) => f === null))) continue;
    const line = left.includes(null) ? `- git cannot say which files that no step owns changed in ${repo} after the steps were tested`
      : `- ${some(left)} changed after the steps were tested${strays.size > 1 ? ` (in ${repo})` : ''}, and no step owns ${left.length > 1 ? 'them' : 'it'}`;
    if (wholeStop) lines.push(line);
    else failures.push(`${line}: that needs a VERIFIED of the whole quest at a commit with ${left.length > 1 ? 'them' : 'it'}`);
  }
  if (unchecked && !wholeStop) needs.push(`- The finish line was not checked on the final code: ${unchecked}.`);
  return { failures, lines, passed, needs: [...needs, ...unseen], stopped: stops.filter((d, i) => open.has(d.step) && !stops.slice(i + 1).some((later) => later.step === d.step)) };
}
