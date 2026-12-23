// Restart in place (protocol.md "v3.11"): this host's process becomes the installed host. Same pid, same terminal,
// so the agents this chat started keep their parent (hc ends them when the parent's program ends) and their reports
// still arrive. Only the chat's own agent starts again, on the same session.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { delimiter, dirname } from "node:path";
import { IS_WIN } from "./platform.ts";
import { readChatConfig } from "./settings.ts";
import type { Args } from "./args.ts";

/** Windows can't replace a running program; a release may run on a Node that can't (before 22.15). */
export const RESTARTS_IN_PLACE = !IS_WIN && typeof process.execve === "function";

export type Installed = { argv: string[]; env: Record<string, string>; build: string };

/** Flags of a first start only: the registry has the session since, and the chat its own model. */
const ONCE = new Set(["session", "after-pid", "model", "thinking", "provider"]);

/** Pure: the arguments the chat's next host starts with. `provider`: the chat's now; its arguments are `after`. */
export function serveArgs(a: Args, now: { chat: string; cwd: string; stateDir: string; appHome: string; provider: string; after: string[] }): string[] {
  const set: Record<string, string> = { chat: now.chat, cwd: now.cwd, "state-dir": now.stateDir, "app-home": now.appHome, provider: now.provider };
  const kept = [...a.flags].filter(([k]) => !ONCE.has(k) && !(k in set)).flatMap(([k, vs]) => vs.map((v) => `--${k}=${v}`));
  return ["serve", ...Object.entries(set).map(([k, v]) => `--${k}=${v}`), ...kept, ...(now.after.length ? ["--", ...now.after] : [])];
}

/**
 * The host the install names (config.json, never a client's word), started once as `build` to see that it runs:
 * after the swap there is no way back. Throws with the reason.
 */
export async function installedHost(appHome: string): Promise<Installed> {
  const cfg = readChatConfig(appHome);
  if (!cfg.host) throw new Error("the install names no host");
  const argv = /\.mjs$/.test(cfg.host) ? [cfg.node ?? process.execPath, cfg.host] : [cfg.host];
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  if (cfg.node) env.HERDR_CHAT_NODE = cfg.node;
  // The shim falls back to `node` on the PATH, which an app's terminal may lack.
  else env.PATH = [env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter);
  try {
    const { stdout } = await promisify(execFile)(argv[0]!, [...argv.slice(1), "build"], { env, timeout: 10_000 });
    const { build } = JSON.parse(stdout) as { build?: unknown };
    if (typeof build !== "string" || !build) throw new Error("it doesn't say its build");
    return { argv, env, build };
  } catch (e) {
    throw new Error(`the installed host doesn't start: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
  }
}

/** Replaces this process. Returns only by throwing. */
export function become(next: Installed, args: string[]): never {
  process.execve!(next.argv[0]!, [...next.argv, ...args], next.env);
  throw new Error("the program was not replaced");
}
