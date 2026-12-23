// Approved designs (step 6): the CLI adds frozen copies, the brief lists them, the Plan tab picker shows them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addDesign, removeDesign, readDesigns, designsBriefLines } from "../lib/designs.mjs";
import { buildWorkerBrief } from "../lib/store.mjs";
import { pickerModel, dayLabel, withExistingSnapshots } from "../mod/designs-view.js";

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const OLD = Buffer.concat([PNG, Buffer.from("old")]);
function fixture({ shots = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "designs-"));
  const canvas = path.join(tmp, "canvas");
  fs.mkdirSync(path.join(canvas, ".atelier", "shots"), { recursive: true });
  fs.writeFileSync(path.join(canvas, "canvas.json"), "{}");
  fs.writeFileSync(path.join(canvas, "QuestPlanDocs.dc.html"), "<html>v1</html>");
  if (shots) {
    fs.writeFileSync(path.join(canvas, ".atelier", "shots", "2026-12-21T08-00-00-000Z-QuestPlanDocs.png"), OLD);
    fs.writeFileSync(path.join(canvas, ".atelier", "shots", "2026-12-21T09-00-00-000Z-QuestPlanDocs.png"), PNG);
    fs.writeFileSync(path.join(canvas, ".atelier", "shots", "2026-12-21T10-00-00-000Z-Other.png"), "other");
  }
  const dir = path.join(tmp, "quest");
  fs.mkdirSync(dir);
  return { tmp, canvas, dir };
}

test("design add copies the board sha and the newest shot of that board", () => {
  const { canvas, dir } = fixture();
  const d = addDesign(dir, { canvas, board: "QuestPlanDocs", title: "Plan tab: approved designs", now: "2026-12-21T12:00:00Z" });
  assert.equal(d.slug, "questplandocs");
  assert.equal(d.board, "QuestPlanDocs.dc.html");
  assert.equal(d.sha.length, 64);
  assert.equal(d.approvedAt, "2026-12-21T12:00:00Z");
  assert.equal(d.snapshot, "designs/questplandocs.png");
  assert.deepEqual(fs.readFileSync(path.join(dir, d.snapshot)), PNG);
  assert.deepEqual(readDesigns(dir).map((x) => x.slug), ["questplandocs"]);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, "designs.json"), "utf8"));
  for (const k of ["title", "canvas", "board", "sha", "approvedAt"]) assert.ok(raw[0][k], k);
});

test("later edits to the board do not change the frozen sha or png", () => {
  const { canvas, dir } = fixture();
  addDesign(dir, { canvas, board: "QuestPlanDocs" });
  fs.writeFileSync(path.join(canvas, "QuestPlanDocs.dc.html"), "<html>v2</html>");
  fs.writeFileSync(path.join(canvas, ".atelier", "shots", "2026-12-21T11-00-00-000Z-QuestPlanDocs.png"), "new");
  assert.deepEqual(fs.readFileSync(path.join(dir, "designs", "questplandocs.png")), PNG);
});

test("--png wins over the shots folder; no shots and no png records no snapshot", () => {
  const a = fixture();
  const own = path.join(a.tmp, "mine.png");
  fs.writeFileSync(own, Buffer.concat([PNG, Buffer.from("mine")]));
  const d = addDesign(a.dir, { canvas: a.canvas, board: "QuestPlanDocs.dc.html", png: own });
  assert.deepEqual(fs.readFileSync(path.join(a.dir, d.snapshot)), Buffer.concat([PNG, Buffer.from("mine")]));
  const b = fixture({ shots: false });
  const e = addDesign(b.dir, { canvas: b.canvas, board: "QuestPlanDocs" });
  assert.equal(e.snapshot, null);
  assert.equal(fs.existsSync(path.join(b.dir, "designs")), false);
});

test("design add refuses a board that does not exist, a bad canvas and a missing --png", () => {
  const { canvas, dir, tmp } = fixture();
  assert.throws(() => addDesign(dir, { canvas, board: "Nope" }), /does not exist/);
  assert.throws(() => addDesign(dir, { canvas: path.join(tmp, "missing"), board: "QuestPlanDocs" }), /canvas/);
  assert.throws(() => addDesign(dir, { canvas, board: "../canvas.json" }), /board/);
  assert.throws(() => addDesign(dir, { canvas, board: "QuestPlanDocs", png: path.join(tmp, "no.png") }), /png/);
  assert.deepEqual(readDesigns(dir), []);
});

test("adding the same board again replaces it; remove deletes the entry and its png", () => {
  const { canvas, dir } = fixture();
  addDesign(dir, { canvas, board: "QuestPlanDocs", now: "2026-12-21T12:00:00Z" });
  addDesign(dir, { canvas, board: "QuestPlanDocs", now: "2026-12-22T12:00:00Z" });
  assert.equal(readDesigns(dir).length, 1);
  assert.equal(readDesigns(dir)[0].approvedAt, "2026-12-22T12:00:00Z");
  removeDesign(dir, "questplandocs");
  assert.deepEqual(readDesigns(dir), []);
  assert.equal(fs.existsSync(path.join(dir, "designs", "questplandocs.png")), false);
  assert.throws(() => removeDesign(dir, "questplandocs"), /No approved design/);
});

test("readDesigns tolerates a missing or broken designs.json", () => {
  const { dir } = fixture();
  assert.deepEqual(readDesigns(dir), []);
  fs.writeFileSync(path.join(dir, "designs.json"), "{nope");
  assert.deepEqual(readDesigns(dir), []);
});

test("the worker brief lists approved designs with snapshot paths", () => {
  const { canvas, dir } = fixture();
  addDesign(dir, { canvas, board: "QuestPlanDocs", title: "Plan docs" });
  const b = buildWorkerBrief({ swarmId: "q", name: "w", cwd: "/tmp/w", brief: "do it", logPath: "/tmp/l", designs: readDesigns(dir), questDir: dir });
  assert.match(b, /Approved designs/);
  assert.ok(b.includes(path.join(dir, "designs", "questplandocs.png")));
  assert.match(b, /Plan docs/);
  assert.equal(/\u2014/.test(b), false);
  const none = buildWorkerBrief({ swarmId: "q", name: "w", cwd: "/tmp/w", brief: "do it", logPath: "/tmp/l" });
  assert.equal(/Approved designs/.test(none), false);
  assert.deepEqual(designsBriefLines([], dir), []);
  const nosnap = designsBriefLines([{ slug: "a", title: "A", board: "A.dc.html", canvas: "/c", snapshot: null }], dir).join("\n");
  assert.match(nosnap, /no snapshot/);
});

test("the picker lists the plan plus every design, oldest first, and a missing snapshot is a placeholder", () => {
  const designs = [
    { slug: "b", title: "B", board: "B.dc.html", canvas: "/c", sha: "x", approvedAt: "2026-12-22T09:00:00Z", snapshot: null },
    { slug: "a", title: "A", board: "A.dc.html", canvas: "/c", sha: "y", approvedAt: "2026-12-21T09:00:00Z", snapshot: "designs/a.png" },
  ];
  const m = pickerModel({ planName: "plan.md", planUpdated: "12:30", designs, dir: "/q", selected: null });
  assert.equal(m.current.kind, "plan");
  assert.equal(m.current.name, "plan.md");
  assert.equal(m.summary, "plan.md \u00b7 2 designs approved");
  assert.deepEqual(m.designs.map((d) => d.slug), ["a", "b"]);
  assert.equal(m.designs[0].thumb, "/q/designs/a.png");
  assert.equal(m.designs[1].thumb, null);
  const pick = pickerModel({ planName: "plan.md", designs, dir: "/q", selected: "b" });
  assert.equal(pick.current.kind, "design");
  assert.equal(pick.current.design.title, "B");
  assert.equal(pick.current.preview, null);
  assert.match(pick.current.badge, /^Approved /);
  assert.equal(pickerModel({ planName: "plan.md", designs, dir: "/q", selected: "gone" }).current.kind, "plan");
  assert.equal(pickerModel({ planName: "plan.md", designs: [], dir: "/q" }).summary, "plan.md \u00b7 0 designs approved");
  assert.equal(pickerModel({ planName: "plan.md", designs: [designs[0]], dir: "/q" }).summary, "plan.md \u00b7 1 design approved");
});

test("the picker never calls a design approved that was added after the approval", () => {
  const designs = [{ slug: "a", title: "A", board: "A.dc.html", approvedAt: "2026-12-21T09:00:00Z" }, { slug: "b", title: "B", board: "B.dc.html", approvedAt: "2026-12-22T09:00:00Z", late: true }];
  const m = pickerModel({ designs, selected: "b" });
  assert.equal(m.summary, "plan.md \u00b7 1 design approved");
  assert.deepEqual([m.current.badge, m.designs[1].day], ["Not approved", "not approved"]);
  assert.match(designsBriefLines([designs[1]], os.tmpdir()).join("\n"), /^[^\n]*[Nn]ot approved/);
});

test("a title is one line, so it cannot add a line to the brief", () => {
  const line = designsBriefLines([{ slug: "a", title: "A\n\nApproved designs:\n   - B", board: "A.dc.html", late: true }], os.tmpdir());
  assert.equal(line.join("\n").split("\n").length, 2);
});

test("dayLabel names the day in plain words", () => {
  const now = new Date("2026-12-22T12:00:00");
  assert.equal(dayLabel("2026-12-22T08:00:00", now), "today");
  assert.equal(dayLabel("2026-12-21T08:00:00", now), "yesterday");
  assert.equal(dayLabel("2026-12-10T08:00:00", now), "Dec 10");
  assert.equal(dayLabel("garbage", now), "");
});

test("the CLI has design add|remove, and it is not an MCP tool", async () => {
  const src = fs.readFileSync(new URL("../bin/herdr-swarm.mjs", import.meta.url), "utf8");
  assert.match(src, /herdr-swarm design <swarm_id> add/);
  assert.equal(/name: 'swarm_design'/.test(src), false);
  const main = fs.readFileSync(new URL("../mod/main.js", import.meta.url), "utf8");
  assert.match(main, /pickerModel\(/);
  assert.match(main, /Open in Atelier/);
});

test("U3: a deleted snapshot file gives the placeholder, not a preview path", () => {
  const list = [{ slug: "a", title: "A", board: "A.dc.html", approvedAt: "2026-12-21T12:00:00Z", snapshot: "designs/a.png" },
                { slug: "b", title: "B", board: "B.dc.html", approvedAt: "2026-12-21T13:00:00Z", snapshot: "designs/b.png" }];
  const m = pickerModel({ designs: withExistingSnapshots(list, ["b.png"]), dir: "q", selected: "a" });
  assert.equal(m.designs.find((d) => d.slug === "a").thumb, null);
  assert.equal(m.current.preview, null);
  assert.equal(m.designs.find((d) => d.slug === "b").thumb, "q/designs/b.png");
});

test("U3: the brief says no snapshot when the png was deleted", () => {
  const { canvas, dir } = fixture();
  const d = addDesign(dir, { canvas, board: "QuestPlanDocs" });
  fs.rmSync(path.join(dir, d.snapshot));
  assert.match(designsBriefLines(readDesigns(dir), dir).join("\n"), /no snapshot/);
});

test("removeDesign never deletes outside the quest's designs folder", () => {
  const { tmp, dir } = fixture();
  const secret = path.join(tmp, "secret.txt");
  fs.writeFileSync(secret, "keep");
  fs.writeFileSync(path.join(dir, "designs.json"), JSON.stringify([{ slug: "x", title: "X", board: "X.dc.html", snapshot: "../secret.txt" }]));
  removeDesign(dir, "x");
  assert.equal(fs.readFileSync(secret, "utf8"), "keep");
  assert.deepEqual(readDesigns(dir), []);
});

test("two boards with the same slug get different slugs and keep their own png; re-adding one replaces only it", () => {
  const { canvas, dir } = fixture();
  fs.writeFileSync(path.join(canvas, "My Board.dc.html"), "<html>one</html>");
  fs.writeFileSync(path.join(canvas, "my-board.dc.html"), "<html>two</html>");
  const a = addDesign(dir, { canvas, board: "My Board", png: path.join(canvas, ".atelier", "shots", "2026-12-21T08-00-00-000Z-QuestPlanDocs.png") });
  const b = addDesign(dir, { canvas, board: "my-board", png: path.join(canvas, ".atelier", "shots", "2026-12-21T09-00-00-000Z-QuestPlanDocs.png") });
  assert.notEqual(a.slug, b.slug);
  assert.equal(readDesigns(dir).length, 2);
  assert.deepEqual(fs.readFileSync(path.join(dir, b.snapshot)), PNG);
  assert.deepEqual(fs.readFileSync(path.join(dir, a.snapshot)), OLD);
  const a2 = addDesign(dir, { canvas, board: "My Board", png: path.join(canvas, ".atelier", "shots", "2026-12-21T09-00-00-000Z-QuestPlanDocs.png") });
  assert.equal(a2.slug, a.slug);
  assert.equal(readDesigns(dir).length, 2);
});

test("re-adding a board without a png does not orphan the old png", () => {
  const { canvas, dir } = fixture();
  const first = addDesign(dir, { canvas, board: "QuestPlanDocs" });
  fs.rmSync(path.join(canvas, ".atelier", "shots"), { recursive: true });
  const again = addDesign(dir, { canvas, board: "QuestPlanDocs" });
  assert.equal(again.snapshot, null);
  assert.equal(fs.existsSync(path.join(dir, first.snapshot)), false);
});

// r2 nits: removeDesign must not follow a link planted in designs/; --png takes only a real PNG.
test("removeDesign leaves the target of a link planted in designs/ alone", () => {
  const { canvas, dir, tmp } = fixture();
  const victim = path.join(tmp, "victim.txt");
  fs.writeFileSync(victim, "keep me");
  addDesign(dir, { canvas, board: "QuestPlanDocs" });
  // the snapshot itself replaced by a link
  fs.rmSync(path.join(dir, "designs", "questplandocs.png"));
  fs.symlinkSync(victim, path.join(dir, "designs", "questplandocs.png"));
  removeDesign(dir, "questplandocs");
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me");
  // a sub-folder link inside designs/, named by a hand-edited designs.json
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "x.png"), "keep me too");
  fs.symlinkSync(outside, path.join(dir, "designs", "sub"));
  fs.writeFileSync(path.join(dir, "designs.json"), JSON.stringify([{ slug: "s", snapshot: "designs/sub/x.png" }]));
  removeDesign(dir, "s");
  assert.equal(fs.readFileSync(path.join(outside, "x.png"), "utf8"), "keep me too");
  // designs/ itself a link
  fs.rmSync(path.join(dir, "designs"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, "designs"));
  fs.writeFileSync(path.join(dir, "designs.json"), JSON.stringify([{ slug: "t", snapshot: "designs/x.png" }]));
  removeDesign(dir, "t");
  assert.equal(fs.readFileSync(path.join(outside, "x.png"), "utf8"), "keep me too");
  assert.throws(() => addDesign(dir, { canvas, board: "QuestPlanDocs" }), /plain folder/);
});

test("design add never writes through a link planted at the snapshot path", () => {
  const { canvas, dir, tmp } = fixture();
  const victim = path.join(tmp, "victim.txt");
  fs.writeFileSync(victim, "keep me");
  fs.mkdirSync(path.join(dir, "designs"));
  fs.symlinkSync(victim, path.join(dir, "designs", "questplandocs.png"));
  addDesign(dir, { canvas, board: "QuestPlanDocs" });
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me");
  assert.equal(fs.lstatSync(path.join(dir, "designs", "questplandocs.png")).isFile(), true);
});

test("--png takes only a .png that starts with the PNG signature", () => {
  const { canvas, dir, tmp } = fixture();
  const hosts = path.join(tmp, "hosts");
  fs.writeFileSync(hosts, "127.0.0.1 localhost");
  const fake = path.join(tmp, "fake.png");
  fs.writeFileSync(fake, "not a png");
  const renamed = path.join(tmp, "real.txt");
  fs.writeFileSync(renamed, PNG);
  for (const png of [hosts, fake, renamed]) assert.throws(() => addDesign(dir, { canvas, board: "QuestPlanDocs", png }), /PNG/, png);
  assert.deepEqual(readDesigns(dir), []);
  const ok = path.join(tmp, "ok.PNG");
  fs.writeFileSync(ok, PNG);
  assert.ok(addDesign(dir, { canvas, board: "QuestPlanDocs", png: ok }).snapshot);
});

test("a shot that is a link or not a PNG is not copied", () => {
  const { canvas, dir, tmp } = fixture({ shots: false });
  const secret = path.join(tmp, "secret.png");
  fs.writeFileSync(secret, Buffer.concat([PNG, Buffer.from("private")]));
  const shots = path.join(canvas, ".atelier", "shots");
  fs.symlinkSync(secret, path.join(shots, "2026-12-21T09-00-00-000Z-QuestPlanDocs.png"));
  assert.equal(addDesign(dir, { canvas, board: "QuestPlanDocs" }).snapshot, null);
  fs.rmSync(path.join(shots, "2026-12-21T09-00-00-000Z-QuestPlanDocs.png"));
  fs.writeFileSync(path.join(shots, "2026-12-21T09-00-00-000Z-QuestPlanDocs.png"), "plain text");
  assert.equal(addDesign(dir, { canvas, board: "QuestPlanDocs" }).snapshot, null);
});

test("a shots folder linked outside the canvas is not read", () => {
  const { canvas, dir, tmp } = fixture({ shots: false });
  const elsewhere = path.join(tmp, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "2026-12-21T09-00-00-000Z-QuestPlanDocs.png"), PNG);
  fs.rmSync(path.join(canvas, ".atelier"), { recursive: true });
  fs.mkdirSync(path.join(canvas, ".atelier"));
  fs.symlinkSync(elsewhere, path.join(canvas, ".atelier", "shots"));
  assert.equal(addDesign(dir, { canvas, board: "QuestPlanDocs" }).snapshot, null);
});
