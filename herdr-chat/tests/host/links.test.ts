// A link clicked in an answer (herdr-app/mods/chat/links.js): a web page, a local file (with its line), or refused.
// The box is Linux: the Windows forms an agent writes (file:///C:/…, UNC) are only checked here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BROWSER_OPEN_KEY, findBrowserPanel, linkTarget, openWebUrl } from "../../herdr-app/mods/chat/links.js";

const file = (path: string, line: number | null = null) => ({ kind: "file", path, line });

test("links: web pages stay web pages", () => {
  assert.deepEqual(linkTarget("https://example.com/a?b#c"), { kind: "web", url: "https://example.com/a?b#c" });
  assert.deepEqual(linkTarget("HTTP://example.com"), { kind: "web", url: "HTTP://example.com" });
});

test("links: file:// URLs become local paths, decoded, with a line anchor", () => {
  assert.deepEqual(linkTarget("file:///tmp/x/notes.md"), file("/tmp/x/notes.md"));
  assert.deepEqual(linkTarget("file://localhost/tmp/a%20b.md"), file("/tmp/a b.md"));
  assert.deepEqual(linkTarget("file:///C:/Users/me/notes/2026-12-07_notes.md"), file("C:/Users/me/notes/2026-12-07_notes.md"));
  assert.deepEqual(linkTarget("file:///home/me/src/a.ts#L12"), file("/home/me/src/a.ts", 12));
  assert.deepEqual(linkTarget("file:///home/me/src/a.ts#L12-L20"), file("/home/me/src/a.ts", 12));
  assert.deepEqual(linkTarget("file:///tmp/100%.md"), file("/tmp/100%.md"), "a bad escape is kept, not thrown");
});

test("links: bare paths, as Claude Code and Codex write them, open relative to the chat", () => {
  assert.deepEqual(linkTarget("/abs/path.ts#L5"), file("/abs/path.ts", 5));
  assert.deepEqual(linkTarget("src/rel.ts"), file("src/rel.ts"));
  assert.deepEqual(linkTarget("./src/rel.ts:42"), file("./src/rel.ts", 42));
  assert.deepEqual(linkTarget("src/rel.ts:42:7"), file("src/rel.ts", 42));
  assert.deepEqual(linkTarget("C:\\work\\a.ts"), file("C:\\work\\a.ts"));
  assert.deepEqual(linkTarget("main.js:42"), file("main.js", 42), "a file name with a line is not a scheme");
  assert.deepEqual(linkTarget("README.md:10:3"), file("README.md", 10));
  assert.deepEqual(linkTarget("Makefile:12"), file("Makefile", 12));
});

test("links: a fragment that isn't a line is dropped, not kept in the path", () => {
  assert.deepEqual(linkTarget("docs/setup.md#install"), file("docs/setup.md"));
  assert.deepEqual(linkTarget("file:///tmp/a.md#intro"), file("/tmp/a.md"));
  assert.deepEqual(linkTarget("file:///tmp/a%23b.md#L3"), file("/tmp/a#b.md", 3), "an escaped # is part of the name");
});

test("links: network paths, other schemes and in-page anchors are refused", () => {
  for (const url of ["file://server/share/a.md", "file:////server/share/a.md", "\\\\server\\share\\a.md", "//server/a.md",
    "mailto:a@b.c", "javascript:alert(1)", "vscode://file/x", "ftp://example.com/a", "#section", "", "file://"]) {
    assert.equal(linkTarget(url).kind, "refused", url);
  }
});

test("openWebUrl routes to Browser mod when present in layout and falls back to cx.open_url otherwise", () => {
  const shared = new Map<string, unknown>();
  const runs: Array<[string, unknown]> = [];
  const external: string[] = [];
  const tree = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", children: [{ id: "files" }, { id: "browser" }] }] }] };

  assert.deepEqual(findBrowserPanel(tree), { child: "browser", stack: "panel-body", panel: "panel" });
  const modeInApp = openWebUrl("https://example.com/docs", { open_url: (u) => external.push(u) }, {
    layout: () => tree,
    setShared: (k, v) => { shared.set(k, v); },
    run: (cmd, args) => { runs.push([cmd, args]); },
  });
  assert.equal(modeInApp, "browser");
  assert.equal((shared.get(BROWSER_OPEN_KEY) as { url?: string } | undefined)?.url, "https://example.com/docs");
  assert.deepEqual(runs, [
    ["layout.select", { stack: "panel-body", child: "browser" }],
    ["layout.show", { id: "panel" }],
  ]);
  assert.equal(external.length, 0);

  const customTree = { id: "root", children: [{ id: "right-stack", children: [{ id: "web-pane", mod: "browser" }] }] };
  assert.deepEqual(findBrowserPanel(customTree), { child: "web-pane", stack: "right-stack", panel: "panel" });

  runs.length = 0;
  const external2: string[] = [];
  const noBrowser = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", children: [{ id: "files" }] }] }] };
  assert.equal(findBrowserPanel(noBrowser), null);
  const modeExt = openWebUrl("https://example.com/ext", { open_url: (u) => external2.push(u) }, {
    layout: () => noBrowser,
    setShared: (k, v) => { shared.set(k, v); },
    run: (cmd, args) => { runs.push([cmd, args]); },
  });
  assert.equal(modeExt, "external");
  assert.deepEqual(external2, ["https://example.com/ext"]);
  assert.equal(runs.length, 0);
});
