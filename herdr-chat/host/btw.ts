// Ephemeral `/btw` side-question helper: answers a quick question against a
// bounded, secret-redacted snapshot of the live session using an isolated
// one-shot CLI call so the main turn isn't interrupted and context stays clean.
import { spawnResolved } from "./process.ts";
import { redactSecrets, type AgySwarmState } from "./checkpoint.ts";
import { typedText } from "./skill.ts";
import type { Item, Plan } from "./timeline.ts";

const MAX_PROMPT_CHARS = 6144;
const MAX_OUTPUT_BYTES = 128 * 1024;

export type BtwContext = {
  question: string;
  provider: string;
  phase: string;
  cwd: string;
  sessionName?: string | null;
  model?: { provider: string; id: string; name: string } | null;
  plan?: Plan | null;
  items: Item[];
  swarm?: AgySwarmState | null;
};

export type BtwQueryRequest = {
  provider: string;
  command: string;
  cwd: string;
  modelId?: string | null;
  prompt: string;
  timeoutMs?: number;
};

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + "…";
}

function summarizeItem(it: Item): string | null {
  switch (it.kind) {
    case "user": {
      const who = it.from ? ` [${it.from}]` : "";
      return `User${who}: ${clip(redactSecrets(typedText(it.text, it.skills)), 380)}`;
    }
    case "assistant":
      return it.text?.trim() ? `Assistant: ${clip(redactSecrets(it.text), 400)}` : null;
    case "tool": {
      const out = it.output ? ` → ${clip(redactSecrets(it.output), 160)}` : "";
      return `Tool (${it.status}): ${clip(redactSecrets(it.title || it.name), 160)}${out}`;
    }
    case "plan": {
      const steps = it.steps.map((s) => `${s.status === "completed" ? "[x]" : s.status === "in_progress" ? "[~]" : "[ ]"} ${clip(s.text, 80)}`);
      return `Subagent plan: ${steps.join("; ")}`;
    }
    default:
      return null;
  }
}

export function buildBtwPrompt(ctx: BtwContext): string {
  const lines: string[] = [
    "Answer the user's brief /btw side question using ONLY the live session snapshot below.",
    "Do not run tools, do not edit files, and do not continue the main task.",
    "Keep your answer direct and concise (1 to 4 sentences or brief bullets).",
    "",
    `Provider: ${ctx.provider} | Phase: ${ctx.phase} | CWD: ${redactSecrets(ctx.cwd)}`,
  ];
  if (ctx.sessionName) lines.push(`Session: ${clip(redactSecrets(ctx.sessionName), 120)}`);
  if (ctx.model) lines.push(`Model: ${ctx.model.provider}/${ctx.model.id}`);

  // Live activity right now (streaming items & active tools)
  const activeLines: string[] = [];
  for (const it of ctx.items.slice(-24)) {
    if (it.kind === "thinking" && it.streaming) {
      activeLines.push(`- Thinking live: ${clip(redactSecrets(it.text || "(reasoning)"), 240)}`);
    } else if (it.kind === "assistant" && it.streaming && it.text) {
      activeLines.push(`- Writing live: ${clip(redactSecrets(it.text.slice(-260)), 260)}`);
    } else if (it.kind === "tool" && (it.status === "running" || it.status === "pending")) {
      activeLines.push(`- Tool ${it.status}: ${clip(redactSecrets(it.title || it.name), 200)}`);
    }
  }
  if (activeLines.length) {
    lines.push("", "Active right now:", ...activeLines.slice(-8));
  }

  if (ctx.plan?.steps?.length) {
    lines.push("", "Current plan:");
    for (const st of ctx.plan.steps.slice(0, 12)) {
      const mark = st.status === "completed" ? "[x]" : st.status === "in_progress" ? "[~]" : "[ ]";
      lines.push(`- ${mark} ${clip(redactSecrets(st.text), 140)}`);
    }
  }

  if (ctx.swarm) {
    lines.push("", `Swarm: ${clip(redactSecrets(ctx.swarm.title || "active"), 120)} (${ctx.swarm.activeCount} active / ${ctx.swarm.totalCount} total)`);
    if (ctx.swarm.roster.length) {
      lines.push("Roster: " + ctx.swarm.roster.slice(0, 16).map((r) => `${r.name} (${r.role}: ${r.phase})`).join(", "));
    }
    const posts = ctx.swarm.boardRecent.slice(-5);
    if (posts.length) {
      lines.push("Recent swarm board posts:");
      for (const p of posts) {
        lines.push(`- #${p.seq} ${p.agent}: ${clip(p.text, 180)}`);
      }
    }
  }

  const turns = ctx.items
    .filter((it) => it.kind === "user" || it.kind === "assistant" || it.kind === "tool")
    .slice(-8)
    .map(summarizeItem)
    .filter((x): x is string => Boolean(x));
  if (turns.length) {
    lines.push("", "Recent timeline:", ...turns);
  }

  const footer = `\nSide question: ${redactSecrets(ctx.question.trim())}`;
  const bodyBudget = Math.max(400, MAX_PROMPT_CHARS - footer.length);
  let body = lines.join("\n");
  if (body.length > bodyBudget) body = body.slice(0, bodyBudget - 2).trimEnd() + "\n…";
  return `${body}${footer}`;
}

export function btwCommandSpec(
  provider: string,
  command: string,
  modelId: string | null | undefined,
  prompt: string,
): { command: string; args: string[]; stdin: string | null } {
  const model = modelId ? String(modelId).trim() : "";
  switch (provider) {
    case "agy":
      return {
        command,
        args: [
          "-p", prompt,
          "--disable-slash-commands",
          "--output-format", "text",
          "--print-timeout", "60s",
          ...(model ? ["--model", model] : []),
        ],
        stdin: null,
      };
    case "claude":
      return {
        command,
        args: [
          "-p",
          "--no-session-persistence",
          "--tools", "",
          "--output-format", "text",
          ...(model ? ["--model", model] : []),
        ],
        stdin: prompt,
      };
    case "codex":
      return {
        command,
        args: [
          "exec",
          "--ephemeral",
          "--sandbox", "read-only",
          "--skip-git-repo-check",
          "--color", "never",
          ...(model ? ["-m", model] : []),
          "-",
        ],
        stdin: prompt,
      };
    case "pi":
      return {
        command,
        args: [
          "-p",
          "--no-session",
          ...(model ? ["--model", model] : []),
        ],
        stdin: prompt,
      };
    default:
      throw new Error(`Side questions (/btw) aren't supported for ${provider} yet.`);
  }
}

export function runBtwQuery(req: BtwQueryRequest): Promise<string> {
  const spec = btwCommandSpec(req.provider, req.command, req.modelId, req.prompt);
  const timeoutMs = req.timeoutMs ?? 60_000;
  return new Promise((resolve, reject) => {
    const child = spawnResolved(spec.command, spec.args, {
      cwd: req.cwd,
      stdio: [spec.stdin !== null ? "pipe" : "ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (err: Error | null, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value ?? "");
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      done(new Error(`/btw timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += String(chunk).slice(0, MAX_OUTPUT_BYTES - stdout.length);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += String(chunk).slice(0, MAX_OUTPUT_BYTES - stderr.length);
    });
    child.on("error", (e) => done(e instanceof Error ? e : new Error(String(e))));
    child.on("close", (code) => {
      const out = stdout.trim();
      const err = stderr.trim();
      if (code === 0 && out) return done(null, out);
      if (code === 0) return done(new Error(err || "Empty /btw response"));
      done(new Error(err || `${spec.command} exited with code ${code ?? "?"}`));
    });
    if (spec.stdin !== null && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(spec.stdin);
    }
  });
}

export function formatBtwCard(question: string, answer: string | null, error?: string | null): string {
  const q = String(question ?? "").trim();
  if (error) return `**${q}**\n\n> Could not answer: ${error}`;
  if (answer === null) return `**${q}**\n\n_Answering side question…_`;
  return `**${q}**\n\n${answer}`;
}
