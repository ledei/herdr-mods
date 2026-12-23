// The pipeline rules a plan has to follow, on top of gate.mjs. Each group has its own file; this one has the plan's
// sections, the finish line and the approved designs.
import { agentFailures, buildingSteps, parseAgents } from './agents.mjs';
import { reposInside } from './repos.mjs';
import { evalChanges, proofLevel, readProofPlan } from './evidence.mjs';
import { FENCE, beforeApproval, parseSteps, section, stepName } from './gate.mjs';
import { readRecipe, recipeFailures } from './recipes.mjs';

/** Written as `plan.rules` when a gated quest is created. A quest without it is older than these rules and finishes by the old ones. From 2 on the team answers a changed plan (plan-versions.mjs). */
export const RULES = 2;
export const newRules = (plan) => Boolean(plan?.rules);

const NEEDS_LINE = 'write how the whole quest is proven, with at least one command:\n## Done when\n- `<command>` <what it has to show>';
// Something in backticks, or a line inside a code block.
const hasCommand = (text) => {
  let fenced = false;
  return text.split('\n').some((line) => {
    if (FENCE.test(line)) { fenced = !fenced; return false; }
    return fenced ? line.trim() !== '' : [...line.matchAll(/`([^`]+)`/g)].some((m) => m[1].trim());
  });
};

export const finishLineOf = (text) => section(text, 'Done when');

export function finishLineFailures(text) {
  const line = finishLineOf(text);
  if (line === null) return [`the plan has no "## Done when" section: ${NEEDS_LINE}`];
  return hasCommand(line) ? [] : [`"## Done when" names no command: ${NEEDS_LINE}`];
}

/** A finish line someone proposes in place of the approved one, tidied like the one in the plan. Throws without a command, or when the plan file could not say it. */
export function readFinishLine(text) {
  const line = String(text).split('\n').map((l) => l.trimEnd()).join('\n').trim().replace(/^#{1,6} +done when:?\n/i, '').trim();
  // Read back as the plan file is, with a section after it: a heading or an open code block inside would never match again.
  if (finishLineOf(`## Done when\n${line}\n## After\n`) !== line) throw new Error('finish_line has to be only the lines that go under "## Done when": no headings, and every code block closed. Send the whole new text again, as: - `<command>` <what it has to show>');
  if (!hasCommand(line)) throw new Error(`finish_line names no command in backticks, so nothing would prove it. Write it as in the plan: - \`<command>\` <what it has to show>`);
  return line;
}

/** Throws when the plan file says another finish line than the approved one. `text` is the file, null when it cannot be read. */
export function keepFinishLine(plan, text) {
  if (!plan.finishLine || text === null || finishLineOf(text) === plan.finishLine.text) return;
  throw new Error(`The finish line was approved with the plan and only the person can change it. "## Done when" in the plan file has to say exactly:\n${plan.finishLine.text}\nTo change it, ask: swarm_decide with kind "ask" and finish_line "<the new text>".`);
}

/** Throws when the plan file has other points for the judge than the approved ones. `text` as in keepFinishLine. */
export function keepEval(plan, text) {
  const changes = plan.proof && text !== null ? evalChanges(plan.proof.points, readProofPlan(text).points) : [];
  if (changes.length) throw new Error(`The points in "## Eval" were approved with the plan, before anything was built, and stay as they are: ${changes.slice(0, 5).join('; ')}. Put them back in the plan file. Is a point wrong? Ask the person with swarm_decide, and say it in the report.`);
}

const ownsOf = (text) => parseSteps(text).flatMap((s) => s.owns);

function proofFailures(text) {
  const proof = readProofPlan(text);
  return [...proof.problems, ...proofLevel({ plan: proof, owns: ownsOf(text) }).problems];
}

/** The plan names each repository, since a report covers no other: a folder above them does not. */
const repoFailures = (text, { plan = {} }) => parseSteps(text).flatMap((s) => s.owns.flatMap((place) => {
  const inside = reposInside(plan.cwd || process.cwd(), place);
  return inside.length ? [`Step ${s.id} (${stepName(s)}) owns ${place}/, a folder without git with repositories in it: say which one: ${inside.slice(0, 10).join(', ')}`] : [];
}));

/** Whether the person reads `command` in the plan as it is: in backticks, or alone on its line or lines. Inside a sentence nobody can tell where it ends, and a comment or a link's address is not shown. */
function shows(text, command) {
  const tidy = (t) => t.split('\n').map((l) => l.trim()).join('\n');
  const seen = `\n${tidy(text.replace(/<!--[^]*?(?:-->|$)/g, '').replace(/^[ \t]*\[[^\]\n]*\]:.*$/gm, ''))}\n`;
  const want = tidy(command);
  return ['\n', '`', '` '].some((mark) => seen.includes(`${mark}${want}${[...mark].reverse().join('')}`));
}
const setupFailures = (text, { plan = {} }) => (!plan.setup || shows(text, plan.setup) ? [] : [`setup runs \`${plan.setup}\` in every new worktree, and the plan file does not show it. Write it there word for word, in backticks or on a line of its own, so the person sees what they approve`]);

/** The approved proof plan and its level. Nothing for a plan proposed before these rules: that quest goes on without them. */
function frozenProof(text) {
  const proof = readProofPlan(text);
  return proof.problems.length ? {} : { proof, proofLevel: proofLevel({ plan: proof, approved: true, owns: ownsOf(text) }).level };
}

function designFailures(text, { questId, designs = [] }) {
  // "Approved design" and "Designs" are the same section, written another way. Under "Designs" a plan may also just talk.
  const body = section(text.replace(/^(#{1,6})[ \t]+designs:?[ \t]*$/gim, '$1 Approved designs'), 'Approved design');
  if (!body || /^[\s*_-]*none\b.{0,40}$/i.test(body)) return [];
  const save = `herdr-swarm design ${questId} add --canvas <folder> --board <name>`;
  const lower = body.toLowerCase();
  const unsaved = [];
  let named = 0;
  for (let end = lower.indexOf('.dc.html'); end >= 0; end = lower.indexOf('.dc.html', end + 1)) {
    named++;
    const upTo = lower.slice(Math.max(0, end - 200), end + '.dc.html'.length);
    const saved = designs.some(({ board }) => upTo.endsWith(String(board).toLowerCase()) && !/[\w-]/.test(upTo.at(-String(board).length - 1) ?? ''));
    if (!saved) unsaved.push(body.slice(Math.max(0, end - 60), end).split(/[`"'*()/,;:\n]/).at(-1).trim() + '.dc.html');
  }
  if (!named && section(text, 'Approved design') === null && !/\.(?:html?|png|jpe?g|svg|pdf|fig)\b/i.test(body)) return [];
  if (!named) return [`"## Approved designs" names no board. Write one line for each, or "None":\n## Approved designs\n- \`<Board>.dc.html\`: <what it shows>\nand save it: ${save}`];
  return [...new Set(unsaved)].slice(0, 5).map((board) => `the plan names the approved design "${board}", which was never saved with this quest. When the person has approved it, run: ${save}`);
}

/** A small job: one researcher, no Council, one builder, one tester. `plan.smallJob` is true, or false when it was one before. */
function smallJobFailures(text, { plan = {} }) {
  const team = parseAgents(text);
  if (!team) return [];
  const building = buildingSteps(parseSteps(text), team.agents);
  if (plan.smallJob) {
    if (building.length > 1) return [`a small job has one building step, and this plan has ${building.length} (${building.map((s) => `step ${s.id}`).join(', ')}). Call swarm_plan with small_job: false, add at least one more researcher, let the Council meet with swarm_council, then propose again`];
    return team.size === 'small' ? [] : ['this quest is a small job, so "## Agents" has to say "- size: small". Bigger than that? Call swarm_plan with small_job: false'];
  }
  if (plan.smallJob === false && !(plan.council?.round?.members.length > 1)) return ['this was a small job and is not any more: at least two researchers have to look at it and meet. Add one with swarm_add, then call swarm_council'];
  return team.size === 'small' ? ['"## Agents" says "- size: small". Is it a small job (one researcher, no Council, one building step)? Then call swarm_plan with small_job: true; else write medium or large'] : [];
}

/** Throws when a quest cannot be made a small job, or stop being one. `readers` is how many agents are on it. */
export function checkSmallJob(plan, small, readers) {
  if (plan && !newRules(plan)) throw new Error('small_job is for quests with a plan the person approves, made after this rule: this one is older, or has its approval switched off.');
  if (plan && !beforeApproval(plan)) throw new Error('The plan is approved: whether it is a small job cannot change any more.');
  if (small && readers > 1) throw new Error(`A small job has one researcher and no Council, and this quest has ${readers} researchers. Keep it a full quest, or stop the others first.`);
}

/** Every check a plan has to pass under these rules. A new group of rules adds its own function here. */
const PLAN_CHECKS = [finishLineFailures, agentFailures, smallJobFailures, designFailures, proofFailures, repoFailures, setupFailures, recipeFailures];
export const pipelineFailures = (text, context) => PLAN_CHECKS.flatMap((check) => check(text, context));

const asBuilding = (s) => ({ id: s.id, name: stepName(s), owners: [s.owner.toLowerCase()], owns: s.owns });
const buildingIn = (text, agents) => buildingSteps(parseSteps(text), agents).map(asBuilding);

/** The building steps the report has to answer for: the approved ones, and any added to the plan file since. An edit there adds owners and paths to an approved step, and takes none away. */
export function stepsToProve(plan, text) {
  const now = text ? buildingIn(text, plan.agents) : [];
  const approved = plan.building ?? [];
  const file = text ? parseSteps(text).map(asBuilding) : []; // a tester who owns the step now is its owner too
  const both = approved.map((step) => {
    const edited = file.find((s) => s.id === step.id);
    return edited ? { ...step, owners: [...step.owners, ...edited.owners], addedOwns: edited.owns.filter((p) => !step.owns.includes(p)) } : step;
  });
  return [...both, ...now.filter((s) => !approved.some((old) => old.id === s.id))].sort((a, b) => a.id - b.id);
}

/** What the person approves with the plan and nobody edits afterwards, as fields of plan.json. `text` is the approved plan. */
export function frozenAtApproval(text) {
  const line = finishLineOf(text);
  const team = parseAgents(text);
  const { problems, ...recipePlan } = readRecipe(text) ?? {};
  const building = team ? buildingIn(text, team.agents) : [];
  // Every rival builds the one step they share, so none of them can test it.
  const rivals = recipePlan.rivals?.agents ?? [];
  for (const step of building) if (step.owners.some((o) => rivals.includes(o))) step.owners = [...new Set([...step.owners, ...rivals])];
  return { ...(line ? { finishLine: { text: line } } : {}), ...(team ? { size: team.size, agents: team.agents, building } : {}), ...frozenProof(text), ...(problems ? { recipePlan } : {}) };
}
