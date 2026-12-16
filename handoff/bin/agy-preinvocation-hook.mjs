#!/usr/bin/env node
// agy-preinvocation-hook: Antigravity PreInvocation adapter for herdr-browser hook + atelier-hook.
// Runs only once per turn (invocationNum === 0, atomic turn-dedupe marker) within ~220ms, failing open with {}.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const T0 = Date.now();
const DEADLINE_MS = 220;
const DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_HOME = process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');
const STATE_DIR = process.env.HERDR_HANDOFF_STATE_DIR || path.join(os.tmpdir(), 'herdr-handoff-preinvocation');
const BROWSER_BIN = process.env.HERDR_BROWSER_BIN || path.join(APP_HOME, 'bin', 'herdr-browser');
const ATELIER_HOOK = process.env.ATELIER_HOOK_PATH || path.resolve(DIR, '..', '..', 'atelier', 'bin', 'atelier-hook.mjs');

let emitted = false;
function emit(obj = {}) {
  if (emitted) return;
  emitted = true;
  process.stdout.write(`${JSON.stringify(obj)}\n`, () => process.exit(0));
}

const isExec = (p) => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

function claimTurn(input) {
  const sid = typeof input.conversationId === 'string' ? input.conversationId : '';
  if (!sid) return true;
  const key = JSON.stringify([
    sid,
    input.invocationNum,
    Number.isInteger(input.initialNumSteps) ? input.initialNumSteps : null,
    typeof input.lastUserInput === 'string' ? input.lastUserInput : '',
  ]);
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  const marker = path.join(STATE_DIR, `turn-${hash}.lock`);
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const fd = fs.openSync(marker, 'wx', 0o600);
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    return true; // fail open on tmpfs/permission errors rather than dropping context
  }
}

function runChild(cmd, args, payload, env) {
  const remaining = DEADLINE_MS - (Date.now() - T0);
  if (remaining <= 10) return Promise.resolve('');
  return new Promise((resolve) => {
    let settled = false;
    const chunks = [];
    let child;
    const done = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(out.trim());
    };
    const timer = setTimeout(() => {
      try { child?.kill('SIGKILL'); } catch { /* ignore */ }
      done('');
    }, remaining);
    try {
      child = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return done('');
    }
    child.stdout.on('data', (c) => chunks.push(c));
    child.on('error', () => done(''));
    child.on('close', (code) => {
      done(code === 0 ? Buffer.concat(chunks).toString('utf8') : '');
    });
    try {
      child.stdin.end(payload);
    } catch { /* ignore */ }
  });
}

async function main() {
  const safety = setTimeout(() => emit({}), DEADLINE_MS);
  safety.unref();

  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return emit({});

  let input;
  try { input = JSON.parse(raw); } catch { return emit({}); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return emit({});
  if (input.invocationNum !== 0) return emit({});
  if (!claimTurn(input)) return emit({});

  const adapted = JSON.stringify({
    hook_event_name: 'UserPromptSubmit',
    prompt: typeof input.lastUserInput === 'string' ? input.lastUserInput : '',
    cwd: typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd(),
    session_id: typeof input.conversationId === 'string' ? input.conversationId : '',
  });
  const env = {
    ...process.env,
    HERDR_APP_HOME: APP_HOME,
    ATELIER_HOME: process.env.ATELIER_HOME || path.join(APP_HOME, 'data', 'atelier'),
  };

  const tasks = [];
  if (isExec(BROWSER_BIN)) tasks.push(runChild(BROWSER_BIN, ['hook'], adapted, env));
  if (fs.existsSync(ATELIER_HOOK)) tasks.push(runChild(process.execPath, [ATELIER_HOOK], adapted, env));
  if (!tasks.length) return emit({});

  const parts = (await Promise.all(tasks)).filter(Boolean);
  clearTimeout(safety);
  if (!parts.length) return emit({});

  emit({
    injectSteps: [{ systemMessage: { systemMessage: parts.join('\n') } }],
    terminationBehavior: '',
  });
}

main().catch(() => emit({}));
