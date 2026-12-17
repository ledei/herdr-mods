#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { defaultAppHome, linkPr, listLinks, resolveActiveSession, unlinkPr } from "./lib/store.mjs";
import { getProvider, parsePrRef, PrsError } from "./lib/provider.mjs";
import { startMcpServer } from "./lib/mcp.mjs";

const VALUE_FLAGS = new Set([
  "session",
  "scope",
  "state",
  "query",
  "cwd",
  "repo",
  "limit",
  "body",
  "thread",
  "method",
  "head-oid",
  "subject",
  "reviewer",
  "app-home",
]);

const HELP = `herdr-prs — GitHub pull request CLI and MCP server for Herdr

Usage:
  herdr-prs mcp                                          Start stdio JSON-RPC MCP server
  herdr-prs list [--session <key>] [--json]              List PRs linked to a session
  herdr-prs link <ref> [--session <key>] [--json]        Link a PR (<owner>/<repo>#<n> or URL)
  herdr-prs unlink <ref> [--session <key>] [--json]      Unlink a PR from a session
  herdr-prs status [--session <key>] [--json]            Fetch summaries for linked PRs
  herdr-prs detail <ref> [--json]                        Fetch full PR details
  herdr-prs browse [--scope my|involved|repo] [--state open|draft|merged|closed|all]
                   [--query <q>] [--cwd <dir>] [--limit <n>] [--json]
  herdr-prs detect [--cwd <dir>] [--json]                Detect PRs for the active git branch
  herdr-prs comment <ref> --body <text> [--json]         Post a top-level PR comment
  herdr-prs reply <ref> --thread <id> --body <text> [--json]
  herdr-prs resolve <ref> --thread <id> [--json]         Resolve a review thread
  herdr-prs unresolve <ref> --thread <id> [--json]       Unresolve a review thread
  herdr-prs merge <ref> --method merge|squash|rebase --head-oid <sha>
                  [--subject <s>] [--body <b>] [--json]
  herdr-prs auto-merge <ref> --method merge|squash|rebase [--head-oid <sha>]
                       [--subject <s>] [--body <b>] [--json]
  herdr-prs cancel-auto-merge <ref> [--json]             Disable auto-merge on a PR
  herdr-prs close <ref> [--json]                         Close a PR
  herdr-prs reopen <ref> [--json]                        Reopen a PR
  herdr-prs request-review <ref> --reviewer <login> [--json]
`;

export function parseArgs(argv) {
  const positional = [];
  const flags = { json: false, help: false };
  let stopFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (stopFlags) {
      positional.push(arg);
      continue;
    }
    if (arg === "--") {
      stopFlags = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
      continue;
    }
    if (arg === "--json") {
      flags.json = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (!VALUE_FLAGS.has(key)) {
        throw new PrsError("INVALID", `Unknown option: --${key}`);
      }
      if (eq >= 0) {
        flags[key] = arg.slice(eq + 1);
      } else {
        if (i + 1 >= argv.length) {
          throw new PrsError("INVALID", `Option --${key} requires a value.`);
        }
        flags[key] = argv[++i];
      }
      continue;
    }
    positional.push(arg);
  }

  return { command: positional[0] || "", positional: positional.slice(1), flags };
}

function needSession(flags, opts) {
  const session = resolveActiveSession({
    session: flags.session,
    appHome: opts.appHome,
    execFileSync: opts.execFileSync,
  });
  if (!session) {
    throw new PrsError(
      "MISSING_SESSION",
      "Could not resolve active Herdr session. Pass --session <key>.",
    );
  }
  return session;
}

function needRef(positional) {
  if (!positional[0]) {
    throw new PrsError("INVALID", "Missing PR reference (<owner>/<repo>#<num> or GitHub PR URL).");
  }
  return parsePrRef(positional[0]);
}

function formatSummaryLine(pr) {
  const checks = `${pr.checks.passed}/${pr.checks.total}`;
  return `${pr.repo}#${pr.number} [${pr.mergeBadge}] ${pr.title} (checks ${checks}, threads ${pr.unresolvedThreads})`;
}

function formatHuman(command, data) {
  if (command === "list") {
    if (data.links.length === 0) return `No PRs linked to ${data.session}.`;
    return data.links.map((l) => `${l.repo}#${l.number}`).join("\n");
  }
  if (command === "link") {
    return `Linked ${data.linked.repo}#${data.linked.number} to ${data.session}.`;
  }
  if (command === "unlink") {
    return data.removed
      ? `Unlinked from ${data.session} (${data.links.length} remaining).`
      : `PR was not linked to ${data.session}.`;
  }
  if (command === "status" || command === "browse" || command === "detect") {
    if (!data.prs || data.prs.length === 0) return "No pull requests found.";
    return data.prs.map(formatSummaryLine).join("\n");
  }
  if (command === "detail") {
    return `${formatSummaryLine(data)}\n${data.url}`;
  }
  return JSON.stringify(data);
}

export async function runCli(argv, opts = {}) {
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  const sepIdx = argv.indexOf("--");
  let wantJson = (sepIdx >= 0 ? argv.slice(0, sepIdx) : argv).includes("--json");

  try {
    const { command, positional, flags } = parseArgs(argv);
    wantJson = flags.json;

    if (flags.help || !command) {
      stdout.write(HELP);
      return 0;
    }

    const appHome = flags["app-home"] || opts.appHome || defaultAppHome();
    const provider = opts.provider || getProvider("github");
    const ghOpts = { execFn: opts.execFn, gitExecFn: opts.gitExecFn };

    if (command === "mcp") {
      await startMcpServer({
        appHome,
        provider,
        execFn: opts.execFn,
        gitExecFn: opts.gitExecFn,
        execFileSync: opts.execFileSync,
        input: opts.stdin,
        output: stdout,
      });
      return 0;
    }

    let result;
    switch (command) {
      case "list": {
        const session = needSession(flags, { appHome, execFileSync: opts.execFileSync });
        result = { session, links: listLinks(appHome, session) };
        break;
      }
      case "link": {
        const session = needSession(flags, { appHome, execFileSync: opts.execFileSync });
        const ref = needRef(positional);
        const { linked, links } = linkPr(appHome, session, ref);
        result = { session, linked, links };
        break;
      }
      case "unlink": {
        const session = needSession(flags, { appHome, execFileSync: opts.execFileSync });
        const ref = needRef(positional);
        const { removed, links } = unlinkPr(appHome, session, ref);
        result = { session, removed, links };
        break;
      }
      case "status": {
        const session = needSession(flags, { appHome, execFileSync: opts.execFileSync });
        const links = listLinks(appHome, session);
        const { prs, errors } = await provider.fetchPrSummaries(links, ghOpts);
        result = { session, prs, errors };
        break;
      }
      case "detail": {
        const ref = needRef(positional);
        result = await provider.fetchPrDetail(ref, ghOpts);
        break;
      }
      case "browse": {
        const limit = flags.limit !== undefined ? Number(flags.limit) : undefined;
        result = await provider.browsePrs(
          {
            scope: flags.scope || "my",
            state: flags.state || "open",
            query: flags.query || "",
            cwd: flags.cwd || null,
            repo: flags.repo || null,
            limit,
          },
          ghOpts,
        );
        break;
      }
      case "detect": {
        result = await provider.detectBranchPrs({ cwd: flags.cwd || process.cwd() }, ghOpts);
        break;
      }
      case "comment": {
        const ref = needRef(positional);
        result = await provider.commentPr(ref, { body: flags.body }, ghOpts);
        break;
      }
      case "reply": {
        const ref = needRef(positional);
        result = await provider.replyThread(ref, { threadId: flags.thread, body: flags.body }, ghOpts);
        break;
      }
      case "resolve": {
        const ref = needRef(positional);
        result = await provider.setThreadResolved(ref, flags.thread, true, ghOpts);
        break;
      }
      case "unresolve": {
        const ref = needRef(positional);
        result = await provider.setThreadResolved(ref, flags.thread, false, ghOpts);
        break;
      }
      case "merge": {
        const ref = needRef(positional);
        result = await provider.mergePr(
          ref,
          {
            method: flags.method || "squash",
            headOid: flags["head-oid"],
            subject: flags.subject,
            body: flags.body,
          },
          ghOpts,
        );
        break;
      }
      case "auto-merge": {
        const ref = needRef(positional);
        result = await provider.enableAutoMerge(
          ref,
          {
            method: flags.method || "squash",
            headOid: flags["head-oid"],
            subject: flags.subject,
            body: flags.body,
          },
          ghOpts,
        );
        break;
      }
      case "cancel-auto-merge": {
        const ref = needRef(positional);
        result = await provider.disableAutoMerge(ref, ghOpts);
        break;
      }
      case "close": {
        const ref = needRef(positional);
        result = await provider.closePr(ref, ghOpts);
        break;
      }
      case "reopen": {
        const ref = needRef(positional);
        result = await provider.reopenPr(ref, ghOpts);
        break;
      }
      case "request-review": {
        const ref = needRef(positional);
        result = await provider.requestReview(ref, { reviewer: flags.reviewer }, ghOpts);
        break;
      }
      default:
        throw new PrsError("INVALID", `Unknown command "${command}". Run with --help for usage.`);
    }

    if (flags.json) {
      stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      stdout.write(`${formatHuman(command, result)}\n`);
    }
    return 0;
  } catch (err) {
    const code = err instanceof PrsError ? err.code : "ERROR";
    const message = err instanceof Error ? err.message : String(err);
    if (wantJson) {
      stdout.write(`${JSON.stringify({ error: message, code })}\n`);
    } else {
      stderr.write(`herdr-prs: ${message}\n`);
    }
    return code === "INVALID" ? 2 : 1;
  }
}

const isCli = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isCli) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
