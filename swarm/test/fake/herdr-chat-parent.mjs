// Stands in for the host of a chat: the process above everything that runs in it. What runs there gets no
// HC_TERMINAL_ID, as an MCP server under Codex. usage: herdr-chat-parent.mjs <command> [args]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const env = { ...process.env };
if (env.HOST_PIDS) fs.appendFileSync(env.HOST_PIDS, `${process.pid}\n`); // for a test with a chat inside a chat
delete env.HC_TERMINAL_ID;
spawn('/bin/sh', ['-c', '"$@"; exit $?', 'sh', ...process.argv.slice(2)], { env, stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 1));
