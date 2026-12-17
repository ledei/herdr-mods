import { execFile } from "node:child_process";

const NOT_A_REPO_RE = /not a git repository|inte ett git-arkiv/i;
const OWNER_REPO_SEG_RE = /^[A-Za-z0-9._-]+$/;

function defaultExec(file, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 4 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

async function runGit(args, { cwd, execFn = defaultExec }) {
  try {
    const res = await execFn("git", ["--no-optional-locks", ...args], { cwd, timeout: 10000 });
    const stdout = typeof res === "string" ? res : String(res?.stdout ?? "");
    return { ok: true, stdout, notRepo: false };
  } catch (err) {
    const msg = `${err?.stderr ?? ""}\n${err?.message ?? ""}`;
    if (NOT_A_REPO_RE.test(msg)) return { ok: false, stdout: "", notRepo: true };
    return { ok: false, stdout: "", notRepo: false, err };
  }
}

export function parseGithubRemote(url) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  let pathPart = null;
  const scpMatch = /^(?:[^@\s]+@)?github\.com:(.+)$/i.exec(trimmed);
  if (scpMatch) {
    pathPart = scpMatch[1];
  } else {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(parsed.protocol)) return null;
    if (parsed.hostname.toLowerCase() !== "github.com") return null;
    pathPart = parsed.pathname.replace(/^\/+/, "");
  }

  const cleaned = pathPart.replace(/\/+$/, "").replace(/\.git$/i, "");
  const parts = cleaned.split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!OWNER_REPO_SEG_RE.test(owner) || !OWNER_REPO_SEG_RE.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return `${owner}/${repo}`;
}

function parseRemotes(stdout) {
  const map = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!m) continue;
    const [, name, url, kind] = m;
    if (kind === "fetch" || !map.has(name)) {
      const repo = parseGithubRemote(url);
      if (repo) map.set(name, repo);
    }
  }
  return map;
}

export async function readCheckoutContext(cwd, execFn = defaultExec) {
  if (!cwd) return { branch: null, repos: [], linkedPr: null };

  const branchRes = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd, execFn });
  if (branchRes.notRepo || !branchRes.ok) {
    return { branch: null, repos: [], linkedPr: null };
  }
  const rawBranch = branchRes.stdout.trim();
  const branch = rawBranch && rawBranch !== "HEAD" ? rawBranch : null;

  const remoteRes = await runGit(["remote", "-v"], { cwd, execFn });
  const remoteMap = remoteRes.ok ? parseRemotes(remoteRes.stdout) : new Map();

  let trackingRemote = null;
  let linkedPr = null;
  if (branch) {
    const [trackRes, prRes] = await Promise.all([
      runGit(["config", "--get", `branch.${branch}.remote`], { cwd, execFn }),
      runGit(["config", "--get", `branch.${branch}.herdr-pr`], { cwd, execFn }),
    ]);
    if (trackRes.ok && trackRes.stdout.trim()) trackingRemote = trackRes.stdout.trim();
    if (prRes.ok && prRes.stdout.trim()) linkedPr = prRes.stdout.trim();
  }

  const priority = ["upstream", trackingRemote, "origin"].filter(Boolean);
  const otherNames = [...remoteMap.keys()].filter((n) => !priority.includes(n)).sort();
  const seen = new Set();
  const repos = [];
  for (const name of [...priority, ...otherNames]) {
    const repo = remoteMap.get(name);
    if (!repo) continue;
    const key = repo.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    repos.push(repo);
  }

  return { branch, repos, linkedPr };
}
