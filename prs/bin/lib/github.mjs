import { execFile } from "node:child_process";
import { readCheckoutContext } from "./git.mjs";
import { PrsError, parsePrRef } from "./provider.mjs";

const GH_TIMEOUT_MS = 20000;
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const AUTH_RE = /not logged into any github|gh auth login|authentication failed|bad credentials|requires authentication|HTTP 401|token.*expired|no oauth token|failed to log in/i;
const NETWORK_RE = /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timed out|could not resolve host|connection refused|dial tcp|i\/o timeout|TLS handshake|network is unreachable|no such host/i;
const NOT_FOUND_RE = /Could not resolve to a PullRequest|Could not resolve to a Repository|HTTP 404/i;

const MERGE_METHODS = {
  merge: "MERGE",
  squash: "SQUASH",
  rebase: "REBASE",
};

const PASSED_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAILED_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);

const PR_SUMMARY_FIELDS = `
  id
  number
  title
  url
  state
  isDraft
  body
  author { login }
  headRefName
  baseRefName
  headRefOid
  updatedAt
  mergeable
  mergeStateStatus
  reviewDecision
  autoMergeRequest { mergeMethod }
  repository { nameWithOwner }
  closingIssuesReferences(first: 20) {
    nodes {
      number
      title
      state
      url
      repository { nameWithOwner }
    }
  }
  latestReviews(first: 50) {
    nodes {
      author { login }
      state
    }
  }
  reviewRequests(first: 50) {
    totalCount
    nodes {
      requestedReviewer {
        __typename
        ... on User { login }
        ... on Team { slug name }
      }
    }
  }
  reviewThreads(first: 100) {
    nodes { isResolved }
  }
  commits(last: 1) {
    nodes {
      commit {
        statusCheckRollup {
          state
          contexts(first: 100) {
            nodes {
              __typename
              ... on CheckRun {
                name
                status
                conclusion
              }
              ... on StatusContext {
                context
                state
              }
            }
          }
        }
      }
    }
  }
`;

const PR_SUMMARY_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${PR_SUMMARY_FIELDS}
    }
  }
}
`;

const PR_DETAIL_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    autoMergeAllowed
    mergeCommitAllowed
    squashMergeAllowed
    rebaseMergeAllowed
    pullRequest(number: $number) {
      id
      number
      title
      url
      state
      isDraft
      body
      author { login }
      headRefName
      baseRefName
      headRefOid
      updatedAt
      mergeable
      mergeStateStatus
      reviewDecision
      viewerCanEnableAutoMerge
      autoMergeRequest { mergeMethod }
      closingIssuesReferences(first: 20) {
        nodes {
          number
          title
          state
          url
          repository { nameWithOwner }
        }
      }
      latestReviews(first: 50) {
        nodes {
          author { login }
          state
        }
      }
      reviewRequests(first: 50) {
        totalCount
        nodes {
          requestedReviewer {
            __typename
            ... on User { login }
            ... on Team { slug name }
          }
        }
      }
      reviewThreads(first: 100) {
        nodes {
          id
          path
          line
          originalLine
          isResolved
          comments(first: 50) {
            nodes {
              id
              author { login }
              body
              createdAt
              url
              diffHunk
            }
          }
        }
      }
      comments(first: 100) {
        nodes {
          id
          author { login }
          body
          createdAt
          url
        }
      }
      files(first: 100) {
        nodes {
          path
          additions
          deletions
          changeType
        }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    databaseId
                    status
                    conclusion
                    startedAt
                    completedAt
                    detailsUrl
                    checkSuite {
                      workflowRun {
                        workflow { name }
                      }
                    }
                    steps(first: 50) {
                      nodes {
                        name
                        conclusion
                      }
                    }
                  }
                  ... on StatusContext {
                    context
                    state
                    targetUrl
                    createdAt
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
`;

const PR_SEARCH_QUERY = `
query($q: String!, $limit: Int!) {
  search(query: $q, type: ISSUE, first: $limit) {
    nodes {
      __typename
      ... on PullRequest {
        ${PR_SUMMARY_FIELDS}
      }
    }
  }
}
`;

const PR_NODE_ID_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { id }
  }
}
`;

function defaultExec(file, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function classifyGhError(err) {
  if (err instanceof PrsError) return err;
  if (err?.code === "ENOENT") {
    return new PrsError("GH_MISSING", "GitHub CLI (gh) is not installed or not in PATH.");
  }
  const msg = String(err?.stderr || err?.stdout || err?.message || "gh command failed").trim();
  if (AUTH_RE.test(msg)) {
    return new PrsError("GH_UNAUTH", "GitHub CLI is not authenticated. Run `gh auth login`.");
  }
  if (err?.killed || err?.signal === "SIGTERM" || err?.code === "ETIMEDOUT" || NETWORK_RE.test(msg)) {
    return new PrsError("NETWORK", msg || "Network error contacting GitHub.");
  }
  if (NOT_FOUND_RE.test(msg)) {
    return new PrsError("NOT_FOUND", msg);
  }
  return new PrsError("GH_ERROR", msg);
}

export async function runGh(args, opts = {}) {
  const execFn = opts.execFn || defaultExec;
  const timeout = opts.timeout ?? GH_TIMEOUT_MS;
  try {
    const res = await execFn("gh", args, { timeout });
    return typeof res === "string" ? res : String(res?.stdout ?? "");
  } catch (err) {
    throw classifyGhError(err);
  }
}

async function runGraphql(query, variables = {}, opts = {}) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [key, val] of Object.entries(variables)) {
    if (val === undefined || val === null) continue;
    if (typeof val === "number" || typeof val === "boolean") {
      args.push("-F", `${key}=${val}`);
    } else {
      args.push("-f", `${key}=${String(val)}`);
    }
  }
  const stdout = await runGh(args, opts);
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new PrsError("GH_ERROR", "Invalid JSON returned from GitHub GraphQL API.");
  }
  if (Array.isArray(parsed?.errors) && parsed.errors.length > 0 && !parsed.data) {
    const msg = parsed.errors.map((e) => e.message).filter(Boolean).join("; ");
    if (NOT_FOUND_RE.test(msg)) throw new PrsError("NOT_FOUND", msg);
    if (AUTH_RE.test(msg)) throw new PrsError("GH_UNAUTH", msg);
    throw new PrsError("GH_ERROR", msg || "GitHub GraphQL error.");
  }
  return parsed;
}

function getRollup(pr) {
  return pr?.statusCheckRollup || pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup || null;
}

function summarizeChecks(rollup) {
  const nodes = rollup?.contexts?.nodes || [];
  let passed = 0;
  let failed = 0;
  let pending = 0;

  for (const node of nodes) {
    if (!node) continue;
    const isStatusContext = node.__typename === "StatusContext" || ("context" in node && !("conclusion" in node));
    if (isStatusContext) {
      const s = String(node.state || "").toUpperCase();
      if (s === "SUCCESS") passed++;
      else if (s === "FAILURE" || s === "ERROR") failed++;
      else pending++;
    } else {
      const status = String(node.status || "").toUpperCase();
      const conclusion = String(node.conclusion || "").toUpperCase();
      if (status && status !== "COMPLETED") {
        pending++;
      } else if (PASSED_CONCLUSIONS.has(conclusion)) {
        passed++;
      } else if (FAILED_CONCLUSIONS.has(conclusion)) {
        failed++;
      } else {
        pending++;
      }
    }
  }

  const total = passed + failed + pending;
  let state = "NONE";
  if (total > 0) {
    if (failed > 0) state = "FAILURE";
    else if (pending > 0) state = "PENDING";
    else state = "SUCCESS";
  } else if (rollup?.state) {
    const rs = String(rollup.state).toUpperCase();
    if (rs === "FAILURE" || rs === "ERROR") state = "FAILURE";
    else if (rs === "PENDING" || rs === "EXPECTED") state = "PENDING";
    else if (rs === "SUCCESS") state = "SUCCESS";
  }

  return { passed, total, failed, pending, state };
}

function sanitizeHttpUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return raw.trim();
    return null;
  } catch {
    return null;
  }
}

function validateRepoName(repo) {
  const trimmed = typeof repo === "string" ? repo.trim() : "";
  const [owner, name] = trimmed.split("/");
  if (!REPO_RE.test(trimmed) || owner === "." || owner === ".." || name === "." || name === "..") {
    throw new PrsError("INVALID", `Invalid repository "${trimmed}". Expected <owner>/<repo>.`);
  }
  return trimmed;
}

export function extractLinkedIssues(pr, fallbackRepo) {
  const byKey = new Map();
  const prRepo = pr?.repository?.nameWithOwner || fallbackRepo || "";

  for (const node of pr?.closingIssuesReferences?.nodes || []) {
    if (!node || !node.number) continue;
    const repo = node.repository?.nameWithOwner || prRepo;
    if (!repo) continue;
    const key = `${repo.toLowerCase()}#${node.number}`;
    byKey.set(key, {
      repo,
      number: Number(node.number),
      title: node.title || "",
      state: node.state || "OPEN",
      relation: "Closes",
      url: node.url !== undefined ? sanitizeHttpUrl(node.url) : sanitizeHttpUrl(`https://github.com/${repo}/issues/${node.number}`),
    });
  }

  const body = typeof pr?.body === "string" ? pr.body.replace(/```[\s\S]*?```/g, "") : "";
  if (body) {
    const kwRe = /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|references|relates?\s+to|part\s+of|see)\s*:?\s+((?:(?:https?:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/issues\/[1-9][0-9]*|[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+#[1-9][0-9]*|#[1-9][0-9]*)(?:\s*(?:,|and)\s*)?)+)/gi;
    const itemRe = /https?:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/issues\/([1-9][0-9]*)|([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)#([1-9][0-9]*)|#([1-9][0-9]*)/gi;
    let kwMatch;
    while ((kwMatch = kwRe.exec(body)) !== null) {
      const kw = kwMatch[1].toLowerCase();
      const relation = /^(close|fix|resolve)/.test(kw) ? "Closes" : "Refs";
      const listPart = kwMatch[2];
      itemRe.lastIndex = 0;
      let m;
      while ((m = itemRe.exec(listPart)) !== null) {
        let repo = "";
        let num = 0;
        if (m[1] && m[2] && m[3]) {
          repo = `${m[1]}/${m[2]}`;
          num = Number(m[3]);
        } else if (m[4] && m[5] && m[6]) {
          repo = `${m[4]}/${m[5]}`;
          num = Number(m[6]);
        } else if (m[7] && prRepo) {
          repo = prRepo;
          num = Number(m[7]);
        }
        if (!repo || !Number.isSafeInteger(num) || num <= 0) continue;
        const key = `${repo.toLowerCase()}#${num}`;
        const existing = byKey.get(key);
        if (!existing) {
          byKey.set(key, {
            repo,
            number: num,
            title: "",
            state: "UNKNOWN",
            relation,
            url: `https://github.com/${repo}/issues/${num}`,
          });
        } else if (existing.relation === "Refs" && relation === "Closes") {
          existing.relation = "Closes";
        }
      }
    }
  }

  return [...byKey.values()];
}

function computeMergeState({ state, isDraft, mergeable, mergeStateStatus, autoMergeEnabled, checks, reviews, unresolvedThreads }) {
  const upperState = String(state || "OPEN").toUpperCase();
  const upperMerge = String(mergeStateStatus || "UNKNOWN").toUpperCase();

  if (upperState === "MERGED") return { mergeBadge: "Merged", blockers: [] };
  if (upperState === "CLOSED") return { mergeBadge: "Closed", blockers: [] };

  const blockers = [];
  if (isDraft) blockers.push("Draft PR");
  const hasConflicts = upperMerge === "DIRTY" || String(mergeable || "").toUpperCase() === "CONFLICTING";
  if (hasConflicts) blockers.push("Merge conflicts");
  if (upperMerge === "BEHIND") blockers.push("Branch is behind base");
  if (checks.failed > 0) blockers.push(`${checks.failed} failed check${checks.failed === 1 ? "" : "s"}`);
  if (checks.pending > 0) blockers.push(`${checks.pending} pending check${checks.pending === 1 ? "" : "s"}`);
  if (reviews.decision === "CHANGES_REQUESTED") blockers.push("Changes requested");
  else if (reviews.decision === "REVIEW_REQUIRED") blockers.push("Review required");
  if (unresolvedThreads > 0) blockers.push(`${unresolvedThreads} unresolved thread${unresolvedThreads === 1 ? "" : "s"}`);
  if (upperMerge === "BLOCKED" && blockers.length === 0) blockers.push("Branch protection blocked");

  let mergeBadge;
  if (isDraft) mergeBadge = "Draft";
  else if (hasConflicts) mergeBadge = "Conflicts";
  else if (upperMerge === "BEHIND") mergeBadge = "Behind";
  else if (autoMergeEnabled) mergeBadge = "Auto";
  else if (blockers.length > 0 || upperMerge === "BLOCKED" || upperMerge === "UNSTABLE") mergeBadge = "Blocked";
  else mergeBadge = "Ready";

  return { mergeBadge, blockers };
}

export function normalizePrSummary(pr, fallbackRepo = "") {
  const repo = pr?.repository?.nameWithOwner || fallbackRepo;
  const number = Number(pr?.number);
  const state = String(pr?.state || "OPEN").toUpperCase();
  const isDraft = Boolean(pr?.isDraft);
  const checks = summarizeChecks(getRollup(pr));

  const latestReviews = pr?.latestReviews?.nodes || [];
  const approvedAuthors = new Set();
  for (const r of latestReviews) {
    if (r?.state === "APPROVED") approvedAuthors.add(r.author?.login || "unknown");
  }
  const requested = pr?.reviewRequests?.totalCount ?? (pr?.reviewRequests?.nodes?.length || 0);
  const reviews = {
    approved: approvedAuthors.size,
    requested,
    decision: pr?.reviewDecision || null,
  };

  const threadNodes = pr?.reviewThreads?.nodes || [];
  const unresolvedThreads = threadNodes.filter((t) => t && !t.isResolved).length;
  const mergeStateStatus = pr?.mergeStateStatus || "UNKNOWN";
  const autoMergeEnabled = Boolean(pr?.autoMergeRequest);
  const { mergeBadge, blockers } = computeMergeState({
    state,
    isDraft,
    mergeable: pr?.mergeable,
    mergeStateStatus,
    autoMergeEnabled,
    checks,
    reviews,
    unresolvedThreads,
  });

  return {
    host: "github",
    repo,
    number,
    title: pr?.title || "",
    url: pr?.url !== undefined ? sanitizeHttpUrl(pr.url) : (repo && number ? `https://github.com/${repo}/pull/${number}` : null),
    state,
    isDraft,
    author: pr?.author?.login || "ghost",
    headRef: pr?.headRefName || "",
    baseRef: pr?.baseRefName || "",
    headOid: pr?.headRefOid || "",
    updatedAt: pr?.updatedAt || "",
    checks,
    reviews,
    unresolvedThreads,
    mergeStateStatus,
    mergeBadge,
    blockers,
    linkedIssues: extractLinkedIssues(pr, repo),
  };
}

function normalizeCheckRuns(rollup) {
  const nodes = rollup?.contexts?.nodes || [];
  return nodes.filter(Boolean).map((node) => {
    const isStatusContext = node.__typename === "StatusContext" || ("context" in node && !("conclusion" in node));
    if (isStatusContext) {
      const s = String(node.state || "").toUpperCase();
      return {
        name: node.context || "status",
        workflow: "",
        jobId: null,
        status: s === "PENDING" || s === "EXPECTED" ? "IN_PROGRESS" : "COMPLETED",
        conclusion: s === "SUCCESS" ? "SUCCESS" : s === "FAILURE" || s === "ERROR" ? "FAILURE" : null,
        durationSec: null,
        detailsUrl: sanitizeHttpUrl(node.targetUrl),
        steps: [],
      };
    }
    let durationSec = null;
    if (node.startedAt && node.completedAt) {
      const diff = Date.parse(node.completedAt) - Date.parse(node.startedAt);
      if (Number.isFinite(diff) && diff >= 0) durationSec = Math.round(diff / 1000);
    }
    return {
      name: node.name || "check",
      workflow: node.checkSuite?.workflowRun?.workflow?.name || "",
      jobId: node.databaseId ?? null,
      status: node.status || "COMPLETED",
      conclusion: node.conclusion || null,
      durationSec,
      detailsUrl: sanitizeHttpUrl(node.detailsUrl),
      steps: (node.steps?.nodes || []).filter(Boolean).map((s) => ({
        name: s.name || "",
        conclusion: s.conclusion || null,
      })),
    };
  });
}

function normalizeReviewers(pr) {
  const map = new Map();
  for (const r of pr?.latestReviews?.nodes || []) {
    if (!r) continue;
    const login = r.author?.login || "ghost";
    map.set(login, { login, state: r.state || "COMMENTED" });
  }
  for (const req of pr?.reviewRequests?.nodes || []) {
    const rr = req?.requestedReviewer;
    const login = rr?.login || rr?.slug || rr?.name;
    if (!login) continue;
    if (!map.has(login)) map.set(login, { login, state: "PENDING" });
  }
  return [...map.values()];
}

function normalizeAllowedMergeMethods(repoNode) {
  if (!repoNode || (repoNode.mergeCommitAllowed === undefined && repoNode.squashMergeAllowed === undefined && repoNode.rebaseMergeAllowed === undefined)) {
    return ["squash", "merge", "rebase"];
  }
  const methods = [];
  if (repoNode.squashMergeAllowed) methods.push("squash");
  if (repoNode.mergeCommitAllowed) methods.push("merge");
  if (repoNode.rebaseMergeAllowed) methods.push("rebase");
  return methods;
}

export function normalizePrDetail(pr, repoNode, fallbackRepo = "") {
  const summary = normalizePrSummary(pr, fallbackRepo);
  const threads = (pr?.reviewThreads?.nodes || []).filter(Boolean).map((t) => {
    const comments = (t.comments?.nodes || []).filter(Boolean).map((c) => ({
      id: c.id || "",
      author: c.author?.login || "ghost",
      body: c.body || "",
      createdAt: c.createdAt || "",
      url: sanitizeHttpUrl(c.url),
    }));
    const firstRaw = (t.comments?.nodes || []).find((c) => c?.diffHunk);
    return {
      id: t.id || "",
      path: t.path || "",
      line: t.line ?? t.originalLine ?? null,
      diffHunk: firstRaw?.diffHunk || "",
      isResolved: Boolean(t.isResolved),
      comments,
    };
  });

  const issueComments = (pr?.comments?.nodes || []).filter(Boolean).map((c) => ({
    id: c.id || "",
    author: c.author?.login || "ghost",
    body: c.body || "",
    createdAt: c.createdAt || "",
    url: sanitizeHttpUrl(c.url),
  }));

  const files = (pr?.files?.nodes || []).filter(Boolean).map((f) => ({
    path: f.path || "",
    additions: Number(f.additions || 0),
    deletions: Number(f.deletions || 0),
    status: String(f.changeType || f.status || "MODIFIED").toUpperCase(),
  }));

  const mergedRepoNode = repoNode || pr?.repository || null;
  const autoMergeEnabled = Boolean(pr?.autoMergeRequest);
  const viewerCanEnableAutoMerge =
    typeof pr?.viewerCanEnableAutoMerge === "boolean"
      ? pr.viewerCanEnableAutoMerge
      : Boolean(mergedRepoNode?.autoMergeAllowed);

  return {
    ...summary,
    body: pr?.body || "",
    reviewers: normalizeReviewers(pr),
    threads,
    issueComments,
    checkRuns: normalizeCheckRuns(getRollup(pr)),
    files,
    autoMergeEnabled,
    viewerCanEnableAutoMerge,
    allowedMergeMethods: normalizeAllowedMergeMethods(mergedRepoNode),
  };
}

export async function fetchPrSummaries(refs, opts = {}) {
  const parsed = (refs || []).map((r) => parsePrRef(r));
  if (parsed.length === 0) return { prs: [], errors: [] };

  const results = await Promise.allSettled(
    parsed.map(async (ref) => {
      const data = await runGraphql(
        PR_SUMMARY_QUERY,
        { owner: ref.owner, name: ref.name, number: ref.number },
        opts,
      );
      const pr = data?.data?.repository?.pullRequest;
      if (!pr) {
        throw new PrsError("NOT_FOUND", `Pull request ${ref.repo}#${ref.number} not found.`);
      }
      return normalizePrSummary(pr, ref.repo);
    }),
  );

  const prs = [];
  const errors = [];
  for (let i = 0; i < results.length; i++) {
    const res = results[i];
    const ref = parsed[i];
    if (res.status === "fulfilled") {
      prs.push(res.value);
    } else {
      const err = classifyGhError(res.reason);
      if (err.code === "GH_MISSING" || err.code === "GH_UNAUTH") throw err;
      errors.push({ ref: `${ref.repo}#${ref.number}`, code: err.code, error: err.message });
    }
  }

  if (prs.length === 0 && errors.length > 0 && errors.every((e) => e.code === "NETWORK")) {
    throw new PrsError("NETWORK", errors[0].error);
  }

  return { prs, errors };
}

export async function fetchPrDetail(ref, opts = {}) {
  const parsed = parsePrRef(ref);
  const data = await runGraphql(
    PR_DETAIL_QUERY,
    { owner: parsed.owner, name: parsed.name, number: parsed.number },
    opts,
  );
  const repoNode = data?.data?.repository;
  const pr = repoNode?.pullRequest;
  if (!pr) {
    throw new PrsError("NOT_FOUND", `Pull request ${parsed.repo}#${parsed.number} not found.`);
  }
  return normalizePrDetail(pr, repoNode, parsed.repo);
}

export async function browsePrs({ scope = "my", state = "open", query = "", cwd = null, repo: explicitRepo = null, limit = 25 } = {}, opts = {}) {
  const validScopes = new Set(["my", "involved", "repo"]);
  const validStates = new Set(["open", "draft", "merged", "closed", "all"]);
  if (!validScopes.has(scope)) {
    throw new PrsError("INVALID", `Invalid scope "${scope}". Expected: my, involved, repo.`);
  }
  if (!validStates.has(state)) {
    throw new PrsError("INVALID", `Invalid state "${state}". Expected: open, draft, merged, closed, all.`);
  }

  let repo = explicitRepo ? validateRepoName(explicitRepo) : null;
  if (!repo && cwd) {
    const ctx = await readCheckoutContext(cwd, opts.gitExecFn);
    repo = ctx.repos[0] || null;
  }

  const cleanQuery = String(query || "").replace(/[\r\n]+/g, " ").trim();
  const numMatch = /^#?([1-9][0-9]*)$/.exec(cleanQuery);
  if (numMatch && repo) {
    const number = Number(numMatch[1]);
    const { prs } = await fetchPrSummaries([{ repo, number }], opts);
    return { prs, scope, state, repo };
  }

  const parts = ["is:pr"];
  if (scope === "my") {
    parts.push("author:@me");
  } else if (scope === "involved") {
    parts.push("involves:@me");
  } else if (scope === "repo") {
    if (!repo) return { prs: [], scope, state, repo: null };
    parts.push(`repo:${repo}`);
  }

  if (state === "open") parts.push("is:open");
  else if (state === "draft") parts.push("is:open", "is:draft");
  else if (state === "merged") parts.push("is:merged");
  else if (state === "closed") parts.push("is:closed", "-is:merged");

  if (cleanQuery) parts.push(cleanQuery);
  parts.push("sort:updated-desc");

  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const data = await runGraphql(PR_SEARCH_QUERY, { q: parts.join(" "), limit: safeLimit }, opts);
  const nodes = data?.data?.search?.nodes || [];
  const prs = nodes
    .filter((n) => n && n.number && (!n.__typename || n.__typename === "PullRequest"))
    .map((n) => normalizePrSummary(n, repo || ""));

  return { prs, scope, state, repo };
}

export async function detectBranchPrs({ cwd } = {}, opts = {}) {
  const ctx = await readCheckoutContext(cwd || process.cwd(), opts.gitExecFn);
  const repo = ctx.repos[0] || null;
  const branch = ctx.branch;
  if (!branch && !ctx.linkedPr) {
    return { branch: null, repo, prs: [] };
  }

  const refs = [];
  const seen = new Set();
  const addRef = (r) => {
    const key = `${r.repo.toLowerCase()}#${r.number}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(r);
  };

  if (ctx.linkedPr) {
    const numOnly = /^#?([1-9][0-9]*)$/.exec(ctx.linkedPr);
    if (numOnly && repo) {
      addRef(parsePrRef({ repo, number: Number(numOnly[1]) }));
    } else {
      try {
        addRef(parsePrRef(ctx.linkedPr));
      } catch {
        // ignore invalid branch config value
      }
    }
  }

  if (branch && repo) {
    const out = await runGh(
      ["pr", "list", "--repo", repo, "--head", branch, "--state", "all", "--limit", "10", "--json", "number,url"],
      opts,
    );
    let listed = [];
    try {
      listed = JSON.parse(out || "[]");
    } catch {
      listed = [];
    }
    for (const item of Array.isArray(listed) ? listed : []) {
      if (item?.number) {
        addRef(parsePrRef({ repo, number: Number(item.number) }));
      }
    }
  }

  if (refs.length === 0) return { branch, repo, prs: [] };
  const { prs } = await fetchPrSummaries(refs, opts);
  return { branch, repo, prs };
}

async function fetchPrNodeId(parsed, opts) {
  const data = await runGraphql(
    PR_NODE_ID_QUERY,
    { owner: parsed.owner, name: parsed.name, number: parsed.number },
    opts,
  );
  const id = data?.data?.repository?.pullRequest?.id;
  if (!id) throw new PrsError("NOT_FOUND", `Pull request ${parsed.repo}#${parsed.number} not found.`);
  return id;
}

export async function commentPr(ref, { body } = {}, opts = {}) {
  const parsed = parsePrRef(ref);
  if (typeof body !== "string" || !body.trim()) {
    throw new PrsError("INVALID", "Comment body is required.");
  }
  const out = await runGh(
    ["pr", "comment", String(parsed.number), "--repo", parsed.repo, "--body", body],
    opts,
  );
  return { ok: true, ref: `${parsed.repo}#${parsed.number}`, url: out.trim() };
}

export async function replyThread(ref, { threadId, body } = {}, opts = {}) {
  const parsed = parsePrRef(ref);
  if (typeof threadId !== "string" || !threadId.trim()) {
    throw new PrsError("INVALID", "threadId is required.");
  }
  if (typeof body !== "string" || !body.trim()) {
    throw new PrsError("INVALID", "Reply body is required.");
  }
  const mutation = `
    mutation($threadId: ID!, $body: String!) {
      addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
        comment {
          id
          url
          createdAt
          body
          author { login }
        }
      }
    }
  `;
  const data = await runGraphql(mutation, { threadId: threadId.trim(), body }, opts);
  const c = data?.data?.addPullRequestReviewThreadReply?.comment;
  return {
    ok: true,
    ref: `${parsed.repo}#${parsed.number}`,
    threadId: threadId.trim(),
    comment: c
      ? {
          id: c.id || "",
          author: c.author?.login || "ghost",
          body: c.body || body,
          createdAt: c.createdAt || "",
          url: c.url || "",
        }
      : null,
  };
}

export async function setThreadResolved(ref, threadId, resolved, opts = {}) {
  const parsed = parsePrRef(ref);
  if (typeof threadId !== "string" || !threadId.trim()) {
    throw new PrsError("INVALID", "threadId is required.");
  }
  const op = resolved ? "resolveReviewThread" : "unresolveReviewThread";
  const mutation = `
    mutation($threadId: ID!) {
      ${op}(input: { threadId: $threadId }) {
        thread { id isResolved }
      }
    }
  `;
  const data = await runGraphql(mutation, { threadId: threadId.trim() }, opts);
  const thread = data?.data?.[op]?.thread;
  return {
    ok: true,
    ref: `${parsed.repo}#${parsed.number}`,
    threadId: thread?.id || threadId.trim(),
    isResolved: typeof thread?.isResolved === "boolean" ? thread.isResolved : Boolean(resolved),
  };
}

export async function mergePr(ref, { method = "squash", headOid, subject, body } = {}, opts = {}) {
  const parsed = parsePrRef(ref);
  if (!Object.hasOwn(MERGE_METHODS, method)) {
    throw new PrsError("INVALID", `Invalid merge method "${method}". Expected: merge, squash, rebase.`);
  }
  if (typeof headOid !== "string" || !headOid.trim() || /\s/.test(headOid.trim())) {
    throw new PrsError("INVALID", "mergePr requires a non-empty headOid (--match-head-commit).");
  }
  const cleanOid = headOid.trim();
  const args = [
    "pr",
    "merge",
    String(parsed.number),
    "--repo",
    parsed.repo,
    `--${method}`,
    "--match-head-commit",
    cleanOid,
  ];
  if (typeof subject === "string" && subject.trim()) args.push("--subject", subject);
  if (typeof body === "string" && body.trim()) args.push("--body", body);

  await runGh(args, opts);
  return { ok: true, ref: `${parsed.repo}#${parsed.number}`, method, headOid: cleanOid };
}

export async function enableAutoMerge(ref, { method = "squash", headOid, subject, body } = {}, opts = {}) {
  const parsed = parsePrRef(ref);
  const gqlMethod = MERGE_METHODS[method];
  if (!gqlMethod) {
    throw new PrsError("INVALID", `Invalid merge method "${method}". Expected: merge, squash, rebase.`);
  }
  const pullRequestId = await fetchPrNodeId(parsed, opts);
  const varDefs = ["$pullRequestId: ID!", "$mergeMethod: PullRequestMergeMethod!"];
  const inputFields = ["pullRequestId: $pullRequestId", "mergeMethod: $mergeMethod"];
  const variables = { pullRequestId, mergeMethod: gqlMethod };
  if (typeof headOid === "string" && headOid.trim()) {
    varDefs.push("$expectedHeadOid: GitObjectID");
    inputFields.push("expectedHeadOid: $expectedHeadOid");
    variables.expectedHeadOid = headOid.trim();
  }
  if (typeof subject === "string" && subject.trim()) {
    varDefs.push("$commitHeadline: String");
    inputFields.push("commitHeadline: $commitHeadline");
    variables.commitHeadline = subject;
  }
  if (typeof body === "string" && body.trim()) {
    varDefs.push("$commitBody: String");
    inputFields.push("commitBody: $commitBody");
    variables.commitBody = body;
  }
  const mutation = `
    mutation(${varDefs.join(", ")}) {
      enablePullRequestAutoMerge(input: { ${inputFields.join(", ")} }) {
        pullRequest {
          id
          autoMergeRequest { mergeMethod }
        }
      }
    }
  `;

  await runGraphql(mutation, variables, opts);
  return { ok: true, ref: `${parsed.repo}#${parsed.number}`, method, autoMergeEnabled: true };
}

export async function disableAutoMerge(ref, opts = {}) {
  const parsed = parsePrRef(ref);
  const pullRequestId = await fetchPrNodeId(parsed, opts);
  const mutation = `
    mutation($pullRequestId: ID!) {
      disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) {
        pullRequest { id }
      }
    }
  `;
  await runGraphql(mutation, { pullRequestId }, opts);
  return { ok: true, ref: `${parsed.repo}#${parsed.number}`, autoMergeEnabled: false };
}

export async function closePr(ref, opts = {}) {
  const parsed = parsePrRef(ref);
  await runGh(["pr", "close", String(parsed.number), "--repo", parsed.repo], opts);
  return { ok: true, ref: `${parsed.repo}#${parsed.number}`, state: "CLOSED" };
}

export async function reopenPr(ref, opts = {}) {
  const parsed = parsePrRef(ref);
  await runGh(["pr", "reopen", String(parsed.number), "--repo", parsed.repo], opts);
  return { ok: true, ref: `${parsed.repo}#${parsed.number}`, state: "OPEN" };
}

export async function requestReview(ref, { reviewer } = {}, opts = {}) {
  const parsed = parsePrRef(ref);
  const clean = typeof reviewer === "string" ? reviewer.trim().replace(/^@/, "") : "";
  if (!clean || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(clean)) {
    throw new PrsError("INVALID", "A valid reviewer login is required.");
  }
  await runGh(["pr", "edit", String(parsed.number), "--repo", parsed.repo, "--add-reviewer", clean], opts);
  return { ok: true, ref: `${parsed.repo}#${parsed.number}`, reviewer: clean };
}
