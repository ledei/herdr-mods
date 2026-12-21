// Adds the herdr-mods side panel to your own layouts (install.sh runs it):   node layout.mjs <home> <repo>
// - Herdr's own `main` (and the shipped layout on screen, when it has a side panel) can't change: it is copied to a
//   personal `herdr-mods-<name>` ("Herdr + mods"), fresh from the shipped file on every run, and that copy is patched.
//   Your clicks on the copy live in layouts/.state and stay.
// - Every personal layout with a `panel` node and a `panel-body` stack gets: a block for each installed panel mod
//   (browser, atelier, simulator, prs), the panel header, Browser's terminal links, and the usage-limits bar when that mod
//   is installed. A layout without a panel is left alone, with a note.
// - The layouts older herdr-mods versions installed (atelier, browser, ios-sim, herdr-mods) are removed when they are
//   ours: they use a tab bar herdr-mods no longer ships, or match a version in this repository's history.
// Writes only what changed, after a backup of each file in <home>/backups/herdr-mods-<time>/. Never writes Herdr's files.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PANEL_MODS = [["browser", "browser"], ["atelier", "atelier"], ["simulator", "ios-sim"], ["prs", "prs"], ["swarm", "swarm"]]; // [block id, mod]
export const HEADER = { content: { mod: "panel-header" }, height: 36 };
export const OLD = ["atelier", "browser", "ios-sim", "herdr-mods"];
const OLD_BARS = ["tabs-browser", "tabs-atelier", "herdr-mods-tabs"];

const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const uses = (n, mod) => n?.content?.mod === mod || (n?.children ?? []).some((c) => uses(c, mod));
export const hasPanel = (tree) => Boolean(find(tree, "panel") && find(tree, "panel-body")?.type === "stack");

/** The layout with the side panel's parts added. installed: mod folder names in the home. Returns {tree, notes}. */
export function patch(tree, installed) {
  const t = structuredClone(tree), notes = [];
  if (!hasPanel(t)) return { tree: t, notes: ["no side panel (a `panel` node with a `panel-body` stack): left as it is"] };
  const panel = find(t, "panel"), body = find(t, "panel-body");
  for (const [id, mod] of PANEL_MODS) {
    if (!installed.includes(mod) || find(t, id)) continue;
    body.children.push({ id, type: "block", content: { mod } });
  }
  if (!body.header) body.header = HEADER;
  else if (body.header?.content?.mod !== "panel-header") notes.push("its panel already has a header of its own: kept, so no panel tabs or + menu");
  // Atelier's canvas takes the room by weight (panel-header's sizes.js): a low max would leave a gap beside it.
  if (find(t, "atelier") && typeof panel.max === "number" && panel.max < 2400) panel.max = 2400;
  if (installed.includes("browser") && find(t, "browser")) {
    const h = t.link_handlers ?? [];
    if (!h.includes("browser")) t.link_handlers = [...h, "browser"];
  }
  if (installed.includes("usage-limits") && !uses(t, "usage-limits")) {
    // An empty `work-bottom` row (main) or a row that holds the status bar.
    const row = find(t, "work-bottom") ?? findRow(t, (r) => r.children?.some((c) => c.content?.mod === "workspace-status"));
    if (row?.type === "row") {
      row.children = [...(row.children ?? []), { id: "usage-limits", type: "block", content: { mod: "usage-limits" }, size: { weight: 1 }, min: 130 }];
      if ((row.size?.px ?? 28) < 28) row.size = { ...row.size, px: 28 };
    } else notes.push("no work-bottom or status row: no usage-limits bar");
  }
  if (installed.includes("sheet-tabs-mods")) {
    const tabs = find(t, "tabs");
    if (tabs?.content?.mod === "sheet-tabs") tabs.content = { ...tabs.content, mod: "sheet-tabs-mods" };
  }
  return { tree: t, notes };
}

function findRow(n, ok) {
  if (n?.type === "row" && ok(n)) return n;
  for (const c of n?.children ?? []) { const r = findRow(c, ok); if (r) return r; }
  return null;
}

/** A shipped layout's personal copy: its tree with a new title (options, look and structure kept). */
export function copyOf(tree, name) {
  const title = name === "main" ? "Herdr + mods" : `${tree.title ?? name} + mods`;
  return { ...structuredClone(tree), title };
}

const CHAT_IDS = new Set(["new-chat", "new-chat-commands", "chat-side", "chat-menu", "chat-agents"]);
const isChatPrefix = (s) => typeof s === "string" && s.startsWith("chat-");
const isChatMod = (mod) => mod === "chat" || mod === "new-chat" || isChatPrefix(mod);
const isChatNode = (n) => isChatMod(n?.content?.mod) || CHAT_IDS.has(n?.id);
const usesChat = (n) => isChatNode(n) || (n?.children ?? []).some(usesChat);
const hasChat = (tree) => Boolean(
  tree && (
    isChatPrefix(tree.terminal_menu) ||
    (Array.isArray(tree.floating) && tree.floating.some(usesChat)) ||
    usesChat(tree)
  )
);

/** Preserves herdr-chat slots and non-conflicting link handlers from an existing copy onto a regenerated layout. */
function preserveChat(target, source) {
  if (!source) return target;
  if (isChatPrefix(source.terminal_menu)) target.terminal_menu = source.terminal_menu;
  if (Array.isArray(source.floating)) {
    const chatFloats = source.floating.filter(usesChat);
    if (chatFloats.length) {
      const cur = Array.isArray(target.floating) ? target.floating : [];
      const seenIds = new Set(cur.map((f) => f?.id).filter(Boolean));
      target.floating = [...cur, ...chatFloats.filter((f) => !f?.id || !seenIds.has(f.id)).map((f) => structuredClone(f))];
    }
  }
  if (Array.isArray(source.link_handlers)) {
    const cur = target.link_handlers ?? [];
    const extra = source.link_handlers.filter((h) => h !== "browser" && !cur.includes(h));
    if (extra.length) target.link_handlers = [...extra, ...cur];
  }
  const copyChatNodes = (srcNode) => {
    if (!srcNode || typeof srcNode !== "object") return;
    const dst = srcNode.id ? find(target, srcNode.id) : null;
    if (dst && isChatNode(srcNode) && srcNode.content !== undefined) {
      dst.content = structuredClone(srcNode.content);
    }
    const canAdopt = dst && Array.isArray(dst.children);
    for (const c of srcNode.children ?? []) {
      if (canAdopt && isChatNode(c) && !(c.id && find(target, c.id))) {
        dst.children.push(structuredClone(c));
      }
      copyChatNodes(c);
    }
  };
  copyChatNodes(source);
  return target;
}

/** Preserves a custom user sidebar mod on the `spaces` block when regenerating a shipped copy. */
export function preserveSpaces(target, source, installed = []) {
  const src = find(source, "spaces"), dst = find(target, "spaces");
  const mod = src?.content?.mod;
  if (dst && mod && mod !== "sheet-side" && installed.includes(mod)) {
    dst.content = structuredClone(src.content);
  }
  return target;
}

/** Keeps the quest pill (quest-pill/install-layout.mjs) on the chat tab block when regenerating a shipped copy, so one run writes the file once. */
export function preserveQuestPill(target, source, installed = []) {
  const chat = (n) => (n?.content?.tab === "active" ? n : (n?.children ?? []).map(chat).find(Boolean));
  const pills = chat(source)?.floating, dst = chat(target);
  const pill = Array.isArray(pills) ? pills.find((f) => f?.id === "quest-pill") : null;
  if (pill && dst && installed.includes("quest-pill") && !(Array.isArray(dst.floating) ? dst.floating : []).some((f) => f?.id === "quest-pill")) {
    dst.floating = [...(Array.isArray(dst.floating) ? dst.floating : []), structuredClone(pill)];
  }
  return target;
}

/** Replaces `sidebar-lists` children with the full-height `sessions-sidebar` block when enabled or already active. */
export function applySessionsSidebar(target, existing, installed = [], { enable = false } = {}) {
  const lists = find(target, "sidebar-lists");
  const existingLists = find(existing, "sidebar-lists");
  if (lists && installed.includes("sessions-sidebar") && (enable || uses(existingLists, "sessions-sidebar"))) {
    lists.children = [
      { id: "sessions", type: "block", size: { weight: 1 }, min: 90, content: { mod: "sessions-sidebar" } },
    ];
  }
  return target;
}

/** Whether an old herdr-mods layout is ours to remove: it uses a tab bar we no longer ship, or `known` (its content is
 *  a version this repository shipped). Never removes layouts containing herdr-chat slots. */
export const ours = (tree, known) => !hasChat(tree) && (known || OLD_BARS.some((m) => uses(tree, m)));

const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const text = (tree) => JSON.stringify(tree, null, 2) + "\n";

function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const [home, repo] = argv.filter((a) => !a.startsWith("--"));
  const enableSessionsSidebar = flags.has("--enable-sessions-sidebar");
  const dir = path.join(home, "layouts"), out = [];
  if (!fs.existsSync(dir)) { console.log(`No ${dir} yet (start Herdr once to make it), then run this again.`); return; }
  const shipped = Object.keys(json(read(path.join(home, "installed.json"))) ?? {}).filter((k) => k.startsWith("layout:")).map((k) => k.slice(7));
  const installed = fs.readdirSync(path.join(home, "mods")).filter((m) => fs.existsSync(path.join(home, "mods", m, "mod.json")));
  const shown = json(read(path.join(home, "shared.json")))?.layout;
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14), backups = path.join(home, "backups", `herdr-mods-${stamp}`);
  let backedUp = false;
  const backup = (rel) => {
    const from = path.join(home, rel);
    if (!fs.existsSync(from)) return;
    backedUp = true;
    fs.mkdirSync(path.dirname(path.join(backups, rel)), { recursive: true });
    fs.copyFileSync(from, path.join(backups, rel));
  };
  const write = (name, tree, how) => {
    const f = path.join(dir, `${name}.json`), now = json(read(f)), next = text(tree);
    // Compared as JSON: a file Herdr or the person formatted their way is not rewritten for that.
    if (now && JSON.stringify(now) === JSON.stringify(tree)) return out.push(`${name}: up to date`);
    backup(`layouts/${name}.json`);
    fs.writeFileSync(`${f}.new`, next);
    fs.renameSync(`${f}.new`, f);
    out.push(`${name}: ${how}`);
  };

  // The layouts older versions installed, when they are ours.
  const old = OLD.filter((name) => {
    const f = path.join(dir, `${name}.json`), body = read(f);
    if (body === null) return false;
    let known = false;
    try { known = execFileSync("git", ["-C", repo, "log", "--all", "--format=%h", `--find-object=${execFileSync("git", ["hash-object", f], { encoding: "utf8" }).trim()}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== ""; } catch {}
    return ours(json(body), known);
  });

  // Herdr's own layouts: a personal copy of main, and of the one on screen when it has a side panel.
  const copies = [...new Set(["main", ...(shipped.includes(shown) ? [shown] : [])])];
  for (const name of copies) {
    const tree = json(read(path.join(dir, `${name}.json`)));
    if (!tree || (name !== "main" && !hasPanel(tree))) continue;
    const copyName = `herdr-mods-${name}`;
    const copy = copyOf(tree, name);
    const existing = json(read(path.join(dir, `${copyName}.json`)));
    const next = applySessionsSidebar(
      preserveQuestPill(preserveSpaces(preserveChat(patch(copy, installed).tree, existing), existing, installed), existing, installed),
      existing,
      installed,
      { enable: enableSessionsSidebar },
    );
    write(copyName, next, `a copy of Herdr's ${name} with the side panel (pick "${copy.title}" in Settings > Look)`);
  }

  for (const name of old) {
    if (name === shown) {
      try {
        execFileSync("herdr-app", ["do", "layout.switch", JSON.stringify({ name: "herdr-mods-main" })], { env: { ...process.env, HERDR_APP_HOME: home }, stdio: "ignore", timeout: 10000 });
      } catch { out.push(`${name}: on screen and Herdr didn't switch away from it, kept (switch to "Herdr + mods", then run this again)`); continue; }
    }
    for (const rel of [`layouts/${name}.json`, `layouts/${name}.svg`, `layouts/.state/${name}.json`]) {
      if (!fs.existsSync(path.join(home, rel))) continue;
      backup(rel);
      fs.rmSync(path.join(home, rel));
    }
    out.push(`${name}: removed (an older herdr-mods layout; your mods now join your own layout)`);
  }

  // Your layouts.
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const name = file.slice(0, -5);
    if (shipped.includes(name) || old.includes(name) || copies.some((c) => `herdr-mods-${c}` === name)) continue;
    const tree = json(read(path.join(dir, file)));
    if (!tree) { out.push(`${name}: not valid JSON, left alone`); continue; }
    const r = patch(tree, installed);
    if (!hasPanel(tree)) { out.push(`${name}: ${r.notes[0]}`); continue; }
    write(name, r.tree, "added the side panel's parts");
    for (const n of r.notes) out.push(`${name}: ${n}`);
  }
  for (const line of out) console.log(`Layout ${line}.`);
  if (backedUp) console.log(`Backups of the changed files: ${backups}`);
}

const isMain = () => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
};
if (isMain()) main(process.argv.slice(2));
