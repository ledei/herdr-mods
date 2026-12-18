import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createServer } from "../bin/herdr-swarm.mjs";

test("answerChatDialog sends dialog_answer with the choice to the chat host", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-ans-"));
  const seen = [];
  const host = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        seen.push(m);
        if (m.t === "req") sock.write(JSON.stringify({ t: "res", id: m.id, ok: true, data: {} }) + "\n");
      }
    });
  });
  await new Promise((r) => host.listen(0, "127.0.0.1", r));
  try {
    fs.mkdirSync(path.join(home, "data", "herdr-chat", "chats"), { recursive: true });
    fs.writeFileSync(path.join(home, "data", "herdr-chat", "chats", "c-abcd1234.json"), JSON.stringify({ port: host.address().port, token: "tok" }));
    const srv = createServer({ appHome: home });
    await srv.answerChatDialog("c-abcd1234", "15", "allow");
    const req = seen.find((m) => m.t === "req");
    assert.equal(seen[0].token, "tok");
    assert.deepEqual([req.op, req.dialog, req.choice], ["dialog_answer", "15", "allow"]);
    await assert.rejects(() => srv.answerChatDialog("../etc", "1", "allow"), /bad chat id/);
  } finally {
    host.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
