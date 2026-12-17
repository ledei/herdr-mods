import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  linkPr,
  listLinks,
  loadStore,
  resolveActiveSession,
  saveStore,
  storePath,
  unlinkPr,
} from "../bin/lib/store.mjs";

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "herdr-prs-store-"));
}

test("storePath uses appHome/data/prs/sessions.json", () => {
  assert.equal(storePath("/tmp/fake-home"), path.join("/tmp/fake-home", "data", "prs", "sessions.json"));
});

test("loadStore returns empty v1 schema when file does not exist", () => {
  const home = makeTempHome();
  try {
    const store = loadStore(home);
    assert.equal(store.version, 1);
    assert.equal(Object.getPrototypeOf(store.sessions), null);
    assert.deepEqual({ ...store.sessions }, {});
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("saveStore writes atomically with 0700 dir and 0600 file permissions", () => {
  const home = makeTempHome();
  try {
    const data = {
      version: 1,
      sessions: {
        "chat:c-1": [{ host: "github", repo: "acme/web", number: 42, linkedAt: 1797500000000 }],
      },
    };
    saveStore(home, data);

    const file = storePath(home);
    const dirMode = fs.statSync(path.dirname(file)).mode & 0o777;
    const fileMode = fs.statSync(file).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(fileMode, 0o600);
    const loaded = loadStore(home);
    assert.equal(loaded.version, 1);
    assert.deepEqual({ ...loaded.sessions }, data.sessions);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadStore recovers corrupt JSON by renaming to sessions.json.corrupt-<ts>", () => {
  const home = makeTempHome();
  try {
    const file = storePath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not-valid-json", "utf8");

    const store = loadStore(home);
    assert.equal(store.version, 1);
    assert.deepEqual({ ...store.sessions }, {});
    assert.equal(fs.existsSync(file), false);

    const files = fs.readdirSync(path.dirname(file));
    assert.equal(files.some((f) => /^sessions\.json\.corrupt-\d+$/.test(f)), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("linkPr, listLinks, unlinkPr deduplicate case-insensitively and isolate sessions", () => {
  const home = makeTempHome();
  try {
    const r1 = linkPr(home, "chat:c-1", { host: "github", repo: "Acme/Web", number: 12, linkedAt: 100 });
    assert.equal(r1.added, true);
    assert.equal(r1.links.length, 1);

    const r2 = linkPr(home, "chat:c-1", { host: "github", repo: "acme/web", number: 12, linkedAt: 200 });
    assert.equal(r2.added, false);
    assert.equal(r2.links.length, 1);
    assert.equal(r2.linked.linkedAt, 100);

    linkPr(home, "chat:c-2", { host: "github", repo: "acme/api", number: 99, linkedAt: 300 });
    assert.equal(listLinks(home, "chat:c-1").length, 1);
    assert.equal(listLinks(home, "chat:c-2").length, 1);

    const u1 = unlinkPr(home, "chat:c-1", { host: "github", repo: "acme/web", number: 12 });
    assert.equal(u1.removed, true);
    assert.deepEqual(u1.links, []);
    assert.deepEqual(listLinks(home, "chat:c-1"), []);
    assert.equal(listLinks(home, "chat:c-2").length, 1);

    const u2 = unlinkPr(home, "chat:c-1", { host: "github", repo: "acme/web", number: 12 });
    assert.equal(u2.removed, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("resolveActiveSession honors explicit session, HERDR_CHAT_ID, focused chat pane, and tab fallback", () => {
  const home = makeTempHome();
  const prevEnv = process.env.HERDR_CHAT_ID;
  try {
    delete process.env.HERDR_CHAT_ID;
    assert.equal(resolveActiveSession({ session: "  chat:explicit  ", appHome: home }), "chat:explicit");

    process.env.HERDR_CHAT_ID = "c-env";
    assert.equal(resolveActiveSession({ appHome: home }), "chat:c-env");
    delete process.env.HERDR_CHAT_ID;

    fs.writeFileSync(
      path.join(home, "shared.json"),
      JSON.stringify({
        "herdr-chat.panes": {
          p1: { pane: "p1", chat: "c-focused", terminal: "t1" },
          p2: { pane: "p2", chat: "c-tab", tab: "tb-2" },
        },
      }),
      "utf8",
    );

    const fromFocused = resolveActiveSession({
      appHome: home,
      execFileSync: () => JSON.stringify({ focused_pane: "p1", tab: "tb-1" }),
    });
    assert.equal(fromFocused, "chat:c-focused");

    const fromActiveTabPane = resolveActiveSession({
      appHome: home,
      execFileSync: () => JSON.stringify({ focused_pane: "p-other", tab: "tb-2" }),
    });
    assert.equal(fromActiveTabPane, "chat:c-tab");

    const fromTabFallback = resolveActiveSession({
      appHome: home,
      execFileSync: () => JSON.stringify({ focused_pane: "p-term", tab: "tb-99" }),
    });
    assert.equal(fromTabFallback, "tab:tb-99");

    const onError = resolveActiveSession({
      appHome: home,
      execFileSync: () => {
        throw new Error("herdr-app unavailable");
      },
    });
    assert.equal(onError, null);
  } finally {
    if (prevEnv === undefined) delete process.env.HERDR_CHAT_ID;
    else process.env.HERDR_CHAT_ID = prevEnv;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("rejects prototype-polluting and invalid session keys", () => {
  const home = makeTempHome();
  try {
    for (const bad of ["__proto__", "constructor", "prototype", "bad/key", "bad key", "x".repeat(201)]) {
      assert.throws(() => listLinks(home, bad), (err) => err.code === "INVALID");
      assert.throws(() => linkPr(home, bad, { repo: "acme/web", number: 1 }), (err) => err.code === "INVALID");
      assert.throws(() => unlinkPr(home, bad, { repo: "acme/web", number: 1 }), (err) => err.code === "INVALID");
      assert.throws(() => resolveActiveSession({ session: bad, appHome: home }), (err) => err.code === "INVALID");
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
