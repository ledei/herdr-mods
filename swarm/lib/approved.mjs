// What the person approved, kept a second time in the quest's approved.json. A session that was started before Herdr
// was updated saves plan.json without the fields it does not know, or with its older copy of them; store.mjs then puts
// them back from here. Rules, small job and recipe are kept from the start, `plan.approvedFields` names the rest at approval.
import { beforeApproval } from './gate.mjs';

const FROM_START = ['rules', 'smallJob', 'recipe'];
const WORDS = { smallJob: 'small job', recipe: 'recipe', finishLine: 'finish line', agents: 'models and efforts', building: 'steps', proof: 'proof and judging points', proofLevel: 'proof level', start: 'commit at the approval', sideQuests: 'side quests', recipePlan: 'what the plan says about its recipe' };

const pick = (from, fields) => Object.fromEntries(fields.filter((f) => from[f] !== undefined).map((f) => [f, from[f]]));

/** What approved.json has to say about this plan; null for a quest without the new rules, which gets no such file. */
export const approvedPart = (plan) => (plan.rules ? pick(plan, [...FROM_START, 'approvedFields', ...(plan.approvedFields ?? []), 'putBack']) : null);

/** The plan with everything approved that it lost or has otherwise, and `putBack` saying so; null when nothing is missing. `at` is when it was saved. */
export function putBack(plan, approved, at) {
  if (!approved?.rules) return null;
  const list = Array.isArray(approved.approvedFields) ? approved.approvedFields : [];
  // Before approval the rest may be there from an approval that was stopped half way: pressing Approve again decides it anew.
  const lost = [...FROM_START, ...(beforeApproval(plan) ? [] : list)].filter((f) => approved[f] !== undefined && JSON.stringify(plan[f]) !== JSON.stringify(approved[f]));
  if (!lost.length) return null;
  const fields = [...new Set([...(approved.putBack?.fields ?? []), ...lost])];
  const text = `An older session (started before Herdr was updated) saved this quest without what was approved, or with older values: ${fields.map((f) => WORDS[f] ?? f).join(', ')}. The approved values were put back. Restart that session to stop this.`;
  return { ...plan, ...pick(approved, [...lost, 'approvedFields']), putBack: { at, fields, text } };
}
