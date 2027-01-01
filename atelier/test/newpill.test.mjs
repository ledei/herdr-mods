// The New board pill: a new board that is out of sight shows as a small pill on the side where it is; one press goes there.
// In the real shell with real board frames, in a Chrome of its own, and Tab also in a hidden Mac web view.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { NATIVE, board, browser, noChrome, serve, until } from "./newpill/shell.mjs";

const pages = [{ id: "shop", name: "Shop" }, { id: "account", name: "Account" }, { id: "team", name: "Team" }];
const start = {
  "Start.dc.html": { x: 0, y: 0, page: "shop", html: board({ name: "Start", props: {} }) }, "Search.dc.html": { x: 450, y: 0, page: "shop" },
  "Profile.dc.html": { x: 0, y: 0, page: "account" }, "Roles.dc.html": { x: 0, y: 0, page: "team" },
};
const RIGHT = { x: 6000, y: 0, page: "shop" }, LEFT = { x: -6000, y: 0, page: "shop" };
const PANELS = [".lpanel", ".ipanel", ".cpanel", ".vpanel", ".tweaks", ".cap-tray"];
const H = 836;

// What the New pill is like now, or null when it does not show.
const PILL = `(() => {
  const n = document.querySelector(".npill.new.on"); if (!n) return null;
  const r = n.getBoundingClientRect(), wide = (s) => n.querySelector(s).getBoundingClientRect().width, svg = n.querySelector(".way svg:not([hidden])");
  return { side: r.x + r.width / 2 < innerWidth / 2 ? "l" : "r", x: r.x, y: r.y, r: r.right, b: r.bottom, w: r.width, h: r.height,
    rests: !n.getAnimations().length, text: [".main", ".more"].map((s) => n.querySelector(s).textContent).join(" "), label: n.querySelector(".go").getAttribute("aria-label"),
    open: wide(".more") > 0 && wide(".cl") > 0, way: svg.classList.contains("dir") ? "arrow" : "page", angle: ((Number(/rotate\\(([-\\d.]+)deg/.exec(svg.style.transform)?.[1]) % 360) + 360) % 360 };
})()`;

test("the New board pill", { skip: noChrome, timeout: 180000 }, async (t) => {
  const s = await serve(t, { pages, boards: start });
  const b = await browser(t), v = await b.open(s, { before: NATIVE });
  const pill = () => v.ev(PILL), shows = (what, ok = () => true) => until(async () => { const p = await pill(); return p?.rests && ok(p) && p; }, what, 2500);
  const gone = (what) => until(async () => !(await pill()), what, 2500);
  const cam = () => v.ev(`(() => { const m = new DOMMatrix(document.getElementById("layer").style.transform); return { s: m.a, x: m.e, y: m.f }; })()`);
  const still = async () => { let was = ""; await until(async () => { const now = JSON.stringify([await cam(), await v.ev(`document.getElementById("layer").className`)]); const same = now === was && !now.includes("moving"); was = now; return same; }, "the view is still"); };
  const said = () => v.ev(`[...document.querySelectorAll("[role=status]")].map((n) => n.textContent.trim()).filter((x) => /new board/i.test(x)).join("|")`);
  const page = () => v.ev(`document.querySelector("#pages .page-cur").textContent`);
  const chosen = () => v.ev(`[...document.querySelectorAll(".board.sel")].map((n) => n.dataset.file.replace(".dc.html", "")).join()`);
  const tool = (name) => v.ev(`(() => { const on = document.body.classList; if (${JSON.stringify(name)} === "select" && !on.contains("select")) document.querySelector('[data-tool="select"]').click(); })()`);
  const wide = async (w) => { await v.size(w); await until(async () => (await v.ev("innerWidth")) === w, `${w} px`); await v.ev("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))"); };
  let here = [];
  /** An agent adds boards: {name: place}. Those on the page that shows are there when this ends, and the pill is decided. */
  const arrive = async (list) => {
    const files = Object.fromEntries(Object.entries(list).map(([name, at]) => [`${name}.dc.html`, at]));
    here.push(...Object.keys(files));
    const now = await v.ev(`document.querySelector("#pages .page-cur").textContent.toLowerCase()`);
    s.add(files);
    for (const [file, at] of Object.entries(files)) if (at.page === now) await until(() => v.ev(`!!document.querySelector('.board[data-file="${file}"]')`), `${file} arrives`);
  };
  const go = (id) => v.ev(`(() => { document.querySelector("#pages").click(); [...document.querySelectorAll("#pages-list [role=option], #pages-list button")].find((n) => n.textContent.includes(${JSON.stringify(id)})).click(); })()`);
  /** As at the start: the four boards, the first page, all of it in view, nothing selected, closed panels. */
  const clean = async () => {
    for (const f of here) s.remove(f);
    here = [];
    await wide(807);
    await tool("select");
    if ((await page()) !== "Shop") await go("Shop");
    await until(() => v.ev(`document.querySelectorAll(".board:not(.off)").length === 2`), "only its own boards are left");
    for (let i = 0; i < 6 && (await v.ev(`!!document.querySelector(".lbl.sel, .lpanel:not([hidden]), .ipanel:not([hidden])")`)); i++) await v.key("Escape");
    await v.ev(`document.getElementById("zoom").click(); document.activeElement.blur()`);
    await v.mouse("mouseMoved", 400, 700);
    await still();
    await gone("no pill is left");
  };
  const each = (name, run) => t.test(name, async (x) => { try { await run(x); } finally { await clean().catch(() => {}); } });

  await each("a board you can't see gives a pill on its side, and one in view gives none", async () => {
    await arrive({ Far: RIGHT });
    const p = await shows("a pill for a board out of view");
    assert.deepEqual([p.side, 807 - p.r, p.h, p.y + p.h / 2], ["r", 10, 28, H / 2], "10 px from the right side, halfway up");
    assert.ok(p.w > 50 && p.w < 75, `it rests small: ${p.w} px`);
    assert.deepEqual([p.way, p.angle, p.open], ["arrow", 90, false]);
    assert.equal(p.label, "Go to new board Far");
    assert.equal(await said(), "New board Far", "a screen reader hears it");
    await clean();
    await arrive({ Near: { x: 100, y: 100, page: "shop" } });
    assert.equal(await pill(), null, "it landed where you look");
    assert.equal(await said(), "");
  });

  await each("left, straight below, straight above: the side and the arrow say where", async () => {
    await arrive({ West: LEFT });
    let p = await shows("on the left", (q) => q.side === "l");
    assert.deepEqual([p.x, Math.round(p.angle)], [10, 270]);
    await clean();
    await arrive({ Below: { x: 225, y: 5000, page: "shop" } });
    p = await shows("straight below");
    assert.equal(p.side, "r", "with no side of its own it takes the right");
    assert.ok(Math.abs(p.angle - 180) < 2, `the arrow points down: ${p.angle}`);
    await clean();
    await arrive({ Above: { x: 225, y: -5000, page: "shop" } });
    p = await shows("straight above");
    assert.ok(p.angle < 2 || p.angle > 358, `the arrow points up: ${p.angle}`);
  });

  await each("it goes to the left only when the whole board lies left of the middle", async () => {
    // Where the middle of the view is on the canvas, in the board's own px.
    const c = await cam(), mid = (403.5 - c.x) / c.s, down = (H - c.y) / c.s + 300;
    for (const [what, x, w, side] of [["its middle a hair to the left", mid - 196, 390, "r"], ["wide, most of it on the left", mid - 900, 1000, "r"], ["all of it on the left", mid - 392, 390, "l"], ["a wide one, all of it on the left", mid - 1002, 1000, "l"]]) {
      await arrive({ Below: { x: Math.round(x), y: Math.round(down), w, page: "shop" } });
      assert.equal((await shows(what)).side, side, what);
      s.remove("Below.dc.html"); await gone(`${what}: gone`);
    }
  });

  await each("the arrow turns as you move, and the side changes only when the board clearly has", async () => {
    await arrive({ Far: { x: 1400, y: 3000, page: "shop" } });
    const p = await shows("a pill"), c = await cam(), middle = (1400 + 195) * c.s + c.x;
    assert.equal(p.side, "r");
    const to = async (dx) => { const now = (1400 + 195) * (await cam()).s + (await cam()).x; await v.wheel(400, 700, now - (403.5 + dx), 0); await still(); return pill(); };
    assert.ok(middle > 403.5 + 81);
    const near = await to(-40);
    assert.equal(near.side, "r", "a little to the left of the middle: it keeps its side");
    assert.ok(near.angle > 180, "but the arrow points there");
    const half = 195 * c.s; // of the board: from here on all of it is on one side
    assert.equal((await to(6 - half)).side, "r", "as long as some of it is on the right");
    assert.equal((await to(-half - 6)).side, "l");
    assert.equal((await to(40)).side, "l", "and back a little: the same");
    assert.equal((await to(half - 6)).side, "l", "as long as some of it is on the left");
    assert.equal((await to(half + 6)).side, "r");
  });

  await each("one press goes there, selects it, and the focus is on the canvas", async () => {
    await arrive({ Far: RIGHT });
    await shows("a pill");
    await v.click(".npill.new .go");
    await gone("it goes");
    await still();
    const at = await v.box('.board[data-file="Far.dc.html"]');
    assert.ok(at.x >= 0 && at.y >= 0 && at.r <= 807 && at.b <= H, "the whole board is in view");
    assert.equal(await chosen(), "Far", "selected, so you see which one is new");
    assert.equal(await v.focused(), "view");
    assert.equal(await said(), "");
  });

  await each("another page: on the left with a page, the page before the name; a press goes to that page", async () => {
    await arrive({ Password: { x: 450, y: 0, page: "account" } });
    const p = await shows("a pill for another page");
    assert.deepEqual([p.side, p.way, p.text, p.label], ["l", "page", "New in Account: Password", "Go to new board in Account: Password"]);
    assert.equal(await said(), "New board Password in Account");
    await v.click(".npill.new .go");
    await until(async () => (await page()) === "Account", "the page changes");
    assert.equal(await chosen(), "Password");
    await gone("it goes");
  });

  await each("on two other pages it says how many, and a page only when every new board is on it", async () => {
    await arrive({ Password: { x: 450, y: 0, page: "account" } });
    await arrive({ Invite: { x: 450, y: 0, page: "team" } });
    let p = await shows("two boards", (q) => q.text.startsWith("2 new"));
    assert.deepEqual([p.text, p.way, p.label], ["2 new on 2 pages", "page", "Go to 2 new boards on 2 pages"]);
    assert.equal(await said(), "2 new boards on 2 pages");
    await v.click(".npill.new .go");
    await until(async () => (await page()) === "Account", "the first page first");
    p = await shows("one is left", (q) => q.text.startsWith("New "));
    assert.equal(p.text, "New in Team: Invite");
    await arrive({ Limits: { x: 900, y: 0, page: "team" } });
    p = await shows("both on one page", (q) => q.text.startsWith("2 new"));
    assert.equal(p.text, "2 new in Team");
  });

  await each("several: one press shows as many as you can read, the pill counts the rest", async () => {
    await arrive(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Row${i}`, { x: 3000 + 450 * i, y: 1200, page: "shop" }])));
    const p = await shows("ten boards", (q) => q.text.startsWith("10 new"));
    assert.equal(p.text, "10 new boards");
    await v.click(".npill.new .go");
    const rest = await shows("the rest", (q) => q.text.startsWith("2 new"));
    await still();
    assert.equal(rest.side, "r");
    assert.ok((await cam()).s >= 0.2, "at a zoom you can read");
    for (const i of [0, 7]) { const at = await v.box(`.board[data-file="Row${i}.dc.html"]`); assert.ok(at.x >= 0 && at.r <= 807, `Row${i} is in view`); }
    assert.equal(await chosen(), "", "nothing selected: they are several");
    await v.click(".npill.new .go");
    await gone("the second press shows the last two");
  });

  await each("a board so big that it lands under 20 % zoom still counts as seen", async () => {
    await arrive({ Tall: { x: 5000, y: -1200, w: 1710, h: 3300, page: "shop" } });
    await shows("a pill");
    await v.click(".npill.new .go");
    await gone("it goes");
    await still();
    assert.ok((await cam()).s < 0.2, "too small to read");
    assert.equal(await pill(), null);
  });

  await each("found by panning: it goes when the board's middle is in view", async () => {
    await arrive({ Far: { x: 1600, y: 0, page: "shop" } });
    await shows("a pill");
    await v.wheel(400, 700, 200, 0); await still();
    assert.ok(await pill(), "not there yet");
    await v.wheel(400, 700, 600, 0); await still();
    await gone("found");
    await v.wheel(400, 700, -800, 0); await still();
    assert.equal(await pill(), null, "and it does not come back");
  });

  await each("the cross and Esc dismiss it from each part, and do nothing else; the next board brings it back", async () => {
    await v.click('.lbl[data-file="Start.dc.html"] .t');
    await arrive({ One: RIGHT });
    await shows("a pill");
    const p = await pill();
    await v.mouse("mouseMoved", p.x + p.w / 2, p.y + 14);
    await shows("it opens", (q) => q.open);
    await v.click(".npill.new .cl");
    await gone("the cross");
    assert.equal(await v.focused(), "view");
    await v.mouse("mouseMoved", 400, 700);
    let n = 0;
    for (const part of [".go", ".cl"]) {
      await arrive({ [`Next${++n}`]: { ...RIGHT, y: 900 * n } });
      const q = await shows("the next board brings it back");
      assert.equal(q.label, `Go to new board Next${n}`, "only the new one counts");
      await v.ev(`document.querySelector(".npill.new .go").focus({ focusVisible: true })`);
      await shows("it opens by key", (x) => x.open);
      await v.ev(`document.querySelector(".npill.new ${part}").focus({ focusVisible: true })`);
      await v.key("Escape");
      await gone(`Esc on ${part}`);
      assert.equal(await v.focused(), "view", "the focus goes to the canvas");
      assert.equal(await chosen(), "Start", "Esc did nothing else");
    }
  });

  await each("a long name is cut at 260 px, only when it is open", async () => {
    await arrive({ "Returns with a gift card and two addresses": RIGHT });
    const p = await shows("a pill");
    assert.ok(p.w < 75, "small at rest");
    await v.ev(`document.querySelector(".npill.new .go").focus({ focusVisible: true })`);
    const q = await shows("open", (x) => x.open);
    assert.ok(q.w > 240 && q.w <= 260, `at most 260 px: ${q.w}`);
    assert.equal(807 - q.r, 10, "it opens inwards");
    assert.deepEqual(await v.ev(`(() => { const m = document.querySelector(".npill.new .more"); return [m.scrollWidth > m.clientWidth, getComputedStyle(m).textOverflow]; })()`), [true, "ellipsis"]);
    const [c, g] = [await v.box(".npill.new .cl"), await v.box(".npill.new .more")];
    assert.ok(c.w === 26 && c.r <= g.x, "the cross has its place beside the name");
  });

  await each("pointing at it opens it, the arrow nudges twice for a board and once when pointed at, never when you leave", async () => {
    await v.ev(`window.__n = []; for (const e of ["animationstart", "animationiteration"]) document.addEventListener(e, (x) => { if (/^pill-[abh]$/.test(x.animationName)) __n.push(e.slice(9) + ":" + x.target.tagName); })`);
    const count = (x) => v.ev(`__n.filter((n) => n === ${JSON.stringify(x)}).length`), idle = () => until(() => v.ev(`!document.getAnimations().some((a) => /^pill-[abh]$/.test(a.animationName))`), "the arrow rests");
    await arrive({ Far: RIGHT });
    const p = await shows("a pill");
    await until(() => count("iteration:path"), "it nudges");
    await idle();
    assert.deepEqual([await count("start:path"), await count("iteration:path")], [2, 2], "twice, on both strokes of the arrow");
    await v.mouse("mouseMoved", p.r - 20, p.y + 14);
    await shows("it opens", (q) => q.open);
    await until(() => count("start:g"), "once for the pointer");
    await idle();
    await v.mouse("mouseMoved", 400, 700);
    await shows("it folds", (q) => !q.open && q.w < 75);
    await idle();
    assert.deepEqual([await count("start:path"), await count("start:g"), await count("iteration:g")], [2, 1, 0]);
    await arrive({ Two: { ...RIGHT, y: 900 } });
    await until(async () => (await count("start:path")) === 4, "and again for the next board");
  });

  await each("a press with the mouse does not keep it open, the keyboard does", async () => {
    await arrive(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Row${i}`, { x: 3000 + 450 * i, y: 1200, page: "shop" }])));
    await shows("a pill", (q) => q.text.startsWith("10 new"));
    await v.click(".npill.new .go");
    await shows("the rest", (q) => q.text.startsWith("2 new"));
    await v.mouse("mouseMoved", 400, 700);
    await shows("it folds when the pointer leaves", (q) => !q.open);
    await v.ev(`document.getElementById("view").focus()`);
    await v.key("Tab"); // before the boards, however many they are
    await shows("Tab from the canvas reaches it and opens it", (q) => q.open);
    assert.equal(await v.ev(`document.activeElement.matches(".npill.new .go")`), true);
    await v.key("Tab");
    assert.equal(await v.ev(`document.activeElement.matches(".npill.new .cl")`), true, "then the cross");
    await v.ev(`document.querySelector(".npill.new .go").focus({ focusVisible: true })`);
    await v.key("Enter");
    await gone("Enter goes there");
    assert.equal(await v.focused(), "view");
  });

  // How each part comes and goes: seconds and delay for the text's fade, the cross and Block, as on the approved board.
  await each("the crosses of both pills say in a tooltip what a screen reader hears", async () => {
    assert.deepEqual(await v.ev(`[...document.querySelectorAll(".npill .cl")].map((n) => [n.title, n.getAttribute("aria-label")])`), [["Close", "Close"], ["Dismiss", "Dismiss"]]);
  });

  await each("what you do by key moves nothing, and what you point at waits 0.1 s; one that is open already doesn't fade again", async () => {
    const how = () => v.ev(`Object.fromEntries([".more", ".cl"].map((q) => { const c = getComputedStyle(document.querySelector(".npill.new " + q)); return [q, c.transitionProperty === "none" ? "at once" : c.transitionProperty.split(", ").map((p, i) => [p, c.transitionDuration.split(", ")[i], c.transitionDelay.split(", ")[i]].join(" ")).join(", ")]; }))`);
    await arrive({ Far: RIGHT });
    const p = await shows("a pill");
    assert.deepEqual(await how(), { ".more": "opacity 0.12s 0s, max-width 0s 0.12s", ".cl": "width 0s 0.12s" }, "it folds after the text has gone");
    await v.mouse("mouseMoved", p.r - 20, p.y + 14);
    assert.deepEqual(await how(), { ".more": "max-width 0s 0.1s, opacity 0.12s 0.1s", ".cl": "width 0s 0.1s" }, "pointed at");
    await v.ev(`document.querySelector(".npill.new").classList.add("is-open")`);
    assert.deepEqual(await how(), { ".more": "at once", ".cl": "at once" }, "pointed at while it is open");
    await v.ev(`document.querySelector(".npill.new").classList.remove("is-open")`);
    await v.mouse("mouseMoved", 400, 700);
    await v.ev(`document.querySelector(".npill.new .go").focus({ focusVisible: true })`);
    assert.deepEqual(await how(), { ".more": "at once", ".cl": "at once" }, "by key");
    await shows("and it is open", (q) => q.open);
  });

  await each("reduced motion: no nudge, no slide and no flight", async () => {
    await v.p("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      await v.ev(`window.__m = []; document.addEventListener("animationstart", (x) => __m.push(x.animationName))`);
      await arrive({ Far: RIGHT });
      const p = await shows("a pill");
      await until(() => v.ev("__m.length"), "it fades in");
      await v.mouse("mouseMoved", p.r - 20, p.y + 14);
      await shows("it opens", (q) => q.open);
      assert.deepEqual(await v.ev(`__m.filter((n) => !/fade/.test(n))`), []);
      await v.ev(`window.__flights = 0; if (!window.__animate) { window.__animate = Element.prototype.animate; Element.prototype.animate = function (...a) { if (this.id === "layer") __flights++; return __animate.apply(this, a); }; }`);
      const press = async () => { const was = await cam(); await v.click(".npill.new .go"); await gone("it goes"); await still(); assert.ok(Math.abs((await cam()).x - was.x) > 300, "the press goes there"); return v.ev("__flights"); };
      assert.equal(await press(), 0, "it is there at once");
      await clean(); await v.p("Emulation.setEmulatedMedia", { features: [] }); await v.ev("__flights = 0");
      await arrive({ Far: RIGHT }); await shows("a pill");
      assert.equal(await press(), 1, "without it, it flies");
    } finally { await v.p("Emulation.setEmulatedMedia", { features: [] }); }
  });

  // ---------- where it stands ----------
  // Shut and open, at this width: inside the view, 8 px clear of every open panel, and halfway up unless one lies there.
  const place = async (w, side, what) => {
    const bad = [], say = (x) => bad.push(`${w} px, ${side}, ${what}: ${x}`);
    await wide(w);
    const near = (p, q) => p.x < q.r + 8 && q.x < p.r + 8 && p.y < q.b + 8 && q.y < p.b + 8;
    for (const open of [false, true]) {
      await v.ev(open ? `document.querySelector(".npill.new .go")?.focus({ focusVisible: true })` : `document.activeElement.blur()`);
      const p = await until(async () => { const q = await pill(); return q?.rests && q.open === open && q; }, "the pill", 1500).catch(() => null);
      if (!p) { say(`no ${open ? "open " : ""}pill`); continue; }
      if (p.side !== side && !open) say(`it is on the side ${p.side}`);
      if (p.x < 10 || p.r > w - 10 || p.y < 52 || p.b > H - 60) say(`outside: ${JSON.stringify(p)}`);
      const panels = [];
      for (const sel of PANELS) { const q = await v.box(sel); if (q) panels.push([sel, q]); }
      for (const [sel, q] of panels) if (near(p, q)) say(`${open ? "open, " : ""}not clear of ${sel}: ${JSON.stringify([p, q])}`);
      const edge = side === "l" ? p.x : w - p.r;
      if (!panels.length && (edge !== 10 || p.y !== H / 2 - 14)) say("not in its place");
    }
    await v.ev("document.activeElement.blur()");
    return bad;
  };
  const WIDTHS = [807, 660, 599, 368, 280];
  const TALL = ".lpanel, .ipanel, .cpanel, .vpanel";
  const tall = (px) => v.ev(`for (const n of document.querySelectorAll("${TALL}")) n.style.height = "${px}"`); // as with much in them, so they reach the middle; their own CSS keeps them inside
  const open = {
    "nothing": async () => {},
    "Layers": async () => { await v.click('.lbl[data-file="Start.dc.html"] .t'); await v.click("#tb-layers"); await until(() => v.box(".lpanel"), "Layers"); },
    "Inspector": async () => { const at = await v.box('.board[data-file="Start.dc.html"]'); await until(async () => { await v.mouse("mousePressed", at.x + 12, at.y + 8, { button: "left", clickCount: 1 }); await v.mouse("mouseReleased", at.x + 12, at.y + 8, { button: "left", clickCount: 1 }); return until(() => v.box("#tb-inspector"), "an element", 800); }, "an element is selected"); await v.click("#tb-inspector"); await until(() => v.box(".ipanel"), "the inspector"); },
    "Comments": async () => { await v.ev(`document.querySelector('[data-more="comments"]').click()`); await until(() => v.box(".cpanel"), "Comments"); },
    "Versions": async () => { await v.ev(`document.querySelector('[data-more="versions"]').click()`); await until(() => v.box(".vpanel"), "Versions"); },
    "Tweaks": async () => { await v.ev(`document.querySelector('.lbl[data-file="Start.dc.html"] .play').click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play on canvas").click()`); if (!(await v.box(".tweaks"))) await v.click("#tb-tweaks"); await until(() => v.box(".tweaks"), "Tweaks"); await v.wheel(400, 100, 0, -640); await still(); }, // the board that plays out of the pill's way
    "attachments": async () => { await open.Layers(); await v.click(".lpanel .lrow .ladd"); await v.click("#tb-layers"); await until(() => v.box(".cap-tray"), "the tray"); },
  };
  const shut = async () => { await v.ev(`document.querySelector(".cap-tray .cap-acts .ghost")?.click(); if (document.querySelector(".vpanel:not([hidden])")) document.querySelector('[data-more="versions"]').click(); if (document.querySelector('.tweaks:not([hidden])')) document.getElementById("tb-tweaks").click()`); await tool("select"); };
  for (const [what, run] of Object.entries(open)) {
    await each(`it stays 8 px clear at every width: ${what}`, async () => {
      const bad = [];
      try {
        await run();
        await tall("560px");
        for (const [side, at] of [["r", RIGHT], ["l", LEFT]]) {
          await wide(807);
          await arrive({ [`Out${side}`]: at });
          await shows("a pill");
          for (const w of WIDTHS) bad.push(...await place(w, side, what));
          s.remove(`Out${side}.dc.html`);
          await gone("the board is gone");
        }
      } finally { await wide(807); await tall(""); await shut(); }
      assert.deepEqual(bad, []);
    });
  }

  await each("Layers and the inspector together, wide and then narrower; and opening or closing one moves it", async () => {
    await wide(900);
    await open.Inspector();
    const l = await v.box("#tb-layers");
    for (const type of ["mousePressed", "mouseReleased"]) await v.mouse(type, l.x + 9, l.y + 9, { button: "left", clickCount: 1, modifiers: 8 });
    await until(async () => (await v.box(".lpanel")) && (await v.box(".ipanel")), "both are open");
    await tall("560px");
    const bad = [];
    for (const [side, at] of [["r", RIGHT], ["l", LEFT]]) {
      await arrive({ [`Out${side}`]: at });
      await shows("a pill");
      for (const w of [900, 807, 660, 599, 368]) bad.push(...await place(w, side, "both"));
      s.remove(`Out${side}.dc.html`);
      await gone("the board is gone");
    }
    assert.deepEqual(bad, []);
    await wide(807);
    await arrive({ Out: LEFT });
    const panel = await v.box(".lpanel");
    await shows("beside Layers", (p) => p.x === panel.r + 8);
    await v.click("#tb-layers");
    await shows("back at the side when it closes", (p) => p.x === 10);
    await v.click("#tb-layers");
    await shows("beside it when it opens", (p) => p.x === panel.r + 8);
    await tall("");
    await shows("back at the side when it is too short to reach it", (p) => p.x === 10);
  });

  await each("an answer about the canvas that is overtaken by a newer one changes nothing: a board that is gone stays gone", async () => {
    await v.ev(`window.__held = []; window.__fetch = window.fetch; window.fetch = async (url, o) => {
      const r = await __fetch(url, o);
      if (String(url).includes("/__atelier/canvas?")) { const boards = (await r.clone().json()).boards.map((b) => b.file); await new Promise((go) => __held.push({ far: boards.includes("Far.dc.html"), go })); }
      return r; }`);
    const held = (far) => until(() => v.ev(`__held.some((h) => h.far === ${far})`), `an answer ${far ? "with" : "without"} it is on its way`);
    const comes = (far) => v.ev(`(async () => { for (const h of __held) if (h.far === ${far}) h.go(); await new Promise((r) => setTimeout(r, 100)); })()`);
    const there = () => v.ev(`!!document.querySelector('.board[data-file="Far.dc.html"]')`);
    try {
      s.add({ "Far.dc.html": RIGHT }); await held(true); await comes(true);
      assert.ok(await there(), "in order, it comes"); await shows("with its pill");
      s.remove("Far.dc.html"); await held(false); await comes(false);
      assert.ok(!(await there()), "and goes"); await gone("with its pill");
      await v.ev("__held.length = 0");
      s.add({ "Far.dc.html": RIGHT }); await held(true);
      s.remove("Far.dc.html"); await held(false);
      await comes(false); await comes(true);
      assert.deepEqual([await there(), await pill()], [false, null], "the older answer comes last");
    } finally { await v.ev("window.fetch = __fetch; for (const h of __held) h.go()"); s.remove("Far.dc.html"); }
  });

  await each("in a window so low that a panel leaves no row free it waits, and shows when there is room again", async () => {
    await v.click('.lbl[data-file="Start.dc.html"] .t');
    await until(async () => (await chosen()) === "Start", "a board is selected, so Layers can open");
    await v.size(368, 260);
    await until(async () => (await v.ev("innerHeight")) === 260, "a low window");
    try {
      await arrive({ Far: RIGHT });
      await shows("it is there while the panel is closed");
      await v.click("#tb-layers");
      await tall("560px");
      const q = await until(() => v.box(".lpanel"), "Layers");
      assert.ok(q.y - 36 < 52 && q.b + 8 > 260 - 66 - 28 && q.w > 368 - 98, `the panel leaves no row: ${JSON.stringify(q)}`);
      await gone("it waits instead of lying over the panel");
      assert.equal(await said(), "");
      await v.click("#tb-layers");
      const p = await shows("the board was not forgotten");
      assert.equal(p.label, "Go to new board Far");
    } finally { await tall(""); await v.size(807); }
  });

  await each("a new width that brings the board into view clears it", async () => {
    await wide(368);
    await v.ev(`document.getElementById("zoom").click()`); await still();
    const c = await cam();
    await arrive({ Beside: { x: Math.round((500 - c.x) / c.s), y: 0, page: "shop" } });
    await shows("out of view when it is narrow");
    await wide(807);
    await gone("in view when it is wide");
  });

  // ---------- when it waits ----------
  const play = (whole) => v.ev(`document.querySelector('.lbl[data-file="Start.dc.html"] .play').click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play ${whole ? "full screen" : "on canvas"}").click()`);

  await each("while you play it waits only where it would lie over that board, and shows when you stop", async () => {
    await play();
    await arrive({ Far: RIGHT });
    await shows("beside the board it shows");
    const at = await v.box('.board[data-file="Start.dc.html"]');
    await v.wheel(400, 830, -(807 - 40 - at.r), 0); await still();
    await gone("over the board it waits");
    assert.equal(await said(), "");
    await v.wheel(400, 830, 300, 0); await still();
    await shows("out of the way it shows");
    await v.wheel(400, 830, -300, 0); await still();
    await gone("it waits again");
    await arrive({ Two: { ...RIGHT, y: 900 } });
    assert.equal(await pill(), null, "also one that comes now");
    await tool("select");
    await shows("you stop: what waited shows", (p) => p.text.startsWith("2 new"));
  });

  await each("full-screen Play shows none; what waited shows when you leave", async () => {
    await arrive({ Far: RIGHT });
    await v.wheel(400, 700, 0, 3000); await still(); // the view that comes back is elsewhere
    await shows("a pill");
    await play(true);
    await gone("full screen");
    await arrive({ Under: { x: 100, y: 300, w: 200, h: 200, page: "shop" } }); // where the played board fills the screen
    assert.equal(await pill(), null);
    await v.key("Escape");
    await shows("it shows when you leave, also the one you could not see", (p) => p.text.startsWith("2 new"));
  });

  await each("a pause changes nothing for it, and pressing it is not stepping in", async () => {
    await play();
    await v.ev("__asked.length = 0");
    await arrive({ Far: RIGHT });
    await shows("a pill");
    await v.click(".npill.new .go");
    await gone("it goes"); await still();
    const steps = () => v.ev(`__asked.filter((u) => u.includes("/stepin")).length`);
    assert.equal(await steps(), 0, "no agent is stopped by looking");
    const at = await v.box('.board[data-file="Far.dc.html"]');
    await until(() => v.ev(`!!document.querySelector('.board[data-file="Far.dc.html"].live')`), "the board is live");
    await until(async () => { for (const type of ["mousePressed", "mouseReleased"]) await v.mouse(type, at.x + 40, at.y + 200, { button: "left", clickCount: 1 }); return until(steps, "", 300); }, "a press in the board does stop them"); // again until it lands: the frame has only just loaded
    await arrive({ Two: LEFT });
    await shows("a board that comes during the pause brings it", (p) => p.side === "l");
  });

  await each("it waits for a stroke and for an open comment box; one that shows stays", async () => {
    const at = await v.box('.board[data-file="Start.dc.html"]'), down = () => v.mouse("mousePressed", at.x + 40, at.y + 200, { button: "left", clickCount: 1 });
    const pull = () => v.mouse("mouseMoved", at.x + 140, at.y + 300, { button: "left", buttons: 1 }), up = () => v.mouse("mouseReleased", at.x + 140, at.y + 300, { button: "left", clickCount: 1 });
    await v.key("r"); // Area
    await down(); await pull();
    await arrive({ One: RIGHT });
    assert.equal(await pill(), null, "not during the stroke");
    await up();
    await shows("when it ends");
    await down(); await pull();
    assert.ok(await pill(), "one that shows stays");
    await up();
    await clean();

    await v.ev(`document.querySelector('[data-more="comments"]').click()`);
    const c = await v.box('.board[data-file="Start.dc.html"]');
    await v.mouse("mousePressed", c.x + 40, c.y + 100, { button: "left", clickCount: 1 }); await v.mouse("mouseMoved", c.x + 90, c.y + 180, { button: "left", buttons: 1 }); await v.mouse("mouseReleased", c.x + 90, c.y + 180, { button: "left", clickCount: 1 });
    await until(() => v.box(".cpop"), "the comment box");
    await arrive({ Two: LEFT });
    assert.equal(await pill(), null, "not while the box is open");
    await v.key("Escape");
    await until(async () => !(await v.box(".cpop")), "the box closes");
    await shows("then it shows", (p) => p.side === "l");
    await tool("select");
  });

  await each("it waits for a stroke of the pen on a picture too", async () => {
    await v.ev(`document.querySelector('[data-more="screenshot"]').click()`);
    const cv = await until(() => v.box(".cap-edit canvas"), "the editor");
    await v.mouse("mousePressed", cv.x + 5, cv.y + 5, { button: "left", clickCount: 1 }); await v.mouse("mouseMoved", cv.x + 30, cv.y + 30, { button: "left", buttons: 1 });
    await arrive({ One: RIGHT });
    assert.equal(await pill(), null);
    await v.mouse("mouseReleased", cv.x + 30, cv.y + 30, { button: "left", clickCount: 1 });
    await shows("when it ends");
    await v.ev(`[...document.querySelectorAll(".cap-edit button")].find((n) => n.textContent === "Cancel").click()`);
  });

  await each("it is in no picture and no recording, and a picture that moves the view does not count as seeing it", async () => {
    await arrive({ Far: { x: 1500, y: 0, page: "shop" } });
    await shows("a pill");
    const cmd = (op, args) => (op === "view" ? s.post("/__agent/shot", { canvas: s.id, view: true, ...args }) : s.post("/__agent/cmd", { canvas: s.id, op, args }));
    const ref = () => crypto.randomUUID();
    await v.ev("__shots.length = 0");
    for (const [op, args] of [["shot", { board: "Start.dc.html" }], ["view", { chrome: true }], ["view", { chrome: false }], ["view", { fit: true }], ["frames", { board: "Start.dc.html", ms: 1000 }]]) {
      const r = await cmd(op, { ...args, ...(op === "view" ? {} : { ref: ref() }) });
      assert.equal(r.error, op === "view" ? "the native snapshot did not arrive" : undefined, `${op}: ${r.error}`); // the stand-in for the window takes one and writes no file
      assert.ok(await pill(), `after ${op} it shows as before`);
    }
    const shots = await v.ev("__shots");
    assert.ok(shots.length >= 7, `${shots.length} pictures`);
    assert.deepEqual(shots.filter((x) => x.pills), []);
    assert.notEqual(shots[3].layer, shots[2].layer, "the fourth picture did move the view, over the new board");
  });

  await each("a board that came while the line to the server was down is found when it is back", async () => {
    await v.ev("__cut()");
    s.add({ "Late.dc.html": RIGHT }); here.push("Late.dc.html");
    await until(pill, "a pill", 5000);
  });
});

// The Mac skips a page's buttons unless they say that they can be reached, and Chrome does not: so a hidden web view, set
// up like the one Atelier runs in (helpers/web/main.swift), presses Tab.
test("Tab reaches every button of both pills in a Mac web view", { skip: process.platform !== "darwin" || spawnSync("xcrun", ["--find", "swiftc"]).status !== 0, timeout: 90000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "atelier-tab-")), tab = path.join(tmp, "tab");
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  execFileSync("xcrun", ["swiftc", "-Onone", new URL("./newpill/tab.swift", import.meta.url).pathname, "-o", tab]);
  const s = await serve(t, { pages, boards: start });
  // Its window is on no screen. Once New shows, the page is told that it is on one, so that an agent can move the view.
  const ready = `(() => { if (window.__atelierInit) __atelierInit(${JSON.stringify(s.d.token)}); if (document.querySelector(".npill.new.on")) Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); return document.querySelectorAll(".npill.on").length === 2; })()`;
  const run = spawn(tab, [`${s.d.ui}/__shell/index.html#canvas=${s.id}`, ready, `document.activeElement.closest(".npill")?.classList[1] + " " + document.activeElement.classList[0]`, "12"]);
  let out = "";
  run.stdout.on("data", (c) => { out += c; });
  const ended = new Promise((r) => run.on("exit", r));
  t.after(() => run.kill());
  await until(async () => (await s.view()).visibleArtboards?.length, "the shell runs in it", 15000);
  const move = () => s.post("/__agent/go", { canvas: s.id, zoom: 0.3 }), no = await move();
  assert.deepEqual([no.status, /not on the person's screen/.test(no.error)], [409, true], `a canvas that nobody sees is not moved: ${JSON.stringify(no)}`);
  s.add({ "Far.dc.html": RIGHT });
  await until(async () => (await move()).status !== 409, "on a screen it is", 15000);
  await ended;
  const { error, focus, allControls } = JSON.parse(out);
  assert.equal(error, undefined, error);
  if (allControls) return t.skip("this Mac lets Tab reach every button, so nothing is proven here");
  const at = focus.filter((f) => !f.startsWith("undefined"));
  assert.deepEqual([...new Set(at)], ["back go", "back cl", "back blk", "new go", "new cl"], `Tab went to: ${focus.join(", ")}`);
  assert.ok(!focus.some((f) => / (page|tool)/.test(f)), "and it skips a button that does not say so");
});

test("when the line to Chrome closes, what is open and what comes after fails at once and says so", { skip: noChrome, timeout: 30000 }, async (t) => {
  const made = [], Real = globalThis.WebSocket;
  globalThis.WebSocket = class extends Real { constructor(...a) { super(...a); made.push(this); } };
  t.after(() => { globalThis.WebSocket = Real; });
  const s = await serve(t, { boards: { "Start.dc.html": { x: 0, y: 0 } } }), b = await browser(t), v = await b.open(s);
  const said = (p) => p.then(() => "an answer", (e) => e.message), late = new Promise((r) => setTimeout(r, 3000, "nothing in 3 s"));
  const open = said(v.ev("new Promise(() => {})")), wait = said(until(() => v.ev("false"), "something", 20000));
  await v.ev("1"); made.at(-1).close();
  for (const [what, p] of [["open", open], ["a wait", wait], ["later", open.then(() => said(v.ev("1")))], ["a wait that starts later", open.then(() => said(until(() => v.ev("1"), "something", 20000)))]])
    assert.match(await Promise.race([p, late]), /^the line to Chrome closed \(code \d+; Chrome runs\): /, what);
});

test("a run that is killed leaves no Chrome and no folder", { skip: noChrome || process.platform === "win32", timeout: 60000 }, async (t) => {
  const run = spawn(process.execPath, ["--input-type=module", "-e", `
    const { browser, serve } = await import(${JSON.stringify(new URL("./newpill/shell.mjs", import.meta.url).href)});
    const t = { after() {} }, s = await serve(t, { boards: { "Start.dc.html": { x: 0, y: 0 } } }), b = await browser(t);
    await b.open(s);
    console.log(JSON.stringify([s.root, b.dir]));
    setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => run.kill("SIGKILL"));
  const dirs = JSON.parse(await new Promise((r) => run.stdout.once("data", r)));
  const left = () => dirs.map((d) => [spawnSync("pgrep", ["-f", `user-data-dir=${d}`], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean).length, fs.existsSync(d)]);
  assert.ok(left()[1][0] > 0 && left().every(([, there]) => there), `it runs: ${JSON.stringify(left())}`);
  run.kill("SIGKILL"); // nothing in it can clean up
  try { await until(() => left().every(([n, there]) => !n && !there), "all of it is gone", 10000); } finally { for (const d of dirs) { spawnSync("pkill", ["-f", `user-data-dir=${d}`]); fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); } }
});
