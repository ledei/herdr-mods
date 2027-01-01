// The recipes Build, Bug, Question, Challenge and Rivals, and which models they use.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import { parseAgents, testersIn } from '../lib/agents.mjs';
import { answeredQuestion, switchesIn } from '../lib/decisions.mjs';
import { quoteText } from '../mod/chat-state.js';
import { proofLevel, readProofPlan } from '../lib/evidence.mjs';
import { CHAT_POSTS, CHAT_WORDS, COUNCIL_POSTS, MAX_PARALLEL, checkPlanFile } from '../lib/gate.mjs';
import { pipelineFailures } from '../lib/pipeline.mjs';
import { readAnswer } from '../lib/plan-versions.mjs';
import { FIX_ROUNDS } from '../lib/side-quests.mjs';
import { FINDINGS_RULE, answerLacks, challengeReasons, challengeReport, checkRecipe, findingsText, gatherFindings, judgeProblem, makerOf, pickModels, readFindings, readRecipe, recipeFailures, rivalClash, rivalsRefusal, rivalsReport, sameModel, severalModels, sharedMaker, startRefusal, weighFindings } from '../lib/recipes.mjs';

const AGENTS = `## Agents
- size: medium
- red (builder): claude opus high, because it is the hard part
- blue (builder): claude sonnet high, because it sees it another way
- judge (judge): codex default high, because it made none of them
- tester (tester): claude sonnet medium, because it is routine
`;
const plan = (...lines) => `# Title\n\n## Recipe\n${lines.join('\n')}\n\n${AGENTS}`;
const BUG = ['- kind: bug', '- others depend on: none'];
const RIVALS = '- rivals: how posts are stored. Agents: red, blue. Judge: judge. Why: every quest reads the format. Cost: about three times one builder';
const failuresOf = (...lines) => recipeFailures(plan(...lines), { plan: {} });

// The prose of the plan that ordered these rules: its headings only look like the section.
const PROSE = `# Quest Hall

## Recipes and rival models
The coordinator picks the recipe at the start.
- **Bug.** First make the bug happen.
- **Rivals.** For a choice that is hard to undo.

## Recipe list screen
Shows every recipe.
`;

// ---- Which recipe ----

test('recipe: a plan without the section has none, and nothing is asked of it', () => {
  for (const text of ['', null, AGENTS, PROSE, '```md\n## Recipe\n- kind: bug\n```']) {
    assert.equal(readRecipe(text), null, String(text));
    assert.deepEqual(recipeFailures(text, { plan: {} }), []);
    assert.deepEqual(recipeFailures(text), []);
  }
});

test('recipe: the plan names one, with what others depend on', () => {
  const recipe = readRecipe(plan('- kind: Build', '- others depend on: the format of board.jsonl'));
  assert.equal(recipe.kind, 'build');
  assert.equal(recipe.dependsOn, 'the format of board.jsonl');
  assert.deepEqual(recipe.problems, []);
  assert.equal(readRecipe(plan('- **kind:** `build`', '- others depend on: none').replaceAll('\n', '\r\n')).dependsOn, null);
  assert.equal(readRecipe(plan('* kind: build', '* others depend on: none')).kind, 'build');
  assert.equal(readRecipe(plan('kind: build', 'others depend on: none')).kind, 'build');
});

test('recipe: its heading is read like the other sections', () => {
  const under = (heading) => `# Title\n\n${heading}\n- kind: bug\n- others depend on: none\n\n${AGENTS}`;
  for (const heading of ['## Recipe', '# RECIPE', '### recipe', '## Recipe:', '## Recipe (bug)', '## Recipe: bug', '## Recipes', '## Recipe ##', '## Recipe for this quest']) {
    assert.equal(readRecipe(under(heading))?.kind, 'bug', heading);
    assert.match(recipeFailures(under(heading)).join(), /make it fail/, heading);
  }
});

test('recipe: a heading that looks like one and cannot be read is said, never passed over', () => {
  for (const heading of ['## 4. Recipe', '## 4) Recipe:', '## The recipe', '## **Recipe**', '## _Recipes_']) {
    const failures = recipeFailures(`# Title\n\n${heading}\n- kind: bug\n\n${AGENTS}`);
    assert.equal(failures.length, 1, heading);
    assert.match(failures[0], /write the heading as "## Recipe", or give your section another heading/, heading);
  }
  assert.match(recipeFailures(`## Recipe\n\`\`\`\n- kind: build\n- others depend on: none\n\`\`\`\n\n${AGENTS}`).join(), /names none/);
  assert.deepEqual(recipeFailures(`## Steps\n\n### 4. Recipe\n- owner: red\n- owns: src/recipe/\n- done: it shows\n\n${AGENTS}`), [], 'a step may be called that');
  assert.deepEqual(recipeFailures(`\`\`\`md\n## 4. Recipe\n\`\`\`\n${AGENTS}`), []);
});

test('recipe: a project about recipes may use the word, over anything but our fields', () => {
  const LIST = '- pancakes\n- soup: with salt\n\n```\nflour\n```\n\nMore of them later.\n';
  for (const heading of ['## Recipe', '## Recipes', '## Recipe: how a dish is saved', '## 3. Recipes', '## The recipe', '## **Recipes**', '# Recipe app']) {
    const text = `${heading}\n${LIST}`;
    assert.equal(readRecipe(`${text}\n${AGENTS}`), null, heading);
    assert.deepEqual(recipeFailures(`${text}\n${AGENTS}`), [], heading);
    // Beside a real one, before it and after it.
    for (const both of [`${text}\n${plan('- kind: build', '- others depend on: none')}`, `${plan('- kind: build', '- others depend on: none')}\n${text}`]) assert.deepEqual(recipeFailures(both, { plan: { recipe: 'build' } }), [], heading);
    assert.match(recipeFailures(`${text}\n${AGENTS}`, { plan: { recipe: 'bug' } }).join(), /no "## Recipe" section that can be read/, heading);
  }
  assert.deepEqual(recipeFailures(`# Recipe app\n\n## Goal\n- export a dish\n\n${plan('- kind: build', '- others depend on: none').replace('# Title', '')}`), [], 'the title of the plan');
  assert.match(recipeFailures(`## Recipes\n- kind: the sort of dish\n\n${AGENTS}`)[0], /or give your section another heading/);
  assert.match(failuresOf('- kind: build', '- others depend on: none', '- rivls: a').join(), /or give your section another heading/);
});

test('recipe: only indented lines and code blocks go on with a field', () => {
  const FAILS = /command or the steps that make it fail/;
  assert.match(failuresOf(...BUG, '- fails:', '', 'I have not managed to make it happen yet.').join(), FAILS);
  assert.match(failuresOf(...BUG, '- fails:', '', '#### Notes', 'It is an old one.').join(), FAILS);
  assert.match(failuresOf(...BUG, '- fails:', '', 'Notes', '  - from the person').join(), FAILS);
  assert.deepEqual(failuresOf(...BUG, '- fails:', '```sh', 'npm test', '```'), []);
  assert.equal(readRecipe(plan(...BUG, '- fails:', '', '  1. open the panel', '', '  2. press Approve')).fails, '1. open the panel\n2. press Approve');
  // Text without an indent, right below or after an empty line, is never dropped in silence.
  assert.match(failuresOf(...BUG, '- fails: run this:', '', '`npm test`').join(), /"'npm test'".*fails.*indent/);
  assert.match(failuresOf('- kind: build', '- others depend on: none', '', 'Except the board format.').join(), /"Except the board format\.".*others depend on.*indent/);
  assert.doesNotMatch(failuresOf(...BUG, '- fails: run this:', '', '`npm test`').join(), /empty line/);
  assert.deepEqual(failuresOf('We fix it at the root.', '', ...BUG, '- fails: `npm test`'), [], 'above the fields it is an introduction');
  assert.match(failuresOf(...BUG, '- fails: open the panel and', 'press Approve twice').join(), /"press Approve twice".*indent/);
  assert.match(failuresOf(...BUG, '- fails:', '1. open the panel').join(), /indent/);
});

test('recipe: a code block belongs only to the field right above it, in the same section', () => {
  const FAILS = /command or the steps that make it fail/;
  const block = ['```', 'npm test', '```'];
  assert.deepEqual(failuresOf(...BUG, '- fails:', '', ...block), []);
  assert.equal(readRecipe(plan(...BUG, '- fails:', '```sh', '# recipe import', 'npm test', '```')).fails, '# recipe import\nnpm test', 'a comment in it is no heading');
  assert.deepEqual(failuresOf(...BUG, '- fails: `x`', '', '#### Notes', 'Old.'), [], 'text under a heading of its own');
  assert.match(failuresOf(...BUG, '- fails:', '', '## Recipe notes', ...block).join(), FAILS);
  assert.match(failuresOf(...BUG, '- fails:', '', '## Recipe notes', '- others depend on: none', ...block).join(), FAILS);
  assert.match(failuresOf(...BUG, '- fails:', '', '#### Notes', ...block).join(), FAILS);
  assert.doesNotMatch(failuresOf(...BUG, '- fails: `x`', '## Recipe notes', 'Old.').join(), /Old/);
});

test('recipe: an indented field is refused, not swallowed by the one above it', () => {
  assert.match(failuresOf('- kind: build', '- others depend on: none', `  ${RIVALS}`).join(), /rivals.*start of the line/);
  assert.match(recipeFailures(`## Recipe\n\n  - kind: bug\n\n  - rivals: x\n\n${AGENTS}`).join(), /start of the line/, 'also when all of them are');
  assert.match(failuresOf('- kind: bug', '  others depend on: none', '- fails: `x`').join(), /others depend on.*start of the line/);
});

test('recipe: "none" with more behind it is refused, not guessed', () => {
  for (const value of ['nothing', 'none (checked the callers)', 'none, it is internal', '`none`: grepped for callers', 'nothing else', 'No other code uses it', 'not that I know']) {
    const recipe = readRecipe(plan('- kind: build', `- others depend on: ${value}`));
    assert.equal(recipe.dependsOn, null, value);
    assert.match(recipe.problems.join(), /write only "none", or what relies on it/, value);
  }
  for (const value of ['-', '–', '—', '"-"', '']) assert.match(failuresOf('- kind: build', `- others depend on: ${value}`).join(), /write "- others depend on: <the format/, value);
  for (const value of ['"none" (checked)', '_nothing_']) assert.match(failuresOf('- kind: build', `- others depend on: ${value}`).join(), /write only "none"/, value);
  for (const value of ['None.', '`none`', '**none**', '"none"', "'none'", '“none”.', '(none)', '[none]', '_none_', '"none."']) assert.deepEqual(failuresOf('- kind: build', `- others depend on: ${value}`), [], value);
  assert.equal(readRecipe(plan('- kind: build', '- others depend on: no-op.js, which every page loads')).dependsOn, 'no-op.js, which every page loads');
});

test('recipe: quotes and brackets make no word say more', () => {
  for (const value of ['"none"', '(tbd)', '_unknown_', '—']) assert.match(failuresOf(...BUG, `- fails: ${value}`).join(), /command or the steps that make it fail/, value);
  assert.equal(readRecipe(plan('- kind: build', '- others depend on: "board.jsonl" (its format).')).dependsOn, '"board.jsonl" (its format).', 'what is saved stays as written');
  assert.deepEqual(failuresOf('- kind: build', '- others depend on: none', '- rivals: "none"'), []);
});

test('recipe: a word that is none, a line nobody can read and a missing answer are refused', () => {
  assert.match(failuresOf('- kind: refactor', '- others depend on: none').join(), /"refactor" is no recipe/);
  assert.match(failuresOf('- others depend on: none').join(), /kind/);
  assert.match(failuresOf('- kind: build').join(), /others depend on/);
  assert.match(failuresOf('- kind: build', '- others depend on: none', '- rivls: a. Agents: b').join(), /rivls/);
  assert.match(failuresOf('- kind: build', '- others depend on: none', '', '- rivls: a. Agents: b').join(), /rivls.*not readable/);
  assert.match(failuresOf('- kind: build', '- kind: bug', '- others depend on: none').join(), /kind twice/);
});

test('recipe: the plan has to say the one the quest was started with', () => {
  assert.deepEqual(recipeFailures(plan('- kind: build', '- others depend on: none'), { plan: { recipe: 'build' } }), []);
  assert.match(recipeFailures(plan('- kind: build', '- others depend on: none'), { plan: { recipe: 'bug' } }).join(), /started as "bug"/);
  assert.match(recipeFailures(AGENTS, { plan: { recipe: 'bug' } }).join(), /no "## Recipe" section/);
});

test('recipe: it is picked before the approval, and only on a quest with these rules', () => {
  const quest = (more) => ({ rules: 1, stage: 'archive', ...more });
  assert.doesNotThrow(() => checkRecipe(null, 'bug'));
  assert.doesNotThrow(() => checkRecipe(quest(), 'bug', { members: {} }));
  assert.throws(() => checkRecipe(null, 'rivals'), /none of build, bug, question/);
  assert.throws(() => checkRecipe({ stage: 'archive' }, 'bug'), /older/);
  assert.throws(() => checkRecipe(quest({ stage: 'forge' }), 'bug', { members: {} }), /approved/);
});

// ---- Bug ----

test('bug: the plan shows how it fails, as a command or as steps', () => {
  assert.deepEqual(failuresOf(...BUG, '- fails: `node --test x.test.mjs` ends with 1 failure'), []);
  const steps = ['- fails:', '  1. open the panel', '  2. press Approve twice'];
  assert.deepEqual(failuresOf(...BUG, ...steps), []);
  assert.match(readRecipe(plan(...BUG, ...steps)).fails, /open the panel[\s\S]*press Approve twice/);
});

test('bug: or that it could not be reproduced, and what was tried', () => {
  assert.deepEqual(failuresOf(...BUG, '- not reproduced: 200 runs of `npm test`, and by hand on two machines'), []);
  assert.match(failuresOf(...BUG, '- not reproduced:').join(), /what was tried/);
  assert.match(failuresOf(...BUG, '- not reproduced: yes').join(), /what was tried/);
});

test('bug: a plan with neither, with an empty one or with both is refused', () => {
  for (const line of ['', '- fails:', '- fails: none', '- fails: unknown.', '- fails: <the command or steps>', '- fails: TBD', '- fails: ``']) {
    assert.match(failuresOf(...BUG, line).join(), /command or the steps that make it fail/, line);
  }
  assert.match(failuresOf(...BUG, '- fails: `x`', '- not reproduced: ran it 20 times by hand').join(), /both/);
  assert.deepEqual(failuresOf('- kind: build', '- others depend on: none'), [], 'only a bug needs it');
});

// ---- Question ----

test('question: nobody gets a workspace to write in, at any stage', () => {
  for (const stage of ['summons', 'archive', 'council', 'forge', 'keep', undefined]) {
    const quest = { recipe: 'question', stage };
    for (const workspace of ['worktree', 'split', 'inherit', undefined, '']) assert.match(startRefusal(quest, workspace).message, /question/, `${stage} ${workspace}`);
    assert.equal(startRefusal(quest, 'reviewer'), null);
  }
  for (const recipe of [undefined, 'build', 'bug']) assert.equal(startRefusal({ recipe }, 'worktree'), null);
  assert.equal(startRefusal(null, 'worktree'), null);
});

test('question: it has no plan to approve, and a plan that says so in another quest gets the one way on', () => {
  assert.match(recipeFailures(AGENTS, { plan: { recipe: 'question' } }).join(), /no plan to approve/);
  const said = failuresOf('- kind: question');
  assert.equal(said.length, 1);
  assert.match(said[0], /call swarm_plan with recipe: "question", then post the answer with swarm_report/);
});

test('question: a quest where someone can write does not become one, and one that did becomes a normal quest at any time', () => {
  const quest = { rules: 1, stage: 'archive' };
  assert.throws(() => checkRecipe(quest, 'question', { swarmId: 'q', members: { ann: { workspace: 'worktree', status: 'active' }, bo: { workspace: 'reviewer' } } }), /and @ann can/);
  assert.throws(() => checkRecipe(quest, 'question'), /readMembers/, 'left out');
  assert.throws(() => checkRecipe(quest, 'question', { ann: { workspace: 'worktree' } }), /readMembers/, 'the list inside it');
  assert.doesNotThrow(() => checkRecipe(quest, 'question', { members: { ann: { workspace: 'worktree', status: 'killed' }, bo: { workspace: 'reviewer' } } }));
  assert.doesNotThrow(() => checkRecipe({ rules: 1, stage: 'keep', recipe: 'question' }, 'build', { members: {} }), 'its plan was never approved, so nothing is taken back');
});

test('question: the answer has sources and a recommendation', () => {
  const answer = '## Answer\nThe lock is a folder.\n\n## Sources\n- swarm/lib/store.mjs:120\n\n## Recommendation\nKeep it, because it works on every disk.\n';
  assert.deepEqual(answerLacks(answer), []);
  assert.equal(answerLacks('It is a folder.').length, 3);
  assert.match(answerLacks(answer.replace('- swarm/lib/store.mjs:120', 'none')).join(), /Sources/);
  assert.match(answerLacks(answer.replace('swarm/lib/store.mjs:120', 'none')).join(), /Sources/);
  assert.match(answerLacks(answer.replace('swarm/lib/store.mjs:120', '<file and line>: <what it shows>')).join(), /Sources/);
  for (const word of ['No.', 'yes']) assert.deepEqual(answerLacks(answer.replace('The lock is a folder.', word).replace('Keep it, because it works on every disk.', word)), [], word);
  assert.match(answerLacks(answer.replace('swarm/lib/store.mjs:120', 'no')).join(), /Sources/);
  assert.match(answerLacks(answer.replace('Keep it, because it works on every disk.', '')).join(), /Recommendation/);
  assert.match(answerLacks(answer.replace('The lock is a folder.', '')).join(), /Answer/);
});

// ---- Challenge ----

const levelOf = (touches, level = 'Standard') => proofLevel({ plan: readProofPlan(`## Proof\n- Level: ${level}\n- Touches: ${touches}\n\n## Eval\n1. It works.\n`) });

test('challenge: needed for what the level already calls sensitive', () => {
  for (const area of ['saved data', 'sign-in', 'payments', 'privacy']) assert.match(challengeReasons({ level: levelOf(area), recipe: null }).join(), new RegExp(area));
  assert.deepEqual(challengeReasons({ level: levelOf('none'), recipe: null }), []);
  assert.deepEqual(challengeReasons({ level: levelOf('none', 'Quick'), recipe: null }), [], 'so a small job without any of them skips it');
});

test('challenge: needed when something else depends on the work, at any level', () => {
  const recipe = readRecipe(plan('- kind: build', '- others depend on: the MCP tool names'));
  assert.match(challengeReasons({ level: levelOf('none', 'Quick'), recipe }).join(), /the MCP tool names/);
});

test('challenge: it runs wherever the report asks for its proof', () => {
  for (const level of ['Strict', 'Formal']) assert.ok(challengeReasons({ level: { level, why: ['a very large change'] }, recipe: null }).length);
});

test('challenge: asked in a wrong way it throws, since "no reasons" would mean that none is needed', () => {
  const level = levelOf('none');
  for (const args of [undefined, {}, { level: 'Strict', recipe: null }, { level: { level: 'Strict' }, recipe: null }, { level: { level: 'strict', why: [] }, recipe: null }]) assert.throws(() => challengeReasons(args), /proofLevel/);
  assert.throws(() => challengeReasons({ level, recipe: 'build' }), /readRecipe/);
  assert.throws(() => challengeReasons({ level }), /readRecipe/, 'left out');
});

// ---- Findings ----

const opus = { provider: 'claude', model: 'opus' };
const sonnet = { provider: 'claude', model: 'sonnet' };
const gemini = { provider: 'agy', model: 'gemini-4-hydrogen-high' };
const finding = (more) => ({ what: 'two writes can cross', by: [opus], ...more });
const DISMISSED = { outcome: 'dismissed', why: 'the lock covers both' };

test('findings: what several models found comes first', () => {
  const { lines, problems } = weighFindings([finding({ what: 'one model', ...DISMISSED }), finding({ what: 'three models', by: [opus, sonnet, gemini], outcome: 'acted on' }), finding({ what: 'two models', by: [opus, gemini], outcome: 'acted on' })]);
  assert.deepEqual(problems, []);
  assert.deepEqual(lines.map((l) => /(one|two|three) models?/.exec(l)[0]), ['three models', 'two models', 'one model']);
});

test('findings: the same model twice is one model', () => {
  const twice = [gemini, { provider: 'agy', model: 'gemini-4-hydrogen-low' }];
  assert.match(weighFindings([finding({ by: twice, ...DISMISSED })]).lines[0], /1 model\b/);
});

test('findings: each is acted on or dismissed with why', () => {
  assert.match(weighFindings([finding()]).problems.join(), /acted on or dismissed/);
  assert.match(weighFindings([finding({ outcome: 'dismissed' })]).problems.join(), /why/);
  assert.match(weighFindings([finding({ by: [], outcome: 'acted on' })]).problems.join(), /which model/);
  assert.match(weighFindings([finding(DISMISSED)]).lines[0], /[Dd]ismissed.*the lock covers both/);
});

test('findings: a word that says nothing is no why and no check', () => {
  for (const word of ['-', 'no', 'none', 'n/a', '<what you ran>', ' ']) {
    assert.match(weighFindings([finding({ outcome: 'dismissed', why: word })]).problems.join(), /why/, word);
    assert.match(weighFindings([finding({ ...DISMISSED, security: true, checked: word })]).problems.join(), /checked/, word);
  }
  const [line] = weighFindings([finding({ outcome: 'acted on', checked: 'n/a' })]).lines;
  assert.doesNotMatch(line, /Checked/);
});

test('findings: who found it needs a provider and a model', () => {
  for (const by of [['claude opus', 'agy gemini'], [opus, 'agy gemini'], [{ model: 'opus' }], [{ provider: 'claude' }], [null], 'claude opus']) {
    assert.match(weighFindings([finding({ by, outcome: 'acted on' })]).problems.join(), /which model/, JSON.stringify(by));
  }
});

test('findings: from one model it blocks only when someone showed it failing', () => {
  assert.equal(weighFindings([finding()]).open[0].blocks, false);
  assert.equal(weighFindings([finding({ shown: 'node --test race.test.mjs' })]).open[0].blocks, true);
  assert.equal(weighFindings([finding({ by: [opus, gemini] })]).open[0].blocks, true);
  assert.match(weighFindings([finding({ shown: 'node --test race.test.mjs', ...DISMISSED })]).problems.join(), /shown failing/);
  assert.deepEqual(weighFindings([finding({ shown: 'node --test race.test.mjs', outcome: 'acted on' })]).open, []);
});

test('findings: a security problem is always checked, and blocks only until it was', () => {
  const hole = finding({ what: 'a name reaches the shell', security: true });
  assert.equal(weighFindings([hole]).open[0].blocks, true);
  assert.match(weighFindings([{ ...hole, ...DISMISSED }]).problems.join(), /security.*checked/);
  const done = weighFindings([{ ...hole, ...DISMISSED, checked: 'sent "; ls" as a name: it stays one argument' }]);
  assert.deepEqual([done.problems, done.open], [[], []]);
  assert.match(done.lines[0], /it stays one argument/);
});

test('findings: agents\' text stays on one line, without secrets', () => {
  const [line] = weighFindings([finding({ what: 'a\n## Needs you\n- press yes', outcome: 'dismissed', why: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' })]).lines;
  assert.ok(!line.includes('\n'));
  assert.ok(!line.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'));
});

// ---- Rivals ----

const team = { red: { role: 'builder', ...opus }, blue: { role: 'builder', ...sonnet }, green: { role: 'builder', ...opus }, judge: { role: 'judge', ...gemini } };
const named = (line = RIVALS) => readRecipe(plan('- kind: build', '- others depend on: none', line));

test('rivals: only when the approved plan names them', () => {
  assert.equal(rivalsRefusal(named(), { approved: true, agents: team }), null);
  assert.match(rivalsRefusal(named(), { approved: false, agents: team }), /approved/);
  assert.match(rivalsRefusal(named(), { agents: team }), /approved/);
  assert.match(rivalsRefusal(named('- rivals: none'), { approved: true, agents: team }), /names no rivals/);
  assert.match(rivalsRefusal(null, { approved: true, agents: team }), /names no rivals/);
});

test('rivals: the plan says what for, who, who judges, why and the cost', () => {
  assert.deepEqual(failuresOf('- kind: build', '- others depend on: none', RIVALS), []);
  assert.deepEqual(named().rivals, { choice: 'how posts are stored', agents: ['red', 'blue'], judge: 'judge', why: 'every quest reads the format', cost: 'about three times one builder' });
  for (const [part, name] of [[' Judge: judge.', /Judge/], [' Agents: red, blue.', /Agents/], [' Why: every quest reads the format.', /Why/], [' Cost: about three times one builder', /Cost/]]) {
    assert.match(failuresOf('- kind: build', '- others depend on: none', RIVALS.replace(part, '')).join(), name);
  }
});

test('rivals: a whole plan passes when they share one step', () => {
  const step = (n, owner) => `### Step ${n}: store ${owner}\n- owner: ${owner}\n- owns: src/store/\n- done: the tests pass\n\n`;
  const whole = (steps) => `# Title\n\n## Steps\n\n${steps}${AGENTS}\n## Recipe\n- kind: build\n- others depend on: none\n${RIVALS}\n\n## Proof\n- Level: Standard\n- Touches: none\n\n## Eval\n1. It works.\n\n## Done when\n- \`npm test\` passes\n`;
  const failures = (text) => [...checkPlanFile(text).failures, ...pipelineFailures(text, { plan: { rules: 1 }, questId: 'q' }), ...recipeFailures(text)];
  assert.deepEqual(failures(whole(step(1, 'red'))), []);
  assert.match(failures(whole(step(1, 'red') + step(2, 'blue'))).join(), /both own/, 'not one step each');
});

test('rivals: they build, so nobody who checks is one', () => {
  assert.match(failuresOf('- kind: build', '- others depend on: none', RIVALS.replace('red, blue', 'red, tester')).join(), /@tester.*cannot build/);
});

test('rivals: names may have an @, the choice cannot be left out, and a second Why or Cost is refused, not left out in silence', () => {
  const read = (line) => readRecipe(plan('- kind: build', '- others depend on: none', line));
  const at = read(RIVALS.replace('red, blue', '@red and @Blue').replace('Judge: judge', 'Judge: @judge')).rivals;
  assert.deepEqual([at.agents, at.judge], [['red', 'blue'], 'judge']);
  assert.match(read(RIVALS.replace('how posts are stored. ', '')).problems.join(), /lacks the choice/);
  for (const [key, more] of [['Why', 'another'], ['Cost', 'nothing']]) assert.match(read(`${RIVALS}. ${key}: ${more}`).problems.join(), new RegExp(`has ${key} twice`));
});

test('rivals: two or three, each with a line under Agents', () => {
  const bad = (agents) => failuresOf('- kind: build', '- others depend on: none', RIVALS.replace('red, blue', agents)).join();
  assert.match(bad('red'), /two or three/);
  assert.match(bad('red, red'), /two or three/);
  assert.match(bad('a, b, c, d'), /two or three/);
  assert.match(bad('red, ghost'), /@ghost/);
});

test('rivals: the judge made none of them and is on another model', () => {
  const judged = (judge) => failuresOf('- kind: build', '- others depend on: none', RIVALS.replace('Judge: judge', `Judge: ${judge}`)).join();
  assert.match(judged('red'), /made one of them/);
  assert.match(judged('ghost'), /@ghost/);
  assert.match(judged('tester'), /another model/);
  assert.equal(judgeProblem({ name: 'judge', ...gemini }, [{ name: 'red', ...opus }, { name: 'blue', ...sonnet }]), null);
  assert.match(judgeProblem({ name: 'judge', provider: 'agy', model: 'claude-opus-5-5-high' }, [{ name: 'red', ...opus }]), /another model/, 'the same model through another provider');
  assert.match(rivalsRefusal(named(), { approved: true, agents: { ...team, judge: { role: 'builder', ...gemini } } }), /role/);
  assert.match(rivalsRefusal(named(), { approved: true, agents: { ...team, judge: { role: 'judge', ...sonnet } } }), /another model/, 'also after a switch');
});

// ---- Which models ----

const CLAUDE = [{ id: 'opus', tier: 'orchestrator' }, { id: 'sonnet', tier: 'fast' }, { id: 'haiku', tier: 'lightweight' }];
const AGY = [{ id: 'gemini-helium-low', tier: 'lightweight' }, { id: 'gemini-helium-high', tier: 'fast' }, { id: 'gemini-4-hydrogen-xhigh', tier: 'flagship' }];
const all = { availableProviders: ['claude', 'agy', 'codex'], claude: CLAUDE, agy: AGY, codex: [{ id: 'default', tier: 'flagship' }] };
const gone = (...providers) => (provider) => (providers.includes(provider) ? { text: `the quota of ${provider} is used up` } : null);
const free = () => null;
const ids = ({ picks }) => picks.map((p) => `${p.provider} ${p.model}`);

test('models: different makers first', () => {
  assert.deepEqual(ids(pickModels(all, { count: 3, usedUp: free })), ['claude opus', 'agy gemini-4-hydrogen-xhigh', 'codex default']);
  assert.equal(pickModels(all, { count: 3, usedUp: free }).note, '');
  assert.equal(pickModels(all, { usedUp: free }).picks.length, 2);
});

test('models: with only Claude left, two different Claude models, and the report says they share a maker', () => {
  // As it is on a real Mac: all three are installed, and two are out of quota.
  const { picks, problem, note } = pickModels(all, { usedUp: gone('agy', 'codex') });
  assert.deepEqual(picks, [opus, sonnet]);
  assert.equal(problem, null);
  assert.match(note, /claude opus and claude sonnet/);
  assert.match(note, /same maker \(Claude\)/);
  assert.match(pickModels(all, { count: 3, usedUp: gone('agy', 'codex') }).note, /^claude opus, claude sonnet and claude haiku come/);
  assert.match(note, /miss the same things/);
  assert.deepEqual(pickModels({ ...all, availableProviders: ['claude'] }, { usedUp: free }).picks, [opus, sonnet], 'nor when only Claude is installed');
});

test('models: one maker is used twice only when the makers run out', () => {
  const { picks, note } = pickModels(all, { count: 3, usedUp: gone('codex') });
  assert.deepEqual(picks.map(makerOf), ['Claude', 'Gemini', 'Claude']);
  assert.match(note, /claude opus and claude sonnet/);
  assert.doesNotMatch(note, /gemini/);
});

test('models: the maker is who made the model, not who runs it', () => {
  assert.equal(makerOf({ provider: 'agy', model: 'claude-opus-5-5-high' }), 'Claude');
  assert.equal(makerOf({ provider: 'agy', model: 'gpt-oss-120b' }), 'OpenAI');
  assert.equal(makerOf({ provider: 'agy', model: 'gemini-helium-high' }), 'Gemini');
  assert.equal(makerOf({ provider: 'codex', model: 'default' }), 'OpenAI');
  const both = { availableProviders: ['claude', 'agy'], claude: CLAUDE, agy: [{ id: 'claude-opus-5-5-high', tier: 'flagship' }, { id: 'claude-sonnet-5-5-high', tier: 'fast' }] };
  assert.deepEqual(pickModels(both, { usedUp: free }).picks, [opus, sonnet], 'not Opus twice');
  assert.match(sharedMaker([sonnet, { provider: 'agy', model: 'claude-opus-5-5-high' }]), /same maker \(Claude\)/);
});

test('models: another effort is the same model, and a provider\'s default may be any of its models', () => {
  assert.ok(sameModel({ provider: 'agy', model: 'gemini-helium-high' }, { provider: 'agy', model: 'gemini-helium-low' }));
  assert.ok(sameModel(opus, { provider: 'claude', model: 'default' }));
  assert.ok(!sameModel(opus, sonnet));
  assert.ok(!sameModel({ provider: 'codex', model: 'default' }, { provider: 'claude', model: 'default' }));
  assert.deepEqual(ids(pickModels({ availableProviders: ['agy'], agy: AGY }, { count: 3, usedUp: free })), ['agy gemini-4-hydrogen-xhigh', 'agy gemini-helium-high']);
});

test('models: too few is said, never filled up with the same one', () => {
  const { picks, problem } = pickModels({ ...all, claude: CLAUDE.slice(0, 1) }, { usedUp: gone('agy', 'codex') });
  assert.deepEqual(picks, [opus]);
  assert.match(problem, /1 of 2/);
  assert.match(problem, /the quota of agy is used up/);
  assert.deepEqual(pickModels({ availableProviders: [] }, { usedUp: free }).picks, []);
});

test('models: the judge gets one that none of the rivals has', () => {
  assert.deepEqual(ids(pickModels(all, { count: 1, usedUp: free, not: [opus, { provider: 'codex', model: 'default' }] })), ['agy gemini-4-hydrogen-xhigh'], 'another maker first');
  assert.deepEqual(ids(pickModels(all, { count: 1, not: [opus, sonnet], usedUp: gone('agy', 'codex') })), ['claude haiku']);
  assert.match(pickModels(all, { count: 1, not: [opus, sonnet], usedUp: gone('agy', 'codex') }).note, /claude opus, claude sonnet and claude haiku.*same maker/, 'the note is about the rivals and their judge together');
  assert.throws(() => pickModels(all), /needs usedUp/, 'the quota is never left out in silence');
  assert.match(pickModels(all, { count: 1, not: [opus, sonnet, { provider: 'claude', model: 'haiku' }], usedUp: gone('agy', 'codex') }).problem, /0 of 1/);
});

// ---- Findings on the board ----

const RED = { provider: 'claude', model: 'opus' };
const BLUE = { provider: 'codex', model: 'default' };
/** Posts as they are saved: what red and blue found, and the coordinator's answers, each in a post of its own. */
const board = (red, blue, ...answers) => {
  const posts = [{ seq: 3, from: 'red', findings: readFindings(red, { by: RED, posts: [] }) }, { seq: 5, from: 'blue', findings: readFindings(blue, { by: BLUE, posts: [] }) }];
  for (const a of answers) posts.push({ seq: posts.length + 5, findings: readFindings([a].flat(), { by: null, posts }) });
  return posts;
};
const refused = (given, how, message) => assert.throws(() => readFindings(given, how), message);

test('findings: what several found is one when the answer says so, with everyone who found it and all that is known about it', () => {
  const posts = board([{ what: 'The lock stays' }, { what: 'A name' }], [{ what: 'Nobody frees it', security: true, shown: '`node x` hangs' }], { same: ['3.1', '#5.1'], outcome: 'acted on' });
  const [lock, name] = gatherFindings(posts).findings;
  assert.deepEqual([lock.ids, lock.by, lock.security, lock.shown, lock.outcome], [['3.1', '5.1'], [RED, BLUE], true, "'node x' hangs", 'acted on']);
  assert.deepEqual([name.ids, name.outcome], [['3.2'], undefined]);
  assert.equal(gatherFindings(board([], [])).by.length, 2, 'finding nothing is an answer too');
});

test('findings: the last answer to a number counts, and the others keep theirs', () => {
  const posts = board([{ what: 'A' }, { what: 'B' }], [], { same: ['3.1', '3.2'], outcome: 'dismissed', why: 'old news' }, { same: ['3.1'], outcome: 'acted on' });
  assert.deepEqual(gatherFindings(posts).findings.map((f) => [f.ids, f.outcome]), [[['3.1'], 'acted on'], [['3.2'], 'dismissed']]);
});

test('findings: what cannot be read, or would not count, is refused at once', () => {
  const by = { by: RED, posts: [] };
  refused('x', by, /has to be a list/);
  refused(Array(41).fill({ what: 'x' }), by, /at most 40/);
  for (const f of [{}, null, { what: 'none' }]) refused([f], by, /finding 1 does not say what is wrong/);
  const posts = board([{ what: 'A', shown: '`x`' }], []);
  const as = { by: null, posts };
  refused([{ what: 'mine' }], as, /findings of others/);
  refused([{ same: ['4.1'], outcome: 'acted on' }], as, /no finding #4\.1\. There are #3\.1/);
  refused([{ same: ['1.1'], outcome: 'acted on' }], { by: null, posts: [] }, /none yet/);
  refused([{ same: ['3.1'], outcome: 'dismissed', why: 'fine' }], as, /#3\.1 "A": it was shown failing, so say in checked/);
  assert.equal(findingsText(readFindings([{ same: ['3.1'], outcome: 'dismissed', why: 'fine', checked: 'ran x' }], as), 7), 'Findings:\n- #3.1: dismissed. Why: fine. Checked: ran x');
  assert.equal(findingsText(posts[0].findings, 3), "Findings:\n- #3.1: A. Shown: 'x'");
  assert.equal(findingsText(posts[1].findings, 5), 'Findings: none');
});

test('findings: what does not fit the form is refused with the right form, never left out in silence', () => {
  const by = { by: RED, posts: [] };
  for (const security of ['true', 'maybe', 1, 'false']) refused([{ what: 'x', security }], by, /finding 1: security is true or false, not .*\{ what, security, shown \}/s);
  assert.deepEqual(readFindings([{ what: 'x', security: false, shown: undefined }, { what: 'y', security: true }], by).found, [{ what: 'x' }, { what: 'y', security: true }]);
  refused([{ what: 'x' }, { what: 'y', severity: 'high' }], by, /finding 2 has "severity", which nobody would read.*\{ what, security, shown \}/s);
  refused([{ what: 'x', Security: true }], by, /"Security"/);
  refused([{ what: 'x', same: ['3.1'], outcome: 'acted on' }], by, /"same", "outcome"/);
  for (const shown of ['no', '', 'none', 3, ['npm test']]) refused([{ what: 'x', shown }], by, /finding 1: shown/);
  refused([{ what: 'x'.repeat(301) }], by, /finding 1: what is over 300 characters/);
  refused([{ what: 'x', shown: 'y'.repeat(301) }], by, /finding 1: shown is over 300/);
  refused([{ what: 'x'.repeat(301), security: 'high', severity: 1, shown: 'y'.repeat(400) }, {}], by, (e) => {
    for (const fault of [/finding 1 has "severity"/, /finding 1: what is over 300/, /finding 1: security is true or false, not "high"/, /finding 1: shown is over 300/, /finding 2 does not say what is wrong/]) assert.match(e.message, fault);
    assert.equal(e.message.match(/\{ what, security, shown \}/g).length, 1, 'the form once');
    return true;
  });
  const posts = board([{ what: 'A' }, { what: 'B' }], []);
  const as = { by: null, posts };
  refused([{ same: ['3.1'], outcome: 'dismissed', reason: 'x' }, { same: ['9.9'], outcome: 'acted on', why: 'y'.repeat(301) }, { same: ['3.2'], outcome: 'later' }], as, (e) => {
    for (const fault of [/answer 1 has "reason"/, /#3\.1 "A": it was dismissed without a why/, /#3\.2 "B": it has to be acted on or dismissed/, /answer 2: why is over 300/, /no finding #9\.9/]) assert.match(e.message, fault);
    return true;
  });
  for (const said of [/300 characters/, /true or false/, /no other key/]) assert.match(FINDINGS_RULE, said);
  const good = { same: ['3.1'], outcome: 'acted on' };
  refused([{ ...good, security: false }], as, /answer 1 has "security", which nobody would read.*\{ same, outcome, why, checked \}/s);
  refused([{ ...good, reason: 'x' }], as, /"reason"/);
  refused([{ ...good, same: [3.1] }], as, /numbers as text/);
  for (const same of ['3.1', []]) refused([{ ...good, same }], as, /numbers as text/);
  for (const key of ['why', 'checked']) for (const value of ['no', '', 7, 'y'.repeat(301)]) refused([{ ...good, [key]: value }], as, new RegExp(`answer 1: ${key}`));
  refused([good, { same: ['3.2', '#3.1'], outcome: 'dismissed', why: 'old news' }], as, /#3\.1 is in two of your answers/);
  const { lines } = weighFindings(gatherFindings([...posts, { seq: 9, findings: readFindings([{ ...good, why: 'fixed in abc1234' }], as) }]).findings);
  assert.match(lines[0], /^- Acted on, found by 1 model: A\. Why: fixed in abc1234$/, 'what was said about it is in the report');
});

test('rivals line: a part or a name given twice is refused', () => {
  const said = (line) => readRecipe(plan('- kind: build', '- others depend on: none', line)).problems.join();
  assert.match(said('- rivals: x1. Agents: red, blue. Judge: a. Judge: b. Why: w1. Cost: c1'), /rivals line has Judge twice/);
  assert.match(said('- rivals: x1. Agents: red, red, blue. Judge: a. Why: w1. Cost: c1'), /names @red twice/);
});

test('findings: the report waits only for those that block, and lists the others without an answer', () => {
  assert.equal(challengeReport([{ seq: 1 }]), null);
  const team = [{ name: 'red', ...RED }, { name: 'blue', ...BLUE }];
  const { lines, blocking } = challengeReport([{ seq: 1, kind: 'approved' }, ...board([{ what: 'A name' }], [{ what: 'A key', security: true }])], { code: team });
  assert.deepEqual(blocking, ['#5.1 "A key": it has to be acted on or dismissed']);
  assert.equal(lines[0], '- The finished code: 2 models looked for what is wrong: claude opus, codex default.');
  assert.match(lines.join('\n'), /Not answered, found by 1 model: A name \(#3\.1\)/);
  assert.equal(challengeReport([board([], [])[0]], { code: [team[0]] }).lines.at(-1), '- They found nothing.');
});

test('challenge: it is one by several models only when two agents looked on two models', () => {
  const at = (name, model, provider = 'claude') => ({ name, provider, model });
  assert.deepEqual(severalModels([]), { ok: false, text: 'Nobody looked for what is wrong.' });
  assert.deepEqual(severalModels([at('red', 'opus')]), { ok: false, text: 'Only claude opus looked for what is wrong, so this is no second opinion.' });
  assert.deepEqual(severalModels([at('red', 'opus'), at('blue', 'opus')]), severalModels([at('red', 'opus')]), 'the same model twice');
  assert.equal(severalModels([at('red', 'default')]).text, 'Only claude default looked for what is wrong, so this is no second opinion.');
  assert.equal(severalModels([at('red', 'opus'), at('blue', 'default')]).ok, false, 'default may be that very model');
  const one = severalModels([at('red', 'opus'), at('red', 'sonnet')]);
  assert.equal(one.ok, false);
  assert.match(one.text, /^Only @red looked for what is wrong, on claude opus and claude sonnet/, 'one agent that changed its model');
  assert.equal(severalModels([at('red', 'opus'), { name: 'blue' }]).ok, false, 'a model nobody knows is no second one');
  assert.deepEqual(severalModels([at('red', 'opus'), at('blue', 'default')]).text, severalModels([at('blue', 'default'), at('red', 'opus')]).text);
  assert.match(severalModels([at('blue', 'default'), at('red', 'opus')]).text, /^Only claude opus is known to have looked for what is wrong, so this is no second opinion\. Nobody named the model of @blue \(claude default\), so it may be the same one\.$/);
  assert.match(severalModels([at('blue', 'default'), at('red', 'opus'), at('red', 'sonnet')]).text, /^Only @red is known to have looked for what is wrong on claude opus and claude sonnet/);
  assert.deepEqual(severalModels([at('red', 'opus'), at('blue', 'default', 'codex')]), { ok: true, text: '2 models looked for what is wrong: claude opus, codex default.' });
  assert.match(severalModels([at('red', 'opus'), at('blue', 'sonnet')]).text, /^2 models looked for what is wrong: claude opus and claude sonnet come from the same maker \(Claude\)/);
  assert.match(severalModels([at('red', 'opus'), at('blue', 'sonnet'), at('green', 'default', 'codex')]).text, /^3 models looked for what is wrong: claude opus, claude sonnet, codex default\. claude opus and claude sonnet come from the same maker/, 'the third is named too');
});

test('challenge: who proved first makes no difference, also when nobody named the model of one', () => {
  const orders = (team) => (team.length < 2 ? [team] : team.flatMap((m, i) => orders(team.toSpliced(i, 1)).map((rest) => [m, ...rest])));
  const at = (name, model, provider = 'claude') => ({ name, provider, model });
  const says = (team) => orders(team).map((o) => severalModels(o));
  for (const o of says([at('amber', 'default'), at('red', 'opus'), at('blue', 'sonnet')])) {
    assert.equal(o.ok, true);
    assert.match(o.text, /^2 models looked for what is wrong: /, 'the one without a name is no third');
    assert.doesNotMatch(o.text, /default/);
  }
  for (const o of says([at('amber', 'default'), at('red', 'opus'), at('blue', 'default', 'codex')])) assert.match(o.text, /^2 models looked/);
  for (const o of says([at('amber', 'default'), at('red', 'opus'), at('blue', 'opus')])) assert.equal(o.ok, false);
  for (const by of orders([{ ...RED, model: 'default' }, RED, { ...RED, model: 'sonnet' }])) assert.match(weighFindings([{ what: 'x', by }]).left[0], /found by 2 models/, 'a finding too');
});

test('challenge: in a quest with a recipe only a challenger looked, and at the plan only when there was one', () => {
  const plan = { recipe: 'build', proofLevel: 'Quick', recipePlan: { dependsOn: 'the format' } };
  const approved = { seq: 6, kind: 'approved' };
  const as = (marks) => board([], []).map((p) => ({ ...p, findings: { ...p.findings, ...marks } }));
  for (const [marks, text] of [[{}, /Nobody looked/], [{ challenger: true }, /Nobody looked/], [{ challenger: true, plan: true }, null]]) {
    const { needs, lines } = challengeReport([...as(marks), approved], { plan }) ?? {};
    if (text) assert.match(needs[0], text, JSON.stringify(marks));
    else assert.deepEqual([needs, lines[0].slice(0, 27)], [[], '- The plan: 2 models looked']);
  }
  const late = as({}).map((p) => ({ ...p, seq: p.seq + 10 }));
  assert.deepEqual(challengeReport([approved, ...late], { plan }).lines, [], 'whoever only tests is not named as one who looked');
  assert.match(challengeReport([approved, ...as({ challenger: true }).map((p) => ({ ...p, seq: p.seq + 10 }))], { plan }).lines[0], /@red \(claude opus\).* sent findings without a proof/);
});

test('challenge: the plan and the finished code each have their own line, and a plan that needed one and did not get it is told first', () => {
  const plan = { proofLevel: 'Quick', recipePlan: { dependsOn: 'the format' } };
  const approved = { seq: 4, kind: 'approved' };
  const [red, blue] = board([], []);
  const code = [{ name: 'red', ...RED }, { name: 'blue', ...BLUE }];
  const one = challengeReport([red, approved, blue], { plan, code });
  assert.match(one.lines[0], /^- The plan: Only claude opus looked/);
  assert.match(one.lines[1], /^- The finished code: 2 models looked/);
  assert.deepEqual(one.needs, ['- Not done: a challenge of the plan by several models, before you approved it. Only claude opus looked for what is wrong, so this is no second opinion.'], 'a reason given in skipped is about the code');
  const both = challengeReport([red, { ...blue, seq: 3.5 }, approved], { plan, code });
  assert.deepEqual(both.needs, []);
  assert.match(both.lines[0], /^- The plan: 2 models looked/);
  assert.match(challengeReport([red, approved, blue], { plan, code: [code[0]] }).lines[1], /^- The finished code: Only claude opus looked.*@blue \(codex default\) sent findings without a proof that counts\./);
  assert.match(challengeReport([approved], { plan }).needs[0], /Nobody looked/);
  assert.deepEqual(challengeReport([approved], { code }).lines, ['- The finished code: 2 models looked for what is wrong: claude opus, codex default.'], 'a proof without findings says no more than that');
  assert.deepEqual(challengeReport([red, approved]).lines, ['- The plan: Only claude opus looked for what is wrong, so this is no second opinion.', '- They found nothing.'], 'whoever read only the plan is not named with the code');
  for (const calm of [{ proofLevel: 'Quick', recipePlan: { dependsOn: null } }, { proofLevel: 'Strict', proofRise: { from: 'Quick' }, recipePlan: { dependsOn: null } }, { proofLevel: 'Strict' }]) assert.equal(challengeReport([approved], { plan: calm }), null, JSON.stringify(calm));
  assert.equal(challengeReport([approved], { plan: { proofLevel: 'Strict', recipePlan: { dependsOn: null } } }).needs.length, 1);
});

// ---- Rivals in a running quest ----

const RIVAL_PLAN = { recipePlan: readRecipe(plan(...BUG, '- fails: `x`', RIVALS)), agents: parseAgents(AGENTS).agents };
const on = (name, model, provider = 'claude') => ({ name, provider, model });

test('rivals: everyone counts with the model they are on now, also a second one with the same part', () => {
  const ok = { approved: true };
  assert.equal(rivalClash(RIVAL_PLAN, {}, on('judge', 'default', 'codex'), ok), null);
  assert.match(rivalClash(RIVAL_PLAN, {}, on('judge', 'opus'), ok), /another model.*claude opus/);
  assert.match(rivalClash(RIVAL_PLAN, { red: on('red', 'haiku') }, on('judge', 'haiku'), ok), /claude haiku/);
  assert.match(rivalClash(RIVAL_PLAN, { red: on('red', 'opus'), 'red-2': on('red-2', 'haiku') }, on('judge-2', 'haiku'), ok), /claude haiku/);
  assert.equal(rivalClash(RIVAL_PLAN, {}, on('tester', 'opus'), ok), null, 'whoever has no part may run on any model');
  assert.match(rivalClash(RIVAL_PLAN, {}, on('red', 'opus'), { approved: false }), /only after the person approved/);
  assert.match(rivalClash(RIVAL_PLAN, {}, { ...on('green', 'fable'), role: 'rival' }, ok), /names red, blue as the rivals/);
  assert.match(rivalClash({ recipe: 'build' }, {}, { ...on('green', 'fable'), role: 'rival' }, ok), /names no rivals/);
  assert.equal(rivalClash({}, {}, { ...on('green', 'fable'), role: 'rival' }, ok), null, 'without a recipe the word means nothing');
  assert.equal(rivalClash({}, {}, on('green', 'fable'), ok), null);
});

test('rivals: a name that the plan gives counts before "<name>-<more>", so build and build-2 are two of them', () => {
  const named = (rivals, ...lines) => ({ recipePlan: readRecipe(plan(...BUG, '- fails: `x`', `- rivals: the format. Agents: ${rivals}. Judge: umpire. Why: all read it. Cost: twice`)), agents: parseAgents(`## Agents\n- size: medium\n${lines.map((l) => `- ${l}, because x\n`).join('')}`).agents });
  const two = named('build, build-2', 'build (builder): claude opus high', 'build-2 (builder): claude sonnet high', 'umpire (judge): claude haiku high');
  const both = { build: on('build', 'opus'), 'build-2': on('build-2', 'sonnet') };
  const ok = { approved: true };
  for (const model of ['opus', 'sonnet']) assert.match(rivalClash(two, both, on('umpire', model), ok), new RegExp(`claude ${model}`), model);
  assert.equal(rivalClash(two, both, on('umpire', 'haiku'), ok), null);
  assert.match(rivalClash(two, { ...both, 'build-2-b': on('build-2-b', 'fable') }, on('umpire', 'fable'), ok), /claude fable/, 'a second one like build-2');
  assert.match(rivalsReport(two, both).lines[0], /@build \(claude opus\) and @build-2 \(claude sonnet\) each made/);
  const other = named('build, blue', 'build (builder): claude opus high', 'blue (builder): claude sonnet high', 'build-2 (tester): claude haiku high', 'umpire (judge): codex default high');
  assert.equal(rivalClash(other, {}, on('build-2', 'sonnet'), ok), null, 'the plan has it for something else');
  assert.equal(rivalClash(other, { 'build-2': on('build-2', 'haiku') }, on('umpire', 'haiku'), ok), null);
});

test('rivals: whoever made a version counts for the judge, also one that has ended or was followed by another', () => {
  const ok = { approved: true };
  const ended = { ...on('red', 'opus'), status: 'killed' };
  assert.match(rivalClash({ ...RIVAL_PLAN, agents: { ...RIVAL_PLAN.agents, red: { ...RIVAL_PLAN.agents.red, model: 'fable' } } }, { red: ended }, on('judge', 'opus'), ok), /@red.*claude opus/);
  assert.match(rivalClash(RIVAL_PLAN, { red: ended, 'red-2': on('red-2', 'haiku') }, on('judge', 'opus'), ok), /@judge and @red are both on claude opus/);
  assert.equal(rivalClash(RIVAL_PLAN, { blue: on('blue', 'sonnet') }, on('red', 'sonnet'), ok), null);
  assert.match(rivalClash(RIVAL_PLAN, { blue: on('blue', 'sonnet') }, on('red', 'sonnet'), { ...ok, apart: true }), /@blue made a version on claude sonnet already/);
  assert.equal(rivalClash(RIVAL_PLAN, { red: on('red', 'opus'), blue: on('blue', 'sonnet') }, on('red', 'opus'), { ...ok, apart: true }), null, 'its own model is no other rival\'s');
  assert.equal(rivalClash(RIVAL_PLAN, { red: on('red', 'haiku'), judge: on('judge', 'haiku') }, on('red', 'opus'), ok), null, 'an agent that switches leaves its old model, and so ends a clash');
});

test('rivals: the report tells what really ran, and what the person approved and did not get stands apart', () => {
  assert.equal(rivalsReport({}, {}), null);
  const both = { red: on('red', 'opus'), blue: on('blue', 'sonnet') };
  const all = rivalsReport(RIVAL_PLAN, { ...both, judge: on('judge', null, 'codex') });
  assert.match(all.lines[0], /@red \(claude opus\) and @blue \(claude sonnet\) each made.*"how posts are stored"\. @judge \(codex default\) judged them\. claude opus and claude sonnet come from the same maker/);
  assert.deepEqual(all.needs, []);
  const alone = rivalsReport(RIVAL_PLAN, both);
  assert.match(alone.lines[0], /each made/);
  assert.match(alone.needs.join(), /^- You approved rivals for "how posts are stored", but no judge looked at the versions\./);
  assert.deepEqual(rivalsReport(RIVAL_PLAN, { red: both.red }), { lines: [], needs: ['- You approved rivals for "how posts are stored" (red, blue), but only @red (claude opus) made a version.'] });
  assert.match(rivalsReport(RIVAL_PLAN, {}).needs[0], /none of them made a version/);
});

// ---- The page the coordinator reads ----

test('skill page: its examples pass the checks it describes', () => {
  const page = fs.readFileSync(new URL('../skill/quest/recipes.md', import.meta.url), 'utf8');
  const [example, answer] = [...page.matchAll(/```md\n([\s\S]*?)```/g)].map((m) => m[1]);
  const filled = (text) => text.replace(/<[^>]*>/g, 'something real');
  assert.deepEqual(recipeFailures(filled(example), { plan: { recipe: 'bug' } }), []);
  assert.match(recipeFailures(example).join(), /make it fail/, 'the template itself is no answer');
  assert.deepEqual(answerLacks(filled(answer)), []);
  assert.match(page, /all their numbers in one `same` list/);
  assert.match(page, /Rivals build/);
  assert.match(page, /Other text goes above the first field/);
  assert.match(page, /not proven against the original fault/);
  const rivals = filled(/`(- rivals: .*)`/.exec(page)[1]).replace('Judge: something real', 'Judge: judge');
  assert.deepEqual(failuresOf('- kind: build', '- others depend on: none', rivals), []);
});

test('skill pages: every rule of the quest is still on one of them, however short they get', () => {
  const page = (name) => fs.readFileSync(new URL(`../skill/quest/${name}.md`, import.meta.url), 'utf8');
  const skill = page('SKILL');
  assert.ok(skill.split(/\s+/).filter(Boolean).length <= 2800, 'an agent reads this page at every start');
  for (const name of ['recipes', 'evidence', 'side-quests']) assert.ok(skill.includes(`](${name}.md)`), `it names ${name}.md`);
  // What the coordinator has to know without opening another page.
  for (const rule of ['goal back in one line', 'Pass `recipe` to `swarm_plan` in every new quest', 'person can change it', 'No plan, no approval|no plan, no approval', 'one researcher, no Council, one builder',
    'never guess a number', 'one to three researchers', 'at most three questions', 'show a sketch', 'without: \\["name"\\]', 'Whether the point is any good', 'both sides and your choice', 'not from one report',
    'only the person approves', 'needs a new `swarm_propose`', 'every researcher and challenger opens it', 'Only you edit the plan', 'once all have answered', 'never `plan_file` itself', 'choice that is the person\'s goes under Open decisions', '`warnings` goes under Open decisions', 'wait for the person on nothing', '#<number> yes', 'proven three times', 'can go up, never down', 'No formal model', 'provider or model',
    'at most two fix rounds|At most two fix rounds', 'Never loosen or delete a test', 'built and tested none of it', 'uses the result as the person would', 'never the builders\' reports', 'not told it is a test', 'No `git push`, no pull request, no merge into main',
    '12 at work', 'Only the person resumes', 'when the quota returns', 'one at a time', 'Rerun the most important commands', 'only about what a saved proof shows', 'what the person corrected', 'what each choice means for them', 'look where they are', 'at most five leftovers', 'under "Done when"', 'approval stays', 'Then stop\\. The person reviews', 'back to `archive`', '### 3[^]*\\[evidence\\.md\\]\\(evidence\\.md\\)[^]*### 4', '### 3[^]*\\[side-quests\\.md\\]\\(side-quests\\.md\\)[^]*### 4',
    'Only after the person completes the quest', 'record\\.dir', 'withoutRecord', 'repository the step\'s files lie in', 'commit of each', 'point no judge answered', 'reads each of them first', '`none` for a model without effort levels', 'without `stage` is at the Forge', 'more than 5 building steps, or too much for one agent', 'More than 5 building steps need', 'Rivals run only']) assert.match(skill, new RegExp(rule), rule);
  // The plan's rules about recipes and rival models.
  const recipes = page('recipes');
  for (const rule of ['every researcher and challenger', 'pass or fail for each heading', 'The person has the final say', 'hears every change before the person does', 'Each finished change goes out at once', 'Propose waits for every answer', 'challengers\' too', 'on the board or on the real screen', 'never repaired quietly', 'three messages back and forth', 'nobody turns a `NOT VERIFIED` into a pass', 'What two agents agree', 'who agrees, who does not and why', 'make it fail first', 'prove it wrong', 'not reproduced', 'commits the test that fails before', 'The same steps again', 'two or more researchers the Council meets', '## Sources', '## Recommendation', 'nobody changes a file',
    'its own plan and approval|a plan and a yes', 'different models get the same task', 'on the plan, after the Council and before', 'on the finished code', 'saved data, sign-in, payments and privacy', 'A small job skips it unless', 'several models found comes first',
    'only when someone can show it failing', 'security problem is always checked', 'acted on, or dismissed|"acted on"', 'hard to undo', 'judge made none of the versions', 'on a model that none of the rivals has', 'several times as much', 'good ideas from the others',
    'Different makers first', 'as far as quota lasts', 'different models of that maker', 'the report says so', 'read in each of them', 'two agents on two models', 'Any other key is refused', 'the step it is about', 'under "Needs you"']) assert.match(recipes, new RegExp(rule), rule);
  for (const rule of ['Wake only who has work', 'Long output goes to a file', 'A new job gets a fresh agent', 'gets its plan read', 'Never lower a level to save tokens', 'a second look after every code fix, and the full test run on the final commit']) assert.ok(recipes.includes(rule), rule);
  for (const rule of ['Something to open, early', 'never pushed or installed unless the approved plan says so', 'Small steps, side by side', 'needs a reason there', 'A time when looking for faults ends', 'never ends a check that the level asks for', 'logs/later.md', 'copy it to the project\'s notes']) assert.ok(recipes.includes(rule), rule);
  assert.match(page('evidence'), /once for each batch[^]*again on the final commit/);
  // The tool starts only the checker before the merge, and takes its result after a fix only once the change is recorded.
  for (const rule of ['only the checker can look at the builder\'s branch before the merge', 'only the main coordinator can start the second one then', 'record it with `do: "change"`, or the checker\'s result is refused']) assert.ok(page('evidence').includes(rule), rule);
  assert.doesNotMatch(page('side-quests'), /by both at once/);
  assert.match(page('side-quests'), /Only you start challengers and answer findings/);
  for (const rule of ['Only agents with the role `challenger` count', 'only `"whole"` will do', 'what a challenger sends before that does not count for the plan']) assert.ok(page('recipes').includes(rule), rule);
  assert.match(page('side-quests'), /delivered while a finding that holds back the report has no answer names it/);
  // What steps 6 and 7 say about proof, when the work is in more than one repository too.
  const evidence = page('evidence');
  for (const rule of ['stays up', 'those the steps\' `owns` lie in, and no other', 'changed no files', 'cover each repository', '<commit>, <commit> whole quest', '`check: "eval"`', 'decision you made', 'also runs below Strict', '`output: ""`', 'look at a window', 'opens with them', 'how many of the level', 'only reads tests nothing', 'everything runs again on the final commit', 'two challengers on two models', 'only while its worktree\'s branch still has that commit', 'or when the agent whose proof it is has its own folder in that repository', 'Do not move the quest\'s folder with `swarm_plan` after the approval', 'name the repository in the plan and propose it again']) assert.match(evidence, new RegExp(rule), rule);
  for (const rule of ['measures it the same way at the end', 'The builder plants first', 'tries by hand', 'at most ten things a script cannot', 'could lose work, get a wrong answer or be locked out', 'the same tester checks the fix', 'look at that commit at the same time', 'waits for both lists', 'all the serious ones in one round', 'runs once for each batch, before it is merged', 'one full round on the final commit', 'red: new code', 'Leftovers', 'at most five', 'A leftover never stands for something the approved plan promised']) assert.ok(evidence.includes(rule), rule);
});

// ---- The pages and the tools they describe ----

const source = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const PAGES = ['SKILL', 'recipes', 'evidence', 'side-quests'];

test('skill pages: the numbers, answers and arguments they name are the tools\' own', async (t) => {
  const pages = Object.fromEntries(PAGES.map((name) => [name, source(`skill/quest/${name}.md`)]));
  const all = Object.values(pages).join('\n');

  const silent = Number(/const SILENT_MS = (\d+) \* 60_000/.exec(source('bin/herdr-swarm.mjs'))[1]);
  // Every place that says a number, on every page: a right one on one page must not hide a wrong one on another.
  const says = (what, pattern, right) => {
    const places = PAGES.flatMap((name) => [...pages[name].matchAll(pattern)].map((m) => [name, (m[1] ?? m[0]).toLowerCase()]));
    assert.ok(places.length, `a page says ${what}`);
    for (const [name, said] of places) assert.ok(right.map(String).includes(said), `${name}.md says ${said} for ${what}, the tool ${right[0]}`);
  };
  says('the words in a post', /(\d+) words each/g, [CHAT_WORDS]);
  says('the posts in a round', /(\d+) posts to teammates/g, [CHAT_POSTS]);
  says('the agents at work', /\d+(?= (?:agents are )?at work)|(?<=among the )\d+/g, [MAX_PARALLEL]);
  says('the minutes of silence', /silent for (\d+) minutes/g, [silent]);
  says('the fix rounds', /(?:at most (?=\w+ fix rounds)|fixed at most )(\w+)/gi, [['no', 'one', 'two', 'three'][FIX_ROUNDS], ['never', 'once', 'twice', 'three times'][FIX_ROUNDS]]);
  const limit = (size) => new RegExp(`const ${size} = \\{ lines: (\\d+), files: (\\d+) \\}`).exec(source('lib/evidence.mjs')).slice(1);
  for (const [size, words] of [['SMALL', /up to (\d+) lines in (\d+) files, or/g], ['MEDIUM', /documents up to (\d+) lines in (\d+) files/g], ['LARGE', /over (\d+) lines or (\d+) files/g]]) {
    const places = [...all.matchAll(words)];
    assert.ok(places.length, `a page says the ${size} limit of the levels`);
    for (const m of places) assert.deepEqual(m.slice(1), limit(size), `"${m[0]}" is the ${size} limit of the levels`);
  }

  const answers = [...all.matchAll(/`(v(?:<number>|\d+) [^`]*)`/g)].map((m) => m[1].replace('<number>', '3').replace(/<[^>]*>/g, 'something real'));
  assert.ok(answers.length >= 3, 'both answers and the one that looks like an objection');
  for (const text of answers) assert.equal(readAnswer(text)?.says, true, `the tool takes "${text}"`);
  assert.equal(readAnswer(answers.find((a) => a.includes('but change')))?.verdict, 'fine', 'the warning about it still holds');

  const code = pages.recipes.match(/`[^`\n]+`/g); // the page that explains these calls, and in code, not in prose
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { result } = await createServer({ appHome: home, watchdogMs: 0 }).handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const props = Object.fromEntries(result.tools.map((tool) => [tool.name, tool.inputSchema.properties]));
  for (const [tool, names] of [['swarm_plan', ['change', 'change_file', 'on', 'typo', 'restore', 'no']], ['swarm_council', ['without', 'reason']]]) {
    for (const name of names) {
      assert.ok(props[tool][name], `${tool} takes ${name}`);
      assert.ok(code.some((span) => new RegExp(`\\b${name}\\b`).test(span)), `recipes.md names ${name}`);
    }
  }
  const actions = [...pages['side-quests'].matchAll(/^\| `(\w+)` \|/gm)].map((m) => m[1]).filter((name) => name !== 'do'); // its header
  assert.deepEqual([...actions].sort(), [...props.swarm_side_quest.do.enum].sort(), 'the table of actions is the tool\'s own');
});

// What steps 11 to 18 built: [page, what it says there, file of the tool, what the tool has for it].
const BUILT = [
  ['SKILL', 'exactly the line|give them the exact line, and never write it for them', 'mod/chat-state.js', 'text.startsWith("@coordinator switch @")'],
  ['SKILL', '`person_post`, the number of their newest such post', 'bin/herdr-swarm.mjs', 'person_post: { type: \'integer\''],
  ['SKILL', 'without `person_post` is your own decision and takes no `effort`', 'bin/herdr-swarm.mjs', 'effort goes with person_post'],
  ['SKILL', 'to another maker, after its jobs too', 'bin/herdr-swarm.mjs', 'it switches when its turn ends'],
  ['SKILL', 'Pause and quota hold it', 'bin/herdr-swarm.mjs', "'paused'"],
  ['SKILL', 'You cannot be switched', 'lib/decisions.mjs', 'the coordinator cannot be switched'],
  ['SKILL', 'herdr-swarm diagram <swarm_id>` draws who does what, only to look at', 'bin/herdr-swarm.mjs', "cmd === 'diagram'"],
  ['SKILL', 'design <swarm_id> ask --canvas <folder> --board <name>`[^\\n]*`--person-post', 'bin/herdr-swarm.mjs', 'design <swarm_id> add --canvas <folder> --board <name> [--title <text>] [--png <file>] [--person-post'],
  ['SKILL', 'Both before the plan is approved, and only they answer', 'bin/herdr-swarm.mjs', 'a design cannot be approved with it any more'],
  ['SKILL', 'or `in_chat` \\(their words\\)', 'lib/decisions.mjs', "in_chat: 'what they wrote in your chat'"],
  ['SKILL', 'need "#<number> yes" or "no" on a line with nothing else', 'lib/decisions.mjs', 'What they write in your chat does not count for it'],
  ['SKILL', 'quoted words, never an answer, a yes or a switch', 'mod/chat-state.js', 'About "'],
  ['SKILL', 'or what the person switched it to', 'bin/herdr-swarm.mjs', 'switches.lines'],
  ['side-quests', '`wakes: true` in `plan.json`, a failed check wakes', 'bin/herdr-swarm.mjs', 'wakes: true'],
  ['side-quests', 'the merged fix wakes the same checker', 'bin/herdr-swarm.mjs', 'is woken by itself'],
  ['side-quests', '`waits to be woken`: leave it', 'bin/herdr-swarm.mjs', 'waits to be woken for step'],
  ['side-quests', '`Go on by hand: swarm_add …`', 'bin/herdr-swarm.mjs', 'Go on by hand: swarm_add'],
  ['side-quests', 'or that nobody is woken because a case failed', 'lib/side-quests.mjs', 'a case failed, and the coordinator says who mends it'],
  ['SKILL', "a no counts anywhere, except in a switch's reason", 'lib/decisions.mjs', 'A yes approves something, so it has to stand on a line'],
  ['side-quests', 'A `done` that changed nothing wakes nobody', 'lib/side-quests.mjs', 'said it is done and changed nothing that was not known before'],
  ['side-quests', 'The first checker and prover of a step are still yours', 'bin/herdr-swarm.mjs', "the first of that lane is the coordinator's to start"],
  ['side-quests', 'Only tests changed after a `VERIFIED`\\? Record it', 'bin/herdr-swarm.mjs', 'record'],
  ['recipes', `holds no findings, and its limit at the Council is ${COUNCIL_POSTS} posts`, 'lib/gate.mjs', 'export const COUNCIL_POSTS'],
];

test('skill pages: what the newest steps built is said, and the tools still do it', () => {
  for (const [page, says, file, has] of BUILT) {
    assert.match(source(`skill/quest/${page}.md`), new RegExp(says), `${page}.md: ${says}`);
    assert.ok(source(file).includes(has), `${file} no longer has "${has}", which ${page}.md rests on`);
  }
});

test('skill pages: the lines they give are read by the tools', () => {
  const skill = source('skill/quest/SKILL.md');
  const line = /`(@coordinator switch @[^`]*)`/.exec(skill)[1];
  assert.deepEqual(switchesIn(line).map((x) => [x.name, x.to]), [['build', { provider: 'claude', model: 'opus', effort: 'high' }]]);
  assert.deepEqual(testersIn(`## Agents\n${/`(tests: [^`]*)`/.exec(source('skill/quest/evidence.md'))[1]}\n`), { tests: { 'test-a': ['2', '5'], 'test-b': ['1', '3'] }, odd: [] });
  const asked = (words) => { const head = /`(About "\.\.\." in the plan:)`/.exec(skill)[1]; return words.startsWith(head.split('...')[0]); };
  assert.ok(asked(quoteText([{ head: 'Step 1', text: 'x' }], '')), quoteText([{ head: 'Step 1', text: 'x' }], ''));
  const ask = { seq: 3, kind: 'decision', from: 'coordinator', decision: { kind: 'ask', adds: true, what: 'w', why: 'y', default: 'd' } };
  assert.throws(() => answeredQuestion({ answers: 3, in_chat: 'yes' }, [ask]), /does not count/);
});

// Each "(checked)" on a page, and the refusal in the tools that it rests on: [page, words on the same line, file, words of the refusal].
const CHECKED = [
  ['SKILL', 'skips the gate', 'bin/herdr-swarm.mjs', 'approval cannot be switched off on a quest that started gated'],
  ['SKILL', 'A question ends with an answer', 'bin/herdr-swarm.mjs', 'Nothing to propose: '],
  ['SKILL', '**Small job?**', 'bin/herdr-swarm.mjs', 'A small job has one researcher'],
  ['SKILL', '`setup`: a command', 'lib/pipeline.mjs', 'the plan file does not show it'],
  ['SKILL', '**A design?**', 'bin/herdr-swarm.mjs', 'The plan or a saved design changed since it was proposed'],
  ['SKILL', 'call `swarm_council` with those points', 'bin/herdr-swarm.mjs', 'has not taken part: call swarm_council'],
  ['SKILL', 'once all have answered', 'bin/herdr-swarm.mjs', 'not answered v${asks.n} of the plan'],
  ['SKILL', '**Record every decision**', 'lib/decisions.mjs', 'Not recorded. A decision of kind'],
  ['SKILL', '**The finish line is fixed.**', 'lib/pipeline.mjs', 'only the person can change it'],
  ['SKILL', 'can go up, never down', 'lib/evidence.mjs', 'The level can be raised, never lowered'],
  ['SKILL', 'No formal model', 'lib/evidence.mjs', 'a formal model runs only for a rule that the approved plan names'],
  ['SKILL', 'Anyone else, or another model', 'lib/agents.mjs', 'say why in reason: it is recorded as your decision'],
  ['SKILL', '12 at work', 'bin/herdr-swarm.mjs', 'agents are at work, and'],
  ['SKILL', 'Only the person resumes', 'bin/herdr-swarm.mjs', '. Only the person'],
  ['SKILL', '**Test results** come from somebody', 'lib/verdicts.mjs', 'so it is no tester'],
  ['SKILL', 'name a commit of each', 'lib/verdicts.mjs', 'and the files of ${what} lie in'],
  ['SKILL', 'point no judge answered', 'bin/herdr-swarm.mjs', 'these checks have no pr'],
  ['SKILL', 'It is refused while a step', 'bin/herdr-swarm.mjs', 'every building step needs a tester\'s VERIFIED'],
  ['SKILL', '10 posts to teammates', 'bin/herdr-swarm.mjs', 'a post to the team takes at most'],
  ['evidence', 'count for nothing', 'lib/evidence.mjs', 'A run or a yes in a post that says it is no pass counts for nothing'],
  ['recipes', 'After the approval it stays', 'lib/recipes.mjs', 'its recipe cannot change any more'],
  ['recipes', 'the recipe the quest was started with', 'lib/recipes.mjs', 'this quest was started as'],
  ['recipes', '**Say it in the plan.**', 'lib/recipes.mjs', 'the plan of a bug shows the command'],
  ['recipes', 'No other workspace is given out', 'lib/recipes.mjs', 'In a question nobody can change files'],
  ['recipes', 'in this form', 'bin/herdr-swarm.mjs', 'Not answered yet:'],
  ['recipes', 'needs a plan and a yes', 'lib/recipes.mjs', 'recipe is for quests with a plan the person approves'],
  ['recipes', 'instead of writing over it', 'bin/herdr-swarm.mjs', 'These lines are in the plan file and not in yours'],
  ['recipes', 'A bare "fine" is refused', 'bin/herdr-swarm.mjs', 'it is no clear answer'],
  ['recipes', 'While one is open', 'bin/herdr-swarm.mjs', 'wants a change (#'],
  ['recipes', 'Propose waits for every answer', 'bin/herdr-swarm.mjs', 'not answered v${asks.n} of the plan'],
  ['recipes', 'the person sees the reason', 'bin/herdr-swarm.mjs', 'Say why with reason: the person sees that'],
  ['recipes', 'its name is taken', 'bin/herdr-swarm.mjs', 'is already active in swarm'],
  ['recipes', 'only the main coordinator can start one', 'bin/herdr-swarm.mjs', 'Say which step of your side quest'],
  ['recipes', 'does not count for the plan', 'lib/recipes.mjs', '(m.plan || !plan.recipe)'],
  ['recipes', 'the report asks for it', 'bin/herdr-swarm.mjs', 'these checks have no pr'],
  ['recipes', 'two agents on two models', 'lib/recipes.mjs', 'so this is no second opinion'],
  ['recipes', 'two agents on two models', 'bin/herdr-swarm.mjs', 'only an agent with the role "challenger"'],
  ['recipes', 'what one finds is held', 'bin/herdr-swarm.mjs', 'Held: this went to @coordinator alone'],
  ['recipes', 'Any other key is refused', 'lib/recipes.mjs', 'throw refuse(`${wrong.join(\'; \')}. ${form}`)'],
  ['recipes', '**What the report waits for:**', 'bin/herdr-swarm.mjs', 'these findings have no answer'],
  ['recipes', '**What the report waits for:**', 'lib/recipes.mjs', 'f.steps.every((step) => stopped.includes(step))'],
  ['recipes', 'and not in a quest with side quests', 'lib/recipes.mjs', 'the plan names no rivals, and they run only when it does'],
  ['recipes', 'and not in a quest with side quests', 'bin/herdr-swarm.mjs', 'rivals do not work in a quest with side quests'],
  ['recipes', 'Rivals build, so none of them', 'lib/recipes.mjs', 'so it cannot build a version'],
  ['recipes', 'Rivals build, so none of them', 'lib/recipes.mjs', 'the judge has to be on another model'],
  ['recipes', 'A step for each is refused', 'lib/gate.mjs', 'but neither runs after the other'],
  ['side-quests', 'Only you start challengers', 'bin/herdr-swarm.mjs', 'only the orchestrator starts challengers'],
  ['side-quests', 'Only you start challengers', 'lib/recipes.mjs', 'export const openFindings'],
  ['side-quests', 'A check of unmerged work is refused', 'bin/herdr-swarm.mjs', 'so what you tested does not have it'],
  ['side-quests', 'counts for nothing', 'bin/herdr-swarm.mjs', 'nothing was recorded in the lists of the side quests'],
  ['side-quests', 'counts for nothing', 'lib/side-quests.mjs', 'if (t.rounds > FIX_ROUNDS)'],
  ['side-quests', 'Only a coordinator starts agents', 'bin/herdr-swarm.mjs', 'only the coordinators start agents'],
];

test('skill pages: every "(checked)" rests on a refusal that the tools still have', () => {
  for (const name of PAGES) {
    const rows = CHECKED.filter(([page]) => page === name);
    const used = new Set();
    for (const line of source(`skill/quest/${name}.md`).split('\n')) {
      // Where the word is explained is no claim.
      const marks = line.replace(/\*\*\(checked\)\*\* means|marked \(checked\)|the \(checked\) rules/g, '').match(/\(checked\b/g)?.length ?? 0;
      if (!marks) continue;
      const mine = rows.filter((row) => line.includes(row[1]));
      assert.ok(mine.length >= marks, `${name}.md: ${marks} "(checked)" and ${mine.length} of them known here: ${line.slice(0, 120)}`);
      for (const row of mine) used.add(row);
    }
    for (const row of rows) assert.ok(used.has(row), `${name}.md no longer marks "${row[1]}" as (checked)`);
  }
  for (const [, , file, words] of CHECKED) assert.ok(source(file).includes(words), `${file} no longer says "${words}"`);
});
