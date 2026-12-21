// The worker brief tells every worker how to use the side panel (step 9 follow-up).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWorkerBrief } from "../lib/store.mjs";

const brief = (role) => buildWorkerBrief({ swarmId: "q", name: "w", role, workspace: "worktree", cwd: "/tmp/w", brief: "do it", logPath: "/tmp/w.log" });

test("the brief has one panel rule: take with --why for the person's page, own tab otherwise, no Atelier for reviewers", () => {
  for (const role of ["worker", "reviewer"]) {
    const b = brief(role);
    const rule = b.split("\n").find((l) => l.includes("herdr-panel take"));
    assert.ok(rule, role);
    assert.match(rule, /--why/);
    assert.match(rule, /herdr-panel open browser --new/);
    assert.match(rule, /Reviewers and verifiers never use Atelier/);
    assert.match(rule, /Plan tab/);
    assert.equal(/\u2014/.test(b), false, "no em dashes");
  }
  assert.ok(brief("worker").trim().endsWith("</swarm>"));
});
