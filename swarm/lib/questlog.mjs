// Quest debug log: one local file, off by default. See swarm/README.md ("Quest debug log").
//   <appHome>/data/devlog/quest.log   (rotates at 5 MB to quest.log.1; folder 0700, file 0600)
// Switch: the shared dev-log flag <appHome>/data/devlog/on, or HERDR_QUEST_LOG=1.
// Never throws, never writes inside a repo, never copied into handoffs or commits.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { redactSecrets, redactReplacer } from './redact.mjs';

export const MAX_LOG_BYTES = 5 * 1024 * 1024;
export const MAX_FIELD_CHARS = 1500;
const FLAG_CACHE_MS = 2000;

// Redaction lives in redact.mjs, a copy of devlog/redact.js (the same pure file the Quest panel mod uses; devlog/sync.mjs keeps them equal).
export { redactSecrets };

/** JSON.stringify replacer: redacts each string first, then cuts it to MAX_FIELD_CHARS and notes the cut (a cut must not hide a secret from the redactor). */
const clipValue = redactReplacer((_k, v) => {
  if (typeof v !== 'string') return v;
  const r = v;
  return r.length > MAX_FIELD_CHARS ? `${r.slice(0, MAX_FIELD_CHARS)}…[cut ${r.length - MAX_FIELD_CHARS} chars]` : r;
});

export function questLogPath(appHome) {
  return path.join(appHome, 'data', 'devlog', 'quest.log');
}

export function createQuestLog({ appHome, env = process.env, now = () => Date.now() } = {}) {
  const file = questLogPath(appHome);
  const dir = path.dirname(file);
  const flag = path.join(dir, 'on');
  const als = new AsyncLocalStorage();
  let flagAt = -Infinity;
  let flagOn = false;

  function enabled() {
    if (env.HERDR_QUEST_LOG === '1') return true;
    const t = Date.now();
    if (t - flagAt > FLAG_CACHE_MS) {
      flagAt = t;
      try { flagOn = fs.existsSync(flag); } catch { flagOn = false; }
    }
    return flagOn;
  }

  function rotateIfBig() {
    try {
      if (fs.statSync(file).size < MAX_LOG_BYTES) return;
      fs.renameSync(file, `${file}.1`);
    } catch { /* no file yet */ }
  }

  /** One line: `ISO quest <event> {json}`. swarmId comes from the running tool call unless given; pid and terminal on every line. */
  function log(event, data = {}) {
    if (!enabled()) return;
    try {
      const body = { swarmId: als.getStore()?.swarmId, pid: process.pid, terminal: env.HC_TERMINAL_ID || undefined, ...data };
      const line = redactSecrets(`${new Date(now()).toISOString()} quest ${event} ${JSON.stringify(body, clipValue)}`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch { /* not ours */ }
      rotateIfBig();
      fs.appendFileSync(file, `${line}\n`, { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
    } catch { /* logging must never break a call */ }
  }

  /** Wraps one tool call: tool.call, then tool.result or tool.error with ms. Binds swarmId for nested lines. */
  async function tool(name, args, run) {
    if (!enabled()) return run();
    const swarmId = typeof args?.swarm_id === 'string' ? args.swarm_id : undefined;
    return als.run({ swarmId }, async () => {
      const t0 = Date.now();
      log('tool.call', { tool: name, args });
      try {
        const result = await run();
        log('tool.result', { tool: name, ms: Date.now() - t0, result });
        return result;
      } catch (err) {
        log('tool.error', { tool: name, ms: Date.now() - t0, error: String(err?.message ?? err) });
        throw err;
      }
    });
  }

  /** Wraps exec(file, args, opts): logs every hc and git command with exit code and ms. */
  function wrapExec(exec) {
    return async (file, args = [], opts = {}) => {
      const cmd = path.basename(String(file));
      if (!(cmd === 'hc' || cmd === 'git') || !enabled()) return exec(file, args, opts);
      const t0 = Date.now();
      try {
        const r = await exec(file, args, opts);
        log('exec', { cmd, args, code: r?.code ?? 0, ms: Date.now() - t0, ...(r?.code ? { stderr: String(r.stderr ?? '').trim().slice(-300) } : {}) });
        return r;
      } catch (err) {
        log('exec', { cmd, args, code: err?.code ?? 1, ms: Date.now() - t0, error: String(err?.message ?? err) });
        throw err;
      }
    };
  }

  return {
    file,
    enabled,
    log,
    tool,
    wrapExec,
    // Helpers for the stage and approval code (gate-core): ql.stage(id, { from, to }).
    plan: (swarmId, data) => log('plan', { swarmId, ...data }),
    stage: (swarmId, data) => log('stage', { swarmId, ...data }),
    propose: (swarmId, data) => log('propose', { swarmId, ...data }),
    approve: (swarmId, data) => log('approve', { swarmId, ...data }),
  };
}

const matchesSwarm = (line, swarmId) => !swarmId || line.includes(`"swarmId":${JSON.stringify(swarmId)}`);

// The side panel writes its take / release / take_back / allow / deny events to data/panel/events.jsonl and does not
// depend on this code; the reader turns them into quest log lines (`ISO quest panel.<type> {json}`) for `logs`.
export const panelEventsPath = (appHome) => path.join(appHome, 'data', 'panel', 'events.jsonl');

export function panelEventLine(raw) {
  try {
    const { type, quest, at, ...rest } = JSON.parse(raw);
    if (!type || typeof quest !== 'string') return null;
    return redactSecrets(`${new Date(Number(at) || 0).toISOString()} quest panel.${type} ${JSON.stringify({ swarmId: quest, ...rest }, clipValue)}`);
  } catch { return null; }
}

const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };

/** The log (and quest.log.1) plus the panel's events as raw lines, oldest first, optionally one swarm, last `tail`. */
export function readQuestLog(appHome, { swarmId, tail = 200 } = {}) {
  const file = questLogPath(appHome);
  const panel = readLines(panelEventsPath(appHome)).map(panelEventLine).filter(Boolean);
  const lines = [...readLines(`${file}.1`), ...readLines(file), ...panel].filter((l) => matchesSwarm(l, swarmId));
  lines.sort((a, b) => (a.slice(0, 24) < b.slice(0, 24) ? -1 : a.slice(0, 24) > b.slice(0, 24) ? 1 : 0)); // stable: ISO times sort as text
  return tail > 0 ? lines.slice(-tail) : lines;
}

/** `ISO quest <event> {json}` to {ts, event, ...data}; an unparsable line keeps its raw text (and its time and event,
 *  when only the JSON is broken, as in a line cut short by the redactor). */
export function parseQuestLine(line) {
  const m = /^(\S+) quest (\S+) (\{.*)$/s.exec(line);
  if (!m) return { raw: line };
  try { return { ts: m[1], event: m[2], ...JSON.parse(m[3]) }; } catch { return { ts: m[1], event: m[2], raw: line }; }
}

/** Calls onLines(newLines) as the quest log and the panel's events grow; returns a stop function. */
export function followQuestLog(appHome, { swarmId } = {}, onLines) {
  const watch = (file, convert) => {
    let pos = 0;
    try { pos = fs.statSync(file).size; } catch { /* not created yet */ }
    return () => {
      try {
        const size = fs.statSync(file).size;
        if (size < pos) pos = 0; // rotated
        if (size === pos) return;
        const buf = Buffer.alloc(size - pos);
        const fd = fs.openSync(file, 'r');
        try { fs.readSync(fd, buf, 0, buf.length, pos); } finally { fs.closeSync(fd); }
        pos = size;
        const lines = buf.toString('utf8').split('\n').filter(Boolean).map(convert).filter((l) => l && matchesSwarm(l, swarmId));
        if (lines.length) onLines(lines);
      } catch { /* file missing: wait */ }
    };
  };
  const ticks = [watch(questLogPath(appHome), (l) => l), watch(panelEventsPath(appHome), panelEventLine)];
  const timer = setInterval(() => ticks.forEach((t) => t()), 500);
  return () => clearInterval(timer);
}
