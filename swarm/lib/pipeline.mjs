// The pipeline rules a plan has to follow, on top of gate.mjs. Each group has its own file; this one has the plan's
// sections and the finish line.

/** Written as `plan.rules` when a gated quest is created. A quest without it is older than these rules and finishes by the old ones. */
export const RULES = 1;
export const newRules = (plan) => Boolean(plan?.rules);

const FENCE = /^\s*(```|~~~)/;

/** The text under every heading of the plan that starts with `title`, without trailing spaces; null when there is none. Code blocks belong to it, headings inside them do not count. */
export function section(text, title) {
  let found = null;
  let level = 0;
  let fence = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trimEnd();
    const mark = FENCE.exec(line)?.[1];
    const heading = fence || mark ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; }
    if (heading && heading[2].toLowerCase().startsWith(title.toLowerCase())) { found ??= []; level = heading[1].length; continue; }
    if (heading && heading[1].length <= level) level = 0;
    if (level) found.push(line);
  }
  return found && found.join('\n').trim();
}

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

/** A finish line someone proposes in place of the approved one, tidied like the one in the plan. Throws without a command. */
export function readFinishLine(text) {
  const line = String(text).split('\n').map((l) => l.trimEnd()).join('\n').trim();
  if (!hasCommand(line)) throw new Error(`finish_line names no command in backticks, so nothing would prove it. Write it as in the plan: - \`<command>\` <what it has to show>`);
  return line;
}

/** Throws when the plan file says another finish line than the approved one. `text` is the file, null when it cannot be read. */
export function keepFinishLine(plan, text) {
  if (!plan.finishLine || text === null || finishLineOf(text) === plan.finishLine.text) return;
  throw new Error(`The finish line was approved with the plan and only the person can change it. "## Done when" in the plan file has to say exactly:\n${plan.finishLine.text}\nTo change it, ask: swarm_decide with kind "ask" and finish_line "<the new text>".`);
}

/** Every check a plan has to pass under these rules. A new group of rules adds its own function here. */
const PLAN_CHECKS = [finishLineFailures];
export const pipelineFailures = (text, context) => PLAN_CHECKS.flatMap((check) => check(text, context));

/** What the person approves with the plan and nobody edits afterwards, as fields of plan.json. `text` is the approved plan. */
export const frozenAtApproval = (text) => ({ finishLine: { text: finishLineOf(text) } });
