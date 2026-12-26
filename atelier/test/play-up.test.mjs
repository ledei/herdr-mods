// The board you play moves up: with Tweaks at the bottom over it, the view is raised until the board is 12 px clear, never
// so far that its name goes under the row at the top, and it goes back when Tweaks or Play ends. In the real shell, in a
// Chrome of its own. The glide in WebKit is not what this proves.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NATIVE, board, browser, noChrome, serve, until } from "./newpill/shell.mjs";

const A = "Alpha.dc.html", B = "Beta.dc.html", P = "Profile.dc.html";
const props = { title: { editor: "text", default: "Hi" }, mock: { editor: "boolean", default: true }, count: { editor: "range", min: 0, max: 20, default: 3 } };
const html = (name) => board({ name, props });
/** What a picture would show of the lift (NATIVE notes the transform only). */
const SPY = `(() => { const host = window.webkit.messageHandlers.atelierShell, post = host.postMessage; window.__raised = [];
  host.postMessage = (m) => { if (m.type === "snapshot") __raised.push(getComputedStyle(document.getElementById("layer")).translate); post(m); }; })();`;
const PAGES = [{ id: "shop", name: "Shop" }, { id: "account", name: "Account" }];
const canvas = (h = 300) => ({ pages: PAGES, boards: { [A]: { x: 0, y: 0, h, page: "shop", html: html("Alpha") }, [P]: { x: 0, y: 0, h: 300, page: "account", html: html("Profile") } } });

/** A canvas and a page of the shell for it, and what the tests do there. */
async function rig(t, what = canvas(), { width = 600, open = true, before = "" } = {}) {
  const s = await serve(t, what), b = await browser(t);
  await s.post("/__atelier/settings", { tweaksOpen: false });
  const v = await b.open(s, { width, before: NATIVE + SPY + before });
  const frame = () => v.ev("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))");
  /** Where a board stands once nothing glides, flies or waits to be written. */
  const still = async () => {
    let was = "";
    await frame();
    await until(async () => { const now = await v.ev(`(() => { const l = document.getElementById("layer"); return [l.style.transform, getComputedStyle(l).translate, l.getAnimations().length, l.classList.contains("moving")].join("|"); })()`), same = now === was && /\|0\|false$/.test(now); was = now; return same; }, "the view is still");
  };
  const at = async (file = A) => { await still(); return v.box(`.board[data-file="${file}"]`); };
  const label = async (file = A) => v.box(`.lbl[data-file="${file}"]`);
  const tw = () => v.box(".tweaks");
  const playing = () => v.ev(`!document.body.classList.contains("select")`);
  const play = async (name = A, how = "on canvas") => { await v.ev(`document.querySelector('.lbl[data-file="${name}"] .play').click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play ${how}").click()`); await until(playing, "it plays"); };
  const toggle = () => v.click("#tb-tweaks");
  const openTweaks = async () => { await toggle(); await until(() => v.ev(`document.querySelectorAll(".tweaks .tw").length`), "its rows show"); };
  const stop = async () => { await v.ev(`document.querySelector('[data-tool="select"]').click()`); await until(async () => !(await playing()), "it stops"); };
  const toPage = async (name) => { await v.ev(`document.querySelector("#pages").click(); [...document.querySelectorAll("#pages-list [role=option], #pages-list button")].find((n) => n.textContent.includes("${name}")).click()`); await still(); };
  const wide = async (w) => { await v.size(w); await until(async () => (await v.ev("innerWidth")) === w, `${w} px`); await frame(); };
  const raised = () => v.ev(`getComputedStyle(document.getElementById("layer")).translate`);
  /** Plays Alpha with Tweaks open and says where it stood before, and where it stands now. */
  const lifted = async () => { await play(); const was = await at(); if (open) await openTweaks(); const now = await at(); return { was, now }; };
  return { s, b, v, frame, still, at, label, tw, play, toggle, openTweaks, stop, toPage, wide, raised, lifted };
}
const same = (a, b, what) => assert.ok(Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.w - b.w) <= 1, `${what}: ${JSON.stringify([a, b])}`);
const up = (was, now, what) => assert.ok(was.y - now.y > 20, `${what}: ${JSON.stringify([was, now])}`);

test("the board you play moves up", { skip: noChrome, timeout: 400000 }, async (t) => {
  await t.test("to 12 px clear of Tweaks, at the same size, with a glide the camera's transform knows nothing of", async (t) => {
    const r = await rig(t);
    await r.play();
    const was = await r.at(), matrix = await r.v.ev(`getComputedStyle(document.getElementById("layer")).transform`);
    await r.toggle();
    await until(() => r.v.ev(`document.getElementById("layer").getAnimations().some((a) => a.transitionProperty === "translate" && a.effect.getTiming().duration === 200 && a.effect.getTiming().easing === "cubic-bezier(0.77, 0, 0.175, 1)")`), "it glides");
    const now = await r.at();
    assert.equal(Math.round((await r.tw()).y - now.b), 12);
    assert.deepEqual([now.w, now.h, now.x], [was.w, was.h, was.x]);
    assert.equal(await r.v.ev(`getComputedStyle(document.getElementById("layer")).transform`), matrix);
    await r.toggle();
    same(await r.at(), was, "closed: back");
  });

  await t.test("never so far that its name goes under the row at the top", async (t) => {
    const r = await rig(t, canvas(600));
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    assert.equal(Math.round((await r.label()).y), 52);
    assert.ok((await r.tw()).y - now.b < 12, "so it is still under Tweaks");
  });

  await t.test("with room beside the board nothing moves, and Stop and Esc take it back", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it can move");
    await r.wide(807);
    await r.still();
    assert.equal(await r.raised(), "none", "at the side nothing is raised");
    await r.wide(600);
    same(await r.at(), now, "narrow again");
    await r.stop();
    same(await r.at(), was, "stopped: back");
    await r.play();
    same(await r.at(), now, "it plays again, Tweaks left open");
    await r.v.key("Escape");
    await r.v.key("Escape");
    same(await r.at(), was, "Esc twice: back");
  });

  for (const [how, move] of [
    ["a scroll", (r) => r.v.wheel(300, 90, 0, 40)],
    ["a pinch", (r) => r.v.ev(`for (const [type, scale] of [["gesturestart", 1], ["gesturechange", 1.2]]) document.getElementById("view").dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale, clientX: 300, clientY: 90 }))`)],
    ["a drag", async (r) => { await r.v.mouse("mousePressed", 560, 90, { button: "left", clickCount: 1 }); await r.v.mouse("mouseMoved", 560, 60, { button: "left", buttons: 1 }); await r.v.mouse("mouseReleased", 560, 60, { button: "left" }); }],
    ["the zoom button", (r) => r.v.ev(`document.getElementById("zoom").click()`)],
  ]) await t.test(`after ${how} of yours the view stays, also when Tweaks closes, until Tweaks is opened again`, async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    await move(r);
    const mine = await r.at();
    assert.equal(await r.raised(), "none", "what you see is the view itself now");
    await r.stop();
    same(await r.at(), mine, "Stop does not undo it");
    await r.play();
    same(await r.at(), mine, "Play lifts nothing again");
    await r.toggle();
    same(await r.at(), mine, "nor does closing Tweaks undo it");
    const closed = await r.at();
    await r.openTweaks();
    const again = await r.at();
    assert.ok(again.y < closed.y - 1 || (await r.tw()).y - closed.b >= 11, `opened again it may lift: ${JSON.stringify([closed, again])}`);
  });

  await t.test("a grab halfway through the glide keeps the place under the hand, and the glide goes on after", async (t) => {
    const r = await rig(t);
    await r.play();
    const was = await r.at();
    const half = async () => {
      await r.toggle();
      await until(() => r.v.ev(`document.getElementById("layer").getAnimations().length`), "it glides");
      await r.v.ev(`(() => { const [a] = document.getElementById("layer").getAnimations(); a.pause(); a.currentTime = 100; })()`);
      return r.v.box(`.board[data-file="${A}"]`);
    };
    let mid = await half();
    await r.v.mouse("mousePressed", 560, 90, { button: "left", clickCount: 1 });
    await r.frame();
    same(await r.v.box(`.board[data-file="${A}"]`), mid, "a press holds it there");
    await r.v.mouse("mouseReleased", 560, 90, { button: "left", clickCount: 1 });
    const end = await r.at();
    assert.ok(end.y < mid.y - 3 && mid.y < was.y - 3, `it was on its way and went on: ${JSON.stringify([was, mid, end])}`);
    await r.toggle(); await r.at();
    mid = await half();
    await r.v.wheel(300, 90, 0, 7);
    same(await r.at(), { ...mid, y: mid.y - 7 }, "a scroll goes on from there");
  });

  await t.test("a lift that comes due while the hand is down waits for it", async (t) => {
    const r = await rig(t);
    await r.play();
    const was = await r.at();
    await r.v.mouse("mousePressed", 560, 90, { button: "left", clickCount: 1 });
    await r.v.ev(`document.getElementById("tb-tweaks").click()`);
    await until(() => r.v.ev(`document.querySelectorAll(".tweaks .tw").length`), "its rows show");
    same(await r.at(), was, "not under the hand");
    await r.v.mouse("mouseReleased", 560, 90, { button: "left", clickCount: 1 });
    up(was, await r.at(), "once it is up");
  });

  await t.test("a press held in the played board itself holds the lift too", async (t) => {
    const r = await rig(t);
    await r.play();
    const was = await r.at();
    await r.v.mouse("mousePressed", 300, was.y + 150, { button: "left", clickCount: 1 });
    await new Promise((q) => setTimeout(q, 200)); // the board's word reaches the shell
    await r.v.ev(`document.getElementById("tb-tweaks").click()`);
    await until(() => r.v.ev(`document.querySelectorAll(".tweaks .tw").length`), "its rows show");
    same(await r.at(), was, "not under the finger");
    await r.v.mouse("mouseReleased", 300, was.y + 150, { button: "left", clickCount: 1 });
    await until(async () => (await r.at()).y < was.y - 20, "once it is up");
  });

  await t.test("Stop while a press is held in the board: its release is never heard, and the next lift still comes", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    await r.v.mouse("mousePressed", 300, now.y + 150, { button: "left", clickCount: 1 });
    await new Promise((q) => setTimeout(q, 200)); // the board's word reaches the shell
    await r.v.ev(`document.querySelector('[data-tool="select"]').click()`);
    await r.v.mouse("mouseReleased", 300, now.y + 150, { button: "left", clickCount: 1 });
    same(await r.at(), was, "stopped: back");
    await r.play();
    same(await r.at(), now, "lifted again");
  });

  await t.test("popped out, the row at the top is lower, and the name stays under it", async (t) => {
    const r = await rig(t, canvas(600));
    const { now } = await r.lifted();
    await r.v.ev(`__atelierMode("popped")`);
    await r.still();
    assert.equal(Math.round((await r.label()).y), 88);
    await r.v.ev(`__atelierMode("panel")`);
    same(await r.at(), now, "docked again");
  });

  await t.test("an agent's move stays; Back goes to a place without the lift, and nothing is lifted again", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    const out = await r.s.post("/__agent/go", { canvas: r.s.id, zoom: 0.8 }, { "x-atelier-agent": "ann", "x-atelier-program": "ann" });
    assert.deepEqual([out.status, out.moved], [200, true], JSON.stringify(out));
    await r.still();
    assert.equal(await r.raised(), "none");
    await r.v.click(".npill.back .go");
    same(await r.at(), was, "Back: as it was before the lift");
    await r.toggle();
    same(await r.at(), was, "and closing Tweaks moves nothing");
  });

  await t.test("to another page and back: the same place, lifted once; the page's saved view holds no lift", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    await r.toPage("Account");
    await r.toPage("Shop");
    same(await r.at(), now, "once, not twice");
    await r.toggle();
    same(await r.at(), was, "no lift in what was saved");
  });

  await t.test("to another page and back after your own scroll: no lift", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    await r.v.wheel(300, 90, 0, 40);
    const mine = await r.at();
    await r.toPage("Account");
    await r.toPage("Shop");
    same(await r.at(), mine, "it stays yours");
  });

  await t.test("a scroll on the other page only: the lift comes back", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    await r.toPage("Account");
    await r.v.wheel(300, 90, 0, 40);
    await r.still();
    await r.toPage("Shop");
    same(await r.at(), now, "this page's view you did not move");
  });

  await t.test("full screen and out: it does not count as a move, and the view kept for it holds no lift", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    await r.stop();
    await r.play(A, "full screen");
    await r.still();
    assert.equal(await r.raised(), "none", "none in full screen");
    await r.v.key("Escape");
    same(await r.at(), was, "out of it: as before");
    await r.play();
    same(await r.at(), now, "and lifted as ever");
    await r.toggle();
    same(await r.at(), was, "closed: back");
  });

  await t.test("a picture that frames another view has no lift in it, and puts both back", async (t) => {
    const r = await rig(t);
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    const shot = await r.s.post("/__agent/shot", { canvas: r.s.id, view: true, fit: true }, { "x-atelier-agent": "ann" });
    assert.match(shot.error, /did not arrive/); // the stand-in writes no file: what it would show is what counts
    assert.deepEqual(await r.v.ev("__raised"), ["none"]);
    same(await r.at(), now, "lifted again as it was");
    await r.toggle();
    same(await r.at(), was, "and the view itself never had it");
  });

  await t.test("the tray's turn: the view goes back while Tweaks steps aside, and up again", async (t) => {
    const r = await rig(t);
    await r.v.click(`.lbl[data-file="${A}"] .t`);
    await r.v.click("#tb-layers");
    await r.v.click(".lpanel .lrow .ladd");
    await until(() => r.v.box(".cap-tray"), "something is attached");
    await r.v.key("Escape");
    const { was, now } = await r.lifted();
    up(was, now, "it moves");
    await r.v.click(".cap-fold");
    same(await r.at(), was, "Tweaks aside: back");
    await r.v.click(".cap-fold");
    same(await r.at(), now, "back again: up again");
  });

  await t.test("with less motion it happens at once", async (t) => {
    const r = await rig(t);
    await r.v.p("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await r.play();
    const was = await r.at();
    await r.v.ev(`document.getElementById("tb-tweaks").click()`);
    assert.equal(await r.v.ev(`document.getElementById("layer").getAnimations().length`), 0);
    up(was, await r.v.box(`.board[data-file="${A}"]`), "it is there");
  });

  await t.test("nothing selected, two boards: the played one stays the one while the view is up", async (t) => {
    const r = await rig(t, { boards: { [A]: { x: 0, y: 0, h: 460, html: html("Alpha") }, [B]: { x: 0, y: 420, h: 60, html: html("Beta") } } });
    await r.v.key("v");
    const was = await r.at();
    await r.openTweaks();
    await r.at();
    await new Promise((q) => setTimeout(q, 400)); // what settles after it
    const now = await r.at();
    up(was, now, "it moves");
    await r.v.mouse("mousePressed", 560, 90, { button: "left", clickCount: 1 }); // a click beside the boards: the target is looked at again
    await r.v.mouse("mouseReleased", 560, 90, { button: "left", clickCount: 1 });
    await new Promise((q) => setTimeout(q, 400));
    same(await r.at(), now, "the view stays where it was lifted to");
    assert.equal(await r.v.ev(`document.querySelector(".tweaks .sh .dim").textContent`), "Alpha");
  });

  await t.test("a canvas that starts its board with Tweaks left open: lifted at once, and the opening is no move of yours", async (t) => {
    const s = await serve(t, canvas()), b = await browser(t);
    const file = path.join(s.dir, "canvas.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), launch: { play: A } }));
    await s.post("/__atelier/settings", { tweaksOpen: true });
    const v = await b.open(s, { width: 600, before: NATIVE + `addEventListener("transitionrun", (e) => { if (e.propertyName === "translate") (window.__glid ??= []).push(document.body.dataset.state); }, true);` });
    await until(() => v.ev(`document.querySelectorAll(".tweaks .tw").length`), "its rows show");
    const tweaks = await until(() => v.box(".tweaks"), "open");
    await until(async () => Math.round(tweaks.y - (await v.box(`.board[data-file="${A}"]`)).b) === 12, "12 px clear");
    assert.deepEqual(await v.ev(`(window.__glid ?? []).filter((x) => x === "starting")`), []);
    await v.click("#tb-tweaks");
    await until(() => v.ev(`getComputedStyle(document.getElementById("layer")).translate === "none"`), "closed: back down");
  });

  await t.test("a launch with a board already under Tweaks' first row: the first lift is there without a glide", async (t) => {
    const s = await serve(t, canvas(620)), b = await browser(t);
    const file = path.join(s.dir, "canvas.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), launch: { play: A } }));
    await s.post("/__atelier/settings", { tweaksOpen: true });
    const v = await b.open(s, { width: 600, before: NATIVE + `window.__lifts = []; new MutationObserver(() => { const l = document.getElementById("layer"); if (l?.style.translate) __lifts.push(l.style.transition); }).observe(document, { subtree: true, attributes: true, attributeFilter: ["style"] });` });
    const lifts = await v.ev("__lifts");
    assert.equal(lifts[0], "none", JSON.stringify(lifts.slice(0, 3)));
  });

  /** Each native picture's rect, and where the board really stands 10 ms after it was asked for. In __at, what is done the moment one is asked for. */
  const FILM = `(() => { const host = window.webkit.messageHandlers.atelierShell, post = host.postMessage; window.__film = [];
    host.postMessage = (m) => { if (m.type === "snapshot") { const at = window.__at; window.__at = null; at?.();
      setTimeout(() => __film.push([m.rect.y, Math.ceil(document.querySelector('.board[data-file="${A}"]').getBoundingClientRect().top)]), 10); } post(m); }; })();`;
  const ann = { "x-atelier-agent": "ann", "x-atelier-program": "ann" };
  const record = (r) => r.s.post("/__agent/record", { canvas: r.s.id, board: A, seconds: 2, runner: "live" }, ann);
  /** Every picture was taken where the board was. */
  const filmed = async (r, n = 1) => {
    const got = await r.v.ev("__film.splice(0)");
    assert.ok(got.length >= n && got.every(([rect, real]) => Math.abs(rect - real) <= 1 && Math.abs(rect - got[0][0]) <= 1), `[asked for, board]: ${JSON.stringify(got)}`);
    return got[0][0];
  };
  /** The stand-in writes no picture file, so the agent is told that none came: the places asked for are what counts. */
  const NONE = /did not arrive/;
  const press = (sel) => `document.querySelector('${sel}').click()`;

  for (const [how, before, act, lifts] of [
    ["Tweaks opened", false, press("#tb-tweaks"), true],
    ["Tweaks closed", true, press("#tb-tweaks"), false],
    ["Stop", true, press('[data-tool="select"]'), false],
  ]) await t.test(`${how} while an agent records: the film stays on the board, and the lift follows after`, async (t) => {
    const r = await rig(t, canvas(), { before: FILM });
    await r.play();
    const was = await r.at();
    if (before) await r.openTweaks();
    const from = await r.at();
    const out = record(r);
    await until(() => r.v.ev("__film.length > 2"), "it films");
    await r.v.ev(act);
    assert.match((await out).error, NONE);
    await filmed(r, 5);
    const end = await r.at();
    if (lifts) up(from, end, "lifted after it"); else same(end, was, "back after it");
  });

  await t.test("a recording asked for halfway through the glide films where the glide ends", async (t) => {
    const r = await rig(t, canvas(), { before: FILM });
    await r.play();
    await r.toggle();
    await until(() => r.v.ev(`document.getElementById("layer").getAnimations().length`), "it glides");
    await r.v.ev(`(() => { const [a] = document.getElementById("layer").getAnimations(); a.pause(); a.currentTime = 100; })()`);
    assert.match((await record(r)).error, NONE);
    await r.v.ev(`document.getElementById("layer").getAnimations().forEach((a) => a.play())`);
    const y = await filmed(r, 5);
    assert.ok(Math.abs((await r.at()).y - y) <= 1, "that is where the board stands");
    assert.equal(Math.round((await r.tw()).y - (await r.at()).b), 12);
  });

  for (const [what, ask] of [["a picture of a board", { board: A, runner: "live" }], ["a picture of the view", { view: true }]]) {
    await t.test(`Tweaks closed while ${what} is taken: nothing moves until it is`, async (t) => {
      const r = await rig(t, canvas(), { before: FILM });
      const { was, now } = await r.lifted();
      up(was, now, "it moves");
      await r.v.ev(`window.__at = () => { document.getElementById("tb-tweaks").click(); window.__then = document.getElementById("layer").style.translate; }`);
      await r.s.post("/__agent/shot", { canvas: r.s.id, ...ask }, ann);
      assert.match(await r.v.ev("__then"), /px/, "still lifted while it is taken");
      same(await r.at(), was, "and back after it");
    });
  }

  await t.test("a recording that fails leaves no lift waiting", async (t) => {
    const r = await rig(t, canvas(), { before: FILM });
    await r.play();
    await r.v.wheel(300, 90, 400, 0); // half of it off the screen
    assert.match((await record(r)).error, /not fully on screen/);
    await r.v.wheel(300, 90, -400, 0);
    const was = await r.at();
    await r.openTweaks();
    up(was, await r.at(), "it lifts as ever");
  });
});
