// install.sh adds the side panel to the person's own layouts (layout.mjs): a personal copy of Herdr's main, and their
// layouts that have a panel; never Herdr's files.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { patch, copyOf, ours, preserveSpaces, preserveQuestPill, applySessionsSidebar, HEADER } from "../layout.mjs";

// fixtures/main.json is Herdr's shipped `main` layout (Apache-2.0, herdrdev/herdr-app) with its options cut to one;
// personal.json is a personal layout of shipped mods whose status bar is a bare block.
const load = (f) => JSON.parse(fs.readFileSync(new URL(`fixtures/${f}`, import.meta.url), "utf8"));
const MAIN = load("main.json"), PERSONAL = load("personal.json");
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const ALL = ["browser", "atelier", "ios-sim", "prs", "usage-limits"];

test("main's copy: a block per installed panel mod, the header, Browser's links, the usage bar; its options kept", () => {
  const copy = copyOf(MAIN, "main");
  assert.equal(copy.title, "Herdr + mods");
  assert.deepEqual(copy.options, MAIN.options);
  const t = patch(copy, ALL).tree, body = find(t, "panel-body");
  assert.deepEqual(body.children.map((c) => c.id), ["files", "changes", "browser", "atelier", "simulator", "prs"]);
  assert.deepEqual(find(t, "simulator").content, { mod: "ios-sim" });
  assert.deepEqual(find(t, "prs").content, { mod: "prs" });
  assert.deepEqual(body.header, HEADER);
  assert.deepEqual(t.link_handlers, ["browser"]);
  const bottom = find(t, "work-bottom");
  assert.equal(bottom.size.px, 28);
  assert.deepEqual(bottom.children, [{ id: "usage-limits", type: "block", content: { mod: "usage-limits" }, size: { weight: 1 }, min: 130 }]);
  assert.equal(find(t, "panel").max, 2400, "Atelier's canvas takes the room by weight");
  assert.deepEqual(MAIN, load("main.json"), "the input is not changed");
});

test("only installed mods join; without usage-limits the bottom row stays as it was", () => {
  const t = patch(copyOf(MAIN, "main"), ["browser"]).tree;
  assert.deepEqual(find(t, "panel-body").children.map((c) => c.id), ["files", "changes", "browser"]);
  assert.equal(find(t, "panel").max, 900, "no Atelier: the max stays");
  assert.deepEqual(find(t, "work-bottom"), find(MAIN, "work-bottom"));
  const none = patch(MAIN, []).tree;
  assert.equal(none.link_handlers, undefined);
  assert.deepEqual(find(none, "panel-body").header, HEADER, "the header comes even before a panel mod is installed");
});

test("a second run changes nothing", () => {
  for (const tree of [copyOf(MAIN, "main"), PERSONAL]) {
    const once = patch(tree, ALL).tree;
    assert.deepEqual(patch(once, ALL).tree, once);
  }
});

test("a personal layout whose status bar is a bare block: the panel parts, and a note instead of the usage bar", () => {
  const r = patch(PERSONAL, ALL);
  assert.deepEqual(find(r.tree, "panel-body").children.map((c) => c.id), ["files", "changes", "browser", "atelier", "simulator", "prs"]);
  assert.deepEqual(find(r.tree, "status"), find(PERSONAL, "status"));
  assert.deepEqual(r.notes, ["no work-bottom or status row: no usage-limits bar"]);
});

test("a status row gets the usage bar beside the status; one already there is not added twice", () => {
  const t = structuredClone(PERSONAL), work = find(t, "work");
  work.children = work.children.map((c) => (c.id === "status" ? { id: "status-row", type: "row", size: { px: 28 }, children: [{ ...c, size: { weight: 1 } }] } : c));
  const once = patch(t, ALL).tree;
  assert.deepEqual(find(once, "status-row").children.map((c) => c.id), ["status", "usage-limits"]);
  assert.deepEqual(patch(once, ALL).tree, once);
});

test("a layout without a side panel is left alone, with a note", () => {
  const t = { id: "root", type: "row", children: [{ id: "main", type: "block", content: { tab: "active" } }] };
  const r = patch(t, ALL);
  assert.deepEqual(r.tree, t);
  assert.match(r.notes[0], /no side panel/);
});

test("a panel with its own header keeps it, with a note", () => {
  const t = structuredClone(PERSONAL);
  find(t, "panel-body").header = "tabs";
  const r = patch(t, ["browser"]);
  assert.equal(find(r.tree, "panel-body").header, "tabs");
  assert.match(r.notes[0], /header of its own/);
});

test("an old layout is ours to remove when it uses a tab bar we no longer ship, or matches a shipped version", () => {
  const old = { id: "root", children: [{ id: "tabs", type: "block", content: { mod: "tabs-atelier" } }] };
  assert.equal(ours(old, false), true);
  assert.equal(ours(PERSONAL, false), false);
  assert.equal(ours(PERSONAL, true), true);
});

// The CLI install.sh runs, on a throwaway home: node layout.mjs <home> <repo>.
function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "layout-"));
  fs.mkdirSync(path.join(h, "layouts/.state"), { recursive: true });
  for (const m of ["browser", "atelier", "sheet-tabs"]) { fs.mkdirSync(path.join(h, "mods", m), { recursive: true }); fs.writeFileSync(path.join(h, "mods", m, "mod.json"), "{}"); }
  fs.writeFileSync(path.join(h, "installed.json"), JSON.stringify({ "layout:main": {}, files: {} }));
  fs.writeFileSync(path.join(h, "layouts/main.json"), JSON.stringify(MAIN));
  fs.writeFileSync(path.join(h, "layouts/office.json"), JSON.stringify(PERSONAL));
  fs.writeFileSync(path.join(h, "layouts/plain.json"), JSON.stringify({ id: "root", type: "row", children: [] }));
  fs.writeFileSync(path.join(h, "layouts/browser.json"), JSON.stringify({ id: "root", children: [{ id: "tabs", content: { mod: "tabs-browser" } }] }));
  fs.writeFileSync(path.join(h, "layouts/browser.svg"), "<svg/>");
  fs.writeFileSync(path.join(h, "layouts/.state/browser.json"), "{}");
  fs.writeFileSync(path.join(h, "layouts/atelier.json"), JSON.stringify({ id: "root", children: [{ id: "tabs", content: { mod: "tabs-atelier" } }] }));
  fs.writeFileSync(path.join(h, "layouts/ios-sim.json"), JSON.stringify(PERSONAL)); // a person's own layout by that name
  fs.writeFileSync(path.join(h, "shared.json"), JSON.stringify({ layout: "atelier" }));
  return h;
}
const cli = (h, extraArgs = []) => execFileSync(process.execPath, [new URL("../layout.mjs", import.meta.url).pathname, h, "/nonexistent", ...extraArgs], { encoding: "utf8", env: { ...process.env, HERDR_APP_HOME: h } });
const ls = (h, d = "layouts") => fs.readdirSync(path.join(h, d)).sort();

test("cli: copies main, patches the personal layouts, removes our old ones (not the one on screen), backs up; a rerun writes nothing", () => {
  const h = home(), mainBefore = fs.readFileSync(path.join(h, "layouts/main.json"), "utf8");
  const out = cli(h);
  assert.equal(fs.readFileSync(path.join(h, "layouts/main.json"), "utf8"), mainBefore, "Herdr's main is never written");
  const copy = JSON.parse(fs.readFileSync(path.join(h, "layouts/herdr-mods-main.json"), "utf8"));
  assert.equal(copy.title, "Herdr + mods");
  assert.deepEqual(find(copy, "panel-body").children.map((c) => c.id), ["files", "changes", "browser", "atelier"]);
  assert.ok(find(JSON.parse(fs.readFileSync(path.join(h, "layouts/office.json"), "utf8")), "browser"));
  assert.match(out, /Layout plain: no side panel/);
  // browser.json is ours: gone with its preview and clicks. atelier.json is on screen and Herdr (no window here) didn't
  // switch away: kept. ios-sim.json is the person's own: kept.
  assert.deepEqual(ls(h), [".state", "atelier.json", "herdr-mods-main.json", "ios-sim.json", "main.json", "office.json", "plain.json"]);
  assert.deepEqual(ls(h, "layouts/.state"), []);
  assert.match(out, /atelier: on screen/);
  const [b] = ls(h, "backups");
  assert.deepEqual(ls(h, `backups/${b}/layouts`), [".state", "browser.json", "browser.svg", "ios-sim.json", "office.json"]);
  const again = cli(h);
  assert.doesNotMatch(again, /Backups/);
  assert.match(again, /herdr-mods-main: up to date/);
  // Herdr or the person formats a patched layout their way: still up to date, not rewritten.
  const office = path.join(h, "layouts/office.json"), minified = JSON.stringify(JSON.parse(fs.readFileSync(office, "utf8")));
  fs.writeFileSync(office, minified);
  assert.match(cli(h), /office: up to date/);
  assert.equal(fs.readFileSync(office, "utf8"), minified);
  fs.rmSync(h, { recursive: true });
});

test("uses sheet-tabs-mods when installed and keeps sheet-tabs otherwise", () => {
  const withMods = patch(copyOf(MAIN, "main"), [...ALL, "sheet-tabs-mods"]).tree;
  assert.equal(find(withMods, "tabs").content.mod, "sheet-tabs-mods");
  const withoutMods = patch(copyOf(MAIN, "main"), ALL).tree;
  assert.equal(find(withoutMods, "tabs").content.mod, "sheet-tabs");
});

test("patch preserves herdr-chat slots alongside herdr-mods panel slots across repeated runs", () => {
  const tree = copyOf(MAIN, "main");
  tree.terminal_menu = "chat-menu";
  tree.link_handlers = ["chat-links"];
  tree.floating = [
    { id: "new-chat", content: { mod: "new-chat" } },
    { id: "new-chat-commands", edge: "bottom", align: "start", content: { mod: "new-chat", props: { role: "commands" } } },
  ];
  const agents = find(tree, "agents");
  const chatSideContent = {
    mod: "chat-side",
    props: { part: "agents", replaces: { mod: "sheet-side", props: { part: "agents" } } },
  };
  agents.content = structuredClone(chatSideContent);
  find(tree, "panel-body").children.push({ id: "chat", type: "block", content: { mod: "chat" } });

  const installed = [...ALL, "sheet-tabs-mods"];
  const once = patch(tree, installed).tree;
  const twice = patch(once, installed).tree;

  assert.deepEqual(twice, once, "repeated patch() is idempotent");
  assert.equal(once.terminal_menu, "chat-menu");
  assert.deepEqual(once.link_handlers, ["chat-links", "browser"]);
  assert.deepEqual(once.floating, tree.floating);
  assert.deepEqual(find(once, "agents").content, chatSideContent);
  assert.deepEqual(find(once, "chat").content, { mod: "chat" });
  assert.deepEqual(
    find(once, "panel-body").children.map((c) => c.id),
    ["files", "changes", "chat", "browser", "atelier", "simulator", "prs"],
  );
  assert.deepEqual(find(once, "panel-body").header, HEADER);
  assert.equal(find(once, "panel").max, 2400);
  assert.equal(find(once, "tabs").content.mod, "sheet-tabs-mods");
  assert.deepEqual(
    find(once, "work-bottom").children,
    [{ id: "usage-limits", type: "block", content: { mod: "usage-limits" }, size: { weight: 1 }, min: 130 }],
  );

  // Also preserves chat-agents + chat-* menu + custom chat tabs block without clobbering.
  const personalChat = structuredClone(PERSONAL);
  personalChat.terminal_menu = "chat-custom-menu";
  find(personalChat, "sidebar-lists").children.push({
    id: "agents",
    type: "block",
    content: { mod: "chat-agents", props: { replaces: { mod: "agents" } } },
  });
  find(personalChat, "tabs").content = { mod: "chat", props: { view: "tabs" } };
  const patchedPersonal = patch(personalChat, installed).tree;
  assert.equal(patchedPersonal.terminal_menu, "chat-custom-menu");
  assert.deepEqual(find(patchedPersonal, "agents").content, { mod: "chat-agents", props: { replaces: { mod: "agents" } } });
  assert.deepEqual(find(patchedPersonal, "tabs").content, { mod: "chat", props: { view: "tabs" } });
  assert.deepEqual(patch(patchedPersonal, installed).tree, patchedPersonal);
});

test("ours never misclassifies a layout containing herdr-chat as an obsolete herdr-mods layout", () => {
  const variants = [
    { id: "root", terminal_menu: "chat-menu", children: [{ id: "tabs", content: { mod: "tabs-browser" } }] },
    { id: "root", floating: [{ id: "new-chat", content: { mod: "new-chat" } }], children: [{ id: "tabs", content: { mod: "tabs-atelier" } }] },
    { id: "root", children: [{ id: "tabs", content: { mod: "herdr-mods-tabs" } }, { id: "agents", content: { mod: "chat-side", props: { part: "agents" } } }] },
    { id: "root", children: [{ id: "tabs", content: { mod: "tabs-browser" } }, { id: "agents", content: { mod: "chat-agents" } }] },
    { id: "root", children: [{ id: "tabs", content: { mod: "tabs-browser" } }, { id: "pane", content: { mod: "chat" } }] },
  ];
  for (const tree of variants) {
    assert.equal(ours(tree, false), false);
    assert.equal(ours(tree, true), false);
  }
});

test("cli preserves herdr-chat slots in herdr-mods-main and avoids removing old layouts with herdr-chat", () => {
  const h = home();
  for (const m of ["ios-sim", "usage-limits", "sheet-tabs-mods"]) {
    fs.mkdirSync(path.join(h, "mods", m), { recursive: true });
    fs.writeFileSync(path.join(h, "mods", m, "mod.json"), "{}");
  }
  // Seed an existing herdr-mods-main layout already patched by herdr-chat, plus an old browser layout with herdr-chat.
  const chatMain = patch(copyOf(MAIN, "main"), ["browser", "atelier", "ios-sim", "usage-limits", "sheet-tabs-mods"]).tree;
  chatMain.terminal_menu = "chat-menu";
  chatMain.link_handlers = ["chat-links", "browser"];
  chatMain.floating = [
    { id: "new-chat", content: { mod: "new-chat" } },
    { id: "new-chat-commands", edge: "bottom", align: "start", content: { mod: "new-chat", props: { role: "commands" } } },
  ];
  find(chatMain, "agents").content = {
    mod: "chat-side",
    props: { part: "agents", replaces: { mod: "sheet-side", props: { part: "agents" } } },
  };
  find(chatMain, "panel-body").children.push({ id: "chat-pane", type: "block", content: { mod: "chat" } });
  fs.writeFileSync(path.join(h, "layouts/herdr-mods-main.json"), JSON.stringify(chatMain, null, 2) + "\n");
  fs.writeFileSync(path.join(h, "layouts/browser.json"), JSON.stringify({
    id: "root",
    terminal_menu: "chat-menu",
    children: [{ id: "tabs", content: { mod: "tabs-browser" } }],
  }));

  const out = cli(h);
  assert.match(out, /herdr-mods-main: up to date/);
  const after = JSON.parse(fs.readFileSync(path.join(h, "layouts/herdr-mods-main.json"), "utf8"));
  assert.deepEqual(after, chatMain);
  assert.ok(fs.existsSync(path.join(h, "layouts/browser.json")), "browser.json with herdr-chat is preserved");

  const again = cli(h);
  assert.match(again, /herdr-mods-main: up to date/);
  assert.doesNotMatch(again, /Backups/);
  fs.rmSync(h, { recursive: true });
});

test("preserveSpaces and cli keep installed custom spaces sidebar mod on regenerated herdr-mods-main", () => {
  const custom = { mod: "better-sidebar", props: { compact: true } };
  const existing = copyOf(MAIN, "main");
  find(existing, "spaces").content = structuredClone(custom);

  const kept = preserveSpaces(copyOf(MAIN, "main"), existing, ["better-sidebar"]);
  assert.deepEqual(find(kept, "spaces").content, custom);

  const dropped = preserveSpaces(copyOf(MAIN, "main"), existing, ["browser"]);
  assert.deepEqual(find(dropped, "spaces").content, find(MAIN, "spaces").content, "uninstalled sidebar mod falls back to shipped sheet-side");

  const h = home();
  fs.mkdirSync(path.join(h, "mods", "better-sidebar"), { recursive: true });
  fs.writeFileSync(path.join(h, "mods", "better-sidebar", "mod.json"), "{}");
  fs.mkdirSync(path.join(h, "mods", "prs"), { recursive: true });
  fs.writeFileSync(path.join(h, "mods", "prs", "mod.json"), "{}");
  const seeded = patch(copyOf(MAIN, "main"), ["browser", "atelier"]).tree;
  find(seeded, "spaces").content = structuredClone(custom);
  fs.writeFileSync(path.join(h, "layouts/herdr-mods-main.json"), JSON.stringify(seeded, null, 2) + "\n");

  cli(h);
  const after = JSON.parse(fs.readFileSync(path.join(h, "layouts/herdr-mods-main.json"), "utf8"));
  assert.deepEqual(find(after, "spaces").content, custom);
  assert.ok(find(after, "prs"), "newly installed prs mod still joins the regenerated layout");
  assert.match(cli(h), /herdr-mods-main: up to date/);
  fs.rmSync(h, { recursive: true });
});

test("applySessionsSidebar replaces sidebar-lists when enabled and installed, keeping chrome, herdr-chat, and panel intact", () => {
  const target = patch(copyOf(MAIN, "main"), [...ALL, "sessions-sidebar"]).tree;
  target.terminal_menu = "chat-menu";
  target.floating = [
    { id: "new-chat", content: { mod: "new-chat" } },
    { id: "new-chat-commands", edge: "bottom", align: "start", content: { mod: "new-chat", props: { role: "commands" } } },
  ];
  find(target, "panel-body").children.push({ id: "chat", type: "block", content: { mod: "chat" } });

  const sidebarTopBefore = structuredClone(find(target, "sidebar-top"));
  const sidebarFooterBefore = structuredClone(find(target, "sidebar-footer"));
  const panelBodyBefore = structuredClone(find(target, "panel-body"));
  const floatingBefore = structuredClone(target.floating);

  const out = applySessionsSidebar(target, null, [...ALL, "sessions-sidebar"], { enable: true });

  assert.deepEqual(find(out, "sidebar-lists").children, [
    { id: "sessions", type: "block", size: { weight: 1 }, min: 90, content: { mod: "sessions-sidebar" } },
  ]);
  assert.deepEqual(find(out, "sidebar-top"), sidebarTopBefore);
  assert.deepEqual(find(out, "sidebar-footer"), sidebarFooterBefore);
  assert.equal(out.terminal_menu, "chat-menu");
  assert.deepEqual(out.floating, floatingBefore);
  assert.deepEqual(find(out, "panel-body"), panelBodyBefore);

  // When sessions-sidebar is not installed, enable: true leaves sidebar-lists untouched.
  const uninstalled = applySessionsSidebar(copyOf(MAIN, "main"), null, ALL, { enable: true });
  assert.deepEqual(find(uninstalled, "sidebar-lists"), find(MAIN, "sidebar-lists"));
});

test("applySessionsSidebar preserves active sessions-sidebar across reinstalls when enable is false", () => {
  const existing = applySessionsSidebar(copyOf(MAIN, "main"), null, ["sessions-sidebar"], { enable: true });
  const regenerated = applySessionsSidebar(copyOf(MAIN, "main"), existing, ["sessions-sidebar"], { enable: false });

  assert.deepEqual(find(regenerated, "sidebar-lists").children, [
    { id: "sessions", type: "block", size: { weight: 1 }, min: 90, content: { mod: "sessions-sidebar" } },
  ]);

  // If sessions-sidebar is later uninstalled, regenerated copy falls back to shipped sheet-side.
  const uninstalled = applySessionsSidebar(copyOf(MAIN, "main"), existing, ["browser"], { enable: false });
  assert.deepEqual(find(uninstalled, "sidebar-lists"), find(MAIN, "sidebar-lists"));
});

test("applySessionsSidebar keeps better-sidebar and agents untouched when enable is false", () => {
  const custom = { mod: "better-sidebar", props: { compact: true } };
  const existing = copyOf(MAIN, "main");
  find(existing, "spaces").content = structuredClone(custom);

  const target = preserveSpaces(copyOf(MAIN, "main"), existing, ["better-sidebar", "sessions-sidebar"]);
  const out = applySessionsSidebar(target, existing, ["better-sidebar", "sessions-sidebar"], { enable: false });

  assert.deepEqual(find(out, "sidebar-lists").children.map((c) => c.id), ["spaces", "agents"]);
  assert.deepEqual(find(out, "spaces").content, custom);
  assert.deepEqual(find(out, "agents").content, find(MAIN, "agents").content);
});

test("cli --enable-sessions-sidebar activates sessions-sidebar and subsequent runs preserve it idempotently", () => {
  const h = home();
  fs.mkdirSync(path.join(h, "mods", "sessions-sidebar"), { recursive: true });
  fs.writeFileSync(path.join(h, "mods", "sessions-sidebar", "mod.json"), "{}");

  // Seed existing herdr-mods-main with herdr-chat slots to verify they survive activation.
  const seeded = patch(copyOf(MAIN, "main"), ["browser", "atelier"]).tree;
  seeded.terminal_menu = "chat-menu";
  seeded.floating = [{ id: "new-chat", content: { mod: "new-chat" } }];
  find(seeded, "panel-body").children.push({ id: "chat-pane", type: "block", content: { mod: "chat" } });
  fs.writeFileSync(path.join(h, "layouts/herdr-mods-main.json"), JSON.stringify(seeded, null, 2) + "\n");

  cli(h, ["--enable-sessions-sidebar"]);
  const after = JSON.parse(fs.readFileSync(path.join(h, "layouts/herdr-mods-main.json"), "utf8"));
  assert.deepEqual(find(after, "sidebar-lists").children, [
    { id: "sessions", type: "block", size: { weight: 1 }, min: 90, content: { mod: "sessions-sidebar" } },
  ]);
  assert.deepEqual(find(after, "sidebar-top"), find(MAIN, "sidebar-top"));
  assert.deepEqual(find(after, "sidebar-footer"), find(MAIN, "sidebar-footer"));
  assert.equal(after.terminal_menu, "chat-menu");
  assert.deepEqual(after.floating, seeded.floating);
  assert.ok(find(after, "chat-pane"));

  // Ordinary panel rerun (without flag) preserves sessions-sidebar with no backup or rewrite.
  const rerun = cli(h);
  assert.match(rerun, /herdr-mods-main: up to date/);
  assert.doesNotMatch(rerun, /Backups/);
  fs.rmSync(h, { recursive: true });
});

test("preserveQuestPill keeps the pill on a regenerated copy only while quest-pill is installed", () => {
  const pill = { id: "quest-pill", content: { mod: "quest-pill" }, edge: "top", align: "center" };
  const existing = copyOf(MAIN, "main");
  const chat = (n) => (n?.content?.tab === "active" ? n : (n.children ?? []).map(chat).find(Boolean));
  chat(existing).floating = [pill];
  assert.deepEqual(chat(preserveQuestPill(copyOf(MAIN, "main"), existing, ["quest-pill"])).floating, [pill]);
  assert.equal(chat(preserveQuestPill(copyOf(MAIN, "main"), existing, [])).floating, undefined);
});
