// The real native window (helpers/web/main.swift), built in a temporary folder and put far off every screen, so nobody
// sees it. One line differs: it doesn't ask macOS whether it is covered, so the page counts as shown until "hide" takes the
// window away, as it does when another panel takes Atelier's place.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { until } from "../newpill/shell.mjs";

export const noWindow = process.platform !== "darwin" || spawnSync("xcrun", ["--find", "swiftc"]).status !== 0;
const SOURCE = fileURLToPath(new URL("../../helpers/web/main.swift", import.meta.url));
const FROM = "    web.navigationDelegate = self\n";
const UNCOVERED = `    let sel = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
    typealias Set = @convention(c) (AnyObject, Selector, Bool) -> Void
    unsafeBitCast(web.method(for: sel), to: Set.self)(web, sel, false)
`;

/** portFile: where the mod looks for it. on(line => …): every line it sends; send(op): one to it; js(tab, code, args): its answer. */
export async function openWindow(t, { w = 807, h = 836, portFile = null } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-window-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = fs.readFileSync(SOURCE, "utf8"), bin = path.join(dir, "atelier-web");
  portFile ??= path.join(dir, "port");
  assert.equal(src.split(FROM).length, 2, "the line this test adds to is there once");
  fs.writeFileSync(path.join(dir, "main.swift"), src.replace(FROM, FROM + UNCOVERED));
  execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-Onone", path.join(dir, "main.swift"), "-o", bin], { stdio: "pipe" });
  const child = spawn(bin, ["--standalone", `-30000,-30000,${w},${h}`, "--port-file", portFile], { stdio: "ignore" });
  t.after(() => { child.kill(); });
  const [port, token] = (await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8"), "the window listens", 20000)).trim().split("\n");
  const sock = net.connect(Number(port), "127.0.0.1"), heard = [];
  t.after(() => sock.destroy());
  let buf = "";
  sock.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); for (const f of heard) f(m); } });
  const send = (m) => sock.write(`${JSON.stringify(m)}\n`);
  send({ op: "hello", token });
  let n = 0;
  const js = (id, code, args = {}) => new Promise((ok, no) => {
    const ref = `test:${++n}`;
    heard.push(function on(m) { if (m.op !== "js" || m.ref !== ref) return; heard.splice(heard.indexOf(on), 1); if (m.error === undefined) ok(m.result); else no(new Error(m.error)); });
    send({ op: "jsAsync", id, ref, code, args });
  });
  return { send, js, on: (f) => heard.push(f) };
}
