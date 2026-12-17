// Codex-only ambient hook runner (~200 ms budget): runs installed herdr-browser
// and atelier hooks on Codex prompt sends and returns non-empty view-context
// blocks for tail injection without touching visible timeline bubbles.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_BUDGET_MS = 200;

function defaultBudgetMs(): number {
  const n = Number(process.env.HERDR_CHAT_HOOK_BUDGET_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BUDGET_MS;
}

function extractQuotedScript(cmd: string, suffix: string): string | null {
  const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`['"]([^'"]*${escaped})['"]|(\\S*${escaped})`).exec(cmd);
  const found = m?.[1] ?? m?.[2] ?? null;
  return found && existsSync(found) ? found : null;
}

/** Finds an installed `atelier-hook.mjs`, if any. */
export function resolveAtelierHook(appHome: string): string | null {
  const override = process.env.HERDR_CHAT_ATELIER_HOOK;
  if (override && existsSync(override)) return override;
  for (const candidate of [
    join(appHome, "bin", "atelier-hook.mjs"),
    join(appHome, "mods", "atelier", "bin", "atelier-hook.mjs"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  // Check Claude settings if atelier-register wired the hook there.
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  try {
    const raw = JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8")) as Record<string, unknown>;
    const groups = (raw?.hooks as Record<string, unknown> | undefined)?.UserPromptSubmit;
    if (!Array.isArray(groups)) return null;
    for (const g of groups) {
      const list = (g as { hooks?: unknown[] })?.hooks;
      if (!Array.isArray(list)) continue;
      for (const h of list) {
        const cmd = (h as { command?: unknown })?.command;
        if (typeof cmd !== "string" || !cmd.includes("atelier-hook.mjs")) continue;
        const p = extractQuotedScript(cmd, "atelier-hook.mjs");
        if (p) return p;
      }
    }
  } catch {}
  return null;
}

function runHookProcess(
  command: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; stdin?: string; budgetMs: number },
): Promise<string> {
  return new Promise((resolve) => {
    let settled = false;
    let out = "";
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: [opts.stdin !== undefined ? "pipe" : "ignore", "pipe", "ignore"],
    });
    const finish = (text: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(text.trim());
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      finish("");
    }, opts.budgetMs);
    timer.unref?.();
    child.stdout?.on("data", (d: Buffer) => {
      if (out.length < 16_384) out += d.toString("utf8");
    });
    child.on("error", () => finish(""));
    child.on("close", (code) => finish(code === 0 ? out : ""));
    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin);
    }
  });
}

export type CodexHooksInput = {
  appHome?: string | null;
  cwd: string;
  terminal?: string | null;
  sessionId?: string | null;
  chatId: string;
  prompt: string;
  budgetMs?: number;
};

/**
 * Runs `<appHome>/bin/herdr-browser hook` and installed `atelier-hook.mjs` within
 * ~200 ms for Codex turns. Returns joined non-empty context blocks, or null.
 */
export async function runCodexHooks(opts: CodexHooksInput): Promise<string | null> {
  const appHome = opts.appHome || process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
  const budgetMs = opts.budgetMs ?? defaultBudgetMs();
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HERDR_APP_HOME: appHome,
    ...(opts.terminal ? { HC_TERMINAL_ID: opts.terminal } : {}),
  };

  const tasks: Promise<string>[] = [];

  const browserBin = process.env.HERDR_CHAT_BROWSER_HOOK || join(appHome, "bin", "herdr-browser");
  if (existsSync(browserBin)) {
    tasks.push(runHookProcess(browserBin, ["hook"], { cwd: opts.cwd, env: baseEnv, budgetMs }));
  }

  const atelierHook = resolveAtelierHook(appHome);
  if (atelierHook) {
    const atelierEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      ATELIER_HOME: process.env.ATELIER_HOME || join(appHome, "data", "atelier"),
    };
    const payload = JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      cwd: opts.cwd,
      session_id: opts.sessionId ?? opts.chatId,
      prompt: opts.prompt,
    }) + "\n";
    tasks.push(runHookProcess(process.execPath, [atelierHook], { cwd: opts.cwd, env: atelierEnv, stdin: payload, budgetMs }));
  }

  if (!tasks.length) return null;
  const results = (await Promise.all(tasks)).filter(Boolean);
  return results.length ? results.join("\n") : null;
}
