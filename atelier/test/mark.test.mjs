// The board's op "mark" (server/bridge.js) in a real headless Chrome: what counts as a change for the pause of a stuck
// agent. Skipped where Chrome is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createThumbs } from "../server/thumbs.mjs";
import { start } from "../server/atelierd.mjs";

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const board = (extra = "") => `<!doctype html><html><head></head><body><x-dc></x-dc><div id="dc-root"><input id="i" value="ab"><label id="l"><span>Name</span><input></label><input id="r" value="x" readonly><button id="b">B</button><div id="s" style="height:50px;overflow:auto"><div style="height:200px">x</div></div>${extra}</div>
<script>window.__dcRootName = () => "Main"; window.__dcUpdate = () => {};</script></body></html>`;

test("mark: the same while nothing changes; text, values, focus, caret, scroll, storage, a console line and a request change it; a canvas cannot be told", { skip: !fs.existsSync(CHROME) }, async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-mark-"))), dir = path.join(home, "c");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "Main.dc.html"), board());
  fs.writeFileSync(path.join(dir, "Draw.dc.html"), board("<canvas width=20 height=20></canvas>"));
  const at = { x: 0, y: 0, w: 390, h: 844 };
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ boards: { "Main.dc.html": at, "Draw.dc.html": at } }));
  const d = await start({ home: path.join(home, "data", "atelier"), quiet: true });
  const { id } = await (await fetch(`${d.ui}/__atelier/open`, { method: "POST", headers: { authorization: `Bearer ${d.token}`, "content-type": "application/json", connection: "close" }, body: JSON.stringify({ path: dir }) })).json();
  const thumbs = createThumbs({ home: path.join(home, "own"), boards: () => d.boards, emit: () => {} });
  t.after(async () => { await thumbs.close(); await d.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const c = { id, dir, file: (f) => path.join(dir, f), read: () => ({ obj: JSON.parse(fs.readFileSync(path.join(dir, "canvas.json"), "utf8")) }) };
  await thumbs.session(c, "Main.dc.html", async ({ evaluate }) => {
    const mark = async () => (await evaluate("window.__atelierBridgeOp('mark')")).mark;
    let was = await mark();
    assert.match(was, /^[0-9a-f]{16}$/);
    await evaluate("document.querySelector('#b').click()");
    assert.equal(await mark(), was, "a click that does nothing");
    for (const js of ["document.querySelector('#b').textContent = 'C'", "document.querySelector('#i').value = 'abc'", "document.querySelector('#i').focus()", "document.querySelector('#i').setSelectionRange(1, 1)",
      "document.querySelector('#s').scrollTop = 40", "localStorage.setItem('k', String(Math.random()))", "console.log('x')", "fetch('/nothing')"]) {
      await evaluate(`(async () => { await (${js}); })()`);
      const now = await mark();
      assert.notEqual(now, was, js);
      assert.equal(await mark(), now, `still after ${js}`);
      was = now;
    }
    // A press into a text field counts even when the focus stays; one on a button or a readonly field does not.
    const click = (selector) => evaluate(`window.__atelierBridgeOp('play', { steps: [{ do: 'click', selector: '${selector}' }] })`);
    for (const [sel, counts] of [["#i", true], ["#l", true], ["#r", false], ["#b", false]]) {
      await click(sel);
      was = await mark();
      await click(sel);
      assert.equal(await mark() !== was, counts, `a second press on ${sel}`);
    }
    await evaluate("document.querySelector('#s').scrollTop = 9999");
    was = await mark();
    await evaluate("document.querySelector('#s').scrollTop += 100");
    assert.equal(await mark(), was, "scrolling at the end");
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) await mark();
    t.diagnostic(`one mark: ${(Date.now() - t0) / 20} ms`);
  });
  await thumbs.session(c, "Draw.dc.html", async ({ evaluate }) => assert.equal((await evaluate("window.__atelierBridgeOp('mark')")).mark, null));
});
