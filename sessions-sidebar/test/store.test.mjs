import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createFolder,
  hideSession,
  loadState,
  moveSessionToFolder,
  pinSession,
  renameSession,
  saveState,
  setDefaultFilter,
  setDefaultFolder,
  setShowSubsessions,
  statePath,
  toggleFolderCollapsed,
  unhideSession,
  unpinSession,
  validateSessionKey,
} from "../bin/lib/store.mjs";

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sessions-store-"));
}

test("statePath uses appHome/data/sessions-sidebar/state.json", () => {
  assert.equal(
    statePath("/tmp/fake-home"),
    path.join("/tmp/fake-home", "data", "sessions-sidebar", "state.json"),
  );
});

test("loadState returns fresh v1 defaults when state.json does not exist", () => {
  const home = makeTempHome();
  try {
    const state = loadState(home);
    assert.equal(state.version, 1);
    assert.equal(state.defaultFolder, path.join(os.homedir(), "Documents"));
    assert.equal(state.defaultFilter, "active");
    assert.deepEqual(state.pins, []);
    assert.deepEqual(state.folders, []);
    assert.deepEqual(state.hidden, []);
    assert.equal(Object.getPrototypeOf(state.titles), null);
    assert.deepEqual({ ...state.titles }, {});
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("saveState writes atomically with 0700 dir and 0600 file permissions", () => {
  const home = makeTempHome();
  try {
    const input = {
      version: 1,
      defaultFolder: "/tmp/projects",
      defaultFilter: "all",
      pins: ["agy:abc-123"],
      folders: [{ id: "fld_1", name: "Work", collapsed: false, sessionIds: ["agy:abc-123"] }],
      titles: Object.assign(Object.create(null), { "agy:abc-123": "Custom Title" }),
      hidden: ["claude:old-1"],
    };
    saveState(home, input);

    const file = statePath(home);
    const dirMode = fs.statSync(path.dirname(file)).mode & 0o777;
    const fileMode = fs.statSync(file).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(fileMode, 0o600);

    // No temp files left behind
    const leftover = fs.readdirSync(path.dirname(file)).filter((f) => f.includes(".tmp-"));
    assert.deepEqual(leftover, []);

    const loaded = loadState(home);
    assert.equal(loaded.version, 1);
    assert.equal(loaded.defaultFolder, "/tmp/projects");
    assert.equal(loaded.defaultFilter, "all");
    assert.deepEqual(loaded.pins, ["agy:abc-123"]);
    assert.deepEqual(loaded.folders, [{ id: "fld_1", name: "Work", collapsed: false, sessionIds: ["agy:abc-123"] }]);
    assert.equal(Object.getPrototypeOf(loaded.titles), null);
    assert.equal(loaded.titles["agy:abc-123"], "Custom Title");
    assert.deepEqual(loaded.hidden, ["claude:old-1"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadState recovers corrupt JSON by renaming to state.json.corrupt-<ts>", () => {
  const home = makeTempHome();
  try {
    const file = statePath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not-valid-json", "utf8");

    const state = loadState(home);
    assert.equal(state.version, 1);
    assert.deepEqual(state.pins, []);
    assert.equal(fs.existsSync(file), false);

    const files = fs.readdirSync(path.dirname(file));
    assert.equal(files.some((f) => /^state\.json\.corrupt-\d+$/.test(f)), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("validateSessionKey rejects prototype-polluting and invalid keys, accepts valid keys", () => {
  assert.equal(validateSessionKey("agy:550e8400-e29b-41d4-a716-446655440000"), "agy:550e8400-e29b-41d4-a716-446655440000");
  assert.equal(validateSessionKey("live:t1/sub_0.1"), "live:t1/sub_0.1");
  assert.equal(validateSessionKey("  claude:abc-123  "), "claude:abc-123");

  const home = makeTempHome();
  try {
    const badKeys = [
      "",
      "   ",
      "__proto__",
      "constructor",
      "prototype",
      "bad key with spaces",
      "bad\nkey",
      "key$invalid",
      "x".repeat(221),
    ];
    for (const bad of badKeys) {
      assert.throws(() => validateSessionKey(bad), (err) => err.code === "INVALID");
      assert.throws(() => pinSession(home, bad), (err) => err.code === "INVALID");
      assert.throws(() => renameSession(home, bad, "Title"), (err) => err.code === "INVALID");
      assert.throws(() => hideSession(home, bad), (err) => err.code === "INVALID");
    }
    assert.throws(() => validateSessionKey(null), (err) => err.code === "INVALID");
    assert.throws(() => validateSessionKey(123), (err) => err.code === "INVALID");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadState strips prototype-polluting keys from persisted JSON", () => {
  const home = makeTempHome();
  try {
    const file = statePath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      '{"version":1,"pins":["__proto__","agy:ok-1"],"hidden":["constructor","claude:ok-2"],"titles":{"__proto__":"bad","prototype":"bad","constructor":"bad","agy:ok-1":"Good Title"}}',
      "utf8",
    );

    const state = loadState(home);
    assert.deepEqual(state.pins, ["agy:ok-1"]);
    assert.deepEqual(state.hidden, ["claude:ok-2"]);
    assert.equal(Object.getPrototypeOf(state.titles), null);
    assert.equal(Object.hasOwn(state.titles, "__proto__"), false);
    assert.equal(Object.hasOwn(state.titles, "constructor"), false);
    assert.equal(Object.hasOwn(state.titles, "prototype"), false);
    assert.equal(state.titles["agy:ok-1"], "Good Title");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("pinSession and unpinSession manage pins idempotently and unpin removes folder membership", () => {
  const home = makeTempHome();
  try {
    const s1 = pinSession(home, "agy:s-1");
    assert.deepEqual(s1.pins, ["agy:s-1"]);
    const s2 = pinSession(home, "agy:s-1");
    assert.deepEqual(s2.pins, ["agy:s-1"]);
    const s3 = pinSession(home, "claude:s-2");
    assert.deepEqual(s3.pins, ["agy:s-1", "claude:s-2"]);

    const s4 = unpinSession(home, "agy:s-1");
    assert.deepEqual(s4.pins, ["claude:s-2"]);
    const s5 = unpinSession(home, "agy:missing");
    assert.deepEqual(s5.pins, ["claude:s-2"]);

    // Folder-only pinned session (not in pins[]) is removed from folder.sessionIds on unpin
    const { folder } = createFolder(home, "Work");
    moveSessionToFolder(home, "claude:s-folder", folder.id);
    pinSession(home, "claude:s-both");
    moveSessionToFolder(home, "claude:s-both", folder.id);

    const afterFolderUnpin = unpinSession(home, "claude:s-folder");
    assert.deepEqual(afterFolderUnpin.folders.find((f) => f.id === folder.id).sessionIds, ["claude:s-both"]);

    const afterBothUnpin = unpinSession(home, "claude:s-both");
    assert.equal(afterBothUnpin.pins.includes("claude:s-both"), false);
    assert.deepEqual(afterBothUnpin.folders.find((f) => f.id === folder.id).sessionIds, []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("folders: createFolder, moveSessionToFolder, and toggleFolderCollapsed", () => {
  const home = makeTempHome();
  try {
    const { folder: f1 } = createFolder(home, "Active Projects");
    const { folder: f2 } = createFolder(home, "Archive");
    assert.equal(f1.name, "Active Projects");
    assert.equal(f1.collapsed, false);
    assert.deepEqual(f1.sessionIds, []);
    assert.notEqual(f1.id, f2.id);

    // Move session into f1
    let state = moveSessionToFolder(home, "agy:s-1", f1.id);
    assert.deepEqual(state.folders.find((f) => f.id === f1.id).sessionIds, ["agy:s-1"]);

    // Move same session into f2 (removes from f1)
    state = moveSessionToFolder(home, "agy:s-1", f2.id);
    assert.deepEqual(state.folders.find((f) => f.id === f1.id).sessionIds, []);
    assert.deepEqual(state.folders.find((f) => f.id === f2.id).sessionIds, ["agy:s-1"]);

    // Empty folderId removes from all folders
    state = moveSessionToFolder(home, "agy:s-1", "");
    assert.deepEqual(state.folders.find((f) => f.id === f2.id).sessionIds, []);

    // Toggle collapsed
    const t1 = toggleFolderCollapsed(home, f1.id);
    assert.equal(t1.folder.collapsed, true);
    const t2 = toggleFolderCollapsed(home, f1.id);
    assert.equal(t2.folder.collapsed, false);

    // Unknown folder throws INVALID
    assert.throws(() => moveSessionToFolder(home, "agy:s-1", "fld_nonexistent"), (err) => err.code === "INVALID");
    assert.throws(() => toggleFolderCollapsed(home, "fld_nonexistent"), (err) => err.code === "INVALID");
    assert.throws(() => createFolder(home, "   "), (err) => err.code === "INVALID");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("renameSession, hideSession, unhideSession, setDefaultFolder, setDefaultFilter", () => {
  const home = makeTempHome();
  try {
    let state = renameSession(home, "codex:c-1", "Refactor parser");
    assert.equal(state.titles["codex:c-1"], "Refactor parser");

    // Empty title clears override
    state = renameSession(home, "codex:c-1", "   ");
    assert.equal(Object.hasOwn(state.titles, "codex:c-1"), false);

    // Hide / unhide
    state = hideSession(home, "pi:p-1");
    assert.deepEqual(state.hidden, ["pi:p-1"]);
    state = hideSession(home, "pi:p-1");
    assert.deepEqual(state.hidden, ["pi:p-1"]);
    state = unhideSession(home, "pi:p-1");
    assert.deepEqual(state.hidden, []);

    // Default folder
    state = setDefaultFolder(home, "/tmp/my-workspace");
    assert.equal(state.defaultFolder, path.resolve("/tmp/my-workspace"));
    assert.throws(() => setDefaultFolder(home, ""), (err) => err.code === "INVALID");

    // Default filter
    state = setDefaultFilter(home, "closed");
    assert.equal(state.defaultFilter, "closed");
    state = setDefaultFilter(home, "all");
    assert.equal(state.defaultFilter, "all");
    assert.throws(() => setDefaultFilter(home, "bogus"), (err) => err.code === "INVALID");

    // Show subsessions toggle
    assert.equal(state.showSubsessions, false);
    state = setShowSubsessions(home, "true");
    assert.equal(state.showSubsessions, true);
    state = setShowSubsessions(home, false);
    assert.equal(state.showSubsessions, false);
    assert.throws(() => setShowSubsessions(home, "maybe"), (err) => err.code === "INVALID");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
