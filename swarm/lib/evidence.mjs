// Proof that grows with the risk: the level a quest is proven at, what a proof has to hold, the judge's points, and the
// report's lines about all three. Pure: git, files and the board belong to the caller. Agents write most of this input,
// so what is missing or odd asks for more proof, never less.
import path from 'node:path';
import { redactSecrets } from './redact.mjs';

export const LEVELS = ['Quick', 'Standard', 'Strict', 'Formal'];
/** What makes work Strict, in the words of the plan's "Touches:" line. */
export const AREAS = ['saved data', 'sign-in', 'payments', 'privacy', 'same time'];

/** The checks each level adds to the ones below it. A proof names the one it is for in `check`. */
export const CHECKS = {
  Quick: { nearby: 'the tests nearby', final: 'everything again on the final commit' },
  Standard: { review: 'a fresh reviewer', edges: 'edge cases', app: 'the real app', break: 'breaking the code on purpose to see the tests notice' },
  Strict: { challenge: 'a challenge by several models', security: 'a security review', stress: 'stress tests with many random cases' },
  Formal: { model: 'a formal model of each approved rule' },
};
/** Checks that are somebody's opinion of the work, not a command's. */
const OPINIONS = ['review', 'challenge', 'security'];
export const CHECK_NAMES = Object.values(CHECKS).flatMap((c) => Object.keys(c));
/** What a report may leave out with a reason: any check, and the judge's answers. A proof can never be for "eval". */
export const SKIP_NAMES = [...CHECK_NAMES, 'eval'];

const rank = (level) => LEVELS.indexOf(level);
export const list = (x) => (Array.isArray(x) ? x : []);
const isText = (x) => typeof x === 'string' && x.trim() !== '';
const isNone = (value) => /^none\.?$/i.test(value);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Colours and cursor moves a terminal program prints.
const plain = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

/** Agents' text on one line of ours: no line breaks, backticks, hidden characters or secrets, and at most `max` long. */
export function flat(text, max = 200) {
  const line = redactSecrets(String(text ?? '').slice(0, max * 4)).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').replaceAll('`', "'").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** `text` without spaces and Markdown marks at its ends. By hand, since a pattern for the end is slow on a long run of them. */
export function bare(text) {
  const mark = (c) => c === '*' || c === '_' || c === '`' || c.trim() === '';
  let from = 0;
  let to = text.length;
  while (from < to && mark(text[from])) from++;
  while (to > from && mark(text[to - 1])) to--;
  return text.slice(from, to);
}

/** What a tester adds to a VERIFIED, and a builder to the post that ends a step, in the words agents read. With a `recipe` only challengers give the check "challenge". */
export const proofRule = (recipe = null) => `A VERIFIED also needs proofs: [{ what, command, output (or log: a file in the quest's logs folder), exit, commit }] of what you ran yourself on that commit, and touches: what the change really touches, any of ${AREAS.map((a) => `"${a}"`).join(', ')}, or "none". Without them it is refused. A command that printed nothing: output "". A look at a window or a picture: command says in words what you opened and did, output what you saw, and log is the picture's file. These runs count as the tests nearby, and in a result for the "whole quest" as the final run; a proof for another check of the level names it in check (${Object.values(CHECKS).flatMap((c) => Object.keys(c)).filter((c) => !['nearby', 'final', 'model', ...(recipe ? ['challenge'] : [])].includes(c)).join(', ')})`;
export const BUILDER_PROOF = 'put proofs: [{ what, command, output (or log: a file in the quest\'s logs folder), exit, commit }] in your last swarm_post: first the new test failing before your change, with red: true, then the run that passes. They do not verify your step: a tester runs them again';

// ---- The plan's "## Proof" and "## Eval" sections ----

const FORMAL_FORM = '"- Formal: <one rule>. Tool: TLA+, Alloy or Lean. Why: <reason>. Cost: <extra time or quota>"';
const TOOLS = new Map([['tla+', 'TLA+'], ['tla', 'TLA+'], ['alloy', 'Alloy'], ['lean', 'Lean'], ['lean 4', 'Lean']]);
const MAX_POINTS = 40;
const MAX_POINT_CHARS = 500;

/** The lines of each "## Proof" and "## Eval" section, without fenced examples. A second section of the same name is counted, not read. */
function planSections(text) {
  const found = { proof: null, eval: null };
  const doubled = new Set();
  let cur = null;
  let depth = 0;
  let fence = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    const mark = line.startsWith('```') ? '```' : line.startsWith('~~~') ? '~~~' : null;
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = null; continue; }
    if (fence) continue;
    const hashes = /^#{1,6}(?=\s)/.exec(line)?.[0].length;
    if (!hashes) { cur?.push(line); continue; }
    const name = bare(line.slice(hashes)).toLowerCase();
    if (Object.hasOwn(found, name)) {
      if (found[name]) doubled.add(name);
      cur = [];
      depth = hashes;
      found[name] ??= cur;
    } else if (hashes <= depth) cur = null;
  }
  return { ...found, doubled };
}

/** The areas in a list, and the words that are none of them. "none" says nothing. */
function readAreas(words) {
  const areas = new Set();
  const unknown = [];
  for (const word of words) {
    if (isNone(String(word).trim())) continue;
    const said = String(word).split('(')[0].trim().toLowerCase();
    if (AREAS.includes(said)) areas.add(said);
    else unknown.push(flat(word, 60) || 'nothing');
  }
  return { areas: AREAS.filter((a) => areas.has(a)), unknown };
}

function readFormal(value) {
  const [rule, ...rest] = value.split(/\b(tool|why|cost)\s*:/i);
  const part = {};
  for (let i = 0; i < rest.length; i += 2) part[rest[i].toLowerCase()] ??= bare(rest[i + 1]).replace(/[.;,]$/, '');
  const formal = { rule: flat(bare(rule).replace(/[.;,]$/, '')), tool: TOOLS.get(part.tool?.toLowerCase()), why: flat(part.why), cost: flat(part.cost) };
  const missing = [!formal.rule && 'the rule', !formal.tool && 'Tool (TLA+, Alloy or Lean)', !formal.why && 'Why', !formal.cost && 'Cost'].filter(Boolean);
  return { formal, missing };
}

function readPoints(lines) {
  const points = [];
  for (const line of lines) {
    const head = /^(\d{1,3})[.)]\s/.exec(line);
    if (head) points.push({ n: Number(head[1]), parts: [line.slice(head[0].length)] });
    else if (line) points.at(-1)?.parts.push(line);
  }
  return points.map(({ n, parts }) => ({ n, text: parts.join(' ').trim() }));
}

/**
 * What the plan says about its proof: { level, touches, formal, gated, points, problems }. `level` is null when none is
 * named. `formal` holds the rules the person is asked to approve a model for, `gated` those Warden would model and the
 * plan does not. Save the whole object at the approval: that copy is what counts afterwards.
 */
export function readProofPlan(text) {
  const sections = planSections(text);
  const plan = { level: null, touches: [], formal: [], gated: [], points: readPoints(sections.eval ?? []), problems: [] };
  const { problems } = plan;
  for (const name of sections.doubled) problems.push(`the plan has two "## ${name === 'eval' ? 'Eval' : 'Proof'}" sections: keep one`);

  const once = new Set();
  for (const line of sections.proof ?? []) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = bare(line.slice(0, colon).replace(/^[-*]\s/, '')).toLowerCase();
    const value = bare(line.slice(colon + 1));
    if (key === 'level' || key === 'touches') {
      if (once.has(key)) { problems.push(`"## Proof" has ${key === 'level' ? 'Level' : 'Touches'} twice: keep one`); continue; }
      once.add(key);
    }
    if (key === 'level') {
      const said = /^[a-z]+/i.exec(value)?.[0].toLowerCase();
      plan.level = LEVELS.find((l) => l.toLowerCase() === said) ?? null;
      if (!plan.level) problems.push(`"${flat(value, 60)}" is no level: write "- Level: " and Quick, Standard, Strict or Formal`);
    } else if (key === 'touches') {
      const { areas, unknown } = readAreas(value.split(/[,;]/));
      plan.touches = [...areas, ...unknown];
      if (unknown.length) problems.push(`"- Touches:" has ${unknown.slice(0, 5).map((u) => `"${u}"`).join(', ')}: use only ${AREAS.join(', ')}, or none`);
    } else if (key === 'formal' && !isNone(value)) {
      const { formal, missing } = readFormal(value);
      if (missing.length) problems.push(`a Formal line lacks ${missing.join(', ')}: write ${FORMAL_FORM}`);
      else plan.formal.push(formal);
    } else if (key === 'warden would model' && value && !isNone(value)) plan.gated.push(flat(value));
  }
  if (!once.has('touches')) problems.push(`the plan does not say what it touches: add a "## Proof" section with "- Touches: " and any of ${AREAS.join(', ')}, or none`);

  if (!plan.points.length) problems.push('the plan has no points for the judge: add a "## Eval" section with numbered lines, "1. <what the person can see or do when it is done>"');
  if (plan.points.length > MAX_POINTS) problems.push(`"## Eval" has ${plan.points.length} points: at most ${MAX_POINTS}`);
  const seen = new Set();
  for (const { n, text: point } of plan.points) {
    if (seen.has(n)) problems.push(`"## Eval" has point ${n} twice`);
    seen.add(n);
    if (!point) problems.push(`"## Eval" point ${n} is empty`);
    if (point.length > MAX_POINT_CHARS) problems.push(`"## Eval" point ${n} is over ${MAX_POINT_CHARS} characters: say one thing per point`);
  }
  return plan;
}

/** What differs between the points saved at the approval and the plan as it is now, one line each. Empty: nothing. */
export function evalChanges(approved, now) {
  if (!list(approved).length) return ['no points were saved at the approval'];
  const same = (text) => String(text).replace(/\s+/g, ' ').trim();
  const left = new Map(list(now).map((p) => [p.n, p.text]));
  const changes = [];
  for (const { n, text } of approved) {
    if (!left.has(n)) changes.push(`point ${n} ("${flat(text)}") was removed`);
    else if (same(left.get(n)) !== same(text)) changes.push(`point ${n} was "${flat(text)}" and is now "${flat(left.get(n))}"`);
    left.delete(n);
  }
  for (const [n, text] of left) changes.push(`point ${n} ("${flat(text)}") was added`);
  return changes;
}

// ---- The level ----

// Warden's own rules (nova-warden scripts/proof.mjs, "Size" and "Level"): L0, L1 and L2 are Quick, Standard and Strict.
// Its L3 is here Strict plus a suggestion, since a model runs only when the person approved it.
const SENSITIVE = /(^|[/._-])(auth|authz|permissions?|roles?|policy|payments?|billing|invoices?|money|secrets?|tokens?|credentials?|password|consent|gdpr|personal|migrations?|schema|infra|terraform|docker|dockerfile)([/._-]|$)|\.sql$|package\.json$|(pnpm-lock|yarn\.lock|package-lock|\.csproj$)|^\.github\//i;
const DOCS = /\.(md|mdx|txt|rst)$/i;
const GENERATED = /\.Designer\.cs$|ModelSnapshot\.cs$/i;
const TESTISH = /(^|\/)(tests?|__tests__|specs?)(\/|$)|(Tests?|Spec)\.cs$|\.(test|spec)\.[tj]sx?$|\.(test|spec)\.[cm]js$/i;
const SMALL = { lines: 40, files: 3 };
const MEDIUM = { lines: 400, files: 15 };
const LARGE = { lines: 800, files: 25 };

// Added to Warden's list, and only ever raising the level: words the quest plan names, and files that are data or
// dependencies whatever their ending says.
const ALSO_SENSITIVE = /(^|[/._-])(login|logout|sign-?in|signup|oauth|privacy|checkout|database)([/._-]|$)/i;
// Files without lines of their own. Any other file whose lines git does not show could be hiding code.
const MEDIA = /\.(png|jpe?g|gif|webp|avif|ico|icns|heic|pdf|mp[34]|m4a|wav|mov|webm|woff2?|ttf|otf)$/i;
const DATA_FILE = /\.(sql|db|sqlite3?)$|(^|\/)\.gitattributes$|(^|\/)\.env(?!(?:\.[^/]*)?\.(?:example|sample|template|dist)$)(\.[^/]*)?$|(^|\/)(requirements[^/]*\.txt|pyproject\.toml|cargo\.toml|go\.mod|gemfile|podfile)$/i;
// No path says that code saves data or takes a lock, so changed lines are read too. Finding nothing proves nothing.
const IN_CODE = {
  'saved data': /\b(?:(?:writeFile|appendFile|copyFile|unlink|rename|truncate|rm)Sync|writeFile|appendFile|writeTextFile|createWriteStream|unlink|SaveChanges(?:Async)?|localStorage|indexedDB|AsyncStorage|UserDefaults|SharedPreferences)\b|\b(?:insert\s+into|delete\s+from|(?:create|alter|drop)\s+table|update\s+[\w."[\]]{1,100}\s+set)\b|(?<!\w)_?(?:db|tx|client(?!\??\.update\()|_context|database|dbContext|prisma|knex|supabase|firestore|repo|\w{0,40}repository|(?:db|pg|sql|mysql|mongo|prisma|supabase)client)(?:\??\.\w{1,40}(?:\([^()]{0,80}\))?){0,3}\??\.(?:update|delete)(?:One|Many)?\(|\.(?:update|delete)Many\(/i,
  'same time': /\b(?:mutex|semaphore|atomics|interlocked|flock|beginTransaction|with\w{0,40}lock)\b/i,
};
// Many things are called `client`: a bare `client.update(` means saved data only when the shown lines of its file name a database.
const CLIENT_UPDATE = /(?<!\w)_?client\??\.update\(/i;
const DATABASE = /(?<![a-z])(?:pg|postgres(?:ql)?|mysql2?|mariadb|sqlite3?|mssql|mongo(?:db|client|ose)?|prisma(?:client)?|supabase|firestore|redis|dynamodb|cassandra|typeorm|sequelize|knex|drizzle)(?![a-z])/i;
const MAX_PATH = 1000;

function readPath(raw) {
  if (!isText(raw) || raw.length > MAX_PATH || /\p{Cc}/u.test(raw)) return { odd: true };
  const clean = path.posix.normalize(raw.normalize('NFKC').trim().replaceAll('\\', '/'));
  const words = clean.replace(/([a-z0-9])([A-Z])/g, '$1-$2'); // authService.ts is about auth
  const data = DATA_FILE.test(clean);
  const docs = DOCS.test(clean) && !data;
  const sensitive = data || (!docs && [SENSITIVE, ALSO_SENSITIVE].some((re) => re.test(clean) || re.test(words)));
  return { docs, sensitive, exempt: GENERATED.test(clean) || TESTISH.test(clean) };
}

/** The areas a file's changed lines show, or null when they cannot be read. */
function areasInDiff(file) {
  if (file.adds === 0 && file.dels === 0) return [];
  const lines = typeof file.diff === 'string' ? file.diff.split('\n') : [];
  const start = lines.findIndex((l) => l.startsWith('@@'));
  if (start < 0) return null;
  const changed = lines.slice(start).filter((l) => l[0] === '+' || l[0] === '-');
  const ofDatabase = changed.some((l) => CLIENT_UPDATE.test(l)) && DATABASE.test(file.diff);
  return Object.keys(IN_CODE).filter((area) => (area === 'saved data' && ofDatabase) || changed.some((l) => IN_CODE[area].test(l)));
}

const inWords = (area) => (area === 'same time' ? 'things that happen at the same time' : area);

/** What the changed files alone ask for: [level, reason] pairs and the areas found in them. */
function readChange({ files, unread, nothing }) {
  const reasons = list(unread).map((name) => ['Strict', `the changes in ${flat(name, 120)} could not be read`]);
  const areas = new Set();
  if (!files.length && !nothing) reasons.push(['Standard', 'the list of changed files is empty']);
  let lines = 0;
  let unsure = false;
  let docsOnly = true;
  let anySensitive = false;
  for (const file of files) {
    const paths = [file?.path, ...(file?.from ? [file.from] : [])];
    const read = paths.map(readPath);
    const name = flat(paths[0], 120) || 'a file without a name';
    const counts = [file?.adds, file?.dels];
    if (counts.every((n) => Number.isInteger(n) && n >= 0)) lines += counts[0] + counts[1];
    else unsure = true;
    if (read.some((p) => p.odd)) { reasons.push(['Strict', `${name} has a name that cannot be judged`]); docsOnly = false; continue; }
    if (read.some((p) => p.sensitive)) anySensitive = true;
    if (read.some((p) => p.sensitive && !p.exempt)) reasons.push(['Strict', `${name} is sensitive by its name or place`]);
    if (read.every((p) => p.docs)) continue;
    docsOnly = false;
    if (read.every((p) => p.docs || p.exempt)) continue;
    const found = areasInDiff(file);
    if (!found && paths.every((p) => MEDIA.test(p))) unsure = true;
    else if (!found) reasons.push(['Strict', `the changed lines of ${name} could not be read`]);
    for (const area of found ?? []) { areas.add(area); reasons.push(['Strict', `${name} has changed lines about ${inWords(area)}`]); }
  }
  const size = `${plural(lines, 'line')} in ${plural(files.length, 'file')}`;
  const over = (max) => lines > max.lines || files.length > max.files;
  if (over(LARGE)) reasons.push(['Strict', `${size} is a very large change`]);
  else if (over(MEDIUM) || (!docsOnly && over(SMALL))) reasons.push(['Standard', `${size} is more than a small change`]);
  if (unsure) reasons.push(['Standard', 'some changed lines could not be read']);
  if (anySensitive) reasons.push(['Standard', 'a sensitive file changed']);
  return { reasons, areas };
}

// The areas that by themselves pass Warden's "Worth modelling?" list. Its other triggers need a reader: they come in as `gated`.
const MODEL_WHY = {
  'sign-in': 'it decides who can do what',
  payments: 'it moves money, which cannot be undone',
  'same time': 'the result can depend on the order things happen in',
};

/**
 * The level to prove a quest at: { level, why, problems, formal, notModelled }.
 * - `plan` is readProofPlan's object, the saved one once the person has approved (`approved: true`).
 * - `owns` are the paths the plan's steps may change.
 * - `change` is the real change: { files: [{ path, from, adds, dels, diff }], touches, gated }. `diff` is that file's own
 *   `git diff`; `touches` (AREAS) and `gated` (rules Warden would model) come from whoever read the code. `unread` names
 *   the repositories git could not read, and `nothing: true` says that nothing was to be built and nothing changed.
 * - `saved` is the level so far. The answer is never below it.
 * Formal comes back only for rules the approved plan names. `problems` are faults to fix in the plan before it is proposed.
 */
export function proofLevel({ plan = null, approved = false, owns = [], change = null, saved = null } = {}) {
  const problems = [];
  const reasons = [];
  const need = (level, because) => reasons.push([level, because]);
  const top = () => reasons.reduce((max, [level]) => (rank(level) > rank(max) ? level : max), 'Quick');

  const read = change ? readChange({ ...change, files: list(change.files) }) : { reasons: [], areas: new Set() };
  reasons.push(...read.reasons);
  const told = [...list(plan?.touches), ...(change?.touches == null ? [] : [change.touches].flat())];
  const { areas, unknown } = readAreas([...told, ...read.areas]);
  for (const area of areas) if (!read.areas.has(area)) need('Strict', `it is about ${inWords(area)}`);
  if (unknown.length) need('Strict', `it is about something the list of areas does not have: ${unknown.slice(0, 3).join(', ')}`);
  for (const place of list(owns)) {
    const p = readPath(place);
    if (p.odd || (p.sensitive && !p.exempt)) need('Strict', `the plan changes ${flat(place, 120) || 'a place without a name'}`);
  }
  const gated = [...new Set([...list(plan?.gated), ...list(change?.gated)].map((rule) => flat(rule)).filter(Boolean))];
  if (gated.length) need('Strict', `Warden would model: ${gated[0]}`);
  const proposed = list(plan?.formal);
  if (proposed.length) need('Strict', `the plan suggests a formal model for: ${proposed[0].rule}`);

  const computed = top();
  if (plan?.level && !approved && rank(plan.level) < rank(computed)) {
    problems.push(`the plan says ${plan.level}, but this work needs ${computed} (${reasons.find(([l]) => l === computed)[1]}). The level can be raised, never lowered: write "- Level: ${computed}"`);
  }

  const formal = approved === true ? proposed : [];
  if (formal.length) need('Formal', `you approved a formal model for ${plural(formal.length, 'rule')}`);
  if ([plan?.level, saved].includes('Formal') && !proposed.length) {
    problems.push(`Formal runs only for a rule that the approved plan names: write ${FORMAL_FORM}. Until then it is Strict`);
  }
  const atMost = (level) => (level === 'Formal' ? 'Strict' : level);
  if (plan?.level) need(atMost(plan.level), `the plan says ${plan.level}`);
  else if (plan || !change) need('Standard', 'the plan names no level');
  if (LEVELS.includes(saved)) need(atMost(saved), `it was ${saved} before`);
  else if (saved != null) {
    need('Standard', 'the saved level cannot be read');
    problems.push(`the saved level "${typeof saved === 'string' ? flat(saved, 60) : typeof saved}" is none of ${LEVELS.join(', ')}`);
  }

  const level = top();
  const modelled = new Set(formal.map((f) => f.rule.toLowerCase()));
  const notModelled = gated.filter((rule) => !modelled.has(rule.toLowerCase())).map((rule) => ({ rule, why: 'it passes Warden\'s "Worth modelling?" list' }));
  if (!gated.length && !formal.length) {
    for (const area of areas.filter((a) => MODEL_WHY[a])) notModelled.push({ rule: `the part about ${inWords(area)}`, why: MODEL_WHY[area] });
  }
  return { level, why: reasons.filter(([l]) => l === level).map(([, because]) => because), problems, formal, notModelled };
}

/** The changed files as proofLevel reads them, from `git diff --numstat -z -M` and `git diff -M` of the same two commits. */
export function readDiff(numstat, patch) {
  const files = [];
  const parts = numstat.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const [adds, dels, name] = parts[i].split('\t', 2).concat(parts[i].split('\t').slice(2).join('\t'));
    if (dels === undefined || !/^(\d+|-)$/.test(adds)) continue;
    const count = (n) => (/^\d+$/.test(n) ? Number(n) : null);
    files.push({ ...(name ? { path: name } : { from: parts[++i], path: parts[++i] }), adds: count(adds), dels: count(dels) });
  }
  // A changed line starts with +, - or a space, so this can only be the head of the next file.
  const diffs = patch.split('\ndiff --git ').map((d, i) => (i ? `diff --git ${d}` : `${d}`));
  // Numbers that differ mean that one of the two was cut off: then no file's lines count as read.
  return diffs.length === files.length ? files.map((f, i) => ({ ...f, diff: `${diffs[i].trimEnd()}\n` })) : files;
}

// ---- One proof, and whether a step is verified ----

const COMMIT = /^[0-9a-f]{7,64}$/i;
const isCommit = (x) => typeof x === 'string' && COMMIT.test(x);
const short = (commit) => commit.slice(0, 7).toLowerCase();
const nameOf = (x) => (typeof x === 'string' ? x.normalize('NFKC').trim().replace(/^@\s*/, '').toLowerCase() : '');
const MAX_COMMAND = 1000;
const MAX_OUTPUT = 2000;

/** The end of a long output, where the result is. Secrets go before the cut, from far enough back that none is split by it. */
function tail(output) {
  const text = plain(output).trimEnd();
  const clean = redactSecrets(text.slice(-5 * MAX_OUTPUT));
  return clean.length > MAX_OUTPUT ? `[cut]${clean.slice(-MAX_OUTPUT)}` : clean;
}

/**
 * The proof to save, from what an agent sent. `by` is the sender and `logBytes` the size of the log file: both are the
 * caller's own facts, never the agent's. Throws on what cannot be saved; missingProof tells what a saved one lacks.
 */
export function readProof(input, { by, logBytes } = {}) {
  const text = (key, max) => (isText(input?.[key]) ? redactSecrets(input[key].trim()).slice(0, max) : undefined);
  if (isText(input?.command) && input.command.trim().length > MAX_COMMAND) throw new Error(`The command is over ${MAX_COMMAND} characters. Put it in a script and give the command that runs it.`);
  if (input?.check != null && !CHECK_NAMES.includes(input.check)) throw new Error(`check "${flat(input.check, 60)}" is none of ${CHECK_NAMES.join(', ')}.`);
  if (input?.red === true && input.check != null) throw new Error('A red proof is a test that failed before the change. It cannot also be a check: leave check out, or send the run that passed.');
  const proof = {
    what: text('what', 300),
    command: text('command', MAX_COMMAND),
    output: typeof input?.output === 'string' ? tail(input.output) : undefined, // '' is a command that printed nothing
    log: text('log', MAX_PATH),
    logBytes,
    exit: Number.isInteger(input?.exit) ? input.exit : undefined,
    commit: text('commit', 100),
    by: isText(by) ? by.trim() : undefined,
    check: input?.check ?? undefined,
    rule: text('rule', 300),
    red: input?.red === true ? true : undefined,
  };
  return Object.fromEntries(Object.entries(proof).filter(([, v]) => v !== undefined));
}

/** The facts every proof is held against, read once. `git: false` says that the folder has none, so there no commit is asked for. */
const factsOf = ({ builders, head, changed, git } = {}) => ({ noGit: git === false, builders: new Set(list(builders).map(nameOf).filter(Boolean)), head, changed: changed ?? {} });

/**
 * Why something tested on a commit does not speak for the final commit, or null. A proof or answer held against its own
 * repository has `head`, the final commit there, and `since`, the files that changed after it (see spots).
 */
function staleness({ commit, head: own, since: files }, { head: main, changed, noGit }) {
  const head = own ?? main;
  if (noGit) return null;
  if (!isCommit(commit)) return 'no commit: give the hash it ran on, 7 characters or more';
  if (!isCommit(head)) return 'the final commit is not known, so nothing can be held against it';
  const [a, b] = [commit.toLowerCase(), head.toLowerCase()];
  if (a.startsWith(b) || b.startsWith(a)) return null;
  const since = own ? files : Object.hasOwn(changed, commit) ? changed[commit] : null;
  if (Array.isArray(since) && !since.length) return null;
  const what = Array.isArray(since) ? `${since.slice(0, 3).map((f) => flat(f, 120)).join(', ')}${since.length > 3 ? ` and ${since.length - 3} more` : ''} changed since` : 'that is an older commit';
  return `it ran on ${short(commit)}, and ${what}: run it again on ${short(head)}`;
}

/** Why `by` cannot be the one who checked, or null. */
function notIndependent(by, { builders }) {
  if (!nameOf(by)) return 'it does not say who ran it';
  if (!builders.size) return 'it is not known who built this, so nobody can be held apart from them';
  if (nameOf(by) === 'coordinator' && builders.has('coordinator')) return '@coordinator led this quest: someone else has to judge it';
  return builders.has(nameOf(by)) ? `@${nameOf(by).slice(0, 60)} built this: someone else has to check it` : null;
}

/** A run or a yes in a post that says it is no pass counts for nothing, however well it reads (gatherEvidence sets `says`). */
const noPass = (x) => (x.says && x.says !== 'VERIFIED' ? [`its post says ${flat(x.says, 60)}`] : []);

function lacksOf(proof, facts) {
  const p = proof ?? {};
  const lacks = noPass(p);
  if (!isText(p.command)) lacks.push('no command: give the exact command that was run or, for a look at a window or a picture, say in words what you opened and did');
  if (!isText(p.output)) {
    if (isText(p.log) && !Number.isInteger(p.logBytes)) lacks.push(`the log file ${flat(p.log, 120)} was not found in the quest's logs folder, so there is no output`);
    else if (!isText(p.log) && typeof p.output !== 'string') lacks.push('no output: give what the command printed ("" when it printed nothing), what you saw, or its log file');
    else if (p.red && !(p.logBytes > 0)) lacks.push('no output: give how the test failed');
  }
  if (!Number.isInteger(p.exit)) lacks.push('no exit code: give the number the command ended with, 0 when it passed');
  else if (p.red ? p.exit === 0 : p.exit !== 0) lacks.push(p.red ? 'it ended with exit code 0, so it did not fail' : `it ended with exit code ${p.exit}, so it did not pass`);
  if (p.red) return isCommit(p.commit) || facts.noGit ? lacks : [...lacks, 'no commit: give the hash it failed on'];
  return [...lacks, staleness(p, facts), notIndependent(p.by, facts)].filter(Boolean);
}

/**
 * What a saved proof lacks before it counts, in plain words; empty when it counts. `builders` are all who built what it
 * is about, `head` is the final commit, and `changed` maps an older commit to the files of this step that changed after
 * it: an empty list keeps the proof valid, no entry does not. A `red` proof (the test failing before the change) has to
 * fail, and may be the builder's own.
 */
export const missingProof = (proof, facts) => lacksOf(proof, factsOf(facts));

/** Whether a step may count as VERIFIED: { verified, missing, gaps }. `gaps` do not stop it; the report tells them. `idle` is a step that changed no files: no test can have failed before it. */
export function stepVerdict({ result, proofs, idle = false, ...facts } = {}) {
  const known = factsOf(facts);
  const reds = list(proofs).filter((p) => p?.red);
  const greens = list(proofs).filter((p) => !p?.red);
  const missing = [];
  if (result !== 'VERIFIED') missing.push(result ? `the result is ${flat(result, 60)}` : 'nobody has tested it');
  if (!greens.length) missing.push('no proof that it works: no command, no output and no commit');
  greens.forEach((p, i) => missing.push(...lacksOf(p, known).map((l) => (greens.length > 1 ? `proof ${i + 1}: ${l}` : l))));
  if (isCommit(known.head) && reds.some((p) => p.exit !== 0 && isCommit(p.commit) && !staleness(p, known))) {
    missing.push('a test marked as failing first fails on the final code too: fix it, or run it on the commit before the change');
  }
  const redLacks = reds.map((p) => lacksOf(p, known));
  const gaps = [];
  if (idle) gaps.push('it changed no files that git can see');
  else if (!reds.length) gaps.push('no test was shown that failed before the change');
  else if (redLacks.every((l) => l.length)) gaps.push(`the test that should have failed first does not count: ${redLacks[0].join('; ')}`);
  return { verified: !missing.length, missing, gaps };
}

// ---- What a post brings along ----

const MAX_PROOFS = 20;

/** The proofs, touches, gated rules and answers in a post, still as the agent wrote them; null when there are none. Throws on what cannot be read. */
export function readEvidence({ proofs, touches, gated, answers } = {}) {
  if ([proofs, touches, gated, answers].every((x) => x == null)) return null;
  const many = (name, value, max) => {
    if (value == null) return [];
    if (!Array.isArray(value)) throw new Error(`Not posted: ${name} has to be a list.`);
    if (value.length > max) throw new Error(`Not posted: ${name} has ${value.length} entries, at most ${max}. Put the ones that matter in this post.`);
    return value;
  };
  const said = many('touches', touches, 20);
  const { areas, unknown } = readAreas(said);
  if (unknown.length) throw new Error(`Not posted: touches has ${unknown.slice(0, 5).map((u) => `"${u}"`).join(', ')}: use only ${AREAS.join(', ')}, or none.`);
  return {
    proofs: many('proofs', proofs, MAX_PROOFS),
    ...(said.length ? { touches: areas.length ? areas : ['none'] } : {}),
    gated: many('gated', gated, 20).map((rule) => flat(rule)).filter(Boolean),
    answers: many('answers', answers, MAX_POINTS).map((a) => ({ n: a?.n, answer: flat(a?.answer, 60), seen: flat(a?.seen, 500), commit: a?.commit })),
  };
}

/** A proof or an answer once for each commit it is about: one in each repository its post names. */
export const spots = (x) => [{ commit: x.commit, repo: x.repo }, ...list(x.also)].map(({ commit, repo }) => ({ ...x, commit, repo }));

/** Why a tester's VERIFIED on `commits` cannot be saved; empty when it can. `git: false` for a folder without git. Who may test is decided elsewhere (takeVerdict, reportResults). */
export function passLacks(commits, { proofs, touches, answers, git } = {}) {
  const on = (p, commit) => isText(p.commit) && (p.commit.startsWith(commit) || commit.startsWith(p.commit));
  const { missing } = stepVerdict({ result: 'VERIFIED', proofs: list(proofs).map((p) => ({ ...p, head: commits.find((c) => on(p, c)) })), builders: ['whoever built it'], head: commits[0], git });
  const bare = commits.length > 1 ? commits.filter((c) => !list(proofs).some((p) => !p.red && spots(p).some((x) => on(x, c)))) : [];
  const no = list(answers).filter((a) => a.answer.toLowerCase() !== 'yes');
  return [
    ...missing,
    ...bare.map((c) => `no proof ran on ${short(c)}`),
    ...(list(touches).length ? [] : ['touches is missing: say what the change touches, or "none"']),
    ...no.map((a) => `you answered point ${flat(a.n, 20)} with "${a.answer}", so this is no pass`),
  ];
}

/** Throws for a formal model of a rule that the approved plan does not name: none runs without the person's yes. */
export function onlyApprovedModels(proofs, plan) {
  const odd = list(proofs).find((p) => p.check === 'model' && !list(plan?.formal).some((f) => sameRule(f.rule, p.rule)));
  if (odd) throw new Error(`Not posted: a formal model runs only for a rule that the approved plan names, and "${flat(odd.rule) || 'no rule'}" is not one. Leave this proof out and give the rule in gated, so the report says that no model ran.`);
}

/** The checks the coordinator leaves out, each with its reason. Throws when one cannot be read. */
export function readSkipped(skipped) {
  if (skipped == null) return [];
  if (!Array.isArray(skipped)) throw new Error('skipped has to be a list of { check, why }.');
  return skipped.map((s) => {
    if (!SKIP_NAMES.includes(s?.check)) throw new Error(`skipped: "${flat(s?.check, 60)}" is none of ${SKIP_NAMES.join(', ')}.`);
    if (!flat(s.why)) throw new Error(`skipped: "${s.check}" has no why. The person reads it in the report.`);
    return { check: s.check, why: flat(s.why) };
  });
}

/** What counts from all posts: { touches, gated, checks, answers }. `evidence.result` is what the post says of itself where it is no saved test result (resultSaid). The passing run of a whole-quest result is the final check. `homes` maps "<commit> <repository>" as saved to where it is now: [{ commit, repo }], with the full hash. */
export function gatherEvidence(posts, homes = new Map()) {
  const having = posts.filter((p) => p.evidence);
  const placed = (x) => spots(x).flatMap((s) => (homes.get(`${s.commit} ${s.repo}`) ?? [s]).map(({ commit, repo }) => ({ ...s, commit, repo })));
  const all = (key) => having.flatMap((p) => list(p.evidence[key]));
  const says = (p) => ({ says: p.verdict?.result ?? p.evidence.result });
  const checks = having.flatMap((p) => {
    const runs = p.evidence.proofs.filter((x) => !x.red).flatMap((x) => placed({ ...x, post: p.seq, ...says(p) }));
    if (p.verdict?.step !== 'whole') return runs;
    // A pass is the final run also when the tester named other checks for all of it; another result only when the run failed.
    const passed = p.verdict.result === 'VERIFIED';
    const final = runs.filter((x) => !x.check && (passed || x.exit !== 0)).map((x) => ({ ...x, check: 'final' }));
    const named = runs.filter((x) => x.check);
    return [...named, ...final, ...(passed && !final.length && !named.some((x) => x.check === 'final') ? named.map((x) => ({ ...x, check: 'final' })) : [])];
  }).filter((x) => x.check);
  // Each judge's last word on a point in a repository; the newest one counts, unless another judge still says otherwise about that very commit.
  const last = new Map();
  for (const a of having.flatMap((p) => list(p.evidence.answers).map((x) => ({ ...x, ...says(p) }))).flatMap(placed)) {
    // Without a repository a "no" may be about any of them, so it takes back what that judge said of each, until they answer again.
    for (const [key, b] of last) if (b.n === a.n && b.by === a.by && (b.repo === a.repo || !b.repo || (!a.repo && !isYes(a)))) last.delete(key);
    last.set(JSON.stringify([a.n, a.by, a.repo]), a);
  }
  const byPoint = Map.groupBy(last.values(), (a) => JSON.stringify([a.n, a.repo]));
  const answers = [...byPoint.values()].map((given) => given.find((a) => a.commit === given.at(-1).commit && !isYes(a)) ?? given.at(-1));
  return { touches: all('touches'), gated: all('gated'), checks, answers };
}

// ---- The eval ----

const ANSWERS = ['yes', 'no', 'unclear'];
const isYes = (a) => String(a.answer ?? '').trim().toLowerCase() === 'yes';

/** `repos` are the repositories the work is in: a yes in one says nothing about another. Empty: answers are not told apart. */
function judge(points, answers, facts, repos = []) {
  const given = new Map();
  const numbers = new Set(list(points).map((p) => p.n));
  const missing = [];
  for (const a of list(answers)) {
    if (!a || typeof a !== 'object') continue;
    if (!numbers.has(a.n)) missing.push(`"${flat(a.n, 60)}" is not a point in the approved plan`);
    else given.set(a.n, [...(given.get(a.n) ?? []), a]);
  }
  if (!numbers.size) missing.push('there are no approved points to judge');
  const failed = [];
  const passed = [];
  // Anything but a yes counts also where no repository of this work can be told from it.
  for (const { n, text } of repos.length ? list(points) : []) for (const a of given.get(n) ?? []) {
    if (isYes(a) || repos.includes(a.repo)) continue;
    if (a.repo) failed.push(`point ${n} ("${flat(text)}"): ${flat(a.answer, 60)}, in ${flat(a.repo)}. ${flat(a.seen)}`);
    else missing.push(`point ${n}: @${flat(a.by, 60)} said "${flat(a.answer, 60)}" without a commit that git knows, so nobody can say of which code. Answer it again with the commit`);
  }
  for (const { n, text } of list(points)) for (const repo of repos.length ? repos : [null]) {
    const [a, second] = (given.get(n) ?? []).filter((x) => !repo || x.repo === repo);
    const where = repos.length > 1 ? ` for ${flat(repo)}` : '';
    if (!a) { missing.push(`point ${n} has no answer${where || (given.has(n) ? ` for ${flat(repo)}` : '')}`); continue; }
    if (second) { missing.push(`point ${n} has more than one answer${where}`); continue; }
    const said = String(a.answer ?? '').trim().toLowerCase();
    const lacks = [
      !ANSWERS.includes(said) && 'the answer has to be yes, no or unclear',
      !isText(a.seen) && 'it does not say what the judge did and saw',
      staleness(a, facts),
      notIndependent(a.by, facts),
      ...(said === 'yes' ? noPass(a) : []),
    ].filter(Boolean);
    if (lacks.length) missing.push(`point ${n} does not count${where}: ${lacks.join('; ')}`);
    else if (said === 'yes') passed.push({ n, text, seen: a.seen, commit: a.commit });
    else failed.push(`point ${n} ("${flat(text)}"): ${said}. ${flat(a.seen)}`);
  }
  return { passed, missing, failed };
}

/** The judge's answers held against the approved points: { ok, missing, failed }. An answer is { n, answer, seen, by, commit }. */
export function checkEval({ points, answers, ...facts } = {}) {
  const { missing, failed } = judge(points, answers, factsOf(facts));
  return { ok: !missing.length && !failed.length, missing, failed };
}

// ---- The report ----

const onCommit = (commit) => (isCommit(commit) ? short(commit) : 'no commit');

const SAYS_RESULT = /\b\d{1,9} (?:tests? )?(?:pass|fail|error)|\b(?:pass|fail)(?:ed|ures?)?:? \d/i;

/** The line of an output that tells the result: the last one that counts passes or failures, with the one before it if that counts too; else the last with a word in it. */
function resultLine(output) {
  const lines = plain(output).split('\n').map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  const at = lines.findLastIndex((l) => SAYS_RESULT.test(l.slice(0, 1000)));
  if (at < 0) return flat(lines.at(-1) ?? output);
  return flat(lines.slice(at > 0 && SAYS_RESULT.test(lines[at - 1].slice(0, 1000)) ? at - 1 : at, at + 1).join(', '));
}

function proofLine(label, p, on = onCommit(p.commit)) {
  const gave = isText(p.output) ? `gave "${resultLine(p.output)}"` : `ended with ${p.exit}${p.logBytes > 0 ? '' : ' and no output'}`;
  return `- ${label}: \`${flat(p.command)}\` ${gave} on ${on}${p.logBytes > 0 ? `, see ${flat(p.log)}` : ''}${Number.isInteger(p.post) ? ` (#${p.post})` : ''}`;
}

/** Lines about commits, each said once with every commit it holds for: { add(write, commit), lines() }. */
function perCommit() {
  const said = new Map();
  return {
    add(write, commit) {
      const key = write('');
      if (!said.has(key)) said.set(key, { write, commits: new Set() });
      said.get(key).commits.add(onCommit(commit));
    },
    lines: () => [...said.values()].map(({ write, commits }) => write([...commits].join(', '))),
  };
}

const sameRule = (a, b) => flat(a).toLowerCase() === flat(b).toLowerCase();

/** The checks a level asks for, its own and those below it; a model is asked for once per approved rule. Where nothing was built there are no tests nearby. */
function checksFor({ level, formal }, nothing) {
  const checks = LEVELS.slice(0, rank(level) + 1).flatMap((l) => Object.entries(CHECKS[l])).filter(([check]) => !(nothing && check === 'nearby')).map(([check, name]) => ({ check, name }));
  if (!formal.length) return checks;
  return checks.flatMap((c) => (c.check === 'model' ? formal.map(({ rule }) => ({ check: 'model', name: `a formal model of "${flat(rule)}"`, rule })) : [c]));
}

/**
 * The report's part about proof, built only from what was saved, so nothing is called working without a command, its
 * output and a commit: { level, proven, notProven, unexplained, count, needs, left, text }.
 * - `level` is proofLevel's answer for the final change, `rise` is { from, why } when it went up after the approval.
 * - `sources` are the repositories the level was read from: { read: [{ repo, from, to }], unread: [names] }.
 * - `steps` are { id, title, result, proofs, builders, changed, idle }; a proof may carry `post`, its number on the board.
 * - `proofs` are those of the whole quest, each with the `check` it is for; `skipped` says { check, why }.
 * - `testers` are those who tested a step: above Quick the judge should be someone else.
 * - `also` are checks this quest asks for besides those of its level, as { check, name }.
 * - `nothing` says that nothing was to be built and nothing changed.
 * - `severalModels` says whether the challenges that count, each with the model it ran `on`, are by several: { ok, text }.
 * `unexplained` are the checks of this level, and the judge's points, that have no proof that counts and no reason: the
 * report waits for those. `count` is the line the report opens with, how much passed; empty when all did. `needs` are the
 * lines the person reads first: what failed, what the judge did not say yes to and what was left out. `text` does not
 * repeat them. `left` are those left out with a reason, { name, why }. `challengers` are who gave the challenges that count.
 */
export function evidenceReport({ level = proofLevel(), rise = null, sources = null, steps = [], points = [], answers = [], proofs = [], skipped = [], also = [], testers = [], repos = [], builders, head, changed, git, nothing = false, severalModels } = {}) {
  const facts = factsOf({ builders, head, changed, git });
  // The coordinator may run commands again, but it led the work, so it neither reviews nor judges it.
  const fresh = factsOf({ builders: [...list(builders), 'coordinator'], head, changed, git });
  const whyLeft = (check) => flat(list(skipped).find((s) => s?.check === check)?.why);
  const works = perCommit();
  const broken = perCommit();
  const notProven = [];
  const unexplained = [];
  let challengers = [];
  const [left, skips] = [[], []];

  const verdicts = list(steps).map((step) => ({ step, ...stepVerdict({ head, changed, git, ...step }) }));
  for (const { step, verified, missing, gaps } of verdicts) {
    const label = `Step ${flat(step.id, 20)} (${flat(step.title, 100)})`;
    if (verified) for (const p of step.proofs) if (!p.red) works.add((on) => proofLine(label, p, on), p.commit);
    for (const lack of [...missing, ...gaps]) notProven.push(`- ${label}: ${lack}`);
  }
  // A tester's own passing runs of every step that was finished are the tests nearby.
  const finished = verdicts.filter(({ step }) => step.result !== 'stopped');
  const nearby = finished.length > 0 && finished.every((v) => v.verified);

  const own = checksFor(level, nothing);
  const extra = also.filter((c) => !own.some((o) => o.check === c.check));
  const checks = [...own, ...extra];
  let passes = 0;
  for (const { check, name, rule } of checks) {
    const given = list(proofs).filter((p) => p?.check === check && !p.red && (!rule || sameRule(p.rule, rule)));
    const lacks = given.map((p) => lacksOf(p, OPINIONS.includes(check) ? fresh : facts));
    const good = given.filter((p, i) => !lacks[i].length);
    // A run that fails on the final code is told, also when another run of the same check passed.
    const failing = given.filter((p) => Number.isInteger(p.exit) && p.exit !== 0 && !staleness(p, facts));
    // The final run is of everything, so of each repository the work is in.
    const open = check === 'final' && good.length ? repos.filter((repo) => !good.some((p) => p.repo === repo)) : [];
    // One model that looked twice is no second opinion, so a challenge is done only when several did.
    if (check === 'challenge') challengers = good.map((p) => ({ name: p.by, ...p.on }));
    const several = challengers.length && check === 'challenge' ? severalModels(challengers) : { ok: true };
    const done = (good.length > 0 && !open.length && several.ok) || (check === 'nearby' && nearby);
    const label = (p) => (check === 'challenge' ? `A challenge by ${p.on ? `${p.on.provider} ${p.on.model}` : 'an unknown model'}` : `${name[0].toUpperCase()}${name.slice(1)}`);
    for (const p of good) works.add((on) => proofLine(`${label(p)}${p.what ? `, ${flat(p.what)}` : ''}`, p, on), p.commit);
    if (done && !good.length) works.add(() => '- The tests nearby: a tester ran them for each step, see above');
    if (done && !failing.length) passes++;
    const why = whyLeft(check);
    for (const p of failing) broken.add((on) => `- Failed: ${name}. \`${flat(p.command)}\` ended with exit code ${p.exit} on ${on}${isText(p.output) ? `: "${resultLine(p.output)}"` : ''}${why ? `. Why it is left: ${why}` : ''}`, p.commit);
    if (done) continue;
    const old = open.length ? lacks.filter((l, i) => l.length && open.includes(given[i].repo)).at(-1) : null;
    const lack = !several.ok ? several.text.replace(/\.$/, '') : open.length ? `Nothing counts for ${open.map((r) => flat(r)).join(', ')}${old ? `: ${old.join('; ')}` : ', where nobody ran it'}` : given.length ? `Its proof does not count: ${lacks.at(-1).join('; ')}` : '';
    if (why) left.push({ name: `${name}${failing.length ? ' (it failed)' : ''}`, why });
    else unexplained.push(`- ${name} (${check}). ${lack || 'Nobody ran it'}`);
    if (failing.length) continue;
    skips.push(`- ${why ? 'Skipped' : 'Not run'}: ${name}. ${[lack, (why || !lack) && `Why: ${why || 'no reason given'}`].filter(Boolean).join('. ')}`);
  }

  const { passed, missing, failed } = judge(points, answers, fresh, list(repos));
  for (const p of passed) works.add((on) => `- Point ${p.n}, ${flat(p.text)} The judge on ${on}: ${flat(p.seen)}`, p.commit);
  const known = new Set(list(testers).map(nameOf));
  const tired = [...new Set(list(answers).map((a) => nameOf(a?.by)).filter((by) => known.has(by)))];
  if (tired.length && level.level !== 'Quick') notProven.push(`- The judge: ${tired.map((by) => `@${flat(by, 60)}`).join(', ')} also tested a step, so nobody new looked at the whole`);
  const unjudged = whyLeft('eval');
  if (missing.length && unjudged) left.push({ name: 'the judge\'s answer to some or all points', why: unjudged });
  else if (missing.length) unexplained.push(`- the judge's answers (eval). ${missing.join('; ')}`);
  const judged = [...[...new Set(failed)].map((l) => `- The judge: ${l}`), ...missing.map((l) => `- The judge: ${l}. Why: ${unjudged || 'no reason given'}`)];
  for (const { rule, why } of level.notModelled) notProven.push(`- No formal model: Warden would normally ask for one of "${flat(rule)}", because ${flat(why)}. None was approved, so none ran.`);

  if (facts.noGit) notProven.push('- No commit: no repository was found for these files, so nothing shows that the files are still the ones that were tested');

  const count = passes < checks.length ? [`- ${passes} of the ${plural(checks.length, 'check')} that ${level.level} ${extra.length ? 'and the plan\'s recipe ask' : 'asks'} for passed. "How it was proven" below has the details.`] : [];
  // Each of these is said once, at the top of the report.
  const told = [...broken.lines(), ...judged, ...skips];
  const proven = works.lines();
  const above = told.length ? [`- ${notProven.length ? 'Also' : 'Not proven are'} the ${plural(told.length, 'line')} about checks and the judge under "Needs you" at the top.`] : [];
  const block = (title, lines) => `${title}\n${(lines.length ? lines : ['- Nothing.']).join('\n')}`;
  const text = [
    [
      '## How it was proven',
      `Level: ${level.level}. Why: ${level.why.slice(0, 5).map((w) => flat(w)).join('; ') || 'a small and harmless change'}.`,
      ...(rise ? [`It rose from ${flat(rise.from, 20)} after you approved the plan, because ${list(rise.why).map((w) => flat(w)).join('; ')}.`] : []),
      ...(sources ? readFrom(sources) : []),
    ].join('\n'),
    block('Works, with its proof:', proven),
    block('Not proven:', [...notProven, ...above]),
  ].join('\n\n');
  return { level: level.level, proven, notProven: [...notProven, ...told], unexplained, count, needs: told, left, challengers, text };
}

/** Where the level comes from, and what it had to take on trust. */
function readFrom({ read, unread }) {
  return [
    `Changes read for the level: ${list(read).map(({ repo, from, to }) => `${flat(repo)} (${onCommit(from)} to ${onCommit(to)})`).join(', ') || 'none'}.`,
    ...(list(unread).length ? [`Not found or not readable, so this counts as Strict: ${unread.map((name) => flat(name)).join(', ')}.`] : []),
    'A change in any other repository is not seen.',
    'A script sees only the common signs of risk. For the rest, this level relies on what the plan and the testers said the change touches.',
  ];
}
