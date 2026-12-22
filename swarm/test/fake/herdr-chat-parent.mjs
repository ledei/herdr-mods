// Stands in for the host of a chat: the process above everything that runs in it. What runs there gets no
// HC_TERMINAL_ID, as an MCP server under Codex. usage: herdr-chat-parent.mjs <command> [args]
import { spawn } from 'node:child_process';
const env = { ...process.env };
delete env.HC_TERMINAL_ID;
spawn('/bin/sh', ['-c', '"$@"; exit $?', 'sh', ...process.argv.slice(2)], { env, stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 1));
