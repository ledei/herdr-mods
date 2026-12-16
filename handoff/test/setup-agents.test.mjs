import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { detectTranslocatedPoo } from '../bin/setup-agents.mjs';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const SETUP_BIN = path.join(REPO, 'handoff', 'bin', 'setup-agents.mjs');
const HOOK_BIN = path.join(REPO, 'handoff', 'bin', 'agy-preinvocation-hook.mjs');
const ATELIER_REG = path.join(REPO, 'atelier', 'bin', 'atelier-register.mjs');

function mkTmp(prefix = 'herdr-handoff-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runNode(script, args, { env = {}, input } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('refuses touching real ~/.claude, ~/.codex, ~/.gemini without --real', () => {
  for (const target of ['claude', 'codex', 'agy']) {
    const r = runNode(SETUP_BIN, ['install', '--only', target]);
    assert.equal(r.status, 2, `expected exit 2 for ${target}, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /Refusing to write to real agent configs without --real/);
  }

  const tmp = mkTmp();
  try {
    const ar = runNode(ATELIER_REG, ['install', '--only', 'agy', '--home', path.join(tmp, 'atelier')]);
    assert.equal(ar.status, 2);
    assert.match(ar.stderr, /Refusing to write to real agent configs without --real/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('install is idempotent, creates atomic backups, fixes translocated Poo, and --uninstall preserves existing hooks & MCPs', () => {
  const tmp = mkTmp();
  try {
    const appHome = path.join(tmp, 'herdr-app');
    const claudeDir = path.join(tmp, 'claude');
    const codexHome = path.join(tmp, 'codex');
    const geminiDir = path.join(tmp, 'gemini');
    const geminiCfg = path.join(geminiDir, 'config');
    const fakeAppsPoo = path.join(tmp, 'Applications', 'Poo.app');
    const fakePooBin = path.join(fakeAppsPoo, 'Contents', 'Resources', 'bin', 'poo');
    const translocatedPoo = '/private/var/folders/xk/abc/T/AppTranslocation/11111111-2222-3333-4444-555555555555/d/Poo.app/Contents/Resources/bin/poo';

    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(codexHome, { recursive: true });
    fs.mkdirSync(geminiCfg, { recursive: true });
    fs.mkdirSync(path.dirname(fakePooBin), { recursive: true });
    fs.writeFileSync(fakePooBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const existingMcp = {
      mcpServers: {
        pencil: { command: '/opt/pencil/mcp', args: ['--app', 'cursor'] },
        rea: { command: 'npx', args: ['-y', 'rea-agents@6.8.0', 'mcp'] },
        poo: { command: translocatedPoo, args: ['mcp'] },
      },
    };
    const existingHooks = {
      'nova-session-start': {
        SessionStart: [{ type: 'command', command: 'node /nova/session-start.mjs', timeout: 10 }],
      },
      'nova-prompt-context': {
        PreInvocation: [{ type: 'command', command: 'node /nova/prompt-context.mjs', timeout: 12 }],
      },
      revive: {
        SessionStart: [{ type: 'command', command: 'node /revive.mjs hook --agent agy', timeout: 30 }],
        Stop: [{ type: 'command', command: 'node /revive.mjs hook --agent agy', timeout: 30 }],
      },
    };
    const existingToml = 'model = "gpt-5.6-terra"\n\n[projects."/tmp/my-repo"]\ntrust_level = "trusted"\n';

    fs.writeFileSync(path.join(claudeDir, '.claude.json'), JSON.stringify(existingMcp, null, 2) + '\n');
    fs.writeFileSync(path.join(codexHome, 'config.toml'), existingToml);
    fs.writeFileSync(path.join(geminiCfg, 'mcp_config.json'), JSON.stringify(existingMcp, null, 2) + '\n');
    fs.writeFileSync(path.join(geminiCfg, 'hooks.json'), JSON.stringify(existingHooks, null, 2) + '\n');

    const commonArgs = [
      '--app-home', appHome,
      '--claude-dir', claudeDir,
      '--codex-home', codexHome,
      '--gemini-dir', geminiDir,
      '--json',
    ];
    const env = { HERDR_POO_APP: fakeAppsPoo, PATH: process.env.PATH };

    // 1st install
    const r1 = runNode(SETUP_BIN, ['install', ...commonArgs], { env });
    assert.equal(r1.status, 0, r1.stderr);
    const out1 = JSON.parse(r1.stdout);
    assert.deepEqual(out1.targets, ['claude', 'codex', 'agy']);
    assert.equal(out1.results.claude.mcp.status, 'updated');
    assert.ok(out1.results.claude.mcp.backup?.includes('.bak-herdr-handoff-'));
    assert.equal(out1.results.codex.mcp.status, 'updated');
    assert.equal(out1.results.agy.mcp.status, 'updated');
    assert.equal(out1.results.agy.hooks.status, 'updated');

    // Verify agy mcp_config.json
    const agyMcp = JSON.parse(fs.readFileSync(path.join(geminiCfg, 'mcp_config.json'), 'utf8'));
    assert.deepEqual(agyMcp.mcpServers.pencil, existingMcp.mcpServers.pencil);
    assert.deepEqual(agyMcp.mcpServers.rea, existingMcp.mcpServers.rea);
    assert.equal(agyMcp.mcpServers.poo.command, fakePooBin);
    assert.equal(agyMcp.mcpServers.atelier.env.ATELIER_HOME, path.join(appHome, 'data', 'atelier'));
    assert.equal(agyMcp.mcpServers['herdr-browser'].command, path.join(appHome, 'bin', 'herdr-browser'));
    assert.deepEqual(agyMcp.mcpServers['herdr-browser'].args, ['mcp']);
    assert.equal(agyMcp.mcpServers['herdr-simulator'].command, path.join(appHome, 'bin', 'herdr-simulator'));

    // Verify claude .claude.json
    const claudeMcp = JSON.parse(fs.readFileSync(path.join(claudeDir, '.claude.json'), 'utf8'));
    assert.equal(claudeMcp.mcpServers.atelier.type, 'stdio');
    assert.equal(claudeMcp.mcpServers['herdr-browser'].type, 'stdio');
    assert.equal(claudeMcp.mcpServers['herdr-simulator'].type, 'stdio');
    assert.equal(claudeMcp.mcpServers.poo.command, fakePooBin);
    assert.deepEqual(claudeMcp.mcpServers.pencil, existingMcp.mcpServers.pencil);

    // Verify codex config.toml
    const codexToml = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8');
    assert.match(codexToml, /\[projects\."\/tmp\/my-repo"\]/);
    assert.match(codexToml, /\[mcp_servers\.atelier\]/);
    assert.match(codexToml, /\[mcp_servers\.herdr-browser\]/);
    assert.match(codexToml, /\[mcp_servers\.herdr-simulator\]/);
    assert.match(codexToml, /\[mcp_servers\.poo\]/);

    // Verify agy hooks.json preserved nova-* & revive and added herdr-mods-context
    const agyHooks = JSON.parse(fs.readFileSync(path.join(geminiCfg, 'hooks.json'), 'utf8'));
    assert.deepEqual(agyHooks['nova-session-start'], existingHooks['nova-session-start']);
    assert.deepEqual(agyHooks['nova-prompt-context'], existingHooks['nova-prompt-context']);
    assert.deepEqual(agyHooks.revive, existingHooks.revive);
    assert.equal(agyHooks['herdr-mods-context'].PreInvocation.length, 1);
    assert.match(agyHooks['herdr-mods-context'].PreInvocation[0].command, /agy-preinvocation-hook\.mjs/);

    // 2nd install: must be 100% idempotent (ready, no new backups, zero duplicate entries)
    const r2 = runNode(SETUP_BIN, ['install', ...commonArgs], { env });
    assert.equal(r2.status, 0, r2.stderr);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.results.claude.mcp.status, 'ready');
    assert.equal(out2.results.claude.mcp.backup, null);
    assert.equal(out2.results.codex.mcp.status, 'ready');
    assert.equal(out2.results.agy.mcp.status, 'ready');
    assert.equal(out2.results.agy.hooks.status, 'ready');
    assert.equal(fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8'), codexToml);

    // status check
    const rs = runNode(SETUP_BIN, ['status', ...commonArgs], { env });
    assert.equal(rs.status, 0);
    const statusOut = JSON.parse(rs.stdout);
    assert.equal(statusOut.results.agy.preInvocationHook, true);
    assert.equal(statusOut.results.agy.servers.atelier, true);
    assert.equal(statusOut.results.codex.servers['herdr-browser'], true);

    // --uninstall: removes only herdr-mods entries, preserves pencil, rea, poo, nova-*, revive
    const ru = runNode(SETUP_BIN, ['--uninstall', ...commonArgs], { env });
    assert.equal(ru.status, 0, ru.stderr);

    const claudeAfter = JSON.parse(fs.readFileSync(path.join(claudeDir, '.claude.json'), 'utf8'));
    assert.deepEqual(Object.keys(claudeAfter.mcpServers).sort(), ['pencil', 'poo', 'rea']);

    const agyMcpAfter = JSON.parse(fs.readFileSync(path.join(geminiCfg, 'mcp_config.json'), 'utf8'));
    assert.deepEqual(Object.keys(agyMcpAfter.mcpServers).sort(), ['pencil', 'poo', 'rea']);

    const agyHooksAfter = JSON.parse(fs.readFileSync(path.join(geminiCfg, 'hooks.json'), 'utf8'));
    assert.deepEqual(agyHooksAfter, existingHooks);

    const codexAfter = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8');
    assert.doesNotMatch(codexAfter, /mcp_servers\.atelier/);
    assert.doesNotMatch(codexAfter, /mcp_servers\.herdr-browser/);
    assert.doesNotMatch(codexAfter, /mcp_servers\.herdr-simulator/);
    assert.match(codexAfter, /\[projects\."\/tmp\/my-repo"\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detectTranslocatedPoo reports exact fix when /Applications/Poo.app is absent and ~/Downloads/Poo.app exists', () => {
  const tmp = mkTmp();
  try {
    const appsPoo = path.join(tmp, 'Applications', 'Poo.app');
    const dlPoo = path.join(tmp, 'Downloads', 'Poo.app');
    fs.mkdirSync(dlPoo, { recursive: true });
    const translocated = '/private/var/folders/xk/abc/T/AppTranslocation/DEAD-BEEF/d/Poo.app/Contents/Resources/bin/poo';

    const info = detectTranslocatedPoo({
      applicationsApp: appsPoo,
      downloadsApp: dlPoo,
      whichPoo: null,
      configs: [{ source: 'agy:mcp_config.json', command: translocated }],
    });
    assert.equal(info.translocated, true);
    assert.equal(info.applicationsAppExists, false);
    assert.equal(info.downloadsAppExists, true);
    assert.ok(info.fixCommand?.includes(dlPoo));
    assert.ok(info.fixCommand?.includes(appsPoo));

    // CLI install reports fix in --json and stderr without breaking existing poo entry
    const geminiDir = path.join(tmp, 'gemini');
    const geminiCfg = path.join(geminiDir, 'config');
    fs.mkdirSync(geminiCfg, { recursive: true });
    fs.writeFileSync(
      path.join(geminiCfg, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { poo: { command: translocated, args: ['mcp'] } } }, null, 2) + '\n',
    );
    const res = runNode(
      SETUP_BIN,
      ['install', '--only', 'agy', '--app-home', path.join(tmp, 'app'), '--gemini-dir', geminiDir, '--json'],
      { env: { HERDR_POO_APP: appsPoo, HERDR_POO_DOWNLOADS_APP: dlPoo, PATH: '/usr/bin:/bin' } },
    );
    assert.equal(res.status, 0);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.poo.translocated, true);
    assert.ok(parsed.warnings.length >= 1);
    assert.match(res.stderr, /Poo\.app/);
    const after = JSON.parse(fs.readFileSync(path.join(geminiCfg, 'mcp_config.json'), 'utf8'));
    assert.equal(after.mcpServers.poo.command, translocated);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('atelier-register supports agy target (install, idempotent, uninstall)', () => {
  const tmp = mkTmp();
  try {
    const home = path.join(tmp, 'atelier-home');
    const geminiDir = path.join(tmp, 'gemini');
    const mcpFile = path.join(geminiDir, 'config', 'mcp_config.json');
    fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { pencil: { command: 'p', args: [] } } }, null, 2) + '\n');

    const r1 = runNode(ATELIER_REG, ['install', '--only', 'agy', '--home', home, '--gemini-dir', geminiDir, '--json']);
    assert.equal(r1.status, 0, r1.stderr);
    assert.deepEqual(JSON.parse(r1.stdout), { agy: { mcp: 'added' } });

    const installed = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
    assert.equal(installed.mcpServers.pencil.command, 'p');
    assert.equal(installed.mcpServers.atelier.env.ATELIER_HOME, home);

    const r2 = runNode(ATELIER_REG, ['install', '--only', 'agy', '--home', home, '--gemini-dir', geminiDir, '--json']);
    assert.equal(r2.status, 0);
    assert.deepEqual(JSON.parse(r2.stdout), { agy: { mcp: 'ready' } });

    const ru = runNode(ATELIER_REG, ['uninstall', '--only', 'agy', '--home', home, '--gemini-dir', geminiDir, '--json']);
    assert.equal(ru.status, 0);
    assert.deepEqual(JSON.parse(ru.stdout), { agy: { mcp: 'restored' } });
    const restored = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
    assert.deepEqual(restored, { mcpServers: { pencil: { command: 'p', args: [] } } });

    // Default targets include agy when --gemini-dir is provided without --only
    const rAll = runNode(ATELIER_REG, [
      'install',
      '--home', home,
      '--claude-dir', path.join(tmp, 'claude'),
      '--codex-home', path.join(tmp, 'codex'),
      '--opencode-dir', path.join(tmp, 'opencode'),
      '--gemini-dir', geminiDir,
      '--no-ollama',
      '--json',
    ]);
    assert.equal(rAll.status, 0, rAll.stderr);
    const allOut = JSON.parse(rAll.stdout);
    assert.equal(allOut.agy.mcp, 'added');
    assert.equal(allOut.claude.mcp, 'added');
    assert.equal(allOut.codex.mcp, 'added');
    assert.equal(allOut.opencode.config, 'added');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy-preinvocation-hook runs once per turn on invocationNum === 0, skips > 0 & symlink dupes, and respects timeout', () => {
  const tmp = mkTmp();
  try {
    const stateDir = path.join(tmp, 'state');
    const browserBin = path.join(tmp, 'fake-herdr-browser');
    const atelierHook = path.join(tmp, 'fake-atelier-hook.mjs');
    const logFile = path.join(tmp, 'invocations.log');

    fs.writeFileSync(
      browserBin,
      `#!/bin/sh\necho "browser" >> "${logFile}"\necho '<browser-view-context>{"url":"http://localhost:3000"}</browser-view-context>'\n`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      atelierHook,
      `import fs from 'node:fs';
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync(${JSON.stringify(logFile)}, 'atelier:' + JSON.stringify(input) + '\\n');
process.stdout.write('<atelier-view-context canvas="demo">{"page":"main"}</atelier-view-context>\\n');
`,
    );

    const env = {
      HERDR_HANDOFF_STATE_DIR: stateDir,
      HERDR_BROWSER_BIN: browserBin,
      ATELIER_HOOK_PATH: atelierHook,
    };

    // 1. invocationNum !== 0 -> immediately {} and does NOT run children
    const nonZero = runNode(HOOK_BIN, [], {
      env,
      input: JSON.stringify({ conversationId: 'conv-1', invocationNum: 1, initialNumSteps: 2, cwd: tmp, lastUserInput: 'hi' }),
    });
    assert.equal(nonZero.status, 0);
    assert.deepEqual(JSON.parse(nonZero.stdout), {});
    assert.equal(fs.existsSync(logFile), false);

    // 2. invocationNum === 0 -> injects combined context & passes UserPromptSubmit shape
    const first = runNode(HOOK_BIN, [], {
      env,
      input: JSON.stringify({ conversationId: 'conv-1', invocationNum: 0, initialNumSteps: 0, cwd: tmp, lastUserInput: 'check UI' }),
    });
    assert.equal(first.status, 0);
    const firstJson = JSON.parse(first.stdout);
    assert.equal(firstJson.terminationBehavior, '');
    assert.equal(firstJson.injectSteps.length, 1);
    const msg = firstJson.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg, /<browser-view-context>/);
    assert.match(msg, /<atelier-view-context canvas="demo">/);

    const logLines = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(logLines.length, 2);
    const atelierPayload = JSON.parse(logLines.find((l) => l.startsWith('atelier:')).slice('atelier:'.length));
    assert.equal(atelierPayload.prompt, 'check UI');
    assert.equal(atelierPayload.cwd, tmp);
    assert.equal(atelierPayload.session_id, 'conv-1');

    // 3. Symlink duplicate firing (same conversationId, invocationNum 0, initialNumSteps 0, lastUserInput, different cwd) -> {}
    const dupe = runNode(HOOK_BIN, [], {
      env,
      input: JSON.stringify({ conversationId: 'conv-1', invocationNum: 0, initialNumSteps: 0, cwd: path.join(tmp, 'symlink-cwd'), lastUserInput: 'check UI' }),
    });
    assert.equal(dupe.status, 0);
    assert.deepEqual(JSON.parse(dupe.stdout), {});
    assert.equal(fs.readFileSync(logFile, 'utf8').trim().split('\n').length, 2);

    // 4. Next turn (initialNumSteps changed) -> runs again
    const nextTurn = runNode(HOOK_BIN, [], {
      env,
      input: JSON.stringify({ conversationId: 'conv-1', invocationNum: 0, initialNumSteps: 5, cwd: tmp, lastUserInput: 'check UI' }),
    });
    assert.equal(nextTurn.status, 0);
    assert.equal(JSON.parse(nextTurn.stdout).injectSteps.length, 1);

    // 5. Empty outputs -> {}
    fs.writeFileSync(browserBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(atelierHook, 'process.exit(0);\n');
    const emptyOut = runNode(HOOK_BIN, [], {
      env,
      input: JSON.stringify({ conversationId: 'conv-2', invocationNum: 0, initialNumSteps: 0, cwd: tmp, lastUserInput: 'x' }),
    });
    assert.equal(emptyOut.status, 0);
    assert.deepEqual(JSON.parse(emptyOut.stdout), {});

    // 6. Slow child > 220ms -> fails open with {}
    fs.writeFileSync(browserBin, '#!/bin/sh\nsleep 1\n', { mode: 0o755 });
    fs.writeFileSync(atelierHook, 'setTimeout(() => {}, 1000);\n');
    const t0 = Date.now();
    const timedOut = runNode(HOOK_BIN, [], {
      env,
      input: JSON.stringify({ conversationId: 'conv-3', invocationNum: 0, initialNumSteps: 0, cwd: tmp, lastUserInput: 'slow' }),
    });
    const elapsed = Date.now() - t0;
    assert.equal(timedOut.status, 0);
    assert.deepEqual(JSON.parse(timedOut.stdout), {});
    assert.ok(elapsed < 600, `expected fast timeout fail-open, took ${elapsed}ms`);

    // 7. Malformed JSON -> fails open with {}
    const bad = runNode(HOOK_BIN, [], { env, input: '{bad json' });
    assert.equal(bad.status, 0);
    assert.deepEqual(JSON.parse(bad.stdout), {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
