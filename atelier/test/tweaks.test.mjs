// Tweaks you can hide: closed until you open it, from the toolbar, and then as you left it, also after a restart. It and the
// tray with attachments never cover each other. In the real shell with real board frames, in a Chrome of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { board, browser, noChrome, serve, until } from "./newpill/shell.mjs";

const A = "Alpha.dc.html", P = "Plain.dc.html";
const props = { title: { editor: "text", default: "Hi" }, mock: { editor: "boolean", default: true }, count: { editor: "range", min: 0, max: 20, default: 3 } };
const PLAY = '.lbl[data-file="Alpha.dc.html"] .play', BTN = "#tb-tweaks", CROSS = ".tweaks .sh .x";
const meet = (a, b) => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
const inside = (a, w, h) => a.x >= 0 && a.y >= 0 && a.r <= w && a.b <= h;

test("tweaks you can hide", { skip: noChrome, timeout: 120000 }, async (t) => {
  const s = await serve(t, { boards: { [A]: { x: 0, y: 0, html: board({ name: "Alpha", props }) }, [P]: { x: 450, y: 0, html: board({ name: "Plain", props: {}, body: Array.from({ length: 8 }, (_, i) => `<button data-dc-tpl="${i + 2}">Item ${i + 1}</button>`).join("") }) } } });
  let b = await browser(t), v = await b.open(s);
  const open = () => v.box(".tweaks"), pressed = () => v.ev(`document.querySelector("${BTN}")?.getAttribute("aria-pressed")`);
  const playing = () => v.ev(`!document.body.classList.contains("select")`);
  const play = async (name = "Alpha") => { await v.ev(`document.querySelector('.lbl[data-file="${name}.dc.html"] .play').click()`); await v.ev(`[...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play on canvas").click()`); await until(playing, "it plays"); };
  const stop = async () => { await v.ev(`document.querySelector('[data-tool="select"]').click()`); await until(async () => !(await playing()), "it stops"); };
  const rows = () => v.ev(`document.querySelectorAll(".tweaks .tw").length`);

  await t.test("the first Play leaves it closed, with a button for it in the toolbar", async () => {
    assert.equal(await v.box(BTN), null, "no button before Play");
    await play();
    assert.ok(await v.box(BTN), "the button shows while a board plays");
    assert.equal(await open(), null, "Tweaks stays closed");
    assert.equal(await pressed(), "false");
    assert.equal(await v.box("#tb-layers"), null, "Layers is for a selected board, not a played one");
    assert.equal(await v.ev(`document.querySelector("${BTN}").dataset.tip`), "Tweaks");
    assert.notEqual(await v.ev(`document.querySelector("${BTN} svg").innerHTML`), await v.ev(`document.querySelector("#tb-inspector svg").innerHTML`), "an icon of its own");
  });

  await t.test("the button opens and closes it, the cross and Esc close it, and the toolbar stays where it is", async () => {
    const at = await v.box("#toolbar");
    await v.click(BTN);
    await until(rows, "its fields show");
    assert.equal(await pressed(), "true");
    assert.deepEqual(await v.box("#toolbar"), at, "the toolbar did not move");
    const [tw, cross, of] = [await open(), await v.box(CROSS), await v.box(".tweaks .sh .dim")];
    assert.deepEqual([Math.round(tw.r - cross.r), Math.round(cross.w), Math.round(cross.h)], [4, 28, 28], "the cross stands at the right end");
    assert.equal(await v.ev(`document.querySelector(".tweaks .sh .dim").textContent`), "Alpha");
    assert.ok(of?.w > 20 && of.r <= cross.x && of.x > tw.x + 60, "with the board's name before it");
    await v.click(BTN);
    assert.equal(await open(), null, "a second press in the same place closes it");
    await v.click(BTN);
    await v.click(CROSS);
    assert.equal(await open(), null, "the cross closes it");
    assert.equal(await v.focused(), "tb-tweaks", "the focus goes to the button");
    await v.click(BTN);
    await v.key("Escape");
    assert.equal(await open(), null, "Esc closes Tweaks first");
    assert.equal(await playing(), true, "and the board still plays");
    await v.key("Escape");
    await until(async () => !(await playing()), "the next Esc stops the board");
    assert.equal(await v.focused(), "view", "with nothing playing the focus is on the canvas");
  });

  await t.test("Esc in one of its fields closes it, and keeps what was typed", async () => {
    await play();
    await v.click(BTN);
    await until(rows, "its fields show");
    await v.ev(`(() => { const i = document.querySelector(".tweaks input[type=text]"); i.focus(); i.select(); })()`);
    await v.key("Y"); await v.key("o");
    await v.key("Escape");
    assert.equal(await open(), null);
    assert.equal(await playing(), true);
    await until(async () => (await v.inBoard(A, `__dcRegistry.Alpha.propOverrides.title`)) === "Yo", "the board has the new title");
  });

  await t.test("a dot on the button shows that something is changed, open or closed", async () => {
    await until(() => v.box(`${BTN} .tw-dot`), "the dot shows");
    assert.equal(await v.ev(`document.querySelector("${BTN}").getAttribute("aria-label")`), "Tweaks, something is changed");
    assert.equal(await v.ev(`document.querySelector("${BTN}").dataset.tip`), "Tweaks: something is changed", "in words too, for who sees the dot");
    await v.click(BTN);
    await until(() => v.box(".tweaks .reset"), "Reset shows");
    await v.click(".tweaks .reset");
    await until(async () => !(await v.box(`${BTN} .tw-dot`)), "no dot after Reset");
    assert.equal(await v.ev(`document.querySelector("${BTN}").getAttribute("aria-label")`), "Tweaks");
    assert.equal(await v.ev(`document.querySelector("${BTN}").dataset.tip`), "Tweaks");
    await v.click(BTN);
  });

  await t.test("a value that an agent sets while it is closed is kept and reported", async () => {
    assert.equal(await open(), null);
    const r = await s.post("/__agent/props", { canvas: s.id, board: A, action: "set", values: { title: "Agent" } });
    assert.equal(r.status, 200, r.error);
    await until(() => v.box(`${BTN} .tw-dot`), "the dot shows");
    assert.equal(await open(), null, "nothing opened by itself");
    await until(async () => (await s.view()).tweaks?.values?.title === "Agent", "agents are told");
    fs.writeFileSync(path.join(s.dir, A), board({ name: "Alpha", props, js: "window.again = true;" })); // the frame loads again with the file's own values
    await until(async () => (await v.inBoard(A, `window.again && __dcRegistry.Alpha.propOverrides.title`)) === "Agent", "it comes back in a frame that loaded again", 12000);
    await v.click(BTN);
    await until(() => v.ev(`document.querySelector(".tweaks input[type=text]")?.value === "Agent"`), "and the field has it");
  });

  await t.test("closed stays closed and open opens again, the next time you play", async () => {
    await stop(); // it was open
    assert.equal(await open(), null, "never without a board that plays");
    await play();
    await until(open, "left open, it opens again");
    await v.click(CROSS);
    await stop(); await play();
    assert.equal(await open(), null, "left closed, it stays closed");
    await stop();
  });

  await t.test("opened and closed again at once: the late echo of the first choice does not count at the next Play", async () => {
    await v.ev(`window.__late = []; window.__fetch = window.fetch; window.fetch = async (url, o) => { const r = await __fetch(url, o); if (String(url).includes("/__atelier/settings") && o?.method === "POST") await new Promise((go) => __late.push(go)); return r; }`);
    try {
      await play();
      assert.deepEqual(await v.ev(`[1, 2].map(() => { document.querySelector("${BTN}").click(); return !document.querySelector(".tweaks").hidden; })`), [true, false], "opened and closed before the server knows");
      await until(() => v.ev("__late.length === 1"), "the first choice is saved, and its answer waits");
      await v.ev("new Promise((r) => setTimeout(r, 400))"); // the echo comes by another way than the answer
      await stop(); await play();
      assert.equal(await open(), null, "the last choice holds");
    } finally { await v.ev(`window.fetch = __fetch; for (const go of __late) go()`); await stop(); }
    await until(() => JSON.parse(fs.readFileSync(path.join(s.home, "settings.json"), "utf8")).tweaksOpen === false, "and is the one that is saved");
  });

  await t.test("a board without Tweaks says so", async () => {
    await play("Plain");
    await v.click(BTN);
    await until(() => v.ev(`/This board has no Tweaks/.test(document.querySelector(".tweaks").textContent)`), "the line for it");
    assert.ok(await v.ev(`[...document.querySelectorAll(".tweaks .kv .k")].map((n) => n.textContent).join() === "Speed,Reduce motion"`), "Speed and Reduce motion still work");
    await v.click(BTN);
    await stop();
  });

  await t.test("in full-screen Play, Esc leaves it as before, and Tweaks keeps your choice", async () => {
    await play(); await v.click(BTN); await until(open, "open"); await stop();
    await v.ev(`document.querySelector('${PLAY}').click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play full screen").click()`);
    await until(() => v.ev(`document.body.classList.contains("playfull")`), "full screen");
    assert.equal(await open(), null);
    await v.key("Escape");
    await until(() => v.ev(`!document.body.classList.contains("playfull")`), "one Esc leaves full screen");
    await play();
    await until(open, "and Tweaks is as it was left");
    await v.click(BTN); await stop();
  });

  // What stands where, for one width: nothing covers anything, and the toolbar is where it was.
  const wrong = async (w, tray) => {
    const out = [], say = (x) => out.push(`${w} px, tray ${tray}: ${x}`);
    const [tw, bar, zoom, tr] = [await open(), await v.box("#toolbar"), await v.box("#zoom"), await v.box(".cap-tray")], low = w < 724;
    if (Math.abs(bar.x + bar.w / 2 - w / 2) > 1) say("the toolbar is not in the middle");
    if (!!tr !== (tray !== "none")) say(`the tray ${tr ? "shows" : "is gone"}`);
    if (tr && (meet(tr, bar) || !inside(tr, w, 836))) say("the tray lies over the toolbar or outside");
    if (tr && await v.ev(`(() => { const n = document.querySelector(".cap-tray"); return n.scrollWidth > n.clientWidth; })()`)) say("the tray's row does not fit in it");
    if (!tw) return [...out, `${w} px, tray ${tray}: Tweaks is not open`];
    if (meet(tw, bar)) say("Tweaks lies over the toolbar");
    if (meet(tw, zoom)) say("Tweaks lies over the zoom");
    if (!inside(tw, w, 836)) say("Tweaks reaches outside");
    if (low ? tw.x !== 10 || tw.r !== w - 10 || tw.h > 836 * 0.45 + 1 : tw.w !== 260 || tw.r !== w || tw.h !== 836) say(`Tweaks is not at the ${low ? "bottom" : "side"}: ${JSON.stringify(tw)}`);
    if (tr && meet(tw, tr)) say("Tweaks and the tray cover each other");
    if (tr && !low && (tr.x < 16 || tr.r > w - 260 - 16)) say("the tray does not keep to the space that is left");
    if (tr && low && Math.round(tr.y - tw.b) !== 8) say(`${tr.y - tw.b} px between Tweaks and the folded tray`);
    return out;
  };
  const WIDTHS = [1100, 807, 724, 723, 660, 600, 599, 368, 280];
  const wide = async (w) => { await v.size(w); await until(async () => (await v.ev("innerWidth")) === w, `${w} px`); };
  const unfolded = () => v.ev(`!!document.querySelector(".cap-tray:not([hidden]):not(.folded)")`);

  await t.test("at every width, nothing attached: it covers nothing, and the toolbar keeps its place", async () => {
    const bad = [];
    for (const name of ["Alpha", "Plain"]) {
      await play(name);
      await v.click(BTN);
      for (const w of WIDTHS) { await wide(w); bad.push(...await wrong(w, "none")); }
      await v.click(BTN);
      assert.equal(await open(), null);
      await wide(807);
      await stop();
    }
    assert.deepEqual(bad, []);
  });

  await t.test("it and the tray never cover each other: side by side, or by turns at the bottom", async () => {
    await v.click(`.lbl[data-file="${A}"] .t`);
    await v.click("#tb-layers");
    await v.click(".lpanel .lrow .ladd");
    await until(() => v.box(".cap-tray"), "something is attached");
    await play();
    await v.click(BTN);
    const bad = [];
    for (const w of WIDTHS) {
      await wide(w);
      bad.push(...await wrong(w, "folded"));
      await v.click(".cap-fold");
      await until(unfolded, "the tray opens");
      if (w < 724) {
        if (await open()) bad.push(`${w} px: Tweaks did not step aside`);
        await v.click(".cap-fold");
        if (!(await open())) bad.push(`${w} px: folding the tray did not bring Tweaks back`);
        await v.click(".cap-fold");
        await v.click(BTN);
        if (await unfolded()) bad.push(`${w} px: opening Tweaks did not fold the tray`);
        bad.push(...await wrong(w, "folded"));
      } else { bad.push(...await wrong(w, "open")); await v.click(".cap-fold"); }
    }
    assert.deepEqual(bad, []);
    await v.click(".cap-fold"); // open at the bottom: Tweaks steps aside by itself, your choice is still "open"
    assert.equal(await open(), null);
    await wide(807);
    await until(open, "with room at the side both show");
    await wide(660);
    await until(async () => !(await open()), "without it the tray has its turn");
    await stop(); await play();
    await until(open, "the choice did not change: Play folds the tray, and Tweaks is open");
    await stop();
    await wide(807);
  });

  await t.test("with no agent picked, the line that says so can be read in full: folded, open and without Play, with Tweaks open or not", async () => {
    await v.ev("__atelierAgent(null)");
    const bad = [];
    const line = () => v.ev(`(() => { const n = document.querySelector(".cap-note"), t = document.querySelector(".cap-tray").getBoundingClientRect(), g = document.createRange(); g.selectNodeContents(n); const r = g.getBoundingClientRect(), b = n.getBoundingClientRect();
      return { text: n.textContent, send: document.querySelector(".cap-row .prim").getBoundingClientRect().width > 0, seen: r.width > 0 && getComputedStyle(n).visibility !== "hidden", cut: n.scrollWidth > n.clientWidth || r.right > b.right + 1, inside: b.left >= t.left + 8 && b.right <= t.right - 8 && b.top >= t.top && b.bottom <= t.bottom,
        over: [...document.querySelectorAll(".cap-row button")].some((k) => { const q = k.getBoundingClientRect(); return q.width && q.left < r.right && r.left < q.right && q.top < r.bottom && r.top < q.bottom; }) }; })()`);
    const look = async (what) => { const n = await line(); if (n.text !== "Pick an agent in the strip above" || !n.seen || n.cut || !n.inside || n.over || n.send) bad.push(`${what}: ${JSON.stringify(n)}`); };
    for (const w of [807, 660, 368, 280]) { await wide(w); await look(`${w} px, no Play`); }
    await wide(807); await play();
    if (await open()) await v.click(BTN);
    for (const tweaks of [false, true]) {
      if (tweaks) await v.click(BTN);
      for (const w of [807, 660, 368, 280]) {
        await wide(w); await look(`${w} px, folded, Tweaks ${tweaks ? "open" : "closed"}`);
        if (tweaks) bad.push(...await wrong(w, "folded"));
        await v.click(".cap-fold"); await until(unfolded, "the tray opens"); await look(`${w} px, open, Tweaks ${tweaks ? "open" : "closed"}`); await v.click(".cap-fold");
      }
    }
    await wide(807); await stop(); // Tweaks stays open, as it was left
    assert.deepEqual(bad, []);
  });

  // One thing attached, and the most there can be (8).
  for (const many of [1, 8]) await t.test(`the tray's button with ${many} attached: the same one in the same place, and nothing in its row is cut or covered`, async () => {
    await v.ev(`__atelierAgent(null); [...document.querySelectorAll(".cap-tray .cap-acts button")].find((n) => n.textContent === "Clear").click()`);
    await v.click('.lbl[data-file="Plain.dc.html"] .t'); if (!(await v.box(".lpanel"))) await v.click("#tb-layers");
    await until(() => v.ev(`document.querySelectorAll(".lpanel .lrow .ladd").length >= 8`), "its layers");
    await v.ev(`[...document.querySelectorAll(".lpanel .lrow .ladd")].slice(-${many}).forEach((n) => n.click())`);
    await until(() => v.ev(`document.querySelectorAll(".cap-chip:not(.cap-anchor)").length === ${many}`), "they are attached");
    assert.equal(await v.box(".cap-fold"), null, "without Play the tray is open, and has no such button");
    await v.ev(`__atelierAgent({ name: "designer", session: "t1", hasChatMod: true })`);
    await play();
    const row = () => v.ev(`(() => { const box = (n) => { const r = n.getBoundingClientRect(); return r.width && getComputedStyle(n).visibility !== "hidden" ? { x: r.x, y: r.y, r: r.right, b: r.bottom, cut: n.scrollWidth > n.clientWidth + 1 } : null; };
      const q = (x) => document.querySelector(".cap-tray " + x), all = [...document.querySelectorAll(".cap-tray button")], f = q(".cap-fold");
      return { text: f.textContent, open: f.getAttribute("aria-expanded"), folds: all.filter((n) => /attached|Fold/.test(n.textContent) && box(n)).length, focus: document.activeElement === f, tray: box(document.querySelector(".cap-tray")),
        fold: box(f), note: box(q(".cap-note")), clear: box(all.find((n) => n.textContent === "Clear")), send: box(q(".prim")), chip: box(q(".cap-chip")) }; })()`);
    const mid = (a) => (a.y + a.b) / 2, bad = [];
    const check = (w, n, open) => {
      const say = (x) => bad.push(`${w} px, ${open ? "open" : "folded"}: ${x}`), { tray, fold, note, clear, send, chip } = n, parts = Object.entries({ fold, note, clear, send }).filter(([, x]) => x);
      if (n.text !== `${many} attached · ${open ? "Hide" : "Show"}` || n.open !== String(open) || n.folds !== 1) say(`${n.folds} buttons, "${n.text}", expanded ${n.open}`);
      if (!fold || !send || Math.abs(mid(fold) - mid(send)) > 1) return say("the button and Send to chat are not in one row");
      for (const [name, x] of parts) { if (x.x < tray.x + 8 || x.r > tray.r - 8 || x.y < tray.y || x.b > tray.b) say(`${name} is outside the tray`); if (x.cut && name !== "note") say(`${name} is cut`); }
      for (const [i, [a, x]] of parts.entries()) for (const [z, y] of parts.slice(i + 1)) if (meet(x, y)) say(`${a} and ${z} cover each other`);
      if (!open) { if (clear || chip) say("more than the row shows"); return; }
      if (!clear || !chip) return say("Clear or what is attached is missing");
      if (Math.abs(mid(clear) - mid(send)) <= 1 ? !(clear.x > (note ?? fold).r && clear.r < send.x) : !(clear.b <= send.y && Math.abs(clear.r - send.r) <= 1)) say("Clear is neither before Send to chat nor above it at the right");
      if (note && note.r - note.x < 40) say("the note is there with no room to say anything");
    };
    for (const w of WIDTHS) {
      await wide(w);
      const was = await row(), at = [(was.fold.x + was.fold.r) / 2, mid(was.fold)], press = async () => { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await v.mouse(type, ...at, type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }); };
      check(w, was, false);
      await v.ev(`document.querySelector(".cap-fold").focus()`);
      await press();
      const now = await row();
      check(w, now, true);
      if (now.fold.x !== was.fold.x || Math.abs(mid(now.fold) - at[1]) > 4) bad.push(`${w} px: the button moved from ${JSON.stringify(was.fold)} to ${JSON.stringify(now.fold)}`);
      if (!now.focus) bad.push(`${w} px: the button lost the focus`);
      await press();
      const again = await row();
      if (again.open !== "false" || !again.focus) bad.push(`${w} px: a second press in the same place did not undo the first`);
    }
    assert.deepEqual(bad, []);
    await v.ev(`document.querySelector(".cap-fold").focus()`);
    for (const open of ["true", "false"]) { await v.key("Enter"); const n = await row(); assert.deepEqual([n.open, n.focus], [open, true], "by key"); }
    // In a low window what is attached scrolls; the row stays.
    await v.size(280, 300); await v.click(".cap-fold");
    const low = await row();
    check("280 × 300", low, true); assert.deepEqual(bad, []); assert.ok(low.tray.y >= 0 && low.tray.b <= 300);
    await v.click(".cap-fold"); await v.size(807); await wide(807); await stop();
    await v.ev(`__atelierAgent(null)`);
  });

  await t.test("a restart, with a new and empty browser profile, keeps the choice; a broken file means closed", async () => {
    const again = async () => { await b.close(); await s.restart(); b = await browser(t); v = await b.open(s); await play(); };
    await again();
    await until(open, "left open, it is open after a restart");
    await v.click(BTN);
    await again();
    assert.equal(await open(), null, "left closed, it is closed after a restart");
    await v.click(BTN);
    const file = path.join(s.home, "settings.json");
    await until(() => JSON.parse(fs.readFileSync(file, "utf8")).tweaksOpen === true, "saved beside the registry");
    fs.writeFileSync(file, "{ broken");
    await again();
    assert.equal(await open(), null, "a broken file means closed, and the server runs");
    await v.click(BTN);
    await until(() => JSON.parse(fs.readFileSync(file, "utf8")).tweaksOpen === true, "the next choice is saved again");
  });
});
