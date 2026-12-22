// Pictures in replies: what the host sends for a local picture, for every agent, live and reopened, and what it refuses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { Pictures, PICTURE_LIMITS } from "../../host/pictures.ts";
import { Host, ROOT, idle } from "./harness.ts";
import { makePng } from "./png.ts";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

const RED = makePng(40, 20);
const BLUE = makePng(60, 30);
const tmp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `pich-pic-${name}-`)));
const pictures = (dir: string) => new Pictures(join(dir, "state", "pictures"), dir, () => {});
const u16 = (n: number) => Buffer.from([n & 255, n >> 8]);
// `marked`: each frame with the extension that times it; a file may leave it out.
const gif = (w: number, h: number, frames = 1, marked = true) =>
  Buffer.concat([Buffer.from("GIF89a"), u16(w), u16(h), Buffer.from([0, 0, 0]), ...Array(frames).fill(Buffer.concat([Buffer.from(marked ? [0x21, 0xf9, 4, 0, 0, 0, 0, 0] : []), Buffer.from([0x2c, 0, 0, 0, 0]), u16(w), u16(h), Buffer.from([0, 2, 1, 0, 0])])), Buffer.from([0x3b])]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 12, 1, 1, 0x11, 0]), Buffer.from([0xff, 0xda, 0, 2, 1, 2, 0xff, 0xd9])]);
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([22, 0, 0, 0]), Buffer.from("WEBPVP8X"), Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 5, 0, 0])]);

test("a picture's path: absolute, ~/, file://, relative, with spaces, %20; PNG, JPEG, GIF and WebP by content", () => {
  const dir = tmp("paths");
  const p = pictures(dir);
  const file = join(dir, "my shot (1).png");
  writeFileSync(file, RED);
  for (const src of [file, pathToFileURL(file).href, `file://localhost${pathToFileURL(file).pathname}`, "my shot (1).png", "./my%20shot%20(1).png", `~/${relative(homedir(), file)}`]) {
    const r = p.get(src, src, 1, false);
    assert.ok("path" in r, `${src}: ${JSON.stringify(r)}`);
    assert.deepEqual(readFileSync(r.path), RED);
    assert.deepEqual(r.size, { w: 40, h: 20 });
  }
  for (const [name, bytes, ext, size] of [["a.png", jpeg, "jpg", { w: 12, h: 9 }], ["b", gif(5, 4), "gif", { w: 5, h: 4 }], ["c.webp", webp, "webp", { w: 8, h: 6 }]] as const) {
    writeFileSync(join(dir, name), bytes);
    const r = p.get(name, name, 1, false);
    assert.ok("path" in r && r.path.endsWith(`.${ext}`), `${name}: ${JSON.stringify(r)}`);
    assert.deepEqual(r.size, size);
  }
  symlinkSync(file, join(dir, "link.png"));
  assert.ok("path" in p.get("link.png", "x", 1, false), "a link to a picture");
});

test("what isn't a whole local picture of a sane size is refused, with the reason, and nothing is kept", { skip: process.platform === "win32" }, () => {
  const dir = tmp("refused");
  const p = pictures(dir);
  const put = (name: string, b: Buffer | string) => (writeFileSync(join(dir, name), b), name);
  mkdirSync(join(dir, "folder.png"));
  execFileSync("mkfifo", [join(dir, "pipe.png")]);
  truncateSync(put("huge.png", RED) && join(dir, "huge.png"), PICTURE_LIMITS.bytes + 1);
  const locked = join(dir, put("locked.png", RED));
  chmodSync(locked, 0);
  const wide = Buffer.from(RED);
  wide.writeUInt32BE(100_000, 16);
  for (const [src, why] of [
    ["gone.png", /not found/],
    ["folder.png", /not a file/],
    ["pipe.png", /not a file/], // and it doesn't wait for a writer
    ["/dev/zero", /not a file/],
    ["huge.png", /larger than 20 MB/],
    ...(process.getuid?.() === 0 ? [] : [["locked.png", /no permission/] as const]),
    [put("fake.png", "<svg onload=alert(1)>"), /not a PNG/],
    [put("empty.png", ""), /not a PNG/],
    [put("cut.png", RED.subarray(0, RED.length - 12)), /unfinished/],
    [put("wide.png", wide), /too many pixels/],
    [put("bomb.gif", gif(4000, 4000, 200)), /too many pixels/],
    [put("bomb2.gif", gif(4000, 4000, 200, false)), /too many pixels/],
    [put("odd.gif", Buffer.concat([gif(5, 4).subarray(0, 13), Buffer.from([7, 7, 0x3b])])), /damaged/],
    ["//host/share/a.png", /not on this computer/],
    ["/net/host/a.png", /not on this computer/],
    ["file://host/a.png", /not on this computer/],
    ["file:///./net/host/a%zz.png", /not on this computer/],
    ["file:////host/a%zz.png", /not on this computer/],
    ["/NET/host/a.png", /not on this computer/],
    ["/System/Volumes/Data/net/host/a.png", /not on this computer/],
    ["/Network/Servers/host/a.png", /not on this computer/],
    ["ftp://host/a.png", /not a file on this computer/],
    ["data:", /aren't shown/],
    ["a\0b.png", /./],
  ] as const) {
    const r = p.get(src, src, 1, false);
    assert.ok("error" in r, src);
    assert.match(r.error, why, src);
    assert.ok(!r.error.includes(dir), "the reason holds no path");
  }
  assert.ok(!existsSync(join(dir, "state", "pictures")));
});

test("history shows the picture as it was at that reply; the same words again, later, show the later one", () => {
  const dir = tmp("then");
  const file = join(dir, "shot.png");
  const say = "Updated: ![shot](shot.png)";
  const bytes = (r: ReturnType<Pictures["get"]>) => ("path" in r ? readFileSync(r.path) : r.error);
  writeFileSync(file, RED);
  pictures(dir).get("shot.png", say, 1000, false);
  writeFileSync(file, BLUE);
  assert.deepEqual(bytes(pictures(dir).get("shot.png", say, 90_000, false)), BLUE, "live: what the file holds now");
  rmSync(file);
  const again = pictures(dir);
  assert.deepEqual(bytes(again.get("shot.png", say, 1200, true)), RED);
  assert.deepEqual(bytes(again.get("shot.png", say, 89_000, true)), BLUE);
  assert.equal(bytes(again.get("shot.png", "Other words ![shot](shot.png)", 1000, true)), "file not found", "no guess from another reply");
  assert.equal(bytes(again.get("shot.png", say, 100_000, false)), "file not found", "a new reply never shows an old picture");
  const [folder] = readdirSync(join(dir, "state", "pictures"));
  assert.equal(readdirSync(join(dir, "state", "pictures", folder!)).length, 2, "one copy each, no leftovers");
});

const REPLY = "Here:\n\n![The rooms](shots/my rooms.png)\n\nGone: ![old](gone.png)\n\n![logo](https://x.test/logo.png)\n\n`![code](shots/my rooms.png)`";
const AGENTS: Record<string, { reply: string; ask: string; start: (dir?: string) => Promise<Host> }> = {
  pi: {
    reply: REPLY, ask: "show",
    start: (dir) => new Host({ name: "pic-pi", scenario: { prompts: [{ match: ".", steps: [{ assistant: { text: REPLY, chunk: 7, every: 30 } }] }] }, ...(dir ? { dir } : {}) }).start(),
  },
  claude: { reply: REPLY, ask: "show", start: (dir) => startClaude({ name: "pic-claude", scenario: { turns: [{ match: ".", steps: [{ text: REPLY }] }] }, ...(dir ? { dir } : {}) }) },
  codex: { reply: REPLY, ask: "show", start: (dir) => codexHost({ name: "pic-codex", scenario: { prompts: [{ match: ".", steps: [{ text: REPLY, chunk: 7, every: 30 }] }] }, ...(dir ? { dir } : {}) }) },
  agy: {
    reply: `ok: ${REPLY}`, ask: `ECHO:${REPLY}`,
    start: async (dir) => {
      const h = new Host({ name: "pic-agy", provider: "agy", agent: join(ROOT, "tests", "fake-agy", "fake-agy.mjs"), ...(dir ? { dir } : {}) });
      const home = join(h.dir, "home");
      mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
      h.opts.env = { HOME: home, AGY_SETTINGS_PATH: join(home, "settings.json"), FAKE_AGY_OLD_ANSWER: `ok: ${REPLY}` };
      return h.start();
    },
  },
};

for (const [agent, a] of Object.entries(AGENTS)) {
  test(`${agent}: a reply's pictures come as image blocks, nothing broken streams, and a reopened chat keeps them when the file is gone`, async () => {
    const answer = (x: any) => x.items.find((i: any) => i.kind === "assistant" && i.text === a.reply && !i.streaming);
    const check = (c: any, h: Host) => {
      const [before, pic, gone, missing, rest] = answer(c).blocks;
      assert.match(before.text, /Here:$/);
      assert.equal(pic.type, "image");
      assert.deepEqual([pic.alt, pic.name, pic.size, pic.error], ["The rooms", "my rooms.png", { w: 40, h: 20 }, undefined]);
      assert.ok(pic.path.startsWith(join(h.stateDir, "pictures")), "the host's copy, which the app may draw");
      assert.deepEqual(readFileSync(pic.path), RED);
      assert.equal(pic.text, "[The rooms](<shots/my rooms.png>)", "what an older app draws: a link");
      assert.equal(gone.text, "Gone:");
      assert.deepEqual([missing.type, missing.name, missing.error, missing.path], ["image", "gone.png", "file not found", undefined]);
      assert.equal(rest.text, "[logo](https://x.test/logo.png)\n\n`![code](shots/my rooms.png)`");
    };
    const live = await a.start();
    const file = join(live.cwd, "shots", "my rooms.png");
    try {
      mkdirSync(join(live.cwd, "shots"));
      writeFileSync(file, RED);
      const c = live.client;
      await c.waitFor(idle, 10_000);
      await c.req("send", { text: a.ask });
      await c.waitFor((x) => idle(x) && answer(x), 15_000, "the reply");
      check(c, live);
      for (const r of c.records as any[]) for (const it of r.t === "patch" ? r.upsert : []) {
        if (it.kind !== "assistant" || !it.streaming) continue;
        for (const b of it.blocks ?? []) {
          assert.ok(!b.error, "no failure is shown before the reply ends");
          if (b.type === "markdown") assert.doesNotMatch(b.text.replace(/`[^`]*(`|$)/g, ""), /!\[/, "no half-written image");
        }
      }
    } finally {
      await live.stop();
    }
    rmSync(file);
    const again = await a.start(live.dir);
    try {
      await again.client.waitFor((x) => idle(x) && answer(x), 15_000, "history");
      check(again.client, again);
    } finally {
      await again.stop();
    }
  });
}
