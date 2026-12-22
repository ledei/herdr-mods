// The recipes a quest can follow: build, bug or question, and on top of the first two a challenge by several models and
// rivals. Pure: the plan, the agents, the quota and the model list belong to the caller. A quest that names no recipe
// gets nothing from here. What only a coordinator can judge is in skill/quest/recipes.md.
import { isChecker, parseAgents, plannedName } from './agents.mjs';
import { LEVELS, bare, flat, list } from './evidence.mjs';
import { FENCE, beforeApproval, section } from './gate.mjs';

export const RECIPES = ['build', 'bug', 'question'];

const line = (text) => flat(text, 300);
/** A value for the tests below: without marks, quotes, brackets and the closing full stop. What is saved keeps them. */
const plain = (text) => String(text ?? '').replace(/[`*"'“”‘’«»()[\]{}_]/g, '').trim().replace(/\.$/, '');
const isNone = (text) => /^none$/i.test(plain(text));
/** Whether a field says something: not left empty, not only the template's "<...>", not a word that says nothing. */
const says = (text) => !/^(?:(?:none|no|yes|unknown|tbd|todo|n\/a|[-–—?])?|(?:<[^>]*>[\s.:]*)+)$/i.test(plain(text));

// ---- The plan's "## Recipe" section ----

const FIELD = /^(?:[-*+]\s+)?[*`]*(kind|others depend on|fails|not reproduced|rivals)[*`]*\s*:[*`]*\s*(.*)$/i;
const ITEM = /^(?:[-*+]|\d+[.)])\s/;
const TITLE = /^(?:\d+[.):]*\s+)?(?:the\s+)?recipes?\s*(?:[:(#].*)?$/i; // nothing but the word
const NOT_JUST_NONE = /^(?:none|nothing|nobody|no|not)\b(?!-)/i;
const RENAME = 'or give your section another heading';
const FAILS = 'the plan of a bug shows the command or the steps that make it fail: "- fails: <command or steps, and what goes wrong>", with longer steps indented or in a code block below it. Could it not be reproduced? Then "- not reproduced: <what was tried>"';
const RIVALS = '"- rivals: <the choice>. Agents: <two or three names>. Judge: <name>. Why: <why it is hard to undo>. Cost: <extra quota>"';
/** What to do with a plan that says question in a quest that was not started as one. */
const AS_QUESTION = 'the plan says that this is a question, and those have no plan: call swarm_plan with recipe: "question", then post the answer with swarm_report';
/** Why a question is not proposed. */
export const NO_PLAN = 'a question has no plan to approve: post the answer with swarm_report. Does the person want it built? Call swarm_plan with recipe: "build" or "bug" first';

const NOTHING = { kind: null, dependsOn: null, fails: null, notReproduced: null, rivals: null };

function readRivals(value) {
  const [choice, ...rest] = value.split(/\b(agents|judge|why|cost)\s*:/i);
  const part = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i].toLowerCase();
    if (Object.hasOwn(part, key)) return { problem: `the rivals line has ${key[0].toUpperCase()}${key.slice(1)} twice: keep one` };
    part[key] = bare(rest[i + 1]).replace(/[.;,]$/, '');
  }
  const name = (x = '') => bare(x).replace(/^@/, '').toLowerCase();
  const agents = String(part.agents ?? '').split(/,|\band\b/i).map(name).filter(Boolean);
  const twice = agents.find((n, i) => agents.indexOf(n) < i);
  if (twice) return { problem: `the rivals line names @${twice} twice: rivals are two or three different agents` };
  const rivals = { choice: bare(choice).replace(/[.;,]$/, ''), agents, judge: name(part.judge), why: part.why, cost: part.cost };
  const missing = [!says(rivals.choice) && 'the choice', !agents.length && 'Agents', !rivals.judge && 'Judge', !says(rivals.why) && 'Why', !says(rivals.cost) && 'Cost'].filter(Boolean);
  if (missing.length) return { problem: `the rivals line lacks ${missing.join(', ')}: write ${RIVALS}` };
  if (agents.length < 2 || agents.length > 3) return { problem: `rivals are two or three different agents, and the plan names ${agents.length}` };
  return { rivals };
}

const BREAK = '\0';

/**
 * The sections about a recipe that hold one of our fields, and `odd`: the title of one that section() does not find as
 * "Recipe". A project may be about recipes, so a section without our fields is ordinary text.
 */
function recipeSections(text) {
  const hasField = (body) => body.split('\n').some((l) => FIELD.test(l.trim()));
  const titles = [];
  let fence = null;
  // section() joins all that start with "Recipe", so each gets a line that shows where it begins.
  const marked = text.split('\n').flatMap((raw) => {
    const mark = FENCE.exec(raw)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; }
    const title = fence ? null : /^#{1,6}\s+(.*)$/.exec(raw.trimEnd())?.[1];
    if (title && /^recipe/i.test(title)) return [raw, BREAK];
    if (title && TITLE.test(title.replace(/[*_`]/g, '').trim())) titles.push(title);
    return [raw];
  }).join('\n');
  return { bodies: (section(marked, 'Recipe') ?? '').split(BREAK).filter(hasField), odd: titles.find((title) => hasField(section(text, title) ?? '')) };
}

/** The fields of one section as written, added to `said`, and what is wrong with its lines. Only indented lines and code blocks go on with a field. */
function readFields(body, said) {
  const problems = [];
  let field = null;
  let fence = null;
  const more = (text) => { if (field) said[field] += `\n${text}`; };
  for (const raw of body.split('\n')) {
    const text = raw.trim();
    const mark = FENCE.exec(raw)?.[1];
    if (mark && (!fence || mark === fence)) fence = fence ? null : mark;
    else if (fence) more(text);
    else if (/^\s+\S/.test(raw)) {
      const inside = FIELD.exec(text)?.[1];
      if (inside) problems.push(`"${line(text)}" in "## Recipe" is indented, so it belongs to the line above: put "- ${inside.toLowerCase()}:" at the start of the line`);
      else more(text);
    } else if (FIELD.test(raw)) {
      const [, key, value] = FIELD.exec(raw);
      field = key.toLowerCase();
      if (Object.hasOwn(said, field)) problems.push(`"## Recipe" has ${field} twice: keep one`);
      said[field] = value;
    } else if (text) {
      if (ITEM.test(raw)) problems.push(`"${line(raw)}" in "## Recipe" is not readable: use kind, others depend on, fails, not reproduced or rivals, and indent the steps under fails, ${RENAME}`);
      else if (field && !text.startsWith('#')) problems.push(`"${line(raw)}" in "## Recipe" comes after ${field} and would be lost: indent it if it belongs to ${field}, else put it above the first field`);
      field = null;
    }
  }
  return problems;
}

/**
 * What the plan says about its recipe: { kind, dependsOn, fails, notReproduced, rivals, problems }, or null when it does
 * not speak of one. Save it at the approval: that copy is what counts afterwards.
 */
export function readRecipe(text) {
  const { bodies, odd } = recipeSections(String(text ?? ''));
  if (odd !== undefined) return { ...NOTHING, problems: [`"## ${line(odd)}" cannot be read as the plan's recipe: write the heading as "## Recipe", ${RENAME}`] };
  if (!bodies.length) return null;
  const said = {};
  const problems = bodies.flatMap((body) => readFields(body, said));
  const given = (key) => (says(said[key]) ? said[key].trim() : null);
  const depends = given('others depend on');
  const unclear = depends && NOT_JUST_NONE.test(plain(depends));
  const kind = bare(said.kind ?? '').toLowerCase();
  const recipe = { ...NOTHING, kind: RECIPES.includes(kind) ? kind : null, dependsOn: unclear ? null : depends, fails: given('fails'), notReproduced: given('not reproduced'), problems };
  if (!recipe.kind) problems.push(`${kind ? `"${line(kind)}" is no recipe` : '"## Recipe" names none'}: write "- kind: " and ${RECIPES.join(', ')}, ${RENAME}`);
  if (unclear) problems.push(`"- others depend on: ${line(depends)}" can mean two things: write only "none", or what relies on it`);
  else if (!recipe.dependsOn && !isNone(said['others depend on'])) problems.push('"## Recipe" does not say what else relies on the work: write "- others depend on: <the format, API or command that other code uses>", or none');
  if (recipe.kind === 'bug') {
    if (recipe.fails && recipe.notReproduced) problems.push('the plan says both how the bug fails and that it could not be reproduced: keep the one that is true');
    else if (!recipe.fails && !recipe.notReproduced) problems.push(FAILS);
  }
  if (said.rivals !== undefined && !isNone(said.rivals)) {
    const { rivals, problem } = readRivals(said.rivals);
    if (problem) problems.push(problem);
    else recipe.rivals = rivals;
  }
  return recipe;
}

/** The plan check for recipes, shaped like the others in PLAN_CHECKS. `plan.recipe` is the one the quest was started with. */
export function recipeFailures(text, { plan = {} } = {}) {
  const recipe = readRecipe(text);
  const started = plan.recipe;
  if (started === 'question') return [NO_PLAN];
  if (recipe?.kind === 'question') return [AS_QUESTION];
  if (!recipe) return started ? [`this quest was started as "${started}", and the plan has no "## Recipe" section that can be read: write that heading with "- kind: ${started}" below it`] : [];
  const agents = recipe.rivals && parseAgents(text)?.agents;
  return [
    ...recipe.problems,
    ...(started && recipe.kind && recipe.kind !== started ? [`this quest was started as "${started}" and the plan says "${recipe.kind}": change the plan, or call swarm_plan with recipe: "${recipe.kind}"`] : []),
    ...(agents ? rivalProblems(recipe.rivals, agents) : []),
  ];
}

/** Throws when a quest cannot get this recipe now. `plan` is null for a new quest; else `file` is what readMembers gives. */
export function checkRecipe(plan, recipe, file) {
  if (!RECIPES.includes(recipe)) throw new Error(`recipe "${line(recipe)}" is none of ${RECIPES.join(', ')}.`);
  if (!plan) return;
  if (!plan.rules) throw new Error('recipe is for quests with a plan the person approves, made after this rule: this one is older, or has its approval switched off.');
  if (plan.recipe !== 'question' && !beforeApproval(plan)) throw new Error('The plan is approved: its recipe cannot change any more.');
  const members = file?.members;
  if (!members) throw new TypeError('checkRecipe needs the answer of readMembers, to see who can change files');
  const writers = Object.keys(members).filter((name) => members[name].status !== 'killed' && members[name].workspace !== 'reviewer');
  if (recipe === 'question' && writers.length) throw new Error(`In a question nobody can change files, and ${writers.map((n) => `@${n}`).join(', ')} can. Stop them first.`);
}

// ---- Question ----

/** The error for an agent that cannot start: words for the person, and in `todo` what an agent does. */
export const notStarted = (name, why, todo) => Object.assign(new Error(`@${name} was not started: ${why}.`), { todo });

/** Why an agent cannot start in this workspace, or null. In a question nobody writes, whatever the stage and the approval. */
export const startRefusal = (plan, workspace, name) => (plan?.recipe === 'question' && workspace !== 'reviewer'
  ? notStarted(name, 'this quest is a question, so no agent can change files', 'Use workspace: "reviewer". Does the person want it built? Call swarm_plan with recipe: "build" or "bug"; it then needs a plan and their approval.')
  : null);

/** What the answer to a question lacks before it can be posted, in plain words; empty when it is complete. */
export const answerLacks = (text) => [
  ['Answer', 'what you found, in a few sentences', true],
  ['Sources', 'one line for each file with its line, page, commit or command it rests on'],
  ['Recommendation', 'what you would do, and why', true],
].filter(([title, , yesNo]) => !(section(text, title) ?? '').split('\n').map((l) => l.replace(/^\s*[-*]\s/, ''))
  .some((l) => says(l) || (yesNo && /^(?:yes|no)\.?$/i.test(bare(l))))).map(([title, what]) => `"## ${title}" is missing or says nothing: ${what}`);

// ---- Challenge ----

/** How a challenger sends what it found, in the words agents read. */
export const FINDINGS_RULE = 'send findings: [{ what, security, shown }] with swarm_post, one entry for each thing that is wrong: what it is and where, security: true for a security problem, and in shown the command or steps that make it fail, so try to make it fail. what and shown have at most 300 characters each, security is true or false, and there is no other key. [] says that you found nothing. After the approval also send proofs with check: "challenge". You give no test result'

/**
 * Why several models have to challenge the plan and the finished code; empty when they do not. `level` is proofLevel's
 * answer, so what counts as sensitive is decided there and only there. `recipe` is readRecipe's, null for a plan without
 * one. Throws on anything else, since an empty answer would then say that no challenge is needed.
 */
export function challengeReasons({ level, recipe } = {}) {
  if (!LEVELS.includes(level?.level) || !Array.isArray(level.why)) throw new TypeError('challengeReasons needs the whole answer of proofLevel as level');
  if (recipe !== null && recipe?.dependsOn === undefined) throw new TypeError('challengeReasons needs the answer of readRecipe as recipe, or null');
  return [
    ...(['Strict', 'Formal'].includes(level.level) ? level.why : []),
    ...(recipe?.dependsOn ? [`other code depends on it: ${line(recipe.dependsOn)}`] : []),
  ];
}

const numbers = (ids) => ids.map((id) => `#${id}`).join(', ');
const foundBy = (f) => `${f.models} model${f.models === 1 ? '' : 's'}${f.security ? ', security' : ''}`;

/**
 * The findings of a challenge, those of most models first: { problems, open, left, lines }. A finding is { what, by: [{ provider,
 * model }], security, shown, outcome: "acted on" or "dismissed", why, checked }: `shown` is the command or steps that
 * show it failing, `checked` how a dismissed one was tried. `open` are those without a valid outcome; `blocks` says
 * whether the work waits for it. `lines` and `left`, the ones not answered, are for the report.
 */
export function weighFindings(findings) {
  const read = list(findings).map((f) => {
    const by = list(f.by);
    const known = by.filter((m) => line(m?.provider) && line(m?.model));
    const models = differentModels(known).length;
    const checked = says(line(f.checked)) ? line(f.checked) : '';
    const lacks = !models || known.length < by.length ? 'it does not say which model found it: give provider and model of each'
      : !['acted on', 'dismissed'].includes(f.outcome) ? 'it has to be acted on or dismissed'
        : f.outcome === 'acted on' ? null
          : !says(line(f.why)) ? 'it was dismissed without a why'
            : (f.security || f.shown) && !checked ? `${f.security ? 'a security problem is always checked' : 'it was shown failing'}, so say in checked what you ran or read that proves it wrong`
              : null;
    return { ...f, models, checked, lacks, blocks: Boolean(f.security || f.shown || models > 1) };
  }).sort((a, b) => b.models - a.models);
  const open = read.filter((f) => f.lacks);
  return {
    open,
    problems: open.map((f) => `${f.ids ? `${numbers(f.ids)} ` : ''}"${line(f.what)}": ${f.lacks}`),
    left: open.map((f) => `- Not answered, found by ${foundBy(f)}: ${line(f.what)}${f.ids ? ` (${numbers(f.ids)})` : ''}`),
    lines: read.filter((f) => !f.lacks).map((f) => `- ${f.outcome === 'dismissed' ? 'Dismissed' : 'Acted on'}, found by ${foundBy(f)}: ${line(f.what)}${f.why ? `. Why: ${line(f.why)}` : ''}${f.checked ? `. Checked: ${f.checked}` : ''}`),
  };
}

const MAX_FINDINGS = 40;

/**
 * What the posts say about a challenge: { findings, by }. A post of whoever looked has `findings: { by, found, step }`, with
 * `challenger` when that was its role and `plan` when there was a plan to challenge, and each of those is numbered "<post>.<place>"; one of the coordinator has `findings: { answers }`, and `same` in an answer are
 * the numbers it is about. The last answer to a number counts. `findings` is for weighFindings, `by` are those who looked: { name, provider, model, seq, challenger, plan }.
 */
export function gatherFindings(posts) {
  const having = posts.filter((p) => p.findings);
  const answerTo = new Map(having.flatMap((p) => list(p.findings.answers)).flatMap((a) => a.same.map((id) => [id, a])));
  const found = having.flatMap(({ seq, findings: { by, found, step = null } }) => list(found).map((f, i) => ({ ...f, by, step, id: `${seq}.${i + 1}` })));
  const findings = [...Map.groupBy(found, (f) => answerTo.get(f.id) ?? f.id).values()].map((same) => {
    const { outcome, why, checked } = answerTo.get(same[0].id) ?? {};
    return { ids: same.map((f) => f.id), what: same[0].what, by: same.map((f) => f.by), steps: same.map((f) => f.step), security: same.some((f) => f.security), shown: same.find((f) => f.shown)?.shown, outcome, why, checked };
  });
  return { findings, by: having.filter((p) => p.findings.by).map(({ from, seq, findings: { by, challenger = false, plan = false } }) => ({ name: from, ...by, seq, challenger, plan })) };
}

const FINDING = { keys: ['what', 'security', 'shown'], form: 'Give each as { what, security, shown }: what is wrong and where, security: true for a security problem, and in shown the command or steps that make it fail. Leave out what does not apply' };
const ANSWER = { keys: ['same', 'outcome', 'why', 'checked'], form: 'You answer the findings of others, each as { same, outcome, why, checked }: same: ["12.1", "14.2"] has the numbers of those that say the same thing, outcome is "acted on" or "dismissed", why says why, and checked what you ran or read. Leave out what does not apply' };
const MAX_CHARS = 300;

/**
 * The `findings` of a post as they are saved. `by` is the model of the challenger who sends them, null for the coordinator,
 * who answers those in `posts`. Throws on what cannot be read or does not count, with all that is wrong at once: nothing
 * is left out in silence.
 */
export function readFindings(given, { by, posts }) {
  const { keys, form } = by ? FINDING : ANSWER;
  const refuse = (why) => new Error(`Not posted: ${why}.`);
  if (!Array.isArray(given)) throw refuse('findings has to be a list');
  if (given.length > MAX_FINDINGS) throw refuse(`findings has ${given.length} entries, at most ${MAX_FINDINGS}: put the ones that matter in this post`);
  const wrong = [];
  const entries = given.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {}));
  const which = (i) => `${by ? 'finding' : 'answer'} ${i + 1}`;
  /** The text of a field, undefined when it is not there. */
  const text = (x, i, key) => {
    if (x[key] == null) return undefined;
    const said = typeof x[key] === 'string' ? flat(x[key], Infinity) : '';
    if (!says(said)) wrong.push(`${which(i)}: ${key} says nothing`);
    else if (said.length > MAX_CHARS) wrong.push(`${which(i)}: ${key} is over ${MAX_CHARS} characters (${said.length}), so say it shorter and put the rest in the text of the post`);
    return said;
  };
  const only = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  const known = by ? [] : gatherFindings(posts).findings.flatMap((f) => f.ids);
  const read = entries.map((x, i) => {
    const odd = Object.keys(x).filter((key) => !keys.includes(key));
    if (odd.length) wrong.push(`${which(i)} has ${odd.slice(0, 5).map((key) => `"${line(key)}"`).join(', ')}, which nobody would read`);
    if (by) {
      if (x.what == null || !says(line(x.what))) wrong.push(`${which(i)} does not say what is wrong`);
      if (x.security != null && typeof x.security !== 'boolean') wrong.push(`${which(i)}: security is true or false, not ${line(JSON.stringify(x.security))}`);
      return only({ what: says(line(x.what)) ? text(x, i, 'what') : undefined, security: x.security || undefined, shown: text(x, i, 'shown') });
    }
    const listed = Array.isArray(x.same) && x.same.length > 0 && x.same.every((id) => typeof id === 'string');
    if (!listed) wrong.push(`${which(i)}: same has to be a list with the numbers as text`);
    const same = listed ? [...new Set(x.same.map((id) => id.trim().replace(/^#/, '')))] : [];
    const none = same.filter((id) => !known.includes(id));
    if (none.length) wrong.push(`there is no finding ${none.map((id) => `#${line(id)}`).join(', ')}. There ${known.length ? `are ${numbers(known)}` : 'are none yet'}`);
    return { same, outcome: x.outcome, ...only({ why: text(x, i, 'why'), checked: text(x, i, 'checked') }) };
  });
  if (by) {
    if (wrong.length) throw refuse(`${wrong.join('; ')}. ${form}`);
    return { by, found: read };
  }
  const all = read.flatMap((a) => a.same);
  const twice = [...new Set(all.filter((id, i) => all.indexOf(id) < i))];
  if (twice.length) wrong.push(`${numbers(twice)} is in two of your answers: give each number one`);
  const { problems } = weighFindings(gatherFindings([...posts, { findings: { answers: read } }]).findings.filter((f) => all.includes(f.ids[0])));
  if (wrong.length) throw refuse(`${[...wrong, ...problems].join('; ')}. ${form}`);
  if (problems.length) throw refuse(problems.join('; '));
  return { answers: read };
}

/** The lines a post gets for its saved findings, so that whoever reads the board sees them with their numbers. */
export const findingsText = ({ found, answers }, seq) => (found
  ? `Findings:${found.length ? '' : ' none'}${found.map((f, i) => `\n- #${seq}.${i + 1}${f.security ? ' (security)' : ''}: ${f.what}${f.shown ? `. Shown: ${f.shown}` : ''}`).join('')}`
  : `Findings:${answers.map((a) => `\n- ${numbers(a.same)}: ${a.outcome}${a.why ? `. Why: ${a.why}` : ''}${a.checked ? `. Checked: ${a.checked}` : ''}`).join('')}`);

/**
 * Whether these agents ({ name, provider, model }, as they ran) are a challenge by several models: { ok, text }. That takes
 * two agents on two models. One that nobody knows the model of is no second one. Their order makes no difference.
 */
export function severalModels(team) {
  const known = team.filter((m) => m?.provider && m.model);
  const models = differentModels(known);
  if (!models.length) return { ok: false, text: 'Nobody looked for what is wrong.' };
  if (!known.some((a) => known.some((b) => b.name !== a.name && !sameModel(a, b)))) {
    // Those on "default" may be on one of these models, or not: whoever reads this has to know that they looked too.
    const unsure = known.filter((m) => unnamed(m) && !models.includes(m));
    const looked = `${unsure.length ? 'is known to have looked' : 'looked'} for what is wrong`;
    const who = models.length === 1 ? `Only ${shown(models[0])} ${looked},` : `Only @${models[0].name} ${looked}${unsure.length ? '' : ','} on ${models.map(shown).join(' and ')},`;
    const rest = unsure.length ? ` Nobody named the model of ${[...new Set(unsure.map((m) => `@${m.name} (${shown(m)})`))].join(', ')}, so it may be the same one.` : '';
    return { ok: false, text: `${who} so this is no second opinion.${rest}` };
  }
  const all = new Set(models.map(makerOf)).size > 1 ? `${models.map(shown).join(', ')}.` : '';
  return { ok: true, text: `${models.length} models looked for what is wrong: ${[all, sharedMaker(models)].filter(Boolean).join(' ')}` };
}

/** The findings that block and have no valid answer, as problems, without those that `leave` lets go. The `steps` of one are those it is about, null where nobody knows. */
export const openFindings = (posts, leave = () => false) => weighFindings(weighFindings(gatherFindings(posts).findings).open.filter((f) => f.blocks && !leave(f))).problems;

const approvedAt = (posts) => posts.find((p) => p.kind === 'approved')?.seq ?? Infinity;
/** Who looked, of `by` from gatherFindings. In a quest with a recipe that takes a challenger: whoever reads or tests may send findings too. */
const lookers = (by, plan) => (plan.recipe ? by.filter((m) => m.challenger) : by);
/** Who looked at the plan so far, from the findings sent before the approval. */
export const planChallenge = (posts, plan = {}) => severalModels(lookers(gatherFindings(posts).by, plan).filter((m) => m.seq < approvedAt(posts) && (m.plan || !plan.recipe)));

/**
 * The report's part about the challenge, null when nobody looked and nobody had to: { lines, needs, blocking }.
 * - `plan` is the saved one: it says whether the plan itself had to be challenged before the approval.
 * - `code` are the agents whose proof on the finished code counts, as evidenceReport found them.
 * - `stopped` are the steps that were stopped, or "whole": the report does not wait for what was found about those.
 * `needs` are for the top of the report, `blocking` the problems it waits for.
 */
export function challengeReport(posts, { plan = {}, code = [], stopped = [] } = {}) {
  const { findings, by } = gatherFindings(posts);
  const looked = lookers(by, plan);
  const onPlan = planChallenge(posts, plan);
  const asked = plan.recipePlan && (plan.recipePlan.dependsOn || ['Strict', 'Formal'].includes(plan.proofRise?.from ?? plan.proofLevel));
  const needs = asked && !onPlan.ok ? [`- Not done: a challenge of the plan by several models, before you approved it. ${onPlan.text}`] : [];
  if (!by.length && !code.length) return needs.length ? { lines: [], needs, blocking: [] } : null;
  const { lines, left } = weighFindings(findings);
  const early = looked.filter((m) => m.seq < approvedAt(posts));
  const rest = looked.filter((m) => m.seq > approvedAt(posts) && !code.some((c) => c.name === m.name));
  const unproven = [...new Set(rest.map((m) => `@${m.name} (${shown(m)})`))];
  return {
    lines: [
      ...(early.length ? [`- The plan: ${onPlan.text}`] : []),
      ...(code.length || rest.length ? [`- The finished code: ${[code.length && severalModels(code).text, unproven.length && `${unproven.join(', ')} sent findings without a proof that counts.`].filter(Boolean).join(' ')}`] : []),
      ...(findings.length ? [...lines, ...left] : looked.length ? ['- They found nothing.'] : []),
    ],
    needs,
    blocking: openFindings(posts, (f) => stopped.includes('whole') || f.steps.every((step) => stopped.includes(step))),
  };
}

// ---- Rivals ----

/** Why this agent cannot judge the rivals, or null. Each is { name, provider, model }, as it runs now. */
export function judgeProblem(judge, rivals) {
  if (rivals.some((r) => r.name === judge.name)) return `@${judge.name} made one of them, so it cannot judge them`;
  const same = rivals.find((r) => sameModel(r, judge));
  return same ? `the judge has to be on another model than the rivals, and @${judge.name} and @${same.name} are both on ${shown(same)}` : null;
}

function rivalProblems({ agents: names, judge }, agents) {
  const missing = [...names, judge].filter((name) => !Object.hasOwn(agents, name));
  if (missing.length) return [`${missing.map((n) => `@${n}`).join(', ')} in the rivals line has no line in "## Agents"`];
  const checker = names.find((name) => isChecker(agents[name].role));
  if (checker) return [`@${checker} is a ${agents[checker].role} in "## Agents", so it cannot build a version: rivals need a role such as builder`];
  const named = (name) => ({ ...agents[name], name });
  const problem = judgeProblem(named(judge), names.map(named)) ?? (isChecker(agents[judge].role) ? null : `@${judge} judges the rivals, so its role in "## Agents" has to be judge`);
  return problem ? [problem] : [];
}

/** Why no rivals may run now, or null. `recipe` is the saved one, `agents` who plays each part, with the model it is on now. */
export function rivalsRefusal(recipe, { approved = false, agents = {} } = {}) {
  if (!recipe?.rivals) return 'the plan names no rivals, and they run only when it does';
  if (approved !== true) return 'rivals cost several times as much, so they run only after the person approved the plan that names them';
  return rivalProblems(recipe.rivals, agents)[0] ?? null;
}

/** The part of the rivals' plan this agent has, by its own name or as "<name>-<more>" of a name the plan gives; undefined when it has none. */
function partOf({ recipePlan: { rivals }, agents }, name) {
  const parts = [...rivals.agents, rivals.judge];
  const planned = plannedName({ agents: { ...Object.fromEntries(parts.map((n) => [n, null])), ...agents } }, name);
  return parts.includes(planned) ? planned : undefined;
}

/** Everyone who has a part, with the model it is on now: the newest agent of each, else the plan's line. `made` are all agents that ran as a rival, also those that ended. */
function playing(plan, members, now = {}) {
  const { recipePlan: { rivals }, agents } = plan;
  const on = {};
  const made = [];
  for (const m of [...Object.values(members ?? {}).filter((x) => x.name !== now.name), now]) {
    const part = m.name && partOf(plan, m.name);
    if (!part) continue;
    on[part] = { provider: m.provider, model: m.model ?? 'default' };
    if (part !== rivals.judge) made.push({ name: m.name, ...on[part] });
  }
  return { on, made, agents: Object.fromEntries([...rivals.agents, rivals.judge].map((n) => [n, { ...agents?.[n], ...on[n] }])) };
}

/** Why this agent ({ name, role, provider, model }) may not run so in this quest because of its rivals, or null. `apart` also keeps a rival off the models of the others, for when nobody chose the model. */
export function rivalClash(plan, members, now, { approved, apart = false }) {
  const rivals = plan.recipePlan?.rivals;
  const calledRival = /^rival\b/i.test(now.role ?? '');
  if (!rivals) return calledRival && plan.recipe ? rivalsRefusal(null) : null; // without a recipe the word means nothing
  if (!partOf(plan, now.name)) return calledRival ? `the approved plan names ${rivals.agents.join(', ')} as the rivals, and nobody else` : null;
  const { made, agents } = playing(plan, members, now);
  const same = apart && made.find((r) => r.name !== now.name && sameModel(r, { ...now, model: now.model ?? 'default' }));
  return rivalsRefusal(plan.recipePlan, { approved, agents }) ?? judgeProblem({ name: rivals.judge, ...agents[rivals.judge] }, made)
    ?? (same ? `@${same.name} made a version on ${shown(same)} already, and rivals should not think alike` : null);
}

/** What the report says about the rivals, from the agents that really ran: { lines, needs }, null when the plan names none. `needs` is what the person approved and did not get. */
export function rivalsReport(plan, members) {
  const rivals = plan.recipePlan?.rivals;
  if (!rivals) return null;
  const { on } = playing(plan, members);
  const made = rivals.agents.filter((n) => on[n]);
  const who = (n) => `@${n} (${shown(on[n])})`;
  const approved = `- You approved rivals for "${line(rivals.choice)}"`;
  if (made.length < 2) return { lines: [], needs: [`${approved} (${rivals.agents.join(', ')}), but ${made.length ? `only ${who(made[0])}` : 'none of them'} made a version.`] };
  const judged = on[rivals.judge] ? ` ${who(rivals.judge)} judged them.` : '';
  return {
    lines: [`- ${made.map(who).join(' and ')} each made their own version of "${line(rivals.choice)}".${judged} ${sharedMaker(Object.values(on))}`.trim()],
    needs: judged ? [] : [`${approved}, but no judge looked at the versions.`],
  };
}

// ---- Which models ----

const shown = ({ provider, model }) => `${provider} ${model}`;

/** Who made a model. Antigravity also runs models of others. */
export function makerOf({ provider, model }) {
  if (/claude|opus|sonnet|haiku|fable/i.test(model)) return 'Claude';
  if (/gpt|openai|codex/i.test(model)) return 'OpenAI';
  return { claude: 'Claude', agy: 'Gemini', codex: 'OpenAI' }[provider] ?? String(provider);
}

/** Whether two agents think with the same model. Effort and version make no other one, and "default" can be any of its maker's. */
export function sameModel(a, b) {
  if (makerOf(a) !== makerOf(b)) return false;
  const [x, y] = [a, b].map(({ model }) => {
    const id = String(model ?? 'default').toLowerCase();
    return /opus|sonnet|haiku|fable/.exec(id)?.[0] ?? id.replace(/-(minimal|low|medium|high|xhigh|max)$/, '');
  });
  return x === y || x === 'default' || y === 'default';
}

const unnamed = ({ model }) => String(model).toLowerCase() === 'default';
/** One agent for each model. Those on "default" come last, as one can be any of its maker's: counted first, it would hide the others. */
const differentModels = (team) => team.toSorted((a, b) => unnamed(a) - unnamed(b)).reduce((found, m) => (found.some((f) => sameModel(f, m)) ? found : [...found, m]), []);

/** The report's sentence about models that share a maker, from the agents that really ran; '' when none do. */
export function sharedMaker(team) {
  const groups = [...Map.groupBy(team, makerOf)].filter(([, group]) => group.length > 1);
  return groups.map(([maker, group]) => `${group.map(shown).join(', ').replace(/, (?=[^,]*$)/, ' and ')} come from the same maker (${maker}), and models from one maker tend to miss the same things.`).join(' ');
}

const TIERS = ['flagship', 'fast', 'lightweight'];
const tierOf = (m) => (m.tier === 'orchestrator' ? 0 : TIERS.indexOf(m.tier));

/** Every model in the answer of swarm_models as { provider, model }, the strongest of each provider first. */
export const modelsOf = (models) => list(models.availableProviders).flatMap((provider) => list(models[provider])
  .toSorted((a, b) => tierOf(a) - tierOf(b))
  .map(({ id }) => ({ provider, model: id })));

/**
 * The models to use when they should not think alike: { picks: [{ provider, model }], problem, note }. A new maker comes
 * first, as far as quota lasts, then another model of a maker that is in already; never the same one twice.
 * - `models` is the answer of swarm_models, `usedUp(provider, model)` says why a quota stops one ({ text } or null).
 * - `not` are models to stay away from: the rivals', when this picks their judge.
 * `problem` says why there are fewer than `count`, `note` is sharedMaker's sentence about `not` and the picks together.
 */
export function pickModels(models, { count = 2, usedUp, not = [] } = {}) {
  if (typeof usedUp !== 'function') throw new TypeError('pickModels needs usedUp, or it would pick models without quota');
  const stopped = new Set();
  const free = modelsOf(models).filter(({ provider, model }) => {
    const stop = usedUp(provider, model);
    if (stop) stopped.add(stop.text);
    return !stop;
  });
  const picks = [];
  while (picks.length < count) {
    const taken = [...not, ...picks];
    const other = free.filter((m) => !taken.some((t) => sameModel(t, m)));
    const next = other.find((m) => !taken.some((t) => makerOf(t) === makerOf(m))) ?? other[0];
    if (!next) break;
    picks.push(next);
  }
  const problem = picks.length < count ? `only ${picks.length} of ${count} different models can run now: ${[...stopped].join('; ') || 'no other one is installed'}` : null;
  return { picks, problem, note: sharedMaker([...not, ...picks]) };
}
