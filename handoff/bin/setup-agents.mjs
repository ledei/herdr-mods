#!/usr/bin/env node
// setup-agents: idempotently installs, uninstalls, or inspects herdr-mods MCP servers (atelier, herdr-browser,
// herdr-simulator, herdr-prs, poo) across Claude Code, Codex, and Antigravity (agy), plus agy's PreInvocation hook.
// Never touches real ~/.claude*, ~/.codex, or ~/.gemini configs unless --real is passed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(DIR, '..', '..');
const ATELIER_MCP = path.join(REPO, 'atelier', 'bin', 'atelier-mcp.mjs');
const AGY_PREINV_HOOK = path.join(DIR, 'agy-preinvocation-hook.mjs');
const HERDR_SERVERS = ['atelier', 'herdr-browser', 'herdr-simulator', 'herdr-prs', 'herdr-swarm'];
const VALID_TARGETS = ['claude', 'codex', 'agy'];
const TRANSLOCATED_POO_RE = /\/AppTranslocation\/.*\/Poo\.app\/.*\/poo$/;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sq = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const readText = (f) => {
  try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
const safeRealpath = (p) => {
  try { return fs.realpathSync(p); } catch { return p; }
};
const readJsonSafe = (f, fallback = null) => {
  try { return JSON.parse(readText(f) ?? 'null') ?? fallback; } catch { return fallback; }
};
const serverPresence = (servers) => (
  servers ? Object.fromEntries([...HERDR_SERVERS, 'poo'].map((s) => [s, Boolean(servers[s])])) : {}
);

function which(name) {
  for (const d of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch { /* next */ }
  }
  return null;
}

export function isTranslocatedPooPath(cmd) {
  return typeof cmd === 'string' && TRANSLOCATED_POO_RE.test(cmd);
}

/**
 * Inspects config commands and PATH for transient macOS AppTranslocation Poo.app paths.
 * Returns { translocated, matches, applicationsAppExists, applicationsBin, downloadsAppExists, downloadsApp, fixCommand }.
 */
export function detectTranslocatedPoo(options = {}) {
  const homedir = options.homedir || os.homedir();
  const applicationsApp = options.applicationsApp || process.env.HERDR_POO_APP || '/Applications/Poo.app';
  const downloadsApp = options.downloadsApp || process.env.HERDR_POO_DOWNLOADS_APP || path.join(homedir, 'Downloads', 'Poo.app');
  const applicationsBin = path.join(applicationsApp, 'Contents', 'Resources', 'bin', 'poo');
  const applicationsAppExists = fs.existsSync(applicationsBin);
  const downloadsAppExists = fs.existsSync(downloadsApp);

  const matches = [];
  for (const entry of options.configs || []) {
    const cmd = typeof entry === 'string' ? entry : entry?.command;
    if (isTranslocatedPooPath(cmd)) {
      matches.push({ source: entry?.source || 'config', command: cmd });
    }
  }

  const binPath = options.whichPoo !== undefined ? options.whichPoo : which('poo');
  if (binPath) {
    const resolved = safeRealpath(binPath);
    if (isTranslocatedPooPath(binPath) || isTranslocatedPooPath(resolved)) {
      matches.push({ source: 'PATH', command: resolved });
    }
  }

  const translocated = matches.length > 0;
  let fixCommand = null;
  if (translocated && !applicationsAppExists) {
    if (downloadsAppExists) {
      fixCommand = `Move ${downloadsApp} to ${applicationsApp} (mv ${sq(downloadsApp)} ${sq(applicationsApp)} && xattr -dr com.apple.quarantine ${sq(applicationsApp)}), then re-run setup-agents.`;
    } else {
      fixCommand = `Install Poo.app at ${applicationsApp} (missing ${applicationsBin}), then re-run setup-agents.`;
    }
  }

  return {
    translocated,
    matches,
    applicationsAppExists,
    applicationsBin,
    downloadsAppExists,
    downloadsApp,
    fixCommand,
  };
}

// ---- atomic file & backup helpers (same pattern as atelier-register.mjs) ----

function backup(file) {
  if (!fs.existsSync(file)) return null;
  let copy = `${file}.bak-herdr-handoff-${Date.now()}`;
  while (fs.existsSync(copy)) copy = `${file}.bak-herdr-handoff-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(copy, 0o600);
  return copy;
}

function writeAtomic(file, text) {
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* new file */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.herdr-tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, text, { mode, flag: 'wx' });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

function applyEdit(file, edit) {
  const cur = readText(file);
  const next = edit(cur);
  if (next === cur || next === null) return { status: 'ready', backup: null };
  const bak = backup(file);
  writeAtomic(file, next);
  return { status: cur === null ? 'added' : 'updated', backup: bak };
}

const jsonEdit = (fn) => (text) => {
  let obj;
  try { obj = text === null ? {} : JSON.parse(text); } catch { throw new Error('does not parse as JSON; left alone'); }
  if (!isObject(obj)) throw new Error('is not a JSON object; left alone');
  const before = JSON.stringify(obj);
  fn(obj);
  if (JSON.stringify(obj) === before) return text;
  const indent = /^\{\r?\n([ \t]+)"/.exec(text ?? '')?.[1] ?? 2;
  return `${JSON.stringify(obj, null, indent)}\n`;
};

const setIn = (obj, key, sub, value) => { obj[key] = { ...(isObject(obj[key]) ? obj[key] : {}), [sub]: value }; };
const dropIn = (obj, key, sub) => {
  if (!isObject(obj[key]) || !(sub in obj[key])) return;
  delete obj[key][sub];
  if (!Object.keys(obj[key]).length) delete obj[key];
};

// ---- Codex TOML helpers ----

const tableRe = (name) => {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*"?${esc}"?\\s*[.\\]]`);
};

function withTable(text, name, table) {
  const re = tableRe(name);
  const lines = text.split('\n');
  const out = [];
  let placed = false;
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) { out.push(lines[i]); continue; }
    let end = i + 1;
    let last = i + 1;
    for (; end < lines.length && !/^\s*\[/.test(lines[end]); end++) {
      if (/^\s*[^\s#]/.test(lines[end])) last = end + 1;
    }
    if (!placed && table) out.push(...table);
    placed = true;
    out.push(...lines.slice(last, end));
    i = end - 1;
  }
  if (placed || !table) return out.join('\n');
  const base = text === '' || text.endsWith('\n') ? text : `${text}\n`;
  return `${base}${table.join('\n')}\n`;
}

function readTomlMcpCommand(text, name) {
  if (!text) return null;
  const re = tableRe(name);
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length && !/^\s*\[/.test(lines[j]); j++) {
      const m = /^\s*command\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(lines[j]);
      if (m) {
        if (m[2] !== undefined) return m[2];
        try { return JSON.parse(`"${m[1]}"`); } catch { return m[1]; }
      }
    }
  }
  return null;
}

function replaceTomlMcpCommand(text, name, newCmd) {
  const re = tableRe(name);
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length && !/^\s*\[/.test(lines[j]); j++) {
      if (/^\s*command\s*=/.test(lines[j])) {
        lines[j] = `command = ${JSON.stringify(newCmd)}`;
        return lines.join('\n');
      }
    }
  }
  return text;
}

function codexTable(name, spec) {
  const lines = [
    `[mcp_servers.${name}]`,
    `command = ${JSON.stringify(spec.command)}`,
    `args = ${JSON.stringify(spec.args)}`,
  ];
  if (spec.env_vars) lines.push(`env_vars = ${JSON.stringify(spec.env_vars)}`);
  if (spec.env && Object.keys(spec.env).length) {
    const kvs = Object.entries(spec.env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ');
    lines.push(`env = { ${kvs} }`);
  }
  return lines;
}

// ---- CLI ----

function runCli() {
  const usage = (why) => {
    console.error(`${why ? why + '\n' : ''}usage: setup-agents.mjs install|uninstall|status [--only claude,codex,agy] [--real] [--json]\n  [--app-home <dir>] [--claude-dir <dir>] [--codex-home <dir>] [--gemini-dir <dir>]`);
    process.exit(2);
  };

  let opts, positionals;
  try {
    ({ values: opts, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        'app-home': { type: 'string' },
        'claude-dir': { type: 'string' },
        'codex-home': { type: 'string' },
        'gemini-dir': { type: 'string' },
        only: { type: 'string' },
        real: { type: 'boolean' },
        json: { type: 'boolean' },
        uninstall: { type: 'boolean' },
        status: { type: 'boolean' },
      },
    }));
  } catch (e) { usage(e.message); }

  const ACTION = opts.uninstall ? 'uninstall' : opts.status ? 'status' : positionals[0];
  if (!['install', 'uninstall', 'status'].includes(ACTION)) usage();

  const HOMEDIR = os.homedir();
  const pick = (flag, env) => opts[flag] || process.env[env] || null;
  const appHome = path.resolve(pick('app-home', 'HERDR_APP_HOME') || path.join(HOMEDIR, '.config', 'herdr-app'));
  const claudeSet = pick('claude-dir', 'CLAUDE_CONFIG_DIR');
  const CLAUDE = claudeSet
    ? { dir: path.resolve(claudeSet), mcpFile: path.join(path.resolve(claudeSet), '.claude.json') }
    : { dir: path.join(HOMEDIR, '.claude'), mcpFile: path.join(HOMEDIR, '.claude.json') };
  const codexSet = pick('codex-home', 'CODEX_HOME');
  const CODEX = path.resolve(codexSet || path.join(HOMEDIR, '.codex'));
  const geminiSet = pick('gemini-dir', 'GEMINI_CONFIG_DIR');
  const GEMINI = path.resolve(geminiSet || path.join(HOMEDIR, '.gemini'));

  let TARGETS;
  if (opts.only !== undefined) {
    TARGETS = opts.only.split(',').map((s) => s.trim()).filter(Boolean);
    if (!TARGETS.length || TARGETS.some((t) => !VALID_TARGETS.includes(t))) {
      usage('--only takes claude, codex, agy');
    }
  } else {
    TARGETS = [];
    if (claudeSet || fs.existsSync(CLAUDE.dir) || fs.existsSync(CLAUDE.mcpFile) || which('claude')) TARGETS.push('claude');
    if (codexSet || fs.existsSync(CODEX) || which('codex')) TARGETS.push('codex');
    if (geminiSet || fs.existsSync(path.join(GEMINI, 'config')) || fs.existsSync(GEMINI) || which('agy')) TARGETS.push('agy');
  }

  function realish(p) {
    const rest = [];
    for (let cur = path.resolve(p); ; cur = path.dirname(cur)) {
      try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch { /* not there yet */ }
      if (cur === path.dirname(cur)) return path.resolve(p);
      rest.push(path.basename(cur));
    }
  }
  const realHome = realish(HOMEDIR);
  const REAL = ['.claude', '.claude.json', '.codex', '.gemini'].map((r) => realish(path.join(HOMEDIR, r)));
  const isReal = (p) => {
    const r = realish(p);
    if (REAL.some((x) => r === x || r.startsWith(x + path.sep))) return true;
    return path.dirname(r) === realHome && path.basename(r).startsWith('.claude');
  };

  if (ACTION !== 'status') {
    const touched = [
      ...(TARGETS.includes('claude') ? [CLAUDE.dir, CLAUDE.mcpFile] : []),
      ...(TARGETS.includes('codex') ? [CODEX] : []),
      ...(TARGETS.includes('agy') ? [GEMINI] : []),
    ];
    const real = touched.filter(isReal);
    if (real.length && !opts.real) {
      console.error(`Refusing to write to real agent configs without --real: ${[...new Set(real)].join(', ')}\nPass explicit dirs (--claude-dir, --codex-home, --gemini-dir or their env vars).`);
      process.exit(2);
    }
  }

  const NODE = which('node') ?? process.execPath;
  const installedAtelierMcp = path.join(appHome, 'atelier', 'bin', 'atelier-mcp.mjs');
  const atelierMcpPath = fs.existsSync(installedAtelierMcp) ? installedAtelierMcp : ATELIER_MCP;
  const installedPreinvHook = path.join(appHome, 'bin', 'agy-preinvocation-hook.mjs');
  const preinvHookPath = fs.existsSync(installedPreinvHook) ? installedPreinvHook : AGY_PREINV_HOOK;
  const BASE_SPECS = {
    atelier: {
      command: NODE,
      args: [atelierMcpPath],
      env: { ATELIER_HOME: path.join(appHome, 'data', 'atelier') },
    },
    'herdr-browser': {
      command: path.join(appHome, 'bin', 'herdr-browser'),
      args: ['mcp'],
    },
    'herdr-simulator': {
      command: path.join(appHome, 'bin', 'herdr-simulator'),
      args: ['mcp'],
    },
    'herdr-prs': {
      command: path.join(appHome, 'bin', 'herdr-prs'),
      args: ['mcp'],
    },
    'herdr-swarm': {
      command: path.join(appHome, 'bin', 'herdr-swarm'),
      args: ['mcp'],
    },
  };

  // Inspect existing poo commands across targeted configs before choosing poo action.
  const configPooEntries = [];
  const readJsonCmd = (file, target) => {
    const cmd = readJsonSafe(file)?.mcpServers?.poo?.command;
    if (typeof cmd === 'string') configPooEntries.push({ source: `${target}:${file}`, command: cmd });
  };
  if (TARGETS.includes('claude')) readJsonCmd(CLAUDE.mcpFile, 'claude');
  if (TARGETS.includes('agy')) readJsonCmd(path.join(GEMINI, 'config', 'mcp_config.json'), 'agy');
  if (TARGETS.includes('codex')) {
    const cmd = readTomlMcpCommand(readText(path.join(CODEX, 'config.toml')), 'poo');
    if (cmd) configPooEntries.push({ source: `codex:${path.join(CODEX, 'config.toml')}`, command: cmd });
  }

  const pooInfo = detectTranslocatedPoo({ homedir: HOMEDIR, configs: configPooEntries });
  const warnings = [];
  if (pooInfo.fixCommand) warnings.push(pooInfo.fixCommand);

  const pathPoo = which('poo');
  const pooBinFallback = pooInfo.applicationsAppExists
    ? pooInfo.applicationsBin
    : (pathPoo && !isTranslocatedPooPath(pathPoo) && !isTranslocatedPooPath(safeRealpath(pathPoo)) ? pathPoo : null);

  const applyJsonMcp = (obj, withType) => {
    for (const name of HERDR_SERVERS) {
      const spec = withType ? { type: 'stdio', ...BASE_SPECS[name] } : BASE_SPECS[name];
      if (!same(obj.mcpServers?.[name], spec)) setIn(obj, 'mcpServers', name, spec);
    }
    const existingPoo = obj.mcpServers?.poo;
    if (isObject(existingPoo)) {
      if (isTranslocatedPooPath(existingPoo.command) && pooInfo.applicationsAppExists) {
        setIn(obj, 'mcpServers', 'poo', { ...existingPoo, command: pooInfo.applicationsBin });
      }
    } else if (pooBinFallback) {
      const entry = withType
        ? { type: 'stdio', command: pooBinFallback, args: ['mcp'] }
        : { command: pooBinFallback, args: ['mcp'] };
      setIn(obj, 'mcpServers', 'poo', entry);
    }
  };

  const uninstallJsonMcp = (obj) => {
    for (const name of HERDR_SERVERS) dropIn(obj, 'mcpServers', name);
  };

  const HOOK_CMD = `HERDR_APP_HOME=${sq(appHome)} ${sq(NODE)} ${sq(preinvHookPath)}`;
  const AGY_HOOK_SPEC = { PreInvocation: [{ type: 'command', command: HOOK_CMD, timeout: 5 }] };

  const results = {};
  let exitCode = 0;

  for (const t of TARGETS) {
    try {
      if (t === 'claude') {
        if (ACTION === 'install') {
          results.claude = { mcp: applyEdit(CLAUDE.mcpFile, jsonEdit((o) => applyJsonMcp(o, true))) };
        } else if (ACTION === 'uninstall') {
          results.claude = { mcp: applyEdit(CLAUDE.mcpFile, jsonEdit(uninstallJsonMcp)) };
        } else {
          const obj = readJsonSafe(CLAUDE.mcpFile, {});
          results.claude = {
            file: CLAUDE.mcpFile,
            servers: serverPresence(obj?.mcpServers),
          };
        }
      } else if (t === 'codex') {
        const tomlFile = path.join(CODEX, 'config.toml');
        if (ACTION === 'install') {
          results.codex = {
            mcp: applyEdit(tomlFile, (cur) => {
              let next = cur ?? '';
              for (const name of HERDR_SERVERS) next = withTable(next, name, codexTable(name, { ...BASE_SPECS[name], ...(name === 'herdr-swarm' ? { env_vars: ['HC_TERMINAL_ID'] } : {}) })); // Codex passes on only what it is told to
              const existingPooCmd = readTomlMcpCommand(next, 'poo');
              if (existingPooCmd) {
                if (isTranslocatedPooPath(existingPooCmd) && pooInfo.applicationsAppExists) {
                  next = replaceTomlMcpCommand(next, 'poo', pooInfo.applicationsBin);
                }
              } else if (pooBinFallback) {
                next = withTable(next, 'poo', codexTable('poo', { command: pooBinFallback, args: ['mcp'] }));
              }
              return next === cur ? cur : next;
            }),
          };
        } else if (ACTION === 'uninstall') {
          results.codex = {
            mcp: applyEdit(tomlFile, (cur) => {
              if (cur === null) return null;
              let next = cur;
              for (const name of HERDR_SERVERS) next = withTable(next, name, null);
              return next;
            }),
          };
        } else {
          const text = readText(tomlFile) ?? '';
          const lines = text.split('\n');
          results.codex = {
            file: tomlFile,
            servers: Object.fromEntries([...HERDR_SERVERS, 'poo'].map((s) => [s, lines.some((l) => tableRe(s).test(l))])),
          };
        }
      } else if (t === 'agy') {
        const mcpFile = path.join(GEMINI, 'config', 'mcp_config.json');
        const hooksFile = path.join(GEMINI, 'config', 'hooks.json');
        if (ACTION === 'install') {
          results.agy = {
            mcp: applyEdit(mcpFile, jsonEdit((o) => applyJsonMcp(o, false))),
            hooks: applyEdit(hooksFile, jsonEdit((o) => {
              if (!same(o['herdr-mods-context'], AGY_HOOK_SPEC)) o['herdr-mods-context'] = AGY_HOOK_SPEC;
            })),
          };
        } else if (ACTION === 'uninstall') {
          results.agy = {
            mcp: applyEdit(mcpFile, jsonEdit(uninstallJsonMcp)),
            hooks: applyEdit(hooksFile, jsonEdit((o) => { delete o['herdr-mods-context']; })),
          };
        } else {
          const mcpObj = readJsonSafe(mcpFile, {});
          const hooksObj = readJsonSafe(hooksFile, {});
          results.agy = {
            mcpFile,
            hooksFile,
            servers: serverPresence(mcpObj?.mcpServers),
            preInvocationHook: Boolean(hooksObj?.['herdr-mods-context']?.PreInvocation?.length),
          };
        }
      }
    } catch (e) {
      results[t] = { failed: e.message };
      exitCode = 1;
    }
  }

  for (const w of warnings) console.error(`Warning: ${w}`);
  if (opts.json) {
    console.log(JSON.stringify({ action: ACTION, targets: TARGETS, results, poo: pooInfo, warnings }));
  } else {
    for (const [t, r] of Object.entries(results)) {
      if (r.failed) console.log(`${t}: failed (${r.failed})`);
      else if (ACTION === 'status') console.log(`${t}: ${JSON.stringify(r)}`);
      else console.log(`${t}: ${Object.entries(r).map(([k, v]) => `${k} ${v.status}`).join(', ')}`);
    }
  }
  process.exit(exitCode);
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
})();

if (isMain) runCli();
