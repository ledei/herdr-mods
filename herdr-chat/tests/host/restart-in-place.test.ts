// "restart": the host becomes the installed one in the same process, so nothing that watches it (its terminal, the
// agents started from it) sees it end. The conversation stays, and what is typed meanwhile arrives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost, idle, sleep, HOST_ENTRY, HOST_NODE } from "./harness.ts";
import { parseArgs } from "../../host/args.ts";
import { serveArgs } from "../../host/restart.ts";

const skip = process.platform === "win32" || typeof process.execve !== "function" ? "no execve here" : false;

/** An install whose host is `script`; {home, starts: what it was started with}. */
function install(script?: string) {
  const home = mkdtempSync(join(tmpdir(), "restart-home-"));
  const host = join(home, "herdr-chat-host");
  const log = join(home, "starts");
  writeFileSync(log, "");
  writeFileSync(host, script ?? `#!/bin/sh\necho "$1" >> '${log}'\nexec '${HOST_NODE}' '${HOST_ENTRY}' "$@"\n`);
  chmodSync(host, 0o755);
  mkdirSync(join(home, "mods", "chat"), { recursive: true });
  writeFileSync(join(home, "mods", "chat", "config.json"), JSON.stringify({ host, node: HOST_NODE }));
  return { home, starts: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
}
const welcome = (c: any) => c.records.find((r: any) => r.t === "welcome").host;
const scenario = { prompts: [{ match: "slow", steps: [{ assistant: { text: "one two three four five six seven", chunk: 2, every: 300 } }] }, { match: ".", steps: [{ assistant: { text: "answered" } }] }] };

test("restart: the installed host takes over in the same process, with the conversation and what was typed meanwhile", { skip }, async () => {
  const { home, starts } = install();
  const h = await startHost({ name: "restart-in-place", scenario, hostArgs: ["--app-home", home] });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "first" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant"), 10_000, "answered");
    const before = { host: welcome(c), token: h.registry!.token, session: h.registry!.sessionFile };
    assert.equal(before.host.restarts, true);
    await c.req("restart");
    h.writeStdin("typed meanwhile\r");
    for (let i = 0; i < 200 && (h.registry?.token === before.token || !h.registry?.port); i++) await sleep(50);
    const c2 = await h.connect();
    assert.equal(h.exitCode, null, "the process never ended");
    assert.equal(welcome(c2).pid, before.host.pid);
    assert.ok(welcome(c2).startedAt > before.host.startedAt, "a new start");
    assert.equal(h.registry!.sessionFile, before.session);
    assert.deepEqual(starts(), ["build", "serve"], "tried first, then started");
    await c2.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "user" && /typed meanwhile/.test(i.text)), 15_000, "typed text");
    assert.ok(c2.items.some((i) => i.kind === "user" && i.text === "first"), "the conversation stays");
    h.client = c2;
    h.artifact("restart-in-place");
    // And again: the new host can do the same.
    const start = welcome(c2).startedAt;
    const token = h.registry!.token;
    await c2.req("restart");
    for (let i = 0; i < 200 && (h.registry?.token === token || !h.registry?.port); i++) await sleep(50);
    assert.ok(welcome(await h.connect()).startedAt > start);
  } finally {
    await h.stop();
  }
});

test("restart: refused while the agent works, and when the installed host doesn't run; the host goes on", { skip }, async () => {
  const { home } = install("#!/bin/sh\necho broken >&2\nexit 1\n");
  const h = await startHost({ name: "restart-refused", scenario, speed: 1, hostArgs: ["--app-home", home] });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await assert.rejects(c.req("restart"), /doesn't start/);
    await c.req("send", { text: "slow" });
    await c.waitFor((x) => x.state!.phase !== "idle", 5000, "working");
    await assert.rejects(c.req("restart"), /not done/);
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && /seven/.test(i.text)), 15_000, "the answer still ends");
    h.artifact("restart-refused");
  } finally {
    await h.stop();
  }
});

test("restart: the next host's arguments keep the chat's, without those of a first start", () => {
  const a = parseArgs(["serve", "--chat", "c", "--cwd", "/w", "--state-dir", "/s", "--provider", "pi", "--pi", "/bin/pi", "--session", "/old", "--after-pid", "7", "--model", "a/b", "--thinking", "high", "--", "--x"]);
  const now = { chat: "c", cwd: "/w", stateDir: "/s", appHome: "/h", provider: "claude", after: ["-v"] };
  assert.deepEqual(serveArgs(a, now), ["serve", "--chat=c", "--cwd=/w", "--state-dir=/s", "--app-home=/h", "--provider=claude", "--pi=/bin/pi", "--", "-v"]);
});
