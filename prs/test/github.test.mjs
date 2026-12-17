import test from "node:test";
import assert from "node:assert/strict";
import { parseGithubRemote, readCheckoutContext } from "../bin/lib/git.mjs";
import { getProvider, parsePrRef } from "../bin/lib/provider.mjs";
import {
  browsePrs,
  closePr,
  commentPr,
  detectBranchPrs,
  disableAutoMerge,
  enableAutoMerge,
  fetchPrDetail,
  fetchPrSummaries,
  mergePr,
  reopenPr,
  replyThread,
  requestReview,
  setThreadResolved,
} from "../bin/lib/github.mjs";

function makeRawPr(overrides = {}) {
  return {
    id: "PR_kwDO123",
    number: 12,
    title: "Add PR panel backend",
    url: "https://github.com/acme/web/pull/12",
    state: "OPEN",
    isDraft: false,
    body: "Implements backend.\n\nCloses #101\nRefs acme/api#55\n```md\nFixes #999\n```",
    author: { login: "alice" },
    headRefName: "feat/prs",
    baseRefName: "main",
    headRefOid: "abc1234def5678",
    updatedAt: "2026-12-17T10:00:00Z",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    autoMergeRequest: null,
    viewerCanEnableAutoMerge: true,
    repository: {
      nameWithOwner: "acme/web",
      autoMergeAllowed: true,
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: false,
    },
    closingIssuesReferences: {
      nodes: [
        {
          number: 101,
          title: "Track PRs per session",
          state: "OPEN",
          url: "https://github.com/acme/web/issues/101",
          repository: { nameWithOwner: "acme/web" },
        },
      ],
    },
    latestReviews: {
      nodes: [{ author: { login: "bob" }, state: "APPROVED" }],
    },
    reviewRequests: {
      totalCount: 0,
      nodes: [],
    },
    reviewThreads: {
      nodes: [{ isResolved: true }],
    },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: "SUCCESS",
              contexts: {
                nodes: [
                  { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
                  { __typename: "StatusContext", context: "deploy/preview", state: "SUCCESS" },
                ],
              },
            },
          },
        },
      ],
    },
    ...overrides,
  };
}

function mockSinglePrExec(prNode) {
  return async () => ({
    stdout: JSON.stringify({
      data: {
        repository: {
          ...(prNode.repository || {}),
          pullRequest: prNode,
        },
      },
    }),
    stderr: "",
  });
}

test("parsePrRef parses GitHub URLs and owner/repo#num and rejects invalid inputs", () => {
  assert.deepEqual(parsePrRef("acme/web#42"), {
    host: "github",
    repo: "acme/web",
    owner: "acme",
    name: "web",
    number: 42,
  });
  assert.deepEqual(parsePrRef("https://github.com/acme/web/pull/42/files?w=1#diff"), {
    host: "github",
    repo: "acme/web",
    owner: "acme",
    name: "web",
    number: 42,
  });

  for (const bad of ["", "acme/web#0", "acme/web#-1", "https://gitlab.com/a/b/pull/1", "../evil#1", "acme/web/pull/1", "acme/web#1;rm"]) {
    assert.throws(() => parsePrRef(bad), (err) => err.code === "INVALID");
  }
  assert.throws(() => getProvider("gitlab"), (err) => err.code === "UNSUPPORTED_HOST");
  assert.equal(typeof getProvider("github").fetchPrSummaries, "function");
});

test("parseGithubRemote and readCheckoutContext handle remote formats, priority, and EN/SV non-repo errors", async () => {
  assert.equal(parseGithubRemote("https://github.com/acme/web.git"), "acme/web");
  assert.equal(parseGithubRemote("git@github.com:acme/web.git"), "acme/web");
  assert.equal(parseGithubRemote("ssh://git@github.com/acme/web"), "acme/web");
  assert.equal(parseGithubRemote("https://gitlab.com/acme/web.git"), null);

  const nonRepoEn = await readCheckoutContext("/tmp/nope", async () => {
    const e = new Error("fatal");
    e.stderr = "fatal: not a git repository (or any of the parent directories): .git";
    throw e;
  });
  assert.deepEqual(nonRepoEn, { branch: null, repos: [], linkedPr: null });

  const nonRepoSv = await readCheckoutContext("/tmp/nope", async () => {
    const e = new Error("ödesdigert");
    e.stderr = "ödesdigert: inte ett git-arkiv (eller någon av föräldrakatalogerna): .git";
    throw e;
  });
  assert.deepEqual(nonRepoSv, { branch: null, repos: [], linkedPr: null });

  const ctx = await readCheckoutContext("/repo", async (_cmd, args) => {
    if (args.includes("rev-parse")) return { stdout: "feat/prs\n" };
    if (args.includes("remote")) {
      return {
        stdout: [
          "origin\tgit@github.com:fork/web.git (fetch)",
          "upstream\thttps://github.com/acme/web.git (fetch)",
          "custom\tssh://git@github.com/other/web.git (fetch)",
        ].join("\n"),
      };
    }
    if (args.includes("branch.feat/prs.remote")) return { stdout: "custom\n" };
    if (args.includes("branch.feat/prs.herdr-pr")) return { stdout: "acme/web#12\n" };
    return { stdout: "" };
  });
  assert.deepEqual(ctx, {
    branch: "feat/prs",
    repos: ["acme/web", "other/web", "fork/web"],
    linkedPr: "acme/web#12",
  });
});

test("fetchPrSummaries normalizes ready, draft, merged, closed, conflicts, behind, auto, and failed-check states", async () => {
  const ready = await fetchPrSummaries(["acme/web#12"], { execFn: mockSinglePrExec(makeRawPr()) });
  assert.equal(ready.errors.length, 0);
  assert.equal(ready.prs[0].mergeBadge, "Ready");
  assert.deepEqual(ready.prs[0].blockers, []);
  assert.deepEqual(ready.prs[0].checks, { passed: 2, total: 2, failed: 0, pending: 0, state: "SUCCESS" });
  assert.deepEqual(ready.prs[0].reviews, { approved: 1, requested: 0, decision: "APPROVED" });
  assert.equal(ready.prs[0].unresolvedThreads, 0);
  // Deduped closingIssuesReferences (#101) + cross-repo body ref (acme/api#55), fenced code #999 ignored
  assert.deepEqual(
    ready.prs[0].linkedIssues.map((i) => `${i.relation}:${i.repo}#${i.number}:${i.title}`),
    ["Closes:acme/web#101:Track PRs per session", "Refs:acme/api#55:"],
  );

  const draft = await fetchPrSummaries(["acme/web#12"], {
    execFn: mockSinglePrExec(makeRawPr({ isDraft: true, mergeStateStatus: "DRAFT" })),
  });
  assert.equal(draft.prs[0].mergeBadge, "Draft");
  assert.equal(draft.prs[0].blockers.includes("Draft PR"), true);

  const merged = await fetchPrSummaries(["acme/web#12"], {
    execFn: mockSinglePrExec(makeRawPr({ state: "MERGED" })),
  });
  assert.equal(merged.prs[0].mergeBadge, "Merged");
  assert.deepEqual(merged.prs[0].blockers, []);

  const closed = await fetchPrSummaries(["acme/web#12"], {
    execFn: mockSinglePrExec(makeRawPr({ state: "CLOSED" })),
  });
  assert.equal(closed.prs[0].mergeBadge, "Closed");
  assert.deepEqual(closed.prs[0].blockers, []);

  const conflicts = await fetchPrSummaries(["acme/web#12"], {
    execFn: mockSinglePrExec(makeRawPr({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" })),
  });
  assert.equal(conflicts.prs[0].mergeBadge, "Conflicts");
  assert.equal(conflicts.prs[0].blockers.includes("Merge conflicts"), true);

  const behind = await fetchPrSummaries(["acme/web#12"], {
    execFn: mockSinglePrExec(makeRawPr({ mergeStateStatus: "BEHIND" })),
  });
  assert.equal(behind.prs[0].mergeBadge, "Behind");

  const auto = await fetchPrSummaries(["acme/web#12"], {
    execFn: mockSinglePrExec(makeRawPr({ autoMergeRequest: { mergeMethod: "SQUASH" } })),
  });
  assert.equal(auto.prs[0].mergeBadge, "Auto");

  const blocked = await fetchPrSummaries(["acme/web#12"], {
    execFn: mockSinglePrExec(
      makeRawPr({
        mergeStateStatus: "BLOCKED",
        reviewDecision: "CHANGES_REQUESTED",
        reviewRequests: { totalCount: 1, nodes: [{ requestedReviewer: { login: "carol" } }] },
        reviewThreads: { nodes: [{ isResolved: false }, { isResolved: false }, { isResolved: true }] },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  state: "FAILURE",
                  contexts: {
                    nodes: [
                      { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
                      { __typename: "CheckRun", name: "build", status: "IN_PROGRESS", conclusion: null },
                    ],
                  },
                },
              },
            },
          ],
        },
      }),
    ),
  });
  assert.equal(blocked.prs[0].mergeBadge, "Blocked");
  assert.deepEqual(blocked.prs[0].checks, { passed: 0, total: 2, failed: 1, pending: 1, state: "FAILURE" });
  assert.equal(blocked.prs[0].unresolvedThreads, 2);
  assert.deepEqual(blocked.prs[0].blockers, [
    "1 failed check",
    "1 pending check",
    "Changes requested",
    "2 unresolved threads",
  ]);
});

test("fetchPrDetail returns full normalized PR detail", async () => {
  const raw = makeRawPr({
    reviewRequests: { totalCount: 1, nodes: [{ requestedReviewer: { __typename: "User", login: "carol" } }] },
    reviewThreads: {
      nodes: [
        {
          id: "PRRT_1",
          path: "src/app.js",
          line: 42,
          isResolved: false,
          comments: {
            nodes: [
              {
                id: "PRRC_1",
                author: { login: "bob" },
                body: "Handle empty input",
                createdAt: "2026-12-17T09:00:00Z",
                url: "https://github.com/acme/web/pull/12#discussion_r1",
                diffHunk: "@@ -40,3 +40,5 @@",
              },
            ],
          },
        },
      ],
    },
    comments: {
      nodes: [
        {
          id: "IC_1",
          author: { login: "dave" },
          body: "Looks solid",
          createdAt: "2026-12-17T09:30:00Z",
          url: "https://github.com/acme/web/pull/12#issuecomment-1",
        },
      ],
    },
    files: {
      nodes: [{ path: "src/app.js", additions: 20, deletions: 4, changeType: "MODIFIED" }],
    },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: "FAILURE",
              contexts: {
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "unit-tests",
                    databaseId: 9876,
                    status: "COMPLETED",
                    conclusion: "FAILURE",
                    startedAt: "2026-12-17T09:00:00Z",
                    completedAt: "2026-12-17T09:01:30Z",
                    detailsUrl: "https://github.com/acme/web/actions/runs/1/job/9876",
                    checkSuite: { workflowRun: { workflow: { name: "CI" } } },
                    steps: { nodes: [{ name: "Run tests", conclusion: "FAILURE" }] },
                  },
                ],
              },
            },
          },
        },
      ],
    },
  });

  const detail = await fetchPrDetail("acme/web#12", { execFn: mockSinglePrExec(raw) });
  assert.equal(detail.body.includes("Implements backend."), true);
  assert.deepEqual(detail.reviewers, [
    { login: "bob", state: "APPROVED" },
    { login: "carol", state: "PENDING" },
  ]);
  assert.equal(detail.threads.length, 1);
  assert.equal(detail.threads[0].diffHunk, "@@ -40,3 +40,5 @@");
  assert.equal(detail.issueComments.length, 1);
  assert.deepEqual(detail.checkRuns[0], {
    name: "unit-tests",
    workflow: "CI",
    jobId: 9876,
    status: "COMPLETED",
    conclusion: "FAILURE",
    durationSec: 90,
    detailsUrl: "https://github.com/acme/web/actions/runs/1/job/9876",
    steps: [{ name: "Run tests", conclusion: "FAILURE" }],
  });
  assert.deepEqual(detail.files, [{ path: "src/app.js", additions: 20, deletions: 4, status: "MODIFIED" }]);
  assert.equal(detail.autoMergeEnabled, false);
  assert.equal(detail.viewerCanEnableAutoMerge, true);
  assert.deepEqual(detail.allowedMergeMethods, ["squash", "merge"]);
});

test("browsePrs supports numeric #N direct lookup and search scopes/states", async () => {
  const calls = [];
  const execFn = async (_cmd, args) => {
    calls.push(args);
    if (args.some((a) => a.includes("search("))) {
      return { stdout: JSON.stringify({ data: { search: { nodes: [makeRawPr()] } } }) };
    }
    return { stdout: JSON.stringify({ data: { repository: { pullRequest: makeRawPr({ number: 77 }) } } }) };
  };
  const gitExecFn = async (_cmd, args) => {
    if (args.includes("rev-parse")) return { stdout: "main\n" };
    if (args.includes("remote")) return { stdout: "origin\thttps://github.com/acme/web.git (fetch)\n" };
    return { stdout: "" };
  };

  const direct = await browsePrs({ scope: "repo", state: "open", query: "#77", cwd: "/repo" }, { execFn, gitExecFn });
  assert.equal(direct.repo, "acme/web");
  assert.equal(direct.prs[0].number, 77);

  const searched = await browsePrs({ scope: "involved", state: "draft", query: "auth" }, { execFn });
  assert.equal(searched.prs.length, 1);
  const qArg = calls.at(-1).find((a) => a.startsWith("q="));
  assert.equal(qArg, "q=is:pr involves:@me is:open is:draft auth sort:updated-desc");
});

test("detectBranchPrs combines branch.herdr-pr and gh pr list", async () => {
  const execFn = async (_cmd, args) => {
    if (args[0] === "pr" && args[1] === "list") {
      return { stdout: JSON.stringify([{ number: 12, url: "https://github.com/acme/web/pull/12" }]) };
    }
    return { stdout: JSON.stringify({ data: { repository: { pullRequest: makeRawPr({ number: 12 }) } } }) };
  };
  const gitExecFn = async (_cmd, args) => {
    if (args.includes("rev-parse")) return { stdout: "feat/prs\n" };
    if (args.includes("remote")) return { stdout: "origin\tgit@github.com:acme/web.git (fetch)\n" };
    if (args.includes("branch.feat/prs.herdr-pr")) return { stdout: "acme/web#12\n" };
    return { stdout: "" };
  };

  const detected = await detectBranchPrs({ cwd: "/repo" }, { execFn, gitExecFn });
  assert.equal(detected.branch, "feat/prs");
  assert.equal(detected.repo, "acme/web");
  assert.equal(detected.prs.length, 1);
  assert.equal(detected.prs[0].number, 12);
});

test("mergePr enforces --match-head-commit and enableAutoMerge uses GraphQL mutation (never gh pr merge --auto)", async () => {
  await assert.rejects(
    () => mergePr("acme/web#12", { method: "squash", headOid: "" }, { execFn: async () => ({ stdout: "" }) }),
    (err) => err.code === "INVALID",
  );

  const mergeCalls = [];
  await mergePr(
    "acme/web#12",
    { method: "squash", headOid: "deadbeef1234", subject: "Feat: PRs", body: "Summary" },
    {
      execFn: async (cmd, args) => {
        mergeCalls.push([cmd, args]);
        return { stdout: "" };
      },
    },
  );
  assert.equal(mergeCalls.length, 1);
  assert.deepEqual(mergeCalls[0][1], [
    "pr",
    "merge",
    "12",
    "--repo",
    "acme/web",
    "--squash",
    "--match-head-commit",
    "deadbeef1234",
    "--subject",
    "Feat: PRs",
    "--body",
    "Summary",
  ]);
  assert.equal(mergeCalls[0][1].includes("--auto"), false);

  const autoCalls = [];
  const autoExec = async (_cmd, args) => {
    autoCalls.push(args);
    if (args.some((a) => a.includes("pullRequest(number:"))) {
      return { stdout: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_node_99" } } } }) };
    }
    return {
      stdout: JSON.stringify({
        data: { enablePullRequestAutoMerge: { pullRequest: { id: "PR_node_99", autoMergeRequest: { mergeMethod: "REBASE" } } } },
      }),
    };
  };
  const enabled = await enableAutoMerge("acme/web#12", { method: "rebase" }, { execFn: autoExec });
  assert.equal(enabled.autoMergeEnabled, true);
  assert.equal(autoCalls.length, 2);
  assert.equal(autoCalls.some((a) => a.includes("--auto")), false);
  assert.equal(autoCalls[1].some((a) => a.includes("enablePullRequestAutoMerge")), true);
  assert.equal(autoCalls[1].includes("mergeMethod=REBASE"), true);

  const disabled = await disableAutoMerge("acme/web#12", {
    execFn: async (_cmd, args) => {
      if (args.some((a) => a.includes("pullRequest(number:"))) {
        return { stdout: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_node_99" } } } }) };
      }
      assert.equal(args.some((a) => a.includes("disablePullRequestAutoMerge")), true);
      return { stdout: JSON.stringify({ data: { disablePullRequestAutoMerge: { pullRequest: { id: "PR_node_99" } } } }) };
    },
  });
  assert.equal(disabled.autoMergeEnabled, false);
});

test("write helpers call expected gh CLI and GraphQL operations", async () => {
  const seen = [];
  const execFn = async (_cmd, args) => {
    seen.push(args);
    if (args[0] === "api") {
      return {
        stdout: JSON.stringify({
          data: {
            addPullRequestReviewThreadReply: { comment: { id: "C1", author: { login: "me" }, body: "Done", createdAt: "2026-12-17T00:00:00Z", url: "https://github.com/x" } },
            resolveReviewThread: { thread: { id: "T1", isResolved: true } },
            unresolveReviewThread: { thread: { id: "T1", isResolved: false } },
          },
        }),
      };
    }
    return { stdout: "https://github.com/acme/web/pull/12#issuecomment-2\n" };
  };

  const c = await commentPr("acme/web#12", { body: "LGTM" }, { execFn });
  assert.equal(c.ok, true);
  const r = await replyThread("acme/web#12", { threadId: "T1", body: "Done" }, { execFn });
  assert.equal(r.comment.id, "C1");
  const res = await setThreadResolved("acme/web#12", "T1", true, { execFn });
  assert.equal(res.isResolved, true);
  const unres = await setThreadResolved("acme/web#12", "T1", false, { execFn });
  assert.equal(unres.isResolved, false);
  await closePr("acme/web#12", { execFn });
  await reopenPr("acme/web#12", { execFn });
  await requestReview("acme/web#12", { reviewer: "@carol" }, { execFn });
  assert.equal(seen.at(-1).includes("carol"), true);
});

test("classifies GH_MISSING, GH_UNAUTH, and NETWORK errors", async () => {
  await assert.rejects(
    () =>
      fetchPrSummaries(["acme/web#12"], {
        execFn: async () => {
          const err = new Error("spawn gh ENOENT");
          err.code = "ENOENT";
          throw err;
        },
      }),
    (err) => err.code === "GH_MISSING",
  );

  await assert.rejects(
    () =>
      fetchPrSummaries(["acme/web#12"], {
        execFn: async () => {
          const err = new Error("exit 1");
          err.stderr = "To get started with GitHub CLI, please run: gh auth login";
          throw err;
        },
      }),
    (err) => err.code === "GH_UNAUTH",
  );

  await assert.rejects(
    () =>
      fetchPrSummaries(["acme/web#12"], {
        execFn: async () => {
          const err = new Error("killed");
          err.killed = true;
          err.signal = "SIGTERM";
          throw err;
        },
      }),
    (err) => err.code === "NETWORK",
  );
});

test("sanitizes non-http external URLs to null and validates explicitRepo in browsePrs", async () => {
  const raw = makeRawPr({
    closingIssuesReferences: {
      nodes: [
        {
          number: 5,
          title: "Malicious issue link",
          state: "OPEN",
          url: "javascript:alert(1)",
          repository: { nameWithOwner: "acme/web" },
        },
      ],
    },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: "FAILURE",
              contexts: {
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "evil-check",
                    status: "COMPLETED",
                    conclusion: "FAILURE",
                    detailsUrl: "file:///etc/passwd",
                    steps: { nodes: [] },
                  },
                  {
                    __typename: "StatusContext",
                    context: "evil-status",
                    state: "FAILURE",
                    targetUrl: "javascript:alert(2)",
                  },
                ],
              },
            },
          },
        },
      ],
    },
  });

  const detail = await fetchPrDetail("acme/web#12", { execFn: mockSinglePrExec(raw) });
  assert.equal(detail.linkedIssues[0].url, null);
  assert.equal(detail.checkRuns[0].detailsUrl, null);
  assert.equal(detail.checkRuns[1].detailsUrl, null);

  for (const badRepo of ["../evil", "acme/web is:public", "not-a-repo", "a/b/c"]) {
    await assert.rejects(
      () => browsePrs({ scope: "repo", repo: badRepo }, { execFn: async () => ({ stdout: "{}" }) }),
      (err) => err.code === "INVALID",
    );
  }
});
