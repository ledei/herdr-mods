// Adds the quest pill (a floating block at the top centre of the chat tab block) to your layouts (install.sh runs it):
//   node install-layout.mjs <home> [--remove]
// Targets: `herdr-mods-main` ("Herdr + mods") and every personal layout with a `panel` node and a `panel-body` stack.
// Never writes Herdr's shipped layouts (installed.json "layout:<name>"). Idempotent; backs up each changed file in
// <home>/backups/herdr-mods-<time>/. install.sh runs it after the panel step, which regenerates herdr-mods-main.
import fs from "node:fs";
import path from "node:path";
import { hasPanel } from "../panel/layout.mjs";

export const PILL = { id: "quest-pill", content: { mod: "quest-pill" }, edge: "top", align: "center" };

const chatBlock = (n) => (n?.content?.tab === "active" ? n : (n?.children ?? []).map(chatBlock).find(Boolean));

/** The layout with the pill added to (or, with remove, taken from) its chat tab block. Returns {tree, note}. */
export function patch(tree, { remove = false } = {}) {
  const t = structuredClone(tree), block = chatBlock(t);
  if (!block) return { tree: t, note: "no chat tab block ({tab:'active'}): left as it is" };
  const floating = Array.isArray(block.floating) ? block.floating : [];
  const rest = floating.filter((f) => f?.id !== PILL.id);
  if (remove) { if (rest.length) block.floating = rest; else delete block.floating; return { tree: t }; }
  if (rest.length === floating.length) block.floating = [...rest, structuredClone(PILL)];
  return { tree: t };
}

const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

function main(argv) {
  const remove = argv.includes("--remove"), [home] = argv.filter((a) => !a.startsWith("--"));
  const dir = path.join(home, "layouts");
  if (!fs.existsSync(dir)) return console.log(`No ${dir} yet (start Herdr once to make it), then run this again.`);
  const shipped = Object.keys(json(read(path.join(home, "installed.json"))) ?? {}).filter((k) => k.startsWith("layout:")).map((k) => k.slice(7));
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14), backups = path.join(home, "backups", `herdr-mods-${stamp}`);
  let backedUp = false;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const name = file.slice(0, -5), f = path.join(dir, file), tree = json(read(f));
    if (shipped.includes(name) || !tree || !hasPanel(tree)) continue;
    const r = patch(tree, { remove });
    if (r.note) { console.log(`Layout ${name}: ${r.note}.`); continue; }
    if (JSON.stringify(r.tree) === JSON.stringify(tree)) { console.log(`Layout ${name}: quest pill up to date.`); continue; }
    fs.mkdirSync(backups, { recursive: true });
    fs.copyFileSync(f, path.join(backups, file));
    backedUp = true;
    fs.writeFileSync(`${f}.new`, JSON.stringify(r.tree, null, 2) + "\n");
    fs.renameSync(`${f}.new`, f);
    console.log(`Layout ${name}: ${remove ? "removed" : "added"} the quest pill.`);
  }
  if (backedUp) console.log(`Backups of the changed files: ${backups}`);
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) main(process.argv.slice(2));
