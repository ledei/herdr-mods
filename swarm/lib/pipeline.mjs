// The pipeline rules a plan has to follow, on top of gate.mjs. Each group has its own file: agents, decisions, verdicts, quota.

/** Written as `plan.rules` when a gated quest is created. A quest without it is older than these rules and finishes by the old ones. */
export const RULES = 1;
export const newRules = (plan) => Boolean(plan?.rules);
