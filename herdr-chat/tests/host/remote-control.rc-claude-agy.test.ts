// Remote Control is interactive-only in Claude Code and Antigravity, so the chat offers it through their TUI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { builtins } from "../../host/commands.ts";
import { AcpAdapter } from "../../host/providers/acp/adapter.ts";
import { AGY_PROFILE } from "../../host/providers/agy/profile.ts";

const ctxOf = (a: any) => ({
  name: a.name,
  capabilities: a.capabilities,
  utility: () => null,
  tuiCommands: a.tuiCommands(),
  tuiInput: (n: string) => a.tuiInput?.(n) ?? null,
});

test("agy lists /remote-control as a TUI command that types /remote-control", () => {
  const a = new AcpAdapter({ cwd: process.cwd(), command: "agy" } as any, AGY_PROFILE);
  assert.deepEqual(a.tuiCommands().map((c) => c.name), ["remote-control"]);
  const cmd = builtins(ctxOf(a)).find((c) => c.name === "remote-control");
  assert.ok(cmd, "in the slash menu");
  assert.equal((cmd as any).input, "/remote-control");
});

test("omp offers /rc and /remote-control and types /collab", async () => {
  const { OMP_PROFILE } = await import("../../host/providers/omp/profile.ts");
  const a = new AcpAdapter({ cwd: process.cwd(), command: "omp" } as any, OMP_PROFILE);
  assert.deepEqual(a.tuiCommands().map((c) => c.name), ["rc", "remote-control"]);
  for (const n of ["rc", "remote-control"]) {
    const cmd = builtins(ctxOf(a)).find((c) => c.name === n);
    assert.equal((cmd as any)?.input, "/collab");
  }
});

test("claude runs /rc and /remote-control in the chat, not in the TUI", async () => {
  const { ClaudeAdapter } = await import("../../host/providers/claude/adapter.ts");
  const a = new ClaudeAdapter({ cwd: process.cwd(), args: [] } as any);
  assert.deepEqual(a.tuiCommands().map((c) => c.name).filter((n) => n === "rc" || n === "remote-control"), []);
  for (const n of ["rc", "remote-control"]) {
    const cmd = builtins({ ...ctxOf(a), remoteControl: true }).find((c) => c.name === n);
    assert.equal(cmd?.handler, "host", n);
    assert.equal((cmd as any).input, undefined);
  }
});

test("claude remoteControl sends the remote_control request and keeps the link", async () => {
  const { ClaudeAdapter } = await import("../../host/providers/claude/adapter.ts");
  const a: any = new ClaudeAdapter({ cwd: process.cwd(), args: [] } as any);
  const sent: any[] = [];
  a.require = () => ({ control: async (req: any) => { sent.push(req); return req.enabled ? { session_url: "https://claude.ai/code/session_x" } : {}; } });
  assert.deepEqual(await a.remoteControl(), { active: true, url: "https://claude.ai/code/session_x" });
  assert.deepEqual(await a.remoteControl(true), { active: true, url: "https://claude.ai/code/session_x" });
  assert.equal(sent.length, 1);
  assert.deepEqual(await a.remoteControl(), { active: false, url: null });
  assert.deepEqual(sent.map((r) => r.enabled), [true, false]);
});
