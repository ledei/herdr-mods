// The plan's "Agents" section: who works on the quest, with which model and effort, and how big the job is.
import { parseSteps, section } from './gate.mjs';

export const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** What each provider accepts, as in the chat host (herdr-chat/host/providers). Codex says it only once its model runs. */
export const LEVELS = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], agy: ['low', 'medium', 'high', 'xhigh'] };
const SIZES = ['small', 'medium', 'large'];

/** Roles that check what others built. A step owned by one of them is not a building step. */
export const isChecker = (role) => /^(verifier|tester|reviewer|judge)\b/i.test(String(role ?? '').trim());

const SHAPE = '## Agents\n- size: medium\n- <name> (<role>): <provider> <model> <effort>, because <reason>';
const HOW = `write one line for each agent:\n${SHAPE}\nsize: small, medium or large; provider: claude, agy or codex; model: the real one (swarm_models lists them); effort: ${Object.entries(LEVELS).map(([p, levels]) => `${p} ${levels.join(', ')}`).join('; ')}; "default" only where the provider lists none, as codex; "none" for a model that has no levels. At least one agent has a role that checks: verifier, tester, reviewer or judge`;
const AGENT = /^([a-z0-9][a-z0-9-]*) *\(([^()]{1,60})\) *: *(claude|agy|codex) +(\S+) +(\S+?),? +because +(\S.*)$/i;

/** { size, agents: { name: { role, provider, model, effort, reason } }, odd: [line], twice: [name] } of a plan; null without the section. */
export function parseAgents(text) {
  const body = section(text, 'Agents');
  if (body === null) return null;
  const found = { size: null, agents: {}, odd: [], twice: [] };
  for (const line of body.split('\n')) {
    if (!/^[-*] /.test(line)) continue; // prose, or a line that goes on
    const item = line.slice(2).replace(/[`*@]/g, '').trim();
    const size = /^size *: *(\w+)/i.exec(item)?.[1].toLowerCase();
    if (SIZES.includes(size)) { found.size = size; continue; }
    const [, name, role, provider, model, effort, reason] = AGENT.exec(item) ?? [];
    const level = effort?.toLowerCase();
    if (!name || !(['default', 'none'].includes(level) || EFFORTS.includes(level))) { found.odd.push(line); continue; }
    const key = name.toLowerCase();
    if (Object.hasOwn(found.agents, key)) found.twice.push(key);
    found.agents[key] = { role: role.trim(), provider: provider.toLowerCase(), model: model.toLowerCase() === 'default' ? 'default' : model, effort: level, reason };
  }
  return found;
}

/**
 * Which steps each tester tests: { tests: { name: [step] }, odd: [part] } from the line "tests: @test-a 2, 5; @test-b 1, 3" in
 * "## Agents". It is no bullet, so that older sessions still read the plan. null in a plan without it.
 */
export function testersIn(text) {
  const line = section(text, 'Agents')?.split('\n').find((l) => /^\W*tests\W*: *\W*@/i.test(l));
  if (!line) return null;
  const found = { tests: {}, odd: [] };
  for (const part of line.slice(line.indexOf(':') + 1).split(';').map((p) => p.replace(/[`*]/g, '').trim().replace(/\.$/, '')).filter(Boolean)) {
    const [, name, steps] = /^@([a-z0-9][a-z0-9-]*) +((?:steps? +)?\d+(?:(?: *, *| +and +)\d+)*)$/i.exec(part) ?? [];
    if (!name || Object.hasOwn(found.tests, name.toLowerCase())) found.odd.push(name ? `@${name} twice` : part);
    else found.tests[name.toLowerCase()] = steps.match(/\d+/g);
  }
  return found;
}

/** The plan's text with `to` ({ provider, model, effort }) and a new reason in the line of `name`, or null when "## Agents" has no such line. What went on below that line was about the old one, and goes too. */
export function withLine(text, name, to, reason) {
  const lines = String(text ?? '').split('\n');
  const body = section(text, 'Agents')?.split('\n') ?? [];
  const start = lines.findIndex((l) => /^#{1,6}\s+agents/i.test(l));
  const at = lines.findIndex((l, i) => i > start && body.includes(l.trimEnd()) && Object.hasOwn(parseAgents(`## Agents\n${l}`).agents, name));
  if (start < 0 || at < 0) return null;
  let end = at + 1;
  while (/^\s+\S/.test(lines[end] ?? '')) end++;
  const head = lines[at].slice(0, lines[at].indexOf(':', lines[at].indexOf(')')) + 1);
  const next = [...lines.slice(0, at), `${head} ${shown(to)}, because ${reason}`, ...lines.slice(end)].join('\n');
  // One in an example, or a line that reads otherwise than it looks: better no change than another one.
  const [was, is] = [parseAgents(text), parseAgents(next)];
  const { provider, model, effort } = to;
  return JSON.stringify(is) === JSON.stringify({ ...was, agents: { ...was.agents, [name]: { role: was.agents[name].role, provider, model, effort, reason } } }) ? next : null;
}

/** Whether an agent looks at what others built, in whatever way. Wider than isChecker, which says who may not build. */
const looksAt = (role) => isChecker(role) || /^(prover|checker|challenger)\b/i.test(String(role ?? '').trim());

/**
 * Who shares a model with `name` although one of them checks what the other builds: [[checker, builder]]. `agents` are the lines
 * that count now, `building` the steps with their owners, `tests` who tests which step, null when the plan does not say it.
 * Only testers have steps of their own: a reviewer or a judge looks at everything.
 */
export function sharedModels({ agents, building, tests }, name, same) {
  const builds = (n) => building.filter((s) => s.owners.includes(n)).map((s) => String(s.id));
  const checks = (n, steps) => looksAt(agents[n].role) && steps.length > 0 && (!tests?.[n] || steps.some((id) => tests[n].includes(id)));
  const pairs = Object.keys(agents).filter((n) => n !== name).flatMap((n) => [[name, n], [n, name]]);
  return agents[name] ? pairs.filter(([checker, builder]) => checks(checker, builds(builder)) && same(agents[checker], agents[builder])) : [];
}

/** The steps that build something: all but those owned by an agent the plan has for checking. */
export const buildingSteps = (steps, agents) => steps.filter((s) => !isChecker(agents?.[s.owner.toLowerCase()]?.role));

/** `models` are the names each provider lists, { claude: ['opus', ...] }; a provider without a list may keep its "default". */
export function agentFailures(text, { models = {} } = {}) {
  const plan = parseAgents(text);
  if (!plan) return [`the plan has no "## Agents" section: ${HOW}`];
  const failures = plan.odd.slice(0, 5).map((line) => `"${line.slice(0, 160)}" in "## Agents" is not readable`);
  if (!plan.size) failures.push('"## Agents" has no "- size: small, medium or large" line');
  for (const name of new Set(plan.twice)) failures.push(`"## Agents" has @${name} twice`);
  for (const s of parseSteps(text)) {
    if (s.owner && !Object.hasOwn(plan.agents, s.owner.toLowerCase())) failures.push(`@${s.owner} owns step ${s.id} but has no line in "## Agents"`);
  }
  for (const [name, { provider, model, effort }] of Object.entries(plan.agents)) {
    const levels = LEVELS[provider];
    // Only the running model tells whether it has levels, so "none" is held against it when the agent starts.
    if (effort !== 'none' && levels && !levels.includes(effort)) failures.push(`@${name}: ${effort === 'default' ? 'the person has to see which effort it runs with' : `${provider} has no effort "${effort}"`}. Write one of ${levels.join(', ')}`);
    if (model === 'default' && models[provider]?.length) failures.push(`@${name}: the person has to see which model it runs with. Write one of ${models[provider].join(', ')}`);
  }
  const { tests, odd } = testersIn(text) ?? { tests: {}, odd: [] };
  const steps = new Set(parseSteps(text).map((s) => s.id));
  for (const part of odd) failures.push(`the line "tests:" in "## Agents" ${/ twice$/.test(part) ? `has ${part}` : `is not readable at "${part.slice(0, 80)}"`}: write it as "tests: @test-a 2, 5; @test-b 1, 3"`);
  for (const [name, ids] of Object.entries(tests)) {
    if (!Object.hasOwn(plan.agents, name)) failures.push(`@${name} is in the line "tests:" but has no line in "## Agents"`);
    else if (!looksAt(plan.agents[name].role)) failures.push(`@${name} is in the line "tests:", and a ${plan.agents[name].role} does not check`);
    for (const id of ids) if (!steps.has(id)) failures.push(`@${name} tests step ${id}, which is not in the plan`);
  }
  if (!Object.values(plan.agents).some((a) => isChecker(a.role))) failures.push('"## Agents" has nobody who checks the work');
  return failures.length ? [...failures.slice(0, -1), `${failures.at(-1)}. In "## Agents", ${HOW}`] : [];
}

export const shown = (a) => `${a.provider} ${a.model} ${a.effort}`;

/**
 * What the person switched after the approval, from run.json: `lines` { name: { provider, model, effort, post } } beside the
 * lines of the approved plan, which stay as they were saved, `used` the "<post>/<name>" that count no more, and `waiting`
 * the agents whose turn has to end first: [{ name, line, to, post, why, anyone, at, tried?, told?, claim? }].
 */
export const switchesOf = (run) => ({ lines: {}, used: [], waiting: [], ...run?.switches });
/** The lines that count now: the approved ones, each with what the person switched it to, and one for an agent that was added later and switched. `post` says where they did. */
export const linesNow = (agents, { lines }) => Object.fromEntries([...new Set([...Object.keys(agents), ...Object.keys(lines)])].map((name) => [name, { ...agents[name], ...lines[name] }]));
/** Who says what a line says, for a refusal. */
const saysSo = (line) => (line.post ? `the person's #${line.post}` : 'the approved plan');

/** The name whose line in the approved plan is about this agent: its own, or that of "<name>-<more>", a second one for the same work. */
export const plannedName = (plan, name) => Object.keys(plan.agents).filter((n) => name === n || name.startsWith(`${n}-`)).sort((a, b) => b.length - a.length)[0];

/**
 * What to say when a switch to `to` ({ provider, model }, null for "whichever is free") leaves what the plan says for this
 * member, or what it runs now when the plan does not name it; null when it does not.
 */
export function leavesPlan(plan, member, to) {
  const planned = plannedName(plan, member.name);
  const line = planned ? plan.agents[planned] : { provider: member.provider, model: member.model ?? 'default', effort: member.effort ?? 'default' };
  if (to && to.provider === line.provider && (to.model ?? 'default') === line.model) return null;
  return `${planned ? `${saysSo(line)} has` : 'it was started with'} ${shown(line)}`;
}

/**
 * What an agent starts with once the plan is approved: { provider, model, effort, role, planned, decision }. The plan's
 * own line counts, also for "<name>-<more>" (a second one for the same work). `decision` is what to record when the plan
 * does not say it, `usedUp(provider, model)` says why a quota stops one. Throws when `args` asks for something else than the plan, or leaves out what the plan does not say.
 */
export function startAs(plan, name, args, usedUp = () => null) {
  const planned = plannedName(plan, name);
  const line = planned && plan.agents[planned];
  const provider = args.provider && args.provider !== 'auto' ? args.provider : undefined;
  const asked = { provider, model: args.model || undefined, effort: args.effort || undefined };
  const reason = String(args.reason ?? '').trim();
  if (line) {
    if (isChecker(line.role) && args.workspace !== 'reviewer') throw new Error(`The approved plan has @${planned} to check the work (${line.role}), so it cannot build: use workspace: "reviewer".`);
    const wanted = { ...line, ...Object.fromEntries(Object.entries(asked).filter(([, v]) => v !== undefined)) };
    if (shown(wanted) === shown(line)) return { ...line, planned };
    const failed = plan.agentFailures?.[planned] ?? usedUp(line.provider, line.model)?.text;
    if (!failed) throw new Error(`${line.post ? `The person's #${line.post}` : 'The approved plan'} starts @${planned} with ${shown(line)}. Leave provider, model and effort out, or give exactly those.`);
    if (!reason) throw new Error(`@${planned} could not start with ${shown(line)} (${failed}). To use ${shown(wanted)} instead, say why in reason: it is recorded as your decision.`);
    return { ...wanted, planned, decision: { what: `Started @${name} with ${shown(wanted)}, not ${shown(line)} as ${line.post ? `the person chose in #${line.post}` : 'planned'}`, why: reason, evidence: failed } };
  }
  const missing = Object.keys(asked).filter((k) => !asked[k]).concat(reason ? [] : ['reason']);
  if (missing.length) throw new Error(`The approved plan does not name @${name}. To add it anyway also give ${missing.join(', ')}: it is recorded as your decision. The plan names ${Object.keys(plan.agents).map((n) => `@${n}`).join(', ')}; "<name>-2" uses the line of <name>.`);
  return { ...asked, planned: null, decision: { what: `Added @${name}, who is not in the approved plan, with ${shown(asked)}`, why: reason, evidence: 'the "Agents" section of the approved plan' } };
}
